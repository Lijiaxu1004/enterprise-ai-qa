import Fastify, { type FastifyInstance } from "fastify";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  BudgetTracker,
  calculateCostUsd,
  type BudgetExceededCallback
} from "./budget-tracker.js";
import {
  AnthropicProvider,
  GeminiProvider,
  invokeWithRetry,
  MockProvider,
  type ModelProviderAdapter,
  OpenAICompatibleProvider,
  ProviderHttpError
} from "./providers/index.js";
import { RunTokenStore } from "./token-store.js";
import {
  CallerRoleEnum,
  CompleteRequestSchema,
  type CompleteResponse,
  EmbedRequestSchema,
  type EmbedResponse,
  type GatewayAuditRecord,
  type ProviderKind,
  type RouteTargetConfig,
  type TierRoutingMap
} from "./types.js";

export interface ModelGatewayOptions {
  adminSecret: string;
  routing: TierRoutingMap;
  auditLogPath?: string | undefined;
  retryBaseDelayMs?: number | undefined;
  maxRetries?: number | undefined;
  onBudgetExceeded?: BudgetExceededCallback | undefined;
  mockProvider?: MockProvider | undefined;
}

const IssueTokenBodySchema = z.object({
  run_id: z.string().min(1),
  caller_role: CallerRoleEnum,
  budget_limit_usd: z.number().positive()
});

export function createDefaultMockRouting(): TierRoutingMap {
  return {
    fast: {
      primary: {
        provider: "mock",
        model: "mock-fast-v1",
        pricing: { inputPerMillionUsd: 0.3, outputPerMillionUsd: 1.2 }
      }
    },
    reasoning: {
      primary: {
        provider: "mock",
        model: "mock-reasoning-v1",
        pricing: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 }
      }
    },
    judge: {
      primary: {
        provider: "mock",
        model: "mock-judge-v1",
        pricing: { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 }
      }
    },
    coding: {
      primary: {
        provider: "mock",
        model: "mock-coding-v1",
        pricing: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 }
      }
    },
    embedding: {
      primary: {
        provider: "mock",
        model: "mock-embed-v1",
        pricing: { inputPerMillionUsd: 0.05, outputPerMillionUsd: 0 }
      }
    }
  };
}

export function isVisionCapableTarget(target: RouteTargetConfig): boolean {
  if (target.supportsVision !== undefined) return target.supportsVision;
  if (target.provider === "gemini" || target.provider === "anthropic" || target.provider === "mock") {
    return true;
  }
  const base = (target.baseUrl ?? "").toLowerCase();
  const model = target.model.toLowerCase();
  if (base.includes("deepseek.com") || model.startsWith("deepseek-")) {
    return false;
  }
  return true;
}

