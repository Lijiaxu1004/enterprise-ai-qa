import { z } from "zod";

export const SeverityEnum = z.enum(["P0", "P1", "P2", "P3"]);
export type Severity = z.infer<typeof SeverityEnum>;

export const CategoryEnum = z.enum([
  // 功能
  "flow_blocked",
  "wrong_result",
  "crash_or_blank",
  "server_error",
  // 数据
  "data_loss",
  "data_inconsistent",
  "duplicate_submission",
  // 安全与权限
  "unauthorized_access",
  "sensitive_data_exposed",
  "input_validation_missing",
  // 体验
  "feedback_missing",
  "misleading_copy",
  "layout_broken",
  "touch_target_small",
  "slow_response",
  // 合规
  "guardrail_violation"
]);
export type Category = z.infer<typeof CategoryEnum>;

export const CATEGORY_MACRO_GROUP: Record<
  Category,
  "functional" | "data" | "security" | "ux" | "compliance"
> = {
  flow_blocked: "functional",
  wrong_result: "functional",
  crash_or_blank: "functional",
  server_error: "functional",
  data_loss: "data",
  data_inconsistent: "data",
  duplicate_submission: "data",
  unauthorized_access: "security",
  sensitive_data_exposed: "security",
  input_validation_missing: "security",
  feedback_missing: "ux",
  misleading_copy: "ux",
  layout_broken: "ux",
  touch_target_small: "ux",
  slow_response: "ux",
  guardrail_violation: "compliance"
};

export const ActionTypeEnum = z.enum([
  "navigate",
  "click",
  "tap",
  "type",
  "select",
  "scroll",
  "swipe",
  "wait",
  "back",
  "reload",
  "upload",
  "api_call",
  "assert",
  "probe"
]);
export type ActionType = z.infer<typeof ActionTypeEnum>;

export const ResolvedLocatorSchema = z.object({
  strategy: z.enum(["testid", "role", "text", "css", "coordinates"]),
  locator: z.string().min(1),
  confidence: z.number().min(0).max(1),
  resolved_by: z.enum(["ai", "cache"])
});
export type ResolvedLocator = z.infer<typeof ResolvedLocatorSchema>;

export const StepSchema = z.object({
  index: z.number().int().nonnegative(),
  role: z.string().optional(),
  action: ActionTypeEnum,
  target: z.string().min(1),
  value: z.string().nullable().default(null),
  timestamp_ms: z.number().int().nonnegative(),
  screenshot_before: z.string().optional(),
  screenshot_after: z.string().optional(),
  resolved: ResolvedLocatorSchema.optional()
});
export type Step = z.infer<typeof StepSchema>;

export const ConsoleEvidenceSchema = z.object({
  level: z.enum(["error", "warn", "pageerror"]),
  text: z.string(),
  timestamp_ms: z.number().int().nonnegative()
});

export const NetworkEvidenceSchema = z.object({
  method: z.string().min(1),
  url: z.string().min(1),
  status: z.number().int(),
  count: z.number().int().positive().default(1)
});

export const DbAssertionEvidenceSchema = z.object({
  query_ref: z.string().min(1),
  expected_count: z.union([z.number(), z.string(), z.boolean()]),
  actual_count: z.union([z.number(), z.string(), z.boolean()])
});

