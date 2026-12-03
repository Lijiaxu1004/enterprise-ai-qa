import {
  type Finding,
  FindingSchema,
  normalizeApiSignature,
  normalizeElementAnchor,
  normalizeRoutePattern
} from "@ai-qa/contracts";
import type { ModelGatewayClient } from "@ai-qa/persona-engine";
import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  severityRank
} from "../types.js";

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    magA += va * va;
    magB += vb * vb;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function evidenceRichnessScore(c: DenoiseCandidate): number {
  const ev = c.observation.evidence;
  return (
    ev.screenshots.length * 2 +
    (ev.video_clip ? 4 : 0) +
    ev.network.length * 2 +
    ev.console_errors.length * 2 +
    (ev.db_assertion ? 5 : 0) +
    c.observation.steps.length
  );
}

interface CandidateCluster {
  primary: DenoiseCandidate;
  members: DenoiseCandidate[];
}

/**
 * S6 聚类合并与 P2 共识回填：
 * 1. 按精确指纹合并；
 * 2. 同归一化路由、同分类但不同指纹的，通过 embedding 余弦相似度 >= 0.85 合并；
 * 3. 回填 P2 共识规则：无客观信号且仅 1 个人格报告的 P2 降为 P3。
 */
export async function runStage6ClusterAndConsensus(
  candidates: DenoiseCandidate[],
  round: number,
  gateway?: ModelGatewayClient
): Promise<{ findings: Finding[]; audit: DenoiseAuditEvent[] }> {
  const audit: DenoiseAuditEvent[] = [];
  const surviving = candidates.filter((c) => !c.rejected);

  // 1. Exact fingerprint grouping
  const byFingerprint = new Map<string, CandidateCluster>();
  for (const cand of surviving) {
    const existing = byFingerprint.get(cand.fingerprint);
    if (!existing) {
      byFingerprint.set(cand.fingerprint, { primary: cand, members: [cand] });
    } else {
      existing.members.push(cand);
      if (
        severityRank(cand.severity) < severityRank(existing.primary.severity) ||
        (cand.severity === existing.primary.severity &&
          evidenceRichnessScore(cand) > evidenceRichnessScore(existing.primary))
      ) {
        existing.primary = cand;
      }
      audit.push({
        stage: "S6",
        observationId: cand.observation.observation_id,
        action: "merged",
        reason: `Exact fingerprint match (${cand.fingerprint}) merged into cluster`
      });
    }
  }

  const clusters = [...byFingerprint.values()];

  // 2. Structural & semantic merge for same category with compatible routes (/foo vs /foo/:id) or identical API + anchor
  if (clusters.length > 1) {
    const stripTrailingParam = (r: string) => r.replace(/\/:id$/, "") || "/";
    let vectors: number[][] = [];
    if (gateway) {
      const texts = clusters.map(
        (cl) => `${cl.primary.observation.title} | ${cl.primary.observation.actual}`
      );
      try {
        const embedRes = await gateway.embed({ tier: "embedding", texts });
        vectors = embedRes.vectors;
      } catch {
        vectors = [];
      }
    }

    const mergedIndices = new Set<number>();

    for (let i = 0; i < clusters.length; i++) {
      if (mergedIndices.has(i)) continue;
      const ci = clusters[i]!;
      const routeI = stripTrailingParam(
        normalizeRoutePattern(ci.primary.observation.location.route)
      );
      const apiI = normalizeApiSignature(ci.primary.observation.location.api);
      const anchorI = normalizeElementAnchor(
        ci.primary.observation.location.element_anchor
      );

      for (let j = i + 1; j < clusters.length; j++) {
        if (mergedIndices.has(j)) continue;
        const cj = clusters[j]!;
        if (ci.primary.category !== cj.primary.category) continue;

        const routeJ = stripTrailingParam(
          normalizeRoutePattern(cj.primary.observation.location.route)
        );
        const apiJ = normalizeApiSignature(cj.primary.observation.location.api);
        const anchorJ = normalizeElementAnchor(
          cj.primary.observation.location.element_anchor
        );

        const sameBaseRoute = routeI === routeJ;
        const sameApiAndAnchor =
          apiI !== "" && apiI === apiJ && anchorI !== "" && anchorI === anchorJ;

        if (!sameBaseRoute && !sameApiAndAnchor) continue;

        const sim = cosineSimilarity(vectors[i] ?? [], vectors[j] ?? []);
        if (sameApiAndAnchor || sim >= 0.85) {
          ci.members.push(...cj.members);
          if (severityRank(cj.primary.severity) < severityRank(ci.primary.severity)) {
            ci.primary = cj.primary;
          }
          mergedIndices.add(j);
          audit.push({
            stage: "S6",
            observationId: cj.primary.observation.observation_id,
            action: "merged",
            reason: sameApiAndAnchor
              ? `Same API (${apiI}) & anchor (${anchorI}) on compatible route merged into ${ci.primary.fingerprint}`
              : `Semantic similarity ${sim.toFixed(2)} >= 0.85 merged into ${ci.primary.fingerprint}`
          });
        }
      }
    }

    const compacted = clusters.filter((_, idx) => !mergedIndices.has(idx));
    clusters.length = 0;
    clusters.push(...compacted);
  }

  // 3. Build Findings & apply P2 Consensus backfill rule
  const findings: Finding[] = [];
  clusters.sort(
    (a, b) => severityRank(a.primary.severity) - severityRank(b.primary.severity)
  );

  for (let idx = 0; idx < clusters.length; idx++) {
    const cl = clusters[idx]!;
    const personas = Array.from(new Set(cl.members.map((m) => m.observation.persona_id)));
    const obsIds = cl.members.map((m) => m.observation.observation_id);
    const hasObjectiveSignal = cl.members.some((m) => m.hasObjectiveSignal);
    const allGuardrailRefs = Array.from(
      new Set(cl.members.flatMap((m) => m.guardrailRefs))
    );

    let finalSeverity = cl.primary.severity;
    if (finalSeverity === "P2" && !hasObjectiveSignal && personas.length < 2) {
      finalSeverity = "P3";
      audit.push({
        stage: "S6",
        observationId: cl.primary.observation.observation_id,
        action: "downgraded",
        fromSeverity: "P2",
        toSeverity: "P3",
        reason: "P2 consensus rule: single persona without S3 objective signal downgraded to P3"
      });
    }

    const bestEvMember = [...cl.members].sort(
      (a, b) => evidenceRichnessScore(b) - evidenceRichnessScore(a)
    )[0]!;

    const finding = FindingSchema.parse({
      schema_version: "1.0",
      finding_id: `BUG-${String(idx + 1).padStart(2, "0")}`,
      fingerprint: cl.primary.fingerprint,
      severity: finalSeverity,
      category: cl.primary.category,
      title: cl.primary.observation.title,
      status: cl.primary.status === "raw" ? "confirmed" : cl.primary.status,
      reproduction: cl.primary.reproduction,
      cluster: {
        observation_ids: obsIds,
        personas
      },
      canonical_steps: bestEvMember.observation.steps,
      evidence: bestEvMember.observation.evidence,
      location: {
        target_id: cl.primary.observation.target_id,
        route: cl.primary.observation.location.route,
        ...(cl.primary.observation.location.element_anchor
          ? { element_anchor: cl.primary.observation.location.element_anchor }
          : {}),
        ...(cl.primary.observation.location.api
          ? { api: cl.primary.observation.location.api }
          : {})
      },
      expected: cl.primary.observation.expected,
      actual: cl.primary.observation.actual,
      guardrail_refs: allGuardrailRefs,
      history: [
        {
          round,
          status: cl.primary.status === "raw" ? "confirmed" : cl.primary.status
        }
      ]
    });

    findings.push(finding);
  }

  return { findings, audit };
}
