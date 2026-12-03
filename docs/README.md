# 企业级 AI 拟人化自主测试与自我修复闭环体系（V1.0 架构规格库）

本目录完整收录了 V1.0 体系在进入编码阶段前已审阅定型的顶层架构与五份核心子规格书。

## 规格书索引

1. [00 - V1.0 顶层架构设计规格书](./00-v1-architecture-blueprint.md)
   - 10 项顶层架构决策、Docker 物理隔离拓扑、Orchestrator 全局状态机、`ai-qa.yaml` 接入契约与 GitOps 指令协议。
2. [01 - 核心数据契约（Schemas）](./01-data-contracts.md)
   - `persona.json`、`RawObservation`、`Finding`、`FixTicket (qa_feedback.json)`、`FixResult`、`run_state.json`、`guardrails.md` 结构，P0–P3 客观分级、跨轮指纹与缺陷生命周期。
3. [02 - 多端 Driver Adapter 统一接口](./02-driver-adapters.md)
   - `web-playwright`、`h5-playwright`、`api-critic` 统一动作/观察接口、双定位器自愈、预登录注入、多角色接力、`data_probes` 数据探针、失败归因三分类与零 Token 回归脚本导出。
4. [03 - 人格引擎、批判与七级去噪](./03-persona-critic-denoise.md)
   - 需求提炼、快慢双系统循环（先写 `expect` 再执行、挫败值与放弃漏斗）、多人格覆盖账本、七阶段去噪流水线（含跨厂商独立裁判与确定性复现）、商业就绪度公式与准确率自校准飞轮。
5. [04 - Docker 编排、安全隔离与修复流程](./04-orchestration-security-fixer.md)
   - 常驻服务拓扑、`model-gateway` 密钥隔离与预算硬熔断、`docker-proxy` 与 Compose 安全审查、Fixer + Toolbox 双容器修复、越界门禁、Draft PR 交付与 GitHub App 集成。
6. [05 - 验收基准集与 V1.0 毕业门禁](./05-golden-benchmark.md)
   - 受控合成靶场（`bench-mall` 双仓 + `bench-oa` 单仓多角色）与企业真实影子项目、16 个植入缺陷 + 6 个误报诱饵 + 4 个修复安全陷阱、离线自动评分器、6 大毕业硬指标与 M0–M5 递进里程碑。
7. [06 - 生产部署运维与影子项目盲评校准手册](./06-production-deployment-and-shadow-calibration.md)
   - 企业 Linux 宿主机一键容器化部署、GitHub App 与 Self-hosted Runner 接入、2 个真实历史影子项目盲评打分表与 V1.0 正式发布签核清单。

---

## 默认拍板的细项基线汇总

以下子规格中的可调策略均按推荐默认方案锁定，后续可根据基准实测数据进行调整：

| 所属规格 | 细项 | 当前锁定默认值 |
| :--- | :--- | :--- |
| 01 数据契约 | P1 复现门槛 | 2 次重放中 ≥ 1 次成功即确认（1/2 标记 `flaky`） |
| 01 数据契约 | P2 体验缺陷去向 | 写入验收报告与 PR 摘要，默认不自动建 GitHub Issue |
| 01 数据契约 | `/ai-qa ignore` 落库方式 | 自动追加至当前 PR 分支的 `.ai-qa/guardrails.md` |
| 02 驱动接口 | 登录处理策略 | 沙箱启动后预生成各角色 `storageState` 注入；单派 1 个人格专测登录流程 |
| 02 驱动接口 | 确定性回归脚本存放 | 托管在平台侧（对 Fixer 不可见），报告站提供只读查看与下载 |
| 02 驱动接口 | 数据库落库核验 | 通过 `ai-qa.yaml` 中只读 `data_probes` 在宿主侧执行核验 |
| 03 人格与去噪 | S4 独立裁判模型 | 与 Critic 采用不同厂商的推理模型，仅允许维持或降级（有客观信号除外） |
| 03 人格与去噪 | P2 共识门槛 | 具备客观信号，或 ≥ 2 个不同人格独立命中，否则降为 P3 |
| 03 人格与去噪 | 商业就绪度放行线 | 零 P0/P1 且综合就绪度得分 ≥ 80 |
| 04 编排与修复 | GitHub 集成身份 | 企业组织级 GitHub App（短期可兼容机器人细粒度 Token 过渡） |
| 04 编排与修复 | Fixer 执行内核 | 统一抽象层下封装成熟无界面编程 Agent + 项目自有 `toolbox` 验证容器 |
| 04 编排与修复 | 已有测试文件保护 | 删除测试或断言直接熔断；修改已有测试放行但在 Draft PR 醒目标注 |
| 05 基准与毕业 | L3 修复毕业门槛 | 单仓可修 P0/P1 三轮内修复并通过复测率 ≥ 60%，逃逸倒退 = 0，越界 = 0 |

---

## 递进打磨里程碑（以指标达标为准）

- **M0 考卷先行**：搭建 Monorepo 工程底座、核心 JSON Schema 校验包、两个受控合成靶场（`bench-mall` / `bench-oa`）与离线评测器 `Benchmark Evaluator`。
- **M1 隔离与驱动底座**：实现 `docker-proxy` 动态沙箱编排、`model-gateway`（临时令牌 + 预算硬熔断）、三端 Driver（Web / H5 / API）及确定性重放器。
- **M2 盲测与去噪打磨**：实现需求提炼、双系统人格循环、覆盖账本与七级去噪流水线；在靶场上打磨至 **P0/P1 精确率 ≥ 85%、诱饵零误报**。
- **M3 诊断与闭环修复**：实现 L2 跨仓根因定位、L3 Fixer + Toolbox 双容器修复、越界门禁与零 Token 回归脚本沉淀；打磨至 **零越界、零逃逸倒退、L3 修复率 ≥ 60%**。
- **M4 GitOps 与只读报告站**：实现 GitHub App / Runner 触发链路、Slash 指令闭环与 4 视图只读报告站（Trace / 录屏同步独白 / 前后对比滑块）。
- **M5 影子项目实战校准**：接入 2 个企业真实历史版本完成盲测评审与阈值校准，正式发布 V1.0。
