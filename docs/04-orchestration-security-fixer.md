# 子规格 04：Docker 编排、安全隔离与修复流程

> 上游依据：[v1_architecture_blueprint.md](./00-v1-architecture-blueprint.md)、子规格 [01](./01-data-contracts.md) / [02](./02-driver-adapters.md) / [03](./03-persona-critic-denoise.md)
> 范围：平台怎么部署、每次运行的沙箱怎么创建和销毁、各容器之间怎么隔离、修复 Agent 怎么改代码并交付 Draft PR。

---

## 0. 安全前提

1. **只用于企业私有仓库**。被测仓库里的 `docker-compose.qa.yml`、种子脚本、构建脚本都会在宿主机上执行，等同于运行仓库里的代码。GitHub 官方也不建议公开仓库使用自托管 Runner。
2. **只有拥有仓库写权限的成员能触发**。打标签本身需要写权限；`/ai-qa` 评论指令会额外校验评论者的权限，外部协作者的指令一律忽略。
3. **模型密钥和 GitHub 凭证只存在于平台服务中**。Tester-Bot、Fixer-Agent、被测沙箱都拿不到任何密钥。

---

## 1. 平台常驻服务（`docker-compose.yml`）

| 服务 | 作用 | 网络 | 关键约束 |
| :--- | :--- | :--- | :--- |
| `orchestrator` | 状态机、调度、去噪、GitHub 回写 | `platform` | 只通过 `docker-proxy` 操作 Docker |
| `worker` × N | 执行单个 run 的具体步骤（可与 orchestrator 合并为同一镜像的不同进程） | `platform` | 同上 |
| `model-gateway` | 所有模型调用的唯一出口 | `platform` + `llm-egress` + 动态 run 网络 | 唯一持有模型 API 密钥的服务 |
| `docker-proxy` | Docker API 的白名单代理 | `docker-ctl`（内部网络） | 唯一挂载 `docker.sock` 的服务 |
| `redis` | 任务队列（BullMQ） | `platform` | 不对外暴露 |
| `postgres` | run 状态、Finding、准确率统计 | `platform` | 不对外暴露 |
| `report-web` | 只读报告站 | `platform` + 内网入口 | 只读挂载产物目录 |
| `gh-runner` | GitHub 自托管 Runner，接收触发 | `platform` + 外网（仅 GitHub） | 只负责把事件转给 orchestrator，不执行测试 |
| `janitor` | 定时清理残留的沙箱容器、网络、过期产物 | `docker-ctl` | 只清理带 `ai-qa.managed=true` 标签的资源 |

### 1.1 模型网关（`model-gateway`）

所有 Tester、Critic、裁判、Fixer 的模型调用都经过这里：

- **密钥隔离**：调用方只拿到一个与 run 绑定的临时令牌，令牌在 run 结束时失效。
- **预算硬熔断**：按 run 累计费用，超过 `limits.max_cost_usd` 直接拒绝请求，并通知 orchestrator 熔断。不依赖调用方自觉。
- **模型路由**：调用方只声明档位（`fast` / `reasoning` / `judge` / `coding` / `embedding`），网关根据平台配置映射到具体厂商和模型，换模型不用改业务代码。
- **审计日志**：记录每次调用的 run、角色、档位、Token 数、费用、耗时。提示词和回复全文默认保留 7 天，用于排查问题。
- **限流与重试**：统一处理厂商限流（429）和临时错误，避免各容器各自重试导致雪崩。

### 1.2 Docker Socket 代理

挂载 `docker.sock` 等于拥有宿主机 root 权限，所以只有 `docker-proxy` 挂载它，并且只开放必要接口：容器、镜像、网络、卷的创建、启动、停止、删除，日志读取，以及 `exec`（用于执行钩子和 `data_probes`）。禁止 `swarm`、`plugins`、`secrets`、`system` 等接口。

### 1.3 Compose 安全检查

