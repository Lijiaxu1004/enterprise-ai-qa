import { describe, expect, it } from "vitest";
import {
  computeFingerprint,
  FindingSchema,
  parseGuardrailsMarkdown,
  type RawObservation,
  RawObservationSchema
} from "@ai-qa/contracts";
import {
  buildModelGatewayServer,
  createDefaultMockRouting
} from "@ai-qa/model-gateway";
import { InProcessModelGatewayClient } from "@ai-qa/persona-engine";
import {
  CalibrationTracker,
  SevenStageDenoisePipeline
} from "../src/index.js";

function makeObs(overrides: Partial<RawObservation> = {}): RawObservation {
  return RawObservationSchema.parse({
    schema_version: "1.0",
    run_id: "run_denoise_unit",
    round: 1,
    persona_id: "impatient-mobile-user",
    target_id: "mobile-h5",
    observation_id: "obs_0001",
    claimed_severity: "P0",
    category: "server_error",
    title: "点击下单后接口返回 500",
    expected: "点击立即下单后正常返回成功页面",
    actual: "点击立即下单后返回 HTTP 500 结算异常",
    possibly_intentional: false,
    inner_monologue: { fast: "报错了", slow: "完全没法下单" },
    steps: [
      {
        index: 0,
        action: "tap",
        target: "立即下单按钮",
        value: null,
        timestamp_ms: 1000,
        screenshot_before: "shots/b.png",
        screenshot_after: "shots/a.png"
      }
    ],
    evidence: {
      video_clip: { file: "video/run.webm", start_ms: 0, end_ms: 4000 },
      screenshots: ["shots/b.png", "shots/a.png"],
      console_errors: [],
      network: [{ method: "POST", url: "/api/orders", status: 500, count: 1 }]
    },
    location: {
      target_id: "mobile-h5",
      route: "/m/checkout",
      element_anchor: "立即下单按钮",
      api: "POST /api/orders"
    },
    ...overrides
  });
}