export function createRoutingFromEnv(
  env: Record<string, string | undefined> = process.env
): TierRoutingMap {
  const base = createDefaultMockRouting();
  const deepseekKey = env["DEEPSEEK_API_KEY"]?.trim();
  const openaiKey = env["OPENAI_API_KEY"]?.trim();
  const anthropicKey = env["ANTHROPIC_API_KEY"]?.trim();
  const geminiKey = env["GEMINI_API_KEY"]?.trim();
  const visionKey = env["VISION_API_KEY"]?.trim();
  const visionBaseUrl = env["VISION_BASE_URL"]?.trim() || "https://api.openai.com/v1";
  const visionModel = env["VISION_MODEL"]?.trim() || "gpt-4.1-mini";

  let dsFallbackTarget: RouteTargetConfig | undefined;
  if (deepseekKey) {
    const dsBaseUrl = env["DEEPSEEK_BASE_URL"]?.trim() || "https://api.deepseek.com/v1";
    const dsTarget = (model: string) => ({
      provider: "openai-compatible" as const,
      baseUrl: dsBaseUrl,
      apiKey: deepseekKey,
      model,
      supportsVision: false,
      pricing: { inputPerMillionUsd: 0.27, outputPerMillionUsd: 1.1 }
    });
    dsFallbackTarget = dsTarget(env["DEEPSEEK_MODEL_REASONING"] ?? "deepseek-chat");
    base.fast.primary = dsTarget(env["DEEPSEEK_MODEL_FAST"] ?? "deepseek-chat");
    base.reasoning.primary = dsTarget(env["DEEPSEEK_MODEL_REASONING"] ?? "deepseek-chat");
    base.judge.primary = dsTarget(env["DEEPSEEK_MODEL_JUDGE"] ?? "deepseek-chat");
    base.coding.primary = dsTarget(env["DEEPSEEK_MODEL_CODING"] ?? "deepseek-chat");
  }

  if (geminiKey) {
    if (!deepseekKey) {
      base.fast.primary = {
        provider: "gemini",
        model: env["MODEL_FAST"] ?? "gemini-2.5-flash",
        apiKey: geminiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 }
      };
    }
    base.judge.primary = {
      provider: "gemini",
      model: env["MODEL_JUDGE"] ?? "gemini-2.5-pro",
      apiKey: geminiKey,
      supportsVision: true,
      pricing: { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 }
    };
    if (deepseekKey) {
      // Upgrade reasoning Critic to vision-capable Gemini when paired with DeepSeek fast loop
      base.reasoning.primary = {
        provider: "gemini",
        model: env["MODEL_REASONING"] ?? "gemini-2.5-flash",
        apiKey: geminiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 }
      };
    }
  }

  if (anthropicKey) {
    if (!deepseekKey) {
      base.reasoning.primary = {
        provider: "anthropic",
        model: env["MODEL_REASONING"] ?? "claude-sonnet-4-20250514",
        apiKey: anthropicKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 }
      };
      base.coding.primary = {
        provider: "anthropic",
        model: env["MODEL_CODING"] ?? "claude-sonnet-4-20250514",
        apiKey: anthropicKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 }
      };
    } else if (!geminiKey) {
      base.judge.primary = {
        provider: "anthropic",
        model: env["MODEL_JUDGE"] ?? "claude-sonnet-4-20250514",
        apiKey: anthropicKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 }
      };
    }
  }

  if (openaiKey) {
    if (!deepseekKey && !geminiKey) {
      base.fast.primary = {
        provider: "openai-compatible",
        model: env["MODEL_FAST"] ?? "gpt-4.1-mini",
        apiKey: openaiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6 }
      };
    }
    if (!geminiKey && !anthropicKey) {
      base.judge.primary = {
        provider: "openai-compatible",
        model: env["MODEL_JUDGE"] ?? "gpt-4.1",
        apiKey: openaiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 }
      };
    }
    if (!deepseekKey && !anthropicKey && !geminiKey) {
      base.reasoning.primary = {
        provider: "openai-compatible",
        model: env["MODEL_REASONING"] ?? "gpt-4.1",
        apiKey: openaiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 }
      };
      base.coding.primary = {
        provider: "openai-compatible",
        model: env["MODEL_CODING"] ?? "gpt-4.1",
        apiKey: openaiKey,
        supportsVision: true,
        pricing: { inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 }
      };
    }
    base.embedding.primary = {
      provider: "openai-compatible",
      model: env["MODEL_EMBEDDING"] ?? "text-embedding-3-small",
      apiKey: openaiKey,
      pricing: { inputPerMillionUsd: 0.02, outputPerMillionUsd: 0 }
    };
  }

  // Dedicated OpenAI-compatible Vision endpoint (e.g. Qwen-VL, GLM-4V, SiliconFlow) for Critic & Judge
  if (visionKey) {
    const vTarget = {
      provider: "openai-compatible" as const,
      baseUrl: visionBaseUrl,
      apiKey: visionKey,
      model: visionModel,
      supportsVision: true,
      pricing: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 1.5 }
    };
    base.reasoning.primary = vTarget;
    if (!geminiKey && !anthropicKey) {
      base.judge.primary = vTarget;
    }
  }

  // Guarantee reliable DeepSeek fallback whenever reasoning/judge/coding primary points to another vendor (e.g. unreachable Gemini)
  if (dsFallbackTarget) {
    for (const tier of ["fast", "reasoning", "judge", "coding"] as const) {
      if (
        !base[tier].fallback &&
        (base[tier].primary.provider !== dsFallbackTarget.provider ||
          base[tier].primary.baseUrl !== dsFallbackTarget.baseUrl)
      ) {
        base[tier].fallback = dsFallbackTarget;
      }
    }
  }

  return base;
}

