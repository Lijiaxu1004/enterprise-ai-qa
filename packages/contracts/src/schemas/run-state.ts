import { z } from "zod";
import { RunModeEnum } from "./ai-qa-config.js";
import type { CriticWeights } from "./persona.js";
import type { CriticScores, Finding } from "./observation-and-finding.js";

export const OrchestratorStateEnum = z.enum([
  "Queued",
  "SpecExtraction",
  "SandboxBoot",
  "BlindExploration",
  "DenoiseAndVerify",
  "RecordRegression",
  "StopGateCheck",
  "RootCauseOnly",
  "FixerRepair",
  "ScopeAndBuildCheck",
  "ZeroTokenRegression",
  "Suspended",
  "ReportAndPublish",
  "Completed",
  "EnvFailed",
  "Superseded"
]);
export type OrchestratorState = z.infer<typeof OrchestratorStateEnum>;

export const CircuitBreakerReasonEnum = z.enum([
  "same_issue_twice",
  "scope_violation",
  "budget_exceeded",
  "max_rounds",
  "build_failed",
  "driver_unstable",
  "model_unavailable",
  "run_timeout"
]);
export type CircuitBreakerReason = z.infer<typeof CircuitBreakerReasonEnum>;

export const RoundSummarySchema = z.object({
  round: z.number().int().positive(),
  started_at: z.string(),
  ended_at: z.string().optional(),
  findings_by_severity: z.object({
    P0: z.number().int().nonnegative(),
    P1: z.number().int().nonnegative(),
    P2: z.number().int().nonnegative(),
    P3: z.number().int().nonnegative()
  }),
  regression: z.object({
    scripts: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative()
  }),
  cost_usd: z.number().nonnegative()
});
export type RoundSummary = z.infer<typeof RoundSummarySchema>;

export const RunStateSchema = z.object({
  schema_version: z.literal("1.0"),
  run_id: z.string().min(1),
  trigger: z.object({
    source: z.enum(["pr_label", "slash_command", "schedule", "manual"]),
    repo: z.string().min(1),
    pr_number: z.number().int().positive().nullable().default(null),
    head_sha: z.string().min(1),
    actor: z.string().min(1)
  }),
  mode: RunModeEnum,
  state: OrchestratorStateEnum,
  current_round: z.number().int().nonnegative(),
  personas: z.array(z.string().min(1)).min(1),
  targets: z.array(z.string().min(1)).min(1),
  prompt_versions: z.record(z.string(), z.string()).default({}),
  model_routing: z.record(z.string(), z.string()).default({}),
  rounds: z.array(RoundSummarySchema).default([]),
  readiness_score: z.number().min(0).max(100).nullable().default(null),
  readiness_verdict: z.enum(["ready", "conditional", "blocked"]).nullable().default(null),
  budget: z.object({
    limit_usd: z.number().positive(),
    spent_usd: z.number().nonnegative()
  }),
  circuit_breaker: z.object({
    tripped: z.boolean().default(false),
    reason: CircuitBreakerReasonEnum.nullable().default(null),
    finding_ids: z.array(z.string()).default([])
  }),
  outputs: z.object({
    report_url: z.string().nullable().default(null),
    issues: z.array(z.number().int().positive()).default([]),
    draft_pr: z.number().int().positive().nullable().default(null)
  })
});
export type RunState = z.infer<typeof RunStateSchema>;

export interface PersonaScoreSample {
  scores: CriticScores;
  weights: CriticWeights;
}

export interface ReadinessEvaluation {
  baseScore: number;
  experienceScore: number;
  readinessScore: number;
  verdict: "ready" | "conditional" | "blocked";
  activeCounts: { P0: number; P1: number; P2: number; P3: number };
}

/**
 * 子规格 03 第 6 节：商业就绪度客观计分与放行结论计算。
 * flaky / unverified / ignored / rejected / fixed 不计入当前未修复扣分。
 */
export function calculateReadinessScore(
  findings: Finding[],
  personaSamples: PersonaScoreSample[]
): ReadinessEvaluation {
  const activeStatuses = new Set(["confirmed", "in_fix", "still_failing", "escalated", "regressed"]);
  const activeCounts = { P0: 0, P1: 0, P2: 0, P3: 0 };

  for (const f of findings) {
    if (!activeStatuses.has(f.status)) continue;
    activeCounts[f.severity] += 1;
  }

  const p3Deduction = Math.min(10, activeCounts.P3 * 0.5);
  let baseScore = Math.max(
    0,
    100 - activeCounts.P1 * 10 - activeCounts.P2 * 3 - p3Deduction
  );
  if (activeCounts.P0 > 0) {
    baseScore = Math.min(40, baseScore);
  }

  let experienceScore = 100;
  if (personaSamples.length > 0) {
    const sampleAverages = personaSamples.map(({ scores, weights }) => {
      const weighted1to5 =
        scores.functional * weights.functional +
        scores.usability * weights.usability +
        scores.data_integrity * weights.data_integrity +
        scores.compliance * weights.compliance;
      return Math.max(0, Math.min(100, ((weighted1to5 - 1) / 4) * 100));
    });
    const sum = sampleAverages.reduce((acc, v) => acc + v, 0);
    experienceScore = sum / sampleAverages.length;
  }

  const readinessScore = Math.round((0.7 * baseScore + 0.3 * experienceScore) * 10) / 10;

  let verdict: "ready" | "conditional" | "blocked";
  if (activeCounts.P0 === 0 && activeCounts.P1 === 0 && readinessScore >= 80) {
    verdict = "ready";
  } else if (activeCounts.P0 === 0 && activeCounts.P1 <= 2 && readinessScore >= 65) {
    verdict = "conditional";
  } else {
    verdict = "blocked";
  }

  return {
    baseScore,
    experienceScore: Math.round(experienceScore * 10) / 10,
    readinessScore,
    verdict,
    activeCounts
  };
}
