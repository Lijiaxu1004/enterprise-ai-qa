import { createHash } from "node:crypto";
import { z } from "zod";
import {
  ActionTypeEnum,
  type A11yNode,
  type CriticScores,
  type Driver,
  type Evidence,
  type Observation,
  type Outcome,
  type Persona,
  type RawObservation,
  type SessionHandle,
  type Step
} from "@ai-qa/contracts";
import { H5PlaywrightDriver, type MobileGeometryReport } from "@ai-qa/drivers";
import type { CoverageLedger } from "./coverage-ledger.js";
import { CriticAnalyzer, type CriticTriggerReason } from "./critic-analyzer.js";
import { GatewayBudgetExceededError, type ModelGatewayClient } from "./gateway-client.js";
import { PromptLibrary } from "./prompt-loader.js";
import type { ExplorationGoal } from "./spec-extractor.js";

export const FastThinkOutputSchema = z.object({
  thought: z.string().default(""),
  action: z.object({
    role: z.string().optional(),
    action: ActionTypeEnum,
    target: z.string().min(1),
    value: z.string().nullable().optional()
  }),
  expect: z.string().min(1),
  frustration_delta: z.number().min(-2).max(3).default(0),
  want_screenshot: z.boolean().default(false),
  goal_completed: z.boolean().default(false)
});
export type FastThinkOutput = z.infer<typeof FastThinkOutputSchema>;

export interface PersonaStepProgressEvent {
  personaId: string;
  goalId: string;
  stepNumber: number;
  maxSteps: number;
  action: string;
  target: string;
  expect: string;
  outcome: string;
  frustration: number;
}

export interface PersonaGoalRunOptions {
  runId: string;
  round: number;
  targetId: string;
  persona: Persona;
  goal: ExplorationGoal;
  businessGuardrails: string[];
  driver: Driver;
  sessionHandle: SessionHandle;
  ledger: CoverageLedger;
  maxStepsOverride?: number | undefined;
  artifactsDir?: string | undefined;
  enableVision?: boolean | undefined;
  onStep?: ((event: PersonaStepProgressEvent) => void) | undefined;
}

export interface PersonaTimelineStep {
  stepIndex: number;
  timestampMs: number;
  route: string;
  action: string;
  target: string;
  value?: string | null | undefined;
  fastThought: string;
  expected: string;
  outcome: string;
  screenshot?: string | undefined;
  consoleErrors?: string[] | undefined;
  networkAlerts?: string[] | undefined;
  slowCritique?: string | undefined;
}

export interface PersonaGoalRunResult {
  personaId: string;
  goalId: string;
  completed: boolean;
  abandoned: boolean;
  stuckCount: number;
  driverErrorCount: number;
  finalFrustration: number;
  stepsExecuted: Step[];
  timelineSteps: PersonaTimelineStep[];
  observations: RawObservation[];
  goalScores?: CriticScores | undefined;
  latestMobileGeometry?: MobileGeometryReport | undefined;
  abortedReason?: string | undefined;
}

/**
 * 子规格 03 第 2.5 节：无障碍树超过 4,000 Token（约 14,000 字符）时截断保留视口可交互元素。
 */
export function truncateA11yTree(nodes: A11yNode[] | undefined, maxChars = 14_000): A11yNode[] {
  if (!nodes || nodes.length === 0) return [];
  const kept: A11yNode[] = [];
  let charBudget = 0;
  for (const n of nodes) {
    const size = JSON.stringify(n).length;
    if (charBudget + size > maxChars) break;
    kept.push(n);
    charBudget += size;
  }
  return kept;
}

export function computePageStateHash(obs: Observation): string {
  const interactiveSig = (obs.a11yTree ?? [])
    .slice(0, 40)
    .map((n) => `${n.role}:${n.name}:${Boolean(n.disabled)}`)
    .join("|");
  return createHash("sha256")
    .update(`${obs.url ?? ""}::${interactiveSig}::${(obs.visibleText ?? "").slice(0, 300)}`)
    .digest("hex")
    .slice(0, 16);
}

