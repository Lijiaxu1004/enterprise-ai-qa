import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RegressionScript } from "@ai-qa/contracts";

export interface RegressionCheckFailure {
  fingerprint: string;
  filename: string;
  reason: string;
}

export interface RegressionSuiteResult {
  total: number;
  passed: number;
  failed: number;
  failures: RegressionCheckFailure[];
}

export type RegressionScriptExecutor = (
  script: RegressionScript
) => Promise<{ passed: boolean; reason?: string | undefined }>;

function slugifyRepo(repo: string): string {
  return repo.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
}

/**
 * 平台侧零 Token 回归脚本仓库（对 Fixer 容器完全不可见，杜绝“对着回归用例作弊”）。
 */
export class RegressionStore {
  constructor(private readonly storeRootDir: string) {
    mkdirSync(storeRootDir, { recursive: true });
  }

  private repoDir(repo: string): string {
    const dir = join(this.storeRootDir, slugifyRepo(repo));
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  saveScript(repo: string, script: RegressionScript): string {
    const dir = this.repoDir(repo);
    const scriptPath = join(dir, script.filename);
    const metaPath = join(dir, `${script.fingerprint}.meta.json`);
    writeFileSync(scriptPath, script.content, "utf8");
    writeFileSync(
      metaPath,
      JSON.stringify(
        {
          fingerprint: script.fingerprint,
          driverKind: script.driverKind,
          format: script.format,
          filename: script.filename
        },
        null,
        2
      ),
      "utf8"
    );
    return scriptPath;
  }

  listScripts(repo: string): RegressionScript[] {
    const dir = join(this.storeRootDir, slugifyRepo(repo));
    if (!existsSync(dir)) return [];

    const scripts: RegressionScript[] = [];
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".meta.json")) continue;
      const meta = JSON.parse(readFileSync(join(dir, entry), "utf8")) as Omit<
        RegressionScript,
        "content"
      >;
      const scriptFile = join(dir, meta.filename);
      if (!existsSync(scriptFile)) continue;
      scripts.push({
        ...meta,
        content: readFileSync(scriptFile, "utf8")
      });
    }
    return scripts;
  }

  async runSuite(
    repo: string,
    executor: RegressionScriptExecutor
  ): Promise<RegressionSuiteResult> {
    const scripts = this.listScripts(repo);
    let passed = 0;
    const failures: RegressionCheckFailure[] = [];

    for (const script of scripts) {
      const res = await executor(script);
      if (res.passed) {
        passed += 1;
      } else {
        failures.push({
          fingerprint: script.fingerprint,
          filename: script.filename,
          reason: res.reason ?? "Zero-token regression check failed"
        });
      }
    }

    return {
      total: scripts.length,
      passed,
      failed: failures.length,
      failures
    };
  }
}

export interface ApiAssertionStep {
  role: string;
  method: string;
  path: string;
  body: unknown;
  expectedStatus?: number | undefined;
}

/**
 * 内置零 Token API 回归脚本执行器：直接回放 api-sequence-json 脚本并断言状态码。
 */
export async function executeApiRegressionScript(
  script: RegressionScript,
  baseUrl: string,
  roleTokens: Record<string, string>
): Promise<{ passed: boolean; reason?: string | undefined }> {
  if (script.format !== "api-sequence-json") {
    return { passed: true };
  }

  const parsed = JSON.parse(script.content) as { steps: ApiAssertionStep[] };
  for (let i = 0; i < parsed.steps.length; i++) {
    const step = parsed.steps[i]!;
    const url = new URL(step.path, baseUrl).toString();
    const headers: Record<string, string> = {};
    if (step.body !== null && step.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const tok = roleTokens[step.role];
    if (step.role !== "anonymous" && tok) {
      headers["authorization"] = `Bearer ${tok}`;
    }

    const resp = await fetch(url, {
      method: step.method,
      headers,
      ...(step.body !== null && step.body !== undefined
        ? { body: JSON.stringify(step.body) }
        : {})
    });

    if (step.expectedStatus !== undefined && resp.status !== step.expectedStatus) {
      return {
        passed: false,
        reason: `Step ${i} (${step.method} ${step.path}) expected HTTP ${step.expectedStatus}, got ${resp.status}`
      };
    }
    if (step.expectedStatus === undefined && resp.status >= 500) {
      return {
        passed: false,
        reason: `Step ${i} (${step.method} ${step.path}) returned unexpected HTTP ${resp.status}`
      };
    }
  }

  return { passed: true };
}
