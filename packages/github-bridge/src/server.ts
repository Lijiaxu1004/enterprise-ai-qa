import Fastify, { type FastifyInstance } from "fastify";
import {
  type GitHubEventRouter,
  RunnerForwardEventSchema
} from "./event-router.js";

export function buildGitHubBridgeServer(options: {
  runnerSecret: string;
  router: GitHubEventRouter;
}): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/health", async () => ({ status: "ok", service: "github-bridge" }));

  app.post("/internal/github/events", async (req, reply) => {
    const secret = req.headers["x-runner-secret"];
    if (typeof secret !== "string" || secret !== options.runnerSecret) {
      return reply.code(403).send({ error: "Invalid runner secret" });
    }

    const parsed = RunnerForwardEventSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid event payload", details: parsed.error.issues });
    }

    const result = await options.router.handleEvent(parsed.data);
    return reply.code(result.accepted ? 202 : 200).send(result);
  });

  return app;
}
