import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import {
  type AiQaConfig,
  type Finding,
  type FixResult,
  parseAiQaYaml,
  type Persona,
  PersonaSchema,
  type PersonaScoreSample,
  projectFindingsToFixTicket,
  type RawObservation,
  type RepairScope,
  RunStateSchema
} from "@ai-qa/contracts";
import {
  type ObservationObjectiveMeta,
  SevenStageDenoisePipeline
} from "@ai-qa/denoise-pipeline";
import {
  H5PlaywrightDriver,
  launchHeadlessBrowser,
  type MobileGeometryReport,
  resolveLocalBrowserExecutable,
  WebPlaywrightDriver
} from "@ai-qa/drivers";
import {
  type CodingAgentAdapter,
  type CodingAgentPatchPlan,
  type CodingAgentRequest,
  FixerRunner,
  LocalScopedToolboxRunner,
  ReActCodingAgentAdapter
} from "@ai-qa/fixer-agent";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  isVisionCapableTarget
} from "@ai-qa/model-gateway";
import {
  AgentSwarmCoordinator,
  CoverageLedger,
  type ExplorationGoal,
  GatewayBudgetExceededError,
  InProcessModelGatewayClient,
  PersonaAgentRunner,
  ProjectMemoryStore,
  PromptLibrary
} from "@ai-qa/persona-engine";

export const WorkbenchRunRequestSchema = z.object({
  url: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "URL must start with http:// or https://"),
  target: z.enum(["web", "h5"]).default("web"),
  personas: z.array(z.string().min(1)).min(1).default(["picky-pm", "novice-user"]),
  focusGoals: z.array(z.string().trim().min(1)).default([]),
  username: z.string().trim().optional(),
  password: z.string().optional(),
  maxSteps: z.number().int().min(1).max(35).default(6),
  budgetUsd: z.number().min(0.1).max(50).default(2.0),
  vision: z.boolean().optional(),
  mock: z.boolean().default(false),
  crawlAllPages: z.boolean().default(true),
  autoFixRepoDir: z.string().trim().optional(),
  autoFixMode: z.enum(["none", "L2", "L3"]).default("none"),
  reverifyAfterFix: z.boolean().default(true)
});
export type WorkbenchRunRequest = z.infer<typeof WorkbenchRunRequestSchema>;

export const WorkbenchFixRequestSchema = z.object({
  repoDir: z.string().trim().min(1),
  mode: z.enum(["L2", "L3"]).default("L2"),
  branchName: z.string().trim().optional(),
  includeP2: z.boolean().default(false),
  allowDirty: z.boolean().default(false),
  useMock: z.boolean().default(false)
});
export type WorkbenchFixRequest = z.infer<typeof WorkbenchFixRequestSchema>;

const execFileAsync = promisify(execFile);

class WorkbenchOfflineMockCodingAgent implements CodingAgentAdapter {
  public readonly name = "workbench-offline-mock-coding-agent";

  async propose(request: CodingAgentRequest): Promise<CodingAgentPatchPlan> {
    if (request.mode === "L2") {
      return {
        action: "root_cause_only",
        root_cause: `[mock-L2] 路由 "${request.ticket.location_hint.route}" 疑似缺陷根因：${request.ticket.expected}（实测：${request.ticket.actual}）`,
        edits: []
      };
    }
    return {
      action: "cannot_fix",
      root_cause:
        "[mock-L3] Mock 模式无法针对具体业务仓库生成真实代码补丁；请配置 DEEPSEEK_API_KEY 关闭 Mock 后再执行 L3 自动修复。",
      edits: []
    };
  }
}

export interface WorkbenchJobRecord {
  jobId: string;
  runId: string;
  status: "queued" | "running" | "waiting_human" | "completed" | "failed";
  targetUrl: string;
  targetMode: "web" | "h5";
  personas: string[];
  startedAt: string;
  finishedAt: string | null;
  logs: string[];
  readinessScore: number | null;
  verdict: string | null;
  findingsCount: number | null;
  spentUsd: number;
  error: string | null;
  humanCheckpoint?:
    | {
        reason: string;
        question: string;
        requestedAt: string;
        resolvedAt?: string | undefined;
        humanResponse?: string | undefined;
      }
    | undefined;
}

export interface WorkbenchCapabilities {
  version: string;
  writable: boolean;
  readOnlyReason?: string | undefined;
  browserAvailable: boolean;
  browserPath: string | null;
  llmProvider: string;
  llmModel: string;
  visionEnabled: boolean;
  agentEngine: {
    goalStack: boolean;
    siteCoverage: boolean;
    projectMemory: boolean;
    reactFixer: boolean;
  };
  memoryProjects: string[];
  personas: Array<{ id: string; displayName: string; summary: string }>;
}

