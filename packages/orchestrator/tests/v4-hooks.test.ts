import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AiQaConfig,
  type Finding,
  type ReadinessEvaluation
} from "@ai-qa/contracts";
import {
  buildModelGatewayServer,
  createDefaultMockRouting
} from "@ai-qa/model-gateway";
import {
  AgentSwarmCoordinator,
  InProcessModelGatewayClient,
  ProjectMemoryStore
} from "@ai-qa/persona-engine";
import {
  createV4FixerHook,
  RalphLoopOrchestrator,
  RegressionStore
} from "../src/index.js";

function makeTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "aiqa-orch-v4-"));
  execFileSync("git", ["init"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/app.js"), "export const ok = true;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

const dummyConfig: AiQaConfig = {
  schema_version: "1.0",
  project: { name: "test-proj", language: "typescript" },
  targets: [{ id: "web", type: "web", base_url: "http://localhost:3000" }],
  personas: ["picky-pm"],
  limits: { max_rounds: 2, max_steps_per_goal: 6, max_cost_usd: 2.0 },
  repair: {
    allowed_paths: ["src/**"],
    forbidden_paths: [],
    verify_commands: ["node -e \"process.exit(0)\""],
    related_readonly_repos: []
  }
};

const sampleFinding: Finding = {
  schema_version: "1.0",
  finding_id: "BUG-001",
  fingerprint: "fp_001",
  title: "Broken button on /home",
  severity: "P1",
  category: "functional",
  status: "confirmed",
  persona_id: "picky-pm",
  target_id: "web",
  location: { route: "/home", selector: "#btn" },
  expected: "Submit works",
  actual: "Throws 500",
  evidence: { screenshots: [], logs: [] },
  repro_steps: []
};

describe("V4.0 Orchestrator Integration", () => {
  it("createV4FixerHook wires ReActCodingAgentAdapter & ProjectMemoryStore", async () => {
    const repoDir = makeTempGitRepo();
    const { app, tokenStore, budgetTracker } = buildModelGatewayServer({
      adminSecret: "test-secret",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_v4_hook", 2.0);
    const token = tokenStore.issue("run_v4_hook", "fixer").token;
    const gw = new InProcessModelGatewayClient(app, token);
    const memoryStore = new ProjectMemoryStore(resolve(repoDir, ".ai-qa"), "test-proj");

    const runFixer = createV4FixerHook({
      gateway: gw,
      repoDir,
      verifyCommands: ['node -e "process.exit(0)"'],
      memoryStore,
      codingAgent: {
        name: "test-react-mock",
        async propose() {
          return {
            root_cause: "Fixed app.js flag",
            edits: [
              {
                file: "src/app.js",
                search: "export const ok = true;",
                replace: "export const ok = false;"
              }
            ]
          };
        }
      }
    });

    const result = await runFixer({
      mode: "L3",
      round: 1,
      payload: {
        schema_version: "1.0",
        run_id: "run_v4_hook",
        round: 1,
        repair_scope: {
          writable_repo: repoDir,
          allowed_paths: ["src/**"],
          forbidden_paths: [],
          readonly_repos: []
        },
        tickets: [
          {
            ticket_id: "BUG-001",
            fingerprint: "fp_001",
            severity: "P1",
            category: "functional",
            title: "Broken button on /home",
            location_hint: { route: "/home", selector: "#btn" },
            expected: "Submit works",
            actual: "Throws 500",
            evidence_refs: [],
            previous_attempts: []
          }
        ]
      }
    });

    expect(result.run_id).toBe("run_v4_hook");
    expect(result.per_ticket.length).toBe(1);
    const memFile = resolve(repoDir, ".ai-qa/memory/test-proj/episodic_cases.jsonl");
    expect(existsSync(memFile)).toBe(true);
  });

  it("RalphLoopOrchestrator integrates memoryStore and swarmCoordinator", async () => {
    const artifactsDir = mkdtempSync(join(tmpdir(), "aiqa-orch-loop-"));
    const memoryStore = new ProjectMemoryStore(artifactsDir, "demo-app");
    const { app, tokenStore, budgetTracker } = buildModelGatewayServer({
      adminSecret: "test-secret",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_v4_orch", 2.0);
    const token = tokenStore.issue("run_v4_orch", "tester").token;
    const gw = new InProcessModelGatewayClient(app, token);
    const swarmCoordinator = new AgentSwarmCoordinator(gw, {});

    const orchestrator = new RalphLoopOrchestrator(new RegressionStore(artifactsDir));
    const readiness: ReadinessEvaluation = {
      readinessScore: 65,
      verdict: "conditional",
      activeCounts: { P0: 0, P1: 1, P2: 0, P3: 0 },
      reasons: ["P1 active"]
    };

    const outcome = await orchestrator.execute(
      {
        runId: "run_v4_orch",
        repo: "demo-app",
        prNumber: null,
        headSha: "abc123",
        actor: "qa",
        triggerSource: "manual",
        mode: "L1",
        aiQaConfig: dummyConfig,
        personas: ["picky-pm"]
      },
      {
        memoryStore,
        swarmCoordinator,
        runExplorationAndDenoise: async () => ({
          findings: [sampleFinding],
          readiness
        }),
        runFixer: async () => {
          throw new Error("Should not run fixer in L1");
        }
      }
    );

    expect(outcome.runState.state).toBe("Completed");
    const knowledge = memoryStore.loadSiteKnowledge();
    expect(Object.keys(knowledge.highRiskRoutes).length).toBeGreaterThan(0);
  });
});
