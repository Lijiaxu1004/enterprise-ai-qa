import {
  type AiQaConfig,
  type CircuitBreakerReason,
  type Finding,
  type FixResult,
  type FixTicketPayload,
  type PreviousAttempt,
  projectFindingsToFixTicket,
  type ReadinessEvaluation,
  type RegressionScript,
  type RunMode,
  type RunState,
  RunStateSchema
} from "@ai-qa/contracts";
import {
  type AgentSwarmCoordinator,
  GatewayBudgetExceededError,
  type HumanCheckpointPayload,
  type ProjectMemoryStore
} from "@ai-qa/persona-engine";
import {
  type RegressionScriptExecutor,
  RegressionStore,
  type RegressionSuiteResult
} from "./regression-store.js";

export interface RoundDetectionOutput {
  findings: Finding[];
  readiness: ReadinessEvaluation;
  fixedRegressionScripts?: RegressionScript[] | undefined;
}

export interface RalphLoopHooks {
  /** 执行本轮盲测 + 七阶段去噪（传入上一轮 Findings 供 S7 关联） */
  runExplorationAndDenoise: (input: {
    round: number;
    previousFindings: Finding[];
  }) => Promise<RoundDetectionOutput>;

  /** 执行 L2 根因诊断或 L3 隔离修复（仅接收投影裁剪后的 qa_feedback.json） */
  runFixer: (input: {
    mode: "L2" | "L3";
    round: number;
    payload: FixTicketPayload;
  }) => Promise<FixResult>;

  /** L3 修复有提交后重建或刷新沙箱，为防倒退回归与下一轮复测做准备 */
  refreshSandboxAfterFix?: (round: number) => Promise<void>;

  /** 零 Token 回归执行器 */
  regressionExecutor?: RegressionScriptExecutor | undefined;

  /** 查询当前 run 在 model-gateway 侧的累计费用 */
  getSpentUsd?: () => Promise<number>;

  /** V4.0: 跨轮持久记忆体（自动沉淀探索发现与修复经验） */
  memoryStore?: ProjectMemoryStore | undefined;

  /** V4.0: 动态专家协同器（发现 P0/P1 时执行专家分诊或人工断点挂起） */
  swarmCoordinator?: AgentSwarmCoordinator | undefined;
}

export interface RalphLoopRunInput {
  runId: string;
  repo: string;
  prNumber: number | null;
  headSha: string;
  actor: string;
  triggerSource: "pr_label" | "slash_command" | "schedule" | "manual";
  mode: RunMode;
  aiQaConfig: AiQaConfig;
  personas: string[];
  promptVersions?: Record<string, string> | undefined;
  modelRouting?: Record<string, string> | undefined;
}

export interface RalphLoopRunOutcome {
  runState: RunState;
  allFindings: Finding[];
  fixResults: FixResult[];
  lastRegressionResult: RegressionSuiteResult;
  previousAttemptsByFingerprint: Record<string, PreviousAttempt[]>;
  stateHistory: RunState["state"][];
  pausedForHuman?: HumanCheckpointPayload | undefined;
}

export class RalphLoopOrchestrator {
  constructor(private readonly regressionStore: RegressionStore) {}

