import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkbenchCoordinator, type WorkbenchJobRecord } from "../apps/report-web/src/workbench-runner.js";

describe("WorkbenchCoordinator job persistence", () => {
  it("persists jobs to disk and restores completed, waiting_human, and interrupted jobs on restart", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aiqa-wb-persist-"));
    try {
      const jobsDir = join(tmpDir, "workbench-jobs");
      mkdirSync(jobsDir, { recursive: true });

      const completedJob: WorkbenchJobRecord = {
        jobId: "job_done_1",
        runId: "run_done_1",
        status: "completed",
        targetUrl: "http://localhost:3000",
        targetMode: "web",
        personas: ["picky-pm"],
        startedAt: "2026-12-23T01:00:00.000Z",
        finishedAt: "2026-12-23T01:01:00.000Z",
        logs: ["[01:01:00] 测试完成"],
        readinessScore: 92,
        verdict: "ready",
        findingsCount: 0,
        spentUsd: 0.01,
        error: null
      };

      const interruptedJob: WorkbenchJobRecord = {
        jobId: "job_run_2",
        runId: "run_run_2",
        status: "running",
        targetUrl: "http://localhost:3001",
        targetMode: "h5",
        personas: ["novice-user"],
        startedAt: "2026-12-23T02:00:00.000Z",
        finishedAt: null,
        logs: ["[02:00:01] 开始探索"],
        readinessScore: null,
        verdict: null,
        findingsCount: null,
        spentUsd: 0,
        error: null
      };

      const waitingJob: WorkbenchJobRecord = {
        jobId: "job_wait_3",
        runId: "run_wait_3",
        status: "waiting_human",
        targetUrl: "http://localhost:3002",
        targetMode: "web",
        personas: ["privilege-prober"],
        startedAt: "2026-12-23T03:00:00.000Z",
        finishedAt: null,
        logs: ["[03:00:02] 等待人工确认"],
        readinessScore: null,
        verdict: null,
        findingsCount: null,
        spentUsd: 0,
        error: null,
        humanCheckpoint: {
          reason: "captcha_detected",
          question: "请完成验证码后继续",
          requestedAt: "2026-12-23T03:00:02.000Z"
        }
      };

      writeFileSync(join(jobsDir, `${completedJob.jobId}.json`), JSON.stringify(completedJob), "utf8");
      writeFileSync(join(jobsDir, `${interruptedJob.jobId}.json`), JSON.stringify(interruptedJob), "utf8");
      writeFileSync(join(jobsDir, `${waitingJob.jobId}.json`), JSON.stringify(waitingJob), "utf8");

      const coordinator = new WorkbenchCoordinator(tmpDir);
      const restored = coordinator.listJobs();
      expect(restored.length).toBe(3);

      const j1 = coordinator.getJob("job_done_1");
      expect(j1?.status).toBe("completed");
      expect(j1?.readinessScore).toBe(92);

      const j2 = coordinator.getJob("job_run_2");
      expect(j2?.status).toBe("failed");
      expect(j2?.error).toContain("重启中断");
      expect(j2?.logs.some((l) => l.includes("系统恢复"))).toBe(true);

      const j3 = coordinator.getJob("job_wait_3");
      expect(j3?.status).toBe("waiting_human");
      expect(j3?.humanCheckpoint?.reason).toBe("captcha_detected");

      expect(existsSync(join(jobsDir, "job_run_2.json"))).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