describe("@ai-qa/denoise-pipeline", () => {
  it("runs S1-S7 to strip code guesses, block fake server_error, block unauthorized judge upgrades, cluster duplicates, and downgrade single-persona P2", async () => {
    const { app, tokenStore, budgetTracker, mockProvider } = buildModelGatewayServer({
      adminSecret: "adm",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_u", 10);
    const tok = tokenStore.issue("run_u", "judge").token;
    const gwClient = new InProcessModelGatewayClient(app, tok);

    // Judge tries to aggressively upgrade everything to P0 -> code-level anti-upgrade lock must stop upgrade on non-objective observations!
    mockProvider.configureModel("mock-judge-v1", {
      fixedOutputText: JSON.stringify({
        is_real_defect: true,
        suspected_design_intent: false,
        verdict_severity: "P0",
        evidence_consistent: true,
        reason: "confirmed"
      })
    });

    const guardrails = parseGuardrailsMarkdown(`# AI QA Guardrails
## GR-001 大额订单二次确认属于合规风控设计
\`\`\`yaml
id: GR-001
type: design_intent
applies_to:
  route: "/m/checkout"
  category:
    - flow_blocked
  fingerprint: null
effect: suppress
source: "风控规范"
\`\`\`
大额风控确认不得报错。
`);

    const observations: RawObservation[] = [
      // 1. Valid P0 server_error from persona A
      makeObs({ observation_id: "obs_real_1", persona_id: "impatient-mobile-user" }),
      // 2. Duplicate same bug from persona B (different dynamic route ID & synonym anchor)
      makeObs({
        observation_id: "obs_real_2",
        persona_id: "novice-user",
        location: {
          target_id: "mobile-h5",
          route: "/m/checkout/99123",
          element_anchor: "提交订单",
          api: "POST /api/orders"
        }
      }),
      // 3. Pure code-guessing actual -> S1 must reject
      makeObs({
        observation_id: "obs_code_guess",
        actual: "可能是因为后端代码 SQL 语句空指针崩溃。"
      }),
      // 4. Claimed server_error WITHOUT any 5xx network log -> S3 must reject
      makeObs({
        observation_id: "obs_fake_500",
        evidence: {
          video_clip: { file: "video/run.webm", start_ms: 0, end_ms: 4000 },
          screenshots: ["shots/b.png", "shots/a.png"],
          console_errors: [],
          network: [{ method: "POST", url: "/api/orders", status: 200, count: 1 }]
        }
      }),
      // 5. Guardrail-suppressed compliance modal -> S2 must suppress
      makeObs({
        observation_id: "obs_trap_gr001",
        category: "flow_blocked",
        claimed_severity: "P1",
        title: "大额风险确认框阻塞提交"
      }),
      // 6. Single-persona subjective P2 misleading_copy (no S3 objective signal) -> S4 anti-upgrade lock blocks P0 upgrade, S6 P2 consensus downgrades to P3!
      makeObs({
        observation_id: "obs_single_p2",
        persona_id: "picky-pm",
        claimed_severity: "P2",
        category: "misleading_copy",
        title: "按钮文案不够亲切",
        actual: "按钮文案写得比较生硬",
        location: { target_id: "mobile-h5", route: "/m/profile", element_anchor: "编辑资料" }
      })
    ];

    try {
      const pipeline = new SevenStageDenoisePipeline(gwClient);
      const res = await pipeline.execute({
        runId: "run_u",
        round: 1,
        observations,
        guardrails,
        businessGuardrailTexts: ["大额订单二次确认属于合规风控设计"],
        reproducer: async () => ({ reproduced: true })
      });

      // S2 suppressed obs_trap_gr001
      expect(res.suppressedByGuardrail.map((s) => s.observationId)).toContain("obs_trap_gr001");

      // S1 rejected obs_code_guess, S3 rejected obs_fake_500
      expect(
        res.rejectedObservations.some((r) => r.observationId === "obs_code_guess" && r.stage === "S1")
      ).toBe(true);
      expect(
        res.rejectedObservations.some((r) => r.observationId === "obs_fake_500" && r.stage === "S3")
      ).toBe(true);

      // S6 merged obs_real_1 + obs_real_2 into 1 P0 Finding, and downgraded obs_single_p2 to P3!
      expect(res.findings).toHaveLength(2);
      const p0 = res.findings.find((f) => f.severity === "P0")!;
      expect(p0.cluster.personas.sort()).toEqual(["impatient-mobile-user", "novice-user"]);

      const p3 = res.findings.find((f) => f.severity === "P3")!;
      expect(p3.category).toBe("misleading_copy");
      expect(
        res.auditTrail.some((e) => e.stage === "S4" && e.reason.includes("Blocked judge upgrade"))
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("handles S7 regression escalation and ignored suppression across rounds", async () => {
    const { app, tokenStore, budgetTracker, mockProvider } = buildModelGatewayServer({
      adminSecret: "adm",
      routing: createDefaultMockRouting()
    });
    budgetTracker.registerRun("run_s7", 5);
    const tok = tokenStore.issue("run_s7", "judge").token;
    const gwClient = new InProcessModelGatewayClient(app, tok);
    mockProvider.configureModel("mock-judge-v1", {
      fixedOutputText: JSON.stringify({
        is_real_defect: true,
        suspected_design_intent: false,
        verdict_severity: "P1",
        evidence_consistent: true,
        reason: "ok"
      })
    });

    const obsFixedBefore = makeObs({
      observation_id: "obs_reg",
      claimed_severity: "P1",
      category: "server_error"
    });
    const fp = computeFingerprint({
      targetId: obsFixedBefore.target_id,
      route: obsFixedBefore.location.route,
      elementAnchor: obsFixedBefore.location.element_anchor,
      api: obsFixedBefore.location.api,
      category: obsFixedBefore.category
    });

    const prevFixed = FindingSchema.parse({
      schema_version: "1.0",
      finding_id: "BUG-07",
      fingerprint: fp,
      severity: "P1",
      category: "server_error",
      title: "prev fixed",
      status: "fixed",
      reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
      cluster: { observation_ids: ["old_1"], personas: ["novice-user"] },
      canonical_steps: obsFixedBefore.steps,
      evidence: obsFixedBefore.evidence,
      location: { target_id: "mobile-h5", route: "/m/checkout", api: "POST /api/orders" },
      expected: "201",
      actual: "500",
      history: [{ round: 1, status: "fixed" }]
    });

    try {
      const pipeline = new SevenStageDenoisePipeline(gwClient);
      const res = await pipeline.execute({
        runId: "run_s7",
        round: 2,
        observations: [obsFixedBefore],
        guardrails: [],
        businessGuardrailTexts: [],
        previousFindings: [prevFixed],
        reproducer: async () => ({ reproduced: true })
      });

      expect(res.findings).toHaveLength(1);
      expect(res.findings[0]?.finding_id).toBe("BUG-07");
      expect(res.findings[0]?.status).toBe("regressed");
      expect(res.findings[0]?.severity).toBe("P0");
    } finally {
      await app.close();
    }
  });

  it("calibrates precision sliding window (<60% tightens, >=80% relaxes)", () => {
    const tracker = new CalibrationTracker(20);
    // 10 true positives + 10 false positives = 50% (< 60%) -> tightens
    for (let i = 0; i < 10; i++) {
      tracker.record({
        project: "bench-oa",
        category: "misleading_copy",
        personaId: "picky-pm",
        action: "fix_pr_merged",
        timestamp: new Date().toISOString()
      });
      tracker.record({
        project: "bench-oa",
        category: "misleading_copy",
        personaId: "picky-pm",
        action: "slash_ignore",
        timestamp: new Date().toISOString()
      });
    }

    const adj1 = tracker.evaluateProjectCategory("bench-oa", "misleading_copy");
    expect(adj1.tightened).toBe(true);
    expect(adj1.policy).toBe("require_p2_reproduction_or_downgrade");

    // Push 18 true positives -> window becomes 18/20 = 90% (>= 80%) -> relaxes!
    for (let i = 0; i < 18; i++) {
      tracker.record({
        project: "bench-oa",
        category: "misleading_copy",
        personaId: "picky-pm",
        action: "issue_closed_by_pr",
        timestamp: new Date().toISOString()
      });
    }

    const adj2 = tracker.evaluateProjectCategory("bench-oa", "misleading_copy");
    expect(adj2.tightened).toBe(false);
    expect(adj2.policy).toBe("normal");
  });
});
