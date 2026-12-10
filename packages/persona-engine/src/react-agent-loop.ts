import { z } from "zod";
import type { RunMode } from "@ai-qa/contracts";
import type { CompleteRequest } from "@ai-qa/model-gateway";
import { GatewayBudgetExceededError, type ModelGatewayClient } from "./gateway-client.js";

const MODE_RANK: Record<RunMode, number> = {
  L1: 1,
  L2: 2,
  L3: 3
};

export interface AgentTool<TInput = any, TOutput = unknown> {
  name: string;
  description: string;
  requiredMode: RunMode;
  inputSchema: z.ZodType<TInput>;
  execute(input: TInput): Promise<TOutput>;
}

export class ToolPermissionDeniedError extends Error {
  constructor(toolName: string, currentMode: RunMode, requiredMode: RunMode) {
    super(
      `Tool "${toolName}" requires mode ${requiredMode}, which is blocked in ${currentMode} mode`
    );
    this.name = "ToolPermissionDeniedError";
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  register<TInput, TOutput>(tool: AgentTool<TInput, TOutput>): this {
    this.tools.set(tool.name, tool as AgentTool);
    return this;
  }

  listAllowedTools(mode: RunMode): AgentTool[] {
    const curRank = MODE_RANK[mode];
    return [...this.tools.values()].filter((t) => MODE_RANK[t.requiredMode] <= curRank);
  }

  describeAllowedTools(mode: RunMode): Array<{ name: string; description: string }> {
    return this.listAllowedTools(mode).map((t) => ({
      name: t.name,
      description: t.description
    }));
  }

  async invoke(
    mode: RunMode,
    name: string,
    rawArgs: unknown
  ): Promise<{ ok: boolean; output?: unknown; error?: string }> {
    const tool = this.tools.get(name);
    if (!tool) {
      return { ok: false, error: `Unknown tool "${name}"` };
    }
    if (MODE_RANK[tool.requiredMode] > MODE_RANK[mode]) {
      throw new ToolPermissionDeniedError(name, mode, tool.requiredMode);
    }
    const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        error: `Invalid arguments for "${name}": ${parsed.error.issues.map((i) => i.message).join("; ")}`
      };
    }
    try {
      const output = await tool.execute(parsed.data);
      return { ok: true, output };
    } catch (err) {
      if (err instanceof Error && err.name === "HumanCheckpointPauseError") {
        throw err;
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}

export const ReActStepDecisionSchema = z.object({
  thought: z.string().default(""),
  action: z.enum(["tool_call", "final"]),
  tool_name: z.string().optional(),
  tool_args: z.record(z.string(), z.unknown()).optional(),
  final_output: z.unknown().optional()
});
export type ReActStepDecision = z.infer<typeof ReActStepDecisionSchema>;

export interface ReActStepTrace {
  iteration: number;
  thought: string;
  action: "tool_call" | "final" | "parse_error" | "loop_breaker";
  toolName?: string | undefined;
  toolArgs?: Record<string, unknown> | undefined;
  observationPreview?: string | undefined;
  spentUsd: number;
}

export interface ReActRunResult<TFinal> {
  finalOutput: TFinal | null;
  trace: ReActStepTrace[];
  totalSpentUsd: number;
  stopReason: "final" | "max_iterations" | "loop_breaker" | "waiting_human";
}

function stripJsonFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * 通用 ReAct Tool-Use 自主决策循环内核：
 * 基于权限裁剪后的 ToolRegistry 执行 Plan -> Tool Call -> Observe -> Reflect，
 * 内置重复调用防死循环检测与 HTTP 402 预算硬熔断透传。
 */
export class ReActAgentLoop {
  constructor(private readonly gateway: ModelGatewayClient) {}

  async run<TFinal>(options: {
    tier: CompleteRequest["tier"];
    mode: RunMode;
    systemPrompt: string;
    initialObjective: string;
    registry: ToolRegistry;
    finalSchema: z.ZodType<TFinal>;
    maxIterations?: number | undefined;
    temperature?: number | undefined;
    onStep?: ((trace: ReActStepTrace) => void) | undefined;
  }): Promise<ReActRunResult<TFinal>> {
    const maxIterations = options.maxIterations ?? 8;
    const allowedTools = options.registry.describeAllowedTools(options.mode);
    const trace: ReActStepTrace[] = [];
    const history: Array<{
      iteration: number;
      thought: string;
      tool?: string;
      args?: unknown;
      observation?: unknown;
    }> = [];

    let totalSpentUsd = 0;
    let lastCallSignature = "";
    let repeatCount = 0;

    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      const userPayload = {
        iteration,
        max_iterations: maxIterations,
        mode: options.mode,
        objective: options.initialObjective,
        available_tools: allowedTools,
        history: history.slice(-10)
      };

      let respText: string;
      try {
        const resp = await this.gateway.complete({
          tier: options.tier,
          response_format: "json",
          temperature: options.temperature ?? 0.1,
          messages: [
            { role: "system", content: options.systemPrompt },
            { role: "user", content: JSON.stringify(userPayload) }
          ]
        });
        totalSpentUsd += resp.costUsd;
        respText = resp.text;
      } catch (err) {
        if (err instanceof GatewayBudgetExceededError) {
          throw err;
        }
        const errTrace: ReActStepTrace = {
          iteration,
          thought: `Gateway error: ${err instanceof Error ? err.message : String(err)}`,
          action: "parse_error",
          spentUsd: totalSpentUsd
        };
        trace.push(errTrace);
        options.onStep?.(errTrace);
        history.push({
          iteration,
          thought: errTrace.thought,
          observation: { error: errTrace.thought }
        });
        continue;
      }

      let decision: ReActStepDecision;
      try {
        decision = ReActStepDecisionSchema.parse(JSON.parse(stripJsonFences(respText)));
      } catch (parseErr) {
        const errMsg = `Invalid ReAct JSON output: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
        const errTrace: ReActStepTrace = {
          iteration,
          thought: errMsg,
          action: "parse_error",
          spentUsd: totalSpentUsd
        };
        trace.push(errTrace);
        options.onStep?.(errTrace);
        history.push({
          iteration,
          thought: errMsg,
          observation: { error: "Response must match { thought, action: 'tool_call'|'final', ... }" }
        });
        continue;
      }

      if (decision.action === "final") {
        const parsedFinal = options.finalSchema.safeParse(decision.final_output);
        if (parsedFinal.success) {
          const finalTrace: ReActStepTrace = {
            iteration,
            thought: decision.thought,
            action: "final",
            spentUsd: totalSpentUsd
          };
          trace.push(finalTrace);
          options.onStep?.(finalTrace);
          return {
            finalOutput: parsedFinal.data,
            trace,
            totalSpentUsd,
            stopReason: "final"
          };
        }

        const schemaErr = parsedFinal.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ");
        const errTrace: ReActStepTrace = {
          iteration,
          thought: decision.thought,
          action: "parse_error",
          observationPreview: `final_output schema invalid: ${schemaErr}`,
          spentUsd: totalSpentUsd
        };
        trace.push(errTrace);
        options.onStep?.(errTrace);
        history.push({
          iteration,
          thought: decision.thought,
          observation: { error: `final_output validation failed: ${schemaErr}` }
        });
        continue;
      }

      // action === "tool_call"
      const toolName = decision.tool_name ?? "";
      const toolArgs = decision.tool_args ?? {};
      const sig = `${toolName}::${JSON.stringify(toolArgs)}`;
      if (sig === lastCallSignature) {
        repeatCount += 1;
      } else {
        lastCallSignature = sig;
        repeatCount = 1;
      }

      if (repeatCount >= 3) {
        const loopTrace: ReActStepTrace = {
          iteration,
          thought: decision.thought,
          action: "loop_breaker",
          toolName,
          toolArgs,
          observationPreview: `Loop breaker triggered after 3 identical calls to "${toolName}"`,
          spentUsd: totalSpentUsd
        };
        trace.push(loopTrace);
        options.onStep?.(loopTrace);
        return {
          finalOutput: null,
          trace,
          totalSpentUsd,
          stopReason: "loop_breaker"
        };
      }

      let invokeRes: { ok: boolean; output?: unknown; error?: string };
      try {
        invokeRes = await options.registry.invoke(options.mode, toolName, toolArgs);
      } catch (err) {
        if (err instanceof Error && err.name === "HumanCheckpointPauseError") {
          const pauseTrace: ReActStepTrace = {
            iteration,
            thought: decision.thought,
            action: "tool_call",
            toolName,
            toolArgs,
            observationPreview: err.message,
            spentUsd: totalSpentUsd
          };
          trace.push(pauseTrace);
          options.onStep?.(pauseTrace);
          return {
            finalOutput: null,
            trace,
            totalSpentUsd,
            stopReason: "waiting_human"
          };
        }
        throw err;
      }
      const obsStr = JSON.stringify(invokeRes);
      const stepTrace: ReActStepTrace = {
        iteration,
        thought: decision.thought,
        action: "tool_call",
        toolName,
        toolArgs,
        observationPreview: obsStr.slice(0, 300),
        spentUsd: totalSpentUsd
      };
      trace.push(stepTrace);
      options.onStep?.(stepTrace);

      history.push({
        iteration,
        thought: decision.thought,
        tool: toolName,
        args: toolArgs,
        observation: invokeRes
      });
    }

    return {
      finalOutput: null,
      trace,
      totalSpentUsd,
      stopReason: "max_iterations"
    };
  }
}
