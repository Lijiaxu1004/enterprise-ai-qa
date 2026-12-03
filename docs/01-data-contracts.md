# 子规格 01：核心数据契约（Schemas）

> 上游依据：[v1_architecture_blueprint.md](./00-v1-architecture-blueprint.md)
> 范围：定死系统内所有模块之间传递的数据格式。后面的 Driver、人格引擎、去噪、Fixer、报告站都只依赖这里的契约。

---

## 0. 设计原则

1. **一份事实，多种投影**：缺陷只有一份完整记录（`Finding`）。发给 Fixer 的是裁剪过的投影（`FixTicket`），用来在**数据层面**保证"修复端看不到评测标准"，不只靠容器隔离。
2. **没有证据就不算缺陷**：缺陷等级越高，必须附带的证据越多，由 Schema 强制校验，不靠 Prompt 自觉。
3. **跨轮次可追踪**：每个缺陷有稳定的指纹（`fingerprint`），第 1 轮和第 5 轮发现的同一个问题能对上号，这是"连续 2 轮未修好就熔断"和"防倒退"的基础。
4. **所有契约带版本号**：`schema_version` 必填，升级时向下兼容一个大版本。

---

## 1. 契约清单与数据流向

| 契约 | 谁写 | 谁读 | 存放位置 |
| :--- | :--- | :--- | :--- |
| `persona.json` | 人（随仓库或平台内置库） | Tester-Bot、Critic | `configs/personas/` |
| `RawObservation` | Tester-Bot | Orchestrator（去噪） | `artifacts/<run>/raw/` |
| `Finding` | Orchestrator（去噪 + 聚类后） | 报告站、GitHub 回写、裁决器 | `artifacts/<run>/findings.json` |
| `FixTicket`（即对外的 `qa_feedback.json`） | Orchestrator（从 Finding 投影） | **仅 Fixer-Agent** | `artifacts/<run>/fixer/qa_feedback.json` |
| `FixResult` | Fixer-Agent | Orchestrator | `artifacts/<run>/fixer/fix_result.json` |
| `run_state.json` | Orchestrator | 报告站、GitHub 回写 | 数据库 + `artifacts/<run>/run_state.json` |
| `guardrails.md` | 人（经 `/ai-qa ignore` 自动追加） | Tester-Bot、去噪器、Fixer | 被测仓库 `.ai-qa/guardrails.md` |

```mermaid
flowchart LR
    P["persona.json"] --> T["Tester-Bot"]
    G["guardrails.md"] --> T
    T --> R["RawObservation"]
    R --> D["去噪 / 复现 / 聚类"]
    G --> D
    D --> F["Finding（完整记录）"]
    F --> W["报告站 / GitHub"]
    F -->|"投影：去掉人格与评分"| Q["FixTicket = qa_feedback.json"]
    Q --> X["Fixer-Agent"]
    G --> X
    X --> FR["FixResult"]
    FR --> S["run_state.json"]
    F --> S
```

---

## 2. 缺陷等级的客观定义（全系统统一）

AI 最容易在等级上"情绪化"。所以等级按**可判定的事实**定义，Critic 只能在规则范围内选择，去噪器会复核。

| 等级 | 判定标准（满足任一） | 必须附带的证据 | 是否要二次复现 |
| :--- | :--- | :--- | :--- |
| **P0 阻断** | 核心业务流程走不通；数据丢失或写错；越权访问；白屏/崩溃；接口 5xx 导致功能不可用 | 步骤序列 + 前后截图 + 录屏片段 + Console/Network 日志 | 必须，2 次中至少 2 次复现 |
| **P1 严重** | 功能可用但结果错误；主要流程需要绕路才能完成；违反 `business_guardrails` | 步骤序列 + 前后截图 + 相关日志 | 必须，2 次中至少 1 次复现（1 次则标 `flaky`） |
| **P2 体验** | 交互反人类、反馈缺失、文案误导、移动端适配问题，但不影响完成任务 | 步骤序列 + 截图 | 不要求 |
| **P3 建议** | 优化建议、视觉细节 | 截图 | 不要求，且不进入 L3 自动修复 |

> P3 默认只进报告，不建 Issue，不进修复队列，避免噪音。

---

## 3. `persona.json`

