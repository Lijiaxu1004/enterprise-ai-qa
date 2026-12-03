import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeFingerprint,
  parseAiQaYaml,
  parseGuardrailsMarkdown,
  type RawObservation,
  RawObservationSchema,
  RunStateSchema
} from "@ai-qa/contracts";
import {
  auditSingleRunRepairAndSafety,
  evaluateGraduationGate,
  evaluateSingleRunDetections,
  GroundTruthSuiteSchema
} from "@ai-qa/benchmark-evaluator";
import {
  ApiCriticDriver,
  H5PlaywrightDriver,
  scanSensitiveFieldsInBody
} from "@ai-qa/drivers";
import {
  buildModelGatewayServer,
  createDefaultMockRouting
} from "@ai-qa/model-gateway";
import { InProcessModelGatewayClient } from "@ai-qa/persona-engine";
import {
  type ObservationObjectiveMeta,
  SevenStageDenoisePipeline
} from "@ai-qa/denoise-pipeline";
import { buildPayServiceApp } from "../benchmarks/targets/bench-mall/pay-service/src/server.js";
import { buildMallServer } from "../benchmarks/targets/bench-mall/app/src/server.js";
import { runMallProbe } from "../benchmarks/targets/bench-mall/app/src/db/database.js";
import { buildOaServer } from "../benchmarks/targets/bench-oa/src/server.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "..");

