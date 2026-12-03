import { z } from "zod";
import {
  appendGuardrailToMarkdown,
  type Finding,
  type FixResult,
  type RunMode,
  type RunState
} from "@ai-qa/contracts";
import { CalibrationTracker } from "@ai-qa/denoise-pipeline";
import { buildFixBranchName, renderDraftPrDescription } from "@ai-qa/fixer-agent";
import {
  renderCrossRepoIssueBody,
  renderPrSummaryComment
} from "./comment-templates.js";
import type { GitHubApiClient } from "./github-client.js";
import { parseAiQaSlashCommand } from "./slash-parser.js";

export const RunnerForwardEventSchema = z.discriminatedUnion("event_type", [
  z.object({
    event_type: z.literal("pull_request_labeled"),
    repo: z.string().min(1),
    pr_number: z.number().int().positive(),
    head_branch: z.string().min(1),
    head_sha: z.string().min(1),
    label: z.string().min(1),
    actor: z.string().min(1)
  }),
  z.object({
    event_type: z.literal("pull_request_synchronize"),
    repo: z.string().min(1),
    pr_number: z.number().int().positive(),
    head_branch: z.string().min(1),
    head_sha: z.string().min(1),
    actor: z.string().min(1)
  }),
  z.object({
    event_type: z.literal("issue_comment"),
    repo: z.string().min(1),
    issue_number: z.number().int().positive(),
    head_branch: z.string().min(1),
    head_sha: z.string().min(1),
    body: z.string(),
    actor: z.string().min(1)
  }),
  z.object({
    event_type: z.literal("schedule_nightly"),
    repo: z.string().min(1),
    branch: z.string().default("main"),
    head_sha: z.string().min(1)
  })
]);
export type RunnerForwardEvent = z.infer<typeof RunnerForwardEventSchema>;

export interface ActivePrRunRecord {
  runId: string;
  repo: string;
  prNumber: number;
  headBranch: string;
  headSha: string;
  mode: RunMode;
  status: "running" | "suspended" | "superseded" | "stopped" | "completed";
  personas: string[];
  findings: Finding[];
}

export interface EventRouterCallbacks {
  onStartRun: (req: {
    runId: string;
    repo: string;
    prNumber: number | null;
    headBranch: string;
    headSha: string;
    mode: RunMode;
    personas?: string[] | undefined;
    actor: string;
    source: "pr_label" | "slash_command" | "schedule";
  }) => Promise<void>;
  onResumeRun: (req: {
    runId: string;
    repo: string;
    prNumber: number;
    hint: string;
    actor: string;
  }) => Promise<void>;
  onCancelRun: (runId: string, reason: "superseded" | "stopped") => Promise<void>;
}

export interface EventHandleResult {
  accepted: boolean;
  action: string;
  runId?: string | undefined;
  detail?: string | undefined;
}

const LABEL_TO_MODE: Record<string, RunMode> = {
  "ai-qa:l1": "L1",
  "ai-qa:l2": "L2",
  "ai-qa:l3": "L3",
  "ai-qa:audit": "L1",
  "ai-qa:autofix": "L3"
};

export class GitHubEventRouter {
  private readonly activeByPrKey = new Map<string, ActivePrRunRecord>();
  private runSeq = 1;

  constructor(
    private readonly github: GitHubApiClient,
    private readonly callbacks: EventRouterCallbacks,
    private readonly options: {
      reportBaseUrl: string;
      calibrationTracker?: CalibrationTracker | undefined;
    }
  ) {}

  private prKey(repo: string, prNumber: number): string {
    return `${repo}#${prNumber}`;
  }

