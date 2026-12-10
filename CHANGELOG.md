# Changelog

All notable releases of **Enterprise AI QA** are documented in this file.

## [v4.0.0] — Autonomous QA & Repo-Investigating Agent Platform
- **Phase 1 — ReAct Tool-Use Kernel & Repo-Investigating Fixer**:
  - Added `ToolRegistry` (mode-enforced `L1` / `L2` / `L3` physical tool isolation) and `ReActAgentLoop` (loop-breaker + HTTP 402 budget propagation) in `@ai-qa/persona-engine`.
  - Added `ReActCodingAgentAdapter` in `@ai-qa/fixer-agent` with `list_repo_files`, `search_repo_code`, `read_repo_file`, and `run_whitelisted_verify`, enabling deep multi-file investigation instead of 14KB snippet guessing.
- **Phase 2 — Persistent Project Memory (`ProjectMemoryStore`)**:
  - Persists `site_knowledge.json` (discovered routes, high-risk endpoints, login hints) and `episodic_cases.jsonl` (defects, fix outcomes, suppressed guardrails) with lexical + vector hybrid recall across `run`, `fix`, and `/workbench`.
- **Phase 3 — Dynamic Specialist Handoff & Human-in-the-Loop**:
  - Added `AgentSwarmCoordinator` (`handoff_to_security_agent`, `handoff_to_repo_investigator`, `handoff_to_reproducer`, `request_human_intervention`).
  - Added `waiting_human` pause/resume cards in `/workbench` and `POST /api/workbench/jobs/:jobId/resume` (with `readOnly` HTTP 403 guard) for CAPTCHA / human checkpoints.

## [v3.0.0] — Full-Site Route Crawler & One-Click Test-Fix-Reverify Loop
- Added `discoverRoutes()` in `WebPlaywrightDriver` + `CoverageLedger` route coverage queue and dynamic `maxSteps` expansion.
- Added SPA hash-router pre-login (`sessionStorage` + `storageState` restoration), nearby label inference, Chinese UI suffix stripping, modal close fallbacks, and DeepSeek fallback for unreachable upstream vision endpoints.
- Added View 2 **Full-Site Page Coverage Checklist** (`全站页面覆盖清单`) and one-click L1 → L2/L3 → Re-Verify flow in `/workbench`.

## [v2.3.0] — Full Persona Timeline Telemetry & Web Defect Self-Healing Panel
- Upgraded `PersonaAgentRunner`, CLI, and `/workbench` to record `fastThought`, `expected`, `outcome`, `slowCritique`, `consoleErrors`, `networkAlerts`, and `abortedReason`.
- Added `POST /api/workbench/runs/:runId/fix` and `DefectFixPanel` in View 3 to trigger L2/L3 self-healing inline from defect evidence.

## [v2.2.0] — CLI L2/L3 Local Self-Healing Loop (`ai-qa fix`)
- Added `ai-qa fix <repo-dir> [--run <runId>]` with dirty-worktree guard, `ai-qa.yaml` / safe default scope, `FixerRunner`, `ScopeGuard`, atomic per-ticket commits, and optional `--reverify`.

## [v2.1.0] — Interactive Web Workbench (`/workbench`)
- Added zero-login `/workbench` in `@ai-qa/report-web` with live execution log streaming and HTTP 403 read-only protection.

## [v2.0.0] — Multimodal Vision Critic & S4 Independent Judge
- Added true screenshot auditing (`image_base64`) in `CriticAnalyzer` and `S4 Independent Judge` with hybrid DeepSeek + Vision routing and safe text fallback.

## [v1.1.0] — `@ai-qa/cli` Standalone Runner
- Added `ai-qa doctor`, `ai-qa init`, `ai-qa run`, `ai-qa list`, and `ai-qa report` for zero-Docker local execution.

## [v1.0.0] — Initial Enterprise Platform Release
- Released core 16-workspace monorepo: 5 personas, Web/H5/API drivers, S1–S7 denoise pipeline, `ScopeGuard` L2/L3 fixer, PostgreSQL + `model-gateway` + `janitor-daemon`, 4-view `report-web`, and 12-gate golden benchmarks.
