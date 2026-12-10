import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type AiQaConfig,
  type Finding,
  type FixResult,
  parseAiQaYaml,
  projectFindingsToFixTicket,
  type RepairScope,
  type RunState
} from "@ai-qa/contracts";
import {
  type CodingAgentAdapter,
  type CodingAgentPatchPlan,
  type CodingAgentRequest,
  FixerRunner,
  GatewayCodingAgentAdapter,
  LocalScopedToolboxRunner,
  ReActCodingAgentAdapter
} from "@ai-qa/fixer-agent";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv
} from "@ai-qa/model-gateway";
import { InProcessModelGatewayClient, ProjectMemoryStore } from "@ai-qa/persona-engine";
import { listRunSummaries } from "@ai-qa/report-web";
import { loadLocalEnvFiles } from "../env-loader.js";
import { runReportCommand } from "./report.js";
import { runAutonomousQaCommand } from "./run.js";

const execFileAsync = promisify(execFile);

const DEFAULT_WRITABLE_ALLOWED_PATHS = [
  "src/**",
  "app/**",
  "web/**",
  "pages/**",
  "components/**",
  "lib/**"
];

export interface FixCommandOptions {
  repoDir: string;
  runId?: string | undefined;
  mode?: "L2" | "L3" | undefined;
  branchName?: string | undefined;
  artifactsDir?: string | undefined;
  maxTicketsPerRound?: number | undefined;
  maxAttemptsPerTicket?: number | undefined;
  includeP2?: boolean | undefined;
  budgetUsd?: number | undefined;
  allowPaths?: string[] | undefined;
  forbidPaths?: string[] | undefined;
  verifyCommands?: string[] | undefined;
  allowDirty?: boolean | undefined;
  legacySingleShot?: boolean | undefined;
  reverify?: boolean | undefined;
  reverifyUrl?: string | undefined;
  mock?: boolean | undefined;
  json?: boolean | undefined;
  openReport?: boolean | undefined;
  reportPort?: number | undefined;
  cwd?: string | undefined;
  codingAgent?: CodingAgentAdapter | undefined;
}

export interface FixCommandResult {
  exitCode: number;
  runId: string;
  mode: "L2" | "L3";
  repoDir: string;
  branch: string;
  fixResult: FixResult | null;
  fixReportPath?: string | undefined;
  reverifyRunId?: string | undefined;
  reverifyReadinessScore?: number | null | undefined;
  reportServerClose?: (() => Promise<void>) | undefined;
  error?: string | undefined;
}

/**
 * Offline mock coding adapter used when `--mock` (or no coding API key) is active
 * and no custom `codingAgent` was injected.
 */
class OfflineMockCodingAgentAdapter implements CodingAgentAdapter {
  public readonly name = "offline-mock-coding-agent";

  async propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan> {
    if (request.mode === "L2") {
      return {
        action: "root_cause_only",
        root_cause: `[mock-L2] Root cause candidate on route "${request.ticket.location_hint.route}": ${request.ticket.expected} (actual: ${request.ticket.actual})`,
        edits: []
      };
    }
    return {
      action: "cannot_fix",
      root_cause:
        "[mock-L3] Offline mock mode cannot synthesize repository-specific patches; configure DEEPSEEK_API_KEY or inject a CodingAgentAdapter for live L3 edits.",
      edits: []
    };
  }
}

async function assertGitRepoAndCleanliness(
  repoDir: string,
  mode: "L2" | "L3",
  allowDirty: boolean
): Promise<{ currentBranch: string; dirtyCount: number }> {
  try {
    const inside = (
      await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repoDir })
    ).stdout.trim();
    if (inside !== "true") {
      throw new Error("not inside work tree");
    }
  } catch {
    throw new Error(`Target directory is not a Git repository: ${repoDir}`);
  }

  const currentBranch = (
    await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoDir })
  ).stdout.trim();

  const statusOut = (
    await execFileAsync("git", ["status", "--porcelain=v1"], { cwd: repoDir })
  ).stdout;
  const dirtyLines = statusOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (mode === "L3" && dirtyLines.length > 0 && !allowDirty) {
    throw new Error(
      `Git working tree in "${repoDir}" has ${dirtyLines.length} uncommitted change(s). ` +
        `Commit/stash them first, run with --mode L2 (read-only), or pass --allow-dirty.`
    );
  }

  return { currentBranch, dirtyCount: dirtyLines.length };
}

