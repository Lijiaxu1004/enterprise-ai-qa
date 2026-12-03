import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildModelGatewayServer,
  createDefaultMockRouting,
  createRoutingFromEnv,
  type TierRoutingMap
} from "@ai-qa/model-gateway";
import { InProcessModelGatewayClient } from "@ai-qa/persona-engine";
import { parseAiQaYaml, parseGuardrailsMarkdown } from "@ai-qa/contracts";
import { SevenStageDenoisePipeline } from "../pipeline.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "../../../..");

function buildLiveRoutingFromEnv(): TierRoutingMap {
  const deepseekKey = process.env["DEEPSEEK_API_KEY"];
  const anthropicKey = process.env["ANTHROPIC_API_KEY"];
  const geminiKey = process.env["GEMINI_API_KEY"];
  const openaiKey = process.env["OPENAI_API_KEY"];

  if (!deepseekKey && !anthropicKey && !geminiKey && !openaiKey) {
    throw new Error(
      "Live mode requires at least one cloud API key in environment (DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY / OPENAI_API_KEY)."
    );
  }

  return createRoutingFromEnv();
}

async function main(): Promise<void> {
  const modeArg = process.argv.find((a) => a.startsWith("--mode="))?.split("=")[1] ?? "mock";
  const routing = modeArg === "live" ? buildLiveRoutingFromEnv() : createDefaultMockRouting();

  const { app, tokenStore, budgetTracker } = buildModelGatewayServer({
    adminSecret: "cli-admin",
    routing
  });
  budgetTracker.registerRun("run_l1_cli", 10);
  const tok = tokenStore.issue("run_l1_cli", "judge").token;
  const gwClient = new InProcessModelGatewayClient(app, tok);

  try {
    const mallDir = resolve(rootDir, "benchmarks/targets/bench-mall/app");
    const mallCfg = parseAiQaYaml(readFileSync(resolve(mallDir, "ai-qa.yaml"), "utf8"));
    const mallGuardrails = parseGuardrailsMarkdown(
      readFileSync(resolve(mallDir, ".ai-qa/guardrails.md"), "utf8")
    );

    const pipeline = new SevenStageDenoisePipeline(gwClient);
    const result = await pipeline.execute({
      runId: "run_l1_cli",
      round: 1,
      observations: [],
      guardrails: mallGuardrails,
      businessGuardrailTexts: mallCfg.business_guardrails
    });

    console.log(
      `[ai-qa l1-bench] mode=${modeArg} project=${mallCfg.project.name} guardrails=${mallGuardrails.length} verdict=${result.readiness.verdict} score=${result.readiness.readinessScore}`
    );
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
