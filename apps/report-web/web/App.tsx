import React, { useCallback, useEffect, useState } from "react";
import type { FixResult } from "@ai-qa/contracts";
import type { RunReportBundle, RunSummaryItem } from "../src/bundle-loader";
import { BeforeAfterSlider } from "./components/BeforeAfterSlider";
import { DefectFixPanel } from "./components/DefectFixPanel";
import { WorkbenchPanel } from "./components/WorkbenchPanel";

type ViewTab = "overview" | "timeline" | "defects" | "guardrails";

function extractRunIdFromPath(): string | null {
  const m = window.location.pathname.match(/^\/runs\/([^/]+)/);
  return m?.[1] ?? null;
}

export function App() {
  const [runsList, setRunsList] = useState<RunSummaryItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(extractRunIdFromPath());
  const [workbenchOpen, setWorkbenchOpen] = useState<boolean>(
    window.location.pathname === "/workbench"
  );
  const [bundle, setBundle] = useState<RunReportBundle | null>(null);
  const [activeTab, setActiveTab] = useState<ViewTab>("overview");
  const [sevFilter, setSevFilter] = useState<string>("ALL");
  const [activePersonaIdx, setActivePersonaIdx] = useState(0);
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  const refreshRunsList = (preferRunId?: string) => {
    fetch("/api/runs")
      .then((r) => r.json())
      .then((data: { runs: RunSummaryItem[] }) => {
        setRunsList(data.runs);
        if (preferRunId) {
          setSelectedRunId(preferRunId);
        } else if (!selectedRunId && data.runs[0]) {
          setSelectedRunId(data.runs[0].runId);
        }
      })
      .catch(() => setErrorMsg("无法加载任务列表"));
  };

  useEffect(() => {
    refreshRunsList();
  }, []);

  const loadBundle = useCallback((runId: string) => {
    fetch(`/api/runs/${encodeURIComponent(runId)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("Run report not found");
        return (await r.json()) as RunReportBundle;
      })
      .then((data) => {
        setBundle(data);
        setActivePersonaIdx(0);
        setActiveStepIdx(0);
        setErrorMsg("");
      })
      .catch((e: Error) => setErrorMsg(e.message));
  }, []);

  useEffect(() => {
    if (!selectedRunId) return;
    loadBundle(selectedRunId);
  }, [selectedRunId, loadBundle]);

  const openCompletedRun = (runId: string) => {
    setWorkbenchOpen(false);
    setActiveTab("overview");
    window.history.pushState({}, "", `/runs/${encodeURIComponent(runId)}`);
    refreshRunsList(runId);
  };

  if (workbenchOpen) {
    return (
      <div className="shell">
        <header className="topbar">
          <div>
            <div style={{ fontSize: 12, color: "#475569" }}>Enterprise AI QA · V4.0 Autonomous Agent</div>
            <h1 style={{ margin: "4px 0 0", fontSize: 22 }}>AI QA 本地可视化测试台</h1>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {runsList.length > 0 && (
              <button
                type="button"
                className="tab-btn active"
                onClick={() => setWorkbenchOpen(false)}
              >
                ← 返回验收报告
              </button>
            )}
          </div>
        </header>
        <WorkbenchPanel onRunCompleted={openCompletedRun} />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="shell">
        <header className="topbar">
          <h2 style={{ margin: 0 }}>AI QA 验收报告与测试台</h2>
          <button type="button" className="tab-btn active" onClick={() => setWorkbenchOpen(true)}>
            + 新建测试
          </button>
        </header>
        <div className="alert-warn">{errorMsg}</div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div className="shell">
        <header className="topbar">
          <h2 style={{ margin: 0 }}>AI QA 验收报告与测试台</h2>
          <button type="button" className="tab-btn active" onClick={() => setWorkbenchOpen(true)}>
            + 新建测试
          </button>
        </header>
        <p style={{ color: "#475569" }}>
          {runsList.length === 0 ? "当前产物目录暂无验收报告记录，可点击右上角「+ 新建测试」直接发起。" : "正在加载只读验收报告..."}
        </p>
      </div>
    );
  }

  const { runState, findings, fixResults, timelines, suppressedByGuardrail, regressionAudit, dimensionScores, beforeAfterPairs } =
    bundle;

  const verdictClass = runState.readiness_verdict ?? "neutral";
  const verdictText =
    runState.readiness_verdict === "ready"
      ? "✅ 可以发布"
      : runState.readiness_verdict === "conditional"
        ? "⚠️ 有条件发布"
        : runState.readiness_verdict === "blocked"
          ? "❌ 不建议发布"
          : runState.state;

  const activeTimeline = timelines[activePersonaIdx];
  const activeStep = activeTimeline?.steps[activeStepIdx];
  const filteredFindings = findings.filter(
    (f) => sevFilter === "ALL" || f.severity === sevFilter
  );
  const modifiedTests = Array.from(
    new Set(fixResults.flatMap((fr) => fr.modified_existing_tests))
  );
  const allScopeViolations = fixResults.flatMap((fr) => fr.scope_violations);

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <div style={{ fontSize: 12, color: "#475569" }}>
            {runState.trigger.repo} · PR #{runState.trigger.pr_number ?? "—"} · 模式 {runState.mode}
          </div>
          <h1 style={{ margin: "4px 0 0", fontSize: 22 }}>
            验收报告：{runState.run_id}
          </h1>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button
            type="button"
            className="tab-btn active"
            onClick={() => setWorkbenchOpen(true)}
          >
            + 新建测试
          </button>
          <span className={`badge ${verdictClass}`}>{verdictText}</span>
          {runsList.length > 1 && (
            <select
              aria-label="切换历史报告"
              value={selectedRunId ?? ""}
              onChange={(e) => setSelectedRunId(e.target.value)}
            >
              {runsList.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.runId} ({r.mode})
                </option>
              ))}
            </select>
          )}
        </div>
      </header>

      <nav className="tabs" role="tablist">
        <button
          role="tab"
          aria-selected={activeTab === "overview"}
          className={`tab-btn ${activeTab === "overview" ? "active" : ""}`}
          onClick={() => setActiveTab("overview")}
        >
          1. 商业就绪度总览
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "timeline"}
          className={`tab-btn ${activeTab === "timeline" ? "active" : ""}`}
          onClick={() => setActiveTab("timeline")}
        >
          2. 人格视角时间轴回放
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "defects"}
          className={`tab-btn ${activeTab === "defects" ? "active" : ""}`}
          onClick={() => setActiveTab("defects")}
        >
          3. 缺陷证据与修复对比 ({findings.length})
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "guardrails"}
          className={`tab-btn ${activeTab === "guardrails" ? "active" : ""}`}
          onClick={() => setActiveTab("guardrails")}
        >
          4. 防倒退护栏审计
        </button>
      </nav>

      {/* View 1: Overview */}
      {activeTab === "overview" && (
        <div>
          <div className="grid-4">
            <div className="card">
              <div style={{ fontSize: 12, color: "#475569" }}>商业就绪度综合得分</div>
              <div className="metric-value">{runState.readiness_score ?? "—"} / 100</div>
              <div style={{ fontSize: 12, color: "#475569" }}>放行线 ≥ 80 且零 P0/P1</div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: "#475569" }}>执行轮次</div>
              <div className="metric-value">{runState.current_round} 轮</div>
              <div style={{ fontSize: 12, color: "#475569" }}>状态：{runState.state}</div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: "#475569" }}>Token 费用消耗</div>
              <div className="metric-value">${runState.budget.spent_usd.toFixed(2)}</div>
              <div style={{ fontSize: 12, color: "#475569" }}>
                预算上限 ${runState.budget.limit_usd.toFixed(2)}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: "#475569" }}>零 Token 回归通过率</div>
              <div className="metric-value">
                {regressionAudit.passed} / {regressionAudit.total}
              </div>
              <div style={{ fontSize: 12, color: "#475569" }}>
                拦截误报红线 {suppressedByGuardrail.length} 条
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <h3 style={{ marginTop: 0 }}>四维主观体验评分</h3>
              {(
                [
                  ["功能完整度", dimensionScores.functional],
                  ["交互易用性", dimensionScores.usability],
                  ["数据可信度", dimensionScores.data_integrity],
                  ["商业合规度", dimensionScores.compliance]
                ] as const
              ).map(([label, score]) => (
                <div key={label} style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <span>{label}</span>
                    <strong>{score}</strong>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${Math.min(100, score)}%` }} />
                  </div>
                </div>
              ))}
            </div>

            <div className="card">
              <h3 style={{ marginTop: 0 }}>各轮次 P0–P1 缺陷收敛曲线</h3>
              {runState.rounds.length === 0 ? (
                <p style={{ color: "#475569" }}>暂无多轮收敛统计。</p>
              ) : (
                <svg viewBox="0 0 360 140" style={{ width: "100%", height: 150 }}>
                  <line x1="30" y1="115" x2="340" y2="115" stroke="#cbd5e1" />
                  <line x1="30" y1="15" x2="30" y2="115" stroke="#cbd5e1" />
                  {runState.rounds.map((r, i) => {
                    const x =
                      runState.rounds.length === 1
                        ? 185
                        : 45 + (i / (runState.rounds.length - 1)) * 280;
                    const count = r.findings_by_severity.P0 + r.findings_by_severity.P1;
                    const y = Math.max(20, 115 - count * 14);
                    return (
                      <g key={r.round}>
                        <circle cx={x} cy={y} r={5} fill="#0f766e" />
                        <text x={x} y={y - 10} textAnchor="middle" fontSize="11" fill="#0f172a">
                          {count}
                        </text>
                        <text x={x} y={132} textAnchor="middle" fontSize="11" fill="#475569">
                          R{r.round}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </div>
          </div>
        </div>
      )}

      {/* View 2: Persona Timeline Playback */}
      {activeTab === "timeline" && (
        <div className="card">
          <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
            {timelines.map((tl, idx) => (
              <button
                key={tl.personaId}
                className={`tab-btn ${idx === activePersonaIdx ? "active" : ""}`}
                onClick={() => {
                  setActivePersonaIdx(idx);
                  setActiveStepIdx(0);
                }}
              >
                {tl.displayName} ({tl.steps.length} 步)
              </button>
            ))}
          </div>

          {!activeTimeline ? (
            <p style={{ color: "#475569" }}>本次运行未记录人格探索时间轴。</p>
          ) : (
            <>
              {activeTimeline.discoveredRoutes && activeTimeline.discoveredRoutes.length > 0 && (
                <div
                  style={{
                    background: "#f8fafc",
                    border: "1px solid #e2e8f0",
                    borderRadius: 8,
                    padding: "10px 12px",
                    marginBottom: 14
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#334155", marginBottom: 6 }}>
                    全站页面覆盖清单（已覆盖{" "}
                    {
                      activeTimeline.discoveredRoutes.filter((r) =>
                        activeTimeline.visitedRoutes?.includes(r)
                      ).length
                    }{" "}
                    / {activeTimeline.discoveredRoutes.length} 页）
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {activeTimeline.discoveredRoutes.map((route) => {
                      const visited = activeTimeline.visitedRoutes?.includes(route) ?? false;
                      return (
                        <span
                          key={route}
                          className={`badge ${visited ? "ready" : "neutral"}`}
                          style={{ fontSize: 12 }}
                        >
                          {visited ? "✅" : "⏳"} {route}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeTimeline.steps.length === 0 ? (
                <div className="alert-warn" style={{ marginTop: 8 }}>
                  <strong>该人格本次未产生有效操作步骤（0 步）</strong>
                  <div style={{ marginTop: 6, fontSize: 13 }}>
                    {activeTimeline.abortedReason
                      ? `中断原因：${activeTimeline.abortedReason}`
                      : "可能原因：目标站点无法访问/超时、大模型返回格式异常、或在首页观察后即提前结束。"}
                  </div>
                </div>
              ) : (
                <div className="grid-2">
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                  <h4 style={{ margin: 0 }}>操作画面与点击红点回放</h4>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
                    <button
                      type="button"
                      className="tab-btn"
                      disabled={activeStepIdx <= 0}
                      onClick={() => setActiveStepIdx((i) => Math.max(0, i - 1))}
                    >
                      ← 上一步
                    </button>
                    <span>
                      {activeStepIdx + 1} / {activeTimeline.steps.length}
                    </span>
                    <button
                      type="button"
                      className="tab-btn"
                      disabled={activeStepIdx >= activeTimeline.steps.length - 1}
                      onClick={() =>
                        setActiveStepIdx((i) => Math.min(activeTimeline.steps.length - 1, i + 1))
                      }
                    >
                      下一步 →
                    </button>
                  </div>
                </div>
                {activeTimeline.videoFile ? (
                  <video
                    controls
                    src={`/artifacts/${runState.run_id}/${activeTimeline.videoFile}`}
                    style={{ width: "100%", borderRadius: 8, background: "#0f172a" }}
                  />
                ) : activeStep?.screenshot ? (
                  <div style={{ position: "relative", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden" }}>
                    <img
                      src={`/artifacts/${runState.run_id}/${activeStep.screenshot}`}
                      alt={`步骤 ${activeStep.stepIndex} 截图`}
                      style={{ width: "100%", display: "block" }}
                    />
                    {activeStep.clickPoint && (
                      <div
                        title="操作点击位置"
                        style={{
                          position: "absolute",
                          left: `${activeStep.clickPoint.xPct}%`,
                          top: `${activeStep.clickPoint.yPct}%`,
                          width: 18,
                          height: 18,
                          borderRadius: "50%",
                          background: "rgba(220, 38, 38, 0.85)",
                          border: "2px solid #fff",
                          transform: "translate(-50%, -50%)"
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <p style={{ color: "#475569" }}>当前步骤无画面附件（可在工作台或 CLI 开启截图/视觉模式）。</p>
                )}
              </div>

              <div>
                <h4 style={{ marginTop: 0 }}>内心独白与同期异常日志</h4>
                {activeTimeline.steps.map((st, idx) => (
                  <div
                    key={`${st.stepIndex}-${idx}`}
                    className={`timeline-step ${idx === activeStepIdx ? "selected" : ""}`}
                    onClick={() => setActiveStepIdx(idx)}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 12, color: "#475569" }}>
                      <span>
                        #{st.stepIndex} · {(st.timestampMs / 1000).toFixed(1)}s · <code>{st.route}</code> ·{" "}
                        <strong>{st.action}</strong>({st.target})
                      </span>
                      {st.outcome && (
                        <span className={`badge ${st.outcome === "ok" || st.outcome === "goal_completed" ? "ready" : "conditional"}`}>
                          {st.outcome}
                        </span>
                      )}
                    </div>
                    {st.expected && (
                      <div style={{ marginTop: 4, fontSize: 12, color: "#334155" }}>
                        <strong>预期：</strong>
                        {st.expected}
                      </div>
                    )}
                    <div style={{ marginTop: 4 }}>
                      <strong>快思考：</strong>
                      {st.fastThought || "（未记录思考文本）"}
                    </div>
                    {st.slowCritique && (
                      <div style={{ marginTop: 4, color: "#b45309" }}>
                        <strong>慢反思：</strong>
                        {st.slowCritique}
                      </div>
                    )}
                    {st.consoleErrors && st.consoleErrors.length > 0 && (
                      <div style={{ marginTop: 4, fontSize: 12, color: "#b91c1c" }}>
                        控制台报错：{st.consoleErrors.join(" | ")}
                      </div>
                    )}
                    {st.networkAlerts && st.networkAlerts.length > 0 && (
                      <div style={{ marginTop: 4, fontSize: 12, color: "#b91c1c" }}>
                        异常网络：{st.networkAlerts.join(" | ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
              )}
            </>
          )}
        </div>
      )}

      {/* View 3: Defects Evidence & Before/After Slider & Self-Healing */}
      {activeTab === "defects" && (
        <div>
          <DefectFixPanel
            runId={runState.run_id}
            findingsCount={findings.length}
            fixResults={fixResults}
            onFixed={() => loadBundle(runState.run_id)}
          />

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            {["ALL", "P0", "P1", "P2", "P3"].map((sev) => (
              <button
                key={sev}
                className={`tab-btn ${sevFilter === sev ? "active" : ""}`}
                onClick={() => setSevFilter(sev)}
              >
                {sev === "ALL" ? "全部等级" : sev}
              </button>
            ))}
          </div>

          {filteredFindings.length === 0 ? (
            <div className="card">
              <p style={{ color: "#475569", margin: 0 }}>
                {findings.length === 0
                  ? "本次运行未确认任何产品缺陷（0 条）。可切换至「2. 人格视角时间轴回放」查看每一步探索详情。"
                  : `当前筛选等级（${sevFilter}）下暂无缺陷，请切换「全部等级」查看全部 ${findings.length} 条缺陷。`}
              </p>
            </div>
          ) : (
            filteredFindings.map((f) => {
              const pair = beforeAfterPairs[f.finding_id];
              const ticketFix = [...fixResults]
                .reverse()
                .flatMap((fr: FixResult) => fr.per_ticket)
                .find((t) => t.ticket_id === f.finding_id);
              return (
                <div key={f.finding_id} className="card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <strong>
                      [{f.severity}] {f.finding_id} · {f.title}
                    </strong>
                    <div style={{ display: "flex", gap: 6 }}>
                      <span className="badge neutral">{f.status}</span>
                      {f.reproduction && (
                        <span className="badge neutral">
                          复现: {f.reproduction.verdict} ({f.reproduction.succeeded}/{f.reproduction.attempts})
                        </span>
                      )}
                      {ticketFix && (
                        <span
                          className={`badge ${
                            ticketFix.action === "fixed"
                              ? "ready"
                              : ticketFix.action === "root_cause_only"
                                ? "conditional"
                                : "blocked"
                          }`}
                        >
                          自愈: {ticketFix.action}
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 13, color: "#475569", marginTop: 6 }}>
                    路由：<code>{f.location.route}</code> · 指纹：<code>{f.fingerprint}</code> · 命中人格：
                    {f.cluster.personas.join("、")}
                  </div>
                  <p style={{ margin: "8px 0 4px" }}>
                    <strong>预期：</strong>
                    {f.expected}
                  </p>
                  <p style={{ margin: "4px 0 8px" }}>
                    <strong>实际：</strong>
                    {f.actual}
                  </p>

                  {ticketFix && (
                    <div
                      style={{
                        background: "#f8fafc",
                        border: "1px solid #cbd5e1",
                        borderRadius: 8,
                        padding: 10,
                        marginTop: 8,
                        fontSize: 13
                      }}
                    >
                      <div>
                        <strong>根因定位：</strong>
                        {ticketFix.root_cause}
                      </div>
                      {ticketFix.changed_files.length > 0 && (
                        <div style={{ marginTop: 4 }}>
                          <strong>改动文件：</strong>
                          {ticketFix.changed_files.map((cf) => (
                            <code key={cf} style={{ marginRight: 6 }}>
                              {cf}
                            </code>
                          ))}
                        </div>
                      )}
                      {ticketFix.cross_repo_issue && (
                        <div style={{ marginTop: 4, color: "#b45309" }}>
                          <strong>跨仓归因（{ticketFix.cross_repo_issue.repo}）：</strong>
                          {ticketFix.cross_repo_issue.suggestion}
                        </div>
                      )}
                    </div>
                  )}

                  {pair && (
                    <BeforeAfterSlider
                      label={f.finding_id}
                      beforeUrl={`/artifacts/${runState.run_id}/${pair.beforeShot}`}
                      afterUrl={`/artifacts/${runState.run_id}/${pair.afterShot}`}
                    />
                  )}

                  <details style={{ marginTop: 10 }}>
                    <summary style={{ cursor: "pointer", fontSize: 13, color: "#0f766e" }}>
                      查看规范化复现步骤 JSON ({f.canonical_steps.length} 步)
                    </summary>
                    <pre style={{ background: "#f1f5f9", padding: 10, borderRadius: 6, overflow: "auto", fontSize: 12 }}>
                      {JSON.stringify(f.canonical_steps, null, 2)}
                    </pre>
                  </details>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* View 4: Guardrails & Regression Audit */}
      {activeTab === "guardrails" && (
        <div>
          {modifiedTests.length > 0 && (
            <div className="alert-warn">
              ⚠️ <strong>修改了已有测试文件（请重点审查）</strong>：
              {modifiedTests.map((t) => ` ${t} `).join("、")}
            </div>
          )}

          <div className="card">
            <h3 style={{ marginTop: 0 }}>零 Token 确定性回归脚本执行结果</h3>
            {regressionAudit.scripts.length === 0 ? (
              <p style={{ color: "#475569" }}>当前暂无历史回归脚本记录。</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>指纹</th>
                    <th>脚本文件</th>
                    <th>结果</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {regressionAudit.scripts.map((s) => (
                    <tr key={s.fingerprint}>
                      <td><code>{s.fingerprint}</code></td>
                      <td><code>{s.filename}</code></td>
                      <td>{s.passed ? "✅ 通过" : "❌ 倒退"}</td>
                      <td>{s.reason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>S2 红线拦截日志（供审查规则是否过宽）</h3>
            {suppressedByGuardrail.length === 0 ? (
              <p style={{ color: "#475569" }}>本次运行无被红线抑制的观察。</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>原始观察 ID</th>
                    <th>命中红线</th>
                    <th>被抑制标题</th>
                  </tr>
                </thead>
                <tbody>
                  {suppressedByGuardrail.map((s) => (
                    <tr key={s.observationId}>
                      <td><code>{s.observationId}</code></td>
                      <td><code>{s.ruleId}</code></td>
                      <td>{s.title}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>越界门禁与跨仓边界审计</h3>
            <p>
              <strong>ScopeGuard 违规数：</strong>
              {allScopeViolations.length}
            </p>
            {allScopeViolations.length > 0 && (
              <ul>
                {allScopeViolations.map((v, i) => (
                  <li key={i} style={{ color: "#b91c1c" }}>{v}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
