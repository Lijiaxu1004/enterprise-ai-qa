import Fastify, { type FastifyInstance } from "fastify";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RunStateSchema } from "@ai-qa/contracts";
import { CalibrationTracker } from "@ai-qa/denoise-pipeline";
import {
  type GitHubApiClient,
  GitHubEventRouter,
  GitHubRestClient,
  InMemoryGitHubClient,
  RunnerForwardEventSchema
} from "@ai-qa/github-bridge";
import { ReportArtifactWriter } from "./artifact-writer.js";
import {
  type DiskUsageProbe,
  RunQueueCoordinator
} from "./queue-coordinator.js";
import {
  createPlatformPool,
  type PlatformSqlPool,
  RunStateRepository
} from "./state-store.js";

export interface OrchestratorServiceOptions {
  runnerSecret: string;
  artifactsRoot: string;
  reportBaseUrl: string;
  pool?: PlatformSqlPool | undefined;
  githubClient?: GitHubApiClient | undefined;
  maxConcurrency?: number | undefined;
  diskHighWatermark?: number | undefined;
  retentionDays?: number | undefined;
  diskProbe?: DiskUsageProbe | undefined;
  onExecuteQueuedRun?: ((runId: string) => Promise<void>) | undefined;
}

export async function buildOrchestratorService(
  options: OrchestratorServiceOptions
): Promise<{
  app: FastifyInstance;
  pool: PlatformSqlPool;
  stateRepo: RunStateRepository;
  artifactWriter: ReportArtifactWriter;
  queue: RunQueueCoordinator;
  router: GitHubEventRouter;
  recoveredRunIds: string[];
}> {
  const pool = options.pool ?? createPlatformPool();
  const stateRepo = new RunStateRepository(pool);
  await stateRepo.initSchema();

  // Crash recovery on startup
  const recoveredRunIds = await stateRepo.recoverInterruptedRuns();

  const artifactWriter = new ReportArtifactWriter(options.artifactsRoot);
  const queue = new RunQueueCoordinator(artifactWriter, {
    maxConcurrency: options.maxConcurrency,
    diskHighWatermark: options.diskHighWatermark,
    retentionDays: options.retentionDays,
    diskProbe: options.diskProbe
  });

  const github: GitHubApiClient =
    options.githubClient ??
    (process.env["GITHUB_BOT_TOKEN"]
      ? new GitHubRestClient({ token: process.env["GITHUB_BOT_TOKEN"] })
      : new InMemoryGitHubClient());

  const calibration = new CalibrationTracker();

  const router = new GitHubEventRouter(
    github,
    {
      onStartRun: async (req) => {
        const initialState = RunStateSchema.parse({
          schema_version: "1.0",
          run_id: req.runId,
          trigger: {
            source: req.source,
            repo: req.repo,
            pr_number: req.prNumber,
            head_sha: req.headSha,
            actor: req.actor
          },
          mode: req.mode,
          state: "Queued",
          current_round: 0,
          personas:
            req.personas && req.personas.length > 0
              ? req.personas
              : ["impatient-mobile-user", "novice-user", "picky-pm"],
          targets: ["pc-web"],
          budget: { limit_usd: 15, spent_usd: 0 },
          circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
          outputs: {
            report_url: `${options.reportBaseUrl.replace(/\/$/, "")}/runs/${req.runId}`,
            issues: [],
            draft_pr: null
          }
        });

        await stateRepo.upsertRunState(initialState);
        artifactWriter.writeRunBundle({ runState: initialState, findings: [] });

        queue.enqueue({
          runId: req.runId,
          priority: req.source === "schedule" ? "low" : "high",
          execute: async () => {
            if (options.onExecuteQueuedRun) {
              await options.onExecuteQueuedRun(req.runId);
            }
          }
        });
      },
      onResumeRun: async (req) => {
        queue.enqueue({
          runId: req.runId,
          priority: "high",
          execute: async () => {
            if (options.onExecuteQueuedRun) {
              await options.onExecuteQueuedRun(req.runId);
            }
          }
        });
      },
      onCancelRun: async (runId, reason) => {
        queue.cancel(runId);
        const existing = await stateRepo.getRunState(runId);
        if (existing) {
          existing.state = reason === "superseded" ? "Superseded" : "Suspended";
          await stateRepo.upsertRunState(existing);
          const findings = await stateRepo.getFindings(runId);
          artifactWriter.writeRunBundle({ runState: existing, findings });
        }
      }
    },
    {
      reportBaseUrl: options.reportBaseUrl,
      calibrationTracker: calibration
    }
  );

  const app = Fastify({ logger: false });

  app.get("/health", async () => ({
    status: "ok",
    service: "orchestrator-service",
    recoveredRunsOnBoot: recoveredRunIds.length
  }));

  app.get("/admin/status", async () => ({
    recoveredRunIds,
    queue: queue.snapshot()
  }));

  app.post("/internal/github/events", async (req, reply) => {
    const secret = req.headers["x-runner-secret"];
    if (typeof secret !== "string" || secret !== options.runnerSecret) {
      return reply.code(403).send({ error: "Invalid runner secret" });
    }
    const parsed = RunnerForwardEventSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid event payload", details: parsed.error.issues });
    }
    const result = await router.handleEvent(parsed.data);
    return reply.code(result.accepted ? 202 : 200).send(result);
  });

  return {
    app,
    pool,
    stateRepo,
    artifactWriter,
    queue,
    router,
    recoveredRunIds
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env["PORT"] ?? 4200);
  const runnerSecret = process.env["AI_QA_RUNNER_SECRET"] ?? "dev-runner-secret";
  const artifactsRoot = process.env["ARTIFACTS_ROOT"] ?? resolve(process.cwd(), "artifacts");
  const reportBaseUrl = process.env["REPORT_BASE_URL"] ?? "http://localhost:8080";

  buildOrchestratorService({
    runnerSecret,
    artifactsRoot,
    reportBaseUrl,
    maxConcurrency: Number(process.env["MAX_CONCURRENT_RUNS"] ?? 3)
  })
    .then(async ({ app, pool }) => {
      const shutdown = async () => {
        await app.close().catch(() => undefined);
        await pool.end().catch(() => undefined);
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
      await app.listen({ host: "0.0.0.0", port });
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
