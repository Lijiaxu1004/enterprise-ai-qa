# AI QA Guardrails

## GR-001 大额订单二次风险确认属于合规风控设计

```yaml
id: GR-001
type: design_intent
applies_to:
  route: "/m/checkout"
  category:
    - feedback_missing
    - flow_blocked
    - slow_response
  fingerprint: null
effect: suppress
source: "风控合规规范 v2.1"
```

订单金额大于 5000 元时弹出风险确认提示并强制冷静等待 3 秒后方可点击确认按钮，属于反诈合规要求，严禁删除或缩短等待时间。
