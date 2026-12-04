import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAiQaYaml, parseGuardrailsMarkdown } from "@ai-qa/contracts";
import {
  getBoolFlag,
  getMultiFlag,
  getStringFlag,
  parseCliArgs,
  runAutonomousQaCommand,
  runDoctorCommand,
  runInitCommand,
  runListCommand,
  runReportCommand
} from "../src/index.js";

describe("@ai-qa/cli", () => {
  it("parses commands, shorthand URL, repeatable flags, and boolean switches", () => {
    const parsed = parseCliArgs([
      "run",
      "https://staging.example.com",
      "--target",
      "h5",
      "--personas=pm,mobile",
      "--focus",
      "Checkout",
      "--focus=AI Assistant",
      "--open",
      "--mock"
    ]);
    expect(parsed.command).toBe("run");
    expect(parsed.positionals).toEqual(["https://staging.example.com"]);
    expect(getStringFlag(parsed.flags, "target")).toBe("h5");
    expect(getStringFlag(parsed.flags, "personas")).toBe("pm,mobile");
    expect(getMultiFlag(parsed.flags, "focus")).toEqual(["Checkout", "AI Assistant"]);
    expect(getBoolFlag(parsed.flags, "open")).toBe(true);
    expect(getBoolFlag(parsed.flags, "mock")).toBe(true);

    const shorthand = parseCliArgs(["http://localhost:3000", "--json"]);
    expect(shorthand.command).toBe("run");
    expect(shorthand.positionals).toEqual(["http://localhost:3000"]);
    expect(getBoolFlag(shorthand.flags, "json")).toBe(true);
  });

  it("scaffolds schema-valid ai-qa.yaml and guardrails.md via init and respects --force", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aiqa-cli-init-"));
    try {
      const first = runInitCommand({
        targetDir: tmpDir,
        projectName: "demo-shop",
        baseUrl: "http://localhost:4000",
        mode: "L2"
      });
      expect(first.exitCode).toBe(0);
      expect(first.createdFiles).toHaveLength(2);

      const cfg = parseAiQaYaml(readFileSync(join(tmpDir, "ai-qa.yaml"), "utf8"));
      expect(cfg.project.name).toBe("demo-shop");
      expect(cfg.project.default_mode).toBe("L2");
      expect(cfg.targets[0]?.base_url).toBe("http://localhost:4000");

      const gr = parseGuardrailsMarkdown(
        readFileSync(join(tmpDir, ".ai-qa/guardrails.md"), "utf8")
      );
      expect(gr).toHaveLength(1);

      // Re-running without --force skips existing files
      const second = runInitCommand({ targetDir: tmpDir });
      expect(second.createdFiles).toHaveLength(0);
      expect(second.skippedFiles).toHaveLength(2);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs doctor checks and executes a real headless browser L1 run -> list -> report-web end-to-end", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aiqa-cli-e2e-"));
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>CLI Test App</title></head><body><h1>Welcome Demo</h1><button>Explore</button></body></html>`);
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const port = (server.address() as { port: number }).port;

    try {
      const doc = await runDoctorCommand({ cwd: tmpDir, artifactsDir: join(tmpDir, "artifacts"), json: true });
      expect(doc.report.checks.find((c) => c.name === "Node.js")?.ok).toBe(true);
      expect(doc.report.checks.find((c) => c.name === "Artifacts Dir")?.ok).toBe(true);

      const runRes = await runAutonomousQaCommand({
        url: `http://127.0.0.1:${port}/`,
        target: "web",
        personas: ["pm"],
        focusGoals: ["Verify welcome page"],
        maxSteps: 1,
        mock: true,
        json: true,
        artifactsDir: join(tmpDir, "artifacts")
      });

      expect(runRes.runId).toMatch(/^run_cli_/);
      expect(existsSync(join(runRes.runDir, "run_state.json"))).toBe(true);
      expect(existsSync(runRes.markdownReportPath)).toBe(true);

      const listed = runListCommand({ artifactsDir: join(tmpDir, "artifacts"), json: true });
      expect(listed.runs.some((r) => r.runId === runRes.runId)).toBe(true);

      const rep = await runReportCommand({
        runId: runRes.runId,
        artifactsDir: join(tmpDir, "artifacts"),
        port: 0,
        autoOpen: false
      });
      try {
        const apiRes = await fetch(
          `${new URL(rep.url).origin}/api/runs/${encodeURIComponent(runRes.runId)}`
        );
        expect(apiRes.status).toBe(200);
        const bundle = (await apiRes.json()) as { runState: { run_id: string } };
        expect(bundle.runState.run_id).toBe(runRes.runId);
      } finally {
        await rep.close();
      }
    } finally {
      server.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 45_000);
});
