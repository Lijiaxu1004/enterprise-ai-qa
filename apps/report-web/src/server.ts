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
}

export async function buildReportWebServer(
  options: ReportWebOptions
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  app.get("/health", async () => ({ status: "ok", service: "report-web" }));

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
      if (pathname === "/" || /^\/runs\/[a-zA-Z0-9._-]+$/.test(pathname)) {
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
