import { z } from "zod";
import {
  ActionTypeEnum,
  CategoryEnum,
  ConsoleEvidenceSchema,
  DbAssertionEvidenceSchema,
  type Finding,
  NetworkEvidenceSchema,
  SeverityEnum
} from "./observation-and-finding.js";

export const RepairScopeSchema = z.object({
  writable_repo: z.string().min(1),
  allowed_paths: z.array(z.string().min(1)).min(1),
  forbidden_paths: z.array(z.string().min(1)).default([]),
  readonly_repos: z.array(z.string().min(1)).default([])
});
export type RepairScope = z.infer<typeof RepairScopeSchema>;

export const PreviousAttemptSchema = z.object({
  round: z.number().int().positive(),
  summary: z.string().min(1),
  result: z.enum(["still_failing", "regressed", "build_failed"])
});
export type PreviousAttempt = z.infer<typeof PreviousAttemptSchema>;

export const SanitizedStepSchema = z.object({
  index: z.number().int().nonnegative(),
  role: z.string().optional(),
  action: ActionTypeEnum,
  target: z.string().min(1),
  value: z.string().nullable().default(null)
});
export type SanitizedStep = z.infer<typeof SanitizedStepSchema>;

export const FixTicketItemSchema = z
  .object({
    ticket_id: z.string().regex(/^BUG-\d+$/),
    fingerprint: z.string().regex(/^fp_[a-f0-9]{12}$/),
    severity: z.enum(["P0", "P1", "P2"]),
    category: CategoryEnum,
    title: z.string().min(1),
    expected: z.string().min(1),
    actual: z.string().min(1),
    steps: z.array(SanitizedStepSchema),
    evidence_summary: z.object({
      screenshots: z.array(z.string()),
      console_errors: z.array(ConsoleEvidenceSchema),
      network: z.array(NetworkEvidenceSchema),
      db_assertion: DbAssertionEvidenceSchema.optional()
    }),
    location_hint: z.object({
      route: z.string().min(1),
      api: z.string().optional()
    }),
    previous_attempts: z.array(PreviousAttemptSchema).default([])
  })
  .strict();
export type FixTicketItem = z.infer<typeof FixTicketItemSchema>;

export const FixTicketPayloadSchema = z
  .object({
    schema_version: z.literal("1.0"),
    run_id: z.string().min(1),
    round: z.number().int().positive(),
    repair_scope: RepairScopeSchema,
    tickets: z.array(FixTicketItemSchema)
  })
  .strict();
export type FixTicketPayload = z.infer<typeof FixTicketPayloadSchema>;

/**
 * 子规格 01 第 10 节：从 Finding 投影生成 qa_feedback.json。
 * 强制剥离：persona_id、cluster、inner_monologue、critic_scores、guardrail_refs、定位器缓存细节，
 * 并自动排除 P3 建议及非待修复状态的条目。
 */
export function projectFindingsToFixTicket(input: {
  runId: string;
  round: number;
  repairScope: RepairScope;
  findings: Finding[];
  includeP2?: boolean;
  previousAttemptsByFingerprint?: Record<string, PreviousAttempt[]>;
}): FixTicketPayload {
  const actionableStatuses = new Set(["confirmed", "in_fix", "still_failing", "regressed"]);
  const allowedSeverities = new Set(input.includeP2 ? ["P0", "P1", "P2"] : ["P0", "P1"]);

  const severityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

  const selected = input.findings
    .filter(
      (f) => actionableStatuses.has(f.status) && allowedSeverities.has(f.severity)
    )
    .sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9));

  const tickets: FixTicketItem[] = selected.map((f) => {
    const sanitizedSteps: SanitizedStep[] = f.canonical_steps.map((s) => ({
      index: s.index,
      ...(s.role !== undefined ? { role: s.role } : {}),
      action: s.action,
      target: s.target,
      value: s.value
    }));

    const evidenceSummary: FixTicketItem["evidence_summary"] = {
      screenshots: [...f.evidence.screenshots],
      console_errors: [...f.evidence.console_errors],
      network: [...f.evidence.network],
      ...(f.evidence.db_assertion !== undefined
        ? { db_assertion: f.evidence.db_assertion }
        : {})
    };

    const locationHint: FixTicketItem["location_hint"] = {
      route: f.location.route,
      ...(f.location.api !== undefined ? { api: f.location.api } : {})
    };

    return {
      ticket_id: f.finding_id,
      fingerprint: f.fingerprint,
      severity: f.severity as "P0" | "P1" | "P2",
      category: f.category,
      title: f.title,
      expected: f.expected,
      actual: f.actual,
      steps: sanitizedSteps,
      evidence_summary: evidenceSummary,
      location_hint: locationHint,
      previous_attempts: input.previousAttemptsByFingerprint?.[f.fingerprint] ?? []
    };
  });

  return FixTicketPayloadSchema.parse({
    schema_version: "1.0",
    run_id: input.runId,
    round: input.round,
    repair_scope: input.repairScope,
    tickets
  });
}

export const FixActionOutcomeEnum = z.enum([
  "fixed",
  "root_cause_only",
  "out_of_scope",
  "cannot_fix"
]);
export type FixActionOutcome = z.infer<typeof FixActionOutcomeEnum>;

export const FixResultSchema = z.object({
  schema_version: z.literal("1.0"),
  run_id: z.string().min(1),
  round: z.number().int().positive(),
  branch: z.string().min(1),
  commits: z.array(z.string()),
  per_ticket: z.array(
    z.object({
      ticket_id: z.string().regex(/^BUG-\d+$/),
      action: FixActionOutcomeEnum,
      root_cause: z.string().min(1),
      changed_files: z.array(z.string()).default([]),
      cross_repo_issue: z
        .object({
          repo: z.string().min(1),
          suggestion: z.string().min(1)
        })
        .optional()
    })
  ),
  verify: z.array(
    z.object({
      command: z.string().min(1),
      exit_code: z.number().int()
    })
  ),
  modified_existing_tests: z.array(z.string()).default([]),
  scope_violations: z.array(z.string()).default([])
});
export type FixResult = z.infer<typeof FixResultSchema>;

// Keep SeverityEnum referenced for re-export consistency
export { SeverityEnum };