function objectiveFrustrationPenalty(outcome: Outcome): number {
  if (outcome.kind !== "product_signal") return 0;
  if (outcome.signal === "http_5xx" || outcome.signal === "uncaught_exception" || outcome.signal === "blank_page") {
    return 3;
  }
  if (outcome.signal === "no_feedback_timeout" || outcome.signal === "assert_failed") {
    return 2;
  }
  return 1;
}

export function detectExpectationMismatch(
  expectText: string,
  beforeUrl: string | undefined,
  afterObs: Observation,
  outcome: Outcome
): boolean {
  if (outcome.kind === "product_signal") return true;
  const lower = expectText.toLowerCase();
  if (
    (lower.includes("跳转") || lower.includes("navigate")) &&
    beforeUrl &&
    afterObs.url === beforeUrl &&
    afterObs.deltas.navigations.length === 0
  ) {
    return true;
  }
  if (
    (lower.includes("成功") || lower.includes("提交")) &&
    afterObs.deltas.network.some((n) => n.status >= 400)
  ) {
    return true;
  }
  return false;
}

export class PersonaAgentRunner {
  private readonly critic: CriticAnalyzer;

  constructor(
    private readonly gateway: ModelGatewayClient,
    private readonly prompts = new PromptLibrary()
  ) {
    this.critic = new CriticAnalyzer(gateway, prompts);
  }