function renderFixMarkdownReport(
  fixResult: FixResult,
  mode: "L2" | "L3",
  repoDir: string
): string {
  const lines: string[] = [
    `# AI QA ${mode} Self-Healing Report`,
    "",
    `- **Run ID**: \`${fixResult.run_id}\` (Round ${fixResult.round})`,
    `- **Repository**: \`${repoDir}\``,
    `- **Branch**: \`${fixResult.branch}\``,
    `- **Commits**: ${fixResult.commits.length > 0 ? fixResult.commits.map((c) => `\`${c}\``).join(", ") : "None"}`,
    `- **Scope Violations**: ${fixResult.scope_violations.length}`,
    "",
    "## Per-Ticket Results",
    ""
  ];

  for (const item of fixResult.per_ticket) {
    lines.push(
      `### ${item.ticket_id} — \`${item.action}\``,
      `- **Root Cause**: ${item.root_cause}`,
      `- **Changed Files**: ${item.changed_files.length > 0 ? item.changed_files.map((f) => `\`${f}\``).join(", ") : "None"}`,
      ...(item.cross_repo_issue
        ? [
            `- **Cross-Repo Attribution**: \`${item.cross_repo_issue.repo}\` — ${item.cross_repo_issue.suggestion}`
          ]
        : []),
      ""
    );
  }

  if (fixResult.verify.length > 0) {
    lines.push("## Verification Commands", "");
    for (const v of fixResult.verify) {
      lines.push(`- \`${v.command}\` -> exit code \`${v.exit_code}\``);
    }
    lines.push("");
  }

  return lines.join("\n");
}

