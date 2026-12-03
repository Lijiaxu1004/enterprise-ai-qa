import type { FastifyInstance } from "fastify";
import type {
  CompleteRequest,
  CompleteResponse,
  EmbedRequest,
  EmbedResponse
} from "@ai-qa/model-gateway";

export class GatewayBudgetExceededError extends Error {
  constructor(
    public readonly runId: string,
    public readonly spentUsd: number,
    public readonly limitUsd: number
  ) {
    super(
      `Model gateway budget exceeded for run ${runId}: spent $${spentUsd} / limit $${limitUsd}`
    );
    this.name = "GatewayBudgetExceededError";
  }
}

export interface ModelGatewayClient {
  complete(request: CompleteRequest): Promise<CompleteResponse>;
  embed(request: EmbedRequest): Promise<EmbedResponse>;
}

export class HttpModelGatewayClient implements ModelGatewayClient {
  constructor(
    private readonly baseUrl: string,
    private readonly runToken: string
  ) {}

  async complete(request: CompleteRequest): Promise<CompleteResponse> {
    const resp = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v1/complete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.runToken}`
      },
      body: JSON.stringify(request)
    });

    if (resp.status === 402) {
      const body = (await resp.json().catch(() => ({}))) as {
        run_id?: string;
        spent_usd?: number;
        limit_usd?: number;
      };
      throw new GatewayBudgetExceededError(
        body.run_id ?? "unknown",
        body.spent_usd ?? 0,
        body.limit_usd ?? 0
      );
    }

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`Model gateway HTTP ${resp.status}: ${txt.slice(0, 200)}`);
    }

    return (await resp.json()) as CompleteResponse;
  }

  async embed(request: EmbedRequest): Promise<EmbedResponse> {
    const resp = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v1/embed`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.runToken}`
      },
      body: JSON.stringify(request)
    });

    if (resp.status === 402) {
      const body = (await resp.json().catch(() => ({}))) as {
        run_id?: string;
        spent_usd?: number;
        limit_usd?: number;
      };
      throw new GatewayBudgetExceededError(
        body.run_id ?? "unknown",
        body.spent_usd ?? 0,
        body.limit_usd ?? 0
      );
    }

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`Model gateway embed HTTP ${resp.status}: ${txt.slice(0, 200)}`);
    }

    return (await resp.json()) as EmbedResponse;
  }
}

export class InProcessModelGatewayClient implements ModelGatewayClient {
  constructor(
    private readonly app: FastifyInstance,
    private readonly runToken: string
  ) {}

  async complete(request: CompleteRequest): Promise<CompleteResponse> {
    const res = await this.app.inject({
      method: "POST",
      url: "/v1/complete",
      headers: { authorization: `Bearer ${this.runToken}` },
      payload: request
    });

    if (res.statusCode === 402) {
      const body = res.json() as {
        run_id?: string;
        spent_usd?: number;
        limit_usd?: number;
      };
      throw new GatewayBudgetExceededError(
        body.run_id ?? "unknown",
        body.spent_usd ?? 0,
        body.limit_usd ?? 0
      );
    }

    if (res.statusCode >= 400) {
      throw new Error(`In-process gateway HTTP ${res.statusCode}: ${res.body}`);
    }

    return res.json() as CompleteResponse;
  }

  async embed(request: EmbedRequest): Promise<EmbedResponse> {
    const res = await this.app.inject({
      method: "POST",
      url: "/v1/embed",
      headers: { authorization: `Bearer ${this.runToken}` },
      payload: request
    });

    if (res.statusCode === 402) {
      const body = res.json() as {
        run_id?: string;
        spent_usd?: number;
        limit_usd?: number;
      };
      throw new GatewayBudgetExceededError(
        body.run_id ?? "unknown",
        body.spent_usd ?? 0,
        body.limit_usd ?? 0
      );
    }

    if (res.statusCode >= 400) {
      throw new Error(`In-process gateway embed HTTP ${res.statusCode}: ${res.body}`);
    }

    return res.json() as EmbedResponse;
  }
}
