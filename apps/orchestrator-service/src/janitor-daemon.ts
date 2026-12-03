import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DockerCliExecutor, SandboxJanitor } from "@ai-qa/sandbox-manager";
import { ReportArtifactWriter } from "./artifact-writer.js";
import { createPlatformPool, RunStateRepository } from "./state-store.js";

export async function runJanitorSweepCycle(options: {
  janitor: SandboxJanitor;
  stateRepo: RunStateRepository;
  artifactWriter: ReportArtifactWriter;
  maxContainerAgeHours: number;
  retentionDays: number;
}) {
  const activeRunIds = await options.stateRepo.listActiveRunIds();
  const dockerReport = await options.janitor.sweep({
    activeRunIds,
    maxAgeMs: options.maxContainerAgeHours * 60 * 60 * 1000
  });
  const purgedRuns = options.artifactWriter.purgeExpiredRuns(
    options.retentionDays * 24 * 60 * 60 * 1000,
    Date.now(),
    activeRunIds
  );
  return {
    activeCount: activeRunIds.size,
    removedContainers: dockerReport.removedContainers,
    removedNetworks: dockerReport.removedNetworks,
    purgedArtifactRuns: purgedRuns
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sweepMinutes = Number(process.env["SWEEP_INTERVAL_MINUTES"] ?? 15);
  const maxAgeHours = Number(process.env["MAX_CONTAINER_AGE_HOURS"] ?? 3);
  const retentionDays = Number(process.env["ARTIFACT_RETENTION_DAYS"] ?? 30);
  const artifactsRoot = process.env["ARTIFACTS_ROOT"] ?? resolve(process.cwd(), "artifacts");
  const runOnce = process.argv.includes("--once");

  const pool = createPlatformPool();
  const stateRepo = new RunStateRepository(pool);
  const janitor = new SandboxJanitor(new DockerCliExecutor());
  const artifactWriter = new ReportArtifactWriter(artifactsRoot);

  const executeOnce = async () => {
    await stateRepo.initSchema();
    const res = await runJanitorSweepCycle({
      janitor,
      stateRepo,
      artifactWriter,
      maxContainerAgeHours: maxAgeHours,
      retentionDays
    });
    console.log(`[ai-qa janitor] sweep finished:`, JSON.stringify(res));
  };

  if (runOnce) {
    executeOnce()
      .then(() => pool.end())
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  } else {
    void executeOnce();
    const timer = setInterval(() => {
      void executeOnce();
    }, sweepMinutes * 60 * 1000);
    process.on("SIGTERM", () => {
      clearInterval(timer);
      void pool.end().finally(() => process.exit(0));
    });
  }
}
