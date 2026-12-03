import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AiQaConfig } from "@ai-qa/contracts";
import {
  generateSandboxOverrideCompose,
  type GeneratedSandboxOverride
} from "./compose-override.js";
import type { ContainerExecutor } from "./executor.js";

export interface SandboxBootOptions {
  runId: string;
  projectDir: string;
  aiQaConfig: AiQaConfig;
  overrideOutputPath?: string | undefined;
  healthPollIntervalMs?: number | undefined;
}

export interface ActiveSandboxHandle {
  runId: string;
  projectDir: string;
  composeFilePath: string;
  overrideFilePath: string;
  overrideMeta: GeneratedSandboxOverride;
  aiQaConfig: AiQaConfig;
  bootedAt: string;
}

function splitShellArgs(command: string): [string, string[]] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  const [binary, ...rest] = tokens;
  if (!binary) {
    throw new Error(`Cannot parse empty hook command: "${command}"`);
  }
  return [binary, rest];
}

function parseProbeReturnValue(
  rawStdout: string,
  expectedType: "number" | "string" | "boolean" | "json"
): number | string | boolean | unknown {
  const trimmed = rawStdout.trim();
  if (expectedType === "number") {
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      throw new Error(`Probe expected number output, got: "${trimmed}"`);
    }
    return num;
  }
  if (expectedType === "boolean") {
    if (trimmed === "true" || trimmed === "1") return true;
    if (trimmed === "false" || trimmed === "0") return false;
    throw new Error(`Probe expected boolean output, got: "${trimmed}"`);
  }
  if (expectedType === "json") {
    return JSON.parse(trimmed);
  }
  return trimmed;
}

export class SandboxManager {
  private readonly activeSandboxes = new Map<string, ActiveSandboxHandle>();

  constructor(private readonly executor: ContainerExecutor) {}

  async boot(options: SandboxBootOptions): Promise<ActiveSandboxHandle> {
    const composeFilePath = resolve(
      options.projectDir,
      options.aiQaConfig.sandbox.compose_file
    );
    const baseComposeYaml = readFileSync(composeFilePath, "utf8");

    const overrideMeta = generateSandboxOverrideCompose({
      runId: options.runId,
      baseComposeYaml,
      aiQaConfig: options.aiQaConfig
    });

    const overrideFilePath =
      options.overrideOutputPath ??
      resolve(
        options.projectDir,
        `.ai-qa-override-${overrideMeta.projectName}.yml`
      );
    mkdirSync(dirname(overrideFilePath), { recursive: true });
    writeFileSync(overrideFilePath, overrideMeta.overrideYaml, "utf8");

    // 1. Create internal (no-egress) sandbox Docker network
    const netRes = await this.executor.runCommand("docker", [
      "network",
      "create",
      "--internal",
      "--label",
      "ai-qa.managed=true",
      "--label",
      `ai-qa.run=${options.runId}`,
      overrideMeta.sandboxNetworkName
    ]);
    if (netRes.exitCode !== 0) {
      throw new Error(`Failed to create isolated sandbox network: ${netRes.stderr}`);
    }

    // 2. Boot sandbox containers with security override
    const upRes = await this.executor.runCommand(
      "docker",
      [
        "compose",
        "-p",
        overrideMeta.projectName,
        "-f",
        composeFilePath,
        "-f",
        overrideFilePath,
        "up",
        "-d",
        "--build"
      ],
      { cwd: options.projectDir }
    );

    if (upRes.exitCode !== 0) {
      await this.executor.runCommand("docker", [
        "network",
        "rm",
        overrideMeta.sandboxNetworkName
      ]);
      throw new Error(`Sandbox compose up failed: ${upRes.stderr}`);
    }

    // 3. Poll healthcheck URLs until all healthy or timeout
    const deadline = Date.now() + options.aiQaConfig.sandbox.startup_timeout_sec * 1000;
    const pollMs = options.healthPollIntervalMs ?? 500;
    let allHealthy = false;

    while (Date.now() <= deadline) {
      const checks = await Promise.all(
        options.aiQaConfig.sandbox.healthcheck_urls.map((url) =>
          this.executor.checkHttpHealth(url, 3000)
        )
      );
      if (checks.every(Boolean)) {
        allHealthy = true;
        break;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    const handle: ActiveSandboxHandle = {
      runId: options.runId,
      projectDir: options.projectDir,
      composeFilePath,
      overrideFilePath,
      overrideMeta,
      aiQaConfig: options.aiQaConfig,
      bootedAt: new Date().toISOString()
    };
    this.activeSandboxes.set(options.runId, handle);

    if (!allHealthy) {
      await this.teardown(options.runId);
      throw new Error(
        `Sandbox healthcheck timed out after ${options.aiQaConfig.sandbox.startup_timeout_sec}s`
      );
    }

    // 4. Execute before_run seed hook if declared
    if (options.aiQaConfig.sandbox.hooks?.before_run) {
      await this.runScopedHook(handle, options.aiQaConfig.sandbox.hooks.before_run);
    }

    return handle;
  }

  async resetBetweenRounds(runId: string): Promise<void> {
    const handle = this.requireHandle(runId);
    const hook = handle.aiQaConfig.sandbox.hooks?.reset_between_rounds;
    if (!hook) return;
    await this.runScopedHook(handle, hook);
  }

  /**
   * 宿主侧受限执行只读 data_probes：Tester-Bot 仅传入 probeName，无法知晓底层命令或数据库凭证。
   */
  async runDataProbe(runId: string, probeName: string): Promise<unknown> {
    const handle = this.requireHandle(runId);
    const probe = handle.aiQaConfig.data_probes?.[probeName];
    if (!probe) {
      throw new Error(`Undeclared data probe "${probeName}" for project "${handle.aiQaConfig.project.name}"`);
    }
    const stdout = await this.runScopedHook(handle, probe.command);
    return parseProbeReturnValue(stdout, probe.returns);
  }

  async teardown(runId: string): Promise<void> {
    const handle = this.activeSandboxes.get(runId);
    if (!handle) return;

    try {
      await this.executor.runCommand(
        "docker",
        [
          "compose",
          "-p",
          handle.overrideMeta.projectName,
          "-f",
          handle.composeFilePath,
          "-f",
          handle.overrideFilePath,
          "down",
          "-v",
          "--remove-orphans"
        ],
        { cwd: handle.projectDir }
      );
      await this.executor.runCommand("docker", [
        "network",
        "rm",
        handle.overrideMeta.sandboxNetworkName
      ]);
    } finally {
      this.activeSandboxes.delete(runId);
    }
  }

  getActiveRunIds(): string[] {
    return [...this.activeSandboxes.keys()];
  }

  private requireHandle(runId: string): ActiveSandboxHandle {
    const h = this.activeSandboxes.get(runId);
    if (!h) {
      throw new Error(`No active sandbox for runId "${runId}"`);
    }
    return h;
  }

  private async runScopedHook(
    handle: ActiveSandboxHandle,
    rawCommand: string
  ): Promise<string> {
    const [binary, parsedArgs] = splitShellArgs(rawCommand);
    let args = parsedArgs;

    // Rewrite `docker compose` hooks to target the isolated project name (-p aiqa_<run>)
    if (binary === "docker" && args[0] === "compose") {
      args = ["compose", "-p", handle.overrideMeta.projectName, ...args.slice(1)];
    }

    const res = await this.executor.runCommand(binary, args, {
      cwd: handle.projectDir
    });
    if (res.exitCode !== 0) {
      throw new Error(`Scoped sandbox hook failed (${rawCommand}): ${res.stderr}`);
    }
    return res.stdout;
  }
}
