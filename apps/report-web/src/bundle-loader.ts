import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import type { Finding, FixResult, RunState } from "@ai-qa/contracts";

export interface TimelineStepEntry {
  stepIndex: number;
  timestampMs: number;
  route: string;
  action: string;
  target: string;
  value?: string | null | undefined;
  fastThought: string;
  expected?: string | undefined;
  outcome?: string | undefined;
  slowCritique?: string | undefined;
  screenshot?: string | undefined;
  clickPoint?: { xPct: number; yPct: number } | undefined;
  consoleErrors?: string[] | undefined;
  networkAlerts?: string[] | undefined;
}

export interface PersonaTimelineBundle {
  personaId: string;
  displayName: string;
  videoFile?: string | undefined;
  abortedReason?: string | undefined;
  discoveredRoutes?: string[] | undefined;
  visitedRoutes?: string[] | undefined;
  steps: TimelineStepEntry[];
}

export interface SuppressedGuardrailRecord {
  observationId: string;
  ruleId: string;
  title: string;
}

export interface RegressionAuditRecord {
  total: number;
  passed: number;
  failed: number;
  scripts: Array<{
    fingerprint: string;
    filename: string;
    passed: boolean;
    reason?: string | undefined;
  }>;
}

export interface RunReportBundle {
  runState: RunState;
  findings: Finding[];
  fixResults: FixResult[];
  timelines: PersonaTimelineBundle[];
  suppressedByGuardrail: SuppressedGuardrailRecord[];
  regressionAudit: RegressionAuditRecord;
  dimensionScores: {
    functional: number;
    usability: number;
    data_integrity: number;
    compliance: number;
  };
  beforeAfterPairs: Record<string, { beforeShot: string; afterShot: string }>;
}

export interface RunSummaryItem {
  runId: string;
  repo: string;
  mode: string;
  state: string;
  readinessScore: number | null;
  verdict: string | null;
  spentUsd: number;
}

function readJsonIfExists<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

function isSafeRunId(runId: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(runId) && !runId.includes("..");
}

export function listRunSummaries(artifactsRoot: string): RunSummaryItem[] {
  const runsDir = resolve(artifactsRoot, "runs");
  if (!existsSync(runsDir)) return [];

  const summaries: RunSummaryItem[] = [];
  for (const entry of readdirSync(runsDir)) {
    if (!isSafeRunId(entry)) continue;
    const stateFile = join(runsDir, entry, "run_state.json");
    if (!existsSync(stateFile)) continue;
    try {
      const state = JSON.parse(readFileSync(stateFile, "utf8")) as RunState;
      summaries.push({
        runId: state.run_id,
        repo: state.trigger.repo,
        mode: state.mode,
        state: state.state,
        readinessScore: state.readiness_score,
        verdict: state.readiness_verdict,
        spentUsd: state.budget.spent_usd
      });
    } catch {
      // ignore corrupted run directories
    }
  }

  return summaries.sort((a, b) => b.runId.localeCompare(a.runId));
}

export function loadRunReportBundle(
  artifactsRoot: string,
  runId: string
): RunReportBundle | null {
  if (!isSafeRunId(runId)) return null;
  const runDir = resolve(artifactsRoot, "runs", runId);
  const statePath = join(runDir, "run_state.json");
  if (!existsSync(statePath)) return null;

  const runState = JSON.parse(readFileSync(statePath, "utf8")) as RunState;
  const findings = readJsonIfExists<Finding[]>(join(runDir, "findings.json"), []);
  const fixResults = readJsonIfExists<FixResult[]>(join(runDir, "fix_results.json"), []);
  const timelines = readJsonIfExists<PersonaTimelineBundle[]>(
    join(runDir, "timeline.json"),
    []
  );
  const suppressedByGuardrail = readJsonIfExists<SuppressedGuardrailRecord[]>(
    join(runDir, "suppressed_guardrails.json"),
    []
  );
  const regressionAudit = readJsonIfExists<RegressionAuditRecord>(
    join(runDir, "regression.json"),
    { total: 0, passed: 0, failed: 0, scripts: [] }
  );
  const dimensionScores = readJsonIfExists(join(runDir, "dimension_scores.json"), {
    functional: 80,
    usability: 78,
    data_integrity: 85,
    compliance: 92
  });
  const beforeAfterPairs = readJsonIfExists<
    Record<string, { beforeShot: string; afterShot: string }>
  >(join(runDir, "before_after.json"), {});

  return {
    runState,
    findings,
    fixResults,
    timelines,
    suppressedByGuardrail,
    regressionAudit,
    dimensionScores,
    beforeAfterPairs
  };
}

/**
 * 严格防目录穿越的只读产物路径解析器。
 */
export function resolveSafeArtifactFile(
  artifactsRoot: string,
  runId: string,
  relPath: string
): string | null {
  if (!isSafeRunId(runId)) return null;
  let decoded = relPath;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (decoded.includes("..") || decoded.includes("\0")) {
    return null;
  }
  const runDir = resolve(artifactsRoot, "runs", runId);
  const cleaned = normalize(decoded);
  const full = resolve(runDir, cleaned);

  if (!full.startsWith(runDir + "\\") && !full.startsWith(runDir + "/")) {
    return null;
  }
  if (!existsSync(full) || !statSync(full).isFile()) {
    return null;
  }
  return full;
}
