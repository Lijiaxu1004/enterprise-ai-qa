import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ExecCommandOptions {
  cwd?: string | undefined;
  env?: Record<string, string> | undefined;
  timeoutMs?: number | undefined;
}

export interface ContainerExecutor {
  runCommand(
    binary: string,
    args: string[],
    options?: ExecCommandOptions
  ): Promise<ExecCommandResult>;

  checkHttpHealth(url: string, timeoutMs: number): Promise<boolean>;
}

export class DockerCliExecutor implements ContainerExecutor {
  private readonly dockerHost?: string | undefined;

  constructor(options: { dockerHost?: string | undefined } = {}) {
    this.dockerHost = options.dockerHost ?? process.env["DOCKER_HOST"];
  }

  async runCommand(
    binary: string,
    args: string[],
    options: ExecCommandOptions = {}
  ): Promise<ExecCommandResult> {
    const mergedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(this.dockerHost ? { DOCKER_HOST: this.dockerHost } : {}),
      ...(options.env ?? {})
    };

    try {
      const { stdout, stderr } = await execFileAsync(binary, args, {
        cwd: options.cwd,
        env: mergedEnv,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 10 * 1024 * 1024
      });
      return { exitCode: 0, stdout, stderr };
    } catch (err) {
      const e = err as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      return {
        exitCode: typeof e.code === "number" ? e.code : 1,
        stdout: e.stdout ?? "",
        stderr: e.stderr ?? e.message ?? "Command execution failed"
      };
    }
  }

  async checkHttpHealth(url: string, timeoutMs: number): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      return resp.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
