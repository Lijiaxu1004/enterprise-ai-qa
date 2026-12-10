import React, { useEffect, useState } from "react";
import type { FixResult } from "@ai-qa/contracts";
import type { WorkbenchCapabilities, WorkbenchJobRecord } from "../../src/workbench-runner";

interface DefectFixPanelProps {
  runId: string;
  findingsCount: number;
  fixResults: FixResult[];
  onFixed: () => void;
}

export function DefectFixPanel({
  runId,
  findingsCount,
  fixResults,
  onFixed
}: DefectFixPanelProps) {
  const [caps, setCaps] = useState<WorkbenchCapabilities | null>(null);
  const [repoDir, setRepoDir] = useState("");
  const [mode, setMode] = useState<"L2" | "L3">("L2");
  const [includeP2, setIncludeP2] = useState(false);
  const [useMock, setUseMock] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [job, setJob] = useState<WorkbenchJobRecord | null>(null);
  const [errMsg, setErrMsg] = useState("");

  useEffect(() => {
    fetch("/api/workbench/capabilities")
      .then((r) => r.json())
      .then((data: WorkbenchCapabilities) => {
        setCaps(data);
        if (data.llmProvider === "mock") {
          setUseMock(true);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!job || (job.status !== "queued" && job.status !== "running")) return;
    const timer = window.setInterval(() => {
      fetch(`/api/workbench/jobs/${encodeURIComponent(job.jobId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((updated: WorkbenchJobRecord | null) => {
          if (!updated) return;
          setJob(updated);
          if (updated.status === "completed") {
            onFixed();
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [job?.jobId, job?.status, onFixed]);

  const handleStartFix = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoDir.trim()) {
      setErrMsg("请输入本地目标 Git 仓库目录路径");
      return;
    }
    setErrMsg("");
    setSubmitting(true);
    try {
      const resp = await fetch(
        `/api/workbench/runs/${encodeURIComponent(runId)}/fix`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            repoDir: repoDir.trim(),
            mode,
            includeP2,
            useMock
          })
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrMsg(data.error ?? "发起自愈任务失败");
      } else {
        setJob(data as WorkbenchJobRecord);
      }
    } catch {
      setErrMsg("网络请求失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ marginBottom: 16 }}>
      {findingsCount > 0 && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <h3 style={{ margin: 0 }}>L2/L3 缺陷自愈闭环</h3>
            <span className="badge neutral">
              {caps?.writable === false ? "只读模式（仅浏览历史记录）" : "工作台可写"}
            </span>
          </div>

          {caps?.writable === false ? (
            <p style={{ color: "#475569", marginBottom: 0, marginTop: 8 }}>
              当前报告站以只读模式运行（{caps.readOnlyReason ?? "READ_ONLY_MODE"}），如需执行自愈，请本地运行{" "}
              <code>npm run ai-qa -- fix &lt;repo-dir&gt; --run {runId}</code>。
            </p>
          ) : (
            <form onSubmit={handleStartFix} style={{ marginTop: 12 }}>
              <div className="grid-2">
                <div>
                  <label className="wb-label" htmlFor="fix-repo-dir">
                    本地目标 Git 仓库路径
                  </label>
                  <input
                    id="fix-repo-dir"
                    className="wb-input"
                    type="text"
                    placeholder="例如 D:\projects\my-web-app"
                    value={repoDir}
                    onChange={(e) => setRepoDir(e.target.value)}
                  />
                </div>
                <div>
                  <label className="wb-label" htmlFor="fix-mode">
                    自愈模式
                  </label>
                  <select
                    id="fix-mode"
                    className="wb-input"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as "L2" | "L3")}
                  >
                    <option value="L2">L2 只读根因诊断（V4.0 ReAct 工具链，零写入）</option>
                    <option value="L3">L3 隔离分支 ReAct 自主修复 + Verify + ScopeGuard</option>
                  </select>
                </div>
              </div>

              <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
                <label className="wb-check">
                  <input
                    type="checkbox"
                    checked={includeP2}
                    onChange={(e) => setIncludeP2(e.target.checked)}
                  />
                  包含 P2 缺陷
                </label>
                <label className="wb-check">
                  <input
                    type="checkbox"
                    checked={useMock}
                    onChange={(e) => setUseMock(e.target.checked)}
                  />
                  Mock 模式
                </label>
                <button
                  type="submit"
                  className="wb-primary-btn"
                  style={{ width: "auto", padding: "8px 16px" }}
                  disabled={submitting || job?.status === "running"}
                >
                  {job?.status === "running"
                    ? "正在执行自愈..."
                    : mode === "L2"
                      ? "执行 L2 根因诊断"
                      : "执行 L3 隔离分支修复"}
                </button>
              </div>

              {errMsg && (
                <div className="alert-warn" style={{ marginTop: 10 }}>
                  {errMsg}
                </div>
              )}

              {job && (
                <div className="wb-terminal" style={{ marginTop: 12, maxHeight: 200 }}>
                  {job.logs.map((line, i) => (
                    <div key={i} className="wb-log-line">
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </form>
          )}
        </div>
      )}

      {fixResults.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>自愈修复执行汇总（共 {fixResults.length} 轮）</h3>
          {fixResults.map((fr) => (
            <div
              key={`${fr.run_id}-r${fr.round}`}
              style={{
                borderTop: "1px solid #e2e8f0",
                paddingTop: 10,
                marginTop: 10
              }}
            >
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <strong>第 {fr.round} 轮</strong>
                <span className="badge neutral">分支：{fr.branch}</span>
                <span className="badge neutral">
                  提交：{fr.commits.length > 0 ? fr.commits.join(", ") : "无"}
                </span>
                {fr.verify.map((v, idx) => (
                  <span
                    key={idx}
                    className={`badge ${v.exit_code === 0 ? "ready" : "blocked"}`}
                  >
                    {v.command}: exit {v.exit_code}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
