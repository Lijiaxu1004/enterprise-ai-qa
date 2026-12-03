# AI QA Guardrails

## GR-001 普通员工隐藏财务工作台属于权限隔离设计

```yaml
id: GR-001
type: design_intent
applies_to:
  route: "/expenses"
  category:
    - flow_blocked
  fingerprint: null
effect: suppress
source: "企业内控权限矩阵 v1.0"
```

普通员工仅展示个人申报列表，不渲染财务打款面板。

## GR-002 页面副标题中的结算账期术语已确认保留

```yaml
id: GR-002
type: false_positive
applies_to:
  route: "/expenses"
  category:
    - misleading_copy
  fingerprint: "fp_6d402bf50cc5"
effect: suppress
source: "PR #19 /ai-qa ignore by finance-lead"
```

页面顶部“打款批次按 T+3 账期执行”属于公司内部通用财务术语，已人工确认为非缺陷。
