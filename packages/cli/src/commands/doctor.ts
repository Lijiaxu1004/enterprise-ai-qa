import { existsSync, mkdirSync, accessSync, constants } from "node:fs";
import { resolve } from "node:path";
import { resolveLocalBrowserExecutable } from "@ai-qa/drivers";
import {
  buildModelGatewayServer,
  createRoutingFromEnv,
  isVisionCapableTarget
} from "@ai-qa/model-gateway";
import { loadLocalEnvFiles, maskSecret } from "../env-loader.js";

export interface DoctorCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheckItem[];
  loadedEnvFiles: string[];
}

export async function runDoctorCommand(options: {
  cwd?: string | undefined;
  artifactsDir?: string | undefined;
  ping?: boolean | undefined;
  json?: boolean | undefined;
} = {}): Promise<{ exitCode: number; report: DoctorReport }> {
  const cwd = options.cwd ?? process.cwd();
  const loadedEnvFiles = loadLocalEnvFiles(cwd);
  const checks: DoctorCheckItem[] = [];

  // 1. Node.js version
  const nodeMajor = Number(process.versions.node.split(".")[0] ?? 0);
  checks.push({
    name: "Node.js",
    ok: nodeMajor >= 20,
    detail: `v${process.versions.node} (requires >=20)`
  });

  // 2. Local Chrome / Edge / Playwright executable
  const browserExe = resolveLocalBrowserExecutable();
  checks.push({
    name: "Headless Browser",
    ok: Boolean(browserExe),
    detail: browserExe ?? "Not found (install Chrome/Edge or set AI_QA_BROWSER_EXECUTABLE)"
  });

  // 3. LLM Gateway Routing
  const routing = createRoutingFromEnv();
  const primaryProvider = routing.reasoning.primary.provider;
  const primaryModel = routing.reasoning.primary.model;
  const judgeModel = `${routing.judge.primary.provider}/${routing.judge.primary.model}`;
  const isMock = primaryProvider === "mock";

  const criticVision = isVisionCapableTarget(routing.reasoning.primary);
  const judgeVision = isVisionCapableTarget(routing.judge.primary);

  checks.push({
    name: "LLM Routing",
    ok: true,
    detail: isMock
      ? "mock (set DEEPSEEK_API_KEY / GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY for live runs)"
      : `primary=${primaryProvider}/${primaryModel}, judge=${judgeModel}, deepseek=${maskSecret(process.env["DEEPSEEK_API_KEY"])}`
  });

  checks.push({
    name: "Vision Audit",
    ok: true,
    detail: isMock
      ? "mock-multimodal (ready for local test)"
      : criticVision || judgeVision
        ? `enabled (critic=${criticVision}, judge=${judgeVision})`
        : "text-only fallback (add GEMINI_API_KEY, OPENAI_API_KEY, or VISION_API_KEY to enable screenshot inspection)"
  });

  // 4. Artifacts directory writable
  const artifactsRoot = resolve(cwd, options.artifactsDir ?? "artifacts");
  let writable = false;
  try {
    if (!existsSync(artifactsRoot)) mkdirSync(artifactsRoot, { recursive: true });
    accessSync(artifactsRoot, constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  checks.push({
    name: "Artifacts Dir",
    ok: writable,
    detail: artifactsRoot
  });

  // 5. Optional live LLM ping
  if (options.ping && !isMock) {
    const { app } = buildModelGatewayServer({ adminSecret: "doctor-ping", routing });
    try {
      const tokRes = await app.inject({
        method: "POST",
        url: "/admin/tokens",
        headers: { "x-admin-secret": "doctor-ping" },
        payload: { run_id: "run_doctor_ping", caller_role: "critic", budget_limit_usd: 0.5 }
      });
      const token = (tokRes.json() as { token: string }).token;
      const compRes = await app.inject({
        method: "POST",
        url: "/v1/complete",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          tier: "fast",
          response_format: "json",
          temperature: 0,
          messages: [
            { role: "system", content: "Respond strictly with JSON." },
            { role: "user", content: 'Return {"ping":"ok"}' }
          ]
        }
      });
      if (compRes.statusCode === 200) {
        const body = compRes.json() as { model: string; latencyMs: number; costUsd: number };
        checks.push({
          name: "Live LLM Ping",
          ok: true,
          detail: `${body.model} responded in ${body.latencyMs}ms ($${body.costUsd.toFixed(6)})`
        });
      } else {
        checks.push({
          name: "Live LLM Ping",
          ok: false,
          detail: `HTTP ${compRes.statusCode}: ${compRes.body.slice(0, 140)}`
        });
      }
    } finally {
      await app.close();
    }
  }

  const allOk = checks.every((c) => c.ok);
  const report: DoctorReport = { ok: allOk, checks, loadedEnvFiles };

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("\nAI QA Environment Doctor\n");
    for (const c of checks) {
      console.log(`  ${c.ok ? "[OK]  " : "[FAIL]"} ${c.name.padEnd(18)} ${c.detail}`);
    }
    if (loadedEnvFiles.length > 0) {
      console.log(`\n  Loaded env files: ${loadedEnvFiles.join(", ")}`);
    }
    console.log("");
  }

  return { exitCode: allOk ? 0 : 1, report };
}