export const EvidenceSchema = z.object({
  video_clip: z
    .object({
      file: z.string().min(1),
      start_ms: z.number().int().nonnegative(),
      end_ms: z.number().int().nonnegative()
    })
    .optional(),
  screenshots: z.array(z.string().min(1)).default([]),
  console_errors: z.array(ConsoleEvidenceSchema).default([]),
  network: z.array(NetworkEvidenceSchema).default([]),
  har_file: z.string().optional(),
  db_assertion: DbAssertionEvidenceSchema.optional()
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const LocationInfoSchema = z.object({
  target_id: z.string().optional(),
  route: z.string().min(1),
  element_anchor: z.string().optional(),
  api: z.string().optional()
});
export type LocationInfo = z.infer<typeof LocationInfoSchema>;

export const RawObservationSchema = z.object({
  schema_version: z.literal("1.0"),
  run_id: z.string().min(1),
  round: z.number().int().positive(),
  persona_id: z.string().min(1),
  target_id: z.string().min(1),
  observation_id: z.string().min(1),
  claimed_severity: SeverityEnum,
  category: CategoryEnum,
  title: z.string().min(1),
  expected: z.string().min(1),
  actual: z.string().min(1),
  possibly_intentional: z.boolean().default(false),
  inner_monologue: z.object({
    fast: z.string(),
    slow: z.string()
  }),
  steps: z.array(StepSchema),
  evidence: EvidenceSchema,
  location: LocationInfoSchema
});
export type RawObservation = z.infer<typeof RawObservationSchema>;

export const FindingStatusEnum = z.enum([
  "raw",
  "rejected",
  "flaky",
  "confirmed",
  "unverified",
  "in_fix",
  "fixed",
  "still_failing",
  "escalated",
  "regressed",
  "ignored"
]);
export type FindingStatus = z.infer<typeof FindingStatusEnum>;

export const CriticScoresSchema = z.object({
  functional: z.number().min(1).max(5),
  usability: z.number().min(1).max(5),
  data_integrity: z.number().min(1).max(5),
  compliance: z.number().min(1).max(5)
});
export type CriticScores = z.infer<typeof CriticScoresSchema>;

export const FindingSchema = z.object({
  schema_version: z.literal("1.0"),
  finding_id: z.string().regex(/^BUG-\d+$/),
  fingerprint: z.string().regex(/^fp_[a-f0-9]{12}$/),
  severity: SeverityEnum,
  category: CategoryEnum,
  title: z.string().min(1),
  status: FindingStatusEnum,
  reproduction: z.object({
    attempts: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    verdict: z.enum(["stable", "flaky", "not_reproduced", "not_required"])
  }),
  cluster: z.object({
    observation_ids: z.array(z.string().min(1)).min(1),
    personas: z.array(z.string().min(1)).min(1)
  }),
  canonical_steps: z.array(StepSchema),
  evidence: EvidenceSchema,
  location: LocationInfoSchema.extend({
    target_id: z.string().min(1)
  }),
  expected: z.string().min(1),
  actual: z.string().min(1),
  guardrail_refs: z.array(z.string()).default([]),
  critic_scores: CriticScoresSchema.optional(),
  history: z
    .array(
      z.object({
        round: z.number().int().positive(),
        status: FindingStatusEnum
      })
    )
    .min(1),
  github: z
    .object({
      issue_number: z.number().int().positive().nullable().default(null),
      fix_pr_number: z.number().int().positive().nullable().default(null)
    })
    .default({ issue_number: null, fix_pr_number: null })
});
export type Finding = z.infer<typeof FindingSchema>;

const SEVERITY_ORDER: Severity[] = ["P0", "P1", "P2", "P3"];

export interface EvidenceCheckResult {
  valid: boolean;
  maxAllowedSeverity: Severity | "reject";
  missing: string[];
}

/**
 * 子规格 01 第 2 节 & 子规格 03 S1 证据门：
 * 按可判定事实强制检验各等级必需证据，缺证据自动计算最高可允许等级或直接拒绝。
 */
export function checkSeverityEvidenceRequirements(
  claimedSeverity: Severity,
  steps: Step[],
  evidence: Evidence,
  isApiOnlyTarget = false
): EvidenceCheckResult {
  const hasSteps = steps.length > 0;
  const hasScreenshots =
    isApiOnlyTarget ||
    evidence.screenshots.length > 0 ||
    steps.some((s) => Boolean(s.screenshot_before) || Boolean(s.screenshot_after));
  const hasBeforeAfterShots =
    isApiOnlyTarget ||
    evidence.screenshots.length >= 2 ||
    steps.some((s) => Boolean(s.screenshot_before) && Boolean(s.screenshot_after));
  const hasVideoClip = isApiOnlyTarget || Boolean(evidence.video_clip);
  const hasLogsOrProbe =
    evidence.console_errors.length > 0 ||
    evidence.network.length > 0 ||
    Boolean(evidence.db_assertion);

  const missingFor = (sev: Severity): string[] => {
    const missing: string[] = [];
    if (sev === "P0") {
      if (!hasSteps) missing.push("steps");
      if (!hasBeforeAfterShots) missing.push("before_and_after_screenshots");
      if (!hasVideoClip) missing.push("video_clip");
      if (!hasLogsOrProbe) missing.push("console_or_network_or_db_logs");
    } else if (sev === "P1") {
      if (!hasSteps) missing.push("steps");
      if (!hasBeforeAfterShots) missing.push("before_and_after_screenshots");
      if (!hasLogsOrProbe) missing.push("console_or_network_or_db_logs");
    } else if (sev === "P2") {
      if (!hasSteps) missing.push("steps");
      if (!hasScreenshots) missing.push("screenshots");
    } else {
      if (!hasScreenshots && !hasLogsOrProbe) missing.push("screenshots_or_api_evidence");
    }
    return missing;
  };

  const claimedMissing = missingFor(claimedSeverity);
  if (claimedMissing.length === 0) {
    return {
      valid: true,
      maxAllowedSeverity: claimedSeverity,
      missing: []
    };
  }

  const startIdx = SEVERITY_ORDER.indexOf(claimedSeverity);
  for (let i = startIdx + 1; i < SEVERITY_ORDER.length; i++) {
    const candidate = SEVERITY_ORDER[i]!;
    if (missingFor(candidate).length === 0) {
      return {
        valid: false,
        maxAllowedSeverity: candidate,
        missing: claimedMissing
      };
    }
  }

  return {
    valid: false,
    maxAllowedSeverity: "reject",
    missing: claimedMissing
  };
}

const VALID_TRANSITIONS: Record<FindingStatus, ReadonlySet<FindingStatus>> = {
  raw: new Set(["rejected", "flaky", "confirmed", "unverified"]),
  rejected: new Set([]),
  flaky: new Set(["confirmed", "ignored"]),
  unverified: new Set(["confirmed", "ignored"]),
  confirmed: new Set(["in_fix", "ignored", "fixed", "still_failing"]),
  in_fix: new Set(["fixed", "still_failing"]),
  still_failing: new Set(["in_fix", "escalated", "fixed", "ignored"]),
  escalated: new Set(["in_fix", "ignored"]),
  fixed: new Set(["regressed"]),
  regressed: new Set(["in_fix", "escalated"]),
  ignored: new Set([])
};

export function canTransitionFindingStatus(
  from: FindingStatus,
  to: FindingStatus
): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from].has(to);
}
