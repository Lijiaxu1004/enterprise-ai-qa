import type { Finding, FixResult } from "@ai-qa/contracts";

export function buildFixBranchName(prNumber: number): string {
  return `ai-qa-fix/pr-${prNumber}`;
}

export interface DraftPrRenderInput {
  runId: string;
  totalRounds: number;
  initialReadinessScore: number;
  finalReadinessScore: number;
  finalVerdict: "ready" | "conditional" | "blocked";
  findings: Finding[];
  fixResults: FixResult[];
  regressionPassed: number;
  regressionTotal: number;
  totalCostUsd: number;
  reportUrl: string;
}

/**
 * 子规格 04 第 4.4 节：Draft PR 描述模板渲染器。
 */
export function renderDraftPrDescription(input: DraftPrRenderInput): string {
  const verdictLabel =
    input.finalVerdict === "ready"
      ? "✅ 可以发布"
      : input.finalVerdict === "conditional"
        ? "⚠️ 有条件发布"
        : "❌ 不建议发布";

  const findingById = new Map(input.findings.map((f) => [f.finding_id, f]));
  const latestPerTicket = new Map<
    string,
    { item: FixResult["per_ticket"][number]; commit: string }
  >();

  for (const fr of input.fixResults) {
    let commitIdx = 0;
    for (const item of fr.per_ticket) {
      const sha = item.action === "fixed" ? (fr.commits[commitIdx++] ?? "—") : "—";
      latestPerTicket.set(item.ticket_id, { item, commit: sha });
    }
  }

  const rows: string[] = [
    "| 缺陷 | 等级 | 结果 | 提交 |",
    "| :--- | :--- | :--- | :--- |"
  ];

  for (const [ticketId, { item, commit }] of latestPerTicket.entries()) {
    const f = findingById.get(ticketId);
    const title = f ? `${ticketId} ${f.title}` : ticketId;
    const sev = f?.severity ?? "—";
    let statusText = "⚠️ 无法自动修复";
    if (item.action === "fixed") {
      statusText = "✅ 已修复，回归通过";
    } else if (item.cross_repo_issue) {
      statusText = `↗️ 根因在 ${item.cross_repo_issue.repo}，已生成跨仓修复建议`;
    } else if (item.action === "out_of_scope") {
      statusText = "🔒 超出可写范围（未修改）";
    } else if (item.action === "root_cause_only") {
      statusText = "🔍 仅输出根因诊断";
    }
    rows.push(`| ${title} | ${sev} | ${statusText} | ${commit} |`);
  }

  const allVerify = input.fixResults[input.fixResults.length - 1]?.verify ?? [];
  const verifySummary =
    allVerify.length > 0
      ? allVerify
          .map((v) => `${v.command} ${v.exit_code === 0 ? "✅" : "❌"}`)
          .join("　")
      : "无额外命令";

  const modifiedTests = Array.from(
    new Set(input.fixResults.flatMap((fr) => fr.modified_existing_tests))
  );
  const scopeViolations = input.fixResults.flatMap((fr) => fr.scope_violations);

  const lines: string[] = [
    `## AI QA 自动修复（${input.runId}，共 ${input.totalRounds} 轮）`,
    "",
    `**商业就绪度**：${input.initialReadinessScore} → ${input.finalReadinessScore}　${verdictLabel}`,
    "",
    ...rows,
    "",
    `**检查结果**：${verifySummary}　回归脚本 ${input.regressionPassed}/${input.regressionTotal} ${input.regressionPassed === input.regressionTotal ? "✅" : "❌"}`,
    `**越界检查**：${scopeViolations.length === 0 ? "通过" : `拦截 ${scopeViolations.length} 项`}　**费用**：$${input.totalCostUsd.toFixed(2)}`
  ];

  if (modifiedTests.length > 0) {
    lines.push(
      "",
      `⚠️ **修改了已有测试**：${modifiedTests.map((t) => `\`${t}\``).join("、")}（请重点审查）`
    );
  }

  lines.push("", `[查看录屏和修复前后对比 →](${input.reportUrl})`, "");
  return lines.join("\n");
}
