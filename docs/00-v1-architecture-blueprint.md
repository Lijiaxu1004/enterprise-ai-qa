# 企业级 AI 拟人化自主测试与自我修复闭环体系 — V1.0 顶层架构设计规格书

> **文档定位**：本规格书用于固化 V1.0 成熟体系的全部核心架构决策、边界约束与协议草案，作为进入细化设计与工程落地前的权威基线。

---

## 一、 V1.0 核心架构决策总表

| 架构维度 | V1.0 拍板决策 | 核心收益 / 解决的痛点 |
| :--- | :--- | :--- |
| **发布与交付形态** | **Docker Compose 私有化部署**（镜像托管私有 GHCR）+ **轻 Web（只读报告站）+ 重 GitHub（GitOps 全交互）** | 零后台权限/CRUD 研发包袱，90% 精力聚焦核心测试与修复引擎；完美嵌入现有 GitHub 研发流 |
| **被测终端范围** | **PC Web + 移动端 H5 + 后端 API**（纯 Docker 原生跑通），执行层抽象 `Driver Adapter` 预留 App/桌面端扩展口 | 覆盖企业绝大多数核心全栈需求，零外部真机运维成本，架构面向未来全平台开放 |
| **测试环境形态** | **全沙箱模式**（基于被测仓库自带 Dockerfile/Compose 拉起独立隔离 Docker Network） | 彻底消灭脏数据污染、公共测试环境被改崩的风险，天然提供物理级上下文隔离 |
| **项目接入方式** | 仓库根目录标准化契约 **`ai-qa.yaml`**（声明 Compose、种子/重置脚本、多角色账号、鉴权与外联 Mock 开关） | 接入配置随代码版本化演进，平台内核与具体业务彻底解耦 |
| **大模型底座** | **纯云端顶级商用 API** + 内部**分层模型路由层**（快思考/定位用低延迟模型，批判/重构用顶级推理与编程模型） | 拉满盲测精准度与修复成功率，同时通过分层路由严控单次闭环 Token 成本 |
| **任务上下文输入** | **探索目标 + 业务红线双输入**（支持 PRD/Issue/PR 描述提炼，PR 触发自动附带功能变更摘要） | Tester 保持无源码盲测锐度，同时严格遵守合规与业务红线，避免误伤刻意设计 |
| **修复授权与跨仓** | **L1 / L2 / L3 三级可配置**（L1 提 Issue / L2 跨仓定位给方案 / L3 闭环提 Draft PR）；只读关联仓定位，写入严控在触发仓 | 兼容保守与激进项目组；解决前后端分离多仓的根因定位，同时杜绝跨仓失控误改 |
| **质量护栏与去噪** | **双层确定性护栏 + 无人值守闭环**：二次复现裁判（Reproducer Gate）+ 跨人格聚类 + 自动沉淀零 Token 回归脚本 + 原有单测 | 将误报率压至极低；避免每轮修复重跑全量视觉 AI 导致 Token 爆炸与功能倒退 |
| **协同与自进化** | **全 GitOps 交互**（PR Label、`/ai-qa` 评论指令、熔断挂起通知）+ 误报反馈自动回写 `guardrails.md` | 无需切换工具，人工反馈直接沉淀为项目防复发知识库，系统越用越懂业务 |
| **技术栈与规模** | **全栈 TypeScript (Node.js)** + **单机 Docker Compose**（Redis 队列 + Postgres/SQLite + 本地产物卷，支持 2–5 并发） | 原生对齐 Playwright、Midscene、MCP、GitHub SDK 与 Web 报告页，单栈极简维护 |

---

## 二、 系统物理隔离拓扑架构

利用单机 Docker Compose 网络与卷隔离，从操作系统和文件系统层面强制执行**“测试端绝不见源码、修复端绝不见评测标准”**的防作弊铁律：

```mermaid
flowchart TB
    subgraph GitHub["GitHub 协作与代码平台"]
        Repo["被测业务仓库 + ai-qa.yaml"]
        PR["PR / Issue / Label / Slash 指令"]
        GHCR["私有镜像仓库 GHCR"]
    end

    subgraph DockerHost["企业 Docker 宿主机 (Docker Compose)"]
        Runner["GitHub Self-hosted Runner / Webhook 网关"]
        Orch["Orchestrator 总控引擎 (TS/Node + Redis + DB)"]
        ReportWeb["只读验收报告站 (Web Viewer: 录屏/对比图/日志)"]

        subgraph NetTest["隔离网络 A: Sandbox Test Net (每次运行动态创建)"]
            Sandbox["被测项目沙箱容器群 (App + DB + Mock)"]
            Tester["Tester-Bot 容器 (绝对无源码卷挂载)"]
            Reproducer["Reproducer 复现与回归容器 (零情绪确定性执行)"]
        end

        subgraph NetFix["隔离网络 B: Fixer Workspace (仅挂载 Git 工作区)"]
            Fixer["Fixer-Agent 容器 (仅见源码 + qa_feedback.json)"]
        end

        Artifacts[("本地产物卷: 录屏 / 截图 / HAR / qa_feedback.json")]
    end

    PR <--> Runner
    Runner <--> Orch
    Orch -->|"1. 拉起沙箱并运行种子脚本"| Sandbox
    Orch -->|"2. 下发目标URL + 人格 + 业务红线"| Tester
    Tester -->|"视觉/API盲测"| Sandbox
    Tester -->|"输出原始发现与证据"| Artifacts
    Orch -->|"3. 触发 P0/P1 二次复现去噪与聚类"| Reproducer
    Reproducer --> Sandbox
    Orch -->|"4. L2/L3 下发确认后的结构化缺陷单"| Fixer
    Repo -->|"拉取触发仓 + 只读关联仓"| Fixer
    Fixer -->|"5. 修改源码/跑单测/重建沙箱或提 Draft PR"| PR
    Artifacts --> ReportWeb
    Orch -->|"回写摘要评论 + 内网报告直达链接"| PR
```

