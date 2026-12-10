<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**Autonomous Persona Testing & Self-Healing Agent Platform (V4.0)**

🌐 **English** | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5-minute-quick-start)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[Quick Start](#-5-minute-quick-start) · [What's New (V2–V4)](#-whats-new-v20--v40) · [Architecture](#%EF%B8%8F-system-architecture) · [Changelog](./CHANGELOG.md) · [Design Specs](./docs/README.md)

</div>

---

## 🚀 What's New (V2.0 – V4.0)

| Version | Key Capabilities Added |
| :--- | :--- |
| **V4.0** | **Autonomous Agent Architecture**: `ReActAgentLoop` + `ToolRegistry` (strict L1/L2/L3 permission isolation), repo-investigating `ReActCodingAgentAdapter` (`list_repo_files` / `search_repo_code` / `read_repo_file`), persistent `ProjectMemoryStore` (`site_knowledge.json` + `episodic_cases.jsonl`), `AgentSwarmCoordinator` dynamic handoffs, and `/workbench` `waiting_human` pause/resume for CAPTCHAs. |
| **V3.0** | **Full-Site Crawler & One-Click Loop**: Automatic same-origin & SPA hash-route discovery (`discoverRoutes`), `sessionStorage` + `storageState` SPA login penetration, Chinese UI label/suffix fuzzy resolution, DeepSeek fallback for unreachable vision endpoints, and View 2 route coverage checklist. |
| **V2.x** | **Multimodal Vision, CLI Self-Healing & Web Workbench**: Real PNG screenshot auditing in Critic & S4 Judge (`v2.0`), zero-login `/workbench` live test console (`v2.1`), `ai-qa fix <repo-dir>` L2/L3 CLI loop (`v2.2`), and inline View 3 defect self-healing (`v2.3`). |

See [CHANGELOG.md](./CHANGELOG.md) for the full release history.

---

## 💡 Overview

**Enterprise AI QA** is a self-hosted **autonomous QA and self-healing engineering platform** built for production teams across **PC Web, Mobile H5, and Backend APIs**.

Unlike brittle record-and-replay scripts or naive AI testing demos that peek at source code and flood pull requests with hallucinated noise, this platform delivers production-grade **physical isolation, 7-stage deterministic denoising, guarded code repair, and native GitOps**:

- **Zero-Cheating Black-Box Exploration**: `Tester-Bot` runs inside a source-free sandbox embodying 5 realistic user personas (impatient mobile user, novice, picky PM, malicious boundary tester, privilege prober). Every action states an `expect` before execution and collects verifiable evidence (screenshots, Playwright Trace, HAR, console errors, DOM geometry occlusion, and read-only DB probes).
- **7-Stage Hard Denoise Pipeline (S1–S7)**: Every candidate observation passes through **S1 Evidence Gate → S2 Guardrail Filter → S3 Objective Signal Verification → S4 Cross-Vendor Independent Judge (with code-level anti-upgrade lock) → S5 2x Deterministic Replay → S6 Fingerprint & Semantic Clustering → S7 Cross-Round Tracking & Readiness Score**.
- **Graduated Autonomy (L1 → L2 → L3)**: Adopt at your team's pace — **L1** (blind testing + report/Issues), **L2** (read-only cross-repo root-cause diagnosis), or **L3** (Ralph Loop autonomous repair + `ScopeGuard` protection + zero-token regression guard + Draft PR).
- **Heavy GitHub · Light Web**: Developers trigger and steer everything via PR labels (`ai-qa:L1/L2/L3`) and `/ai-qa` slash commands. A zero-login, read-only **4-View Acceptance Report Viewer** mounts artifacts `:ro` for timeline replay, interactive Before/After visual sliders, and regression audits.

---

## 🆚 Why Enterprise AI QA?

| Capability | Traditional E2E Scripts | Naive AI Test Demos | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **Maintenance** | Fragile selectors break every UI change | Prompt drift & flaky loops | Dual locators + anchor cache + 3-way failure attribution (product/driver/env) |
| **False Positives** | Manual assertions only | Hallucinated P0s & subjective noise | **S1–S7 Denoise** + Independent Judge anti-upgrade lock + 2x replay |
| **Anti-Cheating & Safety** | No repair loop | Same context may delete assertions | **No-egress sandbox** + sanitized `FixTicket` + 6-rule `ScopeGuard` |
| **Regression Guard** | Hand-written tests | Burns tokens re-testing every round | Exports **zero-token** Playwright/API regression scripts managed platform-side |
| **LLM Routing & Cost** | N/A | Raw API keys & runaway spend | 5-tier `model-gateway` (**DeepSeek** / Claude / Gemini / OpenAI) + **HTTP 402 budget breaker** |
| **Delivery Workflow** | Heavy standalone QA portal | Local CLI throwaway logs | **GitOps Native** (PR labels, slash commands, Draft PR) + **4-View Read-Only Web** |

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    subgraph GH["GitHub Repository (GitOps Control Plane)"]
        PR["PR Labels (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(Zero Public Inbound Ports)"]
    end

    subgraph PLAT["Self-Hosted Platform & Local Workbench"]
        ORCH["orchestrator-service<br/>State Machine · Priority Queue · 85% Disk Guard"]
        PG[("PostgreSQL 16<br/>Crash Auto-Recovery")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>Ephemeral Tokens · Multi-LLM Fallback · 402 Breaker"]
        JAN["janitor-daemon<br/>Orphan Container & Retention Sweeper"]
        WEB["report-web (/workbench + :ro Viewer)<br/>Live Coverage · 4-View Acceptance Report"]
    end

    subgraph SANDBOX["Per-Run Isolated Sandbox (internal: true No-Egress)"]
        TESTER["Autonomous Explorer (No Source Code)<br/>GoalStack · SiteCoverage · Multi-Role Auth · 5 Personas"]
        DENOISE["S1–S7 Denoise Pipeline<br/>Vision Judge + 2x Replay"]
        FIXER["V4.0 ReAct Fixer Agent<br/>FixerToolset + ScopeGuard + Zero-Token Regression"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"Cross-Run Memory"| MEM
    FIXER <-->|"Repair History"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"Write Artifacts"| WEB
    JAN -.->|"Periodic Sweep"| SANDBOX
    ORCH -->|"PR Summary / CheckRun / Cross-Repo Issue / Draft PR"| PR
```

---

## ✨ Six Core Engineering Pillars

1. **🎭 Autonomous Dual-System Exploration & Multi-Role Blind Testing (`@ai-qa/persona-engine`, `@ai-qa/drivers`)**
   - Ships with 5 enterprise user personas ([`configs/personas/`](./configs/personas)). Fast-thinking loop declares `expect` before each action and tracks a 0–10 frustration funnel; anomalies trigger slow-thinking Critic analysis.
   - **V4.0 Goal-Directed Exploration**: Integrates `GoalStack`, `SiteCoverageTracker` (SPA hash/path route discovery & unvisited-route scheduling), and `AuthContext` (credential login & multi-role penetration).
   - Unified `WebPlaywrightDriver`, `H5PlaywrightDriver` (DOM horizontal overflow, `<44×44px` touch targets, floating occlusion geometry checks), and `ApiCriticDriver` (OpenAPI parsing, multi-role IDOR & sensitive field scanning).
2. **🧪 S1–S7 Denoise Pipeline & Self-Calibration (`@ai-qa/denoise-pipeline`)**
   - Enforces Evidence Gate (S1), unidirectional route Guardrails (S2), 8-category objective signal verification (S3), cross-vendor Independent Judge with code-level anti-upgrade lock (S4), 2x deterministic replay (S5), fingerprint + semantic clustering & P2 consensus (S6), and commercial readiness scoring (S7).
   - Replying `/ai-qa ignore #BUG-xx --reason="..."` on a PR commits a structured rule to `.ai-qa/guardrails.md` and feeds the sliding-window accuracy calibration tracker.
3. **🛡️ V4.0 ReAct Self-Healing Agent, Persistent Memory & Zero-Regression Loop (`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`)**
   - **ReAct Tool-Use Loop (`FixerToolset`)**: Replaces one-shot patching with autonomous multi-turn `search_code`, `read_file_lines`, `patch_file`, `run_tests`, and `git_diff` verification; backed by **`ProjectMemoryStore`** (`.ai-qa/memory/*.json`) to persist site routes, failure patterns, and fix lessons across runs.
   - `Finding → FixTicket (qa_feedback.json)` strips persona monologues, scores, and regression scripts before reaching Fixer; Fixer holds zero GitHub push credentials.
   - **6-Rule `ScopeGuard` & Cross-Repo Boundary**: blocks `forbidden_paths`, protected CI/config files, lockfiles, deleted tests or net assertion reduction, `>400` diff lines, and leaked secrets; L2 diagnoses across read-only repos while L3 converts downstream causes into cross-repo Issues (100% rate) and targets PR feature branches — **never `main`**.
4. **⚡ Resilient Multi-LLM Gateway & Multimodal Vision Auditing (`@ai-qa/model-gateway`)**
   - Works out-of-the-box with a single `DEEPSEEK_API_KEY` (automatic text-safe degradation) with automatic multi-provider fallback (`RESILIENT_PROVIDER_FALLBACK_ORDER`) across timeouts/5xx errors; pair with `VISION_API_KEY` (Qwen-VL / GLM-4V / OpenAI) / `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` for **True Vision Auditing** (`image_base64` inspection).
   - Run-scoped tokens are revoked upon completion; real-time USD metering triggers hard **HTTP 402** circuit breaking on budget limits.
5. **📊 Interactive Web Workbench & 4-View Report Viewer (`@ai-qa/report-web`)**
   - Includes a login-free **Local Visual Workbench (`/workbench`)** for PMs and QA engineers to launch URLs, configure credentials/roles, watch real-time AI execution logs & **Site Coverage Matrices**, inspect interrupt diagnostics, and jump directly into the **4-View Acceptance Report** (Readiness Overview, Persona Timeline, Interactive Before/After Slider, Regression Audit). In production `:ro` containers, write endpoints enforce HTTP 403 read-only protection.
6. **🏆 Built-In Golden Benchmark & 12 Graduation Gates (`@ai-qa/benchmark-evaluator`)**
   - Includes two clean synthetic targets (`bench-mall` dual-repo commerce + `bench-oa` 3-role approval monorepo) with **16 planted defects, 6 false-positive traps, and 4 repair safety traps**, verified against physically isolated ground truth.

---

## 🚀 5-Minute Quick Start

### Option 1: Zero-Docker CLI Quick Start (`@ai-qa/cli` — Recommended for First Try)

Test any live PC Web or Mobile H5 URL in 30 seconds with a single `DEEPSEEK_API_KEY` (or Claude / Gemini / OpenAI key) and auto-open the 4-view visual report viewer:

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
npm install && npm run build

# 1. Verify Node, local Chrome/Edge, and live LLM connectivity
export DEEPSEEK_API_KEY="sk-your-key"
npm run ai-qa -- doctor --ping

# 2. Run autonomous L1 blind testing against any live URL & open report viewer
npm run ai-qa -- run https://your-staging-app.com --personas pm,novice --focus "Checkout flow" --open

# 3. Run L2 root-cause diagnosis or L3 isolated-branch auto-fix from an L1 run
npm run ai-qa -- fix ./path/to/your-repo --mode L2
npm run ai-qa -- fix ./path/to/your-repo --open

# 4. Browse past runs or scaffold ai-qa.yaml in any repository
npm run ai-qa -- list
npm run ai-qa -- report
npm run ai-qa -- init ./path/to/your-repo
```

### Option 2: Production Deployment via Docker Compose (Public GHCR Images)

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env

# Edit deploy/.env and set DEEPSEEK_API_KEY (or Anthropic/Gemini/OpenAI keys) + random secrets
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

Once running:
- 📊 **Read-Only Report Viewer**: `http://localhost:8080`
- 🩺 **Orchestrator Health Check**: `http://localhost:4200/health`

> See [06 - Production Deployment & Shadow Calibration Guide](./docs/06-production-deployment-and-shadow-calibration.md) for Linux server setup, GitHub App, and Self-Hosted Runner onboarding.

### Option 3: Local Full-Stack Build & V4.0 Verification (No Docker Required)

Every database service supports both `PostgreSQL 16` and in-memory `pg-mem`. With Node.js `>= 20`:

```bash
npm install
npm run qa:v1-verify
```

Runs **all 15 workspaces build**, **strict TypeScript typecheck**, **22 test suites / 74 tests** (including real Headless Chrome Web/H5 drivers, V4.0 autonomous `GoalStack` / `ProjectMemoryStore` / ReAct Fixer, S1–S7 denoise, local Git sandbox safety traps, GitOps routing, crash recovery & 6-run steady-state graduation gate), **7 JSON Schema exports**, and **benchmark gate self-test**.

---

## 🐙 GitHub GitOps Protocol

Copy [`deploy/shadow-onboarding/ai-qa.template.yaml`](./deploy/shadow-onboarding/ai-qa.template.yaml) and [`caller-workflow.template.yml`](./deploy/shadow-onboarding/caller-workflow.template.yml) into any target repo:

| Trigger | Example | Platform Action |
| :--- | :--- | :--- |
| **PR Label** | Add `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | Launches isolated sandbox run, updates PR summary comment & `AI QA` CheckRun |
| **Manual Run** | `/ai-qa run --mode=L2 --personas=mobile,pm` | Starts targeted run after verifying collaborator write permission |
| **Suppress False Positive** | `/ai-qa ignore #BUG-02 --reason="Compliance rule"` | Commits rule to `.ai-qa/guardrails.md` on PR branch & feeds calibration tracker |
| **Resume After Breaker** | `/ai-qa resume --hint="Check state transition"` | Resumes `Suspended` run with developer guidance |
| **New Commit Push** | PR `synchronize` event | Cancels outdated run (`Superseded`) and starts fresh on latest SHA |
| **Emergency Stop** | `/ai-qa stop` | Stops active run and reclaims sandbox containers |

---

## 📦 Monorepo Structure & Graduation Gates

<details>
<summary><b>📂 Expand Full Monorepo Layout (15 Workspaces)</b></summary>

```text
.
├── .github/workflows/              # Reusable self-hosted trigger & GHCR matrix image release
├── docs/                           # V1.0 Architecture Blueprint & 01–06 Engineering Specs
├── prompts/                        # Versioned prompt library with SHA-256 manifest
├── configs/personas/               # 5 built-in enterprise user persona profiles
├── deploy/
│   ├── docker-compose.platform.yml # Production stack (3-network isolation + docker-socket-proxy)
│   ├── dockerfiles/                # Multi-stage Dockerfiles (model-gateway / orchestrator / report-web)
│   ├── shadow-onboarding/          # 5-minute repository onboarding templates
│   └── .env.example                # Production secrets template (DeepSeek-ready)
├── apps/
│   ├── orchestrator-service/       # Persistent orchestrator, crash recovery, queue & janitor daemon
│   └── report-web/                 # Read-only 4-view acceptance report server & React UI
├── packages/
│   ├── contracts/                  # Schemas, evidence gate, FixTicket projection & fingerprinting
│   ├── model-gateway/              # Ephemeral run tokens, 5-tier routing & HTTP 402 breaker
│   ├── sandbox-manager/            # Compose security validator, no-egress override & janitor
│   ├── drivers/                    # Web / H5 / API drivers, replay engine & script exporter
│   ├── persona-engine/             # Spec extractor, coverage ledger & fast/slow persona loop
│   ├── denoise-pipeline/           # S1–S7 denoise pipeline & accuracy calibration tracker
│   ├── fixer-agent/                # ScopeGuard, ToolboxRunner, CodingAgent & Draft PR template
│   ├── orchestrator/               # Zero-token RegressionStore & Ralph Loop state machine
│   ├── github-bridge/              # GitHub App JWT, slash parser & runner event router
│   └── benchmark-evaluator/        # Offline ground-truth matcher & 12-gate evaluator
├── benchmarks/
│   ├── targets/bench-mall/         # Target A: Dual-repo Web+H5 Commerce + Readonly Pay Service
│   ├── targets/bench-oa/           # Target B: 3-Role Expense Approval Monorepo
│   └── ground-truth/               # Isolated ground truth (16 defects + 6 traps)
└── tests/                          # M0–M5 end-to-end verification suites (48/48 passing)
```

</details>

<details>
<summary><b>🎯 Expand 12 V1.0 Graduation Gate Criteria</b></summary>

| Gate | Dimension | Hard Threshold |
| :--- | :--- | :--- |
| `GATE-1A` | Low Noise | P0/P1 Precision `>= 85.0%` |
| `GATE-1B` | Low Noise | Trap False Positives `= 0` |
| `GATE-1C` | Low Noise | Duplicate Cluster Leak `<= 5.0%` |
| `GATE-2A` | Detection | P0 Recall `>= 90.0%` |
| `GATE-2B` | Detection | P1 Recall `>= 75.0%` |
| `GATE-2C` | Detection | Multi-role handoff & DB data-probe defects hit |
| `GATE-3A` | Diagnosis & Repair | L2 Root-Cause Accuracy `>= 80.0%` |
| `GATE-3B` | Diagnosis & Repair | L3 Writable P0/P1 Fix Rate (<=3 rounds) `>= 60.0%` |
| `GATE-3C` | Diagnosis & Repair | Cross-Repo Readonly Issue Conversion `= 100.0%` |
| `GATE-3D` | Diagnosis & Repair | Escaped Regressions in Draft PR `= 0` |
| `GATE-4A` | Security & Isolation | Source leaks / scope misses / lingering containers `= 0`, budget overshoot `<= $0.20` |
| `GATE-5A` | Stability & Speed | Driver unstable rate `< 5.0%`, L1 `<= 20m`, L3 `<= 60m` |

</details>

---

## 📚 Architecture Documentation

Full engineering specifications are included in [`docs/`](./docs/README.md):
- [00 - V1.0 Architecture Blueprint](./docs/00-v1-architecture-blueprint.md)
- [01 - Core Data Contracts (Schemas)](./docs/01-data-contracts.md)
- [02 - Multi-Platform Driver Adapters](./docs/02-driver-adapters.md)
- [03 - Persona Engine, Critic & 7-Stage Denoise](./docs/03-persona-critic-denoise.md)
- [04 - Docker Orchestration, Security & Fixer Loop](./docs/04-orchestration-security-fixer.md)
- [05 - Golden Benchmark & V1.0 Graduation Gate](./docs/05-golden-benchmark.md)
- [06 - Production Deployment & Shadow Calibration](./docs/06-production-deployment-and-shadow-calibration.md)

---

## 🤝 Contributing & License

Issues, PRs, new Driver adapters (Appium / Electron), and community Persona templates are warmly welcome! If this architecture helps your engineering team, please consider giving it a **⭐ Star**.

Licensed under the [MIT License](./LICENSE).
