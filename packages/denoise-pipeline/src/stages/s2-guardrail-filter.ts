import {
  type GuardrailEntry,
  normalizeRoutePattern
} from "@ai-qa/contracts";
import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  downgradeSeverity,
  severityRank
} from "../types.js";

function matchesGuardrail(candidate: DenoiseCandidate, entry: GuardrailEntry): boolean {
  const { route, category, fingerprint } = entry.rule.applies_to;

  if (fingerprint && fingerprint === candidate.fingerprint) {
    return true;
  }
  if (fingerprint && fingerprint !== candidate.fingerprint) {
    return false;
  }

  const candRoute = normalizeRoutePattern(candidate.observation.location.route);
  const normRuleRoute = route ? normalizeRoutePattern(route) : null;
  // Strictly unidirectional: a guardrail scoped to /m/checkout applies to /m/checkout and its sub-paths, never upwards to /m
  const routeMatches =
    !normRuleRoute ||
    candRoute === normRuleRoute ||
    candRoute.startsWith(normRuleRoute + "/");

  const catMatches =
    category.length === 0 || category.includes(candidate.category);

  return routeMatches && catMatches;
}

/**
 * S2 红线过滤（纯规则）：
 * 按 .ai-qa/guardrails.md 执行 suppress（拦截）、downgrade（降级）与 enforce（违规升级保底 P1）。
 */
export function runStage2GuardrailFilter(
  candidates: DenoiseCandidate[],
  guardrails: GuardrailEntry[]
): {
  candidates: DenoiseCandidate[];
  suppressed: Array<{ observationId: string; ruleId: string; title: string }>;
  audit: DenoiseAuditEvent[];
} {
  const audit: DenoiseAuditEvent[] = [];
  const suppressed: Array<{ observationId: string; ruleId: string; title: string }> = [];

  for (const c of candidates) {
    if (c.rejected) continue;

    for (const entry of guardrails) {
      if (!matchesGuardrail(c, entry)) continue;

      c.guardrailRefs.push(entry.rule.id);

      if (entry.rule.effect === "suppress") {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Suppressed by guardrail ${entry.rule.id} (${entry.heading})`;
        suppressed.push({
          observationId: c.observation.observation_id,
          ruleId: entry.rule.id,
          title: c.observation.title
        });
        audit.push({
          stage: "S2",
          observationId: c.observation.observation_id,
          action: "rejected",
          ruleId: entry.rule.id,
          reason: c.rejectReason
        });
        break;
      }

      if (entry.rule.effect === "downgrade") {
        const prev = c.severity;
        c.severity = downgradeSeverity(c.severity);
        audit.push({
          stage: "S2",
          observationId: c.observation.observation_id,
          action: "downgraded",
          ruleId: entry.rule.id,
          fromSeverity: prev,
          toSeverity: c.severity,
          reason: `Downgraded by guardrail ${entry.rule.id}`
        });
      }

      if (entry.rule.effect === "enforce") {
        const prev = c.severity;
        c.category = "guardrail_violation";
        c.hasObjectiveSignal = true;
        if (severityRank(c.severity) > severityRank("P1")) {
          c.severity = "P1";
        }
        audit.push({
          stage: "S2",
          observationId: c.observation.observation_id,
          action: prev !== c.severity ? "upgraded" : "flagged",
          ruleId: entry.rule.id,
          fromSeverity: prev,
          toSeverity: c.severity,
          reason: `Enforced business guardrail ${entry.rule.id} violated`
        });
      }
    }
  }

  return { candidates, suppressed, audit };
}
