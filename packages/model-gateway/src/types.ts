import { z } from "zod";

export const ModelTierEnum = z.enum([
  "fast",
  "reasoning",
  "judge",
  "coding",
  "embedding"
]);
export type ModelTier = z.infer<typeof ModelTierEnum>;

export const CallerRoleEnum = z.enum([
  "orchestrator",
  "tester",
  "critic",
  "judge",
  "fixer"
]);
export type CallerRole = z.infer<typeof CallerRoleEnum>;

export const ProviderKindEnum = z.enum([
  "openai-compatible",
  "anthropic",
  "gemini",
  "mock"
]);
export type ProviderKind = z.infer<typeof ProviderKindEnum>;

export interface ModelPricing {
  /** USD per 1,000,000 input tokens */
  inputPerMillionUsd: number;
  /** USD per 1,000,000 output tokens */
  outputPerMillionUsd: number;
}

export interface RouteTargetConfig {
  provider: ProviderKind;
  model: string;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  pricing: ModelPricing;
  supportsVision?: boolean | undefined;
}

export interface TierRoutingEntry {
  primary: RouteTargetConfig;
  fallback?: RouteTargetConfig | undefined;
}

export type TierRoutingMap = Record<ModelTier, TierRoutingEntry>;

export const MessageContentPartSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image_base64"),
    mimeType: z.string().default("image/png"),
    data: z.string()
  })
]);
export type MessageContentPart = z.infer<typeof MessageContentPartSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.union([z.string(), z.array(MessageContentPartSchema)])
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const CompleteRequestSchema = z.object({
  tier: z.enum(["fast", "reasoning", "judge", "coding"]),
  messages: z.array(ChatMessageSchema).min(1),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().max(32768).optional(),
  response_format: z.enum(["text", "json"]).default("text")
});
export type CompleteRequest = z.infer<typeof CompleteRequestSchema>;

export const EmbedRequestSchema = z.object({
  tier: z.literal("embedding").default("embedding"),
  texts: z.array(z.string().min(1)).min(1)
});
export type EmbedRequest = z.infer<typeof EmbedRequestSchema>;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompleteResponse {
  text: string;
  model: string;
  provider: ProviderKind;
  usage: TokenUsage;
  costUsd: number;
  latencyMs: number;
  usedFallback: boolean;
}

export interface EmbedResponse {
  vectors: number[][];
  model: string;
  provider: ProviderKind;
  usage: TokenUsage;
  costUsd: number;
  latencyMs: number;
}

export interface GatewayAuditRecord {
  timestamp: string;
  runId: string;
  callerRole: CallerRole;
  tier: ModelTier;
  provider: ProviderKind;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  spentTotalUsd: number;
  budgetLimitUsd: number;
  latencyMs: number;
  usedFallback: boolean;
  status: "ok" | "budget_exceeded" | "error";
  errorCode?: string | undefined;
}
