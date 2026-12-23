import { basename, resolve } from "node:path";
import type { FixResult, FixTicketPayload } from "@ai-qa/contracts";
import {
  type CodingAgentAdapter,
  FixerRunner,
  LocalScopedToolboxRunner,
  ReActCodingAgentAdapter
} from "@ai-qa/fixer-agent";
import { type ModelGatewayClient, ProjectMemoryStore } from "@ai-qa/persona-engine";
import type { RalphLoopHooks } from "./ralph-loop.js";

export interface CreateV4FixerHookOptions {
  gateway: ModelGatewayClient;
  repoDir: string;
  verifyCommands: string[];
  branchName?: string | undefined;
  memoryStore?: ProjectMemoryStore | undefined;
  codingAgent?: CodingAgentAdapter | undefined;
  onTraceLog?: ((line: string) => void) | undefined;
}

/**
 * 构建接入 V4.0 ReAct 工具链（FixerToolset）与 ProjectMemoryStore 的标准编排修复 Hook，
 * 使 Docker / GitOps 生产编排器、CLI 与本地工作台共享同一套自主修复管线。
 */
export function createV4FixerHook(options: CreateV4FixerHookOptions): RalphLoopHooks["runFixer"] {
  const memoryStore =
    options.memoryStore ??
    new ProjectMemoryStore(resolve(options.repoDir, ".ai-qa"), basename(options.repoDir));
  const toolbox = new LocalScopedToolboxRunner(options.repoDir, options.verifyCommands);
  const codingAgent: CodingAgentAdapter =
    options.codingAgent ??
    new ReActCodingAgentAdapter(options.gateway, {
      toolbox,
      memoryStore,
      onTraceStep: (t) => {
        if (t.action === "tool_call" && t.toolName) {
          options.onTraceLog?.(
            `[ReAct #${t.iteration}] ${t.toolName}(${JSON.stringify(t.toolArgs ?? {})})`
          );
        }
      }
    });

  const fixerRunner = new FixerRunner();

  return async ({ mode, payload }: { mode: "L2" | "L3"; round: number; payload: FixTicketPayload }): Promise<FixResult> => {
    const result = await fixerRunner.runRound({
      mode,
      payload,
      writableRepoDir: options.repoDir,
      branchName: options.branchName ?? `ai-qa/fix-${payload.run_id}`,
      codingAgent,
      toolbox
    });
    memoryStore.recordFixOutcome({
      fixResult: result,
      tickets: payload.tickets
    });
    return result;
  };
}
