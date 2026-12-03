import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Finding, FixResult, RunState } from "@ai-qa/contracts";

export interface WriteRunBundleInput {
  runState: RunState;
  findings: Finding[];
  fixResults?: FixResult[] | undefined;
  timelines?: unknown[] | undefined;
  suppressedByGuardrail?: Array<{ observationId: string; ruleId: string; title: string }> | undefined;
  regressionAudit?: {
    total: number;
    passed: number;
    failed: number;
    scripts: Array<{
      fingerprint: string;
      filename: string;
      passed: boolean;
      reason?: string | undefined;
    }>;
  } | undefined;
  dimensionScores?: {
    functional: number;
    usability: number;
    data_integrity: number;
    compliance: number;
  } | undefined;
  beforeAfterPairs?: Record<string, { beforeShot: string; afterShot: string }> | undefined;
}

/**
 * 将每次运行的结构化产物标准落盘至 ARTIFACTS_ROOT/runs/<run_id>/，供 @ai-qa/report-web 直接只读展示，
 * 并支持按保留天数自动清理过期产物释放磁盘水位。
 */
export class ReportArtifactWriter {
  private readonly runsRoot: string;

  constructor(public readonly artifactsRoot: string) {
    this.runsRoot = resolve(artifactsRoot, "runs");
    mkdirSync(this.runsRoot, { recursive: true });
  }

  writeRunBundle(input: WriteRunBundleInput): string {
    const runDir = join(this.runsRoot, input.runState.run_id);
    mkdirSync(runDir, { recursive: true });

    const writeJson = (filename: string, data: unknown) => {
      writeFileSync(join(runDir, filename), JSON.stringify(data, null, 2) + "\n", "utf8");
    };

    writeJson("run_state.json", input.runState);
    writeJson("findings.json", input.findings);
    writeJson("fix_results.json", input.fixResults ?? []);
    writeJson("timeline.json", input.timelines ?? []);
    writeJson("suppressed_guardrails.json", input.suppressedByGuardrail ?? []);
    writeJson(
      "regression.json",
      input.regressionAudit ?? { total: 0, passed: 0, failed: 0, scripts: [] }
    );
    if (input.dimensionScores) {
      writeJson("dimension_scores.json", input.dimensionScores);
    }
    if (input.beforeAfterPairs) {
      writeJson("before_after.json", input.beforeAfterPairs);
    }

    return runDir;
  }

  /**
   * 清理超过指定保留时长（默认 30 天）的陈旧运行产物目录，保护宿主机磁盘不超 85% 水位。
   */
  purgeExpiredRuns(
    maxAgeMs = 30 * 24 * 60 * 60 * 1000,
    nowMs = Date.now(),
    protectedRunIds: ReadonlySet<string> = new Set()
  ): string[] {
    if (!existsSync(this.runsRoot)) return [];
    const purged: string[] = [];

    for (const entry of readdirSync(this.runsRoot)) {
      if (protectedRunIds.has(entry)) continue;
      const dirPath = join(this.runsRoot, entry);
      try {
        const st = statSync(dirPath);
        if (!st.isDirectory()) continue;
        if (nowMs - st.mtimeMs > maxAgeMs) {
          rmSync(dirPath, { recursive: true, force: true });
          purged.push(entry);
        }
      } catch {
        // ignore concurrent deletion
      }
    }

    return purged;
  }
}
