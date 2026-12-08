import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Finding, RunState } from "@ai-qa/contracts";
import { launchHeadlessBrowser, WebPlaywrightDriver } from "@ai-qa/drivers";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  invokeWithRetry
} from "@ai-qa/model-gateway";
import { buildReportWebServer, type RunReportBundle } from "@ai-qa/report-web";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {});
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function seedGitRepo(repoDir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "qa-bot@example.com"], {
    cwd: repoDir,
    stdio: "pipe"
  });
  execFileSync("git", ["config", "user.name", "AI QA Bot"], {
    cwd: repoDir,
    stdio: "pipe"
  });
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "src", "app.ts"), "export const ok = true;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "pipe" });
}

function seedDefectRun(artifactsRoot: string, runId: string): void {
  const runDir = join(artifactsRoot, "runs", runId);
  mkdirSync(runDir, { recursive: true });

  const runState: RunState = {
    schema_version: "1.0",
    run_id: runId,
    mode: "L1",
    state: "Completed",
    trigger: {
      repo: "http://127.0.0.1:3000",
      pr_number: null,
      head_sha: "web-workbench",
      actor: "qa",
      source: "manual"
    },
    current_round: 1,
    rounds: [],
    targets: ["pc-web"],
    personas: ["picky-pm"],
    budget: { limit_usd: 2, spent_usd: 0.01 },
    readiness_score: 70,
    readiness_verdict: "conditional",
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString()
  };

  const finding: Finding = {
    schema_version: "1.0",
    finding_id: "BUG-001",
    fingerprint: "fp_abcdef123456",
    status: "confirmed",
    severity: "P1",
    category: "wrong_result",
    title: "Checkout discount calculation shows negative total",
    location: { target_id: "pc-web", route: "/checkout" },
    expected: "Total >= 0",
    actual: "Total rendered as -10",
    canonical_steps: [
      { index: 0, action: "navigate", target: "http://127.0.0.1:3000/checkout", value: null }
    ],
    evidence: { screenshots: [], console_errors: [], network: [] },
    reproduction: { attempts: 2, succeeded: 2, verdict: "reproduced" },
    cluster: { size: 1, personas: ["picky-pm"], first_seen_round: 1, last_seen_round: 1 },
    flaky: false
  };

  writeFileSync(join(runDir, "run_state.json"), JSON.stringify(runState, null, 2), "utf8");
  writeFileSync(join(runDir, "findings.json"), JSON.stringify([finding], null, 2), "utf8");
  writeFileSync(join(runDir, "fix_results.json"), "[]\n", "utf8");
  writeFileSync(
    join(runDir, "timeline.json"),
    JSON.stringify([{ personaId: "picky-pm", displayName: "挑剔的商业产品经理", steps: [] }], null, 2),
    "utf8"
  );
}

