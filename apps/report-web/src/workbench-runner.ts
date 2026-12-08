import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  type Finding,
  type Persona,
  PersonaSchema,
  type PersonaScoreSample,
  type RawObservation,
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
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  isVisionCapableTarget
} from "@ai-qa/model-gateway";
import {
  CoverageLedger,
  type ExplorationGoal,
  GatewayBudgetExceededError,
  InProcessModelGatewayClient,
  PersonaAgentRunner,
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
  maxSteps: z.number().int().min(1).max(30).default(6),
  budgetUsd: z.number().min(0.1).max(50).default(2.0),
  vision: z.boolean().optional(),
  mock: z.boolean().default(false)
});
export type WorkbenchRunRequest = z.infer<typeof WorkbenchRunRequestSchema>;

export interface WorkbenchJobRecord {
  jobId: string;
  runId: string;
  status: "queued" | "running" | "completed" | "failed";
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
}

export interface WorkbenchCapabilities {
  writable: boolean;
  readOnlyReason?: string | undefined;
  browserAvailable: boolean;
  browserPath: string | null;
  llmProvider: string;
  llmModel: string;
  visionEnabled: boolean;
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
  const candidates = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "deploy/.env")];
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
): Promise<{ ok: boolean; reason?: string }> {
  const browser = await launchHeadlessBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 25_000 }).catch(() => {});
    await page.waitForTimeout(800);
    let passInput = page.locator('input[type="password"]:visible').first();
    if ((await passInput.count()) === 0) {
      const trigger = page
        .locator('button:visible:has-text("登录"), a:visible:has-text("登录"), button:visible:has-text("Login"), button:visible:has-text("Sign in")')
        .first();
      if ((await trigger.count()) > 0) {
        await trigger.click().catch(() => {});
        await page.waitForTimeout(1000);
        passInput = page.locator('input[type="password"]:visible').first();
      }
    }
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 1200);
    if (/验证码|captcha|滑块|verify.*human|recaptcha|turnstile/i.test(text)) {
      return { ok: false, reason: "Detected CAPTCHA/anti-bot check; refusing to bypass" };
    }
    if ((await passInput.count()) === 0) {
      return { ok: false, reason: "No visible password field found" };
    }
    const userInput = page
      .locator('input[type="text"]:visible, input[type="email"]:visible, input[name*="user" i]:visible, input[name*="account" i]:visible')
      .first();
    if ((await userInput.count()) > 0) {
      await userInput.fill(username);
    }
    await passInput.fill(password);
    const btn = page.locator('form button[type="submit"]:visible, button:visible:has-text("登录")').last();
    if ((await btn.count()) > 0) await btn.click();
    else await passInput.press("Enter");
    await page.waitForTimeout(2500);
    await context.storageState({ path: storageStatePath });
    return { ok: true };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

export class WorkbenchCoordinator {
  private readonly jobs = new Map<string, WorkbenchJobRecord>();
  private readonly readOnly: boolean;

  constructor(
    private readonly artifactsRoot: string,
    options: { readOnly?: boolean | undefined } = {}
  ) {
    loadEnvIfPresent();
    this.readOnly = options.readOnly ?? process.env["READ_ONLY_MODE"] === "true";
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

    return {
      writable: writeState.writable,
      ...(writeState.reason ? { readOnlyReason: writeState.reason } : {}),
      browserAvailable: Boolean(browserPath),
      browserPath,
      llmProvider: routing.reasoning.primary.provider,
      llmModel: routing.reasoning.primary.model,
      visionEnabled: isVisionCapableTarget(routing.reasoning.primary),
      personas
    };
  }

  listJobs(): WorkbenchJobRecord[] {
    return [...this.jobs.values()].reverse();
  }

  getJob(jobId: string): WorkbenchJobRecord | undefined {
    return this.jobs.get(jobId);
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

    void this.executeJob(job, req);
    return job;
  }

  private appendLog(job: WorkbenchJobRecord, msg: string): void {
    const ts = new Date().toTimeString().slice(0, 8);
    job.logs.push(`[${ts}] ${msg}`);
    if (job.logs.length > 200) {
      job.logs.shift();
    }
  }

  private async executeJob(job: WorkbenchJobRecord, req: WorkbenchRunRequest): Promise<void> {
    job.status = "running";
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
      if (req.username && req.password) {
        this.appendLog(job, `正在执行预登录 (${req.username})...`);
        const candidate = join(runDir, ".prelogin-state.json");
        const loginRes = await tryPreLogin(req.url, req.username, req.password, candidate);
        if (loginRes.ok) {
          storageStatePath = candidate;
          this.appendLog(job, `预登录成功，已注入隔离会话凭证`);
        } else {
          this.appendLog(job, `预登录跳过 (${loginRes.reason})，继续匿名探索`);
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
        baseUrl: req.url,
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
      const ledger = new CoverageLedger(goals);

      const observations: RawObservation[] = [];
      const objectiveMeta: Record<string, ObservationObjectiveMeta> = {};
      const timelines: Array<Record<string, unknown>> = [];
      const scoreSamples: PersonaScoreSample[] = [];
      let budgetTripped = false;

      for (const persona of personas) {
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
              maxStepsOverride: req.maxSteps,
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
              steps: res.stepsExecuted.map((s) => ({
                stepIndex: s.index,
                timestampMs: s.timestamp_ms,
                route: parsedUrl.pathname || "/",
                action: s.action,
                target: s.target,
                fastThought: "",
                screenshot: s.screenshot_after
              }))
            });
          } catch (err) {
            if (err instanceof GatewayBudgetExceededError) {
              budgetTripped = true;
              this.appendLog(job, `触发 HTTP 402 预算硬熔断 ($${err.spentUsd.toFixed(4)})`);
              break;
            }
            this.appendLog(
              job,
              `人格 ${persona.id} 执行异常：${err instanceof Error ? err.message : String(err)}`
            );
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
        readiness_score: denoised.readiness.readinessScore,
        readiness_verdict: denoised.readiness.verdict,
        budget: { limit_usd: req.budgetUsd, spent_usd: spentUsd },
        circuit_breaker: {
          tripped: budgetTripped,
          reason: budgetTripped ? "budget_exceeded" : null,
          finding_ids: []
        },
        outputs: { report_url: `/runs/${job.runId}`, issues: [], draft_pr: null }
      });

      const avgDim = (key: "functional" | "usability" | "data_integrity" | "compliance") => {
        if (scoreSamples.length === 0) return denoised.readiness.readinessScore;
        const avg = scoreSamples.reduce((acc, s) => acc + s.scores[key], 0) / scoreSamples.length;
        return Math.round((avg / 5) * 100);
      };

      const saveJson = (name: string, data: unknown) => {
        writeFileSync(join(runDir, name), JSON.stringify(data, null, 2) + "\n", "utf8");
      };
      saveJson("run_state.json", runState);
      saveJson("findings.json", denoised.findings as Finding[]);
      saveJson("fix_results.json", []);
      saveJson("timeline.json", timelines);
      saveJson("suppressed_guardrails.json", denoised.suppressedByGuardrail);
      saveJson("regression.json", { total: 0, passed: 0, failed: 0, scripts: [] });
      saveJson("dimension_scores.json", {
        functional: avgDim("functional"),
        usability: avgDim("usability"),
        data_integrity: avgDim("data_integrity"),
        compliance: avgDim("compliance")
      });

      job.readinessScore = denoised.readiness.readinessScore;
      job.verdict = denoised.readiness.verdict;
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