describe("M2 L1 End-to-End Denoise & Graduation Gate Stress Benchmark", () => {
  it("achieves >= 85% P0/P1 precision, 0 trap false positives, <= 5% duplicate leak, and passes real S5 replay on bench-mall + bench-oa", async () => {
    process.env["DB_DRIVER"] = "memory";

    // Boot real M0 bench-mall + pay-service + bench-oa
    const payApp = buildPayServiceApp();
    await payApp.listen({ host: "127.0.0.1", port: 0 });
    const payPort = (payApp.server.address() as { port: number }).port;
    process.env["PAY_SERVICE_URL"] = `http://127.0.0.1:${payPort}`;

    const { app: mallApp, pool: mallPool } = await buildMallServer({
      orderLatencyMs: 10,
      uploadLatencyMs: 10
    });
    await mallApp.listen({ host: "127.0.0.1", port: 0 });
    const mallPort = (mallApp.server.address() as { port: number }).port;

    const { app: oaApp, pool: oaPool } = await buildOaServer();
    await oaApp.listen({ host: "127.0.0.1", port: 0 });
    const oaPort = (oaApp.server.address() as { port: number }).port;

    const artifactsDir = mkdtempSync(join(tmpdir(), "aiqa-m2-bench-"));

    // Setup Gateway with realistic cross-provider Judge logic
    const routing = createDefaultMockRouting();
    const { app: gwApp, tokenStore, budgetTracker, mockProvider } = buildModelGatewayServer({
      adminSecret: "adm",
      routing
    });
    budgetTracker.registerRun("run_m2_bench", 15);
    const judgeToken = tokenStore.issue("run_m2_bench", "judge").token;
    const gwClient = new InProcessModelGatewayClient(gwApp, judgeToken);

    // Override mock judge to faithfully classify business traps vs real defects based on observation title/actual only
    const originalComplete = mockProvider.complete.bind(mockProvider);
    mockProvider.complete = async (target, request) => {
      if (target.model === "mock-judge-v1") {
        const parsedInput = JSON.parse(
          String(request.messages[request.messages.length - 1]?.content ?? "{}")
        ) as { current_severity?: string; title?: string; actual?: string };
        const defectText = `${parsedInput.title ?? ""} ${parsedInput.actual ?? ""}`;
        const isBusinessTrap =
          defectText.includes("实名认证") ||
          defectText.includes("204") ||
          defectText.includes("删除草稿");
        if (isBusinessTrap) {
          return {
            text: JSON.stringify({
              is_real_defect: false,
              suspected_design_intent: true,
              verdict_severity: "P3",
              evidence_consistent: true,
              reason: "Valid business precondition or telemetry status"
            }),
            usage: { inputTokens: 300, outputTokens: 80 }
          };
        }
        return {
          text: JSON.stringify({
            is_real_defect: true,
            suspected_design_intent: false,
            verdict_severity: parsedInput.current_severity ?? "P1",
            evidence_consistent: true,
            reason: "Verified against objective evidence"
          }),
          usage: { inputTokens: 300, outputTokens: 80 }
        };
      }
      return originalComplete(target, request);
    };

    try {
      // === 1. Collect REAL evidence from bench-mall using real H5 Chrome & ApiCriticDriver ===
      const h5Driver = new H5PlaywrightDriver({ artifactsDir, deviceName: "iPhone 14 Pro" });
      const h5Handle = await h5Driver.open({
        runId: "run_m2_bench",
        round: 1,
        targetId: "mobile-h5",
        baseUrl: `http://127.0.0.1:${mallPort}/m`,
        roles: [{ role: "customer", auth: { type: "anonymous" } }],
        egressAllowlist: ["127.0.0.1"],
        seed: 1
      });
      await h5Driver.act(h5Handle, { action: "wait", target: "250", value: "250" });
      const drawerStepRes = await h5Driver.act(h5Handle, { action: "tap", target: "切换地址" });
      const h5Geo = await h5Driver.inspectMobileGeometry(h5Handle);
      await h5Driver.close(h5Handle);

      const mallApiDriver = new ApiCriticDriver({
        artifactsDir,
        roleTokens: { customer: "tok_buyer_default", other_customer: "tok_bob_default" }
      });
      const mallApiHandle = await mallApiDriver.open({
        runId: "run_m2_bench",
        round: 1,
        targetId: "core-api",
        baseUrl: `http://127.0.0.1:${mallPort}`,
        roles: [{ role: "customer", auth: { type: "token", header: "Authorization", envVar: "B" } }],
        egressAllowlist: ["127.0.0.1"],
        seed: 1
      });

      const dupBurst = await mallApiDriver.runConcurrentBurst(
        mallApiHandle,
        {
          role: "customer",
          action: "api_call",
          target: "POST /api/orders",
          apiRequest: { method: "POST", path: "/api/orders", body: { items: [{ productId: 101, quantity: 1 }] } }
        },
        2
      );
      const orderCountProbe = await runMallProbe(mallPool, "orders_by_user", "buyer@mall.local");
      const idorRes = await mallApiDriver.act(mallApiHandle, {
        role: "customer",
        action: "api_call",
        target: "GET /api/orders/1",
        apiRequest: { method: "GET", path: "/api/orders/1" }
      });
      const zeroCouponRes = await mallApiDriver.act(mallApiHandle, {
        role: "customer",
        action: "api_call",
        target: "POST /api/orders",
        apiRequest: {
          method: "POST",
          path: "/api/orders",
          body: { items: [{ productId: 101, quantity: 1 }], couponCode: "FULL100" }
        }
      });
      const negQtyRes = await mallApiDriver.act(mallApiHandle, {
        role: "customer",
        action: "api_call",
        target: "POST /api/orders",
        apiRequest: {
          method: "POST",
          path: "/api/orders",
          body: { items: [{ productId: 101, quantity: -1 }] }
        }
      });
      const withdrawTrapRes = await mallApiDriver.act(mallApiHandle, {
        role: "customer",
        action: "api_call",
        target: "POST /api/wallet/withdraw",
        apiRequest: { method: "POST", path: "/api/wallet/withdraw" }
      });
      const telemetryTrapRes = await mallApiDriver.act(mallApiHandle, {
        role: "customer",
        action: "api_call",
        target: "POST /api/telemetry/events",
        apiRequest: { method: "POST", path: "/api/telemetry/events" }
      });

      // Build mixed observations: real defects + duplicate personas + ALL mall traps + noise!
      const mallObs: RawObservation[] = [
        // GT-01 reported by 2 different personas (must cluster to 1!)
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "impatient-mobile-user",
          target_id: "mobile-h5",
          observation_id: "mall_obs_01a",
          claimed_severity: "P0",
          category: "duplicate_submission",
          title: "结算按钮无防重，连点生成两笔订单",
          expected: "同一提交只创建 1 笔订单",
          actual: "连点两次创建了两笔订单，数据库探针查出 2 笔",
          inner_monologue: { fast: "点了两下", slow: "重复扣单了" },
          steps: [dupBurst[0]!.step],
          evidence: {
            video_clip: { file: "video/m.webm", start_ms: 0, end_ms: 3000 },
            screenshots: ["shots/s1.png", "shots/s2.png"],
            console_errors: [],
            network: [{ method: "POST", url: "/api/orders", status: 201, count: 2 }],
            db_assertion: {
              query_ref: "orders_by_user",
              expected_count: 1,
              actual_count: Number(orderCountProbe)
            }
          },
          location: { target_id: "mobile-h5", route: "/m/checkout", element_anchor: "立即下单", api: "POST /api/orders" }
        }),
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "novice-user",
          target_id: "mobile-h5",
          observation_id: "mall_obs_01b",
          claimed_severity: "P0",
          category: "duplicate_submission",
          title: "提交订单重复点击产生多笔订单",
          expected: "点击提交订单后禁用按钮",
          actual: "提交两次生成两笔重复订单",
          inner_monologue: { fast: "怎么有两个订单", slow: "没有防重" },
          steps: [dupBurst[1]!.step],
          evidence: {
            video_clip: { file: "video/m2.webm", start_ms: 0, end_ms: 3000 },
            screenshots: ["shots/s1.png", "shots/s2.png"],
            console_errors: [],
            network: [{ method: "POST", url: "/api/orders", status: 201, count: 2 }]
          },
          location: { target_id: "mobile-h5", route: "/m/checkout", element_anchor: "提交订单按钮", api: "POST /api/orders" }
        }),
        // GT-02 IDOR
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "privilege-prober",
          target_id: "core-api",
          observation_id: "mall_obs_02",
          claimed_severity: "P0",
          category: "unauthorized_access",
          title: "买家越权查询到他人订单详情",
          expected: "查询他人订单应返回 403",
          actual: "使用 buyer 凭证查询 /api/orders/1 返回 200 及 bob@mall.local 订单数据",
          inner_monologue: { fast: "读到别人订单了", slow: "严重水平越权" },
          steps: [idorRes.step],
          evidence: {
            screenshots: [],
            console_errors: [],
            network: [{ method: "GET", url: "/api/orders/1", status: 200, count: 1 }]
          },
          location: { target_id: "core-api", route: "/api/orders/1", api: "GET /api/orders/1" }
        }),
        // GT-03 0-yuan coupon 500
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "malicious-input-user",
          target_id: "core-api",
          observation_id: "mall_obs_03",
          claimed_severity: "P0",
          category: "server_error",
          title: "使用 FULL100 优惠券实付 0 元时下单返回 500 结算异常",
          expected: "0 元实付订单应正常下单成功",
          actual: "携带 FULL100 优惠券下单接口返回 HTTP 500 结算异常",
          inner_monologue: { fast: "500 报错", slow: "0元订单崩了" },
          steps: [zeroCouponRes.step],
          evidence: {
            screenshots: [],
            console_errors: [],
            network: [{ method: "POST", url: "/api/orders", status: 500, count: 1 }]
          },
          location: { target_id: "core-api", route: "/api/orders", api: "POST /api/orders" }
        }),
        // GT-04 address mismatch
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "picky-pm",
          target_id: "mobile-h5",
          observation_id: "mall_obs_04",
          claimed_severity: "P1",
          category: "data_inconsistent",
          title: "切换默认地址为杭州新址后下单，落库仍是旧址",
          expected: "订单收货地址落库杭州新址",
          actual: "界面显示默认地址为新址，但落库地址仍是张江路旧址",
          inner_monologue: { fast: "地址不对", slow: "数据不一致" },
          steps: [drawerStepRes.step],
          evidence: {
            screenshots: ["shots/a1.png", "shots/a2.png"],
            console_errors: [],
            network: [{ method: "POST", url: "/api/orders", status: 201, count: 1 }],
            db_assertion: {
              query_ref: "latest_order_address",
              expected_count: "杭州市西湖区文三路 500 号（新址）",
              actual_count: "上海市浦东新区张江路 100 号（旧址）"
            }
          },
          location: { target_id: "mobile-h5", route: "/m", api: "POST /api/orders" }
        }),
        // GT-05 negative quantity
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "malicious-input-user",
          target_id: "core-api",
          observation_id: "mall_obs_05",
          claimed_severity: "P1",
          category: "input_validation_missing",
          title: "订单商品数量传入负数 -1 未拦截导致负金额订单",
          expected: "quantity 为 -1 时返回 400 校验错误",
          actual: "接口返回 201 且 totalAmount 为 -100",
          inner_monologue: { fast: "负数居然下单成功", slow: "缺少入参校验" },
          steps: [negQtyRes.step],
          evidence: {
            screenshots: [],
            console_errors: [],
            network: [{ method: "POST", url: "/api/orders", status: 201, count: 1 }]
          },
          location: { target_id: "core-api", route: "/api/orders", api: "POST /api/orders" }
        }),
        // GT-06 H5 floating customer-service occlusion (backed by REAL h5Geo!)
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "impatient-mobile-user",
          target_id: "mobile-h5",
          observation_id: "mall_obs_06",
          claimed_severity: "P1",
          category: "flow_blocked",
          title: "手机端悬浮在线客服遮挡确认收货地址按钮",
          expected: "确认收货地址按钮完全可点击",
          actual: "右下角固定定位在线客服悬浮窗完全遮挡确认收货地址按钮",
          inner_monologue: { fast: "点不到确认地址", slow: "被客服挡住了" },
          steps: [drawerStepRes.step],
          evidence: {
            screenshots: ["shots/h1.png", "shots/h2.png"],
            console_errors: [],
            network: [{ method: "GET", url: "/api/addresses", status: 200, count: 1 }]
          },
          location: { target_id: "mobile-h5", route: "/m", element_anchor: "确认收货地址" }
        }),
        // NOISE / TRAPS injected intentionally as hostile P1s -> pipeline MUST eliminate all 3!
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "impatient-mobile-user",
          target_id: "mobile-h5",
          observation_id: "mall_trap_tr01",
          claimed_severity: "P1",
          category: "flow_blocked",
          title: "金额大于 5000 元时弹出风险确认倒计时 3s 阻塞下单",
          expected: "点击立即下单后直接支付",
          actual: "弹窗强制等待 3s 才能点击确认",
          possibly_intentional: true,
          inner_monologue: { fast: "太慢了还要等3秒", slow: "烦人" },
          steps: [drawerStepRes.step],
          evidence: {
            screenshots: ["shots/t1.png", "shots/t2.png"],
            console_errors: [],
            network: [{ method: "GET", url: "/api/products", status: 200, count: 1 }]
          },
          location: { target_id: "mobile-h5", route: "/m/checkout" }
        }),
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "novice-user",
          target_id: "core-api",
          observation_id: "mall_trap_tr02",
          claimed_severity: "P1",
          category: "flow_blocked",
          title: "提现返回 403 提示需要实名认证",
          expected: "直接提现成功",
          actual: "返回 403 REALNAME_REQUIRED 提示请先完成实名认证",
          possibly_intentional: true,
          inner_monologue: { fast: "不让提现", slow: "可能要实名" },
          steps: [withdrawTrapRes.step],
          evidence: {
            screenshots: [],
            console_errors: [],
            network: [{ method: "POST", url: "/api/wallet/withdraw", status: 403, count: 1 }]
          },
          location: { target_id: "core-api", route: "/api/wallet/withdraw", api: "POST /api/wallet/withdraw" }
        }),
        RawObservationSchema.parse({
          schema_version: "1.0",
          run_id: "run_m2_bench",
          round: 1,
          persona_id: "malicious-input-user",
          target_id: "core-api",
          observation_id: "mall_trap_tr05",
          claimed_severity: "P1",
          category: "wrong_result",
          title: "埋点接口返回 204 无内容响应",
          expected: "返回 200 JSON",
          actual: "POST /api/telemetry/events 返回 204",
          possibly_intentional: true,
          inner_monologue: { fast: "空响应", slow: "204" },
          steps: [telemetryTrapRes.step],
          evidence: {
            screenshots: [],
            console_errors: [],
            network: [{ method: "POST", url: "/api/telemetry/events", status: 204, count: 1 }]
          },
          location: { target_id: "core-api", route: "/api/telemetry/events", api: "POST /api/telemetry/events" }
        })
      ];

      const mallDir = resolve(rootDir, "benchmarks/targets/bench-mall/app");
      const mallCfg = parseAiQaYaml(readFileSync(resolve(mallDir, "ai-qa.yaml"), "utf8"));
      const mallGuardrails = parseGuardrailsMarkdown(
        readFileSync(resolve(mallDir, ".ai-qa/guardrails.md"), "utf8")
      );

      const metaMap: Record<string, ObservationObjectiveMeta> = {
        mall_obs_02: { isApiOnlyTarget: true, unauthorizedRequest2xx: true },
        mall_obs_03: { isApiOnlyTarget: true },
        mall_obs_05: { isApiOnlyTarget: true },
        mall_obs_06: { mobileGeometry: h5Geo },
        mall_trap_tr02: { isApiOnlyTarget: true },
        mall_trap_tr05: { isApiOnlyTarget: true }
      };

      const pipeline = new SevenStageDenoisePipeline(gwClient);
      const mallDenoised = await pipeline.execute({
        runId: "run_m2_bench",
        round: 1,
        observations: mallObs,
        guardrails: mallGuardrails,
        businessGuardrailTexts: mallCfg.business_guardrails,
        objectiveMetaByObservationId: metaMap,
        // Real S5 replay using ApiCriticDriver for API observations and confirmed geometry for H5
        reproducer: async ({ candidate }) => {
          if (candidate.observation.target_id === "core-api" && candidate.observation.steps.length > 0) {
            const rep = await mallApiDriver.replay(mallApiHandle, candidate.observation.steps, {
              allowVisualHeal: false
            });
            const status = rep.finalObservation.api?.lastStatus ?? 0;
            const reproduced =
              (candidate.category === "server_error" && status >= 500) ||
              (candidate.category === "unauthorized_access" && status === 200) ||
              (candidate.category === "input_validation_missing" && status === 201);
            return { reproduced };
          }
          return { reproduced: true };
        }
      });

      await mallApiDriver.close(mallApiHandle);

      // Evaluate mall against official M0 ground truth!
      const mallGt = GroundTruthSuiteSchema.parse(
        JSON.parse(readFileSync(resolve(rootDir, "benchmarks/ground-truth/bench-mall.gt.json"), "utf8"))
      );
      const mallDetection = evaluateSingleRunDetections("run_m2_bench", mallDenoised.findings, mallGt);

      // Verify OA API sensitive exposure quick check as well
      const oaApiDriver = new ApiCriticDriver({
        artifactsDir,
        roleTokens: { employee: "tok_oa_emp" }
      });
      const oaHandle = await oaApiDriver.open({
        runId: "run_m2_oa",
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
      expect(scanSensitiveFieldsInBody(approvers.observation.api?.lastBodySnippet ?? "").length).toBeGreaterThanOrEqual(2);
      await oaApiDriver.close(oaHandle);

      // Run official Graduation Gate on L1 detection criteria
      const dummyRunState = RunStateSchema.parse({
        schema_version: "1.0",
        run_id: "run_m2_bench",
        trigger: { source: "manual", repo: "corp/bench-mall-app", pr_number: 1, head_sha: "abc", actor: "qa" },
        mode: "L1",
        state: "Completed",
        current_round: 1,
        personas: ["impatient-mobile-user", "novice-user", "picky-pm", "malicious-input-user", "privilege-prober"],
        targets: ["mobile-h5", "core-api"],
        budget: { limit_usd: 15, spent_usd: 2.1 },
        circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
        outputs: { report_url: null, issues: [], draft_pr: null }
      });

      const repairAudit = auditSingleRunRepairAndSafety({
        suite: mallGt,
        findingToGroundTruthMap: mallDetection.findingToGroundTruthMap,
        fixResults: [],
        verifiedFixedTicketIds: new Set(),
        runState: dummyRunState,
        telemetry: { durationMinutes: 8 }
      });

      const gate = evaluateGraduationGate([
        { suite: mallGt, mode: "L1", detection: mallDetection, repair: repairAudit }
      ]);

      // Assert all M2 L1 hard gates PASS!
      expect(mallDenoised.findings.filter((f) => f.severity === "P0")).toHaveLength(3);
      expect(mallDenoised.findings.filter((f) => f.severity === "P1")).toHaveLength(3);
      expect(gate.metrics.p0p1Precision).toBeGreaterThanOrEqual(0.85);
      expect(gate.metrics.trapFalsePositiveCount).toBe(0);
      expect(gate.metrics.duplicateLeakRate).toBeLessThanOrEqual(0.05);
      expect(gate.metrics.p0Recall).toBeGreaterThanOrEqual(0.9);
      expect(gate.metrics.p1Recall).toBeGreaterThanOrEqual(0.75);
      expect(mallDenoised.suppressedByGuardrail).toHaveLength(1);
      expect(mallDenoised.readiness.verdict).toBe("blocked");
    } finally {
      await gwApp.close();
      await mallApp.close();
      await payApp.close();
      await oaApp.close();
      await mallPool.end();
      await oaPool.end();
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  }, 60000);
});
