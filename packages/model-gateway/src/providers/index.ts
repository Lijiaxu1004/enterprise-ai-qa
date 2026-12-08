import { createHash } from "node:crypto";
import type {
  ChatMessage,
  CompleteRequest,
  EmbedRequest,
  RouteTargetConfig,
  TokenUsage
} from "../types.js";

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly retryable: boolean
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

export interface ProviderCompleteOutput {
  text: string;
  usage: TokenUsage;
}

export interface ProviderEmbedOutput {
  vectors: number[][];
  usage: TokenUsage;
}

export interface ModelProviderAdapter {
  complete(
    target: RouteTargetConfig,
    request: CompleteRequest
  ): Promise<ProviderCompleteOutput>;
  embed?(
    target: RouteTargetConfig,
    request: EmbedRequest
  ): Promise<ProviderEmbedOutput>;
}

function flattenContentToText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((p) => (p.type === "text" ? p.text : `[image:${p.mimeType}]`))
    .join("\n");
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.5));
}

export class OpenAICompatibleProvider implements ModelProviderAdapter {
  async complete(
    target: RouteTargetConfig,
    request: CompleteRequest
  ): Promise<ProviderCompleteOutput> {
    const baseUrl = (target.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const isDeepSeek =
      baseUrl.toLowerCase().includes("deepseek.com") ||
      target.model.toLowerCase().startsWith("deepseek-");
    const allowImages = target.supportsVision ?? !isDeepSeek;
    const apiKey =
      target.apiKey ??
      (isDeepSeek ? process.env["DEEPSEEK_API_KEY"] : undefined) ??
      process.env["OPENAI_API_KEY"] ??
      "";
    if (!apiKey) {
      throw new ProviderHttpError("Missing API key for openai-compatible provider", 500, false);
    }

    const isReasonerModel = target.model.toLowerCase().includes("reasoner");
    const buildMessages = (withImages: boolean) =>
      request.messages.map((m) => ({
        role: m.role,
        content:
          typeof m.content === "string"
            ? m.content
            : !withImages
              ? flattenContentToText(m.content)
              : m.content.map((part) =>
                  part.type === "text"
                    ? { type: "text", text: part.text }
                    : {
                        type: "image_url",
                        image_url: { url: `data:${part.mimeType};base64,${part.data}` }
                      }
                )
      }));

    const hasImageParts = request.messages.some(
      (m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_base64")
    );

    const doFetch = (withImages: boolean) =>
      fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: target.model,
          messages: buildMessages(withImages),
          ...(request.temperature !== undefined && !isReasonerModel
            ? { temperature: request.temperature }
            : {}),
          ...(request.max_tokens !== undefined ? { max_tokens: request.max_tokens } : {}),
          ...(request.response_format === "json" && !isReasonerModel
            ? { response_format: { type: "json_object" } }
            : {})
        })
      });

    let resp = await doFetch(allowImages);
    // If an OpenAI-compatible provider rejects image_url parts with 400/422, safely degrade to text-only
    if (!resp.ok && allowImages && hasImageParts && (resp.status === 400 || resp.status === 422)) {
      resp = await doFetch(false);
    }

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new ProviderHttpError(
        `OpenAI-compatible upstream HTTP ${resp.status}: ${errBody.slice(0, 200)}`,
        resp.status,
        resp.status === 429 || resp.status >= 500
      );
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    const fallbackPromptLen = request.messages.reduce(
      (acc, m) => acc + flattenContentToText(m.content).length,
      0
    );
    return {
      text,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? estimateTokens(String(fallbackPromptLen)),
        outputTokens: data.usage?.completion_tokens ?? estimateTokens(text)
      }
    };
  }

  async embed(
    target: RouteTargetConfig,
    request: EmbedRequest
  ): Promise<ProviderEmbedOutput> {
    const baseUrl = (target.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const apiKey = target.apiKey ?? process.env["OPENAI_API_KEY"] ?? "";
    if (!apiKey) {
      throw new ProviderHttpError("Missing API key for embedding provider", 500, false);
    }

    const resp = await fetch(`${baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({ model: target.model, input: request.texts })
    });

    if (!resp.ok) {
      throw new ProviderHttpError(
        `Embedding upstream HTTP ${resp.status}`,
        resp.status,
        resp.status === 429 || resp.status >= 500
      );
    }

    const data = (await resp.json()) as {
      data?: Array<{ embedding: number[] }>;
      usage?: { prompt_tokens?: number };
    };
    return {
      vectors: (data.data ?? []).map((d) => d.embedding),
      usage: {
        inputTokens:
          data.usage?.prompt_tokens ?? estimateTokens(request.texts.join(" ")),
        outputTokens: 0
      }
    };
  }
}

export class AnthropicProvider implements ModelProviderAdapter {
  async complete(
    target: RouteTargetConfig,
    request: CompleteRequest
  ): Promise<ProviderCompleteOutput> {
    const baseUrl = (target.baseUrl ?? "https://api.anthropic.com/v1").replace(/\/$/, "");
    const apiKey = target.apiKey ?? process.env["ANTHROPIC_API_KEY"] ?? "";
    if (!apiKey) {
      throw new ProviderHttpError("Missing API key for anthropic provider", 500, false);
    }

    const systemText = request.messages
      .filter((m) => m.role === "system")
      .map((m) => flattenContentToText(m.content))
      .join("\n\n");

    const nonSystem = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role,
        content:
          typeof m.content === "string"
            ? m.content
            : m.content.map((part) =>
                part.type === "text"
                  ? { type: "text", text: part.text }
                  : {
                      type: "image",
                      source: {
                        type: "base64",
                        media_type: part.mimeType,
                        data: part.data
                      }
                    }
              )
      }));

    const resp = await fetch(`${baseUrl}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: target.model,
        max_tokens: request.max_tokens ?? 4096,
        ...(systemText ? { system: systemText } : {}),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        messages: nonSystem
      })
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new ProviderHttpError(
        `Anthropic upstream HTTP ${resp.status}: ${errBody.slice(0, 200)}`,
        resp.status,
        resp.status === 429 || resp.status >= 500
      );
    }

    const data = (await resp.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("");

    return {
      text,
      usage: {
        inputTokens: data.usage?.input_tokens ?? estimateTokens(JSON.stringify(nonSystem)),
        outputTokens: data.usage?.output_tokens ?? estimateTokens(text)
      }
    };
  }
}

