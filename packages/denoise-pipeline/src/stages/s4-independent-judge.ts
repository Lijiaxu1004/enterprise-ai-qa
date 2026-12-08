import { z } from "zod";
import { SeverityEnum } from "@ai-qa/contracts";
import type { MessageContentPart } from "@ai-qa/model-gateway";
import {
  loadEvidenceImageParts,
  type ModelGatewayClient,
  parseModelJsonSafe,
  PromptLibrary
} from "@ai-qa/persona-engine";
import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  severityRank
} from "../types.js";

const JudgeVerdictSchema = z.object({
  is_real_defect: z.boolean(),
  suspected_design_intent: z.boolean().default(false),
  verdict_severity: SeverityEnum,
  evidence_consistent: z.boolean().default(true),
  reason: z.string().default("")
});

export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;

/**
 * S4 独立裁判（跨厂商模型 + 代码级防升级硬锁）：
 * 1. 输入彻底剥离 persona_id 与 inner_monologue，保持 100% 客观中立；
 * 2. 若无 S3 硬性客观信号，代码层严禁任何等级升级。
 */
export async function runStage4IndependentJudge(
  candidates: DenoiseCandidate[],
  businessGuardrails: string[],
  gateway: ModelGatewayClient,
  prompts = new PromptLibrary(),
  visionOptions: { artifactsDir?: string | undefined; enableVision?: boolean | undefined } = {}
): Promise<{ candidates: DenoiseCandidate[]; audit: DenoiseAuditEvent[] }> {
  const audit: DenoiseAuditEvent[] = [];
  const systemPrompt = prompts.getTemplate("independent_judge");

  for (const c of candidates) {
    if (c.rejected) continue;
    const obs = c.observation;

    const { parts: imageParts, attachedFiles } =
      visionOptions.enableVision === false
        ? { parts: [], attachedFiles: [] }
        : loadEvidenceImageParts(obs.evidence.screenshots, {
            artifactsDir: visionOptions.artifactsDir,
            maxImages: 2
          });

    // Strip all persona identity & emotional monologue before sending to independent judge
    const sanitizedPayload = {
      current_severity: c.severity,
      category: c.category,
      title: obs.title,
      expected: obs.expected,
      actual: obs.actual,
      possibly_intentional: obs.possibly_intentional,
      has_objective_signal: c.hasObjectiveSignal,
      location: obs.location,
      evidence: obs.evidence,
      ...(attachedFiles.length > 0 ? { attached_vision_screenshots: attachedFiles } : {}),
      steps_count: obs.steps.length,
      business_guardrails: businessGuardrails
    };

    const userContent: string | MessageContentPart[] =
      imageParts.length > 0
        ? [
            { type: "text", text: JSON.stringify(sanitizedPayload, null, 2) },
            ...imageParts
          ]
        : JSON.stringify(sanitizedPayload, null, 2);

    try {
      const resp = await gateway.complete({
        tier: "judge",
        response_format: "json",
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent }
        ]
      });

      const parsed = JudgeVerdictSchema.safeParse(parseModelJsonSafe(resp.text));
      if (!parsed.success) {
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: "kept",
          reason: "Judge output non-JSON or malformed; kept prior stage severity"
        });
        continue;
      }

      const verdict = parsed.data;

      if (!verdict.evidence_consistent) {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Judge found description inconsistent with evidence: ${verdict.reason}`;
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
        continue;
      }

      if (verdict.suspected_design_intent) {
        const prev = c.severity;
        c.severity = "P3";
        c.flags.push("suspected_design_intent");
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: prev !== "P3" ? "downgraded" : "flagged",
          fromSeverity: prev,
          toSeverity: "P3",
          reason: `Judge flagged suspected intentional business design: ${verdict.reason}`
        });
        continue;
      }

      if (!verdict.is_real_defect) {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Judge rejected as non-defect / business rule: ${verdict.reason}`;
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
        continue;
      }

      const prev = c.severity;
      const requested = verdict.verdict_severity;

      // Code-level anti-upgrade lock: forbid upgrading unless hard objective signal exists
      if (severityRank(requested) < severityRank(prev)) {
        if (c.hasObjectiveSignal) {
          c.severity = requested;
          audit.push({
            stage: "S4",
            observationId: obs.observation_id,
            action: "upgraded",
            fromSeverity: prev,
            toSeverity: requested,
            reason: `Upgraded with objective signal verification: ${verdict.reason}`
          });
        } else {
          audit.push({
            stage: "S4",
            observationId: obs.observation_id,
            action: "flagged",
            fromSeverity: prev,
            toSeverity: prev,
            reason: `Blocked judge upgrade (${prev} -> ${requested}) due to absence of S3 objective signal`
          });
        }
      } else if (severityRank(requested) > severityRank(prev)) {
        c.severity = requested;
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: "downgraded",
          fromSeverity: prev,
          toSeverity: requested,
          reason: `Judge downgraded severity: ${verdict.reason}`
        });
      } else {
        audit.push({
          stage: "S4",
          observationId: obs.observation_id,
          action: "kept",
          reason: `Judge confirmed ${prev}: ${verdict.reason}`
        });
      }
    } catch (err) {
      audit.push({
        stage: "S4",
        observationId: obs.observation_id,
        action: "kept",
        reason: `Judge call error (${err instanceof Error ? err.message : String(err)}); kept prior severity`
      });
    }
  }

  return { candidates, audit };
}
