import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, executeCli, runFixCommand } from "@ai-qa/cli";
import type { Finding, FixResult, RunState } from "@ai-qa/contracts";
import type { CodingAgentAdapter } from "@ai-qa/fixer-agent";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(repoDir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "qa-bot@example.com"], {
    cwd: repoDir,
    stdio: "pipe"
  });
  execFileSync("git", ["config", "user.name", "AI QA Bot"], {
    cwd: repoDir,
    stdio: "pipe"
  });
}

function seedRunBundle(artifactsDir: string, runId: string): void {
  const runDir = join(artifactsDir, "runs", runId);
  mkdirSync(runDir, { recursive: true });

  const runState: RunState = {
    schema_version: "1.0",
    run_id: runId,
    mode: "L1",
    state: "FINISHED_PASS",
    trigger: {
      repo: "http://localhost:3000",
      pr_number: null,
      head_sha: "abc1234",
      actor: "qa-tester",
      source: "manual"
    },
    round: 1,
    max_rounds: 1,
    targets: ["pc-web"],
    personas: ["picky-pm"],
    budget: {
      limit_usd: 2.0,
      spent_usd: 0.01
    },
    readiness_score: 65,
    readiness_verdict: "NEEDS_WORK",
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString()
  };

  const finding: Finding = {
    schema_version: "1.0",
    finding_id: "BUG-001",
    fingerprint: "fp_1234567890ab",
    status: "confirmed",
    severity: "P0",
    category: "wrong_result",
    title: "Addition helper subtracts instead of adding",
    location: {
      target_id: "pc-web",
      route: "/checkout"
    },
    expected: "add(2, 3) returns 5",
    actual: "add(2, 3) returned -1",
    canonical_steps: [
      {
        index: 0,
        action: "navigate",
        target: "http://localhost:3000/checkout",
        value: null
      }
    ],
    evidence: {
      screenshots: [],
      console_errors: [],
      network: []
    },
    cluster: {
      size: 1,
      personas: ["picky-pm"],
      first_seen_round: 1,
      last_seen_round: 1
    },
    flaky: false
  };

  writeFileSync(join(runDir, "run_state.json"), JSON.stringify(runState, null, 2), "utf8");
  writeFileSync(join(runDir, "findings.json"), JSON.stringify([finding], null, 2), "utf8");
  writeFileSync(join(runDir, "fix_results.json"), "[]\n", "utf8");
}