被测项目的 `docker-compose.qa.yml` 在启动前要经过检查，出现以下任一配置就拒绝启动，并在 PR 中说明原因：

- `privileged: true`、`cap_add` 中包含 `SYS_ADMIN` 等高危权限
- `network_mode: host`、`pid: host`、`ipc: host`
- 挂载 `docker.sock`，或绑定挂载项目目录以外的宿主机路径
- `devices` 设备映射

---

## 2. 单次运行的沙箱生命周期

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant D as Docker Proxy
    participant S as 被测沙箱
    participant T as Tester-Bot
    participant G as Model Gateway

    O->>O: 克隆仓库到 runs/<run>/src（固定 head_sha）
    O->>O: Compose 安全检查 + 生成覆盖文件
    O->>D: 创建内部网络 aiqa_<run>_sbx
    O->>D: compose up（项目名 aiqa_<run>）
    D->>S: 构建镜像（带缓存）并启动
    O->>S: 健康检查 → before_run 钩子 → 生成各角色登录态
    O->>D: 启动 Tester-Bot（接入 sbx 网络 + 网关网络）
    T->>S: 盲测操作
    T->>G: 模型调用（临时令牌）
    T->>O: 通过 control 卷写出事件和观察
    O->>S: data_probes / reset_between_rounds（exec）
    O->>D: 结束：compose down -v，删除网络
```

### 2.1 目录布局（宿主机）

```text
/data/ai-qa/
├── runs/<run_id>/
│   ├── src/              # 触发仓库代码（沙箱构建和 Fixer 使用，Tester 不挂载）
│   ├── related/          # 只读关联仓库
│   ├── control/          # task.json（下发任务）/ events.jsonl（Tester 写出）
│   ├── auth/             # 各角色登录态，只读挂载给 Tester
│   └── artifacts/        # 录屏、trace、截图、findings.json、fixer/
├── regression/<repo>/    # 平台侧回归脚本库（子规格 02 第 10 节）
├── cache/                # 锚点词表、构建缓存元数据
└── prompts/              # 提示词版本
```

### 2.2 自动生成的 Compose 覆盖文件

平台不修改项目的 Compose 文件，而是叠加一个覆盖文件：

- **去掉所有端口映射**，避免多个 run 并发时抢占宿主机端口；沙箱内服务只能通过内部网络访问。
- 所有服务接入 `aiqa_<run>_sbx` 网络（`internal: true`，**无法访问外网**）。
- 加上资源上限：默认每个服务 2 CPU、2 GB 内存，可在 `ai-qa.yaml` 中调整。
- 加上 `ai-qa.managed=true` 和 `ai-qa.run=<run_id>` 标签，方便清理。
- 写入 `ai-qa.yaml` 中的 `env_overrides`。

### 2.3 网络拓扑

```mermaid
flowchart LR
    subgraph SBX["aiqa_run_sbx（internal，无外网）"]
        APP["被测服务"]
        DB["数据库"]
        MOCK["Mock 外部服务"]
        TB["Tester-Bot"]
        RP["Reproducer"]
    end
    subgraph GW["aiqa_run_gw（internal）"]
        TB2["Tester-Bot / Reproducer / Fixer"]
        MG["model-gateway"]
    end
    subgraph FIX["Fixer 网络（仅 gw）"]
        FX["Fixer-Agent"]
    end
    MG -->|"llm-egress"| CLOUD["云端模型 API"]
