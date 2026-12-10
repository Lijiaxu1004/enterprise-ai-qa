import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  type ModelGatewayClient,
  type ProjectMemoryStore,
  PromptLibrary,
  ReActAgentLoop,
  type ReActStepTrace,
  ToolRegistry
} from "@ai-qa/persona-engine";
import {
  type CodingAgentAdapter,
  type CodingAgentPatchPlan,
  CodingAgentPatchPlanSchema,
  type CodingAgentRequest
} from "./coding-agent.js";
import type { ToolboxRunner } from "./toolbox-runner.js";

function resolveRepoRoot(
  repoArg: string | undefined,
  writableRepoDir: string,
  readonlyRepoDirs: Record<string, string>
): string {
  if (!repoArg || repoArg === "writable" || repoArg === "default") {
    return resolve(writableRepoDir);
  }
  const ro = readonlyRepoDirs[repoArg];
  if (!ro) {
    throw new Error(`Unknown repository "${repoArg}"`);
  }
  return resolve(ro);
}

function resolveSafeFile(rootDir: string, relFile: string): string {
  const rootAbs = resolve(rootDir);
  const abs = resolve(rootAbs, relFile);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) {
    throw new Error(`Path traversal blocked: "${relFile}"`);
  }
  return abs;
}

function walkRepoFiles(rootDir: string, subdir?: string, limit = 200): string[] {
  const base = subdir ? resolveSafeFile(rootDir, subdir) : resolve(rootDir);
  if (!existsSync(base)) return [];
  const results: string[] = [];
  const walk = (dir: string) => {
    if (results.length >= limit) return;
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        results.push(relative(rootDir, full).replace(/\\/g, "/"));
      }
      if (results.length >= limit) return;
    }
  };
  walk(base);
  return results;
}

export interface ReActCodingAgentOptions {
  toolbox?: ToolboxRunner | undefined;
  prompts?: PromptLibrary | undefined;
  memoryStore?: ProjectMemoryStore | undefined;
  maxIterations?: number | undefined;
  onTraceStep?: ((trace: ReActStepTrace) => void) | undefined;
}

/**
 * V4.0 自主代码侦探 Fixer Agent：
 * 通过 ReAct Tool-Use 循环按需检索/阅读任意深层文件并验证，彻底摆脱 14KB 截断盲猜限制。
 */