function seedBuggyRepo(repoDir: string): void {
  initGitRepo(repoDir);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(
    join(repoDir, "src", "calc.mjs"),
    "export function add(a, b) {\n  return a - b;\n}\n",
    "utf8"
  );
  writeFileSync(
    join(repoDir, "verify.mjs"),
    [
      'import { add } from "./src/calc.mjs";',
      "if (add(2, 3) !== 5) {",
      '  console.error("Expected add(2,3)=5, got", add(2, 3));',
      "  process.exit(1);",
      "}",
      'console.log("ALL_PASS");'
    ].join("\n"),
    "utf8"
  );
  writeFileSync(
    join(repoDir, "ai-qa.yaml"),
    [
      'version: "1.0"',
      "project:",
      '  name: "sample-calc"',
      '  default_mode: "L3"',
      "sandbox:",
      '  compose_file: "./docker-compose.qa.yml"',
      "  healthcheck_urls:",
      '    - "http://localhost:3000"',
      "targets:",
      '  - id: "pc-web"',
      '    driver: "web-playwright"',
      '    base_url: "http://localhost:3000"',
      "repair:",
      "  allowed_paths:",
      '    - "src/**"',
      "  forbidden_paths:",
      '    - "verify.mjs"',
      "  verify_commands:",
      '    - "node verify.mjs"'
    ].join("\n"),
    "utf8"
  );
  execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "chore: initial buggy repo"], {
    cwd: repoDir,
    stdio: "pipe"
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("V2-B CLI L2/L3 Local Self-Healing E2E", () => {
  it("parses `ai-qa fix` command and flags accurately", () => {
    const parsed = parseCliArgs([
      "fix",
      "./my-app",
      "--run",
      "run_42",
      "--mode",
      "L2",
      "--verify",
      "npm test",
      "--include-p2",
      "--reverify"
    ]);
    expect(parsed.command).toBe("fix");
    expect(parsed.positionals).toEqual(["./my-app"]);
    expect(parsed.flags["run"]).toBe("run_42");
    expect(parsed.flags["mode"]).toBe("L2");
    expect(parsed.flags["verify"]).toEqual(["npm test"]);
    expect(parsed.flags["include-p2"]).toBe(true);
    expect(parsed.flags["reverify"]).toBe(true);
  });

  it("runs L2 read-only root-cause diagnosis without modifying repo files or branches", async () => {
    const repoDir = createTempDir("v2b-l2-repo-");
    const artifactsDir = createTempDir("v2b-l2-art-");
    const runId = "run_v2b_l2";
    seedBuggyRepo(repoDir);
    seedRunBundle(artifactsDir, runId);

    const exitCode = await executeCli([
      "fix",
      repoDir,
      "--run",
      runId,
      "--mode",
      "L2",
      "--artifacts",
      artifactsDir,
      "--mock",
      "--json"
    ]);

    expect(exitCode).toBe(0);
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8"
    }).trim();
    expect(branch).toBe("main");
    expect(readFileSync(join(repoDir, "src", "calc.mjs"), "utf8")).toContain("return a - b;");

    const savedFixResults = JSON.parse(
      readFileSync(join(artifactsDir, "runs", runId, "fix_results.json"), "utf8")
    ) as FixResult[];
    expect(savedFixResults).toHaveLength(1);
    expect(savedFixResults[0]?.per_ticket[0]?.action).toBe("root_cause_only");
    expect(savedFixResults[0]?.commits).toHaveLength(0);
  });

  it("blocks L3 execution when target repo has uncommitted changes unless --allow-dirty is set", async () => {
    const repoDir = createTempDir("v2b-dirty-repo-");
    const artifactsDir = createTempDir("v2b-dirty-art-");
    const runId = "run_v2b_dirty";
    seedBuggyRepo(repoDir);
    seedRunBundle(artifactsDir, runId);

    writeFileSync(join(repoDir, "src", "calc.mjs"), "// uncommitted edit\n", "utf8");

    const res = await runFixCommand({
      repoDir,
      runId,
      mode: "L3",
      artifactsDir,
      mock: true,
      json: true
    });
    expect(res.exitCode).toBe(1);
    expect(res.error).toContain("uncommitted change");
  });

  it("executes L3 isolated-branch auto-fix, passes whitelisted verify_commands & ScopeGuard, and commits atomically", async () => {
    const repoDir = createTempDir("v2b-l3-repo-");
    const artifactsDir = createTempDir("v2b-l3-art-");
    const runId = "run_v2b_l3";
    seedBuggyRepo(repoDir);
    seedRunBundle(artifactsDir, runId);

    const stubCodingAgent: CodingAgentAdapter = {
      name: "stub-l3-fixer",
      async propose() {
        return {
          action: "fixed",
          root_cause: "src/calc.mjs subtracted b instead of adding b.",
          edits: [
            {
              file: "src/calc.mjs",
              search: "return a - b;",
              replace: "return a + b;"
            }
          ]
        };
      }
    };

    const res = await runFixCommand({
      repoDir,
      runId,
      mode: "L3",
      artifactsDir,
      mock: true,
      json: true,
      codingAgent: stubCodingAgent
    });

    expect(res.exitCode).toBe(0);
    expect(res.branch).toBe(`ai-qa/fix-${runId}`);
    expect(res.fixResult?.commits).toHaveLength(1);
    expect(res.fixResult?.per_ticket[0]?.action).toBe("fixed");
    expect(res.fixResult?.verify).toEqual([{ command: "node verify.mjs", exit_code: 0 }]);
    expect(res.fixResult?.scope_violations).toEqual([]);

    const branchAfter = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8"
    }).trim();
    expect(branchAfter).toBe(`ai-qa/fix-${runId}`);
    expect(readFileSync(join(repoDir, "src", "calc.mjs"), "utf8")).toContain("return a + b;");

    const savedFixResults = JSON.parse(
      readFileSync(join(artifactsDir, "runs", runId, "fix_results.json"), "utf8")
    ) as FixResult[];
    expect(savedFixResults).toHaveLength(1);
    expect(savedFixResults[0]?.commits).toHaveLength(1);
  });
});