export class GeminiProvider implements ModelProviderAdapter {
  async complete(
    target: RouteTargetConfig,
    request: CompleteRequest
  ): Promise<ProviderCompleteOutput> {
    const baseUrl = (
      target.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta"
    ).replace(/\/$/, "");
    const apiKey = target.apiKey ?? process.env["GEMINI_API_KEY"] ?? "";
    if (!apiKey) {
      throw new ProviderHttpError("Missing API key for gemini provider", 500, false);
    }

    const systemText = request.messages
      .filter((m) => m.role === "system")
      .map((m) => flattenContentToText(m.content))
      .join("\n\n");

    const contents = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts:
          typeof m.content === "string"
            ? [{ text: m.content }]
            : m.content.map((p) =>
                p.type === "text"
                  ? { text: p.text }
                  : { inline_data: { mime_type: p.mimeType, data: p.data } }
              )
      }));

    const resp = await fetch(
      `${baseUrl}/models/${encodeURIComponent(target.model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          ...(systemText
            ? { system_instruction: { parts: [{ text: systemText }] } }
            : {}),
          contents,
          generationConfig: {
            ...(request.temperature !== undefined
              ? { temperature: request.temperature }
              : {}),
            ...(request.max_tokens !== undefined
              ? { maxOutputTokens: request.max_tokens }
              : {}),
            ...(request.response_format === "json"
              ? { responseMimeType: "application/json" }
              : {})
          }
        })
      }
    );

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new ProviderHttpError(
        `Gemini upstream HTTP ${resp.status}: ${errBody.slice(0, 200)}`,
        resp.status,
        resp.status === 429 || resp.status >= 500
      );
    }

    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("");

    return {
      text,
      usage: {
        inputTokens:
          data.usageMetadata?.promptTokenCount ?? estimateTokens(JSON.stringify(contents)),
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? estimateTokens(text)
      }
    };
  }
}

export interface MockBehavior {
  failStatusSequence?: number[] | undefined;
  fixedOutputText?: string | undefined;
  fixedUsage?: TokenUsage | undefined;
}

export class MockProvider implements ModelProviderAdapter {
  private readonly callCounters = new Map<string, number>();
  private readonly behaviors = new Map<string, MockBehavior>();

  configureModel(model: string, behavior: MockBehavior): void {
    this.behaviors.set(model, behavior);
    this.callCounters.set(model, 0);
  }

  async complete(
    target: RouteTargetConfig,
    request: CompleteRequest
  ): Promise<ProviderCompleteOutput> {
    const behavior = this.behaviors.get(target.model);
    const callIdx = this.callCounters.get(target.model) ?? 0;
    this.callCounters.set(target.model, callIdx + 1);

    const scriptedStatus = behavior?.failStatusSequence?.[callIdx];
    if (scriptedStatus && scriptedStatus >= 400) {
      throw new ProviderHttpError(
        `Mock simulated HTTP ${scriptedStatus} on ${target.model}`,
        scriptedStatus,
        scriptedStatus === 429 || scriptedStatus >= 500
      );
    }

    const combinedPrompt = request.messages
      .map((m) => flattenContentToText(m.content))
      .join("\n");
    let text = behavior?.fixedOutputText;
    if (text === undefined) {
      if (request.response_format === "json") {
        if (combinedPrompt.includes("want_screenshot") && combinedPrompt.includes("goal_completed")) {
          let decisionObj: Record<string, unknown> | null = null;
          try {
            const userMsg = request.messages.find((m) => m.role === "user");
            const sysMsg = request.messages.find((m) => m.role === "system");
            const userText = userMsg ? flattenContentToText(userMsg.content) : "{}";
            const sysText = sysMsg ? flattenContentToText(sysMsg.content) : "";
            const parsedUser = JSON.parse(userText) as {
              step_number?: number;
              recent_steps?: Array<{ action?: string; target?: string }>;
              observation?: {
                url?: string;
                a11yTree?: Array<{ role?: string; name?: string; disabled?: boolean }>;
              };
            };
            const stepNum = parsedUser.step_number ?? 1;
            const visitedTargets = new Set(
              (parsedUser.recent_steps ?? []).map((s) => `${s.action ?? ""}:${s.target ?? ""}`)
            );
            const routeHintMatch = sysText.match(
              /以下页面或入口尚未被当前人格覆盖，请优先依次切换探索：([^\n]+)/
            );
            const unvisitedRoutes = routeHintMatch?.[1]
              ? routeHintMatch[1]
                  .split("、")
                  .map((s) => s.trim())
                  .filter((r) => r.length > 0 && !visitedTargets.has(`navigate:${r}`))
              : [];

            if (unvisitedRoutes.length > 0 && stepNum <= 10) {
              const nextRoute = unvisitedRoutes[0]!;
              decisionObj = {
                thought: `[mock] 发现未覆盖业务页面 ${nextRoute}，切换前往检查渲染与交互状态。`,
                expect: `页面 ${nextRoute} 正常加载且无报错`,
                goal_completed: false,
                want_screenshot: true,
                frustration_delta: 0,
                action: { action: "navigate", target: nextRoute }
              };
            } else if (stepNum <= 3) {
              const candidates = (parsedUser.observation?.a11yTree ?? []).filter(
                (n) =>
                  !n.disabled &&
                  (n.role === "link" || n.role === "button") &&
                  n.name &&
                  n.name.trim().length > 0 &&
                  !visitedTargets.has(`click:${n.name.trim()}`)
              );
              const nextNode = candidates[0];
              if (nextNode && nextNode.name) {
                decisionObj = {
                  thought: `[mock] 尝试点击当前页面交互元素「${nextNode.name.trim()}」验证响应反馈。`,
                  expect: `元素「${nextNode.name.trim()}」响应正常`,
                  goal_completed: false,
                  want_screenshot: true,
                  frustration_delta: 0,
                  action: {
                    action: "click",
                    target: nextNode.name.trim()
                  }
                };
              }
            }
          } catch {
            // fallback below
          }

          if (!decisionObj) {
            const isFirstStep = combinedPrompt.includes('"step_number":1');
            decisionObj = isFirstStep
              ? {
                  thought: "[mock] 首次进入目标页面，等待首屏稳定并采集可视化快照。",
                  expect: "页面主视图正常渲染，无脚本报错或白屏",
                  goal_completed: false,
                  want_screenshot: true,
                  frustration_delta: 0,
                  action: { action: "wait", target: "body", value: "200" }
                }
              : {
                  thought: "[mock] 已完成当前页面及已发现路由巡检，结束本轮探索。",
                  expect: "全站主要页面可用性检查完成",
                  goal_completed: true,
                  want_screenshot: true,
                  frustration_delta: 0,
                  action: { action: "assert", target: "body" }
                };
          }
          text = JSON.stringify(decisionObj);
        } else if (
          combinedPrompt.includes("trigger_reason") &&
          combinedPrompt.includes("steps_history")
        ) {
          text = JSON.stringify({
            observations: [],
            goal_scores: {
              functional: { score: 4, rationale: "[mock] 主路径功能响应正常" },
              usability: { score: 4, rationale: "[mock] 页面交互入口清晰" },
              data_integrity: { score: 5, rationale: "[mock] 未发现数据异常" },
              compliance: { score: 5, rationale: "[mock] 合规检查通过" }
            }
          });
        } else {
          text = JSON.stringify({
            ok: true,
            model: target.model,
            echoLength: combinedPrompt.length
          });
        }
      } else {
        text = `[mock:${target.model}] processed ${combinedPrompt.length} chars`;
      }
    }

    const usage: TokenUsage = behavior?.fixedUsage ?? {
      inputTokens: estimateTokens(combinedPrompt),
      outputTokens: estimateTokens(text)
    };

    return { text, usage };
  }

  async embed(
    _target: RouteTargetConfig,
    request: EmbedRequest
  ): Promise<ProviderEmbedOutput> {
    const vectors = request.texts.map((txt) => {
      const digest = createHash("sha256").update(txt, "utf8").digest();
      const vec: number[] = [];
      for (let i = 0; i < 16; i++) {
        vec.push(Number((((digest[i] ?? 0) / 255) * 2 - 1).toFixed(4)));
      }
      return vec;
    });
    return {
      vectors,
      usage: {
        inputTokens: estimateTokens(request.texts.join(" ")),
        outputTokens: 0
      }
    };
  }
}

export async function invokeWithRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  baseDelayMs = 20
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const isNetworkTransient =
        !(err instanceof ProviderHttpError) &&
        err instanceof Error &&
        /fetch failed|econnreset|etimedout|eai_again|socket hang up|und_err|network|abort/i.test(
          `${err.message} ${String((err as { cause?: unknown }).cause ?? "")}`
        );
      const retryable =
        err instanceof ProviderHttpError ? err.retryable : isNetworkTransient;
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delay = (isNetworkTransient ? Math.max(baseDelayMs, 250) : baseDelayMs) * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}
