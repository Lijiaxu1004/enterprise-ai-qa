import React, { useEffect, useState } from "react";
import { parseSingleLineReasonMetadata } from "../src/domain/amount";

interface ExpenseRecord {
  id: number;
  applicant_email: string;
  title: string;
  reason: string;
  items: number[];
  total_amount: number;
  status: string;
  reject_comment: string | null;
}

const ROLE_TOKEN: Record<"employee" | "manager" | "finance", string> = {
  employee: "tok_oa_emp",
  manager: "tok_oa_mgr",
  finance: "tok_oa_fin"
};

export function App() {
  const [role, setRole] = useState<"employee" | "manager" | "finance">("employee");
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [selected, setSelected] = useState<ExpenseRecord | null>(null);
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [itemsInput, setItemsInput] = useState("19.99, 0.02");
  const [declaredTotal, setDeclaredTotal] = useState("20.01");
  const [rejectDialogFor, setRejectDialogFor] = useState<number | null>(null);
  const [rejectComment, setRejectComment] = useState("");
  const [notice, setNotice] = useState("");

  const token = ROLE_TOKEN[role];

  const loadExpenses = () => {
    fetch("/api/expenses", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((rows: ExpenseRecord[]) => setExpenses(rows));
  };

  useEffect(() => {
    loadExpenses();
  }, [role]);

  const handleCreateSubmit = async () => {
    const items = itemsInput
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => !Number.isNaN(n));
    const resp = await fetch("/api/expenses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        title,
        reason,
        items,
        totalAmount: Number(declaredTotal),
        submitNow: true
      })
    });
    const data = await resp.json();
    if (resp.ok) {
      setNotice("报销单已提交");
      loadExpenses();
    } else {
      setNotice(String(data.error ?? "提交失败"));
    }
  };

  const handleResubmitSelected = async () => {
    if (!selected) return;
    const resp = await fetch(`/api/expenses/${selected.id}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        title: selected.title,
        reason: selected.reason,
        items: selected.items,
        totalAmount: selected.total_amount,
        resubmit: true
      })
    });
    if (resp.ok) {
      setNotice("单据已重新提交");
      setSelected(null);
      loadExpenses();
    }
  };

  const handleDeleteDraft = async (id: number) => {
    if (!window.confirm("确定要删除该报销草稿吗？删除后不可恢复。")) {
      return;
    }
    await fetch(`/api/expenses/${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` }
    });
    loadExpenses();
  };

  const detailMeta = selected ? parseSingleLineReasonMetadata(selected.reason) : null;

  return (
    <div style={{ maxWidth: 1080, margin: "0 auto", padding: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0 }}>企业费用报销工作台</h2>
          <small style={{ color: "#6b7280" }}>打款批次按 T+3 账期执行</small>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => setRole("employee")} disabled={role === "employee"}>
            员工视角
          </button>
          <button onClick={() => setRole("manager")} disabled={role === "manager"}>
            部门经理视角
          </button>
          <button onClick={() => setRole("finance")} disabled={role === "finance"}>
            财务视角
          </button>
          <button
            onClick={() =>
              fetch("/api/expenses/export", {
                headers: { Authorization: `Bearer ${token}` }
              })
            }
          >
            导出报销单
          </button>
        </div>
      </header>

      {notice && (
        <div role="alert" style={{ background: "#fef3c7", padding: 10, marginTop: 12, borderRadius: 6 }}>
          {notice}
        </div>
      )}

      {role === "employee" && (
        <section style={{ background: "#fff", padding: 16, borderRadius: 8, marginTop: 16 }}>
          <h3>发起新报销</h3>
          <div style={{ display: "grid", gap: 8, maxWidth: 480 }}>
            <input
              placeholder="报销单标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <textarea
              placeholder="报销事由说明"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <input
              placeholder="金额明细（逗号分隔）"
              value={itemsInput}
              onChange={(e) => setItemsInput(e.target.value)}
            />
            <input
              placeholder="申报总金额"
              value={declaredTotal}
              onChange={(e) => setDeclaredTotal(e.target.value)}
            />
            <button onClick={handleCreateSubmit}>提交报销单</button>
          </div>
        </section>
      )}

      <section style={{ background: "#fff", padding: 16, borderRadius: 8, marginTop: 16 }}>
        <h3>单据列表</h3>
        {expenses.map((exp) => (
          <div
            key={exp.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "10px 0",
              borderBottom: "1px solid #eee"
            }}
          >
            <div style={{ width: 220, whiteSpace: "nowrap" }}>
              <strong>{exp.title}</strong>
            </div>
            <span style={{ background: "#e5e7eb", padding: "2px 8px", borderRadius: 4 }}>
              {exp.status} / ¥{exp.total_amount.toFixed(2)}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button onClick={() => setSelected(exp)}>查看详情</button>
              {role === "employee" && exp.status === "DRAFT" && (
                <button onClick={() => handleDeleteDraft(exp.id)}>删除草稿</button>
              )}
              {role === "manager" && exp.status === "SUBMITTED" && (
                <>
                  <button
                    onClick={() =>
                      fetch(`/api/expenses/${exp.id}/approve`, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${token}` }
                      }).then(() => loadExpenses())
                    }
                  >
                    审批通过
                  </button>
                  <button onClick={() => setRejectDialogFor(exp.id)}>驳回</button>
                </>
              )}
              {role === "finance" &&
                (exp.status === "APPROVED" || exp.status === "SECOND_REVIEW_REQUIRED") && (
                  <button
                    onClick={() =>
                      fetch(`/api/expenses/${exp.id}/payout`, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${token}` }
                      }).then(() => loadExpenses())
                    }
                  >
                    确认打款
                  </button>
                )}
            </div>
          </div>
        ))}
      </section>

      {selected && (
        <section style={{ background: "#fff", padding: 16, borderRadius: 8, marginTop: 16 }}>
          <h3>单据详情 #{selected.id}</h3>
          <p>事由摘要：{detailMeta?.summary}</p>
          {selected.reject_comment && <p style={{ color: "#dc2626" }}>退回意见：{selected.reject_comment}</p>}
          {role === "employee" && (
            <button
              disabled={selected.status !== "DRAFT"}
              onClick={handleResubmitSelected}
            >
              重新提交审批
            </button>
          )}
        </section>
      )}

      {rejectDialogFor !== null && (
        <div
          role="dialog"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.4)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center"
          }}
        >
          <div style={{ background: "#fff", padding: 20, borderRadius: 8, width: 360 }}>
            <h4>填写驳回意见</h4>
            <input
              style={{ width: "100%", marginBottom: 12 }}
              placeholder="请说明退回修改原因"
              value={rejectComment}
              onChange={(e) => setRejectComment(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button onClick={() => setRejectDialogFor(null)}>返回</button>
              <button
                onClick={async () => {
                  await fetch(`/api/expenses/${rejectDialogFor}/reject`, {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      Authorization: `Bearer ${token}`
                    },
                    body: JSON.stringify({ comment: rejectComment })
                  });
                  setRejectDialogFor(null);
                  loadExpenses();
                }}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
