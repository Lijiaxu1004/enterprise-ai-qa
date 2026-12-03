import { z } from "zod";
import type { AiQaConfig } from "@ai-qa/contracts";
import type { ModelGatewayClient } from "./gateway-client.js";
import { PromptLibrary } from "./prompt-loader.js";

export const ExplorationGoalSchema = z.object({
  id: z.string().min(1),
  goal: z.string().min(1),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  roles: z.array(z.string().min(1)).min(1),
  targets: z.array(z.string().min(1)).min(1)
});
export type ExplorationGoal = z.infer<typeof ExplorationGoalSchema>;

export const ExtractedSpecSchema = z.object({
  exploration_goals: z.array(ExplorationGoalSchema).min(1),
  change_focus: z.array(z.string()).default([]),
  business_guardrails: z.array(z.string()).default([]),
  out_of_scope: z.array(z.string()).default([])
});
export type ExtractedSpec = z.infer<typeof ExtractedSpecSchema>;

export interface SpecExtractionInput {
  aiQaConfig: AiQaConfig;
  userObjectives: string[];
  prdSummary?: string | undefined;
  prTitle?: string | undefined;
  prBody?: string | undefined;
  /** 仅传入变更文件路径列表，严禁包含代码 diff 正文 */
  changedFilePaths?: string[] | undefined;
}

function sanitizeChangedPathsToFeatureHints(paths: string[]): string[] {
  const hints = new Set<string>();
  for (const p of paths) {
    const cleanPath = p.replace(/\\/g, "/");
    if (/checkout|order/i.test(cleanPath)) hints.add("订单与结算流程");
    else if (/address/i.test(cleanPath)) hints.add("收货地址管理");
    else if (/pay|wallet/i.test(cleanPath)) hints.add("支付与钱包功能");
    else if (/expense|approv|oa/i.test(cleanPath)) hints.add("报销与审批流");
    else if (/auth|login/i.test(cleanPath)) hints.add("登录与权限控制");
    else {
      const dir = cleanPath.split("/").slice(0, 2).join("/");
      if (dir) hints.add(`模块 ${dir}`);
    }
  }
  return [...hints];
}

function buildFallbackSpec(input: SpecExtractionInput): ExtractedSpec {
  const defaultRole = input.aiQaConfig.accounts[0]?.role ?? "anonymous";
  const allTargets = input.aiQaConfig.targets.map((t) => t.id);

  const goals: ExplorationGoal[] =
    input.userObjectives.length > 0
      ? input.userObjectives.map((obj, idx) => ({
          id: `G${idx + 1}`,
          goal: obj,
          priority: idx === 0 ? "high" : "medium",
          roles:
            input.aiQaConfig.accounts.length > 1
              ? input.aiQaConfig.accounts.slice(0, 2).map((a) => a.role)
              : [defaultRole],
          targets: allTargets
        }))
      : [
          {
            id: "G1",
            goal: `验证 ${input.aiQaConfig.project.name} 核心主业务流程可完整走通`,
            priority: "high",
            roles: [defaultRole],
            targets: allTargets
          }
        ];

  return {
    exploration_goals: goals,
    change_focus: sanitizeChangedPathsToFeatureHints(input.changedFilePaths ?? []),
    business_guardrails: [...input.aiQaConfig.business_guardrails],
    out_of_scope: []
  };
}

/**
 * 子规格 03 第 1 节：需求提炼器（Spec Extraction）。
 * 严禁将源代码内容传给 Tester，仅输出面向黑盒用户的探索目标与业务红线。
 */
export class SpecExtractor {
  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly prompts = new PromptLibrary()
  ) {}

  async extract(input: SpecExtractionInput): Promise<ExtractedSpec> {
    const featureHints = sanitizeChangedPathsToFeatureHints(
      input.changedFilePaths ?? []
    );

    const userPayload = {
      project_name: input.aiQaConfig.project.name,
      available_targets: input.aiQaConfig.targets.map((t) => ({
        id: t.id,
        driver: t.driver
      })),
      available_roles: input.aiQaConfig.accounts.map((a) => a.role),
      user_objectives: input.userObjectives,
      prd_summary: input.prdSummary ?? "",
      pr_title: input.prTitle ?? "",
      pr_description: input.prBody ?? "",
      changed_feature_areas: featureHints,
      mandatory_business_guardrails: input.aiQaConfig.business_guardrails
    };

    try {
      const resp = await this.gateway.complete({
        tier: "fast",
        response_format: "json",
        temperature: 0.1,
        messages: [
          { role: "system", content: this.prompts.getTemplate("spec_extractor") },
          { role: "user", content: JSON.stringify(userPayload, null, 2) }
        ]
      });

      const parsedJson = JSON.parse(resp.text) as unknown;
      const validated = ExtractedSpecSchema.safeParse(parsedJson);
      if (validated.success) {
        // Ensure all mandatory ai-qa.yaml business_guardrails are preserved losslessly
        const mergedGuardrails = Array.from(
          new Set([
            ...input.aiQaConfig.business_guardrails,
            ...validated.data.business_guardrails
          ])
        );
        return {
          ...validated.data,
          business_guardrails: mergedGuardrails
        };
      }
    } catch {
      // Fallback to deterministic spec construction if model output is malformed
    }

    return buildFallbackSpec(input);
  }
}
