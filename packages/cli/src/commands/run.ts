import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Finding,
  type GuardrailEntry,
  parseGuardrailsMarkdown,
  type Persona,
  PersonaSchema,
  type PersonaScoreSample,
  type RawObservation,
  type RunState,
  RunStateSchema
} from "@ai-qa/contracts";
import {
  type ObservationObjectiveMeta,
  SevenStageDenoisePipeline
} from "@ai-qa/denoise-pipeline";
import {
  H5PlaywrightDriver,
  type MobileGeometryReport,
  WebPlaywrightDriver
} from "@ai-qa/drivers";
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
import { writeCliRunBundle } from "../bundle-writer.js";
import { loadLocalEnvFiles } from "../env-loader.js";
import { capturePreLoginStorageState } from "../pre-login.js";
import { runReportCommand } from "./report.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultPersonasDir = existsSync(resolve(currentDir, "../../../../configs/personas"))
  ? resolve(currentDir, "../../../../configs/personas")
  : resolve(currentDir, "../../../configs/personas");

const PERSONA_ALIASES: Record<string, string> = {
  pm: "picky-pm",
  mobile: "impatient-mobile-user",
  impatient: "impatient-mobile-user",
  novice: "novice-user",
  malicious: "malicious-input-user",
  security: "privilege-prober",
  priv: "privilege-prober"
};

export interface RunCommandOptions {
  url: string;
  target?: "web" | "h5" | undefined;
  personas?: string[] | undefined;
  focusGoals?: string[] | undefined;
  username?: string | undefined;
  password?: string | undefined;
  maxSteps?: number | undefined;
  budgetUsd?: number | undefined;
  allowHosts?: string[] | undefined;
  artifactsDir?: string | undefined;
  mock?: boolean | undefined;
  json?: boolean | undefined;
  openReport?: boolean | undefined;
  reportPort?: number | undefined;
  vision?: boolean | undefined;
  cwd?: string | undefined;
  personasDir?: string | undefined;
}

export interface RunCommandResult {
  exitCode: number;
  runId: string;
  runState: RunState;
  findings: Finding[];
  runDir: string;
  markdownReportPath: string;
  reportServerClose?: (() => Promise<void>) | undefined;
}

export function resolvePersonas(
  requested: string[],
  personasDir = defaultPersonasDir
): Persona[] {
  const names =
    requested.length > 0 ? requested : ["picky-pm", "novice-user"];
  const uniqueIds = Array.from(
    new Set(
      names.map((raw) => {
        const key = raw.trim().toLowerCase();
        return PERSONA_ALIASES[key] ?? raw.trim();
      })
    )
  );

  const loaded: Persona[] = [];
  for (const id of uniqueIds) {
    const filePath = resolve(personasDir, `${id}.json`);
    if (!existsSync(filePath)) {
      throw new Error(
        `Unknown persona "${id}". Available aliases: pm, novice, mobile, malicious, security.`
      );
    }
    const parsed = PersonaSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
    loaded.push(parsed);
  }
  return loaded;
}

