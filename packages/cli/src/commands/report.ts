import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { buildReportWebServer, listRunSummaries } from "@ai-qa/report-web";

export function openUrlInSystemBrowser(url: string): void {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // Non-fatal in headless environments
  }
}

export function runListCommand(options: {
  artifactsDir?: string | undefined;
  json?: boolean | undefined;
} = {}): { exitCode: number; runs: ReturnType<typeof listRunSummaries> } {
  const artifactsRoot = resolve(process.cwd(), options.artifactsDir ?? "artifacts");
  const runs = listRunSummaries(artifactsRoot);

  if (options.json) {
    console.log(JSON.stringify({ artifactsRoot, runs }, null, 2));
    return { exitCode: 0, runs };
  }

  if (runs.length === 0) {
    console.log(`\nNo runs found under ${artifactsRoot}/runs`);
    console.log(`Run \`ai-qa run <url>\` to execute your first autonomous L1 test.\n`);
    return { exitCode: 0, runs };
  }

  console.log(`\nSaved AI QA Runs (${artifactsRoot}):\n`);
  console.log(
    `  ${"RUN ID".padEnd(32)} ${"MODE".padEnd(6)} ${"SCORE".padEnd(8)} ${"VERDICT".padEnd(13)} ${"COST".padEnd(9)} TARGET`
  );
  console.log(`  ${"-".repeat(94)}`);
  for (const r of runs) {
    const scoreStr = r.readinessScore !== null ? String(r.readinessScore) : "—";
    const verdictStr = r.verdict ?? r.state;
    const costStr = `$${r.spentUsd.toFixed(4)}`;
    console.log(
      `  ${r.runId.padEnd(32)} ${r.mode.padEnd(6)} ${scoreStr.padEnd(8)} ${verdictStr.padEnd(13)} ${costStr.padEnd(9)} ${r.repo}`
    );
  }
  console.log(`\nView latest report:\n  ai-qa report ${runs[0]!.runId}\n`);
  return { exitCode: 0, runs };
}

export async function runReportCommand(options: {
  runId?: string | undefined;
  artifactsDir?: string | undefined;
  port?: number | undefined;
  autoOpen?: boolean | undefined;
} = {}): Promise<{ exitCode: number; url: string; close: () => Promise<void> }> {
  const artifactsRoot = resolve(process.cwd(), options.artifactsDir ?? "artifacts");
  const runs = listRunSummaries(artifactsRoot);
  const targetRunId = options.runId ?? runs[0]?.runId;
  const port = options.port ?? 8080;

  const app = await buildReportWebServer({ artifactsRoot });
  const address = await app.listen({ host: "127.0.0.1", port });
  const actualPort = new URL(address).port || String(port);
  const url = targetRunId
    ? `http://127.0.0.1:${actualPort}/runs/${encodeURIComponent(targetRunId)}`
    : `http://127.0.0.1:${actualPort}/`;

  console.log(`\nAI QA Report Viewer running at: ${url}`);
  console.log(`Artifacts root: ${artifactsRoot}`);
  console.log(`Press Ctrl+C to stop.\n`);

  if (options.autoOpen !== false) {
    openUrlInSystemBrowser(url);
  }

  return {
    exitCode: 0,
    url,
    close: async () => {
      await app.close();
    }
  };
}
