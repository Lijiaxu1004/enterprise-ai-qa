import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  calculateReadinessScore,
  computeFingerprint,
  FindingSchema,
  FixResultSchema,
  parseAiQaYaml
} from "@ai-qa/contracts";
import { GatewayBudgetExceededError } from "@ai-qa/persona-engine";
import {
  RalphLoopOrchestrator,
  RegressionStore
} from "../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "../../..");

describe("@ai-qa/orchestrator", () => {
  const oaCfg = parseAiQaYaml(
    readFileSync(resolve(rootDir, "benchmarks/targets/bench-oa/ai-qa.yaml"), "utf8")
  );

  const makeP1Finding = (status: "confirmed" | "still_failing", round: number) =>
    FindingSchema.parse({
      schema_version: "1.0",
      finding_id: "BUG-01",
      fingerprint: computeFingerprint({
        targetId: "pc-web",
        route: "/expenses",
        category: "wrong_result"
      }),
      severity: "P1",
      category: "wrong_result",
      title: "报销明细小数相加浮点精度校验报错",
      status,
      reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
      cluster: { observation_ids: ["obs_1"], personas: ["picky-pm"] },
      canonical_steps: [],
      evidence: {
        screenshots: ["s1.png", "s2.png"],
        console_errors: [],
        network: [{ method: "POST", url: "/api/expenses", status: 400, count: 1 }]
      },
      location: { target_id: "pc-web", route: "/expenses", api: "POST /api/expenses" },
      expected: "19.99 + 0.02 = 20.01 校验通过",
      actual: "返回 400 明细合计不一致",
      history: [{ round, status }]
    });

  it("trips same_issue_twice circuit breaker and converges after architect /ai-qa resume hint", async () => {
    const storeDir = mkdtempSync(join(tmpdir(), "aiqa-orch-"));
    const store = new RegressionStore(storeDir);
    const orch = new RalphLoopOrchestrator(store);

    let receivedArchitectHint = false;

    try {
      // Phase 1: fails in round 1, still_failing in round 2 & round 3 -> trips same_issue_twice
      const suspended = await orch.execute(
        {
          runId: "run_orch_1",
          repo: "corp/bench-oa",
          prNumber: 42,
          headSha: "abc123",
          actor: "dev",
          triggerSource: "pr_label",
          mode: "L3",
          aiQaConfig: oaCfg,
          personas: ["picky-pm"]
        },
        {
          runExplorationAndDenoise: async ({ round }) => {
            const f = makeP1Finding(round === 1 ? "confirmed" : "still_failing", round);
            return {
              findings: [f],
              readiness: calculateReadinessScore([f], [])
            };
          },
          runFixer: async ({ round }) =>
            FixResultSchema.parse({
              schema_version: "1.0",
              run_id: "run_orch_1",
              round,
              branch: "ai-qa-fix/pr-42",
              commits: [`sha_r${round}`],
              per_ticket: [
                {
                  ticket_id: "BUG-01",
                  action: "fixed",
                  root_cause: "Tried naive fix",
                  changed_files: ["src/domain/amount.ts"]
                }
              ],
              verify: [{ command: "npm run test:unit", exit_code: 0 }]
            })
        }
      );

      expect(suspended.runState.state).toBe("Suspended");
      expect(suspended.runState.circuit_breaker.tripped).toBe(true);
      expect(suspended.runState.circuit_breaker.reason).toBe("same_issue_twice");

      // Phase 2: Architect runs /ai-qa resume --hint="..." -> Fixer receives hint and converges!
      let resumedRoundCount = 0;
      const resumed = await orch.execute(
        {
          runId: "run_orch_1",
          repo: "corp/bench-oa",
          prNumber: 42,
          headSha: "abc123",
          actor: "architect",
          triggerSource: "slash_command",
          mode: "L3",
          aiQaConfig: oaCfg,
          personas: ["picky-pm"]
        },
        {
          runExplorationAndDenoise: async ({ round }) => {
            resumedRoundCount += 1;
            if (resumedRoundCount === 1) {
              const f = makeP1Finding("still_failing", round);
              return { findings: [f], readiness: calculateReadinessScore([f], []) };
            }
            // Fixed on next round!
            return {
              findings: [],
              readiness: calculateReadinessScore([], [])
            };
          },
          runFixer: async ({ round, payload }) => {
            const attempts = payload.tickets[0]?.previous_attempts ?? [];
            if (attempts.some((a) => a.summary.includes("integer cents"))) {
              receivedArchitectHint = true;
            }
            return FixResultSchema.parse({
              schema_version: "1.0",
              run_id: "run_orch_1",
              round,
              branch: "ai-qa-fix/pr-42",
              commits: ["sha_fixed"],
              per_ticket: [
                {
                  ticket_id: "BUG-01",
                  action: "fixed",
                  root_cause: "Switched sumExpenseItems to integer cents",
                  changed_files: ["src/domain/amount.ts"]
                }
              ],
              verify: [{ command: "npm run test:unit", exit_code: 0 }]
            });
          }
        },
        {
          priorOutcome: suspended,
          architectHint: "Use integer cents arithmetic in sumExpenseItems"
        }
      );

      expect(receivedArchitectHint).toBe(true);
      expect(resumed.runState.state).toBe("Completed");
      expect(resumed.runState.readiness_verdict).toBe("ready");
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it("suspends immediately with budget_exceeded when gateway throws HTTP 402", async () => {
    const storeDir = mkdtempSync(join(tmpdir(), "aiqa-orch-b-"));
    const store = new RegressionStore(storeDir);
    const orch = new RalphLoopOrchestrator(store);

    try {
      const outcome = await orch.execute(
        {
          runId: "run_budget_trip",
          repo: "corp/bench-oa",
          prNumber: 7,
          headSha: "111",
          actor: "qa",
          triggerSource: "manual",
          mode: "L3",
          aiQaConfig: oaCfg,
          personas: ["picky-pm"]
        },
        {
          runExplorationAndDenoise: async () => {
            const f = makeP1Finding("confirmed", 1);
            return { findings: [f], readiness: calculateReadinessScore([f], []) };
          },
          runFixer: async () => {
            throw new GatewayBudgetExceededError("run_budget_trip", 15.05, 15.0);
          }
        }
      );

      expect(outcome.runState.state).toBe("Suspended");
      expect(outcome.runState.circuit_breaker.reason).toBe("budget_exceeded");
      expect(outcome.runState.budget.spent_usd).toBe(15.05);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});
