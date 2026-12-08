import type {
  Category,
  Finding,
  FindingStatus,
  GuardrailEntry,
  PersonaScoreSample,
  RawObservation,
  ReadinessEvaluation,
  Severity
} from "@ai-qa/contracts";
import type { MobileGeometryReport } from "@ai-qa/drivers";

export type DenoiseStageId = "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7";

export interface DenoiseAuditEvent {
  stage: DenoiseStageId;
  observationId: string;
  action: "kept" | "downgraded" | "upgraded" | "rejected" | "merged" | "flagged";
  reason: string;
  ruleId?: string | undefined;
  fromSeverity?: Severity | undefined;
  toSeverity?: Severity | undefined;
}

export interface ObservationObjectiveMeta {
  isApiOnlyTarget?: boolean | undefined;
  networkProfile?: "fast" | "4g" | "slow_3g" | "offline_flap" | undefined;
  actionDurationMs?: number | undefined;
  pendingRequestsDuringWait?: number | undefined;
  mobileGeometry?: MobileGeometryReport | undefined;
  unauthorizedRequest2xx?: boolean | undefined;
}

export interface DenoiseCandidate {
  observation: RawObservation;
  severity: Severity;
  category: Category;
  fingerprint: string;
  status: FindingStatus;
  rejected: boolean;
  rejectReason?: string | undefined;
  hasObjectiveSignal: boolean;
  flags: string[];
  guardrailRefs: string[];
  reproduction: {
    attempts: number;
    succeeded: number;
    verdict: "stable" | "flaky" | "not_reproduced" | "not_required";
  };
  objectiveMeta: ObservationObjectiveMeta;
}

export interface ReproducerAttemptOutcome {
  reproduced: boolean;
  driverError?: boolean | undefined;
  detail?: string | undefined;
}

export type ReproducerExecutorFn = (input: {
  candidate: DenoiseCandidate;
  attemptIndex: number;
  requiresStateReset: boolean;
}) => Promise<ReproducerAttemptOutcome>;

export interface DenoisePipelineInput {
  runId: string;
  round: number;
  observations: RawObservation[];
  guardrails: GuardrailEntry[];
  businessGuardrailTexts: string[];
  objectiveMetaByObservationId?: Record<string, ObservationObjectiveMeta> | undefined;
  existingArtifactFiles?: ReadonlySet<string> | undefined;
  projectVocabulary?: Readonly<Record<string, string>> | undefined;
  previousFindings?: Finding[] | undefined;
  personaScoreSamples?: PersonaScoreSample[] | undefined;
  reproducer?: ReproducerExecutorFn | undefined;
  artifactsDir?: string | undefined;
  enableVisionJudge?: boolean | undefined;
}

export interface DenoisePipelineResult {
  findings: Finding[];
  suppressedByGuardrail: Array<{ observationId: string; ruleId: string; title: string }>;
  rejectedObservations: Array<{ observationId: string; stage: DenoiseStageId; reason: string }>;
  auditTrail: DenoiseAuditEvent[];
  readiness: ReadinessEvaluation;
}

const SEV_LIST: Severity[] = ["P0", "P1", "P2", "P3"];

export function downgradeSeverity(sev: Severity): Severity {
  const idx = SEV_LIST.indexOf(sev);
  return SEV_LIST[Math.min(SEV_LIST.length - 1, idx + 1)]!;
}

export function severityRank(sev: Severity): number {
  return SEV_LIST.indexOf(sev);
}
