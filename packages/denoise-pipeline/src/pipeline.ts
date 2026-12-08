import {
  calculateReadinessScore,
  computeFingerprint
} from "@ai-qa/contracts";
import { type ModelGatewayClient, PromptLibrary } from "@ai-qa/persona-engine";
import { runStage1EvidenceGate } from "./stages/s1-evidence-gate.js";
import { runStage2GuardrailFilter } from "./stages/s2-guardrail-filter.js";
import { runStage3ObjectiveConsistency } from "./stages/s3-objective-consistency.js";
import { runStage4IndependentJudge } from "./stages/s4-independent-judge.js";
import { runStage5DeterministicReproducer } from "./stages/s5-reproducer.js";
import { runStage6ClusterAndConsensus } from "./stages/s6-cluster-and-consensus.js";
import { runStage7CrossRoundLink } from "./stages/s7-cross-round-link.js";
import type {
  DenoiseAuditEvent,
  DenoiseCandidate,
  DenoisePipelineInput,
  DenoisePipelineResult,
  DenoiseStageId
} from "./types.js";

export class SevenStageDenoisePipeline {
  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly prompts = new PromptLibrary()
  ) {}

  async execute(input: DenoisePipelineInput): Promise<DenoisePipelineResult> {
    const initialCandidates: DenoiseCandidate[] = input.observations.map((obs) => {
      const copy = structuredClone(obs);
      const fp = computeFingerprint({
        targetId: copy.target_id,
        route: copy.location.route,
        elementAnchor: copy.location.element_anchor,
        api: copy.location.api,
        category: copy.category,
        projectVocabulary: input.projectVocabulary
      });

      return {
        observation: copy,
        severity: copy.claimed_severity,
        category: copy.category,
        fingerprint: fp,
        status: "raw",
        rejected: false,
        hasObjectiveSignal: false,
        flags: [],
        guardrailRefs: [],
        reproduction: { attempts: 0, succeeded: 0, verdict: "not_required" },
        objectiveMeta:
          input.objectiveMetaByObservationId?.[copy.observation_id] ?? {}
      };
    });

    const auditTrail: DenoiseAuditEvent[] = [];

    // S1: Evidence Gate & Violation Sentence Sanitizer
    const s1 = runStage1EvidenceGate(initialCandidates, input.existingArtifactFiles);
    auditTrail.push(...s1.audit);

    // S2: Guardrails Filter
    const s2 = runStage2GuardrailFilter(s1.candidates, input.guardrails);
    auditTrail.push(...s2.audit);

    // S3: Objective Signal Consistency
    const s3 = runStage3ObjectiveConsistency(s2.candidates);
    auditTrail.push(...s3.audit);

    // S4: Cross-Provider Independent Judge + Code-level Anti-Upgrade Lock + Vision Audit
    const s4 = await runStage4IndependentJudge(
      s3.candidates,
      input.businessGuardrailTexts,
      this.gateway,
      this.prompts,
      {
        artifactsDir: input.artifactsDir,
        enableVision: input.enableVisionJudge
      }
    );
    auditTrail.push(...s4.audit);

    // S5: Deterministic Reproducer Gate
    const s5 = await runStage5DeterministicReproducer(s4.candidates, input.reproducer);
    auditTrail.push(...s5.audit);

    // S6: Fingerprint + Semantic Embedding Cluster & P2 Consensus Backfill
    const s6 = await runStage6ClusterAndConsensus(s5.candidates, input.round, this.gateway);
    auditTrail.push(...s6.audit);

    // S7: Cross-Round History & Ignored Suppression
    const s7 = runStage7CrossRoundLink(
      s6.findings,
      input.previousFindings ?? [],
      input.round
    );
    auditTrail.push(...s7.audit);

    const rejectedObservations: Array<{
      observationId: string;
      stage: DenoiseStageId;
      reason: string;
    }> = [];
    for (const ev of auditTrail) {
      if (ev.action === "rejected") {
        rejectedObservations.push({
          observationId: ev.observationId,
          stage: ev.stage,
          reason: ev.reason
        });
      }
    }

    const readiness = calculateReadinessScore(
      s7.findings,
      input.personaScoreSamples ?? []
    );

    return {
      findings: s7.findings,
      suppressedByGuardrail: s2.suppressed,
      rejectedObservations,
      auditTrail,
      readiness
    };
  }
}
