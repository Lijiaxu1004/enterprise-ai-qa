import { z } from "zod";
import type { RunMode } from "@ai-qa/contracts";
import type { ModelGatewayClient } from "./gateway-client.js";
import { ReActAgentLoop, ToolRegistry } from "./react-agent-loop.js";

export interface HumanCheckpointPayload {
  reason: string;
  question: string;
  actionHint?: string | undefined;
}

export class HumanCheckpointPauseError extends Error {
  constructor(public readonly checkpoint: HumanCheckpointPayload) {
    super(`Execution paused for human intervention: ${checkpoint.reason}`);
    this.name = "HumanCheckpointPauseError";
  }
}

export interface SpecialistHandlers {
  runSecurityProbe?: (input: {
    route: string;
    hypothesis: string;
  }) => Promise<{ vulnerable: boolean; summary: string }>;
  runRepoInvestigator?: (input: {
    route: string;
    errorSignal: string;
  }) => Promise<{ rootCause: string; suspectFiles: string[] }>;
  runTargetedRepro?: (input: {
    route: string;
    stepsHint: string;
  }) => Promise<{ reproduced: boolean; detail: string }>;
}

export const CoordinatorDecisionSchema = z.object({
  summary: z.string().min(1),
  specialist_reports: z
    .array(
      z.object({
        specialist: z.string(),
        outcome: z.string()
      })
    )
    .default([]),
  recommended_next_mode: z.enum(["L1", "L2", "L3"]).default("L1")
});
export type CoordinatorDecision = z.infer<typeof CoordinatorDecisionSchema>;

/**
 * V4.0 Phase 3：动态专家协同（Handoff）与 Human-in-the-Loop 协调器。
 * 主控 Agent 可按需派发安全越权探测（L1）、只读源码侦探（L2）或定向复现（L1），
 * 遇到验证码或高风险确认时可发出 HumanCheckpointPauseError 断点挂起。
 */
export class AgentSwarmCoordinator {
  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly handlers: SpecialistHandlers = {}
  ) {}

  buildRegistry(onHumanPause?: (cp: HumanCheckpointPayload) => void): ToolRegistry {
    const registry = new ToolRegistry();

    registry.register({
      name: "handoff_to_security_agent",
      description:
        "Delegate a targeted privilege/access-control probe to the Security Specialist Agent. Args: { route: string, hypothesis: string }",
      requiredMode: "L1",
      inputSchema: z.object({
        route: z.string().min(1),
        hypothesis: z.string().min(1)
      }),
      execute: async (args) => {
        if (!this.handlers.runSecurityProbe) {
          return { vulnerable: false, summary: "No security handler attached" };
        }
        return this.handlers.runSecurityProbe(args);
      }
    });

    registry.register({
      name: "handoff_to_reproducer",
      description:
        "Delegate a deterministic replay check to the Reproducer Agent. Args: { route: string, stepsHint: string }",
      requiredMode: "L1",
      inputSchema: z.object({
        route: z.string().min(1),
        stepsHint: z.string().min(1)
      }),
      execute: async (args) => {
        if (!this.handlers.runTargetedRepro) {
          return { reproduced: false, detail: "No reproducer handler attached" };
        }
        return this.handlers.runTargetedRepro(args);
      }
    });

    registry.register({
      name: "handoff_to_repo_investigator",
      description:
        "Delegate read-only source code root-cause investigation (L2+). Args: { route: string, errorSignal: string }",
      requiredMode: "L2",
      inputSchema: z.object({
        route: z.string().min(1),
        errorSignal: z.string().min(1)
      }),
      execute: async (args) => {
        if (!this.handlers.runRepoInvestigator) {
          return { rootCause: "No repo investigator attached", suspectFiles: [] };
        }
        return this.handlers.runRepoInvestigator(args);
      }
    });

    registry.register({
      name: "request_human_intervention",
      description:
        "Pause autonomous execution and ask a human operator for help (e.g. CAPTCHA, 2FA, or risky fix approval). Args: { reason: string, question: string, actionHint?: string }",
      requiredMode: "L1",
      inputSchema: z.object({
        reason: z.string().min(1),
        question: z.string().min(1),
        actionHint: z.string().optional()
      }),
      execute: async (args) => {
        onHumanPause?.(args);
        throw new HumanCheckpointPauseError(args);
      }
    });

    return registry;
  }

  async coordinate(input: {
    mode: RunMode;
    objective: string;
    maxIterations?: number | undefined;
  }): Promise<{
    decision: CoordinatorDecision | null;
    pausedForHuman?: HumanCheckpointPayload | undefined;
    stopReason: string;
  }> {
    let pausedCheckpoint: HumanCheckpointPayload | undefined;
    const registry = this.buildRegistry((cp) => {
      pausedCheckpoint = cp;
    });

    const loop = new ReActAgentLoop(this.gateway);
    const systemPrompt = [
      "You are the V4.0 QA Swarm Coordinator Agent.",
      "Dynamically delegate sub-tasks to specialist agents via tool_call, or submit final synthesis via action='final'.",
      "Never invoke tools outside your authorized mode."
    ].join("\n");

    const res = await loop.run({
      tier: "reasoning",
      mode: input.mode,
      systemPrompt,
      initialObjective: input.objective,
      registry,
      finalSchema: CoordinatorDecisionSchema,
      maxIterations: input.maxIterations ?? 6
    });

    if (pausedCheckpoint) {
      return {
        decision: null,
        pausedForHuman: pausedCheckpoint,
        stopReason: "waiting_human"
      };
    }

    return {
      decision: res.finalOutput
        ? {
            summary: res.finalOutput.summary,
            specialist_reports: res.finalOutput.specialist_reports ?? [],
            recommended_next_mode: res.finalOutput.recommended_next_mode ?? "L1"
          }
        : null,
      stopReason: res.stopReason
    };
  }
}