  async execute(
    input: RalphLoopRunInput,
    hooks: RalphLoopHooks,
    resumeFrom?: {
      priorOutcome: RalphLoopRunOutcome;
      architectHint: string;
    }
  ): Promise<RalphLoopRunOutcome> {
    const stateHistory: RunState["state"][] = resumeFrom
      ? [...resumeFrom.priorOutcome.stateHistory]
      : ["Queued"];

    const setState = (st: RunState["state"]) => {
      runState.state = st;
      stateHistory.push(st);
    };

    const runState: RunState = resumeFrom
      ? structuredClone(resumeFrom.priorOutcome.runState)
      : RunStateSchema.parse({
          schema_version: "1.0",
          run_id: input.runId,
          trigger: {
            source: input.triggerSource,
            repo: input.repo,
            pr_number: input.prNumber,
            head_sha: input.headSha,
            actor: input.actor
          },
          mode: input.mode,
          state: "Queued",
          current_round: 0,
          personas: input.personas,
          targets: input.aiQaConfig.targets.map((t) => t.id),
          prompt_versions: input.promptVersions ?? {},
          model_routing: input.modelRouting ?? {},
          rounds: [],
          readiness_score: null,
          readiness_verdict: null,
          budget: {
            limit_usd: input.aiQaConfig.limits.max_cost_usd,
            spent_usd: 0
          },
          circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
          outputs: { report_url: null, issues: [], draft_pr: null }
        });

    let allFindings: Finding[] = resumeFrom
      ? structuredClone(resumeFrom.priorOutcome.allFindings)
      : [];
    const fixResults: FixResult[] = resumeFrom
      ? [...resumeFrom.priorOutcome.fixResults]
      : [];
    const previousAttemptsByFingerprint: Record<string, PreviousAttempt[]> = resumeFrom
      ? structuredClone(resumeFrom.priorOutcome.previousAttemptsByFingerprint)
      : {};
    let lastRegressionResult: RegressionSuiteResult = resumeFrom
      ? resumeFrom.priorOutcome.lastRegressionResult
      : { total: 0, passed: 0, failed: 0, failures: [] };

    const consecutiveFailByFp = new Map<string, number>();
    let pausedForHuman: HumanCheckpointPayload | undefined;

    if (resumeFrom) {
      // Clear circuit breaker and inject architect hint into still-active findings
      runState.circuit_breaker = { tripped: false, reason: null, finding_ids: [] };
      for (const f of allFindings) {
        if (f.status === "still_failing" || f.status === "escalated" || f.status === "confirmed") {
          const list = previousAttemptsByFingerprint[f.fingerprint] ?? [];
          list.push({
            round: Math.max(1, runState.current_round),
            summary: `Architect resume hint: ${resumeFrom.architectHint}`,
            result: "still_failing"
          });
          previousAttemptsByFingerprint[f.fingerprint] = list;
        }
      }
    }

    const tripBreaker = (reason: CircuitBreakerReason, findingIds: string[] = []) => {
      runState.circuit_breaker = {
        tripped: true,
        reason,
        finding_ids: findingIds
      };
      setState("Suspended");
    };

    const repairScope = {
      writable_repo: input.repo,
      allowed_paths: input.aiQaConfig.repair?.allowed_paths ?? ["src/**"],
      forbidden_paths: input.aiQaConfig.repair?.forbidden_paths ?? [],
      readonly_repos: (input.aiQaConfig.repair?.related_readonly_repos ?? []).map(
        (r) => r.repo
      )
    };

    const startRound = resumeFrom ? runState.current_round + 1 : 1;
    const maxRounds = input.aiQaConfig.limits.max_rounds;

    if (!resumeFrom) {
      setState("SpecExtraction");
      setState("SandboxBoot");
    }

    for (let round = startRound; round <= maxRounds; round++) {
      runState.current_round = round;
      const roundStartIso = new Date().toISOString();
      const spentBefore = hooks.getSpentUsd ? await hooks.getSpentUsd() : runState.budget.spent_usd;

      let detectionOut: RoundDetectionOutput;
      try {
        setState("BlindExploration");
        setState("DenoiseAndVerify");
        detectionOut = await hooks.runExplorationAndDenoise({
          round,
          previousFindings: allFindings
        });
      } catch (err) {
        if (err instanceof GatewayBudgetExceededError) {
          runState.budget.spent_usd = err.spentUsd;
          tripBreaker("budget_exceeded");
          break;
        }
        throw err;
      }

      // Mark previously active findings that disappeared in this round as fixed!
      const currentFps = new Set(detectionOut.findings.map((f) => f.fingerprint));
      const newlyFixedFindings: Finding[] = [];
      for (const prev of allFindings) {
        if (
          (prev.status === "confirmed" ||
            prev.status === "in_fix" ||
            prev.status === "still_failing" ||
            prev.status === "regressed") &&
          !currentFps.has(prev.fingerprint)
        ) {
          prev.status = "fixed";
          prev.history.push({ round, status: "fixed" });
          newlyFixedFindings.push(prev);
        }
      }

      // Merge newly fixed history with active round findings
      const mergedByFp = new Map<string, Finding>();
      for (const pf of allFindings) mergedByFp.set(pf.fingerprint, pf);
      for (const cf of detectionOut.findings) mergedByFp.set(cf.fingerprint, cf);
      allFindings = [...mergedByFp.values()];

      // Persist regression scripts for fixed defects
      setState("RecordRegression");
      if (detectionOut.fixedRegressionScripts) {
        for (const script of detectionOut.fixedRegressionScripts) {
          this.regressionStore.saveScript(input.repo, script);
        }
      }

      // Update consecutive still_failing counters
      for (const f of detectionOut.findings) {
        if (f.status === "still_failing") {
          consecutiveFailByFp.set(
            f.fingerprint,
            (consecutiveFailByFp.get(f.fingerprint) ?? 0) + 1
          );
        } else {
          consecutiveFailByFp.delete(f.fingerprint);
        }
      }

      const spentAfter = hooks.getSpentUsd ? await hooks.getSpentUsd() : runState.budget.spent_usd;
      runState.budget.spent_usd = spentAfter;
      runState.readiness_score = detectionOut.readiness.readinessScore;
      runState.readiness_verdict = detectionOut.readiness.verdict;

      if (hooks.memoryStore) {
        hooks.memoryStore.recordExplorationOutcome({
          discoveredRoutes: [],
          findings: detectionOut.findings
        });
      }

      if (
        hooks.swarmCoordinator &&
        detectionOut.findings.some((f) => f.severity === "P0" || f.severity === "P1")
      ) {
        const triage = await hooks.swarmCoordinator.coordinate({
          mode: input.mode,
          maxIterations: 3,
          objective: `Round ${round} triage for ${detectionOut.findings.length} findings: ${detectionOut.findings
            .slice(0, 5)
            .map((f) => `[${f.severity}] ${f.location.route} - ${f.title}`)
            .join("; ")}`
        });
        if (triage.pausedForHuman) {
          pausedForHuman = triage.pausedForHuman;
          setState("Suspended");
          break;
        }
      }

      runState.rounds.push({
        round,
        started_at: roundStartIso,
        ended_at: new Date().toISOString(),
        findings_by_severity: detectionOut.readiness.activeCounts,
        regression: {
          scripts: lastRegressionResult.total,
          passed: lastRegressionResult.passed,
          failed: lastRegressionResult.failed
        },
        cost_usd: Number(Math.max(0, spentAfter - spentBefore).toFixed(4))
      });

      // StopGateCheck
      setState("StopGateCheck");

      // L1 ends immediately after first round denoise
      if (input.mode === "L1") {
        setState("ReportAndPublish");
        setState("Completed");
        break;
      }

      // Converged to commercial readiness!
      if (detectionOut.readiness.verdict === "ready") {
        setState("ReportAndPublish");
        setState("Completed");
        break;
      }

      // L2 runs read-only cross-repo root-cause diagnosis once and finishes
      if (input.mode === "L2") {
        setState("RootCauseOnly");
        const payload = projectFindingsToFixTicket({
          runId: input.runId,
          round,
          repairScope,
          findings: detectionOut.findings,
          previousAttemptsByFingerprint
        });
        if (payload.tickets.length > 0) {
          const l2Res = await hooks.runFixer({ mode: "L2", round, payload });
          fixResults.push(l2Res);
          hooks.memoryStore?.recordFixOutcome({
            fixResult: l2Res,
            tickets: payload.tickets
          });
        }
        setState("ReportAndPublish");
        setState("Completed");
        break;
      }

      // L3 circuit breaker check #1: same issue failing consecutively
      const stuckFindingIds: string[] = [];
      for (const f of detectionOut.findings) {
        const streak = consecutiveFailByFp.get(f.fingerprint) ?? 0;
        if (streak >= input.aiQaConfig.limits.max_consecutive_same_issue) {
          f.status = "escalated";
          stuckFindingIds.push(f.finding_id);
        }
      }
      if (stuckFindingIds.length > 0) {
        tripBreaker("same_issue_twice", stuckFindingIds);
        break;
      }

      // L3 circuit breaker check #2: reached max_rounds
      if (round >= maxRounds) {
        tripBreaker(
          "max_rounds",
          detectionOut.findings
            .filter((f) => f.severity === "P0" || f.severity === "P1")
            .map((f) => f.finding_id)
        );
        break;
      }

      // L3 FixerRepair (strictly via stripped FixTicket projection)
      const fixPayload = projectFindingsToFixTicket({
        runId: input.runId,
        round,
        repairScope,
        findings: detectionOut.findings,
        previousAttemptsByFingerprint
      });

      if (fixPayload.tickets.length === 0) {
        setState("ReportAndPublish");
        setState("Completed");
        break;
      }

      let fixRes: FixResult;
      try {
        setState("FixerRepair");
        fixRes = await hooks.runFixer({ mode: "L3", round, payload: fixPayload });
      } catch (err) {
        if (err instanceof GatewayBudgetExceededError) {
          runState.budget.spent_usd = err.spentUsd;
          tripBreaker("budget_exceeded");
          break;
        }
        throw err;
      }
      fixResults.push(fixRes);
      hooks.memoryStore?.recordFixOutcome({
        fixResult: fixRes,
        tickets: fixPayload.tickets
      });

      // ScopeAndBuildCheck
      setState("ScopeAndBuildCheck");
      if (fixRes.scope_violations.length > 0) {
        tripBreaker(
          "scope_violation",
          fixRes.per_ticket.map((t) => t.ticket_id)
        );
        break;
      }

      // Record attempt summaries for next round memory
      const ticketById = new Map(fixPayload.tickets.map((t) => [t.ticket_id, t]));
      for (const item of fixRes.per_ticket) {
        const tk = ticketById.get(item.ticket_id);
        if (!tk) continue;
        const list = previousAttemptsByFingerprint[tk.fingerprint] ?? [];
        list.push({
          round,
          summary: `${item.action}: ${item.root_cause}`,
          result: item.action === "fixed" ? "still_failing" : "build_failed"
        });
        previousAttemptsByFingerprint[tk.fingerprint] = list;
      }

      // If no commits produced (e.g., all remaining P0/P1 are cross-repo out_of_scope or cannot_fix), finish cleanly
      if (fixRes.commits.length === 0) {
        setState("ReportAndPublish");
        setState("Completed");
        break;
      }

      // Refresh sandbox & run Zero-Token Regression Suite BEFORE re-exploring
      if (hooks.refreshSandboxAfterFix) {
        await hooks.refreshSandboxAfterFix(round);
      }

      setState("ZeroTokenRegression");
      if (hooks.regressionExecutor) {
        lastRegressionResult = await this.regressionStore.runSuite(
          input.repo,
          hooks.regressionExecutor
        );

        if (lastRegressionResult.failed > 0) {
          // Record regression feedback so next round Fixer repairs the breakage immediately
          for (const fail of lastRegressionResult.failures) {
            for (const tk of fixPayload.tickets) {
              const list = previousAttemptsByFingerprint[tk.fingerprint] ?? [];
              list.push({
                round,
                summary: `Zero-token regression failed (${fail.filename}): ${fail.reason}`,
                result: "regressed"
              });
              previousAttemptsByFingerprint[tk.fingerprint] = list;
            }
          }
        }
      }
    }

    return {
      runState,
      allFindings,
      fixResults,
      lastRegressionResult,
      previousAttemptsByFingerprint,
      stateHistory,
      ...(pausedForHuman ? { pausedForHuman } : {})
    };
  }
}