export class WorkbenchReadOnlyError extends Error {
  constructor(message = "Report viewer is running in read-only mode") {
    super(message);
    this.name = "WorkbenchReadOnlyError";
  }
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultPersonasDir = existsSync(resolve(currentDir, "../../../configs/personas"))
  ? resolve(currentDir, "../../../configs/personas")
  : resolve(currentDir, "../../configs/personas");
const defaultPromptsDir = existsSync(resolve(currentDir, "../../../prompts"))
  ? resolve(currentDir, "../../../prompts")
  : resolve(currentDir, "../../prompts");

function loadEnvIfPresent(): void {
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(process.cwd(), "deploy/.env"),
    resolve(process.cwd(), "../deploy/.env"),
    resolve(process.cwd(), "../../deploy/.env"),
    resolve(currentDir, "../../deploy/.env"),
    resolve(currentDir, "../../../deploy/.env"),
    resolve(currentDir, "../../../../deploy/.env")
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val && !process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

async function tryPreLogin(
  baseUrl: string,
  username: string,
  password: string,
  storageStatePath: string
): Promise<{ ok: boolean; captchaDetected?: boolean; reason?: string; postLoginUrl?: string }> {
  const browser = await launchHeadlessBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 25_000 }).catch(() => {});
    await page.waitForTimeout(800);
    let passInput = page.locator('input[type="password"]:visible').first();
    if ((await passInput.count()) === 0) {
      const trigger = page
        .locator('button:visible, a:visible')
        .filter({ hasText: /登\s*录|login|sign\s*in/i })
        .first();
      if ((await trigger.count()) > 0) {
        await trigger.click().catch(() => {});
        await page.waitForTimeout(1000);
        passInput = page.locator('input[type="password"]:visible').first();
      }
    }
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 1200);
    if (/验证码|captcha|滑块|verify.*human|recaptcha|turnstile/i.test(text)) {
      return {
        ok: false,
        captchaDetected: true,
        reason: "Detected CAPTCHA/anti-bot check; refusing to bypass"
      };
    }
    if ((await passInput.count()) === 0) {
      return { ok: false, reason: "No visible password field found" };
    }
    const userInput = page
      .locator(
        'input:not([type="password"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):visible'
      )
      .first();
    if ((await userInput.count()) === 0) {
      return { ok: false, reason: "No visible username/account field found" };
    }
    await userInput.click().catch(() => {});
    await userInput.fill(username);
    await passInput.click().catch(() => {});
    await passInput.fill(password);

    const btn = page
      .locator('button:visible, [role="button"]:visible, input[type="submit"]:visible')
      .filter({ hasText: /登\s*录|sign\s*in|log\s*in|submit/i })
      .first();
    if ((await btn.count()) > 0) {
      await btn.click();
    } else {
      const formSubmit = page.locator('form button[type="submit"]:visible').first();
      if ((await formSubmit.count()) > 0) await formSubmit.click();
      else await passInput.press("Enter");
    }

    // Wait up to 6s for SPA route change or password field disappearance
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(500);
      const stillHasPass = (await page.locator('input[type="password"]:visible').count()) > 0;
      const curUrl = page.url();
      if (!stillHasPass && !/login/i.test(curUrl)) {
        break;
      }
    }

    const postLoginUrl = page.url();
    const stillOnLogin =
      (await page.locator('input[type="password"]:visible').count()) > 0;
    if (stillOnLogin) {
      const errSnippet = (await page.locator("body").innerText().catch(() => ""))
        .replace(/\s+/g, " ")
        .slice(0, 180);
      return {
        ok: false,
        reason: `登录后仍停留在登录页 (${postLoginUrl})，请检查账号/密码是否正确 (${errSnippet})`
      };
    }

    await context.storageState({ path: storageStatePath });
    const sessionEntries = await page
      .evaluate(() => {
        const ss = (globalThis as { sessionStorage?: Storage }).sessionStorage;
        return ss ? Object.entries(ss) : [];
      })
      .catch(() => [] as Array<[string, string]>);
    writeFileSync(`${storageStatePath}.session.json`, JSON.stringify(sessionEntries), "utf8");
    return { ok: true, postLoginUrl };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

export class WorkbenchCoordinator {
  private readonly jobs = new Map<string, WorkbenchJobRecord>();
  private readonly jobsDir: string;
  private readonly pendingHumanResumes = new Map<
    string,
    (response: { action?: string | undefined; note?: string | undefined }) => void
  >();
  private readonly readOnly: boolean;

  constructor(
    private readonly artifactsRoot: string,
    options: { readOnly?: boolean | undefined } = {}
  ) {
    loadEnvIfPresent();
    this.readOnly = options.readOnly ?? process.env["READ_ONLY_MODE"] === "true";
    this.jobsDir = resolve(this.artifactsRoot, "workbench-jobs");
    this.loadPersistedJobs();
  }

  private persistJob(job: WorkbenchJobRecord): void {
    if (this.readOnly) return;
    try {
      mkdirSync(this.jobsDir, { recursive: true });
      writeFileSync(
        join(this.jobsDir, `${job.jobId}.json`),
        JSON.stringify(job, null, 2) + "\n",
        "utf8"
      );
    } catch {
      // Ignore write failures in read-only or restricted environments
    }
  }

