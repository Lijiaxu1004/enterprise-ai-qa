import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  FixActionOutcomeEnum,
  type FixTicketItem,
  type RepairScope
} from "@ai-qa/contracts";
import { type ModelGatewayClient, PromptLibrary } from "@ai-qa/persona-engine";

const execFileAsync = promisify(execFile);

export const CodeEditSchema = z.object({
  file: z.string().min(1),
  search: z.string().min(1),
  replace: z.string()
});
export type CodeEdit = z.infer<typeof CodeEditSchema>;

export const CodingAgentPatchPlanSchema = z.object({
  action: FixActionOutcomeEnum,
  root_cause: z.string().min(1),
  edits: z.array(CodeEditSchema).default([]),
  cross_repo_issue: z
    .object({
      repo: z.string().min(1),
      suggestion: z.string().min(1)
    })
    .optional()
});
export type CodingAgentPatchPlan = z.infer<typeof CodingAgentPatchPlanSchema>;

export interface CodingAgentRequest {
  mode: "L2" | "L3";
  ticket: FixTicketItem;
  repairScope: RepairScope;
  writableRepoDir: string;
  readonlyRepoDirs: Record<string, string>;
  verifyFailureFeedback?: string | undefined;
  attemptNumber: number;
}

export interface CodingAgentAdapter {
  readonly name: string;
  propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan>;
}

function listWorkspaceFiles(rootDir: string, maxFiles = 60): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length >= maxFiles) return;
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        files.push(relative(rootDir, full).replace(/\\/g, "/"));
      }
      if (files.length >= maxFiles) return;
    }
  };
  walk(rootDir);
  return files;
}

function collectRelevantSnippets(
  repoDir: string,
  files: string[],
  maxTotalChars = 16_000
): Record<string, string> {
  const snippets: Record<string, string> = {};
  let used = 0;
  for (const rel of files) {
    if (!/\.(ts|tsx|js|jsx|json|yaml|yml)$/i.test(rel)) continue;
    const raw = readFileSync(join(repoDir, rel), "utf8");
    const slice = raw.slice(0, 3500);
    if (used + slice.length > maxTotalChars) break;
    snippets[rel] = slice;
    used += slice.length;
  }
  return snippets;
}

/**
 * 内置默认编码 Agent：直接通过 @ai-qa/model-gateway 的 coding 档位分析并产出结构化局部补丁。
 */
export class GatewayCodingAgentAdapter implements CodingAgentAdapter {
  public readonly name = "gateway-coding-agent";

  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly prompts = new PromptLibrary()
  ) {}

  async propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan> {
    const writableFiles = listWorkspaceFiles(request.writableRepoDir);
    const writableSnippets = collectRelevantSnippets(
      request.writableRepoDir,
      writableFiles,
      14_000
    );

    const readonlyContext: Record<string, Record<string, string>> = {};
    for (const [repoName, repoDir] of Object.entries(request.readonlyRepoDirs)) {
      const rFiles = listWorkspaceFiles(repoDir, 20);
      readonlyContext[repoName] = collectRelevantSnippets(repoDir, rFiles, 6_000);
    }

    const userPayload = {
      mode: request.mode,
      attempt: request.attemptNumber,
      ticket: request.ticket,
      repair_scope: request.repairScope,
      writable_repo_files: writableFiles,
      writable_snippets: writableSnippets,
      readonly_repo_snippets: readonlyContext,
      ...(request.verifyFailureFeedback
        ? { previous_verify_failure: request.verifyFailureFeedback }
        : {})
    };

    const resp = await this.gateway.complete({
      tier: "coding",
      response_format: "json",
      temperature: 0.1,
      messages: [
        { role: "system", content: this.prompts.getTemplate("fixer_agent") },
        { role: "user", content: JSON.stringify(userPayload) }
      ]
    });

    const cleaned = resp.text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    return CodingAgentPatchPlanSchema.parse(JSON.parse(cleaned));
  }
}

/**
 * 可选外部无界面 CLI 编码 Agent 适配器（如 claude -p / codex exec），遵循统一抽象层可随时替换。
 */
export class ExternalCliCodingAgentAdapter implements CodingAgentAdapter {
  public readonly name: string;

  constructor(
    private readonly options: {
      cliBinary: string;
      baseArgs: string[];
      gatewayBaseUrl: string;
      runToken: string;
      timeoutMs?: number | undefined;
    }
  ) {
    this.name = `external-cli:${options.cliBinary}`;
  }

  async propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan> {
    const promptJson = JSON.stringify({
      mode: request.mode,
      ticket: request.ticket,
      repair_scope: request.repairScope,
      readonly_repos: Object.keys(request.readonlyRepoDirs),
      ...(request.verifyFailureFeedback
        ? { previous_verify_failure: request.verifyFailureFeedback }
        : {})
    });

    const { stdout } = await execFileAsync(
      this.options.cliBinary,
      [...this.options.baseArgs, promptJson],
      {
        cwd: request.writableRepoDir,
        timeout: this.options.timeoutMs ?? 180_000,
        env: {
          ...process.env,
          AI_QA_GATEWAY_URL: this.options.gatewayBaseUrl,
          AI_QA_RUN_TOKEN: this.options.runToken
        }
      }
    );

    return CodingAgentPatchPlanSchema.parse(JSON.parse(stdout.trim()));
  }
}
