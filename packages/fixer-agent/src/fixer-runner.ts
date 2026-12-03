import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type FixResult,
  FixResultSchema,
  type FixTicketPayload
} from "@ai-qa/contracts";
import type { CodeEdit, CodingAgentAdapter } from "./coding-agent.js";
import { ScopedLocalGit } from "./git-ops.js";
import { evaluateGitDiffScope } from "./scope-guard.js";
import type { ToolboxRunner, VerifyCommandResult } from "./toolbox-runner.js";

export interface FixerRunOptions {
  mode: "L2" | "L3";
  payload: FixTicketPayload;
  writableRepoDir: string;
  readonlyRepoDirs?: Record<string, string> | undefined;
  branchName: string;
  codingAgent: CodingAgentAdapter;
  toolbox: ToolboxRunner;
  maxTicketsPerRound?: number | undefined;
  maxAttemptsPerTicket?: number | undefined;
  maxChangedLines?: number | undefined;
  allowDependencyChanges?: boolean | undefined;
}

function applyCodeEdits(repoDir: string, edits: CodeEdit[]): void {
  for (const edit of edits) {
    const absPath = resolve(repoDir, edit.file);
    if (!absPath.startsWith(resolve(repoDir))) {
      throw new Error(`Path traversal blocked: "${edit.file}"`);
    }
    if (edit.search === "__DELETE_FILE__") {
      if (existsSync(absPath)) unlinkSync(absPath);
      continue;
    }
    if (!existsSync(absPath)) {
      throw new Error(`Target file not found for edit: "${edit.file}"`);
    }
    const content = readFileSync(absPath, "utf8");
    if (!content.includes(edit.search)) {
      throw new Error(`Search snippet not found in "${edit.file}"`);
    }
    const updated = content.replace(edit.search, edit.replace);
    writeFileSync(absPath, updated, "utf8");
  }
}

/**
 * 子规格 04 第 4.2–4.3 节：单轮修复执行器（每轮最多 3 个缺陷、每缺陷最多 3 次尝试、
 * L2 严禁写入、L3 过白名单 Toolbox 与 6 条 ScopeGuard 门禁后单缺陷独立本地提交）。
 */