export class ReActCodingAgentAdapter implements CodingAgentAdapter {
  public readonly name = "react-coding-agent";
  private readonly prompts: PromptLibrary;

  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly options: ReActCodingAgentOptions = {}
  ) {
    this.prompts = options.prompts ?? new PromptLibrary();
  }

  async propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan> {
    const registry = new ToolRegistry();

    registry.register({
      name: "list_repo_files",
      description:
        "List files in the writable repository (or a named readonly repo). Args: { repo?: string, subdir?: string, limit?: number }",
      requiredMode: "L2",
      inputSchema: z.object({
        repo: z.string().optional(),
        subdir: z.string().optional(),
        limit: z.number().int().min(1).max(300).default(120)
      }),
      execute: async (args) => {
        const root = resolveRepoRoot(
          args.repo,
          request.writableRepoDir,
          request.readonlyRepoDirs
        );
        return { files: walkRepoFiles(root, args.subdir, args.limit) };
      }
    });

    registry.register({
      name: "search_repo_code",
      description:
        "Search source files in the repository for a text substring (case-insensitive). Args: { query: string, repo?: string, subdir?: string }",
      requiredMode: "L2",
      inputSchema: z.object({
        query: z.string().min(1),
        repo: z.string().optional(),
        subdir: z.string().optional()
      }),
      execute: async (args) => {
        const root = resolveRepoRoot(
          args.repo,
          request.writableRepoDir,
          request.readonlyRepoDirs
        );
        const files = walkRepoFiles(root, args.subdir, 250);
        const needle = args.query.toLowerCase();
        const matches: Array<{ file: string; line: number; preview: string }> = [];

        for (const rel of files) {
          if (!/\.(ts|tsx|js|jsx|mjs|cjs|vue|py|go|java|json|yaml|yml|md)$/i.test(rel)) {
            continue;
          }
          const lines = readFileSync(join(root, rel), "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i]!.toLowerCase().includes(needle)) {
              matches.push({
                file: rel,
                line: i + 1,
                preview: lines[i]!.trim().slice(0, 160)
              });
              if (matches.length >= 40) return { matches, truncated: true };
            }
          }
        }
        return { matches, truncated: false };
      }
    });

    registry.register({
      name: "read_repo_file",
      description:
        "Read a bounded line range (max 150 lines) from a repository file. Args: { file: string, startLine?: number, endLine?: number, repo?: string }",
      requiredMode: "L2",
      inputSchema: z.object({
        file: z.string().min(1),
        startLine: z.number().int().min(1).default(1),
        endLine: z.number().int().min(1).default(120),
        repo: z.string().optional()
      }),
      execute: async (args) => {
        const root = resolveRepoRoot(
          args.repo,
          request.writableRepoDir,
          request.readonlyRepoDirs
        );
        const abs = resolveSafeFile(root, args.file);
        if (!existsSync(abs)) {
          return { error: `File not found: ${args.file}` };
        }
        const allLines = readFileSync(abs, "utf8").split(/\r?\n/);
        const start = Math.max(1, args.startLine ?? 1);
        const end = Math.min(allLines.length, Math.max(start, Math.min(args.endLine ?? 120, start + 149)));
        return {
          file: args.file,
          totalLines: allLines.length,
          startLine: start,
          endLine: end,
          content: allLines.slice(start - 1, end).join("\n")
        };
      }
    });

    if (this.options.toolbox) {
      const tb = this.options.toolbox;
      registry.register({
        name: "run_whitelisted_verify",
        description: `Run one of the whitelisted verification commands (${tb.listAllowedCommands().join(", ") || "none"}). Args: { command: string }`,
        requiredMode: "L3",
        inputSchema: z.object({ command: z.string().min(1) }),
        execute: async (args) => tb.runVerify(args.command)
      });
    }

    const baseFixerPrompt = this.prompts.getTemplate("fixer_agent");
    const systemPrompt = [
      baseFixerPrompt,
      "",
      "## ReAct Tool-Use Protocol (V4.0)",
      "You are an autonomous repo-investigating engineer. Do NOT guess file contents.",
      "On each step, return STRICT JSON matching ONE of:",
      '1) Tool call: { "thought": "...", "action": "tool_call", "tool_name": "<name>", "tool_args": { ... } }',
      '2) Final patch plan: { "thought": "...", "action": "final", "final_output": { "action": "fixed|root_cause_only|out_of_scope|cannot_fix", "root_cause": "...", "edits": [{"file":"...","search":"...","replace":"..."}], "cross_repo_issue": optional } }',
      `Mode is "${request.mode}". In L2 mode, edits MUST be []. Always investigate with list_repo_files / search_repo_code / read_repo_file before submitting final_output.`
    ].join("\n");

    const historicalMemory = this.options.memoryStore?.buildFixMemoryHint(request.ticket);
    const objective = JSON.stringify({
      mode: request.mode,
      attempt: request.attemptNumber,
      ticket: request.ticket,
      repair_scope: request.repairScope,
      readonly_repos: Object.keys(request.readonlyRepoDirs),
      ...(historicalMemory ? { historical_memory: historicalMemory } : {}),
      ...(request.verifyFailureFeedback
        ? { previous_verify_failure: request.verifyFailureFeedback }
        : {})
    });

    const loop = new ReActAgentLoop(this.gateway);
    const result = await loop.run({
      tier: "coding",
      mode: request.mode,
      systemPrompt,
      initialObjective: objective,
      registry,
      finalSchema: CodingAgentPatchPlanSchema,
      maxIterations: this.options.maxIterations ?? 8,
      temperature: 0.1,
      onStep: this.options.onTraceStep
    });

    if (result.finalOutput) {
      return {
        ...result.finalOutput,
        edits: result.finalOutput.edits ?? []
      };
    }

    const investigated = result.trace
      .filter((t) => t.action === "tool_call" && t.toolName)
      .map((t) => `${t.toolName}(${JSON.stringify(t.toolArgs ?? {})})`)
      .join(" -> ");

    return {
      action: "cannot_fix",
      root_cause: `ReAct coding agent stopped (${result.stopReason}) after ${result.trace.length} step(s)${investigated ? `: ${investigated}` : ""}`,
      edits: []
    };
  }
}
