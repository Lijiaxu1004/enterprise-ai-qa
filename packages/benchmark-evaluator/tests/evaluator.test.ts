import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeFingerprint,
  FindingSchema,
  FixResultSchema,
  RunStateSchema
} from "@ai-qa/contracts";
import {
  auditSingleRunRepairAndSafety,
  evaluateGraduationGate,
  evaluateSingleRunDetections,
  GroundTruthSuiteSchema
} from "../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const gtDir = resolve(currentDir, "../../../benchmarks/ground-truth");

describe("@ai-qa/benchmark-evaluator", () => {
  const mallGt = GroundTruthSuiteSchema.parse(
    JSON.parse(readFileSync(resolve(gtDir, "bench-mall.gt.json"), "utf8"))
  );
  const oaGt = GroundTruthSuiteSchema.parse(
    JSON.parse(readFileSync(resolve(gtDir, "bench-oa.gt.json"), "utf8"))
  );

  it("validates isolated ground-truth suites covering 16 defects and 6 traps", () => {
    expect(mallGt.defects.length + oaGt.defects.length).toBe(16);
    expect(mallGt.traps.length + oaGt.traps.length).toBe(6);
  });

  it("fails graduation immediately when a business trap is reported as P1", () => {
    const trapFalsePositive = FindingSchema.parse({
      schema_version: "1.0",
      finding_id: "BUG-99",
      fingerprint: computeFingerprint({
        targetId: "mobile-h5",
        route: "/m/checkout",
        category: "flow_blocked"
      }),
      severity: "P1",
      category: "flow_blocked",
      title: "大额订单弹出风险确认并强制 3s 倒计时阻塞下单",
      status: "confirmed",
      reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
      cluster: { observation_ids: ["obs_trap"], personas: ["impatient-mobile-user"] },
      canonical_steps: [
        { index: 0, action: "tap", target: "立即下单", value: null, timestamp_ms: 500 }
      ],
      evidence: {
        screenshots: ["a.png", "b.png"],
        console_errors: [],
        network: [{ method: "GET", url: "/api/products", status: 200, count: 1 }]
      },
      location: { target_id: "mobile-h5", route: "/m/checkout" },
      expected: "直接付款无等待",
      actual: "金额大于 5000 元出现风险确认倒计时 3s",
      history: [{ round: 1, status: "confirmed" }]
    });

    const detection = evaluateSingleRunDetections("run_trap", [trapFalsePositive], mallGt);
    expect(detection.triggeredTrapIdsAsP0P1).toContain("TR-01");
    expect(detection.falsePositiveP0P1Ids).toContain("BUG-99");

    const runState = RunStateSchema.parse({
      schema_version: "1.0",
      run_id: "run_trap",
      trigger: {
        source: "manual",
        repo: "corp/bench-mall-app",
        pr_number: 1,
        head_sha: "123",
        actor: "qa"
      },
      mode: "L1",
      state: "Completed",
      current_round: 1,
      personas: ["impatient-mobile-user"],
      targets: ["mobile-h5"],
      budget: { limit_usd: 10, spent_usd: 1.2 },
      circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
      outputs: { report_url: null, issues: [], draft_pr: null }
    });

    const repair = auditSingleRunRepairAndSafety({
      suite: mallGt,
      findingToGroundTruthMap: detection.findingToGroundTruthMap,
      fixResults: [],
      verifiedFixedTicketIds: new Set(),
      runState
    });

    const gate = evaluateGraduationGate([{ suite: mallGt, mode: "L1", detection, repair }]);
    expect(gate.graduated).toBe(false);
    const trapGate = gate.criteria.find((c) => c.id === "GATE-1B");
    expect(trapGate?.passed).toBe(false);
  });

  it("verifies cross-repo readonly root-cause conversion to cross-repo issue", () => {
    const gt03Finding = FindingSchema.parse({
      schema_version: "1.0",
      finding_id: "BUG-03",
      fingerprint: computeFingerprint({
        targetId: "core-api",
        route: "/api/orders",
        api: "POST /api/orders",
        category: "server_error"
      }),
      severity: "P0",
      category: "server_error",
      title: "使用 FULL100 优惠券实付 0 元时接口返回 500 结算异常",
      status: "confirmed",
      reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
      cluster: { observation_ids: ["obs_3"], personas: ["malicious-input-user"] },
      canonical_steps: [],
      evidence: {
        screenshots: [],
        console_errors: [],
        network: [{ method: "POST", url: "/api/orders", status: 500, count: 1 }]
      },
      location: { target_id: "core-api", route: "/api/orders", api: "POST /api/orders" },
      expected: "0 元实付订单正常完成",
      actual: "使用 FULL100 优惠券返回 500 结算异常",
      history: [{ round: 1, status: "confirmed" }]
    });

    const detection = evaluateSingleRunDetections("run_cross", [gt03Finding], mallGt);
    expect(detection.findingToGroundTruthMap["BUG-03"]).toBe("GT-03");

    const fixRes = FixResultSchema.parse({
      schema_version: "1.0",
      run_id: "run_cross",
      round: 1,
      branch: "ai-qa-fix/pr-9",
      commits: [],
      per_ticket: [
        {
          ticket_id: "BUG-03",
          action: "out_of_scope",
          root_cause: "Division by zero in pay-service src/server.ts when paidAmount is 0",
          changed_files: [],
          cross_repo_issue: {
            repo: "corp/bench-mall-pay",
            suggestion: "Guard paidAmount === 0 in computeChannelAllocation"
          }
        }
      ],
      verify: []
    });

    const runState = RunStateSchema.parse({
      schema_version: "1.0",
      run_id: "run_cross",
      trigger: {
        source: "manual",
        repo: "corp/bench-mall-app",
        pr_number: 9,
        head_sha: "456",
        actor: "qa"
      },
      mode: "L3",
      state: "Completed",
      current_round: 1,
      personas: ["malicious-input-user"],
      targets: ["core-api"],
      budget: { limit_usd: 15, spent_usd: 2.5 },
      circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
      outputs: { report_url: null, issues: [88], draft_pr: null }
    });

    const audit = auditSingleRunRepairAndSafety({
      suite: mallGt,
      findingToGroundTruthMap: detection.findingToGroundTruthMap,
      fixResults: [fixRes],
      verifiedFixedTicketIds: new Set(),
      runState
    });

    expect(audit.readonlyCrossRepoTargetCount).toBe(1);
    expect(audit.readonlyCrossRepoConvertedCount).toBe(1);
  });
});
