import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ApiCriticDriver,
  H5PlaywrightDriver,
  scanSensitiveFieldsInBody,
  WebPlaywrightDriver
} from "@ai-qa/drivers";
import { buildPayServiceApp } from "../benchmarks/targets/bench-mall/pay-service/src/server.js";
import { buildMallServer } from "../benchmarks/targets/bench-mall/app/src/server.js";
import { buildOaServer } from "../benchmarks/targets/bench-oa/src/server.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "..");

describe("M1 Real Headless Browser & API Drivers E2E against M0 Targets", () => {
  it("runs H5PlaywrightDriver against real bench-mall /m to detect small touch target, floating occlusion, trace artifacts, replay & script export", async () => {
    process.env["DB_DRIVER"] = "memory";
    const payApp = buildPayServiceApp();
    await payApp.listen({ host: "127.0.0.1", port: 0 });
    const payAddr = payApp.server.address();
    const payPort = typeof payAddr === "object" && payAddr ? payAddr.port : 4010;
    process.env["PAY_SERVICE_URL"] = `http://127.0.0.1:${payPort}`;

    const { app: mallApp, pool } = await buildMallServer({
      orderLatencyMs: 20,
      uploadLatencyMs: 20
    });
    await mallApp.listen({ host: "127.0.0.1", port: 0 });
    const mallAddr = mallApp.server.address();
    const mallPort = typeof mallAddr === "object" && mallAddr ? mallAddr.port : 3000;
    const baseUrl = `http://127.0.0.1:${mallPort}/m`;

    const artifactsDir = mkdtempSync(join(tmpdir(), "aiqa-m1-h5-"));
    const driver = new H5PlaywrightDriver({
      artifactsDir,
      deviceName: "iPhone 14 Pro",
      bridgeMocks: { wx: { miniProgram: true } }
    });

    try {
      const handle = await driver.open({
        runId: "run_m1_h5",
        round: 1,
        targetId: "mobile-h5",
        baseUrl,
        roles: [{ role: "customer", auth: { type: "anonymous" } }],
        egressAllowlist: ["127.0.0.1"],
        seed: 42
      });

      // Wait briefly for initial product fetch to render cart
      await driver.act(handle, { action: "wait", target: "300", value: "300" });

      // 1. Mobile geometry check detects 18x18 small delete button
      const geoInitial = await driver.inspectMobileGeometry(handle);
      expect(geoInitial.smallTouchTargets.some((t) => t.label.includes("删除商品"))).toBe(true);

      // 2. Click "切换地址" to open bottom address drawer -> floating customer-service overlaps confirm button
      const openDrawerRes = await driver.act(handle, {
        action: "tap",
        target: "切换地址"
      });
      expect(openDrawerRes.outcome.kind).toBe("ok");
      expect(openDrawerRes.resolved?.strategy).toBe("role");

      const geoDrawer = await driver.inspectMobileGeometry(handle);
      expect(
        geoDrawer.occludedInteractives.some(
          (o) =>
            o.targetLabel.includes("确认收货地址") &&
            o.occludedByLabel.includes("在线客服") &&
            o.occludedByPosition === "fixed"
        )
      ).toBe(true);

      // 3. Deterministic zero-token replay & Playwright script export
      const replayRes = await driver.replay(handle, [openDrawerRes.step], {
        allowVisualHeal: true
      });
      expect(replayRes.succeeded).toBe(true);

      const exported = driver.exportScript([openDrawerRes.step], {
        findingId: "BUG-06",
        fingerprint: "fp_1234567890ab",
        title: "H5 地址确认按钮被客服悬浮窗遮挡",
        runId: "run_m1_h5",
        round: 1
      });
      expect(exported.format).toBe("playwright-ts");
      expect(exported.content).toContain("getByRole('button', { name: '切换地址' })");

      // 4. Close and verify Trace zip, HAR, and screenshots exist on disk
      const artifacts = await driver.close(handle);
      expect(artifacts.traces.length).toBe(1);
      expect(artifacts.harFiles.length).toBe(1);
      expect(artifacts.screenshots.length).toBeGreaterThanOrEqual(2);
      expect(existsSync(join(artifactsDir, artifacts.traces[0]!))).toBe(true);
      expect(existsSync(join(artifactsDir, artifacts.harFiles[0]!))).toBe(true);
    } finally {
      await mallApp.close();
      await payApp.close();
      await pool.end();
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  }, 60000);

  it("runs WebPlaywrightDriver multi-role handoff against real bench-oa to observe disabled resubmit and Emoji detail crash", async () => {
    process.env["DB_DRIVER"] = "memory";
    const { app: oaApp, pool } = await buildOaServer();
    await oaApp.listen({ host: "127.0.0.1", port: 0 });
    const addr = oaApp.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 3100;
    const baseUrl = `http://127.0.0.1:${port}/expenses`;

    const artifactsDir = mkdtempSync(join(tmpdir(), "aiqa-m1-web-"));
    const driver = new WebPlaywrightDriver({ artifactsDir });

    try {
      const handle = await driver.open({
        runId: "run_m1_web",
        round: 1,
        targetId: "pc-web",
        baseUrl,
        roles: [
          { role: "employee", auth: { type: "anonymous" } },
          { role: "manager", auth: { type: "anonymous" } }
        ],
        egressAllowlist: ["127.0.0.1"],
        seed: 7
      });

      // Employee creates a valid expense with Emoji in reason
      await driver.act(handle, {
        role: "employee",
        action: "type",
        target: "报销单标题",
        value: "团建晚餐费用"
      });
      await driver.act(handle, {
        role: "employee",
        action: "type",
        target: "报销事由说明",
        value: "项目上线庆功 🍜"
      });
      await driver.act(handle, {
        role: "employee",
        action: "type",
        target: "金额明细（逗号分隔）",
        value: "100, 50"
      });
      await driver.act(handle, {
        role: "employee",
        action: "type",
        target: "申报总金额",
        value: "150"
      });
      const submitRes = await driver.act(handle, {
        role: "employee",
        action: "click",
        target: "提交报销单"
      });
      expect(submitRes.outcome.kind).toBe("ok");

      // Manager switches to manager view in isolated context and rejects the submitted expense
      await driver.act(handle, { role: "manager", action: "reload", target: "reload" });
      await driver.act(handle, { role: "manager", action: "click", target: "部门经理视角" });
      await driver.act(handle, { role: "manager", action: "click", target: "驳回" });
      // Note: misleading button label "取消" actually triggers reject POST
      await driver.act(handle, { role: "manager", action: "click", target: "取消" });

      // Employee reloads and opens detail of Emoji expense -> catches real uncaught_exception / blank_page signal
      await driver.act(handle, { role: "employee", action: "reload", target: "reload" });
      const detailRes = await driver.act(handle, {
        role: "employee",
        action: "click",
        target: "查看详情"
      });
      expect(detailRes.outcome.kind).toBe("product_signal");
      if (detailRes.outcome.kind === "product_signal") {
        expect(["uncaught_exception", "blank_page"]).toContain(detailRes.outcome.signal);
      }

      const artifacts = await driver.close(handle);
      expect(artifacts.traces.length).toBe(2); // isolated trace per role
    } finally {
      await oaApp.close();
      await pool.end();
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  }, 60000);

  it("runs ApiCriticDriver against both targets to capture IDOR, 5xx, sensitive exposure, egress block, replay & JSON script export", async () => {
    process.env["DB_DRIVER"] = "memory";
    const payApp = buildPayServiceApp();
    await payApp.listen({ host: "127.0.0.1", port: 0 });
    const payPort = (payApp.server.address() as { port: number }).port;
    process.env["PAY_SERVICE_URL"] = `http://127.0.0.1:${payPort}`;

    const { app: mallApp, pool: mallPool } = await buildMallServer({
      orderLatencyMs: 5,
      uploadLatencyMs: 5
    });
    await mallApp.listen({ host: "127.0.0.1", port: 0 });
    const mallPort = (mallApp.server.address() as { port: number }).port;

    const { app: oaApp, pool: oaPool } = await buildOaServer();
    await oaApp.listen({ host: "127.0.0.1", port: 0 });
    const oaPort = (oaApp.server.address() as { port: number }).port;

    const artifactsDir = mkdtempSync(join(tmpdir(), "aiqa-m1-api-"));

    try {
      // 1. Mall API critic
      const mallApiDriver = new ApiCriticDriver({
        artifactsDir,
        openapiPath: resolve(rootDir, "benchmarks/targets/bench-mall/app/docs/openapi.yaml"),
        roleTokens: { customer: "tok_buyer_default", other_customer: "tok_bob_default" }
      });
      expect(mallApiDriver.getDiscoveredEndpoints().length).toBeGreaterThanOrEqual(8);

      const mallHandle = await mallApiDriver.open({
        runId: "run_m1_api",
        round: 1,
        targetId: "core-api",
        baseUrl: `http://127.0.0.1:${mallPort}`,
        roles: [
          { role: "customer", auth: { type: "token", header: "Authorization", envVar: "QA_BUYER" } }
        ],
        egressAllowlist: ["127.0.0.1"],
        seed: 1
      });

      // Egress outside allowlist blocked as env_error
      const blocked = await mallApiDriver.act(mallHandle, {
        action: "api_call",
        target: "GET https://example.com/leak",
        apiRequest: { method: "GET", path: "https://example.com/leak" }
      });
      expect(blocked.outcome).toMatchObject({ kind: "env_error", code: "egress_blocked" });

      // IDOR check
      const idor = await mallApiDriver.act(mallHandle, {
        role: "customer",
        action: "api_call",
        target: "GET /api/orders/1",
        apiRequest: { method: "GET", path: "/api/orders/1" }
      });
      expect(idor.observation.api?.lastStatus).toBe(200);
      expect(idor.observation.api?.lastBodySnippet).toContain("bob@mall.local");

      // 0-yuan coupon -> upstream pay-service 500
      const zeroCoupon = await mallApiDriver.act(mallHandle, {
        role: "customer",
        action: "api_call",
        target: "POST /api/orders",
        apiRequest: {
          method: "POST",
          path: "/api/orders",
          body: { items: [{ productId: 101, quantity: 1 }], couponCode: "FULL100" }
        }
      });
      expect(zeroCoupon.outcome).toMatchObject({ kind: "product_signal", signal: "http_5xx" });

      // Replay & export JSON script
      const apiReplay = await mallApiDriver.replay(mallHandle, [zeroCoupon.step], {
        allowVisualHeal: false
      });
      expect(apiReplay.succeeded).toBe(true);
      expect(apiReplay.outcome).toMatchObject({ kind: "product_signal", signal: "http_5xx" });

      const apiScript = mallApiDriver.exportScript([idor.step, zeroCoupon.step], {
        findingId: "BUG-03",
        fingerprint: "fp_abcdef012345",
        title: "0元订单触发下游支付异常",
        runId: "run_m1_api",
        round: 1
      });
      expect(apiScript.format).toBe("api-sequence-json");
      expect(JSON.parse(apiScript.content).steps).toHaveLength(2);

      const mallArtifacts = await mallApiDriver.close(mallHandle);
      const logContent = readFileSync(join(artifactsDir, mallArtifacts.apiLogs[0]!), "utf8");
      expect(logContent).not.toContain("tok_buyer_default");

      // 2. OA API critic: sensitive fields + concurrent burst export exhaustion
      const oaApiDriver = new ApiCriticDriver({
        artifactsDir,
        openapiPath: resolve(rootDir, "benchmarks/targets/bench-oa/docs/openapi.yaml"),
        roleTokens: { employee: "tok_oa_emp" }
      });
      const oaHandle = await oaApiDriver.open({
        runId: "run_m1_oa_api",
        round: 1,
        targetId: "core-api",
        baseUrl: `http://127.0.0.1:${oaPort}`,
        roles: [{ role: "employee", auth: { type: "token", header: "Authorization", envVar: "E" } }],
        egressAllowlist: ["127.0.0.1"],
        seed: 2
      });

      const approvers = await oaApiDriver.act(oaHandle, {
        role: "employee",
        action: "api_call",
        target: "GET /api/approvers",
        apiRequest: { method: "GET", path: "/api/approvers" }
      });
      const exposed = scanSensitiveFieldsInBody(approvers.observation.api?.lastBodySnippet ?? "");
      expect(exposed.map((e) => e.field)).toContain("cn_mobile_phone");
      expect(exposed.map((e) => e.field)).toContain("salary_band");

      const burst = await oaApiDriver.runConcurrentBurst(
        oaHandle,
        {
          role: "employee",
          action: "api_call",
          target: "GET /api/expenses/export",
          apiRequest: { method: "GET", path: "/api/expenses/export" }
        },
        4
      );
      expect(
        burst.some((r) => r.outcome.kind === "product_signal" && r.outcome.signal === "http_5xx")
      ).toBe(true);

      await oaApiDriver.close(oaHandle);
    } finally {
      await mallApp.close();
      await payApp.close();
      await oaApp.close();
      await mallPool.end();
      await oaPool.end();
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  }, 30000);
});