  private loadPersistedJobs(): void {
    if (!existsSync(this.jobsDir)) return;
    const loaded: WorkbenchJobRecord[] = [];
    for (const file of readdirSync(this.jobsDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(
          readFileSync(join(this.jobsDir, file), "utf8")
        ) as WorkbenchJobRecord;
        if (!parsed || typeof parsed.jobId !== "string") continue;
        if (parsed.status === "queued" || parsed.status === "running") {
          parsed.status = "failed";
          parsed.finishedAt = parsed.finishedAt ?? new Date().toISOString();
          parsed.error = parsed.error ?? "任务因服务重启中断";
          parsed.logs = [
            ...(Array.isArray(parsed.logs) ? parsed.logs : []),
            `[${new Date().toTimeString().slice(0, 8)}] [系统恢复] 检测到服务重启，未完成的任务已标记为中断`
          ].slice(-200);
          this.persistJob(parsed);
        }
        loaded.push(parsed);
      } catch {
        // Ignore corrupted job files
      }
    }
    loaded.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const job of loaded) {
      this.jobs.set(job.jobId, job);
    }
  }

  private isArtifactsWritable(): { writable: boolean; reason?: string } {
    if (this.readOnly) {
      return { writable: false, reason: "Report viewer is configured in read-only mode" };
    }
    try {
      if (!existsSync(this.artifactsRoot)) {
        mkdirSync(this.artifactsRoot, { recursive: true });
      }
      accessSync(this.artifactsRoot, constants.W_OK);
      return { writable: true };
    } catch {
      return { writable: false, reason: "Artifacts directory is mounted read-only" };
    }
  }

  getCapabilities(): WorkbenchCapabilities {
    const writeState = this.isArtifactsWritable();
    const browserPath = resolveLocalBrowserExecutable() ?? null;
    const routing = createRoutingFromEnv();
    const personas: Array<{ id: string; displayName: string; summary: string }> = [
      { id: "picky-pm", displayName: "挑剔产品经理", summary: "检查文案清晰度、排版遮挡、交互细节" },
      { id: "novice-user", displayName: "新手用户", summary: "验证引导文案、空提交校验与容错提示" },
      { id: "impatient-mobile-user", displayName: "急性子用户", summary: "连点防重、加载反馈、触控遮挡" },
      { id: "malicious-input-user", displayName: "异常边界输入", summary: "负数、超长文本、特殊字符与 XSS 试探" },
      { id: "privilege-prober", displayName: "越权试探者", summary: "匿名访问拦截、越权接口与敏感信息排查" }
    ];

    const memoryDir = resolve(this.artifactsRoot, "memory");
    const memoryProjects = existsSync(memoryDir)
      ? readdirSync(memoryDir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => f.replace(/\.json$/, ""))
      : [];

    return {
      version: "4.0.0",
      writable: writeState.writable,
      ...(writeState.reason ? { readOnlyReason: writeState.reason } : {}),
      browserAvailable: Boolean(browserPath),
      browserPath,
      llmProvider: routing.reasoning.primary.provider,
      llmModel: routing.reasoning.primary.model,
      visionEnabled: isVisionCapableTarget(routing.reasoning.primary),
      agentEngine: {
        goalStack: true,
        siteCoverage: true,
        projectMemory: true,
        reactFixer: true
      },
      memoryProjects,
      personas
    };
  }

  listJobs(): WorkbenchJobRecord[] {
    return [...this.jobs.values()].reverse();
  }

  getJob(jobId: string): WorkbenchJobRecord | undefined {
    return this.jobs.get(jobId);
  }

  private pauseForHuman(
    job: WorkbenchJobRecord,
    reason: string,
    question: string
  ): Promise<{ action?: string | undefined; note?: string | undefined }> {
    job.status = "waiting_human";
    job.humanCheckpoint = {
      reason,
      question,
      requestedAt: new Date().toISOString()
    };
    this.appendLog(job, `[人机协同] 任务已暂停 (${reason})：${question}`);
    return new Promise((resolveResume) => {
      this.pendingHumanResumes.set(job.jobId, resolveResume);
    });
  }

  resumeJob(jobId: string, rawInput?: unknown): WorkbenchJobRecord {
    const writeState = this.isArtifactsWritable();
    if (!writeState.writable) {
      throw new WorkbenchReadOnlyError(writeState.reason);
    }
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Workbench job not found: ${jobId}`);
    }
    if (job.status !== "waiting_human") {
      throw new Error(`Workbench job "${jobId}" is not waiting for human intervention`);
    }
    const body =
      rawInput && typeof rawInput === "object"
        ? (rawInput as { action?: unknown; note?: unknown })
        : {};
    const action = typeof body.action === "string" ? body.action.trim() : undefined;
    const note = typeof body.note === "string" ? body.note.trim() : undefined;

    if (job.humanCheckpoint) {
      job.humanCheckpoint.resolvedAt = new Date().toISOString();
      job.humanCheckpoint.humanResponse = note || action || "resumed";
    }
    job.status = "running";
    this.appendLog(
      job,
      `[人机协同] 收到人工确认（${job.humanCheckpoint?.humanResponse ?? "resumed"}），继续执行任务...`
    );

    const resolver = this.pendingHumanResumes.get(jobId);
    this.pendingHumanResumes.delete(jobId);
    resolver?.({ action, note });
    return job;
  }

  startFixJob(runId: string, rawInput: unknown): WorkbenchJobRecord {
    const writeState = this.isArtifactsWritable();
    if (!writeState.writable) {
      throw new WorkbenchReadOnlyError(writeState.reason);
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(runId)) {
      throw new Error(`Invalid runId: ${runId}`);
    }
    const runDir = resolve(this.artifactsRoot, "runs", runId);
    if (!existsSync(join(runDir, "run_state.json")) || !existsSync(join(runDir, "findings.json"))) {
      throw new Error(`Run report not found: ${runId}`);
    }

    const req = WorkbenchFixRequestSchema.parse(rawInput);
    const jobId = `job_fix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const job: WorkbenchJobRecord = {
      jobId,
      runId,
      status: "queued",
      targetUrl: req.repoDir,
      targetMode: "web",
      personas: [req.mode],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: [
        `已接收自愈任务 ${jobId}（模式：${req.mode}，目标仓库：${req.repoDir}）`
      ],
      readinessScore: null,
      verdict: null,
      findingsCount: null,
      spentUsd: 0,
      error: null
    };
    this.jobs.set(jobId, job);
    this.persistJob(job);

    void this.executeFixJob(job, runDir, req);
    return job;
  }

  private async executeFixForRunDir(
    job: WorkbenchJobRecord,
    runDir: string,
    req: WorkbenchFixRequest
  ): Promise<FixResult | null> {
    const repoDir = resolve(req.repoDir);
    if (!existsSync(repoDir)) {
      throw new Error(`仓库路径不存在：${repoDir}`);
    }

    let gwApp: Awaited<ReturnType<typeof buildModelGatewayServer>>["app"] | undefined;
    let tokenStore: Awaited<ReturnType<typeof buildModelGatewayServer>>["tokenStore"] | undefined;

    try {
      const inside = (
        await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repoDir })
      ).stdout.trim();
      if (inside !== "true") {
        throw new Error(`目标目录不是 Git 仓库：${repoDir}`);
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
      if (req.mode === "L3" && dirtyLines.length > 0 && !req.allowDirty) {
        throw new Error(
          `目标仓库存在 ${dirtyLines.length} 处未提交改动，L3 模式拒绝执行。请先提交/暂存，或改用 L2 只读诊断。`
        );
      }

      const findings = JSON.parse(
        readFileSync(join(runDir, "findings.json"), "utf8")
      ) as Finding[];
      const fixResultsPath = join(runDir, "fix_results.json");
      const previousFixResults: FixResult[] = existsSync(fixResultsPath)
        ? (JSON.parse(readFileSync(fixResultsPath, "utf8")) as FixResult[])
        : [];
      const nextRound = previousFixResults.length + 1;

      let parsedConfig: AiQaConfig | undefined;
      const aiQaYamlPath = join(repoDir, "ai-qa.yaml");
      if (existsSync(aiQaYamlPath)) {
        parsedConfig = parseAiQaYaml(readFileSync(aiQaYamlPath, "utf8"));
      }

      const repairScope: RepairScope = {
        writable_repo: parsedConfig?.project.name ?? basename(repoDir),
        allowed_paths: parsedConfig?.repair?.allowed_paths ?? [
          "src/**",
          "app/**",
          "web/**",
          "pages/**",
          "components/**",
          "lib/**"
        ],
        forbidden_paths: parsedConfig?.repair?.forbidden_paths ?? [],
        readonly_repos: (parsedConfig?.repair?.related_readonly_repos ?? []).map((r) => r.repo)
      };
      const verifyCommands = parsedConfig?.repair?.verify_commands ?? [];

      const payload = projectFindingsToFixTicket({
        runId: job.runId,
        round: nextRound,
        repairScope,
        findings,
        includeP2: req.includeP2
      });
      writeFileSync(
        join(runDir, "qa_feedback.json"),
        JSON.stringify(payload, null, 2) + "\n",
        "utf8"
      );

      const targetBranch =
        req.mode === "L2" ? currentBranch : req.branchName || `ai-qa/fix-${job.runId}`;
      this.appendLog(
        job,
        `已投影待修复缺陷 ${payload.tickets.length} 条，目标分支：${targetBranch}`
      );

      if (payload.tickets.length === 0) {
        this.appendLog(job, "当前没有待修复的 P0/P1" + (req.includeP2 ? "/P2" : "") + " 缺陷。");
        return null;
      }

      const routing = req.useMock ? createDefaultMockRouting() : createRoutingFromEnv();
      const usingMock = routing.coding.primary.provider === "mock";
      const gw = buildModelGatewayServer({
        adminSecret: "workbench-fix-secret",
        routing
      });
      gwApp = gw.app;
      tokenStore = gw.tokenStore;
      gw.budgetTracker.registerRun(`${job.runId}:fix:${nextRound}`, 2.0);
      const fixerToken = tokenStore.issue(`${job.runId}:fix:${nextRound}`, "fixer").token;
      const fixerGw = new InProcessModelGatewayClient(gwApp, fixerToken);

      const fixMemoryStore = new ProjectMemoryStore(resolve(repoDir, ".ai-qa"), basename(repoDir));
      const toolbox = new LocalScopedToolboxRunner(repoDir, verifyCommands);
      const codingAgent: CodingAgentAdapter = usingMock
        ? new WorkbenchOfflineMockCodingAgent()
        : new ReActCodingAgentAdapter(fixerGw, {
            toolbox,
            memoryStore: fixMemoryStore,
            onTraceStep: (t) => {
              if (t.action === "tool_call" && t.toolName) {
                this.appendLog(
                  job,
                  `[代码侦探 #${t.iteration}] ${t.toolName}(${JSON.stringify(t.toolArgs ?? {})})`
                );
              }
            }
          });
      const runner = new FixerRunner();

      this.appendLog(
        job,
        `启动 ${req.mode} 自愈引擎 (${routing.coding.primary.provider}/${routing.coding.primary.model})...`
      );
      const fixResult = await runner.runRound({
        mode: req.mode,
        payload,
        writableRepoDir: repoDir,
        branchName: targetBranch,
        codingAgent,
        toolbox,
        maxTicketsPerRound: 3,
        maxAttemptsPerTicket: 3
      });

      const recordedCount = fixMemoryStore.recordFixOutcome({
        fixResult,
        tickets: payload.tickets
      });
      if (recordedCount > 0) {
        this.appendLog(job, `[记忆体] 已沉淀 ${recordedCount} 条源码修复经验至 .ai-qa/memory`);
      }

      writeFileSync(
        fixResultsPath,
        JSON.stringify([...previousFixResults, fixResult], null, 2) + "\n",
        "utf8"
      );

      for (const item of fixResult.per_ticket) {
        this.appendLog(job, `[${item.ticket_id}] ${item.action} | ${item.root_cause}`);
      }
      if (fixResult.commits.length > 0) {
        this.appendLog(job, `生成本地提交：${fixResult.commits.join(", ")}`);
      }
      return fixResult;
    } finally {
      tokenStore?.revokeRun(`${job.runId}:fix:1`);
      if (gwApp) await gwApp.close().catch(() => {});
    }
  }

  private async executeFixJob(
    job: WorkbenchJobRecord,
    runDir: string,
    req: WorkbenchFixRequest
  ): Promise<void> {
    job.status = "running";
    job.startedAt = new Date().toISOString();
    this.persistJob(job);
    try {
      await this.executeFixForRunDir(job, runDir, req);
      job.status = "completed";
      job.finishedAt = new Date().toISOString();
      this.appendLog(job, `自愈任务完成！已写回 fix_results.json。`);
    } catch (err) {
      job.status = "failed";
      job.finishedAt = new Date().toISOString();
      job.error = err instanceof Error ? err.message : String(err);
      this.appendLog(job, `自愈失败：${job.error}`);
    }
  }

  startRun(rawInput: unknown): WorkbenchJobRecord {
    const writeState = this.isArtifactsWritable();
    if (!writeState.writable) {
      throw new WorkbenchReadOnlyError(writeState.reason);
    }

    const req = WorkbenchRunRequestSchema.parse(rawInput);
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const suffix = Math.random().toString(36).slice(2, 6);
    const jobId = `job_${stamp}_${suffix}`;
    const runId = `run_ui_${stamp}_${suffix}`;

    const job: WorkbenchJobRecord = {
      jobId,
      runId,
      status: "queued",
      targetUrl: req.url,
      targetMode: req.target,
      personas: req.personas,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: [`[${new Date().toTimeString().slice(0, 8)}] 任务已入队：${req.url} (${req.target})`],
      readinessScore: null,
      verdict: null,
      findingsCount: null,
      spentUsd: 0,
      error: null
    };
    this.jobs.set(jobId, job);
    this.persistJob(job);

    void this.executeJob(job, req);
    return job;
  }

  private appendLog(job: WorkbenchJobRecord, msg: string): void {
    const ts = new Date().toTimeString().slice(0, 8);
    job.logs.push(`[${ts}] ${msg}`);
    if (job.logs.length > 200) {
      job.logs.shift();
    }
    this.persistJob(job);
  }

  private async executeJob(job: WorkbenchJobRecord, req: WorkbenchRunRequest): Promise<void> {
    job.status = "running";
    this.persistJob(job);
    const parsedUrl = new URL(req.url);
    const targetId = req.target === "h5" ? "mobile-h5" : "pc-web";
    const runDir = resolve(this.artifactsRoot, "runs", job.runId);
    mkdirSync(runDir, { recursive: true });

    const routing = req.mock ? createDefaultMockRouting() : createRoutingFromEnv();
    const criticVision = req.vision ?? isVisionCapableTarget(routing.reasoning.primary);
    const judgeVision = req.vision ?? isVisionCapableTarget(routing.judge.primary);

    this.appendLog(
      job,
      `模型路由就绪：${routing.reasoning.primary.provider}/${routing.reasoning.primary.model} (视觉审校=${criticVision})`
    );

    const { app: gwApp, tokenStore, budgetTracker } = buildModelGatewayServer({
      adminSecret: "workbench-internal",
      routing
    });
    budgetTracker.registerRun(job.runId, req.budgetUsd);
    const testerToken = tokenStore.issue(job.runId, "tester").token;
    const judgeToken = tokenStore.issue(job.runId, "judge").token;
    const testerGw = new InProcessModelGatewayClient(gwApp, testerToken);
    const judgeGw = new InProcessModelGatewayClient(gwApp, judgeToken);

    const driver =
      req.target === "h5"
        ? new H5PlaywrightDriver({
            artifactsDir: runDir,
            redactSecrets: req.password ? [req.password] : undefined
          })
        : new WebPlaywrightDriver({
            artifactsDir: runDir,
            redactSecrets: req.password ? [req.password] : undefined
          });

    let sessionHandle: Awaited<ReturnType<typeof driver.open>> | undefined;

    try {
      let storageStatePath: string | undefined;
      let startBaseUrl = req.url;
      let preLoginFailed = false;
      if (req.username && req.password) {
        this.appendLog(job, `正在执行预登录 (${req.username})...`);
        const candidate = join(runDir, ".prelogin-state.json");
        let loginRes = await tryPreLogin(req.url, req.username, req.password, candidate);
        if (loginRes.captchaDetected) {
          const humanReply = await this.pauseForHuman(
            job,
            "CAPTCHA_OR_HUMAN_CHECK",
            "检测到目标登录页存在验证码或人机校验，请在目标站点完成验证或确认继续匿名探索后点击「继续执行」。"
          );
          if (humanReply.action === "retry_login") {
            loginRes = await tryPreLogin(req.url, req.username, req.password, candidate);
          }
        }
        if (loginRes.ok) {
          storageStatePath = candidate;
          if (loginRes.postLoginUrl) {
            try {
              if (new URL(loginRes.postLoginUrl).origin === parsedUrl.origin) {
                startBaseUrl = loginRes.postLoginUrl;
              }
            } catch {
              // keep req.url
            }
          }
          this.appendLog(job, `预登录成功，已注入隔离会话凭证 -> ${startBaseUrl}`);
        } else {
          preLoginFailed = true;
          this.appendLog(job, `预登录失败 (${loginRes.reason})，继续尝试探索但结果将受限`);
        }
      }

      const personas: Persona[] = req.personas.map((id) =>
        PersonaSchema.parse(JSON.parse(readFileSync(resolve(defaultPersonasDir, `${id}.json`), "utf8")))
      );
      const goals: ExplorationGoal[] =
        req.focusGoals.length > 0
          ? req.focusGoals.map((g, idx) => ({
              id: `G${idx + 1}`,
              goal: `深度探索并测试「${g}」的核心业务流程、边界输入与异常反馈`,
              priority: idx === 0 ? "high" : "medium",
              roles: ["default"],
              targets: [targetId]
            }))
          : [
              {
                id: "G1",
                goal: `探索 ${parsedUrl.host} 的核心交互链路、表单校验与界面可用性`,
                priority: "high",
                roles: ["default"],
                targets: [targetId]
              }
            ];

      sessionHandle = await driver.open({
        runId: job.runId,
        round: 1,
        targetId,
        baseUrl: startBaseUrl,
        roles: [
          {
            role: "default",
            auth: storageStatePath
              ? { type: "storage_state", file: storageStatePath }
              : { type: "anonymous" }
          }
        ],
        egressAllowlist: [parsedUrl.hostname],
        seed: 1
      });

      const promptLibrary = new PromptLibrary(defaultPromptsDir);
      const runner = new PersonaAgentRunner(testerGw, promptLibrary);
      const memoryStore = new ProjectMemoryStore(this.artifactsRoot, parsedUrl.host);
      const siteKnowledge = memoryStore.loadSiteKnowledge();
      const memoryHint = memoryStore.buildExplorationMemoryHint();
      if (memoryHint && goals[0]) {
        goals[0].goal = `${goals[0].goal}（${memoryHint}）`;
      }
      const ledger = new CoverageLedger(goals, siteKnowledge.discoveredRoutes);
      if (siteKnowledge.discoveredRoutes.length > 0) {
        this.appendLog(
          job,
          `[记忆体] 已召回历史站点路由 ${siteKnowledge.discoveredRoutes.length} 个`
        );
      }

      let effectiveMaxSteps = req.maxSteps;
      if (req.crawlAllPages) {
        const discovered = await driver.discoverRoutes(sessionHandle, 25).catch(() => []);
        if (discovered.length > 0) {
          ledger.addDiscoveredRoutes(discovered);
          effectiveMaxSteps = Math.max(
            req.maxSteps,
            Math.min(35, discovered.length * 3 + 4)
          );
          this.appendLog(
            job,
            `全站入口发现 ${discovered.length} 个页面（${discovered.slice(0, 6).join("、")}${discovered.length > 6 ? " ..." : ""}），自动放宽步数上限至 ${effectiveMaxSteps}`
          );
        }
      }

      const observations: RawObservation[] = [];
      const objectiveMeta: Record<string, ObservationObjectiveMeta> = {};
      const timelines: Array<Record<string, unknown>> = [];
      const scoreSamples: PersonaScoreSample[] = [];
      let totalDriverErrors = 0;
      let budgetTripped = false;

      for (let pIdx = 0; pIdx < personas.length; pIdx++) {
        const persona = personas[pIdx]!;
        if (pIdx > 0 && sessionHandle) {
          await driver
            .act(sessionHandle, { action: "navigate", target: startBaseUrl })
            .catch(() => {});
          await driver
            .act(sessionHandle, { action: "reload", target: startBaseUrl })
            .catch(() => {});
        }
        for (const goal of goals) {
          this.appendLog(job, `人格 [${persona.display_name}] 开始探索：${goal.goal}`);
          try {
            const res = await runner.runGoal({
              runId: job.runId,
              round: 1,
              targetId,
              persona,
              goal,
              businessGuardrails: [],
              driver,
              sessionHandle,
              ledger,
              maxStepsOverride: effectiveMaxSteps,
              artifactsDir: runDir,
              enableVision: criticVision,
              onStep: (ev) => {
                this.appendLog(
                  job,
                  `[${persona.id}] 步骤 ${ev.stepNumber}/${ev.maxSteps}: ${ev.action}(${ev.target.slice(0, 28)}) → ${ev.outcome}`
                );
              }
            });
            observations.push(...res.observations);
            totalDriverErrors += res.driverErrorCount;
            if (res.latestMobileGeometry) {
              const geo: MobileGeometryReport = res.latestMobileGeometry;
              for (const o of res.observations) {
                objectiveMeta[o.observation_id] = { mobileGeometry: geo };
              }
            }
            if (res.goalScores) {
              scoreSamples.push({ scores: res.goalScores, weights: persona.critic_weights });
            }
            timelines.push({
              personaId: persona.id,
              displayName: persona.display_name,
              ...(res.abortedReason ? { abortedReason: res.abortedReason } : {}),
              steps: res.timelineSteps
            });
          } catch (err) {
            if (err instanceof GatewayBudgetExceededError) {
              budgetTripped = true;
              this.appendLog(job, `触发 HTTP 402 预算硬熔断 ($${err.spentUsd.toFixed(4)})`);
              break;
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            timelines.push({
              personaId: persona.id,
              displayName: persona.display_name,
              abortedReason: `execution_error:${errMsg}`,
              steps: []
            });
            this.appendLog(job, `人格 ${persona.id} 执行异常：${errMsg}`);
          }
        }
        if (budgetTripped) break;
      }

      this.appendLog(job, `进入 S1–S7 七阶段去噪流水线（原始观察 ${observations.length} 条）...`);
      const pipeline = new SevenStageDenoisePipeline(judgeGw, promptLibrary);
      const denoised = await pipeline.execute({
        runId: job.runId,
        round: 1,
        observations,
        guardrails: [],
        businessGuardrailTexts: [],
        objectiveMetaByObservationId: objectiveMeta,
        personaScoreSamples: scoreSamples,
        artifactsDir: runDir,
        enableVisionJudge: judgeVision,
        reproducer: async ({ candidate }) => {
          if (candidate.observation.steps.length === 0) return { reproduced: false };
          const rep = await driver.replay(sessionHandle!, candidate.observation.steps, {
            allowVisualHeal: false
          });
          return {
            reproduced: rep.outcome.kind === "product_signal" || !rep.succeeded,
            driverError: rep.outcome.kind === "driver_error"
          };
        }
      });

      const budgetState = budgetTracker.getState(job.runId);
      const spentUsd = Number((budgetState?.spentUsd ?? 0).toFixed(4));

      const totalStepsExecuted = timelines.reduce(
        (acc, t) => acc + (Array.isArray(t.steps) ? t.steps.length : 0),
        0
      );
      let effectiveReadinessScore =
        totalStepsExecuted === 0 ? 0 : denoised.readiness.readinessScore;
      let effectiveReadinessVerdict =
        totalStepsExecuted === 0 ? "blocked" : denoised.readiness.verdict;

      if (totalDriverErrors > 0 && effectiveReadinessScore > 0) {
        effectiveReadinessScore = Math.max(
          0,
          effectiveReadinessScore - Math.min(30, totalDriverErrors * 10)
        );
        if (effectiveReadinessScore < 80 && effectiveReadinessVerdict === "ready") {
          effectiveReadinessVerdict = "conditional";
        }
      }
      if (preLoginFailed) {
        effectiveReadinessScore = Math.min(effectiveReadinessScore, 40);
        effectiveReadinessVerdict = "blocked";
        this.appendLog(
          job,
          "警告：提供的账号预登录失败，未能进入登录后的业务流程，就绪度已限制为 blocked。"
        );
      }
      if (totalStepsExecuted === 0) {
        this.appendLog(
          job,
          "警告：所有测试人格均未能执行有效交互步骤（0 步），就绪度已标记为 blocked (0/100)。"
        );
      }

      const runState = RunStateSchema.parse({
        schema_version: "1.0",
        run_id: job.runId,
        trigger: {
          source: "manual",
          repo: parsedUrl.host,
          pr_number: null,
          head_sha: "web-workbench",
          actor: req.username ?? "web-user"
        },
        mode: "L1",
        state: budgetTripped ? "Suspended" : "Completed",
        current_round: 1,
        personas: personas.map((p) => p.id),
        targets: [targetId],
        prompt_versions: promptLibrary.getVersionFingerprints(),
        readiness_score: effectiveReadinessScore,
        readiness_verdict: effectiveReadinessVerdict,
        budget: { limit_usd: req.budgetUsd, spent_usd: spentUsd },
        circuit_breaker: {
          tripped: budgetTripped,
          reason: budgetTripped ? "budget_exceeded" : null,
          finding_ids: []
        },
        outputs: { report_url: `/runs/${job.runId}`, issues: [], draft_pr: null }
      });

      const avgDim = (key: "functional" | "usability" | "data_integrity" | "compliance") => {
        if (scoreSamples.length === 0) return effectiveReadinessScore;
        const avg = scoreSamples.reduce((acc, s) => acc + s.scores[key], 0) / scoreSamples.length;
        return Math.round((avg / 5) * 100);
      };

      const routeCoverage = ledger.getRouteCoverageSummary();
      const enrichedTimelines = timelines.map((tl) => ({
        ...tl,
        discoveredRoutes: routeCoverage.discovered,
        visitedRoutes: routeCoverage.visited
      }));

      const saveJson = (name: string, data: unknown) => {
        writeFileSync(join(runDir, name), JSON.stringify(data, null, 2) + "\n", "utf8");
      };
      saveJson("run_state.json", runState);
      saveJson("findings.json", denoised.findings as Finding[]);
      saveJson("fix_results.json", []);
      saveJson("timeline.json", enrichedTimelines);
      saveJson("suppressed_guardrails.json", denoised.suppressedByGuardrail);
      saveJson("regression.json", { total: 0, passed: 0, failed: 0, scripts: [] });
      saveJson("dimension_scores.json", {
        functional: avgDim("functional"),
        usability: avgDim("usability"),
        data_integrity: avgDim("data_integrity"),
        compliance: avgDim("compliance")
      });

      const updatedMemory = memoryStore.recordExplorationOutcome({
        discoveredRoutes: routeCoverage.discovered,
        loginSucceededUrl: storageStatePath ? startBaseUrl : undefined,
        findings: denoised.findings as Finding[],
        suppressedGuardrails: denoised.suppressedByGuardrail
      });
      this.appendLog(
        job,
        `[记忆体] 已沉淀站点知识图谱（累计记忆 ${updatedMemory.discoveredRoutes.length} 个页面入口）`
      );

      if (
        !req.mock &&
        routing.reasoning.primary.provider !== "mock" &&
        denoised.findings.some((f) => f.severity === "P0" || f.severity === "P1")
      ) {
        try {
          const swarm = new AgentSwarmCoordinator(testerGw, {
            runTargetedRepro: async ({ route }) => {
              const matched = denoised.findings.find((f) => f.location.route === route);
              return {
                reproduced: Boolean(matched),
                detail: matched ? `${matched.severity}: ${matched.title}` : `未在 ${route} 复现`
              };
            }
          });
          const triage = await swarm.coordinate({
            mode: req.autoFixMode !== "none" ? req.autoFixMode : "L1",
            maxIterations: 3,
            objective: `针对 ${parsedUrl.host} 的 ${denoised.findings.length} 条缺陷执行专家分诊：${denoised.findings
              .slice(0, 5)
              .map((f) => `[${f.severity}] ${f.location.route} - ${f.title}`)
              .join("; ")}`
          });
          if (triage.pausedForHuman) {
            this.appendLog(job, `[专家协同断点] ${triage.pausedForHuman.reason}：${triage.pausedForHuman.question}`);
          } else if (triage.decision?.summary) {
            this.appendLog(job, `[专家协同分诊] ${triage.decision.summary}`);
          }
        } catch {
          // 专家分诊非致命，不阻断主报告流
        }
      }

      if (
        req.autoFixRepoDir &&
        req.autoFixMode !== "none" &&
        denoised.findings.length > 0
      ) {
        this.appendLog(
          job,
          `[一键自愈] 检测到 ${denoised.findings.length} 条缺陷，自动启动 ${req.autoFixMode} 源码自愈（${req.autoFixRepoDir}）...`
        );
        try {
          const autoFixRes = await this.executeFixForRunDir(job, runDir, {
            repoDir: req.autoFixRepoDir,
            mode: req.autoFixMode,
            includeP2: false,
            allowDirty: false,
            useMock: req.mock
          });
          if (
            autoFixRes &&
            req.autoFixMode === "L3" &&
            req.reverifyAfterFix &&
            autoFixRes.commits.length > 0 &&
            sessionHandle
          ) {
            this.appendLog(job, `[一键复测] 正在对修复后页面重新采样对比截图...`);
            const beforeAfter: Record<string, { beforeShot: string; afterShot: string }> = {};
            for (const f of denoised.findings) {
              const beforeShot = f.evidence.screenshots[0];
              if (!beforeShot) continue;
              try {
                await driver.act(sessionHandle, {
                  action: "navigate",
                  target: f.location.route
                });
                const afterObs = await driver.observe(sessionHandle, {
                  includeScreenshot: true
                });
                if (afterObs.screenshot) {
                  beforeAfter[f.finding_id] = {
                    beforeShot,
                    afterShot: afterObs.screenshot
                  };
                }
              } catch {
                // ignore individual reverify screenshot failure
              }
            }
            if (Object.keys(beforeAfter).length > 0) {
              saveJson("before_after.json", beforeAfter);
              this.appendLog(
                job,
                `[一键复测] 已生成 ${Object.keys(beforeAfter).length} 组修复前后视觉对比图！`
              );
            }
          }
        } catch (fixErr) {
          this.appendLog(
            job,
            `[一键自愈] 跳过/异常：${fixErr instanceof Error ? fixErr.message : String(fixErr)}`
          );
        }
      }

      job.readinessScore = effectiveReadinessScore;
      job.verdict = effectiveReadinessVerdict;
      job.findingsCount = denoised.findings.length;
      job.spentUsd = spentUsd;
      job.finishedAt = new Date().toISOString();
      job.status = "completed";
      this.appendLog(
        job,
        `测试完成！就绪度 ${job.readinessScore}/100 (${job.verdict})，确认缺陷 ${job.findingsCount} 条，花费 $${spentUsd.toFixed(4)}`
      );
    } catch (err) {
      job.status = "failed";
      job.finishedAt = new Date().toISOString();
      job.error = err instanceof Error ? err.message : String(err);
      this.appendLog(job, `任务失败：${job.error}`);
    } finally {
      if (sessionHandle) {
        await driver.close(sessionHandle).catch(() => {});
      }
      tokenStore.revokeRun(job.runId);
      await gwApp.close().catch(() => {});
    }
  }
}