describe("V2-D Persona Timeline Telemetry & Defect Self-Healing E2E", () => {
  it("records real timeline steps, fastThought & screenshots in mock workbench runs", async () => {
    const artifactsRoot = createTempDir("v2d-tl-art-");
    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>Demo Store</h1><button>Checkout</button></body></html>");
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise((r) => targetServer.close(() => r())));
    const addr = targetServer.address() as { port: number };

    const app = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => app.close());
    const reportAddr = app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${reportAddr.port}`;

    const startRes = await fetch(`${baseUrl}/api/workbench/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${addr.port}/`,
        target: "web",
        personas: ["picky-pm"],
        maxSteps: 3,
        mock: true
      })
    });
    expect(startRes.status).toBe(202);
    const job = (await startRes.json()) as { jobId: string; runId: string; status: string };

    let finalJob = job;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const poll = await fetch(`${baseUrl}/api/workbench/jobs/${job.jobId}`);
      finalJob = (await poll.json()) as typeof job;
      if (finalJob.status === "completed" || finalJob.status === "failed") break;
    }
    expect(finalJob.status).toBe("completed");

    const bundleRes = await fetch(`${baseUrl}/api/runs/${job.runId}`);
    const bundle = (await bundleRes.json()) as RunReportBundle;
    expect(bundle.timelines).toHaveLength(1);
    expect(bundle.timelines[0]!.steps.length).toBeGreaterThanOrEqual(1);
    expect(bundle.timelines[0]!.steps[0]!.fastThought.length).toBeGreaterThan(0);
    expect(bundle.timelines[0]!.steps[0]!.expected).toBeTruthy();
  }, 45_000);

  it("enforces 403 on fix endpoint in readOnly mode and executes L2 fix + renders in Chrome when writable", async () => {
    const artifactsRoot = createTempDir("v2d-fix-art-");
    const repoDir = createTempDir("v2d-fix-repo-");
    const runId = "run_v2d_fix_test";
    seedGitRepo(repoDir);
    seedDefectRun(artifactsRoot, runId);

    const roApp = await buildReportWebServer({ artifactsRoot, readOnly: true });
    const roRes = await roApp.inject({
      method: "POST",
      url: `/api/workbench/runs/${runId}/fix`,
      payload: { repoDir, mode: "L2", useMock: true }
    });
    expect(roRes.statusCode).toBe(403);
    await roApp.close();

    const app = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => app.close());
    const addr = app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const fixStart = await fetch(`${baseUrl}/api/workbench/runs/${runId}/fix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoDir, mode: "L2", useMock: true })
    });
    expect(fixStart.status).toBe(202);
    const fixJob = (await fixStart.json()) as { jobId: string; status: string };

    let doneJob = fixJob;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const poll = await fetch(`${baseUrl}/api/workbench/jobs/${fixJob.jobId}`);
      doneJob = (await poll.json()) as typeof fixJob;
      if (doneJob.status === "completed" || doneJob.status === "failed") break;
    }
    expect(doneJob.status).toBe("completed");

    const fixResultsRaw = JSON.parse(
      readFileSync(join(artifactsRoot, "runs", runId, "fix_results.json"), "utf8")
    ) as Array<{ per_ticket: Array<{ action: string; root_cause: string }> }>;
    expect(fixResultsRaw).toHaveLength(1);
    expect(fixResultsRaw[0]?.per_ticket[0]?.action).toBe("root_cause_only");

    const browser = await launchHeadlessBrowser();
    cleanups.push(() => browser.close());
    const page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto(`${baseUrl}/runs/${runId}`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: /3\. 缺陷证据与修复对比/ }).click();
    await page.getByText("自愈: root_cause_only").waitFor({ state: "visible", timeout: 5000 });
    await page.getByText("L2/L3 缺陷自愈闭环").waitFor({ state: "visible", timeout: 5000 });
    expect(consoleErrors).toEqual([]);
  }, 45_000);

  it("accepts >1.5MB payloads in model-gateway without HTTP 413 FST_ERR_CTP_BODY_TOO_LARGE", async () => {
    const { app, tokenStore, budgetTracker } = buildModelGatewayServer({
      adminSecret: "test-admin",
      routing: createDefaultMockRouting()
    });
    cleanups.push(() => app.close());
    budgetTracker.registerRun("run_large_payload", 1.0);
    const tok = tokenStore.issue("run_large_payload", "tester").token;

    const largeText = "A".repeat(1_600_000);
    const res = await app.inject({
      method: "POST",
      url: "/v1/complete",
      headers: {
        authorization: `Bearer ${tok}`,
        "content-type": "application/json"
      },
      payload: {
        tier: "fast",
        messages: [{ role: "user", content: largeText }]
      }
    });
    expect(res.statusCode).toBe(200);
  });

  it("discovers and crawls all multi-page routes in mock workbench mode and renders coverage checklist in View 2", async () => {
    const artifactsRoot = createTempDir("v30-crawl-art-");
    const targetServer = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const nav = `<nav><a href="/">首页</a> <a href="/orders">订单</a> <a href="/users">用户</a> <a href="/settings">设置</a></nav>`;
      if (req.url === "/orders") {
        res.end(`<html><body>${nav}<h1>订单管理</h1></body></html>`);
      } else if (req.url === "/users") {
        res.end(`<html><body>${nav}<h1>用户管理</h1></body></html>`);
      } else if (req.url === "/settings") {
        res.end(`<html><body>${nav}<h1>系统设置</h1></body></html>`);
      } else {
        res.end(`<html><body>${nav}<h1>控制台首页</h1></body></html>`);
      }
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise((r) => targetServer.close(() => r())));
    const addr = targetServer.address() as { port: number };

    const app = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => app.close());
    const reportAddr = app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${reportAddr.port}`;

    const startRes = await fetch(`${baseUrl}/api/workbench/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${addr.port}/`,
        target: "web",
        personas: ["picky-pm"],
        maxSteps: 6,
        crawlAllPages: true,
        mock: true
      })
    });
    expect(startRes.status).toBe(202);
    const job = (await startRes.json()) as { jobId: string; runId: string; status: string };

    let finalJob = job;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const poll = await fetch(`${baseUrl}/api/workbench/jobs/${job.jobId}`);
      finalJob = (await poll.json()) as typeof job;
      if (finalJob.status === "completed" || finalJob.status === "failed") break;
    }
    expect(finalJob.status).toBe("completed");

    const bundleRes = await fetch(`${baseUrl}/api/runs/${job.runId}`);
    const bundle = (await bundleRes.json()) as RunReportBundle;
    const tl = bundle.timelines[0]!;
    expect(tl.steps.length).toBeGreaterThanOrEqual(3);
    expect(tl.discoveredRoutes).toEqual(
      expect.arrayContaining(["/", "/orders", "/users", "/settings"])
    );
    expect(tl.visitedRoutes).toEqual(
      expect.arrayContaining(["/", "/orders", "/users", "/settings"])
    );

    const browser = await launchHeadlessBrowser();
    cleanups.push(() => browser.close());
    const page = await browser.newPage();
    await page.goto(`${baseUrl}/runs/${job.runId}`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: /2\. 人格视角时间轴回放/ }).click();
    await page.getByText(/全站页面覆盖清单/).waitFor({ state: "visible", timeout: 5000 });
  }, 60_000);

  it("penetrates hash-router SPA login with sessionStorage token and caps score when login fails", async () => {
    const artifactsRoot = createTempDir("v301-login-art-");
    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <div id="app"></div>
        <script>
          function render() {
            const hash = location.hash || '#/login';
            const authed = sessionStorage.getItem('auth_token') === 'valid-jwt';
            if (!authed && hash !== '#/login') { location.hash = '#/login'; return; }
            if (authed && (hash === '#/login' || hash === '')) { location.hash = '#/dashboard'; return; }
            if (hash === '#/login') {
              app.innerHTML = '<h2>登录账号</h2><input id="acc" placeholder="账号"><input id="pwd" type="password" placeholder="密码"><button id="btn">登录</button><div id="err"></div>';
              document.getElementById('btn').onclick = () => {
                if (document.getElementById('acc').value === 'admin' && document.getElementById('pwd').value === 'pass123') {
                  sessionStorage.setItem('auth_token', 'valid-jwt');
                  location.hash = '#/dashboard';
                } else {
                  document.getElementById('err').textContent = '账号或密码错误';
                }
              };
            } else {
              app.innerHTML = '<nav><a href="#/dashboard">概览</a><a href="#/orders">订单</a><a href="#/users">用户</a></nav><h1>后台工作台 ' + hash + '</h1>';
            }
          }
          window.addEventListener('hashchange', render);
          render();
        </script>
      </body></html>`);
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise((r) => targetServer.close(() => r())));
    const addr = targetServer.address() as { port: number };

    const app = await buildReportWebServer({ artifactsRoot, readOnly: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => app.close());
    const reportAddr = app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${reportAddr.port}`;

    // 1. Wrong password -> must NOT score 100 / ready!
    const badRes = await fetch(`${baseUrl}/api/workbench/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${addr.port}/`,
        target: "web",
        personas: ["picky-pm"],
        username: "admin",
        password: "wrong-password",
        maxSteps: 3,
        mock: true
      })
    });
    const badJob = (await badRes.json()) as { jobId: string; status: string; readinessScore: number | null; verdict: string | null };
    let badDone = badJob;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 400));
      badDone = (await (await fetch(`${baseUrl}/api/workbench/jobs/${badJob.jobId}`)).json()) as typeof badJob;
      if (badDone.status === "completed" || badDone.status === "failed") break;
    }
    expect(badDone.status).toBe("completed");
    expect(badDone.verdict).toBe("blocked");
    expect(badDone.readinessScore ?? 100).toBeLessThanOrEqual(40);

    // 2. Correct credentials -> penetrates login, restores sessionStorage, discovers #/orders & #/users!
    const okRes = await fetch(`${baseUrl}/api/workbench/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${addr.port}/`,
        target: "web",
        personas: ["picky-pm"],
        username: "admin",
        password: "pass123",
        maxSteps: 6,
        crawlAllPages: true,
        mock: true
      })
    });
    const okJob = (await okRes.json()) as { jobId: string; runId: string; status: string };
    let okDone = okJob;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 400));
      okDone = (await (await fetch(`${baseUrl}/api/workbench/jobs/${okJob.jobId}`)).json()) as typeof okJob;
      if (okDone.status === "completed" || okDone.status === "failed") break;
    }
    expect(okDone.status).toBe("completed");

    const bundle = (await (await fetch(`${baseUrl}/api/runs/${okJob.runId}`)).json()) as RunReportBundle;
    const tl = bundle.timelines[0]!;
    expect(tl.discoveredRoutes).toEqual(
      expect.arrayContaining(["/#/dashboard", "/#/orders", "/#/users"])
    );
    expect(tl.visitedRoutes).toEqual(
      expect.arrayContaining(["/#/dashboard", "/#/orders", "/#/users"])
    );
  }, 60_000);

  it("resolves unlabeled inputs via nearby labels and strips Chinese UI suffixes like 按钮/输入框", async () => {
    const artifactsRoot = createTempDir("v302-loc-art-");
    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <form onsubmit="event.preventDefault(); document.getElementById('msg').textContent = 'SUBMITTED:' + document.getElementById('n').value;">
          <div><label>姓名</label><input id="n" /></div>
          <button type="submit">注册并登录</button>
          <div id="msg"></div>
        </form>
      </body></html>`);
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise((r) => targetServer.close(() => r())));
    const addr = targetServer.address() as { port: number };

    const driver = new WebPlaywrightDriver({ artifactsDir: artifactsRoot });
    const h = await driver.open({
      runId: "run_loc_test",
      round: 1,
      targetId: "pc-web",
      baseUrl: `http://127.0.0.1:${addr.port}/`,
      roles: [{ role: "default", auth: { type: "anonymous" } }],
      egressAllowlist: ["127.0.0.1"],
      seed: 1
    });
    cleanups.push(() => driver.close(h));

    const obs = await driver.observe(h);
    expect(obs.a11yTree?.some((n) => n.role === "textbox" && n.name === "姓名")).toBe(true);

    const typeRes = await driver.act(h, {
      action: "type",
      target: "姓名输入框（坐标约535,331）",
      value: "王秀兰"
    });
    expect(typeRes.outcome.kind).toBe("ok");

    const clickRes = await driver.act(h, {
      action: "click",
      target: "注册并登录按钮"
    });
    expect(clickRes.outcome.kind).toBe("ok");
    expect(clickRes.observation.visibleText).toContain("SUBMITTED:王秀兰");
  }, 30_000);

  it("recovers from hallucinated action.role, resolves quoted/modal-close targets, and retries transient fetch failed", async () => {
    // 1. invokeWithRetry retries transient `fetch failed`
    let calls = 0;
    const retryRes = await invokeWithRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw new TypeError("fetch failed");
        return "ok";
      },
      2,
      10
    );
    expect(retryRes).toBe("ok");
    expect(calls).toBe(2);

    // 2. Hallucinated role="居民" + quoted menu target + × modal close button
    const artifactsRoot = createTempDir("v303-resilience-art-");
    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <aside><a href="#scan" onclick="document.getElementById('out').textContent='SCAN_OPENED'">图像识别</a></aside>
        <div id="modal"><button class="close-btn" onclick="this.parentElement.style.display='none'">×</button><p>详情弹窗</p></div>
        <div id="out"></div>
      </body></html>`);
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise((r) => targetServer.close(() => r())));
    const addr = targetServer.address() as { port: number };

    const driver = new WebPlaywrightDriver({ artifactsDir: artifactsRoot });
    const h = await driver.open({
      runId: "run_resilience_test",
      round: 1,
      targetId: "pc-web",
      baseUrl: `http://127.0.0.1:${addr.port}/`,
      roles: [{ role: "default", auth: { type: "anonymous" } }],
      egressAllowlist: ["127.0.0.1"],
      seed: 1
    });
    cleanups.push(() => driver.close(h));
    await driver.observe(h);

    const closeRes = await driver.act(h, {
      role: "居民",
      action: "click",
      target: '弹窗右上角的"关闭"按钮'
    });
    expect(closeRes.outcome.kind).toBe("ok");

    const menuRes = await driver.act(h, {
      role: "居民",
      action: "click",
      target: '左侧菜单"图像识别"链接'
    });
    expect(menuRes.outcome.kind).toBe("ok");
    expect(menuRes.observation.visibleText).toContain("SCAN_OPENED");

    // 3. Hybrid DeepSeek + Gemini routing always configures DeepSeek fallback on reasoning/judge
    const hybrid = createRoutingFromEnv({
      DEEPSEEK_API_KEY: "sk-ds-test",
      GEMINI_API_KEY: "gem-test"
    });
    expect(hybrid.reasoning.primary.provider).toBe("gemini");
    expect(hybrid.reasoning.fallback?.model).toBe("deepseek-chat");
    expect(hybrid.judge.primary.provider).toBe("gemini");
    expect(hybrid.judge.fallback?.model).toBe("deepseek-chat");
  }, 30_000);
});