export async function runFixCommand(options: FixCommandOptions): Promise<FixCommandResult> {
  const baseCwd = options.cwd ?? process.cwd();
  loadLocalEnvFiles(baseCwd);

  const repoDir = resolve(baseCwd, options.repoDir);
  if (!existsSync(repoDir)) {
    const msg = `Repository directory does not exist: ${repoDir}`;
    if (!options.json) console.error(`[ai-qa fix] Error: ${msg}`);
    return {
      exitCode: 1,
      runId: options.runId ?? "",
      mode: options.mode ?? "L3",
      repoDir,
      branch: "",
      fixResult: null,
      error: msg
    };
  }

  const mode: "L2" | "L3" = options.mode === "L2" ? "L2" : "L3";
  const artifactsRoot = resolve(baseCwd, options.artifactsDir ?? "artifacts");
  const log = (msg: string) => {
    if (!options.json) console.log(msg);
  };

  // 1. Resolve target Run Bundle
  let runId = options.runId;
  if (!runId) {
    const summaries = listRunSummaries(artifactsRoot);
    if (summaries.length === 0) {
      const msg = `No saved runs found under ${artifactsRoot}/runs. Run \`ai-qa run <url>\` first.`;
      if (!options.json) console.error(`[ai-qa fix] Error: ${msg}`);
      return {
        exitCode: 1,
        runId: "",
        mode,
        repoDir,
        branch: "",
        fixResult: null,
        error: msg
      };
    }
    runId = summaries[0]!.runId;
  }

  const runDir = join(artifactsRoot, "runs", runId);
  const statePath = join(runDir, "run_state.json");
  const findingsPath = join(runDir, "findings.json");
  if (!existsSync(statePath) || !existsSync(findingsPath)) {
    const msg = `Run bundle "${runId}" is missing run_state.json or findings.json under ${runDir}`;
    if (!options.json) console.error(`[ai-qa fix] Error: ${msg}`);
    return {
      exitCode: 1,
      runId,
      mode,
      repoDir,
      branch: "",
      fixResult: null,
      error: msg
    };
  }

  const runState = JSON.parse(readFileSync(statePath, "utf8")) as RunState;
  const findings = JSON.parse(readFileSync(findingsPath, "utf8")) as Finding[];
  const fixResultsPath = join(runDir, "fix_results.json");
  const previousFixResults: FixResult[] = existsSync(fixResultsPath)
    ? (JSON.parse(readFileSync(fixResultsPath, "utf8")) as FixResult[])
    : [];
  const nextRound = previousFixResults.length + 1;

  // 2. Git safety & cleanliness preflight
  let currentBranch = "HEAD";
  try {
    const gitInfo = await assertGitRepoAndCleanliness(
      repoDir,
      mode,
      Boolean(options.allowDirty)
    );
    currentBranch = gitInfo.currentBranch;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!options.json) console.error(`[ai-qa fix] Error: ${msg}`);
    return {
      exitCode: 1,
      runId,
      mode,
      repoDir,
      branch: currentBranch,
      fixResult: null,
      error: msg
    };
  }

  // 3. Load ai-qa.yaml repair scope (or safe defaults + CLI overrides)
  let parsedConfig: AiQaConfig | undefined;
  const aiQaYamlPath = join(repoDir, "ai-qa.yaml");
  if (existsSync(aiQaYamlPath)) {
    parsedConfig = parseAiQaYaml(readFileSync(aiQaYamlPath, "utf8"));
  }

  const allowedPaths =
    options.allowPaths && options.allowPaths.length > 0
      ? options.allowPaths
      : parsedConfig?.repair?.allowed_paths ?? DEFAULT_WRITABLE_ALLOWED_PATHS;
  const forbiddenPaths = [
    ...(parsedConfig?.repair?.forbidden_paths ?? []),
    ...(options.forbidPaths ?? [])
  ];
  const verifyCommands =
    options.verifyCommands && options.verifyCommands.length > 0
      ? options.verifyCommands
      : parsedConfig?.repair?.verify_commands ?? [];

  const repairScope: RepairScope = {
    writable_repo: parsedConfig?.project.name ?? basename(repoDir),
    allowed_paths: allowedPaths,
    forbidden_paths: forbiddenPaths,
    readonly_repos: (parsedConfig?.repair?.related_readonly_repos ?? []).map((r) => r.repo)
  };

  // 4. Project sanitized fix tickets (qa_feedback.json)
  const payload = projectFindingsToFixTicket({
    runId,
    round: nextRound,
    repairScope,
    findings,
    includeP2: Boolean(options.includeP2)
  });
  writeFileSync(
    join(runDir, "qa_feedback.json"),
    JSON.stringify(payload, null, 2) + "\n",
    "utf8"
  );

  const targetBranch =
    mode === "L2" ? currentBranch : options.branchName ?? `ai-qa/fix-${runId}`;

  log(`\nEnterprise AI QA CLI (v2.2) — ${mode} Local Self-Healing`);
  log(`  Run ID      : ${runId} (round ${nextRound})`);
  log(`  Repository  : ${repoDir}`);
  log(`  Branch      : ${targetBranch}${mode === "L2" ? " (read-only)" : ""}`);
  log(`  Tickets     : ${payload.tickets.length} actionable defect(s)`);

  if (payload.tickets.length === 0) {
    log(`\n[OK] No actionable P0/P1${options.includeP2 ? "/P2" : ""} defects to fix.`);
    const emptyResult: FixResult = {
      schema_version: "1.0",
      run_id: runId,
      round: nextRound,
      branch: targetBranch,
      commits: [],
      per_ticket: [],
      verify: [],
      modified_existing_tests: [],
      scope_violations: []
    };
    if (options.json) {
      console.log(JSON.stringify({ exitCode: 0, fixResult: emptyResult }, null, 2));
    }
    return {
      exitCode: 0,
      runId,
      mode,
      repoDir,
      branch: targetBranch,
      fixResult: emptyResult
    };
  }

  // 5. Boot in-process Model Gateway + CodingAgentAdapter + FixerRunner
  const routing = options.mock ? createDefaultMockRouting() : createRoutingFromEnv();
  const usingMock = routing.coding.primary.provider === "mock";
  const budgetUsd = options.budgetUsd ?? 2.0;

  const { app: gwApp, tokenStore, budgetTracker } = buildModelGatewayServer({
    adminSecret: "cli-fix-internal-secret",
    routing
  });
  budgetTracker.registerRun(`${runId}:fix:${nextRound}`, budgetUsd);
  const fixerToken = tokenStore.issue(`${runId}:fix:${nextRound}`, "fixer").token;
  const fixerGw = new InProcessModelGatewayClient(gwApp, fixerToken);

  const fixMemoryStore = new ProjectMemoryStore(resolve(repoDir, ".ai-qa"), basename(repoDir));
  const toolbox = new LocalScopedToolboxRunner(repoDir, verifyCommands);
  const codingAgent: CodingAgentAdapter =
    options.codingAgent ??
    (usingMock
      ? new OfflineMockCodingAgentAdapter()
      : options.legacySingleShot
        ? new GatewayCodingAgentAdapter(fixerGw)
        : new ReActCodingAgentAdapter(fixerGw, {
            toolbox,
            memoryStore: fixMemoryStore,
            onTraceStep: (t) => {
              if (t.action === "tool_call" && t.toolName) {
                log(`  [ReAct #${t.iteration}] ${t.toolName}(${JSON.stringify(t.toolArgs ?? {})})`);
              }
            }
          }));

  const runner = new FixerRunner();

  log(
    `  CodingAgent : ${codingAgent.name} (${routing.coding.primary.provider}/${routing.coding.primary.model})`
  );
  log(
    `  Verify Cmds : ${verifyCommands.length > 0 ? verifyCommands.join(" && ") : "(none configured)"}`
  );
  log(`\n[1/2] Executing ${mode} round...`);

  const fixResult = await runner.runRound({
    mode,
    payload,
    writableRepoDir: repoDir,
    branchName: targetBranch,
    codingAgent,
    toolbox,
    maxTicketsPerRound: options.maxTicketsPerRound ?? 3,
    maxAttemptsPerTicket: options.maxAttemptsPerTicket ?? 3
  });

  fixMemoryStore.recordFixOutcome({ fixResult, tickets: payload.tickets });

  // 6. Persist updated fix_results.json and fix_report.md
  const updatedFixResults = [...previousFixResults, fixResult];
  writeFileSync(
    fixResultsPath,
    JSON.stringify(updatedFixResults, null, 2) + "\n",
    "utf8"
  );
  const fixReportPath = join(runDir, "fix_report.md");
  writeFileSync(fixReportPath, renderFixMarkdownReport(fixResult, mode, repoDir), "utf8");

  log(`\n[2/2] ${mode} round finished:`);
  for (const item of fixResult.per_ticket) {
    log(`  - ${item.ticket_id} -> ${item.action} | ${item.root_cause}`);
  }
  if (fixResult.commits.length > 0) {
    log(`  Commits     : ${fixResult.commits.join(", ")} on branch ${fixResult.branch}`);
  }
  if (fixResult.scope_violations.length > 0) {
    log(`  Violations  : ${fixResult.scope_violations.join("; ")}`);
  }
  log(`  Saved       : ${fixResultsPath}`);

  // 7. Optional post-fix live re-verification
  let reverifyRunId: string | undefined;
  let reverifyReadinessScore: number | null | undefined;
  const targetUrlCandidate = options.reverifyUrl ?? runState.trigger.repo;

  if (
    options.reverify &&
    mode === "L3" &&
    fixResult.commits.length > 0 &&
    /^https?:\/\//i.test(targetUrlCandidate)
  ) {
    log(`\n[Reverify] Running post-fix L1 verification against ${targetUrlCandidate}...`);
    const reverifyRes = await runAutonomousQaCommand({
      url: targetUrlCandidate,
      artifactsDir: options.artifactsDir,
      mock: options.mock,
      json: true
    });
    reverifyRunId = reverifyRes.runId;
    reverifyReadinessScore = reverifyRes.runState.readiness_score ?? null;
    log(
      `[Reverify] Completed (${reverifyRunId}): Readiness=${reverifyReadinessScore ?? "—"}/100`
    );
  }

  let reportServerClose: (() => Promise<void>) | undefined;
  if (options.openReport) {
    const rep = await runReportCommand({
      runId,
      artifactsDir: options.artifactsDir,
      port: options.reportPort ?? 8080,
      autoOpen: true
    });
    reportServerClose = rep.close;
  }

  const exitCode = fixResult.scope_violations.length > 0 ? 1 : 0;

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          exitCode,
          runId,
          mode,
          repoDir,
          branch: fixResult.branch,
          fixResult,
          fixReportPath,
          reverifyRunId,
          reverifyReadinessScore
        },
        null,
        2
      )
    );
  }

  return {
    exitCode,
    runId,
    mode,
    repoDir,
    branch: fixResult.branch,
    fixResult,
    fixReportPath,
    reverifyRunId,
    reverifyReadinessScore,
    reportServerClose
  };
}
