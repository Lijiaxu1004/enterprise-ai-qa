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
  const [maxSteps, setMaxSteps] = useState(6);
  const [budgetUsd, setBudgetUsd] = useState(2.0);
  const [mockMode, setMockMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [activeJob, setActiveJob] = useState<WorkbenchJobRecord | null>(null);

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
          mock: mockMode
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
            浏览器：{caps.browserAvailable ? "✅ Headless Chrome 就绪" : "❌ 未检测到浏览器"} ｜ 模型路由：
            <strong>{caps.llmProvider}/{caps.llmModel}</strong> ｜ 真视觉审校：
            {caps.visionEnabled ? "✅ 已启用" : "纯文本模式"}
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

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "8px 0 14px", color: "#334155" }}>
            <input
              type="checkbox"
              checked={mockMode}
              onChange={(e) => setMockMode(e.target.checked)}
            />
            使用本地离线 Mock 模型（无云端 API Key 或冒烟演示时勾选）
          </label>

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
