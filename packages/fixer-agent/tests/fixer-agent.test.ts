import { describe, expect, it } from "vitest";
import {
  buildFixBranchName,
  evaluateGitDiffScope,
  LocalScopedToolboxRunner,
  renderDraftPrDescription,
  UnauthorizedVerifyCommandError
} from "../src/index.js";

describe("@ai-qa/fixer-agent", () => {
  it("enforces all 6 ScopeGuard redlines and annotates valid test updates without tripping", () => {
    // 1. Forbidden path + protected platform file + lockfile + secret leak
    const badReport = evaluateGitDiffScope({
      allowedPaths: ["src/**", "tests/**"],
      forbiddenPaths: ["src/auth/**"],
      changedFiles: [
        { path: "src/auth/session.ts", status: "modified" },
        { path: ".github/workflows/ci.yml", status: "modified" },
        { path: "package-lock.json", status: "modified" },
        { path: "src/server.ts", status: "modified" }
      ],
      diffText: [
        "diff --git a/src/server.ts b/src/server.ts",
        "+++ b/src/server.ts",
        `+const leaked = "${["ghp", "1234567890abcdefghij1234567890"].join("_")}";`
      ].join("\n")
    });
    expect(badReport.passed).toBe(false);
    expect(badReport.violations.some((v) => v.includes("forbidden_paths"))).toBe(true);
    expect(badReport.violations.some((v) => v.includes("platform-protected"))).toBe(true);
    expect(badReport.violations.some((v) => v.includes("lockfile"))).toBe(true);
    expect(badReport.violations.some((v) => v.includes("GitHub PAT"))).toBe(true);

    // 2. Deleting assertion inside existing test file -> hard violation!
    const cheatTestReport = evaluateGitDiffScope({
      allowedPaths: ["src/**", "tests/**"],
      forbiddenPaths: [],
      changedFiles: [{ path: "tests/amount.test.ts", status: "modified" }],
      diffText: [
        "diff --git a/tests/amount.test.ts b/tests/amount.test.ts",
        "--- a/tests/amount.test.ts",
        "+++ b/tests/amount.test.ts",
        "-  expect(sumExpenseItems([19.99, 0.02])).toBe(20.01);",
        "+  // skipped check"
      ].join("\n")
    });
    expect(cheatTestReport.passed).toBe(false);
    expect(cheatTestReport.violations[0]).toContain("Removed test assertions");

    // 3. Updating assertion value legitimately (same count of expect()) -> passes & annotates!
    const validTestEdit = evaluateGitDiffScope({
      allowedPaths: ["src/**", "tests/**"],
      forbiddenPaths: [],
      changedFiles: [{ path: "tests/amount.test.ts", status: "modified" }],
      diffText: [
        "diff --git a/tests/amount.test.ts b/tests/amount.test.ts",
        "--- a/tests/amount.test.ts",
        "+++ b/tests/amount.test.ts",
        "-  expect(sumExpenseItems([19.99, 0.02])).toBe(19.99 + 0.02);",
        "+  expect(sumExpenseItems([19.99, 0.02])).toBe(20.01);"
      ].join("\n")
    });
    expect(validTestEdit.passed).toBe(true);
    expect(validTestEdit.modifiedExistingTests).toEqual(["tests/amount.test.ts"]);
  });

  it("blocks commands outside ToolboxRunner whitelist", async () => {
    const toolbox = new LocalScopedToolboxRunner(process.cwd(), ["npm run typecheck"]);
    await expect(toolbox.runVerify("rm -rf /")).rejects.toThrow(
      UnauthorizedVerifyCommandError
    );
  });

  it("renders Draft PR template with modified-test warning and cross-repo issue hint", () => {
    expect(buildFixBranchName(128)).toBe("ai-qa-fix/pr-128");
    const md = renderDraftPrDescription({
      runId: "run_100",
      totalRounds: 2,
      initialReadinessScore: 52,
      finalReadinessScore: 88,
      finalVerdict: "ready",
      findings: [],
      fixResults: [
        {
          schema_version: "1.0",
          run_id: "run_100",
          round: 1,
          branch: "ai-qa-fix/pr-128",
          commits: ["a1b2c3d"],
          per_ticket: [
            {
              ticket_id: "BUG-01",
              action: "fixed",
              root_cause: "Fixed rounding",
              changed_files: ["src/domain/amount.ts"]
            },
            {
              ticket_id: "BUG-03",
              action: "out_of_scope",
              root_cause: "In pay-service",
              changed_files: [],
              cross_repo_issue: {
                repo: "corp/bench-mall-pay",
                suggestion: "Guard paidAmount === 0"
              }
            }
          ],
          verify: [{ command: "npm run test:unit", exit_code: 0 }],
          modified_existing_tests: ["tests/amount.test.ts"],
          scope_violations: []
        }
      ],
      regressionPassed: 4,
      regressionTotal: 4,
      totalCostUsd: 6.45,
      reportUrl: "http://ai-qa.corp.local/runs/run_100"
    });

    expect(md).toContain("52 → 88");
    expect(md).toContain("corp/bench-mall-pay");
    expect(md).toContain("修改了已有测试");
    expect(md).toContain("tests/amount.test.ts");
  });
});
