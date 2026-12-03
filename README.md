# Enterprise Autonomous QA & Self-Healing Platform

基于“独立人格盲测 Bot + 七阶段去噪复现流水线 + 分级自治修复闭环（L1/L2/L3）”的企业级全需求测试与自愈体系。

## 工程目录结构（V1.0 Complete — M0 – M5 全里程碑已交付）

```text
.
├── .github/workflows/              # 可复用自托管触发工作流 & GHCR 三镜像矩阵发布工作流
├── docs/                           # V1.0 顶层架构、01–05 核心子规格书与 06 生产部署/影子校准手册
├── prompts/                        # 版本化提示词资产库（需求提炼 / 快思考 / Critic / 独立裁判 / Fixer）
├── deploy/
│   ├── docker-compose.platform.yml # 企业 Linux 常驻编排（支持私有 GHCR 拉取与本地 --build 双模式）
│   ├── .env.example                # 生产环境变量与密钥安全配置模板
│   ├── dockerfiles/                # 三大常驻服务生产 Dockerfile (model-gateway / orchestrator / report-web)
│   └── shadow-onboarding/          # 5 分钟企业业务仓接入套件 (ai-qa.template.yaml / caller-workflow.template.yml)
├── configs/
│   └── personas/                   # 5 套内置企业标准测试人格档案
├── apps/
│   ├── orchestrator-service/       # @ai-qa/orchestrator-service：生产总控常驻服务、崩溃恢复、磁盘水位队列与 Janitor 守护进程
│   └── report-web/                 # @ai-qa/report-web：轻量化 4 视图内网只读验收报告站
├── packages/
│   ├── contracts/                  # @ai-qa/contracts：核心数据契约、证据门、隔离投影与指纹算法
│   ├── model-gateway/              # @ai-qa/model-gateway：run 临时令牌、五档路由与预算硬熔断网关
│   ├── sandbox-manager/            # @ai-qa/sandbox-manager：Compose 安全覆盖、内部断网编排与 Janitor
│   ├── drivers/                    # @ai-qa/drivers：Web / H5 / API 三端统一驱动、重放与脚本导出
│   ├── persona-engine/             # @ai-qa/persona-engine：需求提炼、覆盖账本、快慢双系统人格循环
│   ├── denoise-pipeline/           # @ai-qa/denoise-pipeline：S1-S7 七阶段去噪流水线与校准飞轮
│   ├── fixer-agent/                # @ai-qa/fixer-agent：ScopeGuard 越界门禁、ToolboxRunner、双模式 Fixer 与 Draft PR 模板
│   ├── orchestrator/               # @ai-qa/orchestrator：平台侧零 Token 回归库与 Ralph Loop 状态机编排
│   ├── github-bridge/              # @ai-qa/github-bridge：GitHub App / Slash 指令 / Runner 事件路由与写回
│   └── benchmark-evaluator/        # @ai-qa/benchmark-evaluator：离线考卷对齐与 V1.0 毕业门禁评测器
├── benchmarks/
│   ├── targets/
│   │   ├── bench-mall/             # 靶场 A：C 端商城 Web+H5 主仓 + 独立只读支付服务仓
│   │   └── bench-oa/               # 靶场 B：B 端三角色报销审批全栈单仓 Monorepo
│   └── ground-truth/               # 物理隔离的标准答案库（16 缺陷 + 6 误报诱饵）
└── tests/                          # M0–M5 靶场、真浏览器驱动、去噪压测、Git 沙箱、GitOps 与生产就绪总验收套件
```

## 常用验证命令

```bash
# V1.0 一键总验收（全仓 15 Workspaces 编译 + 严格类型检查 + M0–M5 测试 + Schema 导出 + 毕业评测自检）
npm run qa:v1-verify

# 全工作区构建（含契约库、评测器、总控服务、只读报告站与两个靶场前后端）
npm run build

# 全工作区 TypeScript 严格模式类型检查
npm run typecheck

# 运行全套单元与端到端靶场/真浏览器集成测试
npm test

# 导出标准 JSON Schema 文件（packages/contracts/json-schemas/）
npm run schemas:export

# 运行毕业门禁评测器自检并打印 Markdown 成绩单
npm run bench:eval -- --self-test
```

## 生产常驻平台与靶场容器启动（需开启 Docker Desktop / Linux Docker）

```bash
# 一键部署企业内网常驻 AI QA 平台（复制 deploy/.env.example 为 deploy/.env 并配置密钥后执行）
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d --build

# 靶场 A（双仓商城 + PostgreSQL 16 + 支付服务）
docker compose -f benchmarks/targets/bench-mall/app/docker-compose.qa.yml up -d --build

# 靶场 B（单仓多角色 OA + PostgreSQL 16）
docker compose -f benchmarks/targets/bench-oa/docker-compose.qa.yml up -d --build
```

完整设计规范请参阅 [docs/README.md](./docs/README.md)。
