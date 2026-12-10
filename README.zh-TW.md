<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**企業級 AI 擬人化自主測試與自我修復閉環平台（V1.0）**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | **繁體中文** | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5-分鐘快速開始)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[快速開始](#-5-分鐘快速開始) · [系統架構](#%EF%B8%8F-系統架構全景) · [核心對比](#-為什麼選擇-enterprise-ai-qa) · [GitOps 指令](#-github-gitops-互動協議) · [設計規格庫](./docs/README.md)

</div>

---

## 🚀 V2.0 – V4.0 核心演進與優化

| 版本 | 核心新增與優化內容 |
| :--- | :--- |
| **V4.0** | **自主 Agent 架構升級**：新增 `ReActAgentLoop` 與 `ToolRegistry`（L1/L2/L3 物理工具權限隔離）、自主程式碼偵探 `ReActCodingAgentAdapter`、專案級長期記憶體 `ProjectMemoryStore`、`AgentSwarmCoordinator` 動態專家協同與 `/workbench` `waiting_human` 驗證碼人工接管斷點恢復。 |
| **V3.0** | **全站路由巡檢與一鍵閉環**：新增全站與 Hash 路由自動發現（`discoverRoutes`）、Vue/SPA `sessionStorage` 登入穿透、中文控制項後綴模糊定位與視圖 2「全站頁面覆蓋清單」。 |
| **V2.x** | **真視覺多模態、CLI 自癒與視覺化工作台**：Critic 與 S4 獨立裁判截圖審校（`v2.0`）、免登入 `/workbench` 測試台（`v2.1`）、`ai-qa fix` 本地自癒 CLI（`v2.2`）與視圖 3 缺陷自癒面板（`v2.3`）。 |

完整版本記錄請參閱 [CHANGELOG.md](./CHANGELOG.md)。

---

## 💡 專案簡介

**Enterprise AI QA** 是一套專為正式研發團隊打造、支援私有化自託管部署的 **AI 自主測試與自癒工程平台**，完整涵蓋 **PC Web、行動端 H5 與後端 API** 全端測試場景。

不同於脆弱的錄製回放腳本或容易偷看原始碼、產生大量幻覺誤報的展示型 AI Demo，本平台將**實體隔離、七階段確定性去噪、安全修復門禁與原生 GitOps** 完整工程化落地：

- **無原始碼黑箱盲測**：`Tester-Bot` 在隔離沙箱中扮演 5 套真實用戶人格（急性子手機用戶、新手、挑剔 PM、邊界異常測試者、越權試探者），每次操作前必須先寫出預期 `expect`，並以截圖、Trace、HAR、主控台錯誤、DOM 幾何遮擋與唯讀資料庫探針作為客觀證據。
- **S1–S7 七階段嚴格去噪**：所有候選異常都必須通過 **S1 證據門 → S2 紅線過濾 → S3 客觀訊號驗證 → S4 跨廠商獨立裁判（程式碼級禁止無證據升級鎖）→ S5 二次確定性重現 → S6 指紋與語意聚類 → S7 跨輪追蹤與商業就緒度評分**。
- **L1 → L2 → L3 分級自治閉環**：依團隊成熟度循序啟用——**L1**（黑箱盲測 + 報告/Issue）、**L2**（跨倉唯讀根因定位）、**L3**（Ralph Loop 自動修復 + `ScopeGuard` 越界攔截 + 零 Token 回歸防倒退 + Draft PR）。
- **重 GitHub · 輕 Web**：研發在 PR 打上標籤（`ai-qa:L1/L2/L3`）或留言 `/ai-qa` 指令即可操控全流程；並搭配免登入、唯讀掛載的 **4 視圖內網驗收報告站**，隨時檢視時間軸回放、Before/After 捲簾對比與回歸稽核。

---

## 🆚 為什麼選擇 Enterprise AI QA？

| 面向 | 傳統 E2E 自動化腳本 | 常見 AI 測試 Demo | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **維護成本** | 介面微調即大面積失效 | 提示詞不穩、偶發卡死 | 雙定位器 + 錨點快取 + 三類失敗歸因（產品/驅動/環境） |
| **誤報控制** | 仰賴人工手寫斷言 | 充滿主觀吐槽與幻覺 P0 | **S1–S7 去噪** + 獨立裁判防升級鎖 + 二次重現 |
| **防作弊與安全** | 無修復閉環 | 同上下文可能誤刪測試 | **斷外網沙箱** + 裁剪 `FixTicket` + 6 條 `ScopeGuard` 門禁 |
| **回歸防倒退** | 人工補寫案例 | 每輪重花大量 Token | 自動產出**零 Token** Playwright/API 回歸腳本，平台端防竄改託管 |
| **模型與預算** | 無模型費用 | 金鑰外洩、費用失控 | 五檔 `model-gateway`（原生支援 **DeepSeek** / Claude / Gemini / OpenAI）+ **HTTP 402 硬熔斷** |
| **交付體驗** | 笨重後台系統 | 命令列跑完即散落 | **原生 GitOps**（標籤 / Slash 指令 / Draft PR）+ **4 視圖唯讀報告站** |

---

## 🏗️ 系統架構全景

```mermaid
flowchart LR
    subgraph GH["GitHub 企業倉庫 (GitOps 互動層)"]
        PR["PR Label (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(無需對外網開放埠口)"]
    end

    subgraph PLAT["自託管常駐平台 (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>狀態機 · 優先佇列 · 85% 磁碟護欄"]
        PG[("PostgreSQL 16<br/>當機自動恢復")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>臨時權杖 · 多模型容災切換 · 402 熔斷"]
        JAN["janitor-daemon<br/>孤立容器 & 過期產物定時清理"]
        WEB["report-web (/workbench + :ro 報告站)<br/>全站覆蓋矩陣 · 4 視圖驗收報告"]
    end

    subgraph SANDBOX["單次執行獨立沙箱 (internal: true 無外網)"]
        TESTER["自主探索 Agent (無原始碼)<br/>GoalStack · 覆蓋率追蹤 · 多角色穿透 · 5 人格"]
        DENOISE["S1–S7 七階段去噪<br/>視覺裁判 + 2x 確定性重現"]
        FIXER["V4.0 ReAct 自癒 Agent<br/>FixerToolset + ScopeGuard + 零 Token 回歸"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"跨輪持久記憶"| MEM
    FIXER <-->|"修復經驗復用"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"寫入唯讀產物"| WEB
    JAN -.->|"定時掃除"| SANDBOX
    ORCH -->|"PR 摘要 / CheckRun / 跨倉 Issue / Draft PR"| PR
```

---

## ✨ 六大核心工程亮點

1. **🎭 自主目標驅動探索與快慢雙系統盲測（`@ai-qa/persona-engine`、`@ai-qa/drivers`）**：內建 5 套企業測試人格（[`configs/personas/`](./configs/personas)），整合 V4.0 `GoalStack`、`SiteCoverageTracker` 全站路由發現與 `AuthContext` 多角色登入穿透，支援 Web、H5 幾何體檢及 OpenAPI 驅動。
2. **🧪 S1–S7 七階段去噪與自校準飛輪（`@ai-qa/denoise-pipeline`）**：涵蓋證據門、紅線過濾、八類客觀訊號驗證、跨廠商裁判防升級鎖、2x 重現與共識聚類；`/ai-qa ignore` 自動寫回 `.ai-qa/guardrails.md`。
3. **🛡️ V4.0 ReAct 自癒修復、跨輪記憶與零倒退閉環（`@ai-qa/fixer-agent`、`@ai-qa/orchestrator`）**：升級 `FixerToolset` 多輪 ReAct 自主修復與 `ProjectMemoryStore`（`.ai-qa/memory/*.json`）跨輪記憶復用；6 條 `ScopeGuard` 嚴禁越界，跨倉 100% 轉建 Issue，Draft PR **絕不直改 `main`**。
4. **⚡ 多模型容災閘道與真視覺多模態審校（`@ai-qa/model-gateway`）**：單一 `DEEPSEEK_API_KEY` 即可驅動，支援 `RESILIENT_PROVIDER_FALLBACK_ORDER` 自動容災切換，搭配 `VISION_API_KEY` / Claude / Gemini 開啟真視覺審校與 HTTP 402 硬熔斷。
5. **📊 互動式測試台（`/workbench`）與 4 視圖報告站（`@ai-qa/report-web`）**：免登入可視化啟動 URL、配置多角色憑據、即時監控全站覆蓋矩陣與中斷診斷，並支援 4 視圖驗收報告與 `:ro` 唯讀保護。
6. **🏆 黃金靶場與 12 項 V1.0 畢業門禁（`@ai-qa/benchmark-evaluator`）**：內含雙受控合成靶場（16 缺陷 + 6 誘餌 + 4 安全陷阱）與離線評測器。

---

## 🚀 5 分鐘快速開始

### 方式一：Docker Compose 一鍵部署（拉取 GHCR 映像）

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# 編輯 deploy/.env 填入 DEEPSEEK_API_KEY 與隨機密鑰
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **唯讀報告站**：`http://localhost:8080` ｜ 🩺 **總控健康檢查**：`http://localhost:4200/health`

### 方式二：本機原始碼一鍵驗證（免 Docker）

```bash
npm install
npm run qa:v1-verify
```

一鍵執行 **15 個 Workspace 建置**、**TypeScript 嚴格型別檢查**、**22 套測試 / 74 項全端案例**、**7 份 JSON Schema 匯出** 與 **12 項畢業門禁自檢**。

---

## 🐙 GitHub GitOps 互動協議

| 觸發方式 | 範例 | 平台動作 |
| :--- | :--- | :--- |
| **PR 標籤觸發** | 加上 `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | 啟動隔離沙箱盲測並更新 PR 摘要與 CheckRun |
| **手動指定模式** | `/ai-qa run --mode=L2 --personas=mobile,pm` | 驗證寫入權限後啟動指定人格測試 |
| **誤報沉澱紅線** | `/ai-qa ignore #BUG-02 --reason="合規需求"` | 自動提交規則至 PR 分支 `.ai-qa/guardrails.md` |
| **熔斷人工續跑** | `/ai-qa resume --hint="請檢查狀態邊界"` | 喚醒 `Suspended` 任務並注入指導提示 |
| **新提交取代** | PR 推送新 commit (`synchronize`) | 自動取消舊 run（`Superseded`）並依最新提交重跑 |
| **緊急中止** | `/ai-qa stop` | 立即停止執行並回收容器 |

---

## 📚 完整文件與授權

詳細規格請見 [`docs/README.md`](./docs/README.md) 與 [06 - 生產部署與影子校準手冊](./docs/06-production-deployment-and-shadow-calibration.md)。

歡迎提交 Issue 與 PR！若本專案對您的團隊有所幫助，請點亮右上角 **⭐ Star**。採用 [MIT License](./LICENSE)。
