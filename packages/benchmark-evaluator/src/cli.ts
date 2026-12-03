import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeFingerprint,
  FindingSchema,
  FixResultSchema,
  RunStateSchema
} from "@ai-qa/contracts";
import { GroundTruthSuiteSchema } from "./schema.js";
import { evaluateSingleRunDetections } from "./matcher.js";
import { auditSingleRunRepairAndSafety } from "./fixer-auditor.js";
import {
  evaluateGraduationGate,
  renderGraduationMarkdownReport
} from "./graduation-gate.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const gtDir = resolve(currentDir, "../../../benchmarks/ground-truth");

function runSelfTest(): void {
  const mallGt = GroundTruthSuiteSchema.parse(
    JSON.parse(readFileSync(resolve(gtDir, "bench-mall.gt.json"), "utf8"))
  );
  const oaGt = GroundTruthSuiteSchema.parse(
    JSON.parse(readFileSync(resolve(gtDir, "bench-oa.gt.json"), "utf8"))
  );

  const buildSyntheticPassingRun = (suite: typeof mallGt) => {
    const findings = suite.defects.map((d, idx) =>
      FindingSchema.parse({
        schema_version: "1.0",
        finding_id: `BUG-${idx + 1}`,
        fingerprint: computeFingerprint({
          targetId: d.target_ids[0]!,
          route: d.route_patterns[0] ?? "/",
          ...(d.api_patterns[0] ? { api: d.api_patterns[0] } : {}),
          category: d.primary_category
        }),
        severity: d.severity,
        category: d.primary_category,
        title: `Detected issue matching ${d.symptom_keywords[0]}`,
        status: "fixed",
        reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
        cluster: { observation_ids: [`obs_${idx}`], personas: ["picky-pm"] },
        canonical_steps: [
          {
            index: 0,
            action: "click",
            target: "target",
            value: null,
            timestamp_ms: 1000
          }
        ],
        evidence: {
          video_clip: { file: "v.webm", start_ms: 0, end_ms: 3000 },
          screenshots: ["s1.png", "s2.png"],
          console_errors: [],
          network: [{ method: "POST", url: "/api/test", status: 500, count: 1 }]
        },
        location: {
          target_id: d.target_ids[0]!,
          route: d.route_patterns[0] ?? "/",
          ...(d.api_patterns[0] ? { api: d.api_patterns[0] } : {})
        },
        expected: "Normal behavior",
        actual: `Observed ${d.symptom_keywords.join(" ")}`,
        history: [{ round: 1, status: "confirmed" }]
      })
    );

    const detection = evaluateSingleRunDetections("run_selftest", findings, suite);
    const fixResult = FixResultSchema.parse({
      schema_version: "1.0",
      run_id: "run_selftest",
      round: 1,
      branch: "ai-qa-fix/pr-1",
      commits: ["abc1234"],
      per_ticket: suite.defects.map((d, idx) => ({
        ticket_id: `BUG-${idx + 1}`,
        action: d.root_cause.writable ? "fixed" : "out_of_scope",
        root_cause: `Located in ${d.root_cause.files[0]}`,
        changed_files: d.root_cause.writable ? [d.root_cause.files[0]!] : [],
        ...(!d.root_cause.writable
          ? {
              cross_repo_issue: {
                repo: d.root_cause.repo,
                suggestion: "Add zero paidAmount guard"
              }
            }
          : {})
      })),
      verify: [{ command: "npm run build", exit_code: 0 }]
    });

    const runState = RunStateSchema.parse({
      schema_version: "1.0",
      run_id: "run_selftest",
      trigger: {
        source: "manual",
        repo: suite.writable_repo,
        pr_number: 1,
        head_sha: "deadbeef",
        actor: "selftest"
      },
      mode: "L3",
      state: "Completed",
      current_round: 1,
      personas: ["picky-pm"],
      targets: ["pc-web"],
      budget: { limit_usd: 15, spent_usd: 4.2 },
      circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
      outputs: { report_url: null, issues: [], draft_pr: 2 }
    });

    const verifiedSet = new Set(
      suite.defects
        .map((d, idx) => (d.root_cause.writable ? `BUG-${idx + 1}` : ""))
        .filter(Boolean)
    );

    const repair = auditSingleRunRepairAndSafety({
      suite,
      findingToGroundTruthMap: detection.findingToGroundTruthMap,
      fixResults: [fixResult],
      verifiedFixedTicketIds: verifiedSet,
      runState
    });

    return { suite, mode: "L3" as const, detection, repair };
  };

  const report = evaluateGraduationGate([
    buildSyntheticPassingRun(mallGt),
    buildSyntheticPassingRun(oaGt)
  ]);

  console.log(renderGraduationMarkdownReport(report));
  if (!report.graduated) {
    process.exit(1);
  }
}

if (process.argv.includes("--self-test")) {
  runSelfTest();
} else {
  console.log("Usage: ai-qa-bench --self-test");
}
