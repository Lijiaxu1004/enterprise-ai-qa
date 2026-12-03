import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ChangedFileEntry } from "./scope-guard.js";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 20 * 1024 * 1024
  });
  return stdout;
}

/**
 * 隔离工作区本地 Git 操作封装：严禁包含 push 或任何远程凭据操作。
 */
export class ScopedLocalGit {
  constructor(private readonly repoDir: string) {}

  async getCurrentBranch(): Promise<string> {
    return (await runGit(this.repoDir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  }

  async checkoutOrCreateBranch(branchName: string): Promise<void> {
    try {
      await runGit(this.repoDir, ["checkout", "-b", branchName]);
    } catch {
      await runGit(this.repoDir, ["checkout", branchName]);
    }
  }

  async getChangedFiles(): Promise<ChangedFileEntry[]> {
    const out = await runGit(this.repoDir, ["status", "--porcelain=v1", "-uall"]);
    const entries: ChangedFileEntry[] = [];
    for (const rawLine of out.split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      const code = rawLine.slice(0, 2);
      const rawPath = rawLine.slice(3).trim();
      const filePath = rawPath.includes(" -> ")
        ? rawPath.split(" -> ")[1]!.trim()
        : rawPath;

      let status: ChangedFileEntry["status"] = "modified";
      if (code.includes("D")) status = "deleted";
      else if (code.includes("A") || code === "??") status = "added";
      else if (code.includes("R")) status = "renamed";

      entries.push({ path: filePath.replace(/^"|"$/g, ""), status });
    }
    return entries;
  }

  async getWorkingTreeDiff(): Promise<string> {
    // Stage untracked files intent-to-add? No, inspect both tracked diff and staged diff cleanly
    return runGit(this.repoDir, ["diff", "HEAD"]);
  }

  async resetHardToHead(): Promise<void> {
    await runGit(this.repoDir, ["reset", "--hard", "HEAD"]);
    await runGit(this.repoDir, ["clean", "-fd"]);
  }

  async commitTicket(input: {
    ticketId: string;
    title: string;
    runId: string;
    fingerprint: string;
  }): Promise<string> {
    await runGit(this.repoDir, ["add", "-A"]);
    const commitMsg = [
      `fix(ai-qa): ${input.ticketId} ${input.title}`,
      "",
      `AI-QA-Run: ${input.runId}`,
      `AI-QA-Fingerprint: ${input.fingerprint}`
    ].join("\n");

    await runGit(this.repoDir, [
      "-c",
      "user.name=AI QA Fixer",
      "-c",
      "user.email=ai-qa-bot@corp.local",
      "commit",
      "-m",
      commitMsg
    ]);
    return (await runGit(this.repoDir, ["rev-parse", "--short", "HEAD"])).trim();
  }
}
