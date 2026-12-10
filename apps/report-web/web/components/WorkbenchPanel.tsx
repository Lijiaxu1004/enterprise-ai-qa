import React, { useEffect, useState } from "react";
import type { WorkbenchCapabilities, WorkbenchJobRecord } from "../../src/workbench-runner";

interface WorkbenchPanelProps {
  onRunCompleted: (runId: string) => void;
}

export function WorkbenchPanel({ onRunCompleted }: WorkbenchPanelProps) {
  const [caps, setCaps] = useState<WorkbenchCapabilities | null>(null);
  const [url, setUrl] = useState("http://localhost:3000");
  const [target, setTarget] = useState<"web" | "h5">("web");
  const [selectedPersonas, setSelectedPersonas] = useState<string[]>([
    "picky-pm",
    "novice-user"
  ]);
  const [focusText, setFocusText] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [maxSteps, setMaxSteps] = useState(8);
  const [budgetUsd, setBudgetUsd] = useState(2.0);
  const [mockMode, setMockMode] = useState(false);
  const [crawlAllPages, setCrawlAllPages] = useState(true);
  const [autoFixMode, setAutoFixMode] = useState<"none" | "L2" | "L3">("none");
  const [autoFixRepoDir, setAutoFixRepoDir] = useState("");
  const [reverifyAfterFix, setReverifyAfterFix] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [activeJob, setActiveJob] = useState<WorkbenchJobRecord | null>(null);
  const [humanNote, setHumanNote] = useState("");
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    fetch("/api/workbench/capabilities")
      .then((r) => r.json())
      .then((data: WorkbenchCapabilities) => {
        setCaps(data);
        if (data.llmProvider === "mock") {
          setMockMode(true);
        }
      })
      .catch(() => setSubmitError("无法获取本地控制台能力状态"));
  }, []);

  useEffect(() => {
    if (!activeJob || activeJob.status === "completed" || activeJob.status === "failed") {
      return;
    }
    const timer = window.setInterval(() => {
      fetch(`/api/workbench/jobs/${encodeURIComponent(activeJob.jobId)}`)
        .then((r) => r.json())
        .then((updated: WorkbenchJobRecord) => {
          setActiveJob(updated);
        })
        .catch(() => {});
    }, 800);
    const handleResumeHuman = async (action: "continue" | "retry_login") => {
    if (!activeJob) return;
    setResuming(true);
    try {
      const resp = await fetch(
        `/api/workbench/jobs/${encodeURIComponent(activeJob.jobId)}/resume`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, note: humanNote.trim() || undefined })
        }
      );
      if (resp.ok) {
        const updated = (await resp.json()) as WorkbenchJobRecord;
        setActiveJob(updated);
        setHumanNote("");
      }
    } finally {
      setResuming(false);
    }
  };

  return () => window.clearInterval(timer);
  }, [activeJob?.jobId, activeJob?.status]);

  const togglePersona = (id: string) => {
    setSelectedPersonas((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((p) => p !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError("");
    setSubmitting(true);
    try {
      const focusGoals = focusText
        .split(/[\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const resp = await fetch("/api/workbench/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          target,
          personas: selectedPersonas,
          focusGoals,
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password ? { password } : {}),
          maxSteps,
          budgetUsd,
          mock: mockMode,
          crawlAllPages,
          autoFixMode,
          ...(autoFixMode !== "none" && autoFixRepoDir.trim()
            ? { autoFixRepoDir: autoFixRepoDir.trim(), reverifyAfterFix }
            : {})
        })
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      setActiveJob(data as WorkbenchJobRecord);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "启动失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResumeHuman = async (action: "continue" | "retry_login") => {
    if (!activeJob) return;
    setResuming(true);
    try {
      const resp = await fetch(
        `/api/workbench/jobs/${encodeURIComponent(activeJob.jobId)}/resume`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, note: humanNote.trim() || undefined })
        }
      );
      if (resp.ok) {
        const updated = (await resp.json()) as WorkbenchJobRecord;
        setActiveJob(updated);
        setHumanNote("");
      }
    } finally {
      setResuming(false);
    }
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1.15fr 1fr", gap: 16 }}>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>新建自主 QA 盲测任务</h2>
          {caps && (
            <span className={`badge ${caps.writable ? "ready" : "blocked"}`}>
              {caps.writable ? "本地可写运行" : "只读模式"}
            </span>
          )}
        </div>

        {caps && !caps.writable && (
          <div className="alert-warn" style={{ marginBottom: 12 }}>
            当前服务端处于只读模式（{caps.readOnlyReason ?? "artifacts:ro"}），仅支持查看历史验收报告，不可在此发起新任务。
          </div>
        )}

        {caps && (
          <div style={{ fontSize: 12, color: "#475569", marginBottom: 14, padding: "8px 10px", background: "#f8fafc", borderRadius: 6, border: "1px solid #e2e8f0" }}>
            <div>
              浏览器：{caps.browserAvailable ? "✅ Headless Chrome 就绪" : "❌ 未检测到浏览器"} ｜ 模型路由：
              <strong>{caps.llmProvider}/{caps.llmModel}</strong> ｜ 真视觉审校：
              {caps.visionEnabled ? "✅ 已启用" : "纯文本模式"}
            </div>
            <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px dashed #cbd5e1", color: "#0f766e" }}>
              🤖 <strong>V4.0 自主 Agent 引擎</strong>：
              {caps.agentEngine?.goalStack ? "✅ GoalStack 目标堆栈" : ""} ｜{" "}
              {caps.agentEngine?.siteCoverage ? "✅ SiteCoverage 全站覆盖" : ""} ｜{" "}
              {caps.agentEngine?.projectMemory
                ? `✅ ProjectMemoryStore 跨轮记忆（已沉淀 ${caps.memoryProjects?.length ?? 0} 个项目）`
                : ""}{" "}
              ｜ {caps.agentEngine?.reactFixer ? "✅ ReAct 工具链自愈" : ""}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <label className="wb-label">
            被测地址 (URL)
            <input
              className="wb-input"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://staging.example.com"
            />
          </label>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            <label className="wb-label">
              终端类型
              <select
                className="wb-input"
                value={target}
                onChange={(e) => setTarget(e.target.value as "web" | "h5")}
              >
                <option value="web">PC Web (1440×900)</option>
                <option value="h5">Mobile H5 (iPhone)</option>
              </select>
            </label>
            <label className="wb-label">
              单人格最大步数
              <input
                className="wb-input"
                type="number"
                min={1}
                max={30}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
              />
            </label>
            <label className="wb-label">
              预算熔断上限 (USD)
              <input
                className="wb-input"
                type="number"
                step="0.1"
                min={0.1}
                max={50}
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(Number(e.target.value))}
              />
            </label>
          </div>

          <div className="wb-label">
            选择测试人格（可多选）
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
              {(caps?.personas ?? []).map((p) => {
                const active = selectedPersonas.includes(p.id);
                const handleResumeHuman = async (action: "continue" | "retry_login") => {
    if (!activeJob) return;
    setResuming(true);
    try {
      const resp = await fetch(
        `/api/workbench/jobs/${encodeURIComponent(activeJob.jobId)}/resume`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, note: humanNote.trim() || undefined })
        }
      );
      if (resp.ok) {
        const updated = (await resp.json()) as WorkbenchJobRecord;
        setActiveJob(updated);
        setHumanNote("");
      }
    } finally {
      setResuming(false);
    }
  };

  return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.summary}
                    onClick={() => togglePersona(p.id)}
                    className={`persona-chip ${active ? "active" : ""}`}
                  >
                    {p.displayName}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="wb-label">
            重点关注场景（可选，逗号或换行分隔）
            <textarea
              className="wb-input"
              rows={2}
              value={focusText}
              onChange={(e) => setFocusText(e.target.value)}
              placeholder="例如：登录校验、商机筛选、导出 HTML"
            />
          </label>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <label className="wb-label">
              预登录账号（可选）
              <input
                className="wb-input"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
              />
            </label>
            <label className="wb-label">
              预登录密码（可选，仅内存注入）
              <input
                className="wb-input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••"
              />
            </label>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "8px 0 12px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#0f172a" }}>
              <input
                type="checkbox"
                checked={crawlAllPages}
                onChange={(e) => setCrawlAllPages(e.target.checked)}
              />
              全站路由与菜单自动发现（自动扫描并逐页巡检，动态放宽步数上限）
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#334155" }}>
              <input
                type="checkbox"
                checked={mockMode}
                onChange={(e) => setMockMode(e.target.checked)}
              />
              使用本地离线 Mock 模型
              {caps && caps.llmProvider !== "mock" && (
                <span style={{ color: "#0f766e", fontSize: 12 }}>
                  （已检测到真实模型 {caps.llmProvider}/{caps.llmModel}，建议取消勾选以启用真实 AI）
                </span>
              )}
            </label>
          </div>

          <div
            style={{
              border: "1px solid #e2e8f0",
              borderRadius: 8,
              padding: 10,
              marginBottom: 12,
              background: "#f8fafc"
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, color: "#0f172a", marginBottom: 6 }}>
              一键测试 + 源码自愈闭环（可选）
            </div>
            <label className="wb-label">
              发现缺陷后自动执行自愈模式
              <select
                className="wb-input"
                value={autoFixMode}
                onChange={(e) => setAutoFixMode(e.target.value as "none" | "L2" | "L3")}
              >
                <option value="none">仅执行 L1 全站测试（不修改源码）</option>
                <option value="L2">测试完成后自动 L2 只读根因诊断</option>
                <option value="L3">测试完成后自动 L3 隔离分支修复 + 复测对比</option>
              </select>
            </label>
            {autoFixMode !== "none" && (
              <>
                <label className="wb-label">
                  关联本地源码 Git 仓库路径
                  <input
                    className="wb-input"
                    type="text"
                    value={autoFixRepoDir}
                    onChange={(e) => setAutoFixRepoDir(e.target.value)}
                    placeholder="例如 D:\projects\my-web-app"
                  />
                </label>
                {autoFixMode === "L3" && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "#334155" }}>
                    <input
                      type="checkbox"
                      checked={reverifyAfterFix}
                      onChange={(e) => setReverifyAfterFix(e.target.checked)}
                    />
                    修复提交后自动复测对应缺陷路由并生成 Before/After 视觉对比
                  </label>
                )}
              </>
            )}
          </div>

          {submitError && (
            <div className="alert-warn" style={{ marginBottom: 10 }}>
              {submitError}
            </div>
          )}

          <button
            type="submit"
            className="wb-submit"
            disabled={submitting || (caps !== null && !caps.writable)}
          >
            {submitting ? "正在启动..." : "开始自主测试"}
          </button>
        </form>
      </div>

      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>AI 实时执行流</h3>
          {activeJob && (
            <span
              className={`badge ${
                activeJob.status === "completed"
                  ? "ready"
                  : activeJob.status === "failed"
                    ? "blocked"
                    : "conditional"
              }`}
            >
              {activeJob.status === "completed"
                ? "✅ 已完成"
                : activeJob.status === "failed"
                  ? "❌ 失败"
                  : activeJob.status === "waiting_human"
                    ? "🙋 等待人工接管"
                    : "⏳ 执行中"}
            </span>
          )}
        </div>

        {!activeJob ? (
          <p style={{ color: "#64748b", fontSize: 14 }}>
            在左侧填写目标 URL 并点击「开始自主测试」，此处将实时滚动输出每一步 AI 思考、动作执行与去噪定级进度。
          </p>
        ) : (
          <>
            <div style={{ fontSize: 13, color: "#334155", marginBottom: 10 }}>
              <div>Run ID：<code>{activeJob.runId}</code></div>
              {activeJob.status === "completed" && (
                <div style={{ marginTop: 6 }}>
                  就绪度：<strong>{activeJob.readinessScore} / 100</strong>（{activeJob.verdict}）｜ 缺陷数：
                  <strong>{activeJob.findingsCount}</strong> ｜ 花费：${activeJob.spentUsd.toFixed(4)}
                </div>
              )}
            </div>

            {activeJob.status === "waiting_human" && activeJob.humanCheckpoint && (
              <div className="alert-warn" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600 }}>
                  🙋 人机协同断点（{activeJob.humanCheckpoint.reason}）
                </div>
                <div style={{ fontSize: 13, marginTop: 4 }}>
                  {activeJob.humanCheckpoint.question}
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <input
                    className="wb-input"
                    style={{ flex: 1, minWidth: 180, margin: 0 }}
                    type="text"
                    placeholder="可选备注（如：已完成滑块验证）"
                    value={humanNote}
                    onChange={(e) => setHumanNote(e.target.value)}
                  />
                  <button
                    type="button"
                    className="tab-btn active"
                    disabled={resuming}
                    onClick={() => handleResumeHuman("continue")}
                  >
                    {resuming ? "恢复中..." : "继续执行 →"}
                  </button>
                </div>
              </div>
            )}

            <pre className="wb-terminal">{activeJob.logs.join("\n")}</pre>

            {activeJob.status === "completed" && (
              <button
                type="button"
                className="wb-submit"
                style={{ marginTop: 12 }}
                onClick={() => onRunCompleted(activeJob.runId)}
              >
                打开 4 视图验收报告 →
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