export async function runAutonomousQaCommand(
  options: RunCommandOptions
): Promise<RunCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  loadLocalEnvFiles(cwd);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("URL must start with http:// or https://");
    }
  } catch (err) {
    throw new Error(
      `Invalid target URL "${options.url}": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const targetMode = options.target ?? "web";
  const targetId = targetMode === "h5" ? "mobile-h5" : "pc-web";
  const maxSteps = options.maxSteps ?? 8;
  const budgetUsd = options.budgetUsd ?? 2.0;
  const artifactsRoot = resolve(cwd, options.artifactsDir ?? "artifacts");
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const runId = `run_cli_${stamp}`;
  const runArtifactsDir = resolve(artifactsRoot, "runs", runId);
  mkdirSync(runArtifactsDir, { recursive: true });

  const personas = resolvePersonas(options.personas ?? [], options.personasDir);

  // Load optional repo .ai-qa/guardrails.md if present in cwd
  let guardrails: GuardrailEntry[] = [];
  const localGuardrailsPath = resolve(cwd, ".ai-qa/guardrails.md");
  if (existsSync(localGuardrailsPath)) {
    guardrails = parseGuardrailsMarkdown(readFileSync(localGuardrailsPath, "utf8"));
  }

  const log = (msg: string) => {
    if (!options.json) {
      console.log(msg);
    }
  };

  log(`\nEnterprise AI QA CLI (v1.1) — Autonomous L1 Run`);
  log(`  Run ID   : ${runId}`);
  log(`  Target   : ${parsedUrl.href} (${targetId})`);
  log(`  Personas : ${personas.map((p) => p.id).join(", ")}`);
  log(`  Budget   : $${budgetUsd.toFixed(2)} | Max steps/persona: ${maxSteps}`);

  // 1. Optional pre-login capture (refuses to bypass CAPTCHA)
  let storageStatePath: string | undefined;
  if (options.username && options.password) {
    log(`\n[1/4] Authenticating as "${options.username}" (pre-login storageState)...`);
    const candidatePath = join(runArtifactsDir, ".prelogin-state.json");
    const loginRes = await capturePreLoginStorageState({
      baseUrl: parsedUrl.href,
      username: options.username,
      password: options.password,
      storageStatePath: candidatePath
    });
    if (loginRes.captchaDetected) {
      throw new Error(
        `Blocked by CAPTCHA/anti-bot check on ${loginRes.postLoginUrl}. Refusing to bypass.`
      );
    }
    if (!loginRes.succeeded) {
      log(`  [WARN] Pre-login did not complete (${loginRes.reason}); continuing anonymously.`);
    } else {
      storageStatePath = candidatePath;
      log(`  [OK] Logged in -> ${loginRes.postLoginUrl}`);
    }
  }

  // 2. Boot in-process Model Gateway (DeepSeek / multi-vendor or offline --mock)
  const routing = options.mock ? createDefaultMockRouting() : createRoutingFromEnv();
  const usingMock = routing.reasoning.primary.provider === "mock";
  const criticVisionEnabled =
    options.vision !== false &&
    (options.vision === true || isVisionCapableTarget(routing.reasoning.primary));
  const judgeVisionEnabled =
    options.vision !== false &&
    (options.vision === true || isVisionCapableTarget(routing.judge.primary));

  log(
    `\n[2/4] Model Gateway ready: ${routing.reasoning.primary.provider}/${routing.reasoning.primary.model}` +
      ` | Vision(critic=${criticVisionEnabled}, judge=${judgeVisionEnabled})` +
      (usingMock && !options.mock
        ? " (no API key found; running in mock mode — set DEEPSEEK_API_KEY for live LLM)"
        : "")
  );

  const { app: gwApp, tokenStore, budgetTracker } = buildModelGatewayServer({
    adminSecret: "cli-internal-secret",
    routing
  });
  budgetTracker.registerRun(runId, budgetUsd);
  const testerToken = tokenStore.issue(runId, "tester").token;
  const judgeToken = tokenStore.issue(runId, "judge").token;
  const testerGw = new InProcessModelGatewayClient(gwApp, testerToken);
  const judgeGw = new InProcessModelGatewayClient(gwApp, judgeToken);

  const driver =
    targetMode === "h5"
      ? new H5PlaywrightDriver({
          artifactsDir: runArtifactsDir,
          redactSecrets: options.password ? [options.password] : undefined
        })
      : new WebPlaywrightDriver({
          artifactsDir: runArtifactsDir,
          redactSecrets: options.password ? [options.password] : undefined
        });

  const goals: ExplorationGoal[] =
    options.focusGoals && options.focusGoals.length > 0
      ? options.focusGoals.map((g, idx) => ({
          id: `G${idx + 1}`,
          goal: `深度探索并测试「${g}」的核心业务流程、边界输入与异常反馈`,
          priority: idx === 0 ? "high" : "medium",
          roles: ["default"],
          targets: [targetId]
        }))
      : [
          {
            id: "G1",
            goal: `探索 ${parsedUrl.host} 的核心交互链路、表单校验、报错反馈与界面可用性`,
            priority: "high",
            roles: ["default"],
            targets: [targetId]
          }
        ];

  const memoryStore = new ProjectMemoryStore(artifactsRoot, parsedUrl.host);
  const siteKnowledge = memoryStore.loadSiteKnowledge();
  const memoryHint = memoryStore.buildExplorationMemoryHint();
  if (memoryHint && goals[0]) {
    goals[0].goal = `${goals[0].goal}（${memoryHint}）`;
  }
  const ledger = new CoverageLedger(goals, siteKnowledge.discoveredRoutes);
  const promptLibrary = new PromptLibrary();
  const runner = new PersonaAgentRunner(testerGw, promptLibrary);

  const collectedObservations: RawObservation[] = [];
  const objectiveMetaByObs: Record<string, ObservationObjectiveMeta> = {};
  const timelines: Array<Record<string, unknown>> = [];
  const scoreSamples: PersonaScoreSample[] = [];
  let budgetTripped = false;

  const sessionHandle = await driver.open({
    runId,
    round: 1,
    targetId,
    baseUrl: parsedUrl.href,
    roles: [
      {
        role: "default",
        auth: storageStatePath
          ? { type: "storage_state", file: storageStatePath }
          : { type: "anonymous" }
      }
    ],
    egressAllowlist: [parsedUrl.hostname, ...(options.allowHosts ?? [])],
    seed: 1
  });

  try {
    // 3. Multi-persona black-box exploration
    log(`\n[3/4] Running blind persona exploration (${personas.length} personas × ${goals.length} goals)...`);

    for (const persona of personas) {
      for (const goal of goals) {
        log(`  -> [${persona.id}] ${goal.id}: ${goal.goal}`);
        try {
          const res = await runner.runGoal({
            runId,
            round: 1,
            targetId,
            persona,
            goal,
            businessGuardrails: guardrails.map((g) => g.heading),
            driver,
            sessionHandle,
            ledger,
            maxStepsOverride: maxSteps,
            artifactsDir: runArtifactsDir,
            enableVision: criticVisionEnabled,
            onStep: (ev) => {
              log(
                `     [${ev.personaId}] step ${ev.stepNumber}/${ev.maxSteps} | ${ev.action}(${ev.target.slice(0, 32)}) -> ${ev.outcome}`
              );
            }
          });

          collectedObservations.push(...res.observations);
          if (res.latestMobileGeometry) {
            const geo: MobileGeometryReport = res.latestMobileGeometry;
            for (const o of res.observations) {
              objectiveMetaByObs[o.observation_id] = { mobileGeometry: geo };
            }
          }
          if (res.goalScores) {
            scoreSamples.push({
              scores: res.goalScores,
              weights: persona.critic_weights
            });
          }

          timelines.push({
            personaId: persona.id,
            displayName: persona.display_name,
            goal: goal.goal,
            completed: res.completed,
            abandoned: res.abandoned,
            finalFrustration: res.finalFrustration,
            ...(res.abortedReason ? { abortedReason: res.abortedReason } : {}),
            steps: res.timelineSteps
          });
        } catch (err) {
          if (err instanceof GatewayBudgetExceededError) {
            budgetTripped = true;
            log(`  [BUDGET BREAKER] HTTP 402 triggered ($${err.spentUsd.toFixed(4)} / $${err.limitUsd.toFixed(2)})`);
            break;
          }
          log(
            `  [WARN] Persona ${persona.id} encountered error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (budgetTripped) break;
    }

    // 4. S1–S7 Denoise Pipeline + Deterministic S5 Replay
    log(
      `\n[4/4] Running S1–S7 Denoise Pipeline (${collectedObservations.length} raw observations)...`
    );
    const denoisePipeline = new SevenStageDenoisePipeline(judgeGw, promptLibrary);
    const denoised = await denoisePipeline.execute({
      runId,
      round: 1,
      observations: collectedObservations,
      guardrails,
      businessGuardrailTexts: guardrails.map((g) => g.heading),
      objectiveMetaByObservationId: objectiveMetaByObs,
      personaScoreSamples: scoreSamples,
      artifactsDir: runArtifactsDir,
      enableVisionJudge: judgeVisionEnabled,
      reproducer: async ({ candidate }) => {
        if (candidate.observation.steps.length === 0) return { reproduced: false };
        const rep = await driver.replay(sessionHandle, candidate.observation.steps, {
          allowVisualHeal: false
        });
        return {
          reproduced: rep.outcome.kind === "product_signal" || !rep.succeeded,
          driverError: rep.outcome.kind === "driver_error"
        };
      }
    });

    const budgetState = budgetTracker.getState(runId);
    const spentUsd = Number((budgetState?.spentUsd ?? 0).toFixed(4));
    const port = options.reportPort ?? 8080;

    const runState = RunStateSchema.parse({
      schema_version: "1.0",
      run_id: runId,
      trigger: {
        source: "manual",
        repo: parsedUrl.host,
        pr_number: null,
        head_sha: "cli-local",
        actor: options.username ?? "cli-user"
      },
      mode: "L1",
      state: budgetTripped ? "Suspended" : "Completed",
      current_round: 1,
      personas: personas.map((p) => p.id),
      targets: [targetId],
      prompt_versions: promptLibrary.getVersionFingerprints(),
      readiness_score: denoised.readiness.readinessScore,
      readiness_verdict: denoised.readiness.verdict,
      budget: {
        limit_usd: budgetUsd,
        spent_usd: spentUsd
      },
      circuit_breaker: {
        tripped: budgetTripped,
        reason: budgetTripped ? "budget_exceeded" : null,
        finding_ids: []
      },
      outputs: {
        report_url: `http://127.0.0.1:${port}/runs/${runId}`,
        issues: [],
        draft_pr: null
      }
    });

    const avgDim = (key: "functional" | "usability" | "data_integrity" | "compliance") => {
      if (scoreSamples.length === 0) return denoised.readiness.readinessScore;
      const avg = scoreSamples.reduce((acc, s) => acc + s.scores[key], 0) / scoreSamples.length;
      return Math.round((avg / 5) * 100);
    };

    const routeCoverage = ledger.getRouteCoverageSummary();
    const enrichedTimelines = timelines.map((tl) => ({
      ...tl,
      discoveredRoutes: routeCoverage.discovered,
      visitedRoutes: routeCoverage.visited
    }));

    const updatedMemory = memoryStore.recordExplorationOutcome({
      discoveredRoutes: routeCoverage.discovered,
      loginSucceededUrl: storageStatePath ? parsedUrl.href : undefined,
      findings: denoised.findings as Finding[],
      suppressedGuardrails: denoised.suppressedByGuardrail
    });
    log(
      `  [V4.0 Memory] Site knowledge persisted (${updatedMemory.discoveredRoutes.length} routes, ${Object.keys(updatedMemory.highRiskRoutes).length} high-risk routes)`
    );

    if (!usingMock && denoised.findings.some((f) => f.severity === "P0" || f.severity === "P1")) {
      try {
        const swarm = new AgentSwarmCoordinator(testerGw, {
          runTargetedRepro: async ({ route }) => {
            const matched = denoised.findings.find((f) => f.location.route === route);
            return {
              reproduced: Boolean(matched),
              detail: matched ? `${matched.severity}: ${matched.title}` : `No finding on ${route}`
            };
          }
        });
        const triage = await swarm.coordinate({
          mode: "L1",
          maxIterations: 3,
          objective: `Triage ${denoised.findings.length} findings on ${parsedUrl.host}: ${denoised.findings
            .slice(0, 5)
            .map((f) => `[${f.severity}] ${f.location.route} - ${f.title}`)
            .join("; ")}`
        });
        if (triage.decision?.summary) {
          log(`  [V4.0 Swarm Triage] ${triage.decision.summary}`);
        }
      } catch {
        // Non-fatal: triage failure must not block report generation
      }
    }

    const { runDir, markdownReportPath } = writeCliRunBundle(artifactsRoot, {
      runState,
      findings: denoised.findings,
      timelines: enrichedTimelines,
      suppressedByGuardrail: denoised.suppressedByGuardrail,
      dimensionScores: {
        functional: avgDim("functional"),
        usability: avgDim("usability"),
        data_integrity: avgDim("data_integrity"),
        compliance: avgDim("compliance")
      }
    });

    const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
    for (const f of denoised.findings) counts[f.severity] += 1;
    const exitCode = counts.P0 > 0 || counts.P1 > 0 ? 2 : 0;

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            runId,
            target: parsedUrl.href,
            readinessScore: runState.readiness_score,
            verdict: runState.readiness_verdict,
            counts,
            spentUsd,
            runDir,
            markdownReportPath,
            findings: denoised.findings
          },
          null,
          2
        )
      );
    } else {
      console.log(`\n${"=".repeat(64)}`);
      console.log(`  AI QA L1 Summary — ${parsedUrl.host}`);
      console.log(`${"=".repeat(64)}`);
      console.log(
        `  Readiness : ${runState.readiness_score} / 100 (${runState.readiness_verdict})`
      );
      console.log(
        `  Findings  : P0=${counts.P0}  P1=${counts.P1}  P2=${counts.P2}  P3=${counts.P3}`
      );
      console.log(`  Cost      : $${spentUsd.toFixed(4)} / $${budgetUsd.toFixed(2)}`);
      console.log(`  Report MD : ${markdownReportPath}`);
      console.log(`  Web View  : ai-qa report ${runId}`);
      console.log(`${"=".repeat(64)}\n`);
    }

    let reportServerClose: (() => Promise<void>) | undefined;
    if (options.openReport) {
      const rep = await runReportCommand({
        runId,
        artifactsDir: artifactsRoot,
        port,
        autoOpen: true
      });
      reportServerClose = rep.close;
    }

    return {
      exitCode,
      runId,
      runState,
      findings: denoised.findings,
      runDir,
      markdownReportPath,
      reportServerClose
    };
  } finally {
    await driver.close(sessionHandle).catch(() => {});
    tokenStore.revokeRun(runId);
    await gwApp.close().catch(() => {});
  }
}