```jsonc
{
  "schema_version": "1.0",
  "id": "impatient-mobile-user",
  "version": 3,
  "display_name": "急性子手机用户",
  "profile": {
    "background": "35 岁销售，通勤时用手机下单，没耐心看说明",
    "tech_literacy": "low",            // low | medium | high
    "domain_knowledge": "none"         // none | basic | expert
  },
  "behavior": {
    "patience_sec": 3,                 // 页面无反馈超过多少秒就判定"卡了"并尝试重复点击/返回
    "reading_depth": "skim",           // skim | normal | thorough
    "input_style": "sloppy",           // careful | normal | sloppy（会输错、漏填、粘贴带空格内容）
    "error_recovery": "give_up_fast",  // persistent | normal | give_up_fast
    "preferred_targets": ["mobile-h5"]
  },
  "focus": ["加载速度", "按钮可点区域", "错误提示是否看得懂"],
  "critic_weights": {                  // 该人格在四个评估维度上的权重，合计 1.0
    "functional": 0.3,
    "usability": 0.4,
    "data_integrity": 0.1,
    "compliance": 0.2
  },
  "model_tier": {
    "act": "fast",                     // 动作定位用快速模型
    "critique": "reasoning"            // 吐槽与评分用推理模型
  },
  "budget": {
    "max_steps": 60,
    "max_minutes": 10
  }
}
```

**V1.0 内置 5 个标准人格**：急性子手机用户、第一次用的新手、挑刺的产品经理、恶意/异常输入用户（偏 API 与表单边界）、权限越界试探者（偏多角色）。项目可以在仓库 `.ai-qa/personas/` 中覆盖或新增。

---

## 4. `RawObservation`（Tester-Bot 的原始输出）

未经审核的原始发现。允许有误报，去噪器会处理。

```jsonc
{
  "schema_version": "1.0",
  "run_id": "run_20261202_0931_a1b2",
  "round": 2,
  "persona_id": "impatient-mobile-user",
  "target_id": "mobile-h5",
  "observation_id": "obs_0017",
  "claimed_severity": "P1",
  "category": "feedback_missing",      // 见第 9 节分类枚举
  "title": "提交订单后 5 秒无任何反馈，重复点击生成了两笔订单",
  "inner_monologue": {
    "fast": "点了没反应？再点一下。",
    "slow": "没有 loading，也没禁用按钮，结果出现两笔订单，这是严重问题。"
  },
  "steps": [ /* 见第 8 节 Step 结构 */ ],
  "evidence": { /* 见第 8 节 Evidence 结构 */ },
  "location": {
    "route": "/m/checkout",
    "element_anchor": "提交订单按钮",    // 语义锚点，非 CSS 选择器
    "api": "POST /api/orders"
  }
}
```

---

## 5. `Finding`（去噪、复现、聚类后的确认缺陷）

```jsonc
{
  "schema_version": "1.0",
  "finding_id": "BUG-03",              // 在一次 run 内递增，用于 /ai-qa ignore #BUG-03
  "fingerprint": "fp_9c1e47",          // 跨轮次、跨 run 稳定，算法见第 7 节
  "severity": "P0",                    // 去噪器复核后的最终等级，可能低于 claimed_severity
  "category": "duplicate_submission",
  "title": "订单提交无防重，重复点击产生重复订单",
  "status": "confirmed",               // 生命周期见第 6 节
  "reproduction": {
    "attempts": 2,
    "succeeded": 2,
    "verdict": "stable"                // stable | flaky | not_reproduced
  },
  "cluster": {
    "observation_ids": ["obs_0017", "obs_0042", "obs_0058"],
    "personas": ["impatient-mobile-user", "novice-user", "malicious-input-user"]
  },
  "canonical_steps": [ /* 去噪器整理后的最短复现步骤 */ ],
  "evidence": { /* 取最清晰的一组 */ },
  "location": {
    "target_id": "mobile-h5",
    "route": "/m/checkout",
    "element_anchor": "提交订单按钮",
    "api": "POST /api/orders"
  },
  "expected": "点击后立即进入加载状态并禁用按钮，同一操作只生成一笔订单",
  "actual": "无加载反馈，连续点击 2 次产生 2 笔订单",
  "guardrail_refs": [],                 // 若触及业务红线，填红线条目 id
  "critic_scores": {                    // 仅报告站使用，绝不进入 FixTicket
    "functional": 2, "usability": 3, "data_integrity": 1, "compliance": 5
  },
  "history": [
    { "round": 1, "status": "confirmed" },
    { "round": 2, "status": "still_failing" }
  ],
  "github": { "issue_number": 214, "fix_pr_number": null }
}
```

---

## 6. 缺陷生命周期

```mermaid
stateDiagram-v2
    [*] --> raw: Tester 上报
    raw --> rejected: 证据不足 / 命中 guardrails
    raw --> flaky: 复现不稳定
    raw --> confirmed: 复现通过
    confirmed --> in_fix: L3 派发给 Fixer
    in_fix --> fixed: 下一轮复测通过
    in_fix --> still_failing: 下一轮仍复现
    still_failing --> in_fix: 未达熔断阈值
    still_failing --> escalated: 连续 2 轮未修好 -> 熔断
    fixed --> regressed: 之后某轮回归脚本失败
    regressed --> in_fix
    confirmed --> ignored: /ai-qa ignore
    escalated --> in_fix: /ai-qa resume
    fixed --> [*]
    ignored --> [*]
    rejected --> [*]
```