### 物理隔离硬约束
1. **Tester-Bot 容器**：只加入本次任务动态创建的 `NetTest` 网络，仅挂载只读的 `personas/` 配置和只写的 `artifacts/<run_id>/raw/` 目录；**严禁挂载任何 Git 仓库目录**。
2. **Fixer-Agent 容器**：挂载独立的临时 Git 工作目录（触发仓可写，关联仓只读 `ro`）及只读的去噪后 `qa_feedback.json`；**严禁访问人格 Prompt、商业就绪度打分逻辑以及历史回归脚本生成规则**。
3. **沙箱生命周期**：每轮测试开始前执行 `ai-qa.yaml` 定义的数据重置钩子；任务结束（或熔断）后自动回收临时沙箱容器与匿名卷，确保宿主机零残留。

---

## 三、 核心闭环状态机（Orchestrator Engine）

完整覆盖 **L1（盲测）/ L2（诊断）/ L3（闭环修复）** 以及 **去噪、回归防倒退、双重熔断挂起与人工恢复**：

```mermaid
stateDiagram-v2
    [*] --> Queued: GitHub Label / Slash / Cron 触发
    Queued --> SpecExtraction: 解析 ai-qa.yaml 与目标/业务红线
    SpecExtraction --> SandboxBoot: 拉起隔离沙箱 + 注入种子数据与鉴权态
    SandboxBoot --> BlindExploration: 并行调度多维人格 Tester-Bot (Web/H5/API)
    BlindExploration --> DenoiseAndVerify: Reproducer 二次复现 P0/P1 + 跨人格聚类去重

    DenoiseAndVerify --> RecordRegression: 沉淀已通核心路径为确定性回归脚本
    RecordRegression --> StopGateCheck: 裁决器评估商业就绪度与缺陷等级

    StopGateCheck --> ReportAndPublish: L1 模式 或 达标收敛 (P0/P1清零)
    StopGateCheck --> RootCauseOnly: L2 模式 (未达标)
    StopGateCheck --> Suspended: 触发熔断 (连续2轮未解 / 越界修改 / 超预算 / 达上限)
    StopGateCheck --> FixerRepair: L3 模式 (未达标且未熔断)

    RootCauseOnly --> ReportAndPublish: 输出跨仓根因定位与修复建议

    FixerRepair --> ScopeAndBuildCheck: Diff 范围门禁 + 项目 Lint/构建/原有单测
    ScopeAndBuildCheck --> Suspended: 越界修改高危目录或构建持续失败
    ScopeAndBuildCheck --> ZeroTokenRegression: 重建沙箱 + 跑零Token确定性防倒退脚本
    ZeroTokenRegression --> FixerRepair: 回归倒退 (附倒退证据退回本轮修复)
    ZeroTokenRegression --> BlindExploration: 回归全绿 -> 进入下一轮人格复验

    Suspended --> FixerRepair: 人工 GitHub 评论 /ai-qa resume
    Suspended --> ReportAndPublish: 人工评论 /ai-qa stop 或超时归档

    ReportAndPublish --> [*]: 生成静态报告页 + 回写 PR/Issue/Draft PR
```

---

## 四、 核心契约草案

### 1. 项目接入契约：`ai-qa.yaml`（置于被测仓库根目录）