  private nextRunId(): string {
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 12);
    return `run_${stamp}_${String(this.runSeq++).padStart(3, "0")}`;
  }

  registerRunSnapshot(record: ActivePrRunRecord): void {
    this.activeByPrKey.set(this.prKey(record.repo, record.prNumber), record);
  }

  getPrRun(repo: string, prNumber: number): ActivePrRunRecord | undefined {
    return this.activeByPrKey.get(this.prKey(repo, prNumber));
  }

  async handleEvent(event: RunnerForwardEvent): Promise<EventHandleResult> {
    if (event.event_type === "schedule_nightly") {
      const runId = this.nextRunId();
      await this.callbacks.onStartRun({
        runId,
        repo: event.repo,
        prNumber: null,
        headBranch: event.branch,
        headSha: event.head_sha,
        mode: "L1",
        actor: "github-schedule",
        source: "schedule"
      });
      return { accepted: true, action: "nightly_started", runId };
    }

    // Strict enterprise security check: only repo collaborators with write+ permission may trigger
    const allowed = await this.github.hasWritePermission(event.repo, event.actor);
    if (!allowed) {
      return {
        accepted: false,
        action: "forbidden_actor",
        detail: `User "${event.actor}" lacks write permission on "${event.repo}"`
      };
    }

    if (event.event_type === "pull_request_labeled") {
      const mode = LABEL_TO_MODE[event.label.toLowerCase()];
      if (!mode) {
        return { accepted: false, action: "ignored_label", detail: event.label };
      }
      return this.launchPrRun({
        repo: event.repo,
        prNumber: event.pr_number,
        headBranch: event.head_branch,
        headSha: event.head_sha,
        mode,
        actor: event.actor,
        source: "pr_label"
      });
    }

    if (event.event_type === "pull_request_synchronize") {
      const key = this.prKey(event.repo, event.pr_number);
      const existing = this.activeByPrKey.get(key);
      if (!existing || (existing.status !== "running" && existing.status !== "suspended")) {
        return { accepted: false, action: "no_active_run_to_supersede" };
      }

      existing.status = "superseded";
      await this.callbacks.onCancelRun(existing.runId, "superseded");
      await this.github.upsertCheckRun(event.repo, {
        name: "AI QA",
        headSha: existing.headSha,
        status: "completed",
        conclusion: "cancelled",
        title: "Superseded by newer commit",
        summary: `Run \`${existing.runId}\` was cancelled because a newer commit (\`${event.head_sha.slice(0, 7)}\`) was pushed.`
      });

      return this.launchPrRun({
        repo: event.repo,
        prNumber: event.pr_number,
        headBranch: event.head_branch,
        headSha: event.head_sha,
        mode: existing.mode,
        personas: existing.personas,
        actor: event.actor,
        source: "pr_label"
      });
    }

    // issue_comment -> parse /ai-qa slash commands
    const cmd = parseAiQaSlashCommand(event.body);
    if (!cmd) {
      return { accepted: false, action: "not_a_slash_command" };
    }

    if (cmd.kind === "run") {
      return this.launchPrRun({
        repo: event.repo,
        prNumber: event.issue_number,
        headBranch: event.head_branch,
        headSha: event.head_sha,
        mode: cmd.mode ?? "L2",
        personas: cmd.personas,
        actor: event.actor,
        source: "slash_command"
      });
    }

    const existing = this.activeByPrKey.get(this.prKey(event.repo, event.issue_number));

    if (cmd.kind === "resume") {
      if (!existing || existing.status !== "suspended") {
        await this.github.postComment(
          event.repo,
          event.issue_number,
          `未找到处于挂起状态（Suspended）的 AI QA 任务，无需恢复。`
        );
        return { accepted: false, action: "no_suspended_run" };
      }
      existing.status = "running";
      await this.callbacks.onResumeRun({
        runId: existing.runId,
        repo: event.repo,
        prNumber: event.issue_number,
        hint: cmd.hint ?? "继续尝试修复剩余问题",
        actor: event.actor
      });
      await this.github.postComment(
        event.repo,
        event.issue_number,
        `已恢复挂起任务 \`${existing.runId}\`${cmd.hint ? `，并注入指导提示：「${cmd.hint}」` : ""}。`
      );
      return { accepted: true, action: "resumed", runId: existing.runId };
    }

    if (cmd.kind === "stop") {
      if (!existing || (existing.status !== "running" && existing.status !== "suspended")) {
        return { accepted: false, action: "no_active_run" };
      }
      existing.status = "stopped";
      await this.callbacks.onCancelRun(existing.runId, "stopped");
      await this.github.postComment(
        event.repo,
        event.issue_number,
        `已按 @${event.actor} 指令中止任务 \`${existing.runId}\`。`
      );
      return { accepted: true, action: "stopped", runId: existing.runId };
    }

    // cmd.kind === "ignore" -> append false_positive to .ai-qa/guardrails.md & commit to PR branch + feed CalibrationTracker!
    const targetFinding = existing?.findings.find((f) => f.finding_id === cmd.findingId);
    const guardrailsPath = ".ai-qa/guardrails.md";
    const currentFile = await this.github.getFileContent(
      event.repo,
      guardrailsPath,
      event.head_branch
    );

    const updatedMd = appendGuardrailToMarkdown(currentFile?.content ?? "", {
      heading: `忽略 ${cmd.findingId}${targetFinding ? ` ${targetFinding.title}` : ""}`,
      rule: {
        type: "false_positive",
        applies_to: {
          route: targetFinding?.location.route ?? null,
          category: targetFinding ? [targetFinding.category] : [],
          fingerprint: targetFinding?.fingerprint ?? null
        },
        effect: "suppress",
        source: `PR #${event.issue_number} /ai-qa ignore by ${event.actor}`
      },
      notes: cmd.reason
    });

    const commitRes = await this.github.commitFileUpdate(event.repo, {
      branch: event.head_branch,
      filePath: guardrailsPath,
      content: updatedMd,
      message: `chore(ai-qa): ignore ${cmd.findingId} in guardrails.md`,
      previousSha: currentFile?.sha
    });

    if (targetFinding && this.options.calibrationTracker) {
      for (const personaId of targetFinding.cluster.personas) {
        this.options.calibrationTracker.record({
          project: event.repo,
          category: targetFinding.category,
          personaId,
          action: "slash_ignore",
          timestamp: new Date().toISOString()
        });
      }
    }

    await this.github.postComment(
      event.repo,
      event.issue_number,
      `已将 \`${cmd.findingId}\` 标注为误报并自动沉淀至 \`${guardrailsPath}\`（提交 \`${commitRes.commitSha}\`），后续运行将自动抑制该项。`
    );

    return {
      accepted: true,
      action: "ignored_and_committed_guardrail",
      detail: commitRes.commitSha
    };
  }

  /**
   * 任务完成或挂起后统一将结果回写至 GitHub：PR 摘要评论、CheckRun、跨仓 Issue 与 Draft PR。
   */
  async publishRunOutputs(input: {
    runState: RunState;
    findings: Finding[];
    fixResults: FixResult[];
    headBranch: string;
    initialReadinessScore: number;
    regressionPassed: number;
    regressionTotal: number;
  }): Promise<{
    commentId?: number | undefined;
    draftPrNumber?: number | undefined;
    createdIssueNumbers: number[];
  }> {
    const { runState, findings, fixResults } = input;
    const repo = runState.trigger.repo;
    const prNum = runState.trigger.pr_number;
    const reportUrl = `${this.options.reportBaseUrl.replace(/\/$/, "")}/runs/${runState.run_id}`;
    const createdIssueNumbers: number[] = [];

    if (prNum !== null) {
      const existing = this.activeByPrKey.get(this.prKey(repo, prNum));
      if (existing) {
        existing.findings = findings;
        existing.status = runState.state === "Suspended" ? "suspended" : "completed";
      }
    }

    // 1. Create cross-repo issues for readonly root causes
    const findingById = new Map(findings.map((f) => [f.finding_id, f]));
    const openedCrossRepos = new Set<string>();
    for (const fr of fixResults) {
      for (const item of fr.per_ticket) {
        if (!item.cross_repo_issue) continue;
        const dedupKey = `${item.cross_repo_issue.repo}::${item.ticket_id}`;
        if (openedCrossRepos.has(dedupKey)) continue;
        openedCrossRepos.add(dedupKey);

        const f = findingById.get(item.ticket_id);
        const created = await this.github.createIssue(item.cross_repo_issue.repo, {
          title: `[AI QA 跨仓] ${item.ticket_id} ${f?.title ?? "跨仓关联缺陷"}`,
          body: renderCrossRepoIssueBody({
            sourceRepo: repo,
            sourcePrNumber: prNum,
            runId: runState.run_id,
            ticketId: item.ticket_id,
            title: f?.title ?? item.ticket_id,
            rootCause: item.root_cause,
            suggestion: item.cross_repo_issue.suggestion,
            reportUrl
          }),
          labels: ["ai-qa", "cross-repo"]
        });
        createdIssueNumbers.push(created.number);
      }
    }

    // 2. For L1 / nightly runs: open issues for confirmed P0/P1 findings
    if (runState.mode === "L1" || runState.trigger.source === "schedule") {
      for (const f of findings) {
        if ((f.severity === "P0" || f.severity === "P1") && f.status === "confirmed") {
          const created = await this.github.createIssue(repo, {
            title: `[AI QA ${f.severity}] ${f.finding_id} ${f.title}`,
            body: `**预期**：${f.expected}\n\n**实际**：${f.actual}\n\n**路由**：\`${f.location.route}\`\n\n[查看录屏与复现证据 →](${reportUrl})`,
            labels: ["ai-qa", f.severity]
          });
          createdIssueNumbers.push(created.number);
        }
      }
    }

    // 3. For L3 runs with commits: open Draft PR targeting original PR branch (never main!)
    let draftPrNumber: number | undefined;
    const totalCommits = fixResults.flatMap((fr) => fr.commits);
    if (runState.mode === "L3" && prNum !== null && totalCommits.length > 0) {
      const prBody = renderDraftPrDescription({
        runId: runState.run_id,
        totalRounds: Math.max(1, runState.current_round),
        initialReadinessScore: input.initialReadinessScore,
        finalReadinessScore: runState.readiness_score ?? 0,
        finalVerdict: runState.readiness_verdict ?? "blocked",
        findings,
        fixResults,
        regressionPassed: input.regressionPassed,
        regressionTotal: input.regressionTotal,
        totalCostUsd: runState.budget.spent_usd,
        reportUrl
      });

      const pr = await this.github.createDraftPullRequest(repo, {
        title: `[AI QA AutoFix] PR #${prNum} 自动修复（${totalCommits.length} commits）`,
        head: buildFixBranchName(prNum),
        base: input.headBranch,
        body: prBody
      });
      draftPrNumber = pr.number;
    }

    // 4. Post PR summary comment & finalize "AI QA" CheckRun
    let commentId: number | undefined;
    if (prNum !== null) {
      const comment = await this.github.postComment(
        repo,
        prNum,
        renderPrSummaryComment({
          runState,
          findings,
          reportBaseUrl: this.options.reportBaseUrl
        })
      );
      commentId = comment.id;

      const conclusion =
        runState.state === "Suspended"
          ? "action_required"
          : runState.readiness_verdict === "ready"
            ? "success"
            : runState.readiness_verdict === "conditional"
              ? "neutral"
              : "failure";

      await this.github.upsertCheckRun(repo, {
        name: "AI QA",
        headSha: runState.trigger.head_sha,
        status: "completed",
        conclusion,
        title: `Readiness ${runState.readiness_score ?? "—"} (${runState.readiness_verdict ?? runState.state})`,
        summary: `Mode ${runState.mode}, spent $${runState.budget.spent_usd.toFixed(2)}. View report: ${reportUrl}`,
        detailsUrl: reportUrl
      });
    }

    return { commentId, draftPrNumber, createdIssueNumbers };
  }

  private async launchPrRun(input: {
    repo: string;
    prNumber: number;
    headBranch: string;
    headSha: string;
    mode: RunMode;
    personas?: string[] | undefined;
    actor: string;
    source: "pr_label" | "slash_command";
  }): Promise<EventHandleResult> {
    const runId = this.nextRunId();
    const record: ActivePrRunRecord = {
      runId,
      repo: input.repo,
      prNumber: input.prNumber,
      headBranch: input.headBranch,
      headSha: input.headSha,
      mode: input.mode,
      status: "running",
      personas: input.personas ?? [],
      findings: []
    };
    this.activeByPrKey.set(this.prKey(input.repo, input.prNumber), record);

    await this.github.upsertCheckRun(input.repo, {
      name: "AI QA",
      headSha: input.headSha,
      status: "in_progress",
      title: `Running ${input.mode} autonomous QA (${runId})`,
      summary: `Triggered by @${input.actor} via ${input.source}.`
    });

    await this.callbacks.onStartRun({
      runId,
      repo: input.repo,
      prNumber: input.prNumber,
      headBranch: input.headBranch,
      headSha: input.headSha,
      mode: input.mode,
      personas: input.personas,
      actor: input.actor,
      source: input.source
    });

    return { accepted: true, action: "run_started", runId };
  }
}
