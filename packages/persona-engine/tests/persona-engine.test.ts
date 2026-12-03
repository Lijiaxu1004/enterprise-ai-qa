import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Action,
  type ActionResult,
  type Driver,
  type DriverCapabilities,
  type Observation,
  parseAiQaYaml,
  PersonaSchema,
  type RegressionScript,
  type ReplayResult,
  type SessionArtifacts,
  type SessionHandle,
  type SessionSpec,
  type Step
} from "@ai-qa/contracts";
import {
  buildModelGatewayServer,
  createDefaultMockRouting
} from "@ai-qa/model-gateway";
import {
  CoverageLedger,
  InProcessModelGatewayClient,
  PersonaAgentRunner,
  PromptLibrary,
  sanitizeGoalScores,
  SpecExtractor
} from "../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "../../..");

class StubDriver implements Driver {
  readonly kind = "web-playwright" as const;
  private stepIdx = 0;
  public nextOutcome5xx = false;

  capabilities(): DriverCapabilities {
    return {
      visual: true,
      multiRole: false,
      networkThrottle: false,
      cpuThrottle: false,
      deviceEmulation: false,
      touch: false,
      clockControl: false,
      actions: ["click", "type", "navigate"]
    };
  }

  async open(spec: SessionSpec): Promise<SessionHandle> {
    return {
      sessionId: "stub_1",
      driverKind: this.kind,
      targetId: spec.targetId,
      activeRole: "customer"
    };
  }

  async observe(): Promise<Observation> {
    return {
      url: "http://app:3000/m/checkout",
      title: "Checkout",
      a11yTree: [{ role: "button", name: "立即下单", disabled: false }],
      visibleText: "结算页 立即下单",
      pendingRequests: 0,
      deltas: { console: [], network: [], dialogs: [], navigations: [] },
      timing: { sinceLastActionMs: 100 }
    };
  }

  async act(_h: SessionHandle, action: Action): Promise<ActionResult> {
    const idx = this.stepIdx++;
    const obs = await this.observe();
    const is5xx = this.nextOutcome5xx;
    if (is5xx) {
      obs.deltas.network.push({
        method: "POST",
        url: "/api/orders",
        status: 500,
        count: 1
      });
    }
    const step: Step = {
      index: idx,
      action: action.action,
      target: action.target,
      value: action.value ?? null,
      timestamp_ms: idx * 500,
      screenshot_before: `shots/s${idx}_b.png`,
      screenshot_after: `shots/s${idx}_a.png`
    };
    return {
      outcome: is5xx
        ? { kind: "product_signal", signal: "http_5xx", detail: "POST /api/orders -> 500" }
        : { kind: "ok" },
      step,
      observation: obs
    };
  }

  async replay(): Promise<ReplayResult> {
    return {
      succeeded: true,
      failedStepIndex: null,
      healedCount: 0,
      outcome: { kind: "ok" },
      finalObservation: await this.observe()
    };
  }

  exportScript(): RegressionScript {
    return {
      fingerprint: "fp_000000000000",
      driverKind: this.kind,
      format: "playwright-ts",
      filename: "stub.spec.ts",
      content: ""
    };
  }

  async close(): Promise<SessionArtifacts> {
    return {
      traces: [],
      videos: [],
      harFiles: [],
      screenshots: [],
      apiLogs: [],
      blockedEgressUrls: []
    };
  }
}

