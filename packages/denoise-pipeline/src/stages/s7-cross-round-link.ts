import type { Finding } from "@ai-qa/contracts";
import type { DenoiseAuditEvent } from "../types.js";

/**
 * S7 跨轮关联与忽略抑制：
 * - 命中历史 ignored 指纹 -> 直接过滤不重复上报；
 * - 命中历史 fixed 指纹 -> 升级标记为 regressed（并保留原 finding_id 与历史记录）；
 * - 命中历史 confirmed / in_fix / still_failing -> 推进为 still_failing（触发连续 2 轮熔断检测基础）。
 */
export function runStage7CrossRoundLink(
  currentFindings: Finding[],
  previousFindings: Finding[],
  round: number
): { findings: Finding[]; audit: DenoiseAuditEvent[] } {
  const audit: DenoiseAuditEvent[] = [];
  if (previousFindings.length === 0) {
    return { findings: currentFindings, audit };
  }

  const prevByFp = new Map<string, Finding>();
  for (const pf of previousFindings) {
    prevByFp.set(pf.fingerprint, pf);
  }

  const linked: Finding[] = [];
  for (const cf of currentFindings) {
    const prev = prevByFp.get(cf.fingerprint);
    if (!prev) {
      linked.push(cf);
      continue;
    }

    if (prev.status === "ignored") {
      audit.push({
        stage: "S7",
        observationId: cf.cluster.observation_ids[0] ?? cf.finding_id,
        action: "rejected",
        reason: `Suppressed previously ignored fingerprint ${cf.fingerprint} (${prev.finding_id})`
      });
      continue;
    }

    let nextStatus = cf.status;
    let nextSeverity = cf.severity;

    if (prev.status === "fixed") {
      nextStatus = "regressed";
      nextSeverity = "P0";
      audit.push({
        stage: "S7",
        observationId: cf.cluster.observation_ids[0] ?? cf.finding_id,
        action: "upgraded",
        fromSeverity: cf.severity,
        toSeverity: "P0",
        reason: `Previously fixed defect ${prev.finding_id} regressed in round ${round}`
      });
    } else if (
      prev.status === "confirmed" ||
      prev.status === "in_fix" ||
      prev.status === "still_failing"
    ) {
      nextStatus = "still_failing";
      audit.push({
        stage: "S7",
        observationId: cf.cluster.observation_ids[0] ?? cf.finding_id,
        action: "flagged",
        reason: `Defect ${prev.finding_id} still failing in round ${round}`
      });
    }

    linked.push({
      ...cf,
      finding_id: prev.finding_id,
      severity: nextSeverity,
      status: nextStatus,
      github: prev.github,
      history: [...prev.history, { round, status: nextStatus }]
    });
  }

  return { findings: linked, audit };
}
