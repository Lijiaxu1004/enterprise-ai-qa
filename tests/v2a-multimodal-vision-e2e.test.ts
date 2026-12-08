import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PersonaSchema, RawObservationSchema } from "@ai-qa/contracts";
import { SevenStageDenoisePipeline } from "@ai-qa/denoise-pipeline";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  isVisionCapableTarget,
  type MessageContentPart
} from "@ai-qa/model-gateway";
import {
  CriticAnalyzer,
  InProcessModelGatewayClient,
  loadEvidenceImageParts
} from "@ai-qa/persona-engine";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "..");

describe("V2-A Multimodal Vision Critic & Independent Judge E2E", () => {
  it("detects vision capability accurately across DeepSeek-only and hybrid vision routing", () => {
    const dsOnly = createRoutingFromEnv({ DEEPSEEK_API_KEY: "sk-ds-demo" });
    expect(isVisionCapableTarget(dsOnly.fast.primary)).toBe(false);
    expect(isVisionCapableTarget(dsOnly.reasoning.primary)).toBe(false);
    expect(isVisionCapableTarget(dsOnly.judge.primary)).toBe(false);

    const hybridVision = createRoutingFromEnv({
      DEEPSEEK_API_KEY: "sk-ds-demo",
      VISION_API_KEY: "sk-qwen-vl-demo",
      VISION_BASE_URL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      VISION_MODEL: "qwen-vl-max"
    });
    expect(isVisionCapableTarget(hybridVision.fast.primary)).toBe(false);
    expect(isVisionCapableTarget(hybridVision.reasoning.primary)).toBe(true);
    expect(hybridVision.reasoning.primary.model).toBe("qwen-vl-max");
    expect(isVisionCapableTarget(hybridVision.judge.primary)).toBe(true);
  });

  it("loads valid screenshot artifacts safely into base64 image parts and blocks path traversal", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aiqa-v2a-shots-"));
    try {
      mkdirSync(join(tmpDir, "shots"), { recursive: true });
      writeFileSync(join(tmpDir, "shots/screen_1.png"), Buffer.from(TINY_PNG_BASE64, "base64"));

      const loaded = loadEvidenceImageParts(
        ["shots/screen_1.png", "../../package.json", "shots/missing.png"],
        { artifactsDir: tmpDir, maxImages: 3 }
      );
      expect(loaded.attachedFiles).toEqual(["shots/screen_1.png"]);
      expect(loaded.parts).toHaveLength(1);
      expect(loaded.parts[0]).toMatchObject({
        type: "image_base64",
        mimeType: "image/png",
        data: TINY_PNG_BASE64
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("sends real image_base64 parts to Critic & S4 Judge and rejects text-vs-screenshot hallucinations", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aiqa-v2a-e2e-"));
    mkdirSync(join(tmpDir, "shots"), { recursive: true });
    writeFileSync(join(tmpDir, "shots/header_overlap.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
    writeFileSync(join(tmpDir, "shots/healthy_page.png"), Buffer.from(TINY_PNG_BASE64, "base64"));

    const routing = createDefaultMockRouting();
    const { app: gwApp, tokenStore, budgetTracker, mockProvider } = buildModelGatewayServer({
      adminSecret: "v2a-adm",
      routing
    });
    budgetTracker.registerRun("run_v2a", 5);
    const criticToken = tokenStore.issue("run_v2a", "critic").token;
    const judgeToken = tokenStore.issue("run_v2a", "judge").token;
    const criticClient = new InProcessModelGatewayClient(gwApp, criticToken);
    const judgeClient = new InProcessModelGatewayClient(gwApp, judgeToken);

    let criticSawImage = false;
    let judgeSawImageCount = 0;

    const origComplete = mockProvider.complete.bind(mockProvider);
    mockProvider.complete = async (target, request) => {
      const userMsg = request.messages[request.messages.length - 1];
      const parts = Array.isArray(userMsg?.content)
        ? (userMsg.content as MessageContentPart[])
        : [];
      const hasImage = parts.some((p) => p.type === "image_base64");
      const textBody = parts.find((p) => p.type === "text")?.text ?? String(userMsg?.content ?? "");

      if (target.model === "mock-reasoning-v1") {
        if (hasImage) criticSawImage = true;
        return {
          text:
            "```json\n" +
            JSON.stringify({
              observations: [
                {
                  claimed_severity: "P2",
                  category: "layout_broken",
                  title: "顶部同步提示条遮挡品牌 Logo",
                  expected: "提示条不遮挡顶部导航栏",
                  actual: "截图中白色状态条覆盖了左上角 Logo",
                  possibly_intentional: false,
                  inner_monologue: { fast: "Logo被挡住了", slow: "布局层级冲突" },
                  step_indices: [0],
                  location: { route: "/?page=assistant", element_anchor: "header_logo" }
                }
              ],
              goal_scores: {
                functional: { score: 5, rationale: "步骤0功能正常" },
                usability: { score: 3, rationale: "步骤0顶栏遮挡影响观感" },
                data_integrity: { score: 5, rationale: "步骤0数据正常" },
                compliance: { score: 5, rationale: "步骤0无合规问题" }
              }
            }) +
            "\n```",
          usage: { inputTokens: 600, outputTokens: 180 }
        };
      }

      if (target.model === "mock-judge-v1") {
        if (hasImage) judgeSawImageCount += 1;
        const parsedInput = JSON.parse(textBody) as { title?: string; actual?: string };
        const isHallucinatedBlank = (parsedInput.title ?? "").includes("白屏");
        return {
          text: JSON.stringify({
            is_real_defect: !isHallucinatedBlank,
            suspected_design_intent: false,
            verdict_severity: isHallucinatedBlank ? "P3" : "P2",
            evidence_consistent: !isHallucinatedBlank,
            reason: isHallucinatedBlank
              ? "Screenshot clearly shows normal UI rendering; blank page claim contradicts image"
              : "Visual overlap confirmed in attached screenshot"
          }),
          usage: { inputTokens: 500, outputTokens: 90 }
        };
      }

      return origComplete(target, request);
    };

    try {
      const persona = PersonaSchema.parse(
        JSON.parse(readFileSync(resolve(rootDir, "configs/personas/picky-pm.json"), "utf8"))
      );
      const critic = new CriticAnalyzer(criticClient);
      const criticOut = await critic.analyze({
        runId: "run_v2a",
        round: 1,
        targetId: "pc-web",
        persona,
        goalText: "检查页面视觉布局与遮挡问题",
        businessGuardrails: [],
        triggerReason: "goal_completed",
        stepsHistory: [
          {
            step: {
              index: 0,
              action: "navigate",
              target: "/?page=assistant",
              value: null,
              timestamp_ms: 1000,
              screenshot_after: "shots/header_overlap.png"
            },
            expect: "导航栏清晰展示",
            outcomeDetail: "ok"
          }
        ],
        latestEvidence: {
          screenshots: ["shots/header_overlap.png"],
          console_errors: [],
          network: []
        },
        observationIdPrefix: "obs_pm",
        observationCounterStart: 0,
        artifactsDir: tmpDir,
        enableVision: true
      });

      expect(criticSawImage).toBe(true);
      expect(criticOut.observations).toHaveLength(1);
      expect(criticOut.observations[0]?.title).toContain("遮挡");

      // Add a hallucinated blank-page observation backed by healthy_page.png -> S4 Judge must reject via vision!
      const hallucinatedObs = RawObservationSchema.parse({
        schema_version: "1.0",
        run_id: "run_v2a",
        round: 1,
        persona_id: "novice-user",
        target_id: "pc-web",
        observation_id: "obs_hallucinated_blank",
        claimed_severity: "P0",
        category: "crash_or_blank",
        title: "页面完全白屏无法操作",
        expected: "正常显示表单",
        actual: "页面白屏无内容",
        inner_monologue: { fast: "好像白屏了", slow: "误报测试" },
        steps: [
          {
            index: 0,
            action: "navigate",
            target: "/",
            value: null,
            timestamp_ms: 1000,
            screenshot_after: "shots/healthy_page.png"
          }
        ],
        evidence: {
          video_clip: { file: "v.webm", start_ms: 0, end_ms: 2000 },
          screenshots: ["shots/healthy_page.png", "shots/healthy_page.png"],
          console_errors: [{ level: "pageerror", text: "minor warning", timestamp_ms: 1000 }],
          network: []
        },
        location: { target_id: "pc-web", route: "/" }
      });

      const pipeline = new SevenStageDenoisePipeline(judgeClient);
      const denoised = await pipeline.execute({
        runId: "run_v2a",
        round: 1,
        observations: [criticOut.observations[0]!, hallucinatedObs],
        guardrails: [],
        businessGuardrailTexts: [],
        artifactsDir: tmpDir,
        enableVisionJudge: true,
        reproducer: async () => ({ reproduced: true })
      });

      expect(judgeSawImageCount).toBe(2);
      // Hallucinated blank-page claim rejected at S4! Only the real visual overlap survives.
      expect(denoised.findings).toHaveLength(1);
      expect(denoised.findings[0]?.title).toContain("遮挡");
      expect(
        denoised.rejectedObservations.some(
          (r) => r.observationId === "obs_hallucinated_blank" && r.stage === "S4"
        )
      ).toBe(true);
    } finally {
      await gwApp.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
