import { describe, expect, it } from "vitest";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  type RunBudgetState
} from "../src/index.js";

describe("@ai-qa/model-gateway", () => {
  it("enforces run token isolation, revokes tokens on run completion, and blocks unauthorized access", async () => {
    const { app } = buildModelGatewayServer({
      adminSecret: "secret-123",
      routing: createDefaultMockRouting()
    });

    try {
      // Unauthenticated call rejected
      const unauth = await app.inject({
        method: "POST",
        url: "/v1/complete",
        payload: { tier: "fast", messages: [{ role: "user", content: "hi" }] }
      });
      expect(unauth.statusCode).toBe(401);

      // Issue run token
      const issueRes = await app.inject({
        method: "POST",
        url: "/admin/tokens",
        headers: { "x-admin-secret": "secret-123" },
        payload: { run_id: "run_gw_1", caller_role: "tester", budget_limit_usd: 5.0 }
      });
      expect(issueRes.statusCode).toBe(201);
      const token = issueRes.json().token as string;
      expect(token.startsWith("aq_run_")).toBe(true);

      // Valid completion passes
      const okRes = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          tier: "fast",
          messages: [{ role: "user", content: "find checkout button" }],
          response_format: "json"
        }
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().model).toBe("mock-fast-v1");

      // Revoke tokens for run -> immediate 401
      const revRes = await app.inject({
        method: "DELETE",
        url: "/admin/tokens/run_gw_1",
        headers: { "x-admin-secret": "secret-123" }
      });
      expect(revRes.json().revoked_count).toBe(1);

      const afterRevoke = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "fast", messages: [{ role: "user", content: "retry" }] }
      });
      expect(afterRevoke.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("retries 429 errors and switches to fallback provider seamlessly", async () => {
    const routing = createDefaultMockRouting();
    routing.judge = {
      primary: {
        provider: "mock",
        model: "mock-judge-primary",
        pricing: { inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 }
      },
      fallback: {
        provider: "mock",
        model: "mock-judge-backup",
        pricing: { inputPerMillionUsd: 1.5, outputPerMillionUsd: 6.0 }
      }
    };

    const { app, mockProvider } = buildModelGatewayServer({
      adminSecret: "sec",
      routing,
      maxRetries: 2,
      retryBaseDelayMs: 5
    });

    // Exhaust primary with 3 consecutive 429s -> triggers fallback
    mockProvider.configureModel("mock-judge-primary", {
      failStatusSequence: [429, 429, 429]
    });

    try {
      const tokRes = await app.inject({
        method: "POST",
        url: "/admin/tokens",
        headers: { "x-admin-secret": "sec" },
        payload: { run_id: "run_fb", caller_role: "judge", budget_limit_usd: 5.0 }
      });
      const token = tokRes.json().token as string;

      const res = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "judge", messages: [{ role: "user", content: "verify bug" }] }
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().model).toBe("mock-judge-backup");
      expect(res.json().usedFallback).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("enforces hard budget circuit breaker (HTTP 402) within <= $0.20 overshoot", async () => {
    const exceededEvents: RunBudgetState[] = [];
    const routing = createDefaultMockRouting();
    const { app, mockProvider } = buildModelGatewayServer({
      adminSecret: "sec",
      routing,
      onBudgetExceeded: (s) => exceededEvents.push(s)
    });

    // Each call costs $0.18 -> budget limit $0.30 allows 2 calls (total $0.36, overshoot $0.06 <= $0.20), 3rd blocked with 402
    mockProvider.configureModel("mock-reasoning-v1", {
      fixedUsage: { inputTokens: 10_000, outputTokens: 10_000 } // 0.03 + 0.15 = $0.18
    });

    try {
      const tokRes = await app.inject({
        method: "POST",
        url: "/admin/tokens",
        headers: { "x-admin-secret": "sec" },
        payload: { run_id: "run_budget", caller_role: "critic", budget_limit_usd: 0.3 }
      });
      const token = tokRes.json().token as string;

      const c1 = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "reasoning", messages: [{ role: "user", content: "call 1" }] }
      });
      expect(c1.statusCode).toBe(200);

      const c2 = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "reasoning", messages: [{ role: "user", content: "call 2" }] }
      });
      expect(c2.statusCode).toBe(200);

      const c3 = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "reasoning", messages: [{ role: "user", content: "call 3" }] }
      });
      expect(c3.statusCode).toBe(402);
      expect(c3.json().code).toBe("BUDGET_EXCEEDED");
      expect(c3.json().spent_usd - c3.json().limit_usd).toBeLessThanOrEqual(0.2);
      expect(exceededEvents).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("configures full DeepSeek routing from DEEPSEEK_API_KEY while keeping local zero-cost embeddings", async () => {
    const routing = createRoutingFromEnv({ DEEPSEEK_API_KEY: "sk-deepseek-demo" });
    expect(routing.fast.primary.provider).toBe("openai-compatible");
    expect(routing.fast.primary.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(routing.fast.primary.model).toBe("deepseek-chat");
    expect(routing.reasoning.primary.model).toBe("deepseek-chat");
    expect(routing.judge.primary.model).toBe("deepseek-chat");
    expect(routing.coding.primary.model).toBe("deepseek-chat");
    expect(routing.embedding.primary.provider).toBe("mock");

    const { app } = buildModelGatewayServer({
      adminSecret: "sec",
      routing
    });
    try {
      const tokRes = await app.inject({
        method: "POST",
        url: "/admin/tokens",
        headers: { "x-admin-secret": "sec" },
        payload: { run_id: "run_ds", caller_role: "critic", budget_limit_usd: 5.0 }
      });
      const token = tokRes.json().token as string;

      const embedRes = await app.inject({
        method: "POST",
        url: "/v1/embed",
        headers: { authorization: `Bearer ${token}` },
        payload: { tier: "embedding", texts: ["重复提交订单", "结算按钮连点两笔订单"] }
      });
      expect(embedRes.statusCode).toBe(200);
      expect(embedRes.json().vectors).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});
