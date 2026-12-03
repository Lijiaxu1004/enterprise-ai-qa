# 06 — 生产服务器部署、影子项目校准与 V1.0 毕业签核手册

> 上游依据：[04-orchestration-security-fixer.md](./04-orchestration-security-fixer.md)、[05-golden-benchmark.md](./05-golden-benchmark.md)
> 用途：指导在企业内网 Linux Docker 服务器完成平台常驻部署、接入 2 个真实历史业务仓库执行上线前盲评校准，并完成 V1.0 正式发布签核。

---

## 一、 企业 Linux 服务器一键常驻部署

### 1. 宿主机前置检查
- 系统建议：Ubuntu 22.04 LTS+（16 核 / 64 GB 内存 / 500 GB SSD，最低 8 核 / 32 GB / 200 GB）
- Docker `24+` & Docker Compose `v2`
- 出网白名单：仅需允许访问 `github.com` / `api.github.com` / `ghcr.io` 及所选云端大模型 API 域名；**无需开放任何公网入站端口**。

### 2. 启动常驻平台栈
```bash
# 1. 复制并配置生产环境变量
cp deploy/.env.example deploy/.env
vim deploy/.env   # 填入 POSTGRES_PASSWORD、双厂商模型 API Key、RUNNER_SECRET 与 GITHUB 凭证

# 2. 本地源码直接构建启动（或先 docker compose pull 从私有 GHCR 拉取）
docker compose -f deploy/docker-compose.platform.yml --env-file deploy/.env up -d --build

# 3. 检查服务健康状态
curl http://127.0.0.1:4200/health
curl http://127.0.0.1:8080/health
```

### 3. 注册企业组织级 GitHub App 与 Self-hosted Runner
1. **创建 GitHub App**（组织 Settings → Developer settings → GitHub Apps）：
   - 权限最小化：`Contents: Read & Write`、`Pull requests: Read & Write`、`Issues: Read & Write`、`Checks: Read & Write`、`Metadata: Read-only`；
   - 关闭公网 Webhook（企业内网通过自托管 Runner 主动拉取转发）。
   - 同时为业务仓库 `main` / `dev` 开启分支保护（禁止直接 push，强制走 PR 合并）。
2. **注册 Self-hosted Runner**：
   - 在同一台内网服务器上注册带 `[self-hosted, ai-qa]` 标签的组织级 Runner，并将其接入 `enterprise-ai-qa-platform_corp-access` 网络，使其能直连 `http://orchestrator:4200`。
   - **安全铁律**：严禁将自托管 Runner 对公开（Public）仓库开放。

---

## 二、 真实业务仓库 5 分钟影子接入流程

从公司现有私有 GitHub 仓库中挑选 **2 个历史已上线迭代分支/PR**（建议：1 个偏 C 端 Web/H5，1 个偏 B 端多角色后台）：

1. 复制 [`deploy/shadow-onboarding/ai-qa.template.yaml`](../deploy/shadow-onboarding/ai-qa.template.yaml) 到业务仓库根目录命名为 `ai-qa.yaml`，按实际 `docker-compose` 服务名修改 `healthcheck_urls`、测试账号与 `business_guardrails`。
2. 复制 [`deploy/shadow-onboarding/caller-workflow.template.yml`](../deploy/shadow-onboarding/caller-workflow.template.yml) 到业务仓库 `.github/workflows/ai-qa.yml`。
3. 基于历史存在真实线上/提测缺陷的 Commit 拉出一个影子测试 PR，打上 `ai-qa:L2` 标签（先考察盲测检出 + 跨仓根因定位），观察 PR 自动回写的摘要评论并打开内网只读报告站 `http://<内网IP>:8080/runs/<run_id>`。

---

## 三、 影子项目盲评记录与阈值校准表

由对应业务项目的 **1 名研发工程师 + 1 名 QA 工程师** 在不告知哪些条目来自历史已知问题的情况下独立评审：

| 评审维度 | 影子项目 1（Web/H5） | 影子项目 2（B端多角色） | 达标标准 |
| :--- | :--- | :--- | :--- |
| P0 / P1 确认缺陷真实有效率 | `___ / ___ (  %)` | `___ / ___ (  %)` | **≥ 85%** |
| 是否误将合规/权限设计报为 P0/P1 | `___ 次` | `___ 次` | **0 次**（若有，用 `/ai-qa ignore` 沉淀至 `guardrails.md`） |
| 是否抓出当时人工漏测或耗时长定位的盲区 | `是 / 否` | `是 / 否` | 至少 **1 处** |
| 录屏时间轴与复现证据是否无需二次沟通即可复现 | `认可 / 需改进` | `认可 / 需改进` | 双方均认可 |
| 商业就绪度 `80` 分放行线与人类主观判断吻合度 | `偏严 / 吻合 / 偏松` | `偏严 / 吻合 / 偏松` | 必要时微调扣分权重 |
| **项目组是否愿意开启日常 PR 标签 / 夜间回归使用** | `愿意 / 暂缓` | `愿意 / 暂缓` | **双方均明确愿意** |

---

## 四、 V1.0 正式发布签核清单（Graduation Sign-off）

- [x] **M0–M5 全仓自动化测试**：`npm run qa:v1-verify` 100% 全绿通过
- [x] **合成靶场 3 轮独立运行稳态毕业门禁**：12 项硬指标（`GATE-1A` ~ `GATE-5A`）全部 `✅ PASS`
- [x] **物理与数据双层隔离核验**：Tester 无源码卷挂载、`FixTicket` 剥离全部人格与评分字段、Fixer 无 GitHub 远程推送凭证
- [ ] **双厂商独立模型 API Key 配置就绪**：Critic 与 S4 独立裁判分属不同模型提供商
- [ ] **2 个企业真实影子项目盲评签核通过**：研发 + QA 签字确认开启日常 L1/L2（新模块可选开启 L3）