  async runGoal(options: PersonaGoalRunOptions): Promise<PersonaGoalRunResult> {
    const { persona, goal, driver, sessionHandle, ledger } = options;
    const maxSteps = options.maxStepsOverride ?? persona.budget.max_steps;
    const frustrationThreshold =
      persona.behavior.error_recovery === "give_up_fast" ? 4 : 6;

    ledger.recordGoalStart(goal.id);

    let frustration = 0;
    let stuckCount = 0;
    let sameStateStreak = 0;
    let lastStateHash = "";
    let stuckNudgedOnce = false;
    let driverErrorCount = 0;
    let completed = false;
    let abandoned = false;
    let obsCounter = 0;
    let wantScreenshotNext = false;
    let latestMobileGeometry: MobileGeometryReport | undefined;

    const stepsHistory: Array<{ step: Step; expect: string; outcomeDetail?: string | undefined }> = [];
    const timelineSteps: PersonaTimelineStep[] = [];
    const earlierSummaryLines: string[] = [];
    const allObservations: RawObservation[] = [];
    let finalGoalScores: CriticScores | undefined;
    let abortedReason: string | undefined;

    const toRoutePath = (rawUrl: string | undefined): string => {
      if (!rawUrl) return "/";
      try {
        return new URL(rawUrl).pathname || "/";
      } catch {
        return rawUrl;
      }
    };

    let currentObs = await driver.observe(sessionHandle, {
      includeScreenshot: Boolean(options.artifactsDir)
    });
    if (currentObs.url) {
      ledger.recordRouteVisit(currentObs.url, persona.id);
    }
    const discoverFn = (driver as unknown as {
      discoverRoutes?: (h: SessionHandle, maxRoutes?: number) => Promise<string[]>;
    }).discoverRoutes;
    if (typeof discoverFn === "function") {
      const foundRoutes = await discoverFn.call(driver, sessionHandle, 25).catch(() => []);
      if (foundRoutes.length > 0) {
        ledger.addDiscoveredRoutes(foundRoutes);
      }
    }

    const triggerCritic = async (
      reason: CriticTriggerReason,
      latestObs: Observation,
      evidenceSteps: Step[]
    ) => {
      const screenshots = [
        ...(latestObs.screenshot ? [latestObs.screenshot] : []),
        ...evidenceSteps
          .flatMap((s) => [s.screenshot_before, s.screenshot_after])
          .filter((v): v is string => Boolean(v))
      ];
      const evidence: Evidence = {
        screenshots: Array.from(new Set(screenshots)),
        console_errors: latestObs.deltas.console,
        network: latestObs.deltas.network
      };

      try {
        const res = await this.critic.analyze({
          runId: options.runId,
          round: options.round,
          targetId: options.targetId,
          persona,
          goalText: goal.goal,
          businessGuardrails: options.businessGuardrails,
          triggerReason: reason,
          stepsHistory,
          latestEvidence: evidence,
          mobileGeometry: latestMobileGeometry,
          observationIdPrefix: `obs_${persona.id}`,
          observationCounterStart: obsCounter,
          artifactsDir: options.artifactsDir,
          enableVision: options.enableVision
        });
        obsCounter = res.nextObservationCounter;
        allObservations.push(...res.observations);
        if (res.goalScores) {
          finalGoalScores = res.goalScores;
        }
        const lastTimeline = timelineSteps[timelineSteps.length - 1];
        if (lastTimeline) {
          const critiqueParts: string[] = [];
          if (res.observations.length > 0) {
            critiqueParts.push(
              res.observations.map((o) => `[${o.claimed_severity}] ${o.title}`).join("；")
            );
          } else {
            critiqueParts.push(`触发慢反思（${reason}），未发现新增缺陷`);
          }
          lastTimeline.slowCritique = critiqueParts.join(" ");
        }
      } catch (err) {
        if (err instanceof GatewayBudgetExceededError) {
          throw err;
        }
        const lastTimeline = timelineSteps[timelineSteps.length - 1];
        if (lastTimeline) {
          lastTimeline.slowCritique = `慢反思调用异常（已安全跳过）：${err instanceof Error ? err.message : String(err)}`;
        }
      }
    };

    for (let stepNum = 1; stepNum <= maxSteps; stepNum++) {
      // Compress older steps beyond the 8-step sliding window
      if (stepsHistory.length > 8) {
        const oldest = stepsHistory[stepsHistory.length - 9]!;
        earlierSummaryLines.push(
          `#${oldest.step.index} ${oldest.step.action}(${oldest.step.target}) -> ${oldest.outcomeDetail ?? "ok"}`
        );
      }

      const systemPrompt = this.prompts.render("persona_fast_think", {
        persona_profile: JSON.stringify(persona.profile),
        goal: goal.goal,
        business_guardrails: options.businessGuardrails.join("；") || "无",
        coverage_hint:
          stuckNudgedOnce
            ? "检测到你在当前页面连续 3 步无进展，请立即更换操作路径或放弃当前子路径。"
            : ledger.buildCoverageHint(persona.id)
      });

      const fastPayload = {
        step_number: stepNum,
        frustration,
        earlier_summary: earlierSummaryLines.slice(-10),
        recent_steps: stepsHistory.slice(-8).map((r) => ({
          index: r.step.index,
          action: r.step.action,
          target: r.step.target,
          expect: r.expect,
          outcome: r.outcomeDetail ?? "ok"
        })),
        observation: {
          url: currentObs.url,
          title: currentObs.title,
          pendingRequests: currentObs.pendingRequests,
          a11yTree: truncateA11yTree(currentObs.a11yTree),
          visibleText: (currentObs.visibleText ?? "").slice(0, 1500),
          deltas: currentObs.deltas,
          ...(currentObs.api ? { api: currentObs.api } : {})
        }
      };

      let fastResp: Awaited<ReturnType<ModelGatewayClient["complete"]>>;
      try {
        fastResp = await this.gateway.complete({
          tier: persona.model_tier.act,
          response_format: "json",
          temperature: 0.3,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify(fastPayload) }
          ]
        });
      } catch (err) {
        if (err instanceof GatewayBudgetExceededError) {
          throw err;
        }
        driverErrorCount += 1;
        if (driverErrorCount >= 3) {
          abortedReason = `gateway_error_3x:${err instanceof Error ? err.message : String(err)}`;
          break;
        }
        continue;
      }

