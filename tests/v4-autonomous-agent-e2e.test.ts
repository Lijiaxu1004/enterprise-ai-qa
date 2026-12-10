import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Finding, type FixResult, type FixTicketPayload } from "@ai-qa/contracts";
import {
  FixerRunner,
  LocalScopedToolboxRunner,
  ReActCodingAgentAdapter
} from "@ai-qa/fixer-agent";
import { launchHeadlessBrowser } from "@ai-qa/drivers";
import {
  AgentSwarmCoordinator,
  GatewayBudgetExceededError,
  type ModelGatewayClient,
  ProjectMemoryStore,
  ReActAgentLoop,
  ToolPermissionDeniedError,
  ToolRegistry
} from "@ai-qa/persona-engine";
import { buildReportWebServer } from "@ai-qa/report-web";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("V4.0 Autonomous ReAct Agent & Repo-Investigating Fixer E2E", () => {
  it("enforces mode-based tool isolation (L1 cannot see or invoke L2/L3 source tools)", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "browser_observe",
      description: "Observe black-box DOM",
      requiredMode: "L1",
      inputSchema: z.object({}),
      execute: async () => ({ url: "http://localhost:3000" })
    });
    registry.register({
      name: "read_repo_file",
      description: "Read source file",
      requiredMode: "L2",
      inputSchema: z.object({ file: z.string() }),
      execute: async () => ({ content: "secret" })
    });
    registry.register({
      name: "run_whitelisted_verify",
      description: "Run verify command",
      requiredMode: "L3",
      inputSchema: z.object({ command: z.string() }),
      execute: async () => ({ exit_code: 0 })
    });

    expect(registry.describeAllowedTools("L1").map((t) => t.name)).toEqual(["browser_observe"]);
    expect(registry.describeAllowedTools("L2").map((t) => t.name)).toEqual([
      "browser_observe",
      "read_repo_file"
    ]);
    expect(registry.describeAllowedTools("L3").map((t) => t.name)).toEqual([
      "browser_observe",
      "read_repo_file",
      "run_whitelisted_verify"
    ]);

    await expect(
      registry.invoke("L1", "read_repo_file", { file: "src/app.ts" })
    ).rejects.toBeInstanceOf(ToolPermissionDeniedError);
  });

  it("triggers loop_breaker on 3 identical tool calls and propagates HTTP 402 budget exceeded", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "ping",
      description: "Ping",
      requiredMode: "L1",
      inputSchema: z.object({ id: z.number() }),
      execute: async ({ id }) => ({ pong: id })
    });

    const loopGw: ModelGatewayClient = {
      async complete() {
        return {
          text: JSON.stringify({
            thought: "keep calling same tool",
            action: "tool_call",
            tool_name: "ping",
            tool_args: { id: 1 }
          }),
          usage: { inputTokens: 10, outputTokens: 10 },
          costUsd: 0.001,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };

    const loop = new ReActAgentLoop(loopGw);
    const res = await loop.run({
      tier: "fast",
      mode: "L1",
      systemPrompt: "sys",
      initialObjective: "obj",
      registry,
      finalSchema: z.object({ done: z.boolean() }),
      maxIterations: 8
    });
    expect(res.stopReason).toBe("loop_breaker");
    expect(res.trace).toHaveLength(3);

    const budgetGw: ModelGatewayClient = {
      async complete() {
        throw new GatewayBudgetExceededError("run_402", 2.1, 2.0);
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };
    await expect(
      new ReActAgentLoop(budgetGw).run({
        tier: "fast",
        mode: "L1",
        systemPrompt: "sys",
        initialObjective: "obj",
        registry,
        finalSchema: z.object({ done: z.boolean() })
      })
    ).rejects.toBeInstanceOf(GatewayBudgetExceededError);
  });

  it("investigates a 60-file repository via search_repo_code + read_repo_file and commits an L3 fix", async () => {
    const repoDir = createTempDir("v4-react-fix-");
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "qa-bot@example.com"], {
      cwd: repoDir,
      stdio: "pipe"
    });
    execFileSync("git", ["config", "user.name", "AI QA Bot"], {
      cwd: repoDir,
      stdio: "pipe"
    });

    // Create 60 decoy files exceeding single-shot 14KB truncation
    mkdirSync(join(repoDir, "src", "decoys"), { recursive: true });
    for (let i = 0; i < 60; i++) {
      writeFileSync(
        join(repoDir, "src", "decoys", `decoy_${String(i).padStart(2, "0")}.ts`),
        `export const decoy${i} = "${"x".repeat(400)}";\n`,
        "utf8"
      );
    }

    mkdirSync(join(repoDir, "src", "services"), { recursive: true });
    writeFileSync(
      join(repoDir, "src", "services", "discount.mjs"),
      "export function applyDiscount(price) {\n  return price + 10;\n}\n",
      "utf8"
    );
    writeFileSync(
      join(repoDir, "verify.mjs"),
      [
        'import { applyDiscount } from "./src/services/discount.mjs";',
        "if (applyDiscount(100) !== 80) {",
        '  console.error("Expected 80, got", applyDiscount(100));',
        "  process.exit(1);",
        "}",
        'console.log("DISCOUNT_OK");'
      ].join("\n"),
      "utf8"
    );

    execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "chore: initial 60-file repo"], {
      cwd: repoDir,
      stdio: "pipe"
    });

    const observedToolCalls: string[] = [];
    let turn = 0;
    const scriptedGateway: ModelGatewayClient = {
      async complete(req) {
        turn += 1;
        const userJson = JSON.parse(String(req.messages[1]?.content ?? "{}")) as {
          history?: Array<{ tool?: string; observation?: { output?: { content?: string; matches?: Array<{ file: string }> } } }>;
        };
        if (turn === 1) {
          return {
            text: JSON.stringify({
              thought: "Search for applyDiscount across the 60-file repo",
              action: "tool_call",
              tool_name: "search_repo_code",
              tool_args: { query: "applyDiscount" }
            }),
            usage: { inputTokens: 50, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        if (turn === 2) {
          const matchedFile =
            userJson.history?.[0]?.observation?.output?.matches?.find((m) =>
              m.file.includes("discount")
            )?.file ?? "src/services/discount.mjs";
          return {
            text: JSON.stringify({
              thought: `Read ${matchedFile} to inspect implementation`,
              action: "tool_call",
              tool_name: "read_repo_file",
              tool_args: { file: matchedFile, startLine: 1, endLine: 20 }
            }),
            usage: { inputTokens: 60, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        const readContent = userJson.history?.[1]?.observation?.output?.content ?? "";
        expect(readContent).toContain("return price + 10;");
        return {
          text: JSON.stringify({
            thought: "Found root cause in src/services/discount.mjs; submit minimal patch",
            action: "final",
            final_output: {
              action: "fixed",
              root_cause: "applyDiscount added 10 instead of applying 20% discount (price * 0.8).",
              edits: [
                {
                  file: "src/services/discount.mjs",
                  search: "return price + 10;",
                  replace: "return price * 0.8;"
                }
              ]
            }
          }),
          usage: { inputTokens: 80, outputTokens: 40 },
          costUsd: 0.002,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };

    const toolbox = new LocalScopedToolboxRunner(repoDir, ["node verify.mjs"]);
    const agent = new ReActCodingAgentAdapter(scriptedGateway, {
      toolbox,
      onTraceStep: (t) => {
        if (t.toolName) observedToolCalls.push(t.toolName);
      }
    });

    const payload: FixTicketPayload = {
      schema_version: "1.0",
      run_id: "run_v4_test",
      round: 1,
      repair_scope: {
        writable_repo: "sample-shop",
        allowed_paths: ["src/**"],
        forbidden_paths: ["verify.mjs"],
        readonly_repos: []
      },
      tickets: [
        {
          ticket_id: "BUG-001",
          fingerprint: "fp_112233445566",
          severity: "P0",
          category: "wrong_result",
          title: "Discount calculation adds 10 instead of subtracting 20%",
          expected: "applyDiscount(100) === 80",
          actual: "applyDiscount(100) === 110",
          steps: [{ index: 0, action: "navigate", target: "/checkout", value: null }],
          evidence_summary: { screenshots: [], console_errors: [], network: [] },
          location_hint: { route: "/checkout" },
          previous_attempts: []
        }
      ]
    };

    const runner = new FixerRunner();
    const fixResult = await runner.runRound({
      mode: "L3",
      payload,
      writableRepoDir: repoDir,
      branchName: "ai-qa/fix-v4",
      codingAgent: agent,
      toolbox
    });

    expect(observedToolCalls).toEqual(["search_repo_code", "read_repo_file"]);
    expect(fixResult.per_ticket[0]?.action).toBe("fixed");
    expect(fixResult.commits).toHaveLength(1);
    expect(fixResult.verify).toEqual([{ command: "node verify.mjs", exit_code: 0 }]);
    expect(fixResult.scope_violations).toEqual([]);
    expect(readFileSync(join(repoDir, "src", "services", "discount.mjs"), "utf8")).toContain(
      "return price * 0.8;"
    );
  });

  it("persists site knowledge & episodic fix history across runs and injects memory into ReAct Fixer", async () => {
    const memBase = createTempDir("v4-mem-");
    const store = new ProjectMemoryStore(memBase, "shop.example.com");

    const sampleFinding: Finding = {
      schema_version: "1.0",
      finding_id: "BUG-009",
      fingerprint: "fp_998877665544",
      status: "confirmed",
      severity: "P1",
      category: "wrong_result",
      title: "Order discount total mismatch on /checkout",
      location: { target_id: "pc-web", route: "/checkout" },
      expected: "Total reflects 20% discount",
      actual: "Total added +10",
      canonical_steps: [{ index: 0, action: "navigate", target: "/checkout", value: null }],
      evidence: { screenshots: [], console_errors: [], network: [] },
      reproduction: { attempts: 2, succeeded: 2, verdict: "reproduced" },
      cluster: { size: 1, personas: ["picky-pm"], first_seen_round: 1, last_seen_round: 1 },
      flaky: false
    };

    const site = store.recordExplorationOutcome({
      discoveredRoutes: ["/", "/checkout", "/orders"],
      loginSucceededUrl: "https://shop.example.com/dashboard",
      findings: [sampleFinding],
      suppressedGuardrails: [{ observationId: "obs_1", ruleId: "GR-001", title: "Login redirect" }]
    });
    expect(site.discoveredRoutes).toEqual(["/", "/checkout", "/orders"]);
    expect(site.highRiskRoutes["/checkout"]?.defectCount).toBe(1);

    const fixRes: FixResult = {
      schema_version: "1.0",
      run_id: "run_mem_1",
      round: 1,
      branch: "ai-qa/fix-1",
      commits: ["abc1234"],
      per_ticket: [
        {
          ticket_id: "BUG-009",
          action: "fixed",
          root_cause: "Fixed applyDiscount in src/services/discount.mjs",
          changed_files: ["src/services/discount.mjs"]
        }
      ],
      verify: [],
      modified_existing_tests: [],
      scope_violations: []
    };
    const recorded = store.recordFixOutcome({
      fixResult: fixRes,
      tickets: [
        {
          ticket_id: "BUG-009",
          fingerprint: "fp_998877665544",
          severity: "P1",
          category: "wrong_result",
          title: "Order discount total mismatch on /checkout",
          expected: "Total reflects 20% discount",
          actual: "Total added +10",
          steps: [{ index: 0, action: "navigate", target: "/checkout", value: null }],
          evidence_summary: { screenshots: [], console_errors: [], network: [] },
          location_hint: { route: "/checkout" },
          previous_attempts: []
        }
      ]
    });
    expect(recorded).toBe(1);

    const recalled = store.recallRelevantEpisodes("checkout discount mismatch", 3);
    expect(recalled.some((e) => e.kind === "fix_succeeded" && e.changedFiles.includes("src/services/discount.mjs"))).toBe(true);
    expect(store.buildExplorationMemoryHint()).toContain("/checkout(1次缺陷)");

    // Verify ReActCodingAgentAdapter receives historical_memory in objective
    let capturedObjective = "";
    const captureGw: ModelGatewayClient = {
      async complete(req) {
        capturedObjective = String(req.messages[1]?.content ?? "");
        return {
          text: JSON.stringify({
            thought: "done",
            action: "final",
            final_output: { action: "root_cause_only", root_cause: "checked memory", edits: [] }
          }),
          usage: { inputTokens: 10, outputTokens: 10 },
          costUsd: 0.001,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };
    const fixer = new ReActCodingAgentAdapter(captureGw, { memoryStore: store });
    await fixer.propose({
      mode: "L2",
      ticket: {
        ticket_id: "BUG-010",
        fingerprint: "fp_000000000001",
        severity: "P1",
        category: "wrong_result",
        title: "Checkout discount rounding bug",
        expected: "100 -> 80",
        actual: "100 -> 110",
        steps: [],
        evidence_summary: { screenshots: [], console_errors: [], network: [] },
        location_hint: { route: "/checkout" },
        previous_attempts: []
      },
      repairScope: { writable_repo: "shop", allowed_paths: ["src/**"], forbidden_paths: [], readonly_repos: [] },
      writableRepoDir: memBase,
      readonlyRepoDirs: {},
      attemptNumber: 1
    });
    expect(capturedObjective).toContain("src/services/discount.mjs");

    // Verify workbench recalls persisted routes on subsequent run
    const artifactsRoot = createTempDir("v4-wb-mem-");
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end('<html><body><a href="/reports">Reports</a><h1>Home</h1></body></html>');
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as { port: number }).port;
    const webApp = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await webApp.listen({ host: "127.0.0.1", port: 0 });
    const webPort = (webApp.server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${webPort}`;

    try {
      const run1 = await (
        await fetch(`${baseUrl}/api/workbench/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: `http://127.0.0.1:${port}/`,
            personas: ["picky-pm"],
            maxSteps: 2,
            mock: true
          })
        })
      ).json() as { jobId: string; status: string };
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 300));
        const st = await (await fetch(`${baseUrl}/api/workbench/jobs/${run1.jobId}`)).json() as { status: string };
        if (st.status === "completed" || st.status === "failed") break;
      }

      const run2 = await (
        await fetch(`${baseUrl}/api/workbench/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: `http://127.0.0.1:${port}/`,
            personas: ["picky-pm"],
            maxSteps: 2,
            mock: true
          })
        })
      ).json() as { jobId: string; status: string; logs?: string[] };
      let run2Done = run2;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 300));
        run2Done = await (await fetch(`${baseUrl}/api/workbench/jobs/${run2.jobId}`)).json() as typeof run2;
        if (run2Done.status === "completed" || run2Done.status === "failed") break;
      }
      expect(run2Done.status).toBe("completed");
      expect((run2Done.logs ?? []).some((l) => l.includes("[记忆体] 已召回历史站点路由"))).toBe(true);
    } finally {
      await webApp.close().catch(() => {});
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }, 45_000);

  it("coordinates specialist handoffs dynamically and enforces L1 permission boundaries", async () => {
    const securityCalls: string[] = [];
    const repoCalls: string[] = [];
    let turn = 0;
    const coordGw: ModelGatewayClient = {
      async complete() {
        turn += 1;
        if (turn === 1) {
          return {
            text: JSON.stringify({
              thought: "Check privilege boundary on /admin",
              action: "tool_call",
              tool_name: "handoff_to_security_agent",
              tool_args: { route: "/admin", hypothesis: "IDOR without role check" }
            }),
            usage: { inputTokens: 20, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        if (turn === 2) {
          return {
            text: JSON.stringify({
              thought: "Investigate backend controller for /admin",
              action: "tool_call",
              tool_name: "handoff_to_repo_investigator",
              tool_args: { route: "/admin", errorSignal: "200 OK for anonymous user" }
            }),
            usage: { inputTokens: 20, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        return {
          text: JSON.stringify({
            thought: "Synthesize findings",
            action: "final",
            final_output: {
              summary: "Security and repo investigators confirmed missing auth middleware on /admin",
              specialist_reports: [
                { specialist: "security_prober", outcome: "vulnerable" },
                { specialist: "repo_investigator", outcome: "src/routes/admin.ts" }
              ],
              recommended_next_mode: "L3"
            }
          }),
          usage: { inputTokens: 20, outputTokens: 20 },
          costUsd: 0.001,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };

    const coordinator = new AgentSwarmCoordinator(coordGw, {
      runSecurityProbe: async ({ route }) => {
        securityCalls.push(route);
        return { vulnerable: true, summary: "Anonymous GET /admin returned 200" };
      },
      runRepoInvestigator: async ({ route }) => {
        repoCalls.push(route);
        return { rootCause: "Missing authGuard", suspectFiles: ["src/routes/admin.ts"] };
      }
    });

    const l2Res = await coordinator.coordinate({
      mode: "L2",
      objective: "Audit /admin access control"
    });
    expect(l2Res.stopReason).toBe("final");
    expect(securityCalls).toEqual(["/admin"]);
    expect(repoCalls).toEqual(["/admin"]);
    expect(l2Res.decision?.recommended_next_mode).toBe("L3");

    // In L1 mode, calling L2 repo investigator must throw ToolPermissionDeniedError
    const l1Reg = coordinator.buildRegistry();
    await expect(
      l1Reg.invoke("L1", "handoff_to_repo_investigator", {
        route: "/admin",
        errorSignal: "err"
      })
    ).rejects.toBeInstanceOf(ToolPermissionDeniedError);

    // Human-in-the-loop pause via request_human_intervention
    const pauseGw: ModelGatewayClient = {
      async complete() {
        return {
          text: JSON.stringify({
            thought: "Encountered CAPTCHA",
            action: "tool_call",
            tool_name: "request_human_intervention",
            tool_args: {
              reason: "CAPTCHA_DETECTED",
              question: "Please solve the slider CAPTCHA"
            }
          }),
          usage: { inputTokens: 10, outputTokens: 10 },
          costUsd: 0.001,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };
    const pauseRes = await new AgentSwarmCoordinator(pauseGw).coordinate({
      mode: "L1",
      objective: "Login"
    });
    expect(pauseRes.stopReason).toBe("waiting_human");
    expect(pauseRes.pausedForHuman?.reason).toBe("CAPTCHA_DETECTED");
  });

  it("pauses on CAPTCHA in workbench UI (waiting_human), blocks resume in readOnly mode, and resumes on human click", async () => {
    const artifactsRoot = createTempDir("v4-hitl-art-");
    const roApp = await buildReportWebServer({ artifactsRoot, readOnly: true });
    const roResume = await roApp.inject({
      method: "POST",
      url: "/api/workbench/jobs/job_any/resume",
      payload: { action: "continue" }
    });
    expect(roResume.statusCode).toBe(403);
    await roApp.close();

    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body><h2>登录</h2><p>请先完成滑块验证码</p><button>继续</button></body></html>");
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    const targetPort = (targetServer.address() as { port: number }).port;

    const webApp = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await webApp.listen({ host: "127.0.0.1", port: 0 });
    const webPort = (webApp.server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${webPort}`;

    const browser = await launchHeadlessBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${baseUrl}/workbench`, { waitUntil: "networkidle" });
      await page.locator('input[type="url"]').fill(`http://127.0.0.1:${targetPort}/`);
      await page.locator('input[type="number"]').first().fill("1");
      await page.getByPlaceholder("admin").fill("tester");
      await page.locator('input[type="password"]').fill("secret");
      const mockCb = page.getByLabel(/使用本地离线 Mock 模型/);
      if (!(await mockCb.isChecked())) await mockCb.check();
      const noviceBtn = page.locator('button.persona-chip:has-text("新手用户")');
      if (await noviceBtn.count()) await noviceBtn.click();

      await page.locator('button[type="submit"]:has-text("开始自主测试")').click();

      await page.getByText("等待人工接管").waitFor({ state: "visible", timeout: 15_000 });
      await page.getByPlaceholder("可选备注（如：已完成滑块验证）").fill("已完成验证");
      await page.getByRole("button", { name: /继续执行/ }).click();

      await page.getByText("✅ 已完成").waitFor({ state: "visible", timeout: 20_000 });
    } finally {
      await browser.close().catch(() => {});
      await webApp.close().catch(() => {});
      await new Promise<void>((r) => targetServer.close(() => r()));
    }
  }, 60_000);
});
