import { z } from "zod";
import {
  CategoryEnum,
  type CriticScores,
  type Evidence,
  type Persona,
  type RawObservation,
  RawObservationSchema,
  SeverityEnum,
  type Step
} from "@ai-qa/contracts";
import type { MobileGeometryReport } from "@ai-qa/drivers";
import type { MessageContentPart } from "@ai-qa/model-gateway";
import type { ModelGatewayClient } from "./gateway-client.js";
import { PromptLibrary } from "./prompt-loader.js";
import { loadEvidenceImageParts, parseModelJsonSafe } from "./vision-loader.js";

export type CriticTriggerReason =
  | "expectation_mismatch"
  | "objective_signal"
  | "frustration_threshold"
  | "goal_completed"
  | "goal_abandoned"
  | "periodic_review";

const CriticGoalDimensionSchema = z.object({
  score: z.number().min(1).max(5),
  rationale: z.string().default("")
});

const CriticResponseSchema = z.object({
  observations: z
    .array(
      z.object({
        claimed_severity: SeverityEnum,
        category: CategoryEnum,
        title: z.string().min(1),
        expected: z.string().min(1),
        actual: z.string().min(1),
        possibly_intentional: z.boolean().default(false),
        inner_monologue: z.object({
          fast: z.string().default(""),
          slow: z.string().default("")
        }),
        step_indices: z.array(z.number().int().nonnegative()).default([]),
        location: z.object({
          route: z.string().min(1),
          element_anchor: z.string().optional(),
          api: z.string().optional()
        })
      })
    )
    .default([]),
  goal_scores: z
    .object({
      functional: CriticGoalDimensionSchema,
      usability: CriticGoalDimensionSchema,
      data_integrity: CriticGoalDimensionSchema,
      compliance: CriticGoalDimensionSchema
    })
    .optional()
});

export interface CriticAnalyzeInput {
  runId: string;
  round: number;
  targetId: string;
  persona: Persona;
  goalText: string;
  businessGuardrails: string[];
  triggerReason: CriticTriggerReason;
  stepsHistory: Array<{ step: Step; expect: string; outcomeDetail?: string | undefined }>;
  latestEvidence: Evidence;
  mobileGeometry?: MobileGeometryReport | undefined;
  observationIdPrefix: string;
  observationCounterStart: number;
  artifactsDir?: string | undefined;
  enableVision?: boolean | undefined;
}

export interface CriticAnalyzeOutput {
  observations: RawObservation[];
  goalScores?: CriticScores | undefined;
  nextObservationCounter: number;
}

/**
 * 子规格 03 第 4 节：目标结束时缺理由的四维评分强制按 3 分处理。
 */
export function sanitizeGoalScores(
  raw: z.infer<typeof CriticResponseSchema>["goal_scores"]
): CriticScores | undefined {
  if (!raw) return undefined;
  const pick = (dim: { score: number; rationale: string }) =>
    dim.rationale.trim().length >= 4 ? Math.round(dim.score) : 3;

  return {
    functional: pick(raw.functional),
    usability: pick(raw.usability),
    data_integrity: pick(raw.data_integrity),
    compliance: pick(raw.compliance)
  };
}

export class CriticAnalyzer {
  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly prompts = new PromptLibrary()
  ) {}

  async analyze(input: CriticAnalyzeInput): Promise<CriticAnalyzeOutput> {
    const recentSteps = input.stepsHistory.slice(-12);
    const { parts: imageParts, attachedFiles } =
      input.enableVision === false
        ? { parts: [], attachedFiles: [] }
        : loadEvidenceImageParts(input.latestEvidence.screenshots, {
            artifactsDir: input.artifactsDir,
            maxImages: 3
          });

    const userPayload = {
      persona: {
        id: input.persona.id,
        display_name: input.persona.display_name,
        profile: input.persona.profile,
        focus: input.persona.focus
      },
      goal: input.goalText,
      trigger_reason: input.triggerReason,
      business_guardrails: input.businessGuardrails,
      recent_steps: recentSteps.map((r) => ({
        index: r.step.index,
        role: r.step.role,
        action: r.step.action,
        target: r.step.target,
        value: r.step.value,
        expect: r.expect,
        outcome_detail: r.outcomeDetail ?? "ok",
        screenshots: [r.step.screenshot_before, r.step.screenshot_after].filter(Boolean)
      })),
      evidence: input.latestEvidence,
      ...(attachedFiles.length > 0 ? { attached_vision_screenshots: attachedFiles } : {}),
      ...(input.mobileGeometry ? { mobile_geometry: input.mobileGeometry } : {})
    };

    const userContent: string | MessageContentPart[] =
      imageParts.length > 0
        ? [
            { type: "text", text: JSON.stringify(userPayload, null, 2) },
            ...imageParts
          ]
        : JSON.stringify(userPayload, null, 2);

    const resp = await this.gateway.complete({
      tier: input.persona.model_tier.critique,
      response_format: "json",
      temperature: 0.2,
      messages: [
        { role: "system", content: this.prompts.getTemplate("critic_slow_think") },
        { role: "user", content: userContent }
      ]
    });

    const parsedJson = parseModelJsonSafe(resp.text);
    const validated = CriticResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
      return {
        observations: [],
        nextObservationCounter: input.observationCounterStart
      };
    }

    const stepMap = new Map(input.stepsHistory.map((r) => [r.step.index, r.step]));
    let counter = input.observationCounterStart;
    const observations: RawObservation[] = [];

    for (const item of validated.data.observations) {
      counter += 1;
      const citedSteps =
        item.step_indices.length > 0
          ? item.step_indices
              .map((idx) => stepMap.get(idx))
              .filter((s): s is Step => Boolean(s))
          : recentSteps.slice(-3).map((r) => r.step);

      const obs = RawObservationSchema.parse({
        schema_version: "1.0",
        run_id: input.runId,
        round: input.round,
        persona_id: input.persona.id,
        target_id: input.targetId,
        observation_id: `${input.observationIdPrefix}_${String(counter).padStart(4, "0")}`,
        claimed_severity: item.claimed_severity,
        category: item.category,
        title: item.title,
        expected: item.expected,
        actual: item.actual,
        possibly_intentional: item.possibly_intentional,
        inner_monologue: item.inner_monologue,
        steps: citedSteps,
        evidence: input.latestEvidence,
        location: {
          target_id: input.targetId,
          route: item.location.route,
          ...(item.location.element_anchor
            ? { element_anchor: item.location.element_anchor }
            : {}),
          ...(item.location.api ? { api: item.location.api } : {})
        }
      });

      observations.push(obs);
    }

    return {
      observations,
      goalScores: sanitizeGoalScores(validated.data.goal_scores),
      nextObservationCounter: counter
    };
  }
}
