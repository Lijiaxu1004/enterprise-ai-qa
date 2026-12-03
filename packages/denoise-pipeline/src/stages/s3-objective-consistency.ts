import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  severityRank
} from "../types.js";

/**
 * S3 客观信号一致性（纯规则）：
 * 完整落实 docs/03 第 5 节 8 类一致性检查表，无对应硬信号的夸大报告直接拒绝或降级。
 */
export function runStage3ObjectiveConsistency(
  candidates: DenoiseCandidate[]
): { candidates: DenoiseCandidate[]; audit: DenoiseAuditEvent[] } {
  const audit: DenoiseAuditEvent[] = [];

  for (const c of candidates) {
    if (c.rejected) continue;
    const ev = c.observation.evidence;
    const meta = c.objectiveMeta;
    const cat = c.category;

    const has5xx = ev.network.some((n) => n.status >= 500);
    const hasCrashOrBlank =
      ev.console_errors.some((e) => e.level === "pageerror" || e.level === "error") ||
      /白屏|blank|crash/i.test(c.observation.actual);
    const hasWriteMulti2xx = ev.network.some(
      (n) =>
        ["POST", "PUT", "PATCH", "DELETE"].includes(n.method.toUpperCase()) &&
        n.status >= 200 &&
        n.status < 300 &&
        n.count >= 2
    );
    const hasDbMismatch =
      Boolean(ev.db_assertion) &&
      ev.db_assertion!.expected_count !== ev.db_assertion!.actual_count;

    const hasGeometrySignal =
      Boolean(meta.mobileGeometry) &&
      (meta.mobileGeometry!.hasHorizontalOverflow ||
        meta.mobileGeometry!.smallTouchTargets.length > 0 ||
        meta.mobileGeometry!.occludedInteractives.length > 0);

    if (cat === "server_error") {
      if (has5xx) {
        c.hasObjectiveSignal = true;
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = "Claimed server_error without any HTTP 5xx network evidence";
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
      continue;
    }

    if (cat === "crash_or_blank") {
      if (hasCrashOrBlank) {
        c.hasObjectiveSignal = true;
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = "Claimed crash_or_blank without uncaught exception or blank-page signal";
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
      continue;
    }

    if (cat === "slow_response") {
      const thresholdMs = meta.networkProfile === "slow_3g" ? 8000 : 3000;
      const observedMs = meta.actionDurationMs ?? 0;
      if (observedMs > thresholdMs) {
        c.hasObjectiveSignal = true;
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Claimed slow_response (${observedMs}ms <= ${thresholdMs}ms threshold)`;
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
      continue;
    }

    if (cat === "feedback_missing") {
      const okSignal =
        (meta.actionDurationMs ?? 0) >= 1000 &&
        (meta.pendingRequestsDuringWait ?? 0) > 0;
      if (okSignal) {
        c.hasObjectiveSignal = true;
      } else if (severityRank(c.severity) < severityRank("P3")) {
        const prev = c.severity;
        c.severity = "P3";
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "downgraded",
          fromSeverity: prev,
          toSeverity: "P3",
          reason: "feedback_missing lacked >=1s wait with pending requests"
        });
      }
      continue;
    }

    if (cat === "duplicate_submission" || cat === "data_inconsistent") {
      if (hasDbMismatch || hasWriteMulti2xx) {
        c.hasObjectiveSignal = true;
      } else {
        const prev = c.severity;
        if (severityRank(c.severity) < severityRank("P2")) {
          c.severity = "P2";
        }
        c.flags.push("unverified_data");
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: prev !== c.severity ? "downgraded" : "flagged",
          fromSeverity: prev,
          toSeverity: c.severity,
          reason: "No data_probes mismatch or duplicate 2xx write observed; marked unverified_data"
        });
      }
      continue;
    }

    if (cat === "unauthorized_access") {
      const has2xx =
        meta.unauthorizedRequest2xx ??
        ev.network.some((n) => n.status >= 200 && n.status < 300);
      if (has2xx) {
        c.hasObjectiveSignal = true;
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = "Claimed unauthorized_access without HTTP 2xx unauthorized response";
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
      continue;
    }

    if (cat === "layout_broken" || cat === "touch_target_small") {
      if (hasGeometrySignal) {
        c.hasObjectiveSignal = true;
      } else if (severityRank(c.severity) < severityRank("P3")) {
        const prev = c.severity;
        c.severity = "P3";
        audit.push({
          stage: "S3",
          observationId: c.observation.observation_id,
          action: "downgraded",
          fromSeverity: prev,
          toSeverity: "P3",
          reason: "Layout/touch defect lacked Driver geometry inspection signal"
        });
      }
      continue;
    }

    if (cat === "sensitive_data_exposed" || cat === "input_validation_missing") {
      if (ev.network.some((n) => n.status >= 200 && n.status < 300)) {
        c.hasObjectiveSignal = true;
      }
      continue;
    }

    if (cat === "flow_blocked" && hasGeometrySignal) {
      c.hasObjectiveSignal = true;
    }
  }

  return { candidates, audit };
}
