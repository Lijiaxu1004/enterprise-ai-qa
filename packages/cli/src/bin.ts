#!/usr/bin/env node
import type { RunMode } from "@ai-qa/contracts";
import {
  getBoolFlag,
  getMultiFlag,
  getStringFlag,
  parseCliArgs,
  renderHelpText
} from "./args.js";
import { runDoctorCommand } from "./commands/doctor.js";
import { runFixCommand } from "./commands/fix.js";
import { runInitCommand } from "./commands/init.js";
import { runListCommand, runReportCommand } from "./commands/report.js";
import { runAutonomousQaCommand } from "./commands/run.js";

export async function executeCli(argv: string[]): Promise<number> {
  const parsed = parseCliArgs(argv);

  if (getBoolFlag(parsed.flags, "version") || getBoolFlag(parsed.flags, "v")) {
    console.log("@ai-qa/cli v2.2.0");
    return 0;
  }

  if (parsed.command === "help") {
    console.log(renderHelpText());
    return 0;
  }

  if (parsed.command === "doctor") {
    const res = await runDoctorCommand({
      artifactsDir: getStringFlag(parsed.flags, "artifacts"),
      ping: getBoolFlag(parsed.flags, "ping"),
      json: getBoolFlag(parsed.flags, "json")
    });
    return res.exitCode;
  }

  if (parsed.command === "init") {
    const rawMode = getStringFlag(parsed.flags, "mode")?.toUpperCase();
    const mode: RunMode =
      rawMode === "L2" || rawMode === "L3" ? rawMode : "L1";
    const res = runInitCommand({
      targetDir: parsed.positionals[0],
      projectName: getStringFlag(parsed.flags, "name"),
      baseUrl: getStringFlag(parsed.flags, "url"),
      mode,
      force: getBoolFlag(parsed.flags, "force")
    });
    return res.exitCode;
  }

  if (parsed.command === "list") {
    const res = runListCommand({
      artifactsDir: getStringFlag(parsed.flags, "artifacts"),
      json: getBoolFlag(parsed.flags, "json")
    });
    return res.exitCode;
  }

  if (parsed.command === "report") {
    const portStr = getStringFlag(parsed.flags, "port");
    const rep = await runReportCommand({
      runId: parsed.positionals[0],
      artifactsDir: getStringFlag(parsed.flags, "artifacts"),
      port: portStr ? Number(portStr) : 8080,
      autoOpen: !getBoolFlag(parsed.flags, "no-open")
    });
    await new Promise<void>((resolveStop) => {
      const stop = () => {
        void rep.close().finally(() => resolveStop());
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return rep.exitCode;
  }

  if (parsed.command === "fix") {
    const repoDir = parsed.positionals[0];
    if (!repoDir) {
      console.error("Error: Missing repository directory. Usage: ai-qa fix <repo-dir> [options]");
      return 1;
    }

    const rawMode = getStringFlag(parsed.flags, "mode")?.toUpperCase();
    const mode: "L2" | "L3" = rawMode === "L2" ? "L2" : "L3";
    const maxTicketsStr = getStringFlag(parsed.flags, "max-tickets");
    const maxAttemptsStr = getStringFlag(parsed.flags, "max-attempts");
    const budgetStr = getStringFlag(parsed.flags, "budget");
    const portStr = getStringFlag(parsed.flags, "port");
    const openReport = getBoolFlag(parsed.flags, "open");

    const res = await runFixCommand({
      repoDir,
      runId: getStringFlag(parsed.flags, "run"),
      mode,
      branchName: getStringFlag(parsed.flags, "branch"),
      artifactsDir: getStringFlag(parsed.flags, "artifacts"),
      maxTicketsPerRound: maxTicketsStr ? Number(maxTicketsStr) : undefined,
      maxAttemptsPerTicket: maxAttemptsStr ? Number(maxAttemptsStr) : undefined,
      includeP2: getBoolFlag(parsed.flags, "include-p2"),
      budgetUsd: budgetStr ? Number(budgetStr) : undefined,
      allowPaths: getMultiFlag(parsed.flags, "allow-path"),
      forbidPaths: getMultiFlag(parsed.flags, "forbid-path"),
      verifyCommands: getMultiFlag(parsed.flags, "verify"),
      allowDirty: getBoolFlag(parsed.flags, "allow-dirty"),
      legacySingleShot: getBoolFlag(parsed.flags, "legacy-single-shot"),
      reverify: getBoolFlag(parsed.flags, "reverify"),
      reverifyUrl: getStringFlag(parsed.flags, "reverify-url"),
      mock: getBoolFlag(parsed.flags, "mock"),
      json: getBoolFlag(parsed.flags, "json"),
      openReport,
      reportPort: portStr ? Number(portStr) : undefined
    });

    if (openReport && res.reportServerClose) {
      await new Promise<void>((resolveStop) => {
        const stop = () => {
          void res.reportServerClose!().finally(() => resolveStop());
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    }

    return res.exitCode;
  }

  // command === "run"
  const url = parsed.positionals[0];
  if (!url) {
    console.error("Error: Missing target URL. Usage: ai-qa run <url> [options]");
    return 1;
  }

  const targetFlag = getStringFlag(parsed.flags, "target");
  const target: "web" | "h5" = targetFlag === "h5" ? "h5" : "web";
  const personasRaw = getStringFlag(parsed.flags, "personas");
  const personas = personasRaw
    ? personasRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

  const passEnv = getStringFlag(parsed.flags, "pass-env");
  const password =
    getStringFlag(parsed.flags, "pass") ??
    (passEnv ? process.env[passEnv] : undefined);

  const maxStepsStr = getStringFlag(parsed.flags, "max-steps");
  const budgetStr = getStringFlag(parsed.flags, "budget");
  const portStr = getStringFlag(parsed.flags, "port");
  const openReport = getBoolFlag(parsed.flags, "open");
  const visionFlag = getBoolFlag(parsed.flags, "no-vision")
    ? false
    : getBoolFlag(parsed.flags, "vision")
      ? true
      : undefined;

  const res = await runAutonomousQaCommand({
    url,
    target,
    personas,
    focusGoals: getMultiFlag(parsed.flags, "focus"),
    username: getStringFlag(parsed.flags, "user"),
    password,
    maxSteps: maxStepsStr ? Number(maxStepsStr) : undefined,
    budgetUsd: budgetStr ? Number(budgetStr) : undefined,
    allowHosts: getMultiFlag(parsed.flags, "allow-host"),
    artifactsDir: getStringFlag(parsed.flags, "artifacts"),
    mock: getBoolFlag(parsed.flags, "mock"),
    json: getBoolFlag(parsed.flags, "json"),
    openReport,
    vision: visionFlag,
    reportPort: portStr ? Number(portStr) : undefined
  });

  if (openReport && res.reportServerClose) {
    await new Promise<void>((resolveStop) => {
      const stop = () => {
        void res.reportServerClose!().finally(() => resolveStop());
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }

  return res.exitCode;
}

const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("bin.js") || process.argv[1].endsWith("bin.ts"));

if (isMain) {
  executeCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`[ai-qa] Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