describe("@ai-qa/persona-engine", () => {
  it("loads all 4 versioned prompts with deterministic SHA fingerprints", () => {
    const lib = new PromptLibrary();
    const versions = lib.getVersionFingerprints();
    expect(Object.keys(versions)).toEqual([
      "spec_extractor",
      "persona_fast_think",
      "critic_slow_think",
      "independent_judge",
      "fixer_agent"
    ]);
    expect(versions["critic_slow_think"]).toMatch(/^1\.0\.0#[a-f0-9]{8}$/);
  });

  it("extracts black-box goals while preserving mandatory ai-qa.yaml business_guardrails", async () => {
    const { app, tokenStore, budgetTracker } = buildModelGatewayServer({
      adminSecret: "adm",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_spec", 5);
    const tok = tokenStore.issue("run_spec", "orchestrator").token;
    const gwClient = new InProcessModelGatewayClient(app, tok);

    try {
      const mallCfg = parseAiQaYaml(
        readFileSync(resolve(rootDir, "benchmarks/targets/bench-mall/app/ai-qa.yaml"), "utf8")
      );
      const extractor = new SpecExtractor(gwClient);
      const spec = await extractor.extract({
        aiQaConfig: mallCfg,
        userObjectives: ["在手机端完成商品下单与地址切换"],
        changedFilePaths: ["src/server.ts", "web/checkout/App.tsx"]
      });

      expect(spec.exploration_goals.length).toBeGreaterThanOrEqual(1);
      expect(spec.business_guardrails.length).toBe(mallCfg.business_guardrails.length);
      expect(spec.change_focus).toContain("订单与结算流程");
    } finally {
      await app.close();
    }
  });

  it("enforces fallback score 3 when Critic omits rationale and detects abandonment/stuck loops", async () => {
    const sanitized = sanitizeGoalScores({
      functional: { score: 1, rationale: "步骤 2 报错 500 阻断提交" },
      usability: { score: 5, rationale: "" }, // missing rationale -> must fallback to 3
      data_integrity: { score: 2, rationale: "订单数量重复" },
      compliance: { score: 5, rationale: "无合规违规" }
    });
    expect(sanitized).toEqual({
      functional: 1,
      usability: 3,
      data_integrity: 2,
      compliance: 5
    });

    const { app, tokenStore, budgetTracker, mockProvider } = buildModelGatewayServer({
      adminSecret: "adm",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_loop", 5);
    const tok = tokenStore.issue("run_loop", "tester").token;
    const gwClient = new InProcessModelGatewayClient(app, tok);

    // Script fast-think to keep clicking same button with +3 frustration & Critic returning observation
    mockProvider.configureModel("mock-fast-v1", {
      fixedOutputText: JSON.stringify({
        thought: "点立即下单",
        action: { action: "click", target: "立即下单" },
        expect: "跳转到支付成功页",
        frustration_delta: 3,
        want_screenshot: false,
        goal_completed: false
      })
    });
    mockProvider.configureModel("mock-reasoning-v1", {
      fixedOutputText: JSON.stringify({
        observations: [
          {
            claimed_severity: "P0",
            category: "server_error",
            title: "提交订单接口返回 500 报错",
            expected: "订单提交返回 201",
            actual: "点击提交订单后接口返回 HTTP 500",
            possibly_intentional: false,
            inner_monologue: { fast: "怎么 500 了", slow: "彻底下单失败" },
            step_indices: [0],
            location: { route: "/m/checkout", element_anchor: "立即下单", api: "POST /api/orders" }
          }
        ]
      })
    });

    const persona = PersonaSchema.parse(
      JSON.parse(
        readFileSync(resolve(rootDir, "configs/personas/impatient-mobile-user.json"), "utf8")
      )
    );
    const goal = {
      id: "G1",
      goal: "手机端下单",
      priority: "high" as const,
      roles: ["customer"],
      targets: ["mobile-h5"]
    };
    const ledger = new CoverageLedger([goal], ["/m/checkout", "/m/address"]);
    const driver = new StubDriver();
    driver.nextOutcome5xx = true;
    const handle = await driver.open({
      runId: "run_loop",
      round: 1,
      targetId: "mobile-h5",
      baseUrl: "http://app:3000/m",
      roles: [{ role: "customer", auth: { type: "anonymous" } }],
      egressAllowlist: ["app"],
      seed: 1
    });

    try {
      const runner = new PersonaAgentRunner(gwClient);
      const result = await runner.runGoal({
        runId: "run_loop",
        round: 1,
        targetId: "mobile-h5",
        persona,
        goal,
        businessGuardrails: [],
        driver,
        sessionHandle: handle,
        ledger,
        maxStepsOverride: 5
      });

      // Each step adds +3 (delta) + 3 (5xx penalty) = 6 -> hits 10 on step 2 -> abandoned!
      expect(result.abandoned).toBe(true);
      expect(result.finalFrustration).toBe(10);
      expect(result.observations.length).toBeGreaterThanOrEqual(1);
      expect(ledger.snapshot().abandonments).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