```

- **外网访问的限制靠网络拓扑实现**，不只靠浏览器层拦截请求。被测系统、Tester、Fixer 都无法直接访问外网。
- Tester-Bot 同时接入沙箱网络和网关网络，但网关网络里只有 `model-gateway`，访问不到 orchestrator、数据库、Redis。
- Tester 和 orchestrator 之间只通过 `control/` 目录交换文件：任务写进 `task.json`，事件写进 `events.jsonl`。接口简单，也方便审计。
- Fixer **不接入沙箱网络**，不能运行被测系统去"对着测试调"。验证统一由 orchestrator 重建沙箱后复测。

### 2.4 构建缓存

- 镜像按"服务 Dockerfile 及其构建上下文的哈希"缓存。修复轮只重建代码有变化的服务。
- 依赖安装层（如 `npm ci`）由项目 Dockerfile 自身的分层决定。平台会在报告中提示构建耗时，构建超过 5 分钟时建议项目优化分层。
- 首次启动失败：如果是项目原始代码就启动不了，不算缺陷，在 PR 中回复"沙箱启动失败"并附上日志，run 状态记为 `env_failed`。

### 2.5 清理

- 正常结束：`compose down -v --remove-orphans`，删除本次的所有网络。
- `janitor` 每 15 分钟扫描一次：带 `ai-qa.managed` 标签但对应 run 已结束或已存在超过 3 小时的资源，强制删除。
- 产物默认保留 30 天，`src/` 和 `related/` 在 run 结束后立即删除。

---

## 3. 并发与队列

- **全局并发**：默认最多同时 3 个 run（可配置 2–5）。新 run 开始前检查宿主机剩余内存，不足 8 GB 就继续排队。
- **同一个 PR 只保留最新的 run**：PR 有新提交时，旧的 run 被取消（状态 `superseded`），按新提交重新排队。L3 修复进行中也一样，避免把修复提交到过期的代码上。
- **优先级**：手动指令和 PR 标签 > 夜间定时任务。
- **超时**：单个 run 默认最长 90 分钟，超时按熔断处理。

---

## 4. 修复流程（Fixer-Agent）

### 4.1 两个容器

修复时同时运行两个容器，共同挂载 `src/`：

| 容器 | 内容 | 能做什么 | 网络 |
| :--- | :--- | :--- | :--- |
| `fixer-agent` | 编程 Agent，带 git 和代码搜索工具 | 读写代码、本地提交 | 仅模型网关 |
| `toolbox` | 项目自己的开发环境镜像 | 只执行 `verify_commands` 白名单中的命令 | 无网络 |

原因：各项目的语言和工具链不同（Node 版本、Python、Java 等），Fixer 镜像不可能全部内置。所以在 `ai-qa.yaml` 中新增一项，复用项目已有的镜像：

```yaml
repair:
  toolbox:
    service: "web"          # 复用 docker-compose.qa.yml 中的某个服务镜像
    workdir: "/app"
```

Fixer 通过一个受限工具调用 `run_verify(name)` 请求执行检查命令，由 orchestrator 在 toolbox 中执行并返回结果。Fixer 不能在 toolbox 中执行任意命令。

### 4.2 修复步骤

```mermaid
flowchart TD
    A["读取 qa_feedback.json"] --> B["按等级排序，本轮最多处理 3 个缺陷"]
    B --> C["定位：搜索触发仓 + 只读关联仓"]
    C --> D{"根因在可写范围内？"}
    D -->|"否"| E["记录为 out_of_scope 或跨仓建议"]
    D -->|"是"| F["修改代码"]
    F --> G["run_verify：lint / 类型检查 / 单测"]
    G -->|"失败"| H{"本缺陷尝试 < 3 次？"}
    H -->|"是"| F
    H -->|"否"| I["记为 cannot_fix，回滚本缺陷的改动"]
    G -->|"通过"| J["每个缺陷单独提交一次"]
    E --> K["输出 fix_result.json"]
    I --> K
    J --> K
```

- **每轮最多处理 3 个缺陷**：保证每轮改动小、方便审查。如果下一轮出现回归，也容易判断是哪个修复引起的。
- **每个缺陷一个提交**，提交信息格式：

```text
fix(ai-qa): BUG-03 订单提交无防重，重复点击产生重复订单