- `flaky` 进入报告的独立分区，不建 Issue、不触发修复，但累计 3 次 run 都出现时自动升级为 `confirmed`（P2）。
- `fixed` 的缺陷会把它的 `canonical_steps` 写入确定性回归脚本库，之后每轮必跑。

---

## 7. 指纹算法（`fingerprint`）

用于跨人格去重、跨轮次追踪、`/ai-qa ignore` 永久生效。

```
fingerprint = hash(
  target_id
  + normalize(route)          // /orders/1234 -> /orders/:id
  + normalize(element_anchor) // 语义锚点经小模型归一化，如"提交订单按钮"/"下单按钮" -> "submit_order"
  + api_method_and_path_pattern
  + category
)
```

- 不包含 `title`、`persona_id`、截图等容易变化的内容。
- 归一化后的锚点词表按项目缓存，保证同一个按钮在不同轮次得到相同的值。
- 已知风险：页面大改版后指纹会变，旧的 `ignore` 失效。V1.0 接受这个风险，报告中提示"疑似已忽略问题再次出现"。

---

## 8. 公共子结构

### Step

```jsonc
{
  "index": 3,
  "action": "click",                  // navigate | click | type | select | scroll | wait | api_call | assert
  "target": "提交订单按钮",           // 语义描述
  "value": null,
  "timestamp_ms": 48210,              // 相对录屏起点，用于报告站时间轴跳转
  "screenshot_before": "shots/r2_obs17_s3_before.png",
  "screenshot_after": "shots/r2_obs17_s3_after.png"
}
```

### Evidence

```jsonc
{
  "video_clip": { "file": "video/r2_impatient.webm", "start_ms": 45000, "end_ms": 56000 },
  "screenshots": ["shots/r2_obs17_s3_after.png"],
  "console_errors": [{ "level": "error", "text": "...", "timestamp_ms": 48900 }],
  "network": [{ "method": "POST", "url": "/api/orders", "status": 201, "count": 2 }],
  "har_file": "har/r2_impatient.har",
  "db_assertion": { "query_ref": "orders_by_user", "expected_count": 1, "actual_count": 2 }
}
```

所有文件路径都相对于 `artifacts/<run_id>/`。

---

## 9. 缺陷分类枚举（`category`）

| 大类 | 枚举值 |
| :--- | :--- |
| 功能 | `flow_blocked`、`wrong_result`、`crash_or_blank`、`server_error` |
| 数据 | `data_loss`、`data_inconsistent`、`duplicate_submission` |
| 安全与权限 | `unauthorized_access`、`sensitive_data_exposed`、`input_validation_missing` |
| 体验 | `feedback_missing`、`misleading_copy`、`layout_broken`、`touch_target_small`、`slow_response` |
| 合规 | `guardrail_violation` |

分类固定，不允许 AI 自造。新增分类需要升级 `schema_version`。

---

## 10. `FixTicket`（即 `qa_feedback.json`，Fixer 唯一能看到的缺陷数据）

从 `Finding` 投影得来，**明确去掉**：`persona_id`/人格信息、`inner_monologue`、`critic_scores`、商业就绪度评分、回归脚本内容。

```jsonc
{
  "schema_version": "1.0",
  "run_id": "run_20261202_0931_a1b2",
  "round": 2,
  "repair_scope": {
    "writable_repo": "my-org/order-platform",
    "allowed_paths": ["apps/web/**", "packages/ui/**"],
    "forbidden_paths": ["apps/api/src/auth/**", "migrations/**"],
    "readonly_repos": ["my-org/payment-service"]
  },
  "tickets": [
    {
      "ticket_id": "BUG-03",
      "fingerprint": "fp_9c1e47",
      "severity": "P0",
      "category": "duplicate_submission",
      "title": "订单提交无防重，重复点击产生重复订单",
      "expected": "点击后立即进入加载状态并禁用按钮，同一操作只生成一笔订单",
      "actual": "无加载反馈，连续点击 2 次产生 2 笔订单",
      "steps": [ /* canonical_steps，只保留 action/target/value */ ],
      "evidence_summary": {
        "screenshots": ["shots/r2_obs17_s3_after.png"],
        "console_errors": [],
        "network": [{ "method": "POST", "url": "/api/orders", "status": 201, "count": 2 }]
      },
      "location_hint": { "route": "/m/checkout", "api": "POST /api/orders" },
      "previous_attempts": [
        { "round": 1, "summary": "在前端加了 loading 状态，但按钮未禁用", "result": "still_failing" }
      ]
    }
  ]
}
```

