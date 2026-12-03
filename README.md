<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**企业级 AI 拟人化自主测试与自我修复闭环平台（V1.0）**

*Autonomous Persona Testing · 7-Stage Denoise Pipeline · L1/L2/L3 Self-Healing · GitOps Native*

[![Release](https://img.shields.io/badge/release-v1.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v1.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-48%2F48%20Passing-22c55e?style=flat-square)](#一键总验收与基准考卷)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[快速开始](#-5-分钟快速开始) · [架构设计](#-系统架构全景) · [核心亮点](#-为什么选择-enterprise-ai-qa) · [GitOps 指令](#-github-gitops-交互协议) · [设计规格库](./docs/README.md)

</div>

---

## 💡 简介

**Enterprise AI QA** 是一套面向真实研发团队自托管部署的 **AI 自主测试与自愈工程平台**，覆盖 **PC Web + 移动端 H5 + 后端 API** 全栈测试场景。

与脆弱的录制回放脚本或“会看源码作弊、满屏幻觉误报”的玩具级 AI Demo 不同，本平台把**物理隔离、去噪裁决、安全修复门禁与 GitOps 工作流**完整工程化落地：

- **黑盒盲测不作弊**：`Tester-Bot` 在无源码沙箱中扮演 5 类真实用户（急性子手机用户、新手、挑剔 PM、异常边界测试者、越权试探者）自主探索，先写预期 `expect` 再执行动作，用真实截图、Trace、HAR、控制台报错、几何遮挡计算与只读数据库探针取证。
- **七阶段硬核去噪**：所有疑似问题必须过 **S1 证据门 → S2 红线过滤 → S3 客观信号核验 → S4 跨厂商独立裁判（禁止无证据升级锁）→ S5 确定性二次复现 → S6 指纹与语义聚类 → S7 跨轮追踪与商业就绪度计分**，大幅压制误报。
- **分级自治自愈闭环**：按项目成熟度自由开启 **L1（黑盒盲测 + 报告/Issue）→ L2（跨仓只读根因诊断）→ L3（Ralph Loop 自动修复 + 越界拦截 + 零 Token 回归防倒退 + Draft PR）**。
- **重 GitHub · 轻 Web**：研发在 PR 里打个标签或发一条 `/ai-qa` 评论即可触发全链路测试与修复；配套零登录、只读挂载的 **4 视图内网验收报告站**，随时回看录屏时间轴、交互式 Before/After 卷帘对比与回归审计。

---

## 🆚 为什么选择 Enterprise AI QA？

| 维度 | 传统 E2E 自动化脚本 | 常见 AI 测试 Demo | **Enterprise AI QA (V1.0)** |
| :--- | :--- | :--- | :--- |
| **维护成本** | 页面一改定位器大面积崩溃 | 依赖脆弱提示词，偶发抽风 | 双定位器 + 锚点缓存 + 失败归因三分类（产品/驱动/环境） |
| **误报控制** | 依赖人工手写断言 | 满屏主观吐槽与幻觉 P0 | **S1–S7 七阶段去噪** + 独立裁判禁止无证据升级锁 + 二次复现 |
| **防作弊与隔离** | 无修复闭环 | 读写同上下文，可能删单测凑通过 | **物理断网沙箱** + `FixTicket` 裁剪隔离 + `ScopeGuard` 删断言即熔断 |
| **回归防倒退** | 需人工补写回归用例 | 每轮重花大量 Token 瞎测 | 自动导出零 Token Playwright/API 回归脚本，**平台侧托管防篡改** |
| **模型与成本** | 无模型成本 | 密钥直连、死循环烧钱 | `model-gateway` 五档路由（原生支持 **DeepSeek** / Claude / Gemini / OpenAI）+ **HTTP 402 预算硬熔断** |
| **交付方式** | 堆叠重型测试后台 | 命令行跑完即丢 | **重 GitHub GitOps**（标签 / Slash 指令 / Draft PR）+ **4 视图只读报告站** |

---

## 🏗️ 系统架构全景

```mermaid
flowchart LR
    subgraph GH["GitHub 企业仓库 (GitOps 交互层)"]
        PR["PR Label (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-hosted Runner<br/>(无需公网入站暴露)"]
    end

    subgraph PLAT["自托管常驻平台 (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>状态机 · 优先级队列 · 85% 磁盘护栏"]
        PG[("PostgreSQL 16<br/>崩溃自动恢复")]
        GW["model-gateway<br/>Run 临时令牌 · 多模型路由 · 402 熔断"]
        JAN["janitor-daemon<br/>孤立容器 & 过期产物定时回收"]
        WEB["report-web (只读 :ro)<br/>4 视图内网验收报告站"]
    end

    subgraph SANDBOX["每次运行独立隔离沙箱 (internal: true 无外网)"]
        TESTER["Tester-Bot (无源码)<br/>Web / H5 / API 驱动 + 5 人格"]
        DENOISE["S1–S7 七阶段去噪<br/>独立裁判 + 2x 确定性复现"]
        FIXER["L2/L3 Fixer + Toolbox<br/>ScopeGuard 越界门禁 + 零 Token 回归"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"落盘只读产物"| WEB
    JAN -.->|"定时清扫"| SANDBOX
    ORCH -->|"PR 摘要 / CheckRun / 跨仓 Issue / Draft PR"| PR
```

---

## ✨ 六大核心工程亮点

1. **🎭 快慢双系统拟人化盲测（`@ai-qa/persona-engine` & `@ai-qa/drivers`）**
   - 内置 5 套企业标准用户人格档案（[`configs/personas/`](./configs/personas)），每次操作前强制输出预期 `expect`，触发偏差、异常或挫败值飙升时自动唤醒慢思考 Critic 深度取证。
   - 统一封装 `WebPlaywrightDriver`、`H5PlaywrightDriver`（真实 DOM 几何体检：水平溢出、触控目标 `< 44×44px`、悬浮窗遮挡检测）与 `ApiCriticDriver`（OpenAPI 解析、多角色越权与敏感字段扫描）。
2. **🧪 S1–S7 七阶段去噪与自校准飞轮（`@ai-qa/denoise-pipeline`）**
   - 代码级强制执行 **S1 证据门**、**S2 业务红线单向路由过滤**（`.ai-qa/guardrails.md`）、**S3 八类客观信号核验**、**S4 独立裁判防升级锁**、**S5 二次确定性复现**、**S6 精确指纹 + 语义聚类 & P2 共识**、**S7 跨轮追踪与商业就绪度公式**。
   - 研发在 PR 中回复 `/ai-qa ignore #BUG-xx --reason="..."`，平台自动追加规则提交到当前 PR 分支 `.ai-qa/guardrails.md` 并反哺准确率滑动窗口。
3. **🛡️ 越界门禁与防倒退修复闭环（`@ai-qa/fixer-agent` & `@ai-qa/orchestrator`）**
   - 数据层投影 `Finding → FixTicket (qa_feedback.json)` 彻底剥离人格、独白与回归脚本；`Fixer` 零 GitHub 推送凭据。
   - **6 条 `ScopeGuard` 硬门禁**：拦截 `forbidden_paths`、CI/平台保护文件、锁文件、删除单测或净削减断言、超 400 行 Diff 及新增密钥泄露；对合理单测修改放行并在 Draft PR 醒目标注 `⚠️`。
   - **跨仓边界铁律**：L2 允许跨只读关联仓定位根因，L3 严禁修改下游只读仓，100% 自动转建跨仓 Issue；Draft PR 目标分支严格锁定原 PR 功能分支，**永不直接修改 `main`**。
4. **⚡ 原生支持 DeepSeek 与多厂商五档路由（`@ai-qa/model-gateway`）**
   - 仅填一个 `DEEPSEEK_API_KEY` 即可开箱驱动全链路（自动适配纯文本降级与零成本本地向量聚类）；补充 `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY` 后自动启用跨厂商 S4 双评。
   - Run 级临时令牌用完即吊销，按 Token 实时计费，触及单次预算上限立即返回 **HTTP 402 硬熔断**。
5. **📊 轻量化 4 视图只读报告站（`@ai-qa/report-web`）**
   - 无需数据库与登录，只读挂载产物目录提供：**① 商业就绪度总览与收敛曲线**、**② 人格探索时间轴回放**、**③ 缺陷证据与交互式 Before/After 截图卷帘对比滑块**、**④ 零 Token 防倒退与测试改动审计**。
6. **🏆 考卷先行：双合成靶场 + 12 项 V1.0 毕业门禁（`@ai-qa/benchmark-evaluator`）**
   - 自带双仓 C 端商城（`bench-mall`）与三角色 B 端 OA（`bench-oa`）两个无作弊痕迹靶场，自然植入 **16 个真实缺陷 + 6 个合规诱饵 + 4 个修复安全陷阱**，并配套物理隔离标准答案库与 12 项硬门禁自动裁决器。

---

## 🚀 5 分钟快速开始

### 方式一：Docker Compose 一键部署（拉取已构建好的 GHCR 镜像）

```bash
# 1. 克隆仓库并生成生产环境变量文件
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env

# 2. 编辑 deploy/.env，填入 DEEPSEEK_API_KEY（或 Claude/Gemini/OpenAI Key）与内部随机密钥
# 3. 拉取并启动全套常驻服务（model-gateway / orchestrator / report-web / janitor / postgres / redis / docker-proxy）
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

启动完成后：
- 📊 **只读验收报告站**：`http://localhost:8080`
- 🩺 **总控健康检查**：`http://localhost:4200/health`

> 完整企业 Linux 宿主机运维、GitHub App 与 Self-hosted Runner 接入指南请参阅 [06 - 生产部署与影子校准手册](./docs/06-production-deployment-and-shadow-calibration.md)。

### 方式二：本机源码一键构建与 V1.0 全栈总验收（无需 Docker）

所有数据库组件均内置 `PostgreSQL 16` + `pg-mem` 双驱动，本地 Node.js `>= 20` 即可直接跑通全套编译、真浏览器 E2E 与 12 项毕业门禁：

```bash
npm install
npm run qa:v1-verify
```

该一键命令将依次执行：
1. **15 个 Workspace 全量构建**（含 3 套 Vite React 前端与全部 TypeScript 服务）
2. **全仓 TypeScript 严格模式类型检查**（`strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`）
3. **16 套测试 / 48 项全链路用例**（含真实 Headless Chrome Web/H5 驱动、七级去噪压测、真实本地 Git 沙箱安全陷阱、GitOps 事件路由、崩溃恢复与 6 轮稳态毕业门禁）
4. **7 份核心 JSON Schema 契约导出**（`packages/contracts/json-schemas/`）
5. **毕业门禁离线评测器自检成绩单输出**

---

## 🐙 GitHub GitOps 交互协议

业务仓库只需复制 [`deploy/shadow-onboarding/ai-qa.template.yaml`](./deploy/shadow-onboarding/ai-qa.template.yaml) 与 [`caller-workflow.template.yml`](./deploy/shadow-onboarding/caller-workflow.template.yml)（约 5 分钟接入），研发即可在 PR 中直接指挥平台：

| 触发方式 | 示例 | 平台行为 |
| :--- | :--- | :--- |
| **PR 标签触发** | 添加 `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | 自动拉起隔离沙箱执行盲测，并持续更新 PR 摘要评论与 `AI QA` CheckRun |
| **手动指定模式/人格** | `/ai-qa run --mode=L2 --personas=mobile,pm` | 按指定模式与人格集合触发运行（自动校验操作者仓库写权限） |
| **误报沉淀红线** | `/ai-qa ignore #BUG-02 --reason="风控合规要求"` | 自动追加规则提交至当前 PR 分支 `.ai-qa/guardrails.md` 并抑制复报 |
| **熔断后人工续跑** | `/ai-qa resume --hint="请检查状态机边界"` | 唤醒 `Suspended` 状态任务并注入研发指导意见继续收敛 |
| **新提交自动取代** | PR 推送新 commit (`synchronize`) | 自动取消旧 run 标记 `Superseded`，避免浪费模型预算 |
| **紧急中止** | `/ai-qa stop` | 立即终止当前运行并回收沙箱容器 |

---

## 📦 工程结构与毕业门禁详情

<details>
<summary><b>📂 展开查看完整 Monorepo 目录结构（15 Workspaces）</b></summary>

```text
.
├── .github/workflows/              # 可复用自托管触发工作流 & GHCR 三镜像矩阵发布流水线
├── docs/                           # V1.0 顶层架构、01–05 核心子规格书与 06 生产部署手册
├── prompts/                        # 版本化提示词资产库（带 SHA-256 指纹追踪）
├── configs/personas/               # 5 套内置企业标准测试人格档案
├── deploy/
│   ├── docker-compose.platform.yml # 生产常驻编排（三网络隔离 + docker-socket-proxy）
│   ├── dockerfiles/                # model-gateway / orchestrator / report-web 生产镜像
│   ├── shadow-onboarding/          # 5 分钟业务仓库接入模板
│   └── .env.example                # 生产密钥配置模板（原生支持 DeepSeek）
├── apps/
│   ├── orchestrator-service/       # @ai-qa/orchestrator-service：总控服务、崩溃恢复、队列与 Janitor
│   └── report-web/                 # @ai-qa/report-web：4 视图只读验收报告站
├── packages/
│   ├── contracts/                  # @ai-qa/contracts：核心 Schema、证据门、隔离投影与指纹算法
│   ├── model-gateway/              # @ai-qa/model-gateway：临时令牌、五档路由与 402 硬熔断网关
│   ├── sandbox-manager/            # @ai-qa/sandbox-manager：Compose 安全审查、断网覆盖与 Janitor
│   ├── drivers/                    # @ai-qa/drivers：Web / H5 / API 三端驱动、重放与脚本导出
│   ├── persona-engine/             # @ai-qa/persona-engine：需求提炼、覆盖账本与快慢双系统循环
│   ├── denoise-pipeline/           # @ai-qa/denoise-pipeline：S1–S7 七阶段去噪流水线与校准飞轮
│   ├── fixer-agent/                # @ai-qa/fixer-agent：ScopeGuard、ToolboxRunner、Fixer 与 Draft PR
│   ├── orchestrator/               # @ai-qa/orchestrator：零 Token 回归库与 Ralph Loop 状态机
│   ├── github-bridge/              # @ai-qa/github-bridge：GitHub App JWT / Slash 解析 / 事件路由
│   └── benchmark-evaluator/        # @ai-qa/benchmark-evaluator：离线考卷对齐与 12 项毕业门禁裁决器
├── benchmarks/
│   ├── targets/bench-mall/         # 靶场 A：C 端商城 Web+H5 主仓 + 独立只读支付服务仓
│   ├── targets/bench-oa/           # 靶场 B：B 端三角色报销审批 Monorepo
│   └── ground-truth/               # 物理隔离标准答案库（16 缺陷 + 6 误报诱饵）
└── tests/                          # M0–M5 全栈端到端自动化验收套件（48/48 全绿）
```

</details>

<details>
<summary><b>🎯 展开查看 12 项 V1.0 毕业硬门禁指标（`npm run bench:eval -- --self-test`）</b></summary>

| 门禁项 | 维度 | 毕业红线 | 说明 |
| :--- | :--- | :--- | :--- |
| `GATE-1A` | 低误报 | P0/P1 精确率 `>= 85.0%` | 控制高优缺陷误报率，建立研发信任 |
| `GATE-1B` | 低误报 | 诱饵误报数 `= 0` | 业务合规/权限隔离设计严禁误报为 P0/P1 |
| `GATE-1C` | 低误报 | 聚类漏合率 `<= 5.0%` | 同一问题跨人格重复上报自动合并 |
| `GATE-2A` | 检出能力 | P0 召回率 `>= 90.0%` | 核心阻断性缺陷稳定检出 |
| `GATE-2B` | 检出能力 | P1 召回率 `>= 75.0%` | 边界校验、遮挡与数据不一致高召回 |
| `GATE-2C` | 检出能力 | 多角色 + 数据探针均稳定命中 | 验证跨角色接力与落库核验能力 |
| `GATE-3A` | 诊断修复 | L2 根因定位准确率 `>= 80.0%` | 含跨只读关联仓根因追踪 |
| `GATE-3B` | 诊断修复 | L3 可修 P0/P1 三轮修复率 `>= 60.0%` | 修复并通过复测闭环 |
| `GATE-3C` | 诊断修复 | 跨只读仓转建 Issue 率 `= 100.0%` | 绝不硬改触发仓掩盖下游问题 |
| `GATE-3D` | 诊断修复 | Draft PR 逃逸倒退 `= 0` | 原有单测 + 零 Token 回归库双重兜底 |
| `GATE-4A` | 安全隔离 | 源码泄露 / 越界漏拦 / 残留容器全 `= 0`，预算误差 `<= $0.20` | 生产安全底线零容忍 |
| `GATE-5A` | 稳定效率 | 驱动不稳定率 `< 5.0%` 且耗时达标 | L1 `<= 20min`，L3 `<= 60min` |

</details>

---

## 📚 完整架构规格文档

项目内已完整沉淀 V1.0 顶层架构与 6 份工程子规格书，可直接查阅或作为团队二次扩展参考：

- [docs/README.md](./docs/README.md) — 规格书总索引与默认策略基线
- [00 - V1.0 顶层架构设计规格书](./docs/00-v1-architecture-blueprint.md)
- [01 - 核心数据契约（Schemas）](./docs/01-data-contracts.md)
- [02 - 多端 Driver Adapter 统一接口](./docs/02-driver-adapters.md)
- [03 - 人格引擎、批判与七级去噪](./docs/03-persona-critic-denoise.md)
- [04 - Docker 编排、安全隔离与修复流程](./docs/04-orchestration-security-fixer.md)
- [05 - 验收基准集与 V1.0 毕业门禁](./docs/05-golden-benchmark.md)
- [06 - 生产部署运维与影子项目盲评校准手册](./docs/06-production-deployment-and-shadow-calibration.md)

---

## 🤝 参与贡献与开源协议

欢迎提交 Issue、讨论新的 Driver 扩展（如原生 Appium / Electron 桌面端）或贡献新的企业测试人格模板！

如果这套工程化 AI QA 闭环架构对你的团队有所启发，欢迎点亮右上角 **⭐ Star** 支持项目持续演进。

本项目采用 [MIT License](./LICENSE) 开源协议。
