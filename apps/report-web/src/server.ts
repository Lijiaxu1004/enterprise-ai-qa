import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { createReadStream, existsSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listRunSummaries,
  loadRunReportBundle,
  resolveSafeArtifactFile
} from "./bundle-loader.js";
import {
  WorkbenchCoordinator,
  WorkbenchReadOnlyError
} from "./workbench-runner.js";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".json": "application/json; charset=utf-8",
  ".har": "application/json; charset=utf-8",
  ".zip": "application/zip",
  ".txt": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8"
};

export interface ReportWebOptions {
  artifactsRoot: string;
  readOnly?: boolean | undefined;
}

export async function buildReportWebServer(
  options: ReportWebOptions
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const workbench = new WorkbenchCoordinator(options.artifactsRoot, {
    readOnly: options.readOnly
  });

  app.get("/health", async () => ({ status: "ok", service: "report-web" }));

  app.get("/favicon.ico", async (_req, reply) => reply.code(204).send());

  app.get("/api/workbench/capabilities", async () => workbench.getCapabilities());

  app.get("/api/workbench/jobs", async () => ({ jobs: workbench.listJobs() }));

  app.get<{ Params: { jobId: string } }>("/api/workbench/jobs/:jobId", async (req, reply) => {
    const job = workbench.getJob(req.params.jobId);
    if (!job) {
      return reply.code(404).send({ error: "Workbench job not found" });
    }
    return reply.send(job);
  });

  app.post<{ Params: { jobId: string } }>(
    "/api/workbench/jobs/:jobId/resume",
    async (req, reply) => {
      try {
        const job = workbench.resumeJob(req.params.jobId, req.body);
        return reply.send(job);
      } catch (err) {
        if (err instanceof WorkbenchReadOnlyError) {
          return reply.code(403).send({ error: err.message });
        }
        const msg = err instanceof Error ? err.message : "Failed to resume job";
        const status = msg.includes("not found") ? 404 : 400;
        return reply.code(status).send({ error: msg });
      }
    }
  );

  app.post("/api/workbench/runs", async (req, reply) => {
    try {
      const job = workbench.startRun(req.body);
      return reply.code(202).send(job);
    } catch (err) {
      if (err instanceof WorkbenchReadOnlyError) {
        return reply.code(403).send({ error: err.message });
      }
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid workbench run request"
      });
    }
  });

  app.post<{ Params: { runId: string } }>(
    "/api/workbench/runs/:runId/fix",
    async (req, reply) => {
      try {
        const job = workbench.startFixJob(req.params.runId, req.body);
        return reply.code(202).send(job);
      } catch (err) {
        if (err instanceof WorkbenchReadOnlyError) {
          return reply.code(403).send({ error: err.message });
        }
        const msg = err instanceof Error ? err.message : "Invalid workbench fix request";
        const status = msg.includes("not found") ? 404 : 400;
        return reply.code(status).send({ error: msg });
      }
    }
  );

  app.get("/api/runs", async () => {
    return { runs: listRunSummaries(options.artifactsRoot) };
  });

  app.get<{ Params: { runId: string } }>("/api/runs/:runId", async (req, reply) => {
    const bundle = loadRunReportBundle(options.artifactsRoot, req.params.runId);
    if (!bundle) {
      return reply.code(404).send({ error: "Run report not found" });
    }
    return reply.send(bundle);
  });

  app.get<{ Params: { runId: string; "*": string } }>(
    "/artifacts/:runId/*",
    async (req, reply) => {
      const relPath = req.params["*"] ?? "";
      const absFile = resolveSafeArtifactFile(
        options.artifactsRoot,
        req.params.runId,
        relPath
      );
      if (!absFile) {
        return reply.code(404).send({ error: "Artifact not found or path blocked" });
      }
      const mime = MIME_BY_EXT[extname(absFile).toLowerCase()] ?? "application/octet-stream";
      reply.header("content-type", mime);
      return reply.send(createReadStream(absFile));
    }
  );

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidatePublicDirs = [
    resolve(currentDir, "public"),
    resolve(currentDir, "../dist/public")
  ];
  const publicDir = candidatePublicDirs.find((d) => existsSync(d));

  if (publicDir) {
    await app.register(fastifyStatic, { root: publicDir, prefix: "/" });
    app.setNotFoundHandler(async (req, reply) => {
      const pathname = req.url.split("?")[0] ?? "/";
      if (
        pathname === "/" ||
        pathname === "/workbench" ||
        /^\/runs\/[a-zA-Z0-9._-]+$/.test(pathname)
      ) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not found" });
    });
  }

  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env["PORT"] ?? 8080);
  const artifactsRoot = process.env["ARTIFACTS_ROOT"] ?? resolve(process.cwd(), "artifacts");
  buildReportWebServer({ artifactsRoot })
    .then((app) => app.listen({ host: "0.0.0.0", port }))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