      let rawParsedFast: unknown;
      try {
        const cleaned = fastResp.text
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/i, "")
          .trim();
        rawParsedFast = JSON.parse(cleaned);
      } catch {
        driverErrorCount += 1;
        if (driverErrorCount >= 3) {
          abortedReason = "fast_think_invalid_json_3x";
          break;
        }
        continue;
      }

      const parsedFast = FastThinkOutputSchema.safeParse(rawParsedFast);
      if (!parsedFast.success) {
        driverErrorCount += 1;
        if (driverErrorCount >= 3) {
          abortedReason = "fast_think_schema_mismatch_3x";
          break;
        }
        continue;
      }

      const decision = parsedFast.data;
      wantScreenshotNext = decision.want_screenshot;

      if (decision.goal_completed) {
        completed = true;
        if (timelineSteps.length === 0) {
          timelineSteps.push({
            stepIndex: 0,
            timestampMs: 0,
            route: toRoutePath(currentObs.url),
            action: "observe",
            target: currentObs.url || "initial_page",
            fastThought: decision.thought || "初始页面评估后判定目标已完成",
            expected: decision.expect,
            outcome: "goal_completed",
            ...(currentObs.screenshot ? { screenshot: currentObs.screenshot } : {}),
            consoleErrors: currentObs.deltas.console.map((c) => `[${c.level}] ${c.text}`),
            networkAlerts: currentObs.deltas.network
              .filter((n) => n.status >= 400 || n.status === 0)
              .map((n) => `${n.method} ${n.url} -> ${n.status}`)
          });
        }
        ledger.recordGoalCompleted(goal.id);
        await triggerCritic(
          "goal_completed",
          currentObs,
          stepsHistory.slice(-3).map((s) => s.step)
        );
        break;
      }

      const beforeUrl = currentObs.url;
      const actResult = await driver.act(sessionHandle, {
        ...(decision.action.role ? { role: decision.action.role } : {}),
        action: decision.action.action,
        target: decision.action.target,
        ...(decision.action.value !== undefined ? { value: decision.action.value } : {})
      });

      const outcomeDetail =
        actResult.outcome.kind === "ok"
          ? "ok"
          : actResult.outcome.kind === "product_signal"
            ? `signal:${actResult.outcome.signal}:${actResult.outcome.detail ?? ""}`
            : `${actResult.outcome.kind}:${actResult.outcome.code}`;

      stepsHistory.push({
        step: actResult.step,
        expect: decision.expect,
        outcomeDetail
      });

      options.onStep?.({
        personaId: persona.id,
        goalId: goal.id,
        stepNumber: stepNum,
        maxSteps,
        action: decision.action.action,
        target: decision.action.target,
        expect: decision.expect,
        outcome: outcomeDetail,
        frustration
      });

      if (actResult.outcome.kind === "driver_error") {
        timelineSteps.push({
          stepIndex: actResult.step.index,
          timestampMs: actResult.step.timestamp_ms,
          route: toRoutePath(currentObs.url),
          action: actResult.step.action,
          target: actResult.step.target,
          value: actResult.step.value ?? null,
          fastThought: decision.thought || decision.expect,
          expected: decision.expect,
          outcome: outcomeDetail,
          ...(actResult.step.screenshot_after ?? currentObs.screenshot
            ? { screenshot: actResult.step.screenshot_after ?? currentObs.screenshot }
            : {}),
          consoleErrors: currentObs.deltas.console.map((c) => `[${c.level}] ${c.text}`),
          networkAlerts: currentObs.deltas.network
            .filter((n) => n.status >= 400 || n.status === 0)
            .map((n) => `${n.method} ${n.url} -> ${n.status}`)
        });
        driverErrorCount += 1;
        if (driverErrorCount >= 3) {
          abortedReason = `driver_error_3x:${outcomeDetail}`;
          break;
        }
        continue;
      }

      currentObs = wantScreenshotNext
        ? await driver.observe(sessionHandle, { includeScreenshot: true })
        : actResult.observation;

      const stepScreenshot =
        actResult.step.screenshot_after ??
        currentObs.screenshot ??
        actResult.step.screenshot_before;
      timelineSteps.push({
        stepIndex: actResult.step.index,
        timestampMs: actResult.step.timestamp_ms,
        route: toRoutePath(currentObs.url),
        action: actResult.step.action,
        target: actResult.step.target,
        value: actResult.step.value ?? null,
        fastThought: decision.thought || decision.expect,
        expected: decision.expect,
        outcome: outcomeDetail,
        ...(stepScreenshot ? { screenshot: stepScreenshot } : {}),
        consoleErrors: currentObs.deltas.console.map((c) => `[${c.level}] ${c.text}`),
        networkAlerts: currentObs.deltas.network
          .filter((n) => n.status >= 400 || n.status === 0)
          .map((n) => `${n.method} ${n.url} -> ${n.status}`)
      });

      if (currentObs.url) {
        ledger.recordRouteVisit(currentObs.url, persona.id);
      }
      if (typeof discoverFn === "function") {
        const foundRoutes = await discoverFn.call(driver, sessionHandle, 25).catch(() => []);
        if (foundRoutes.length > 0) {
          ledger.addDiscoveredRoutes(foundRoutes);
        }
      }

      if (driver instanceof H5PlaywrightDriver) {
        latestMobileGeometry = await driver
          .inspectMobileGeometry(sessionHandle)
          .catch(() => latestMobileGeometry);
      }

      // Update frustration (0..10)
      const delta =
        Math.max(-2, Math.min(3, decision.frustration_delta)) +
        objectiveFrustrationPenalty(actResult.outcome);
      frustration = Math.max(0, Math.min(10, frustration + delta));

      // Stuck detection (same page state hash 3 consecutive times)
      const stateHash = computePageStateHash(currentObs);
      if (stateHash === lastStateHash) {
        sameStateStreak += 1;
      } else {
        lastStateHash = stateHash;
        sameStateStreak = 1;
        stuckNudgedOnce = false;
      }

      if (sameStateStreak >= 3) {
        stuckCount += 1;
        if (!stuckNudgedOnce) {
          stuckNudgedOnce = true;
          sameStateStreak = 0;
        } else {
          abandoned = true;
          ledger.recordGoalAbandoned({
            goalId: goal.id,
            personaId: persona.id,
            route: currentObs.url ?? "/",
            stepIndex: actResult.step.index,
            frustration,
            reason: "stuck_twice_on_same_page_state"
          });
          await triggerCritic("goal_abandoned", currentObs, [actResult.step]);
          break;
        }
      }

      // Check abandonment at frustration == 10
      if (frustration >= 10) {
        abandoned = true;
        ledger.recordGoalAbandoned({
          goalId: goal.id,
          personaId: persona.id,
          route: currentObs.url ?? "/",
          stepIndex: actResult.step.index,
          frustration,
          reason: "frustration_reached_max"
        });
        await triggerCritic("goal_abandoned", currentObs, [actResult.step]);
        break;
      }

      // Evaluate 5 slow-think Critic triggers
      const mismatch = detectExpectationMismatch(
        decision.expect,
        beforeUrl,
        currentObs,
        actResult.outcome
      );

      let criticTrigger: CriticTriggerReason | null = null;
      if (actResult.outcome.kind === "product_signal") {
        criticTrigger = "objective_signal";
      } else if (mismatch) {
        criticTrigger = "expectation_mismatch";
      } else if (frustration >= frustrationThreshold) {
        criticTrigger = "frustration_threshold";
      } else if (stepNum % 15 === 0) {
        criticTrigger = "periodic_review";
      }

      if (criticTrigger) {
        await triggerCritic(criticTrigger, currentObs, [actResult.step]);
      }
    }

    if (stepsHistory.length > 0 && !completed && !abandoned && !finalGoalScores) {
      await triggerCritic(
        "periodic_review",
        currentObs,
        stepsHistory.slice(-5).map((s) => s.step)
      );
    }

    return {
      personaId: persona.id,
      goalId: goal.id,
      completed,
      abandoned,
      stuckCount,
      driverErrorCount,
      finalFrustration: frustration,
      stepsExecuted: stepsHistory.map((s) => s.step),
      timelineSteps,
      observations: allObservations,
      ...(finalGoalScores ? { goalScores: finalGoalScores } : {}),
      ...(latestMobileGeometry ? { latestMobileGeometry } : {}),
      ...(abortedReason ? { abortedReason } : {})
    };
  }
}