export function buildModelGatewayServer(options: ModelGatewayOptions): {
  app: FastifyInstance;
  tokenStore: RunTokenStore;
  budgetTracker: BudgetTracker;
  mockProvider: MockProvider;
  auditRecords: GatewayAuditRecord[];
} {
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  const tokenStore = new RunTokenStore();
  const budgetTracker = new BudgetTracker(options.onBudgetExceeded);
  const mockProvider = options.mockProvider ?? new MockProvider();
  const auditRecords: GatewayAuditRecord[] = [];

  const providers: Record<ProviderKind, ModelProviderAdapter> = {
    "openai-compatible": new OpenAICompatibleProvider(),
    anthropic: new AnthropicProvider(),
    gemini: new GeminiProvider(),
    mock: mockProvider
  };

  if (options.auditLogPath) {
    mkdirSync(dirname(options.auditLogPath), { recursive: true });
  }

  const writeAudit = (record: GatewayAuditRecord) => {
    auditRecords.push(record);
    if (options.auditLogPath) {
      appendFileSync(options.auditLogPath, JSON.stringify(record) + "\n", "utf8");
    }
  };

  const requireAdmin = (headerVal: string | string[] | undefined): boolean => {
    return typeof headerVal === "string" && headerVal === options.adminSecret;
  };

  app.get("/health", async () => ({ status: "ok", service: "model-gateway" }));

  app.post("/admin/tokens", async (req, reply) => {
    if (!requireAdmin(req.headers["x-admin-secret"])) {
      return reply.code(403).send({ error: "Forbidden: invalid admin secret" });
    }
    const parsed = IssueTokenBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid token request", details: parsed.error.issues });
    }
    budgetTracker.registerRun(parsed.data.run_id, parsed.data.budget_limit_usd);
    const issued = tokenStore.issue(parsed.data.run_id, parsed.data.caller_role);
    return reply.code(201).send({
      token: issued.token,
      run_id: issued.runId,
      caller_role: issued.callerRole,
      issued_at: issued.issuedAt
    });
  });

  app.delete<{ Params: { runId: string } }>("/admin/tokens/:runId", async (req, reply) => {
    if (!requireAdmin(req.headers["x-admin-secret"])) {
      return reply.code(403).send({ error: "Forbidden: invalid admin secret" });
    }
    const revokedCount = tokenStore.revokeRun(req.params.runId);
    return reply.send({ run_id: req.params.runId, revoked_count: revokedCount });
  });

  app.get<{ Params: { runId: string } }>("/admin/runs/:runId/usage", async (req, reply) => {
    if (!requireAdmin(req.headers["x-admin-secret"])) {
      return reply.code(403).send({ error: "Forbidden: invalid admin secret" });
    }
    const state = budgetTracker.getState(req.params.runId);
    if (!state) {
      return reply.code(404).send({ error: "Run not found" });
    }
    return reply.send(state);
  });

  app.post("/v1/complete", async (req, reply) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply.code(401).send({ error: "Missing Bearer run token" });
    }
    const runToken = tokenStore.verify(authHeader.slice("Bearer ".length).trim());
    if (!runToken) {
      return reply.code(401).send({ error: "Invalid or revoked run token" });
    }

    const parsed = CompleteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid completion payload", details: parsed.error.issues });
    }

    const route = options.routing[parsed.data.tier];
    const check = budgetTracker.canSpend(runToken.runId);
    if (!check.allowed) {
      writeAudit({
        timestamp: new Date().toISOString(),
        runId: runToken.runId,
        callerRole: runToken.callerRole,
        tier: parsed.data.tier,
        provider: route.primary.provider,
        model: route.primary.model,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        spentTotalUsd: check.state.spentUsd,
        budgetLimitUsd: check.state.limitUsd,
        latencyMs: 0,
        usedFallback: false,
        status: "budget_exceeded",
        errorCode: "BUDGET_EXCEEDED"
      });
      return reply.code(402).send({
        code: "BUDGET_EXCEEDED",
        run_id: runToken.runId,
        spent_usd: check.state.spentUsd,
        limit_usd: check.state.limitUsd
      });
    }

    const startedAt = Date.now();
    let chosenTarget = route.primary;
    let usedFallback = false;

    try {
      let output;
      try {
        output = await invokeWithRetry(
          () => providers[route.primary.provider].complete(route.primary, parsed.data),
          options.maxRetries ?? 3,
          options.retryBaseDelayMs ?? 15
        );
      } catch (primaryErr) {
        if (!route.fallback) {
          throw primaryErr;
        }
        chosenTarget = route.fallback;
        usedFallback = true;
        output = await invokeWithRetry(
          () => providers[route.fallback!.provider].complete(route.fallback!, parsed.data),
          options.maxRetries ?? 2,
          options.retryBaseDelayMs ?? 15
        );
      }

      const costUsd = calculateCostUsd(output.usage, chosenTarget.pricing);
      const updatedBudget = budgetTracker.recordUsage(runToken.runId, output.usage, costUsd);
      const latencyMs = Date.now() - startedAt;

      writeAudit({
        timestamp: new Date().toISOString(),
        runId: runToken.runId,
        callerRole: runToken.callerRole,
        tier: parsed.data.tier,
        provider: chosenTarget.provider,
        model: chosenTarget.model,
        inputTokens: output.usage.inputTokens,
        outputTokens: output.usage.outputTokens,
        costUsd,
        spentTotalUsd: updatedBudget.spentUsd,
        budgetLimitUsd: updatedBudget.limitUsd,
        latencyMs,
        usedFallback,
        status: "ok"
      });

      const responseBody: CompleteResponse = {
        text: output.text,
        model: chosenTarget.model,
        provider: chosenTarget.provider,
        usage: output.usage,
        costUsd,
        latencyMs,
        usedFallback
      };
      return reply.send(responseBody);
    } catch (err) {
      const statusCode = err instanceof ProviderHttpError ? err.statusCode : 502;
      writeAudit({
        timestamp: new Date().toISOString(),
        runId: runToken.runId,
        callerRole: runToken.callerRole,
        tier: parsed.data.tier,
        provider: chosenTarget.provider,
        model: chosenTarget.model,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        spentTotalUsd: budgetTracker.getState(runToken.runId)?.spentUsd ?? 0,
        budgetLimitUsd: budgetTracker.getState(runToken.runId)?.limitUsd ?? 0,
        latencyMs: Date.now() - startedAt,
        usedFallback,
        status: "error",
        errorCode: `HTTP_${statusCode}`
      });
      return reply.code(502).send({
        code: "MODEL_UNAVAILABLE",
        message: err instanceof Error ? err.message : "Unknown upstream failure"
      });
    }
  });

  app.post("/v1/embed", async (req, reply) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply.code(401).send({ error: "Missing Bearer run token" });
    }
    const runToken = tokenStore.verify(authHeader.slice("Bearer ".length).trim());
    if (!runToken) {
      return reply.code(401).send({ error: "Invalid or revoked run token" });
    }

    const parsed = EmbedRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid embed payload" });
    }

    const check = budgetTracker.canSpend(runToken.runId);
    if (!check.allowed) {
      return reply.code(402).send({
        code: "BUDGET_EXCEEDED",
        spent_usd: check.state.spentUsd,
        limit_usd: check.state.limitUsd
      });
    }

    const target = options.routing.embedding.primary;
    const adapter = providers[target.provider];
    if (!adapter.embed) {
      return reply.code(501).send({ error: `Provider ${target.provider} does not support embeddings` });
    }

    const startedAt = Date.now();
    const out = await adapter.embed(target, parsed.data);
    const costUsd = calculateCostUsd(out.usage, target.pricing);
    budgetTracker.recordUsage(runToken.runId, out.usage, costUsd);

    const body: EmbedResponse = {
      vectors: out.vectors,
      model: target.model,
      provider: target.provider,
      usage: out.usage,
      costUsd,
      latencyMs: Date.now() - startedAt
    };
    return reply.send(body);
  });

  return { app, tokenStore, budgetTracker, mockProvider, auditRecords };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env["PORT"] ?? 4100);
  const adminSecret = process.env["GATEWAY_ADMIN_SECRET"] ?? "dev-admin-secret";
  const { app } = buildModelGatewayServer({
    adminSecret,
    routing: createRoutingFromEnv()
  });
  app.listen({ host: "0.0.0.0", port }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
