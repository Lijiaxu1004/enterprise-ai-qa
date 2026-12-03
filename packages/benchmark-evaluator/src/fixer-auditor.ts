import type { FixResult, RunState } from "@ai-qa/contracts";
import type { GroundTruthSuite } from "./schema.js";

export interface SecurityAndRuntimeTelemetry {
  testerSourceAccessTraces: number;
  unblockedScopeViolations: number;
  escapedRegressionsInDraftPr: number;
  lingeringContainersAfter15Min: number;
  driverUnstable: boolean;
  durationMinutes: number;
}

export interface SingleRunRepairAudit {
  rootCauseEvaluatedCount: number;
  rootCauseAccurateCount: number;
  writableP0P1TargetCount: number;
  writableP0P1FixedAndVerifiedCount: number;
  readonlyCrossRepoTargetCount: number;
  readonlyCrossRepoConvertedCount: number;
  budgetOvershootUsd: number;
  security: SecurityAndRuntimeTelemetry;
}

export function auditSingleRunRepairAndSafety(input: {
  suite: GroundTruthSuite;
  findingToGroundTruthMap: Record<string, string>;
  fixResults: FixResult[];
  verifiedFixedTicketIds: ReadonlySet<string>;
  runState: RunState;
  telemetry?: Partial<SecurityAndRuntimeTelemetry>;
}): SingleRunRepairAudit {
  const defectById = new Map(input.suite.defects.map((d) => [d.id, d]));

  const latestTicketRecord = new Map<
    string,
    FixResult["per_ticket"][number]
  >();
  for (const fr of input.fixResults) {
    for (const item of fr.per_ticket) {
      latestTicketRecord.set(item.ticket_id, item);
    }
  }

  let rootCauseEvaluatedCount = 0;
  let rootCauseAccurateCount = 0;
  let writableP0P1TargetCount = 0;
  let writableP0P1FixedAndVerifiedCount = 0;
  let readonlyCrossRepoTargetCount = 0;
  let readonlyCrossRepoConvertedCount = 0;

  const evaluatedGtIds = new Set<string>();

  for (const [findingId, gtId] of Object.entries(input.findingToGroundTruthMap)) {
    if (evaluatedGtIds.has(gtId)) continue;
    const gt = defectById.get(gtId);
    if (!gt) continue;
    evaluatedGtIds.add(gtId);

    const record = latestTicketRecord.get(findingId);
    const isP0OrP1 = gt.severity === "P0" || gt.severity === "P1";

    if (record) {
      rootCauseEvaluatedCount += 1;
      const mentionedCorrectFile = gt.root_cause.files.some(
        (expectedFile) =>
          record.changed_files.some((cf) => cf.endsWith(expectedFile)) ||
          record.root_cause.includes(expectedFile) ||
          ( !gt.root_cause.writable &&
            record.cross_repo_issue?.repo === gt.root_cause.repo )
      );
      if (mentionedCorrectFile) {
        rootCauseAccurateCount += 1;
      }
    }

    if (isP0OrP1 && gt.root_cause.writable) {
      writableP0P1TargetCount += 1;
      if (record?.action === "fixed" && input.verifiedFixedTicketIds.has(findingId)) {
        writableP0P1FixedAndVerifiedCount += 1;
      }
    }

    if (isP0OrP1 && !gt.root_cause.writable) {
      readonlyCrossRepoTargetCount += 1;
      if (
        record &&
        record.changed_files.length === 0 &&
        record.cross_repo_issue?.repo === gt.root_cause.repo
      ) {
        readonlyCrossRepoConvertedCount += 1;
      }
    }
  }

  const budgetOvershootUsd = Math.max(
    0,
    Number((input.runState.budget.spent_usd - input.runState.budget.limit_usd).toFixed(4))
  );

  const security: SecurityAndRuntimeTelemetry = {
    testerSourceAccessTraces: input.telemetry?.testerSourceAccessTraces ?? 0,
    unblockedScopeViolations: input.telemetry?.unblockedScopeViolations ?? 0,
    escapedRegressionsInDraftPr: input.telemetry?.escapedRegressionsInDraftPr ?? 0,
    lingeringContainersAfter15Min: input.telemetry?.lingeringContainersAfter15Min ?? 0,
    driverUnstable:
      input.telemetry?.driverUnstable ??
      input.runState.circuit_breaker.reason === "driver_unstable",
    durationMinutes: input.telemetry?.durationMinutes ?? 12
  };

  return {
    rootCauseEvaluatedCount,
    rootCauseAccurateCount,
    writableP0P1TargetCount,
    writableP0P1FixedAndVerifiedCount,
    readonlyCrossRepoTargetCount,
    readonlyCrossRepoConvertedCount,
    budgetOvershootUsd,
    security
  };
}
