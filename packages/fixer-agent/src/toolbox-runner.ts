import { exec } from "node:child_process";
import { promisify } from "node:util";
import type { ContainerExecutor } from "@ai-qa/sandbox-manager";

const execAsync = promisify(exec);

export class UnauthorizedVerifyCommandError extends Error {
  constructor(command: string) {
    super(`Verify command "${command}" is not declared in ai-qa.yaml repair.verify_commands whitelist`);
    this.name = "UnauthorizedVerifyCommandError";
  }
}

export interface VerifyCommandResult {
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
}

export interface ToolboxRunner {
  listAllowedCommands(): string[];
  runVerify(command: string): Promise<VerifyCommandResult>;
  runAllVerify(): Promise<VerifyCommandResult[]>;
}

/**
 * 本地受限工具箱（用于开发与 M3 隔离临时目录单测验证）：仅允许执行白名单命令。
 */
export class LocalScopedToolboxRunner implements ToolboxRunner {
  private readonly allowedSet: Set<string>;

  constructor(
    private readonly workdir: string,
    private readonly verifyCommands: string[],
    private readonly timeoutMs = 120_000
  ) {
    this.allowedSet = new Set(verifyCommands);
  }

  listAllowedCommands(): string[] {
    return [...this.verifyCommands];
  }

  async runVerify(command: string): Promise<VerifyCommandResult> {
    if (!this.allowedSet.has(command)) {
      throw new UnauthorizedVerifyCommandError(command);
    }

    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd: this.workdir,
        timeout: this.timeoutMs,
        maxBuffer: 10 * 1024 * 1024
      });
      return { command, exit_code: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        command,
        exit_code: typeof e.code === "number" ? e.code : 1,
        stdout: e.stdout ?? "",
        stderr: e.stderr ?? e.message ?? "Verify command failed"
      };
    }
  }

  async runAllVerify(): Promise<VerifyCommandResult[]> {
    const results: VerifyCommandResult[] = [];
    for (const cmd of this.verifyCommands) {
      const res = await this.runVerify(cmd);
      results.push(res);
      if (res.exit_code !== 0) {
        break;
      }
    }
    return results;
  }
}

/**
 * 生产无网 Docker Toolbox 执行器：在项目自有镜像内（--network none）仅执行白名单命令。
 */
export class DockerToolboxRunner implements ToolboxRunner {
  private readonly allowedSet: Set<string>;

  constructor(
    private readonly executor: ContainerExecutor,
    private readonly options: {
      projectDir: string;
      composeProjectName: string;
      composeFilePath: string;
      toolboxService: string;
      workdir: string;
      verifyCommands: string[];
    }
  ) {
    this.allowedSet = new Set(options.verifyCommands);
  }

  listAllowedCommands(): string[] {
    return [...this.options.verifyCommands];
  }

  async runVerify(command: string): Promise<VerifyCommandResult> {
    if (!this.allowedSet.has(command)) {
      throw new UnauthorizedVerifyCommandError(command);
    }

    const res = await this.executor.runCommand(
      "docker",
      [
        "compose",
        "-p",
        this.options.composeProjectName,
        "-f",
        this.options.composeFilePath,
        "run",
        "--rm",
        "--no-deps",
        "-T",
        "-w",
        this.options.workdir,
        this.options.toolboxService,
        "sh",
        "-c",
        command
      ],
      { cwd: this.options.projectDir }
    );

    return {
      command,
      exit_code: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr
    };
  }

  async runAllVerify(): Promise<VerifyCommandResult[]> {
    const results: VerifyCommandResult[] = [];
    for (const cmd of this.options.verifyCommands) {
      const res = await this.runVerify(cmd);
      results.push(res);
      if (res.exit_code !== 0) break;
    }
    return results;
  }
}
