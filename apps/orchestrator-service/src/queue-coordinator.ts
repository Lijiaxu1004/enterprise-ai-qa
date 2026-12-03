import { statfsSync } from "node:fs";
import type { ReportArtifactWriter } from "./artifact-writer.js";

export type DiskUsageProbe = () => { usedRatio: number; freeBytes: number };

export function createDefaultDiskUsageProbe(targetPath: string): DiskUsageProbe {
  return () => {
    try {
      const stats = statfsSync(targetPath);
      const total = stats.blocks * stats.bsize;
      const avail = stats.bavail * stats.bsize;
      if (total <= 0) return { usedRatio: 0.1, freeBytes: 100 * 1024 * 1024 * 1024 };
      return {
        usedRatio: Number(((total - avail) / total).toFixed(4)),
        freeBytes: avail
      };
    } catch {
      return { usedRatio: 0.1, freeBytes: 100 * 1024 * 1024 * 1024 };
    }
  };
}

export interface QueuedRunJob {
  runId: string;
  priority: "high" | "low";
  enqueuedAtMs: number;
  execute: () => Promise<void>;
}

export interface QueueStatusSnapshot {
  runningIds: string[];
  queuedIds: string[];
  maxConcurrency: number;
  diskUsedRatio: number;
  pausedByHighDiskWatermark: boolean;
}

/**
 * 子规格 04 第 3 & 6 节：全局并发控制、手动/PR 高优插队与宿主机 85% 磁盘水位硬护栏。
 */
export class RunQueueCoordinator {
  private readonly queue: QueuedRunJob[] = [];
  private readonly running = new Set<string>();
  private readonly cancelled = new Set<string>();
  private readonly recentErrors: Error[] = [];
  private readonly maxConcurrency: number;
  private readonly diskHighWatermark: number;
  private readonly retentionMs: number;
  private readonly diskProbe: DiskUsageProbe;
  private pausedByDisk = false;

  constructor(
    private readonly artifactWriter: ReportArtifactWriter,
    options: {
      maxConcurrency?: number | undefined;
      diskHighWatermark?: number | undefined;
      retentionDays?: number | undefined;
      diskProbe?: DiskUsageProbe | undefined;
    } = {}
  ) {
    this.maxConcurrency = options.maxConcurrency ?? 3;
    this.diskHighWatermark = options.diskHighWatermark ?? 0.85;
    this.retentionMs = (options.retentionDays ?? 30) * 24 * 60 * 60 * 1000;
    this.diskProbe =
      options.diskProbe ?? createDefaultDiskUsageProbe(artifactWriter.artifactsRoot);
  }

  enqueue(job: Omit<QueuedRunJob, "enqueuedAtMs">): {
    accepted: boolean;
    pausedByDisk: boolean;
  } {
    // Check disk watermark before accepting/dispatching
    let disk = this.diskProbe();
    if (disk.usedRatio >= this.diskHighWatermark) {
      // Attempt emergency purge of expired artifacts first
      this.artifactWriter.purgeExpiredRuns(this.retentionMs, Date.now(), this.running);
      disk = this.diskProbe();
    }

    this.pausedByDisk = disk.usedRatio >= this.diskHighWatermark;

    const fullJob: QueuedRunJob = {
      ...job,
      enqueuedAtMs: Date.now()
    };

    // Insert preserving priority (high before low, FIFO within same priority)
    if (fullJob.priority === "high") {
      const firstLowIdx = this.queue.findIndex((q) => q.priority === "low");
      if (firstLowIdx === -1) {
        this.queue.push(fullJob);
      } else {
        this.queue.splice(firstLowIdx, 0, fullJob);
      }
    } else {
      this.queue.push(fullJob);
    }

    void this.pump();
    return { accepted: true, pausedByDisk: this.pausedByDisk };
  }

  cancel(runId: string): boolean {
    this.cancelled.add(runId);
    const idx = this.queue.findIndex((q) => q.runId === runId);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      return true;
    }
    return this.running.has(runId);
  }

  async drainForTesting(): Promise<void> {
    await this.pump();
    while (this.running.size > 0) {
      await new Promise((r) => setTimeout(r, 10));
      await this.pump();
    }
    if (this.recentErrors.length > 0) {
      const first = this.recentErrors.shift()!;
      this.recentErrors.length = 0;
      throw first;
    }
  }

  snapshot(): QueueStatusSnapshot {
    const disk = this.diskProbe();
    return {
      runningIds: [...this.running],
      queuedIds: this.queue.map((q) => q.runId),
      maxConcurrency: this.maxConcurrency,
      diskUsedRatio: disk.usedRatio,
      pausedByHighDiskWatermark: disk.usedRatio >= this.diskHighWatermark
    };
  }

  private async pump(): Promise<void> {
    while (this.running.size < this.maxConcurrency && this.queue.length > 0) {
      let disk = this.diskProbe();
      if (disk.usedRatio >= this.diskHighWatermark) {
        this.artifactWriter.purgeExpiredRuns(this.retentionMs, Date.now(), this.running);
        disk = this.diskProbe();
        if (disk.usedRatio >= this.diskHighWatermark) {
          this.pausedByDisk = true;
          return;
        }
      }
      this.pausedByDisk = false;

      const next = this.queue.shift();
      if (!next) return;
      if (this.cancelled.has(next.runId)) {
        this.cancelled.delete(next.runId);
        continue;
      }

      this.running.add(next.runId);
      void (async () => {
        try {
          await next.execute();
        } catch (err) {
          this.recentErrors.push(err instanceof Error ? err : new Error(String(err)));
        } finally {
          this.running.delete(next.runId);
          this.cancelled.delete(next.runId);
          void this.pump();
        }
      })();
    }
  }
}
