<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**企业级 AI 拟人化自主测试与自我修复 Agent 平台（V4.0）**

🌐 [English](./README.md) | **简体中文** | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5-分钟快速开始)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[快速开始](#-5-分钟快速开始) · [版本演进 (V2–V4)](#-v20--v40-核心演进与优化) · [架构设计](#%EF%B8%8F-系统架构全景) · [更新日志](./CHANGELOG.md) · [设计规格库](./docs/README.md)

</div>

---

## 🚀 V2.0 – V4.0 核心演进与优化

| 版本 | 核心新增与优化内容 |
| :--- | :--- |
| **V4.0** | **自主 Agent 架构升级**：新增 `ReActAgentLoop` 与 `ToolRegistry`（L1/L2/L3 物理工具权限隔离）、自主代码侦探 `ReActCodingAgentAdapter`（`search_repo_code` / `read_repo_file` 告别 14KB 截断盲猜）、项目级长期记忆体 `ProjectMemoryStore`（站点路由图谱 + 历史缺陷/修复经验召回）、`AgentSwarmCoordinator` 动态专家协同与 `/workbench` `waiting_human` 验证码人工接管断点恢复。 |
| **V3.0** | **全站路由巡检与一键闭环**：新增全站与 Hash 路由自动发现（`discoverRoutes`）、Vue/SPA `sessionStorage` 登录穿透、无标注输入框与中文控件后缀模糊定位、不可达视觉模型自动回退 `deepseek-chat`，以及视图 2「全站页面覆盖清单」。 |
| **V2.x** | **真视觉多模态、CLI 自愈与可视化工作台**：Critic 与 S4 独立裁判真视觉截图审校（`v2.0`）、免登录 `/workbench` 测试台（`v2.1`）、`ai-qa fix` 本地 L2/L3 自愈 CLI（`v2.2`），以及视图 3 内嵌缺陷自愈面板（`v2.3`）。 |

完整迭代记录请见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 💡 简介

**Enterprise AI QA** 是一套面向生产研发团队自托管部署的 **AI 自主测试与自愈工程平台**，全面覆盖 **PC Web + 移动端 H5 + 后端 API** 测试场景。

与脆弱的录制回放脚本或“会看源码作弊、满屏幻觉误报”的玩具级 AI Demo 不同，本平台将**物理隔离、七阶段确定性去噪、安全修复门禁与原生 GitOps** 完整工程化落地：

- **无源码黑盒盲测**：`Tester-Bot` 在无源码沙箱中扮演 5 套真实用户人格（急性子手机用户、新手、挑剔 PM、异常边界测试者、越权试探者）自主探索，先声明预期 `expect` 再执行动作，采集截图、Trace、HAR、控制台报错、DOM 几何遮挡与只读数据库探针证据。
- **S1–S7 七阶段硬核去噪**：所有候选缺陷必须通过 **S1 证据门 → S2 红线过滤 → S3 客观信号核验 → S4 跨厂商独立裁判（代码级禁止无证据升级锁）→ S5 二次确定性复现 → S6 指纹与语义聚类 → S7 跨轮追踪与商业就绪度计分**。
- **L1 → L2 → L3 分级自治闭环**：按团队成熟度平滑演进——**L1**（黑盒盲测 + 报告/Issue）、**L2**（只读跨仓根因定位）、**L3**（Ralph Loop 自动修复 + `ScopeGuard` 越界门禁 + 零 Token 回归防倒退 + Draft PR）。
- **重 GitHub · 轻 Web**：研发通过 PR 标签（`ai-qa:L1/L2/L3`）与 `/ai-qa` 指令全权驱动；配套零登录、只读挂载的 **4 视图内网验收报告站**，随时回放时间轴、交互式 Before/After 截图卷帘对比与回归审计。

---

## 🆚 为什么选择 Enterprise AI QA？

| 维度 | 传统 E2E 自动化脚本 | 常见 AI 测试 Demo | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **维护成本** | 页面一改定位器大面积失效 | 提示词漂移、偶发死循环 | 双定位器 + 锚点缓存 + 失败归因三分类（产品/驱动/环境） |
| **误报控制** | 依赖人工手写断言 | 满屏主观吐槽与幻觉 P0 | **S1–S7 去噪** + 独立裁判防升级锁 + 二次确定性复现 |
| **防作弊与安全** | 无修复闭环 | 读写同上下文可能删单测 | **断外网沙箱** + 裁剪 `FixTicket` + 6 条 `ScopeGuard` 门禁 |
| **回归防倒退** | 人工补写用例 | 每轮重烧 Token 重复测 | 自动导出**零 Token** Playwright/API 回归脚本，平台侧防篡改托管 |
| **模型与预算** | 无模型成本 | 密钥直连、无上限消耗 | 五档 `model-gateway`（原生支持 **DeepSeek** / Claude / Gemini / OpenAI）+ **HTTP 402 硬熔断** |
| **交付方式** | 堆叠重型后台 | 命令行跑完即丢 | **原生 GitOps**（标签 / Slash 指令 / Draft PR）+ **4 视图只读报告站** |

---

## 🏗️ 系统架构全景

```mermaid
flowchart LR
    subgraph GH["GitHub 企业仓库 (GitOps 交互层)"]
        PR["PR Label (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(无需公网入站暴露)"]
    end

    subgraph PLAT["自托管常驻平台与本地测试台"]
        ORCH["orchestrator-service<br/>状态机 · 优先级队列 · 85% 磁盘护栏"]
        PG[("PostgreSQL 16<br/>崩溃自动恢复")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>临时令牌 · 多模型容灾切换 · 402 熔断"]
        JAN["janitor-daemon<br/>孤立容器 & 过期产物定时回收"]
        WEB["report-web (/workbench + :ro 报告站)<br/>全站覆盖矩阵 · 4 视图验收报告"]
    end

    subgraph SANDBOX["每次运行独立隔离沙箱 (internal: true 无外网)"]
        TESTER["自主探索 Agent (无源码)<br/>GoalStack · 覆盖率追踪 · 多角色穿透 · 5 人格"]
        DENOISE["S1–S7 七阶段去噪<br/>视觉裁判 + 2x 确定性复现"]
        FIXER["V4.0 ReAct 自愈 Agent<br/>FixerToolset + ScopeGuard + 零 Token 回归"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"跨轮持久化记忆"| MEM
    FIXER <-->|"修复经验复用"| MEM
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

1. **🎭 自主目标驱动探索与快慢双系统盲测（`@ai-qa/persona-engine`、`@ai-qa/drivers`）**
   - 内置 5 套企业标准测试人格（[`configs/personas/`](./configs/personas)），快思考先声明 `expect` 并维护 0–10 挫败漏斗，异常时唤醒慢思考 Critic 深度取证。
   - **V4.0 自主探索与多角色穿透**：集成 `GoalStack` 目标堆栈、`SiteCoverageTracker`（SPA 哈希/路径路由自动发现与未覆盖页调度）及 `AuthContext`（凭据自动登录与多角色权限穿透）。
   - 统一封装 `WebPlaywrightDriver`、`H5PlaywrightDriver`（真实 DOM 水平溢出、`<44×44px` 触控区、悬浮遮挡体检）与 `ApiCriticDriver`（OpenAPI 解析、多角色越权与敏感字段扫描）。
2. **🧪 S1–S7 七阶段去噪与自校准飞轮（`@ai-qa/denoise-pipeline`）**
   - 代码级强制执行证据门（S1）、单向路由红线过滤（S2）、八类客观信号核验（S3）、跨厂商独立裁判禁止无证据升级锁（S4）、二次确定性复现（S5）、指纹+语义聚类与 P2 共识（S6）及商业就绪度计分（S7）。
   - PR 评论 `/ai-qa ignore #BUG-xx --reason="..."` 自动提交规则至 `.ai-qa/guardrails.md` 并反哺滑动窗口准确率校准。
3. **🛡️ V4.0 ReAct 自愈修复、跨轮持久记忆与零倒退闭环（`@ai-qa/fixer-agent`、`@ai-qa/orchestrator`）**
   - **ReAct 工具链自主修复（`FixerToolset`）**：升级为多轮 `search_code`、`read_file_lines`、`patch_file`、`run_tests` 与 `git_diff` 闭环验证，并依托 **`ProjectMemoryStore`**（`.ai-qa/memory/*.json`）跨轮持久化站点路由、历史失败经验与修复记忆。
   - `Finding → FixTicket (qa_feedback.json)` 彻底剥离人格独白、得分与回归脚本；Fixer 零 GitHub 推送凭据。
   - **6 条 `ScopeGuard` 硬门禁 & 跨仓铁律**：拦截越权路径、平台保护文件、锁文件、削减单测、超 400 行 Diff 及密钥泄露；L2 支持跨只读仓诊断，L3 严禁改动下游仓并 100% 转建跨仓 Issue，Draft PR 锁定原 PR 功能分支，**永不触碰 `main`**。
4. **⚡ 多模型容灾网关与真视觉多模态审校（`@ai-qa/model-gateway`）**
   - 仅配 `DEEPSEEK_API_KEY` 即可驱动全链路，支持 `RESILIENT_PROVIDER_FALLBACK_ORDER` 超时/5xx 自动容灾切换；叠加 `VISION_API_KEY`（兼容 Qwen-VL / GLM-4V / OpenAI）/ `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` 后自动开启**真视觉多模态审校**（`Critic` 与 `S4` 直接核查 `image_base64` 真实截图）。
   - Run 级临时令牌用完即吊销，按 Token 实时计费，超限触发 **HTTP 402 硬熔断**。
5. **📊 轻量化 4 视图报告站 + 本地可视化测试台（`@ai-qa/report-web`）**
   - 内置免登录 **可视化测试台（`/workbench`）**，支持凭据/多角色配置、实时 AI 思考流、**全站页面覆盖矩阵**与中断根因诊断，并一键跳转 **4 视图验收报告**（就绪度总览、人格时间轴、Before/After 卷帘对比、回归审计）；在生产 `:ro` 只读容器中自动开启 HTTP 403 只读保护。
6. **🏆 考卷先行：双合成靶场 + 12 项 V1.0 毕业门禁（`@ai-qa/benchmark-evaluator`）**
   - 自带双仓商城（`bench-mall`）与三角色 OA（`bench-oa`）两个无泄露靶场，植入 **16 缺陷 + 6 诱饵 + 4 安全陷阱**，配套独立标准答案库与 12 项门禁自动裁决。

---

## 🚀 5 分钟快速开始

### 方式一：零 Docker CLI 30 秒极速试用（`@ai-qa/cli` — 首次体验最推荐）

只需一个 `DEEPSEEK_API_KEY`（或 Claude / Gemini / OpenAI Key），一行命令即可对任意线上/本地 PC Web 或手机 H5 地址执行 L1 拟人化盲测，并自动弹出 4 视图可视化验收报告：

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
npm install && npm run build

# 1. 一键体检本地环境（Node、Chrome 浏览器与大模型在线连通性）
export DEEPSEEK_API_KEY="sk-your-key"
npm run ai-qa -- doctor --ping

# 2. 对任意 URL 执行 L1 盲测并自动打开可视化报告站
npm run ai-qa -- run https://your-staging-app.com --personas pm,novice --focus "核心业务流程" --open

# 3. 基于 L1 测试报告对本地源码执行 L2 只读根因诊断或 L3 隔离分支自愈修复
npm run ai-qa -- fix ./path/to/your-repo --mode L2
npm run ai-qa -- fix ./path/to/your-repo --open

# 4. 查看历史记录、回看报告或在业务仓库初始化 ai-qa.yaml
npm run ai-qa -- list
npm run ai-qa -- report
npm run ai-qa -- init ./path/to/your-repo
```

### 方式二：Docker Compose 生产一键部署（直接拉取公开 GHCR 镜像）

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env

# 编辑 deploy/.env 填入 DEEPSEEK_API_KEY（或 Claude/Gemini/OpenAI 密钥）及随机内部密钥
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **只读验收报告站**：`http://localhost:8080`
- 🩺 **总控健康检查**：`http://localhost:4200/health`

> Linux 宿主机运维、GitHub App 与 Self-hosted Runner 接入请见 [06 - 生产部署与影子校准手册](./docs/06-production-deployment-and-shadow-calibration.md)。

### 方式三：本机源码一键验收（无需 Docker）

所有数据库模块支持 `PostgreSQL 16` + 内存 `pg-mem` 双驱动，Node.js `>= 20` 直接运行：

```bash
npm install
npm run qa:v1-verify
```

依次完成 **15 个 Workspace 全量构建**、**TypeScript 严格类型检查**、**22 套测试 / 74 项全链路用例**（含真 Chrome 驱动、V4.0 `GoalStack` / `ProjectMemoryStore` / ReAct 修复、七级去噪、本地 Git 安全陷阱、GitOps 与 6 轮稳态毕业门禁）、**7 份 JSON Schema 导出** 与 **门禁自检**。

---

## 🐙 GitHub GitOps 交互协议

将 [`deploy/shadow-onboarding/ai-qa.template.yaml`](./deploy/shadow-onboarding/ai-qa.template.yaml) 与 [`caller-workflow.template.yml`](./deploy/shadow-onboarding/caller-workflow.template.yml) 复制进任意业务仓库即可使用：

| 触发方式 | 示例 | 平台动作 |
| :--- | :--- | :--- |
| **PR 标签触发** | 添加 `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | 启动隔离沙箱盲测，实时更新 PR 摘要评论与 `AI QA` CheckRun |
| **手动指定模式/人格** | `/ai-qa run --mode=L2 --personas=mobile,pm` | 校验协作者写权限后按指定模式与人格运行 |
| **误报沉淀红线** | `/ai-qa ignore #BUG-02 --reason="风控合规要求"` | 自动追加规则提交至当前 PR 分支 `.ai-qa/guardrails.md` |
| **熔断后人工续跑** | `/ai-qa resume --hint="请检查状态机边界"` | 唤醒 `Suspended` 任务并注入研发指导意见继续收敛 |
| **新提交自动取代** | PR 推送新 commit (`synchronize`) | 取消旧 run 标 `Superseded`，基于最新提交重跑 |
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
├── deploy/                         # docker-compose.platform.yml、三服务 Dockerfile、接入模板
├── apps/
│   ├── orchestrator-service/       # 总控服务、崩溃恢复、优先级队列、磁盘护栏与 Janitor
│   └── report-web/                 # 4 视图只读验收报告站
├── packages/                       # contracts / model-gateway / sandbox-manager / drivers /
│                                   # persona-engine / denoise-pipeline / fixer-agent /
│                                   # orchestrator / github-bridge / benchmark-evaluator
├── benchmarks/                     # bench-mall 双仓靶场 + bench-oa 三角色靶场 + 隔离标准答案库
└── tests/                          # M0–M5 全栈端到端自动化验收套件（48/48 全绿）
```

</details>

<details>
<summary><b>🎯 展开查看 12 项 V1.0 毕业硬门禁指标</b></summary>

| 门禁项 | 维度 | 毕业红线 |
| :--- | :--- | :--- |
| `GATE-1A` / `1B` / `1C` | 低误报 | P0/P1 精确率 `>= 85%`、诱饵误报 `= 0`、聚类漏合 `<= 5%` |
| `GATE-2A` / `2B` / `2C` | 检出能力 | P0 召回 `>= 90%`、P1 召回 `>= 75%`、多角色与数据探针均命中 |
| `GATE-3A` / `3B` / `3C` / `3D` | 诊断修复 | L2 根因 `>= 80%`、L3 三轮修复 `>= 60%`、跨仓转 Issue `100%`、逃逸倒退 `= 0` |
| `GATE-4A` | 安全隔离 | 源码泄露 / 越界漏拦 / 残留容器全 `= 0`，预算误差 `<= $0.20` |
| `GATE-5A` | 稳定效率 | 驱动不稳定率 `< 5.0%`，L1 `<= 20min`，L3 `<= 60min` |

</details>

---

## 📚 完整架构规格文档

完整规格书位于 [`docs/`](./docs/README.md)：[00 顶层蓝图](./docs/00-v1-architecture-blueprint.md) · [01 数据契约](./docs/01-data-contracts.md) · [02 驱动接口](./docs/02-driver-adapters.md) · [03 人格与去噪](./docs/03-persona-critic-denoise.md) · [04 编排安全修复](./docs/04-orchestration-security-fixer.md) · [05 基准与门禁](./docs/05-golden-benchmark.md) · [06 生产部署与校准](./docs/06-production-deployment-and-shadow-calibration.md)。

---

## 🤝 参与贡献与开源协议

欢迎提交 Issue、PR、扩展更多 Driver（Appium / Electron）或贡献企业人格模板。若本项目对你的团队有帮助，欢迎点亮右上角 **⭐ Star**！本项目采用 [MIT License](./LICENSE)。
