import { readdirSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  appendGuardrailToMarkdown,
  calculateReadinessScore,
  canTransitionFindingStatus,
  checkSeverityEvidenceRequirements,
  computeFingerprint,
  FindingSchema,
  parseGuardrailsMarkdown,
  PersonaSchema,
  projectFindingsToFixTicket,
  validateComposeSecurity
} from "../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const personasDir = resolve(currentDir, "../../../configs/personas");

describe("@ai-qa/contracts", () => {
  it("validates all 5 built-in standard personas", () => {
    const files = readdirSync(personasDir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(5);

    for (const file of files) {
      const raw = JSON.parse(readFileSync(resolve(personasDir, file), "utf8"));
      const parsed = PersonaSchema.parse(raw);
      expect(parsed.schema_version).toBe("1.0");
    }
  });

  it("enforces objective evidence gate requirements and downgrades missing-evidence claims", () => {
    const step = {
      index: 0,
      action: "click" as const,
      target: "提交订单按钮",
      value: null,
      timestamp_ms: 1200,
      screenshot_before: "shots/b.png",
      screenshot_after: "shots/a.png"
    };

    // Claiming P0 without video_clip or logs -> downgrades to P2
    const res1 = checkSeverityEvidenceRequirements("P0", [step], {
      screenshots: ["shots/a.png"],
      console_errors: [],
      network: []
    });
    expect(res1.valid).toBe(false);
    expect(res1.maxAllowedSeverity).toBe("P2");
    expect(res1.missing).toContain("video_clip");

    // Full P0 evidence passes
    const res2 = checkSeverityEvidenceRequirements("P0", [step], {
      video_clip: { file: "video/run.webm", start_ms: 0, end_ms: 5000 },
      screenshots: ["shots/b.png", "shots/a.png"],
      console_errors: [],
      network: [{ method: "POST", url: "/api/orders", status: 500, count: 1 }]
    });
    expect(res2.valid).toBe(true);
    expect(res2.maxAllowedSeverity).toBe("P0");
  });

  it("projects Finding to FixTicket (qa_feedback.json) while stripping persona and evaluation fields", () => {
    const fp = computeFingerprint({
      targetId: "mobile-h5",
      route: "/m/checkout/99281",
      elementAnchor: "立即下单按钮",
      api: "POST /api/orders",
      category: "duplicate_submission"
    });

    const finding = FindingSchema.parse({
      schema_version: "1.0",
      finding_id: "BUG-01",
      fingerprint: fp,
      severity: "P0",
      category: "duplicate_submission",
      title: "订单重复提交产生多笔记录",
      status: "confirmed",
      reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
      cluster: {
        observation_ids: ["obs_1", "obs_2"],
        personas: ["impatient-mobile-user", "novice-user"]
      },
      canonical_steps: [
        {
          index: 1,
          action: "tap",
          target: "立即下单按钮",
          value: null,
          timestamp_ms: 4200,
          resolved: {
            strategy: "role",
            locator: "getByRole('button', { name: '立即下单' })",
            confidence: 0.96,
            resolved_by: "ai"
          }
        }
      ],
      evidence: {
        video_clip: { file: "v.webm", start_ms: 1000, end_ms: 6000 },
        screenshots: ["s1.png", "s2.png"],
        console_errors: [],
        network: [{ method: "POST", url: "/api/orders", status: 201, count: 2 }]
      },
      location: {
        target_id: "mobile-h5",
        route: "/m/checkout",
        element_anchor: "立即下单按钮",
        api: "POST /api/orders"
      },
      expected: "同一提交只创建一笔订单",
      actual: "连续点击创建了两笔订单",
      guardrail_refs: ["GR-001"],
      critic_scores: {
        functional: 1,
        usability: 2,
        data_integrity: 1,
        compliance: 5
      },
      history: [{ round: 1, status: "confirmed" }]
    });

    const projected = projectFindingsToFixTicket({
      runId: "run_001",
      round: 1,
      repairScope: {
        writable_repo: "corp/bench-mall-app",
        allowed_paths: ["src/**"],
        forbidden_paths: ["src/auth/**"],
        readonly_repos: ["corp/bench-mall-pay"]
      },
      findings: [finding]
    });

    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("impatient-mobile-user");
    expect(serialized).not.toContain("critic_scores");
    expect(serialized).not.toContain("guardrail_refs");
    expect(serialized).not.toContain("getByRole");
    expect(projected.tickets).toHaveLength(1);
    expect(projected.tickets[0]?.ticket_id).toBe("BUG-01");
  });

  it("produces identical fingerprints across dynamic route IDs and button synonyms", () => {
    const fp1 = computeFingerprint({
      targetId: "mobile-h5",
      route: "/m/orders/100239",
      elementAnchor: "提交订单按钮",
      api: "POST /api/orders/100239",
      category: "duplicate_submission"
    });
    const fp2 = computeFingerprint({
      targetId: "mobile-h5",
      route: "/m/orders/ord_88ab12cd",
      elementAnchor: "立即下单",
      api: "post /api/orders/550e8400-e29b-41d4-a716-446655440000",
      category: "duplicate_submission"
    });
    expect(fp1).toBe(fp2);
  });

  it("parses and appends guardrails.md entries losslessly", () => {
    const initial = `# AI QA Guardrails

## GR-001 大额订单二次确认属于合规设计

\`\`\`yaml
id: GR-001
type: design_intent
applies_to:
  route: "/checkout"
  category:
    - feedback_missing
  fingerprint: null
effect: suppress
source: "PR #12"
\`\`\`

金额大于 5000 元必须二次确认。
`;

    const updated = appendGuardrailToMarkdown(initial, {
      heading: "历史文案忽略",
      rule: {
        type: "false_positive",
        applies_to: {
          route: "/expenses",
          category: ["misleading_copy"],
          fingerprint: "fp_112233445566"
        },
        effect: "suppress",
        source: "PR #45 /ai-qa ignore by zhangsan"
      },
      notes: "内部约定术语，无需修改。"
    });

    const parsed = parseGuardrailsMarkdown(updated);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.rule.id).toBe("GR-002");
    expect(parsed[1]?.rule.applies_to.fingerprint).toBe("fp_112233445566");
  });

  it("blocks dangerous Docker Compose configurations", () => {
    const unsafeCompose = `
services:
  app:
    image: node:22
    privileged: true
    network_mode: host
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
`;
    const check = validateComposeSecurity(unsafeCompose);
    expect(check.safe).toBe(false);
    expect(check.violations.length).toBeGreaterThanOrEqual(3);
  });

  it("validates lifecycle transitions and readiness score calculation", () => {
    expect(canTransitionFindingStatus("confirmed", "in_fix")).toBe(true);
    expect(canTransitionFindingStatus("rejected", "in_fix")).toBe(false);

    const scoreRes = calculateReadinessScore([], [
      {
        scores: { functional: 5, usability: 4, data_integrity: 5, compliance: 5 },
        weights: { functional: 0.25, usability: 0.25, data_integrity: 0.25, compliance: 0.25 }
      }
    ]);
    expect(scoreRes.verdict).toBe("ready");
    expect(scoreRes.readinessScore).toBeGreaterThanOrEqual(90);
  });
});
