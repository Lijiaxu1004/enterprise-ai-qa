import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchHeadlessBrowser } from "@ai-qa/drivers";
import { buildReportWebServer } from "../apps/report-web/src/server.js";

describe("V2-C Web Workbench & Real-Time Execution Console E2E", () => {
  it("blocks new runs with HTTP 403 when report-web runs in readOnly mode", async () => {
    const tmpArtifacts = mkdtempSync(join(tmpdir(), "aiqa-v2c-ro-"));
    const app = await buildReportWebServer({
      artifactsRoot: tmpArtifacts,
      readOnly: true
    });

    try {
      const capRes = await app.inject({ method: "GET", url: "/api/workbench/capabilities" });
      expect(capRes.statusCode).toBe(200);
      expect(capRes.json().writable).toBe(false);

      const postRes = await app.inject({
        method: "POST",
        url: "/api/workbench/runs",
        payload: { url: "http://localhost:3000" }
      });
      expect(postRes.statusCode).toBe(403);
    } finally {
      await app.close();
      rmSync(tmpArtifacts, { recursive: true, force: true });
    }
  });

  it("launches a live test from the React Workbench UI in real Headless Chrome and opens the generated 4-view report", async () => {
    const tmpArtifacts = mkdtempSync(join(tmpdir(), "aiqa-v2c-live-"));

    // 1. Boot a lightweight target web app
    const targetServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><html><head><title>V2C Target</title></head><body><h1>Checkout Demo</h1><button>Pay Now</button></body></html>"
      );
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", r));
    const targetPort = (targetServer.address() as { port: number }).port;

    // 2. Boot report-web with built Vite UI
    const webApp = await buildReportWebServer({
      artifactsRoot: tmpArtifacts,
      readOnly: false
    });
    const webAddress = await webApp.listen({ host: "127.0.0.1", port: 0 });
    const webBaseUrl = webAddress.replace(/\/$/, "");

    const browser = await launchHeadlessBrowser();
    const consoleErrors: string[] = [];

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text());
      });
      page.on("pageerror", (e) => consoleErrors.push(e.message));

      // Navigate directly to /workbench
      await page.goto(`${webBaseUrl}/workbench`, { waitUntil: "networkidle" });
      await page.waitForSelector('input[type="url"]');

      // Fill target URL, set 1 step, ensure mock mode checkbox is checked, and submit!
      await page.locator('input[type="url"]').fill(`http://127.0.0.1:${targetPort}/`);
      await page.locator('input[type="number"]').first().fill("1");
      const mockCb = page.locator('input[type="checkbox"]').first();
      if (!(await mockCb.isChecked())) {
        await mockCb.check();
      }

      // Uncheck novice-user so test runs fast with 1 persona (picky-pm)
      const noviceBtn = page.locator('button.persona-chip:has-text("新手用户")');
      if (await noviceBtn.count()) {
        await noviceBtn.click();
      }

      await page.locator('button[type="submit"]:has-text("开始自主测试")').click();

      // Wait until job finishes (completed OR failed) so failures surface immediately
      try {
        await page.waitForFunction(
          () => {
            const text = document.body?.innerText ?? "";
            return text.includes("已完成") || text.includes("❌ 失败");
          },
          undefined,
          { timeout: 25_000 }
        );
      } catch (e) {
        const jobsDebug = await webApp.inject({ method: "GET", url: "/api/workbench/jobs" });
        const uiText = await page.locator("body").innerText();
        throw new Error(
          `Timed out waiting for job.\nJobs: ${jobsDebug.body}\nUI: ${uiText.slice(0, 600)}\nOriginal: ${String(e)}`
        );
      }

      const terminalText = await page.locator(".wb-terminal").innerText();
      expect(terminalText, `Job terminal output:\n${terminalText}`).toContain("测试完成");

      // Click to open the generated 4-view acceptance report!
      await page.locator('button:has-text("打开 4 视图验收报告")').click();
      await page.waitForSelector('button:has-text("1. 商业就绪度总览")');

      const bodyText = await page.locator("body").innerText();
      expect(bodyText).toContain("商业就绪度");
      expect(consoleErrors).toEqual([]);

      // Verify artifacts directory now has the generated run_ui_... bundle
      const jobsRes = await webApp.inject({ method: "GET", url: "/api/workbench/jobs" });
      const jobs = jobsRes.json().jobs as Array<{ runId: string; status: string }>;
      expect(jobs[0]?.status).toBe("completed");
      expect(existsSync(join(tmpArtifacts, "runs", jobs[0]!.runId, "run_state.json"))).toBe(true);
    } finally {
      await browser.close().catch(() => {});
      await webApp.close().catch(() => {});
      targetServer.close();
      rmSync(tmpArtifacts, { recursive: true, force: true });
    }
  }, 45_000);
});