export class FixerRunner {
  async runRound(options: FixerRunOptions): Promise<FixResult> {
    const maxTickets = options.maxTicketsPerRound ?? 3;
    const maxAttempts = options.maxAttemptsPerTicket ?? 3;
    const readonlyRepoDirs = options.readonlyRepoDirs ?? {};
    const git = new ScopedLocalGit(options.writableRepoDir);

    if (options.mode === "L3") {
      await git.checkoutOrCreateBranch(options.branchName);
    }

    const selectedTickets = options.payload.tickets.slice(0, maxTickets);
    const perTicketResults: FixResult["per_ticket"] = [];
    const commits: string[] = [];
    const allModifiedTests = new Set<string>();
    const allScopeViolations: string[] = [];
    let lastVerifyResults: VerifyCommandResult[] = [];

    for (const ticket of selectedTickets) {
      // L2: strictly read-only root-cause diagnosis
      if (options.mode === "L2") {
        const plan = await options.codingAgent.propose({
          mode: "L2",
          ticket,
          repairScope: options.payload.repair_scope,
          writableRepoDir: options.writableRepoDir,
          readonlyRepoDirs,
          attemptNumber: 1
        });

        perTicketResults.push({
          ticket_id: ticket.ticket_id,
          action: plan.cross_repo_issue ? "out_of_scope" : "root_cause_only",
          root_cause: plan.root_cause,
          changed_files: [],
          ...(plan.cross_repo_issue ? { cross_repo_issue: plan.cross_repo_issue } : {})
        });
        continue;
      }

      // L3: scoped fix + verify + ScopeGuard + atomic per-ticket local commit
      let ticketHandled = false;
      let verifyFeedback: string | undefined;
      let latestRootCause = "Unable to isolate root cause";

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const plan = await options.codingAgent.propose({
          mode: "L3",
          ticket,
          repairScope: options.payload.repair_scope,
          writableRepoDir: options.writableRepoDir,
          readonlyRepoDirs,
          verifyFailureFeedback: verifyFeedback,
          attemptNumber: attempt
        });

        latestRootCause = plan.root_cause;

        // Cross-repo readonly root cause or forbidden scope -> zero edits, record out_of_scope
        if (plan.action === "out_of_scope" || plan.cross_repo_issue) {
          perTicketResults.push({
            ticket_id: ticket.ticket_id,
            action: "out_of_scope",
            root_cause: plan.root_cause,
            changed_files: [],
            ...(plan.cross_repo_issue ? { cross_repo_issue: plan.cross_repo_issue } : {})
          });
          ticketHandled = true;
          break;
        }

        if (plan.action === "cannot_fix" || plan.edits.length === 0) {
          perTicketResults.push({
            ticket_id: ticket.ticket_id,
            action: "cannot_fix",
            root_cause: plan.root_cause,
            changed_files: []
          });
          ticketHandled = true;
          break;
        }

        try {
          applyCodeEdits(options.writableRepoDir, plan.edits);
        } catch (editErr) {
          await git.resetHardToHead();
          verifyFeedback = `Patch application error: ${editErr instanceof Error ? editErr.message : String(editErr)}`;
          continue;
        }

        // Run ScopeGuard BEFORE trusting or committing changes
        const changedFiles = await git.getChangedFiles();
        const diffText = await git.getWorkingTreeDiff();
        const scopeReport = evaluateGitDiffScope({
          allowedPaths: options.payload.repair_scope.allowed_paths,
          forbiddenPaths: options.payload.repair_scope.forbidden_paths,
          diffText,
          changedFiles,
          maxChangedLines: options.maxChangedLines,
          allowDependencyChanges: options.allowDependencyChanges
        });

        if (!scopeReport.passed) {
          await git.resetHardToHead();
          allScopeViolations.push(...scopeReport.violations);
          perTicketResults.push({
            ticket_id: ticket.ticket_id,
            action: "out_of_scope",
            root_cause: `${plan.root_cause} (blocked by ScopeGuard: ${scopeReport.violations.join("; ")})`,
            changed_files: []
          });
          ticketHandled = true;
          break;
        }

        // Execute whitelisted verify_commands in Toolbox
        const verifyRes = await options.toolbox.runAllVerify();
        lastVerifyResults = verifyRes;
        const failedCmd = verifyRes.find((v) => v.exit_code !== 0);

        if (failedCmd) {
          await git.resetHardToHead();
          verifyFeedback = `Command "${failedCmd.command}" failed (exit ${failedCmd.exit_code}):\n${failedCmd.stderr.slice(0, 1000)}\n${failedCmd.stdout.slice(0, 1000)}`;
          continue;
        }

        // Verification & ScopeGuard passed -> atomic local commit for this ticket
        for (const testFile of scopeReport.modifiedExistingTests) {
          allModifiedTests.add(testFile);
        }
        const sha = await git.commitTicket({
          ticketId: ticket.ticket_id,
          title: ticket.title,
          runId: options.payload.run_id,
          fingerprint: ticket.fingerprint
        });
        commits.push(sha);

        perTicketResults.push({
          ticket_id: ticket.ticket_id,
          action: "fixed",
          root_cause: plan.root_cause,
          changed_files: changedFiles.map((f) => f.path)
        });
        ticketHandled = true;
        break;
      }

      if (!ticketHandled) {
        await git.resetHardToHead();
        perTicketResults.push({
          ticket_id: ticket.ticket_id,
          action: "cannot_fix",
          root_cause: `${latestRootCause} (exceeded ${maxAttempts} verify attempts)`,
          changed_files: []
        });
      }

      // Immediately halt round on any scope violation (hard circuit breaker)
      if (allScopeViolations.length > 0) {
        break;
      }
    }

    return FixResultSchema.parse({
      schema_version: "1.0",
      run_id: options.payload.run_id,
      round: options.payload.round,
      branch: options.branchName,
      commits,
      per_ticket: perTicketResults,
      verify: lastVerifyResults.map((v) => ({
        command: v.command,
        exit_code: v.exit_code
      })),
      modified_existing_tests: [...allModifiedTests],
      scope_violations: allScopeViolations
    });
  }
}
