import type { Finding, RunState } from "@ai-qa/contracts";

export function renderPrSummaryComment(input: {
  runState: RunState;
  findings: Finding[];
  reportBaseUrl: string;
}): string {
  const { runState, findings } = input;
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of findings) {
    if (f.status !== "rejected" && f.status !== "ignored") {
      counts[f.severity] += 1;
    }
  }

  const verdictLabel =
    runState.readiness_verdict === "ready"
      ? "✅ 可以发布"
      : runState.readiness_verdict === "conditional"
        ? "⚠️ 有条件发布"
        : "❌ 不建议发布";

  const reportUrl = `${input.reportBaseUrl.replace(/\/$/, "")}/runs/${runState.run_id}`;

  const topRows = findings
    .filter((f) => f.severity === "P0" || f.severity === "P1" || f.severity === "P2")
    .slice(0, 8)
    .map(
      (f) =>
        `| ${f.finding_id} | ${f.severity} | ${f.status} | ${f.title} | ${f.cluster.personas.join(", ")} |`
    );

  const lines: string[] = [
    `## 🤖 AI QA 自主盲测报告（\`${runState.run_id}\` · 模式 ${runState.mode}）`,
    "",
    `- **商业就绪度**：**${runState.readiness_score ?? "—"} / 100**　${verdictLabel}`,
    `- **缺陷统计**：P0: **${counts.P0}** · P1: **${counts.P1}** · P2: **${counts.P2}** · P3: **${counts.P3}**`,
    `- **累计费用**：$${runState.budget.spent_usd.toFixed(2)} / $${runState.budget.limit_usd.toFixed(2)}`,
    ""
  ];

  if (topRows.length > 0) {
    lines.push(
      "| 编号 | 等级 | 状态 | 问题描述 | 发现人格 |",
      "| :--- | :---: | :---: | :--- | :--- |",
      ...topRows,
      ""
    );
  }

  if (runState.circuit_breaker.tripped) {
    lines.push(
      `> [!WARNING]`,
      `> **已触发熔断挂起（\`${runState.circuit_breaker.reason}\`）**：请架构师查看报告定位原因后，直接回复以下指令继续执行：`,
      `> \`/ai-qa resume --hint="请填写修复方向建议"\``,
      ""
    );
  }

  lines.push(
    `如发现误报或合理业务规则，可直接回复 \`/ai-qa ignore #BUG-01 --reason="原因说明"\` 自动沉淀至 \`.ai-qa/guardrails.md\`。`,
    "",
    `👉 **[点击打开内网只读验收报告站（高清录屏 · 人格独白 · 前后对比）](${reportUrl})**`
  );

  return lines.join("\n");
}

export function renderCrossRepoIssueBody(input: {
  sourceRepo: string;
  sourcePrNumber: number | null;
  runId: string;
  ticketId: string;
  title: string;
  rootCause: string;
  suggestion: string;
  reportUrl: string;
}): string {
  return [
    `## 跨仓根因缺陷工单（来自 \`${input.sourceRepo}\`${input.sourcePrNumber ? ` PR #${input.sourcePrNumber}` : ""}）`,
    "",
    `- **关联 Run**：\`${input.runId}\`（${input.ticketId}）`,
    `- **现象标题**：${input.title}`,
    `- **定位根因**：${input.rootCause}`,
    `- **建议修复方案**：${input.suggestion}`,
    "",
    `> 本单据由 AI QA 在跨只读仓安全边界下自动创建（未修改本仓库代码）。`,
    `> [查看完整复现证据与网络日志 →](${input.reportUrl})`
  ].join("\n");
}
