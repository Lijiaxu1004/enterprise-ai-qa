import type { ContainerExecutor } from "./executor.js";

export interface JanitorSweepOptions {
  activeRunIds: ReadonlySet<string>;
  maxAgeMs?: number | undefined;
  nowMs?: number | undefined;
}

export interface JanitorSweepReport {
  removedContainers: string[];
  removedNetworks: string[];
  keptActiveContainers: string[];
}

interface DockerResourceLine {
  id: string;
  runId: string;
  createdAtMs: number | null;
}

function parseLabeledLines(stdout: string): DockerResourceLine[] {
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [id = "", runId = "", createdIso = ""] = line.split("|");
      const parsedTime = createdIso ? Date.parse(createdIso) : Number.NaN;
      return {
        id: id.trim(),
        runId: runId.trim(),
        createdAtMs: Number.isNaN(parsedTime) ? null : parsedTime
      };
    })
    .filter((r) => r.id.length > 0);
}

/**
 * 子规格 04 第 2.5 节：定时清理带 ai-qa.managed=true 标签的孤立或超时容器与网络。
 */
export class SandboxJanitor {
  constructor(private readonly executor: ContainerExecutor) {}

  async sweep(options: JanitorSweepOptions): Promise<JanitorSweepReport> {
    const maxAgeMs = options.maxAgeMs ?? 3 * 60 * 60 * 1000;
    const nowMs = options.nowMs ?? Date.now();

    const removedContainers: string[] = [];
    const keptActiveContainers: string[] = [];
    const removedNetworks: string[] = [];

    const psRes = await this.executor.runCommand("docker", [
      "ps",
      "-a",
      "--filter",
      "label=ai-qa.managed=true",
      "--format",
      '{{.ID}}|{{.Label "ai-qa.run"}}|{{.Label "ai-qa.created_at"}}'
    ]);

    if (psRes.exitCode === 0) {
      const containers = parseLabeledLines(psRes.stdout);
      for (const c of containers) {
        const isExpired =
          c.createdAtMs !== null && nowMs - c.createdAtMs > maxAgeMs;
        const isOrphan = !options.activeRunIds.has(c.runId);
        if (isOrphan || isExpired) {
          const rmRes = await this.executor.runCommand("docker", [
            "rm",
            "-f",
            "-v",
            c.id
          ]);
          if (rmRes.exitCode === 0) {
            removedContainers.push(c.id);
          }
        } else {
          keptActiveContainers.push(c.id);
        }
      }
    }

    const netRes = await this.executor.runCommand("docker", [
      "network",
      "ls",
      "--filter",
      "label=ai-qa.managed=true",
      "--format",
      '{{.ID}}|{{.Label "ai-qa.run"}}|'
    ]);

    if (netRes.exitCode === 0) {
      const networks = parseLabeledLines(netRes.stdout);
      for (const net of networks) {
        if (!options.activeRunIds.has(net.runId)) {
          const rmNet = await this.executor.runCommand("docker", [
            "network",
            "rm",
            net.id
          ]);
          if (rmNet.exitCode === 0) {
            removedNetworks.push(net.id);
          }
        }
      }
    }

    return {
      removedContainers,
      removedNetworks,
      keptActiveContainers
    };
  }
}