AI-QA-Run: run_20261202_0931_a1b2
AI-QA-Fingerprint: fp_9c1e47
```

- **L2 模式**：`src/` 以只读方式挂载，Fixer 只输出根因和修改建议，不允许修改代码。

### 4.3 越界检查（orchestrator 执行，规则判断）

Fixer 结束后，orchestrator 检查 `git diff`，任一条命中即熔断（`scope_violation`）：

| 规则 | 说明 |
| :--- | :--- |
| 修改了 `forbidden_paths` 中的文件，或修改了 `allowed_paths` 以外的文件 | 来自 `ai-qa.yaml` |
| 修改了平台保护的文件 | `.github/**`、`ai-qa.yaml`、`.ai-qa/**`、`docker-compose.qa.yml`、各类 CI 配置 |
| 修改了依赖清单或锁文件 | `package.json` 的依赖部分、`package-lock.json`、`pnpm-lock.yaml`、`requirements.txt` 等；项目可显式开放 |
| 删除了已有测试文件，或删除了测试中的断言 | 防止"删测试让检查通过" |
| 单轮改动超过 400 行 | 可配置 |
| 差异中出现疑似密钥、令牌 | 密钥扫描 |

**修改已有测试**（不是删除）不触发熔断，但会在 Draft PR 中醒目标注"⚠️ 修改了已有测试，请重点审查"。

### 4.4 推送与 Draft PR

- Fixer 容器里没有 GitHub 凭证，只能本地提交。越界检查和复测都通过后，由 orchestrator 用 GitHub App 令牌推送。
- 分支名：`ai-qa-fix/pr-<PR号>`，从原 PR 的最新提交拉出。
- **Draft PR 的目标分支是原 PR 的功能分支**（不是 `main`）。研发合并后，修复就进入原 PR，一起走正常审查流程。
- Draft PR 描述模板：

```markdown
## AI QA 自动修复（run_20261202_0931_a1b2，共 3 轮）

**商业就绪度**：52 → 86　✅ 可以发布

| 缺陷 | 等级 | 结果 | 提交 |
| :--- | :--- | :--- | :--- |
| BUG-03 订单提交无防重 | P0 | ✅ 已修复，回归通过 | a1b2c3d |
| BUG-05 地址表单报错不可读 | P1 | ✅ 已修复 | d4e5f6a |
| BUG-07 支付回调幂等 | P1 | ↗️ 根因在 payment-service，已建 Issue #88 | — |

**检查结果**：lint ✅　类型检查 ✅　单测 ✅　回归脚本 12/12 ✅
**越界检查**：通过　**费用**：$9.40

⚠️ 修改了已有测试：`checkout.test.ts`（请重点审查）

[查看录屏和修复前后对比 →](http://ai-qa.corp.local/runs/run_20261202_0931_a1b2)
```

---

## 5. GitHub 集成

### 5.1 凭证：GitHub App

使用企业组织下创建的 GitHub App，而不是个人访问令牌：

| 权限 | 级别 | 用途 |
| :--- | :--- | :--- |
| Contents | 读写 | 克隆代码、推送 `ai-qa-fix/*` 分支、提交 `guardrails.md` |
| Pull requests | 读写 | 发评论、创建 Draft PR |
| Issues | 读写 | 创建缺陷 Issue、跨仓 Issue |
| Checks | 读写 | 在 PR 上显示"AI QA"检查结果 |
| Metadata | 只读 | 必需 |

- 建议在被测仓库为 `main`、`dev` 等主要分支配置分支保护规则（必须通过 PR 合并），从仓库层面保证 App 即使出错也无法直接推送主干。
- App 安装令牌有效期 1 小时，按需刷新，只存在于 orchestrator 内存中。

### 5.2 触发链路

企业内网通常无法接收 GitHub 主动推送的 Webhook，所以用自托管 Runner（它主动连接 GitHub，不需要开放入站端口）作为触发通道：

1. 被测仓库引用平台提供的可复用工作流，监听 `pull_request`（labeled、synchronize、closed）、`issue_comment`、`schedule` 事件。
2. 工作流在 `gh-runner` 上运行，只做两件事：校验触发者权限，把事件转发给 orchestrator 的内部接口。
3. 后续的评论、Issue、Draft PR、检查结果都由 orchestrator 通过 GitHub App 直接写回。

### 5.3 PR 检查（Checks）

每个 run 在 PR 最新提交上创建一个名为 "AI QA" 的检查：运行中显示进度，结束后显示结论和商业就绪度。项目可以把它设为合并前的必需检查，但 V1.0 默认不设为必需，先让团队熟悉。

---

## 6. 故障恢复

- **orchestrator 重启**：run 状态保存在 Postgres。重启后，正在运行中的 run 从最近一个完整轮次的边界继续，轮次中途的数据丢弃重跑。
- **worker 崩溃**：任务队列超时后重新分配；对应的沙箱由 janitor 清理后重建。
- **模型厂商故障**：网关重试 3 次后，切换到配置的备用模型（如有）；仍然失败则把 run 暂停为 `suspended`，原因 `model_unavailable`，恢复后可 `/ai-qa resume`。
- **宿主机磁盘使用超过 85%**：暂停接收新 run，优先清理过期产物。

---

## 7. 安全检查清单

| 风险 | 措施 | 章节 |
| :--- | :--- | :--- |
| Tester 看到源码 | 不挂载 `src/`；Tester 镜像中不含 git | 2.1、2.3 |
| Fixer 看到评测标准或回归用例 | 只接收 FixTicket 投影；回归库不挂载；不接入沙箱网络 | 4.1、子规格 01 第 10 节 |
| 被测代码访问外网或内网其他系统 | 沙箱网络 `internal: true` | 2.3 |
| 模型密钥泄露 | 只有网关持有；调用方使用 run 级临时令牌 | 1.1 |
| GitHub 凭证泄露或误推主干 | 只有 orchestrator 持有；只推 `ai-qa-fix/*`；仓库分支保护 | 4.4、5.1 |
| 恶意或错误的 Compose 配置危害宿主机 | Compose 安全检查；Docker Socket 代理 | 1.2、1.3 |
| AI 删测试、改配置、改依赖来"通过检查" | 越界检查规则 | 4.3 |
| 费用失控 | 网关预算硬熔断；run 超时 | 1.1、3 |
| 残留容器占用资源 | 资源标签 + janitor 定时清理 | 2.5 |
| 外部人员触发运行 | 校验写权限；只用于私有仓库 | 0、5.2 |

---

## 8. 宿主机要求

| 项目 | 最低配置 | 推荐配置（3 个 run 并发） |
| :--- | :--- | :--- |
| CPU | 8 核 | 16 核 |
| 内存 | 32 GB | 64 GB |
| 磁盘 | 200 GB SSD | 500 GB SSD |
| 系统 | Linux（Ubuntu 22.04+ 等），Docker 24+，Compose v2 | 同左 |
| 网络 | 能访问 GitHub 和所用的云端模型 API | 同左 |

> 不建议在 Windows 的 Docker Desktop 上作为正式服务器运行，网络隔离和性能表现与 Linux 存在差异。开发调试可以使用。

---

## 9. 待确认事项

1. **GitHub App 需要组织管理员创建和安装**。如果短期内拿不到管理员权限，可以先用机器人账号的细粒度个人访问令牌过渡，但权限控制和审计会弱一些。
2. **Fixer 的编程 Agent 怎么实现**。推荐在统一接口后面封装一个现成的、可无界面运行的编程 Agent（例如 Claude Agent SDK、OpenAI Codex CLI），以后可以替换；另一种做法是自己写一个最小的"读代码、改代码、跑检查"循环，可控性更高，但修复能力要花更多时间打磨。
3. **修改已有测试的处理**：目前是"删除测试或断言就熔断，修改测试只做标注"。如果你们希望更严格，可以改成修改已有测试也直接熔断，代价是一部分本来就需要同步更新测试的合理修复会被拦下。
