import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Finding, RunState } from "@ai-qa/contracts";

export interface CliRunBundlePayload {
  runState: RunState;
  findings: Finding[];
  timelines: unknown[];
  suppressedByGuardrail: Array<{ observationId: string; ruleId: string; title: string }>;
  dimensionScores: {
    functional: number;
    usability: number;
    data_integrity: number;
    compliance: number;
  };
}

export function writeCliRunBundle(
  artifactsRoot: string,
  payload: CliRunBundlePayload
): { runDir: string; markdownReportPath: string } {
  const runDir = resolve(artifactsRoot, "runs", payload.runState.run_id);
  mkdirSync(runDir, { recursive: true });

  const save = (name: string, data: unknown) => {
    writeFileSync(join(runDir, name), JSON.stringify(data, null, 2) + "\n", "utf8");
  };

  save("run_state.json", payload.runState);
  save("findings.json", payload.findings);
  save("fix_results.json", []);
  save("timeline.json", payload.timelines);
  save("suppressed_guardrails.json", payload.suppressedByGuardrail);
  save("regression.json", { total: 0, passed: 0, failed: 0, scripts: [] });
  save("dimension_scores.json", payload.dimensionScores);

  const md = renderMarkdownSummary(payload.runState, payload.findings);
  const markdownReportPath = join(runDir, "report.md");
  writeFileSync(markdownReportPath, md, "utf8");

  return { runDir, markdownReportPath };
}

function renderMarkdownSummary(runState: RunState, findings: Finding[]): string {
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of findings) {
    counts[f.severity] += 1;
  }

  const lines: string[] = [
    `# AI QA L1 Report — ${runState.trigger.repo}`,
    "",
    `- **Run ID**: \`${runState.run_id}\``,
    `- **Mode**: \`${runState.mode}\` | **Targets**: \`${runState.targets.join(", ")}\``,
    `- **Readiness Score**: **${runState.readiness_score ?? "—"} / 100** (\`${runState.readiness_verdict ?? runState.state}\`)`,
    `- **Findings**: P0=${counts.P0}, P1=${counts.P1}, P2=${counts.P2}, P3=${counts.P3}`,
    `- **LLM Spend**: $${runState.budget.spent_usd.toFixed(4)} / $${runState.budget.limit_usd.toFixed(2)}`,
    ""
  ];

  if (findings.length === 0) {
    lines.push("## Findings", "", "No confirmed defects were detected in this run.", "");
  } else {
    lines.push("## Confirmed Findings", "");
    for (const f of findings) {
      lines.push(
        `### ${f.finding_id} [${f.severity} · \`${f.category}\`] ${f.title}`,
        `- **Route**: \`${f.location.route}\`${f.location.api ? ` | **API**: \`${f.location.api}\`` : ""}`,
        `- **Personas**: ${f.cluster.personas.join(", ")}`,
        `- **Expected**: ${f.expected}`,
        `- **Actual**: ${f.actual}`,
        ""
      );
    }
  }

  return lines.join("\n");
}