```yaml
version: "1.0"
project:
  name: "order-platform"
  default_mode: "L2" # L1 | L2 | L3

# 1. 沙箱启动与环境夹具契约
sandbox:
  compose_file: "./docker-compose.qa.yml"
  healthcheck_urls:
    - "http://web:3000/health"
    - "http://api:8080/health"
  startup_timeout_sec: 120
  hooks:
    before_run: "docker compose -f docker-compose.qa.yml exec -T api npm run db:seed:qa"
    reset_between_rounds: "docker compose -f docker-compose.qa.yml exec -T api npm run db:reset:qa"
  env_overrides:
    DISABLE_CAPTCHA: "true"
    PAYMENT_GATEWAY_MODE: "mock"

# 2. 全需求入口与驱动声明
targets:
  - id: "pc-web"
    driver: "web-playwright"
    base_url: "http://web:3000"
    viewport: { width: 1440, height: 900 }
  - id: "mobile-h5"
    driver: "h5-playwright"
    base_url: "http://web:3000/m"
    device: "iPhone 14 Pro"
  - id: "core-api"
    driver: "api-critic"
    base_url: "http://api:8080"
    openapi_spec: "./docs/openapi.yaml"

# 3. 多角色账号池（支持跨角色接力业务流）
accounts:
  - role: "customer"
    username: "qa_buyer@corp.local"
    password_env: "QA_BUYER_PASS"
  - role: "approver"
    username: "qa_manager@corp.local"
    password_env: "QA_MANAGER_PASS"

# 4. 业务红线（Tester-Bot 可见，严禁误判为反人类缺陷）
business_guardrails:
  - "订单金额大于 5000 元时的二次风险确认弹窗属于合规要求，不得建议移除"
  - "普通用户不可见财务审批菜单属于权限隔离设计"

# 5. 修复边界与跨仓只读关联（供 L2/L3 Fixer 使用）
repair:
  related_readonly_repos:
    - repo: "my-org/payment-service"
      branch: "main"
  allowed_paths:
    - "apps/web/**"
    - "packages/ui/**"
  forbidden_paths:
    - "apps/api/src/auth/**"
    - "migrations/**"
  verify_commands:
    - "npm run lint"
    - "npm run typecheck"
    - "npm run test:unit"

# 6. 预算与熔断约束
limits:
  max_rounds: 6
  max_consecutive_same_issue: 2
  max_cost_usd: 15.0
```

### 2. GitOps 交互指令协议（收口在 GitHub PR / Issue）

| 交互动作 | 触发方式 | 系统行为 |
| :--- | :--- | :--- |
| **按需启动审计/修复** | PR 打标 `ai-qa:L1` / `L2` / `L3` 或评论 `/ai-qa run --mode=L3 --personas=impatient,novice,pm` | 启动对应模式沙箱闭环，完成后在 PR 回写报告摘要与内网录屏站直达链接 |
| **熔断后人工恢复** | 在熔断提示评论下回复 `/ai-qa resume --hint="请优先检查表单状态重置逻辑"` | 将架构师的指导提示注入 Fixer 上下文，从挂起轮次继续执行 |
| **误报标注与自进化** | 评论 `/ai-qa ignore #BUG-02 --reason="财务合规强制双确认"` | 标记该缺陷为误报并自动提 Commit/追加条目到仓库 `guardrails.md`，后续运行永久生效 |
| **夜间全量回归** | GitHub Actions `schedule` 定时调用 Self-hosted Runner | 跑全套人格 + 确定性回归，仅在发现新增 P0/P1 时自动提 GitHub Issue |

---

## 五、 轻量化只读验收报告站（Web Viewer）核心视图

不做后台管理表单，只做极致好用的 **4 个只读验收视图**（通过 PR/Issue 中的链接直接打开 `/runs/<run_id>`）：

1. **商业就绪度总览页**：多维度评分（功能阻断 / 交互友好度 / 数据真实性 / 商业合规）、各轮次 P0–P3 缺陷收敛曲线、总耗时与 Token 成本明细。
2. **人格视角时间轴回放页**：左侧播放带操作红点标注的**高清录屏**，右侧同步滚动该人格的**内心独白（快思考直觉 + 慢思考吐槽）**与同期 Console/Network 异常抓包。
3. **缺陷证据与修复对比页（Before / After）**：按聚类后的缺陷卡片展示，支持**修复前后截图卷帘对比（Slider）**、复现步骤 JSON、Reproducer 二次复现状态、以及对应的 Git Commit / Draft PR Diff 链接。
4. **防倒退护栏审计页**：展示自动沉淀的确定性回归脚本执行结果、原有单测/Lint 结果、以及被拦截的跨仓/越界风险记录。

---

## 六、 V1.0 深度打磨路线（先设计定型，再编码实现）

为了确保 V1.0 一次打磨到位、真正解决企业问题，建议在写业务代码前，先按顺序逐一敲定以下 **5 份核心子设计规格**：

1. **契约与数据结构规格（Schemas）**：定死 `qa_feedback.schema.json`、`persona.schema.json`、`run_state.schema.json` 与 `guardrails.md` 的标准格式。
2. **多端 Driver Adapter 接口规格**：定死 `WebPlaywrightDriver`、`H5Driver`、`ApiCriticDriver` 统一的 Action/Observation/Evidence 抽象接口（并预留 `MobileAppDriver` 接口签名）。
3. **双系统人格与去噪 Prompt 工程规格**：设计 4–5 套企业级标准人格档案、Critic 四维评估 Prompt、Reproducer 二次复现判定规则与跨人格聚类算法。
4. **Docker 编排与安全隔离规格**：设计 Orchestrator 动态拉起/销毁隔离网络沙箱的调度器机制（Docker Socket 安全封装、并发端口与资源配额隔离、日志流采集）。
5. **验收基准集（Golden Benchmark）**：精选 2–3 个企业真实业务场景（含刻意植入的功能 Bug、反人类 UX、接口异常与业务红线），用硬指标（**P0/P1 有效率 ≥ 85%、零越界修改、单次闭环成本可控**）作为 V1.0 毕业验收标准。