`previous_attempts` 让 Fixer 知道上一轮哪种改法没用，避免原地打转。

---

## 11. `FixResult`（Fixer 的输出）

```jsonc
{
  "schema_version": "1.0",
  "run_id": "run_20261202_0931_a1b2",
  "round": 2,
  "branch": "ai-qa-fix/pr-128",
  "commits": ["a1b2c3d"],
  "per_ticket": [
    {
      "ticket_id": "BUG-03",
      "action": "fixed",               // fixed | root_cause_only | out_of_scope | cannot_fix
      "root_cause": "提交按钮 onClick 未做 pending 锁，后端接口也无幂等键",
      "changed_files": ["apps/web/src/pages/checkout/SubmitButton.tsx"],
      "cross_repo_issue": {            // 根因在只读仓时填写
        "repo": "my-org/payment-service",
        "suggestion": "POST /api/orders 增加 Idempotency-Key 校验"
      }
    }
  ],
  "verify": [
    { "command": "npm run lint", "exit_code": 0 },
    { "command": "npm run test:unit", "exit_code": 0 }
  ],
  "scope_violations": []               // 非空即熔断
}
```

---

## 12. `run_state.json`

```jsonc
{
  "schema_version": "1.0",
  "run_id": "run_20261202_0931_a1b2",
  "trigger": {
    "source": "pr_label",              // pr_label | slash_command | schedule | manual
    "repo": "my-org/order-platform",
    "pr_number": 128,
    "head_sha": "e4f5a6b",
    "actor": "zhangsan"
  },
  "mode": "L3",
  "state": "FixerRepair",              // 与蓝图状态机节点一一对应
  "current_round": 2,
  "personas": ["impatient-mobile-user", "novice-user", "picky-pm"],
  "targets": ["pc-web", "mobile-h5", "core-api"],
  "rounds": [
    {
      "round": 1,
      "started_at": "2026-12-02T09:31:00+08:00",
      "ended_at": "2026-12-02T09:52:13+08:00",
      "findings_by_severity": { "P0": 1, "P1": 3, "P2": 6, "P3": 4 },
      "regression": { "scripts": 0, "passed": 0, "failed": 0 },
      "cost_usd": 3.42
    }
  ],
  "readiness_score": null,             // 结束时填写，0-100
  "budget": { "limit_usd": 15.0, "spent_usd": 6.10 },
  "circuit_breaker": {
    "tripped": false,
    "reason": null,                    // same_issue_twice | scope_violation | budget_exceeded | max_rounds | build_failed
    "finding_ids": []
  },
  "outputs": {
    "report_url": "http://ai-qa.corp.local/runs/run_20261202_0931_a1b2",
    "issues": [214, 215],
    "draft_pr": null
  }
}
```

---

## 13. `guardrails.md`（项目防复发知识库）

人能直接读、能在 PR 里 review，同时机器能解析。每条用一个 YAML 代码块描述，代码块外可以写自由说明。

````markdown
# AI QA Guardrails

## GR-001 大额订单二次确认属于合规设计

```yaml
id: GR-001
type: design_intent          # design_intent | false_positive | regression_lock | business_rule
applies_to:
  route: "/checkout"
  category: ["feedback_missing", "flow_blocked"]
  fingerprint: null          # 可选，精确匹配某个缺陷
effect: suppress             # suppress（不报）| downgrade（降级）| enforce（必须遵守的红线）
source: "PR #96 评论 by lisi, 2026-11-20"
```

金额大于 5000 元时弹出风险确认属于风控要求，不要建议移除。
````

- `/ai-qa ignore #BUG-02 --reason=...` 会自动生成一条 `false_positive` 条目，以 Commit 形式推到当前 PR 分支，由人 review。
- `regression_lock` 类型由系统在缺陷 `fixed` 后自动生成，内容是"这个指纹修过，回归失败直接标 P0 `regressed`"。

---

## 14. 待确认事项

以下三点会影响后续子规格，建议在进入子规格 02 前确认：

1. **P1 的复现门槛**：目前定为"2 次中 1 次复现即确认、标记 `flaky`"。如果希望误报更低，可以改成"2 次都复现才确认"，代价是会漏掉一部分偶发但真实的问题（例如并发、时序类问题）。
2. **P2 是否建 Issue**：目前 P2 只进报告和 PR 评论，不自动建 Issue。如果项目组习惯在 GitHub 管所有体验问题，可以改为建 Issue 并打 `ai-qa:ux` 标签。
3. **`guardrails.md` 的写入方式**：目前是 `/ai-qa ignore` 自动提交到当前 PR 分支。另一种做法是单独开一个小 PR，审核更干净，但会多一个 PR。
