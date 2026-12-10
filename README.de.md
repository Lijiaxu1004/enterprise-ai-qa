<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**Autonome KI-Persona-Test- & Self-Healing-Engineering-Plattform für Unternehmen (V4.0)**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md) | **Deutsch**

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5-minuten-schnellstart)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[Schnellstart](#-5-minuten-schnellstart) · [Architektur](#%EF%B8%8F-systemarchitektur) · [Vergleich](#-warum-enterprise-ai-qa) · [GitOps-Protokoll](#-github-gitops-protokoll) · [Spezifikationen](./docs/README.md)

</div>

---

## 🚀 Neuheiten (V2.0 – V4.0)

| Version | Wichtigste Erweiterungen |
| :--- | :--- |
| **V4.0** | **Autonome Agent-Architektur**: `ReActAgentLoop` + `ToolRegistry` (L1/L2/L3-Tool-Isolation), `ReActCodingAgentAdapter` für tiefe Code-Analyse, persistentes `ProjectMemoryStore`, dynamische `AgentSwarmCoordinator`-Handoffs und `waiting_human` Pause/Resume in `/workbench`. |
| **V3.0** | **Vollständiger Site-Crawler & 1-Klick-Loop**: `discoverRoutes`-Erkennung, SPA-`sessionStorage`-Login, fehlertolerante Selektoren und Seitenabdeckungsliste in Ansicht 2. |
| **V2.x** | **Multimodale Vision, CLI-`fix` & Web-Workbench**: Screenshot-Audit (`v2.0`), `/workbench`-Konsole (`v2.1`), `ai-qa fix` (`v2.2`) und Self-Healing-Panel in Ansicht 3 (`v2.3`). |

Vollständige Versionshistorie siehe [CHANGELOG.md](./CHANGELOG.md).

---

## 💡 Überblick

**Enterprise AI QA** ist eine selbst gehostete **Plattform für autonomes QA-Testing und automatische Fehlerbehebung (Self-Healing)** für **PC-Web, Mobile H5 und Backend-APIs**.

Im Gegensatz zu anfälligen E2E-Skripten oder naiven KI-Demos, die Quellcode einsehen und Pull Requests mit Fehlalarmen überfluten, bietet diese Plattform produktionsreife **physische Isolation, 7-stufige Rauschunterdrückung, geschützte Code-Reparatur und natives GitOps**:

- **Echtes Black-Box-Testing ohne Quellcode**: `Tester-Bot` läuft in einer isolierten Sandbox ohne Quellcode-Zugriff und schlüpft in 5 realistische Nutzer-Personas (ungeduldiger Mobilnutzer, Einsteiger, kritischer PM, Grenzwerte-Tester, Berechtigungsprüfer). Vor jeder Aktion wird eine Erwartung (`expect`) formuliert und mit Screenshots, Playwright Trace, HAR, Konsolenfehlern, DOM-Geometrie und schreibgeschützten DB-Probes belegt.
- **7-stufige Denoise-Pipeline (S1–S7)**: Jeder Befund durchläuft **S1 Evidenz-Gate → S2 Guardrail-Filter → S3 Objektive Signalprüfung → S4 Anbieterübergreifender Independent Judge (mit Anti-Upgrade-Sperre im Code) → S5 2x Deterministisches Replay → S6 Fingerabdruck- & Semantik-Clustering → S7 Readiness-Score**.
- **Abgestufte Autonomie (L1 → L2 → L3)**: Wählen Sie den passenden Modus — **L1** (Blindtest + Bericht/Issues), **L2** (schreibgeschützte Cross-Repo-Ursachenanalyse) oder **L3** (Ralph-Loop-Reparatur + `ScopeGuard` + Zero-Token-Regressionstests + Draft PR).
- **Heavy GitHub · Light Web**: Steuerung über PR-Labels (`ai-qa:L1/L2/L3`) und `/ai-qa`-Kommandos. Ein anmeldefreier, schreibgeschützter (`:ro`) **4-Ansichten-Abnahmebericht** bietet Timeline-Wiedergabe, Vorher/Nachher-Slider und Regressions-Audits.

---

## 🆚 Warum Enterprise AI QA?

| Kriterium | Klassische E2E-Skripte | Naive KI-Test-Demos | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **Wartung** | Selektoren brechen bei jedem UI-Update | Instabile Prompts & Endlosschleifen | Dual-Locators + Anker-Cache + 3-Wege-Fehlerzuordnung |
| **Fehlalarme** | Nur manuelle Assertions | Halluzinierte P0s & subjektives Rauschen | **S1–S7 Denoise** + Independent Judge + 2x Replay |
| **Sicherheit & Integrität** | Keine Auto-Reparatur | Risiko gelöschter Test-Assertions | **Egress-freie Sandbox** + bereinigtes `FixTicket` + 6-Regel-`ScopeGuard` |
| **Regressionsschutz** | Manuell gepflegt | Verbraucht jede Runde neue Tokens | **Zero-Token**-Playwright/API-Skripte, plattformseitig verwaltet |
| **LLM & Kostenkontrolle** | k. A. | Offene API-Keys & Budget-Risiko | 5-Tier `model-gateway` (**DeepSeek** / Claude / Gemini / OpenAI) + **HTTP-402-Budget-Sperre** |
| **Workflow** | Schweres QA-Portal | Flüchtige CLI-Ausgaben | **Natives GitOps** (Labels, Slash-Commands, Draft PR) + **Read-Only Web** |

---

## 🏗️ Systemarchitektur

```mermaid
flowchart LR
    subgraph GH["GitHub-Repository (GitOps-Steuerebene)"]
        PR["PR-Labels (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(Keine offenen Inbound-Ports)"]
    end

    subgraph PLAT["Self-Hosted Plattform (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>Zustandsmaschine · Prioritätsqueue · 85%-Disk-Guard"]
        PG[("PostgreSQL 16<br/>Crash-Auto-Recovery")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>Run-Tokens · Multi-LLM-Fallback · 402-Sperre"]
        JAN["janitor-daemon<br/>Container- & Artefakt-Bereinigung"]
        WEB["report-web (/workbench + :ro)<br/>Site-Coverage · 4-Ansichten-Report"]
    end

    subgraph SANDBOX["Isolierte Sandbox pro Lauf (internal: true)"]
        TESTER["Autonomer Explorer (Ohne Quellcode)<br/>GoalStack · SiteCoverage · Multi-Rollen-Auth · 5 Personas"]
        DENOISE["S1–S7 Denoise-Pipeline<br/>Vision-Judge + 2x Replay"]
        FIXER["V4.0 ReAct Fixer-Agent<br/>FixerToolset + ScopeGuard + Zero-Token-Regression"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"Persistentes Gedächtnis"| MEM
    FIXER <-->|"Patch-Historie"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"Artefakte"| WEB
    JAN -.->|"Bereinigung"| SANDBOX
    ORCH -->|"PR-Zusammenfassung / CheckRun / Cross-Repo Issue / Draft PR"| PR
```

---

## ✨ Sechs Kernprinzipien

1. **🎭 Autonome Ziel-Exploration & Dual-System-Testing (`@ai-qa/persona-engine`, `@ai-qa/drivers`)**: 5 integrierte Personas ([`configs/personas/`](./configs/personas)), in V4.0 erweitert um `GoalStack`, `SiteCoverageTracker`-Routenerkennung, `AuthContext`-Multi-Rollen-Login, H5-DOM-Geometrieprüfung sowie OpenAPI- & IDOR-Checks.
2. **🧪 S1–S7 Denoise & Selbstkalibrierung (`@ai-qa/denoise-pipeline`)**: Ein `/ai-qa ignore #BUG-xx --reason="..."`-Kommentar committet die Regel automatisch in `.ai-qa/guardrails.md` auf dem PR-Branch.
3. **🛡️ V4.0 ReAct Fixer-Agent, Persistentes Gedächtnis & Zero-Regression (`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`)**: Autonome `FixerToolset`-Schleife + `ProjectMemoryStore` (`.ai-qa/memory/*.json`). 6 `ScopeGuard`-Regeln schützen das Repo, und Draft PRs berühren **niemals `main`**.
4. **⚡ Ausfallsicheres Multi-LLM Gateway & Echte Vision-Prüfung (`@ai-qa/model-gateway`)**: Sofort einsatzbereit mit `DEEPSEEK_API_KEY` und automatischem Provider-Fallback (`RESILIENT_PROVIDER_FALLBACK_ORDER`); mit `VISION_API_KEY` / Claude / Gemini inklusive echtem Screenshot-Audit und HTTP-402-Budget-Sperre.
5. **📊 Interaktive Workbench (`/workbench`) & 4-Ansichten-Report (`@ai-qa/report-web`)**: Ohne Login, mit Live-Site-Coverage-Matrix, Abbruch-Diagnose, Vorher/Nachher-Slider und schreibgeschütztem `:ro`-Modus.
6. **🏆 Golden Benchmark & 12 V1.0-Graduation-Gates (`@ai-qa/benchmark-evaluator`)**: Zwei synthetische Testziele (16 Defekte + 6 False-Positive-Fallen + 4 Reparatur-Sicherheitsfallen) mit Offline-Evaluator.

---

## 🚀 5-Minuten-Schnellstart

### Option 1: Docker Compose Deployment (GHCR-Images)

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# DEEPSEEK_API_KEY (oder Claude/Gemini/OpenAI) sowie sichere Secrets in deploy/.env eintragen
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **Report Viewer**: `http://localhost:8080` ｜ 🩺 **Health Check**: `http://localhost:4200/health`

### Option 2: Lokaler Build & V4.0-Gesamtprüfung (Ohne Docker)

```bash
npm install
npm run qa:v1-verify
```

Führt den Build aller **15 Workspaces**, strikten TypeScript-Typecheck, **22 Test-Suites / 74 Tests** (inkl. echtem Headless Chrome, lokaler Git-Sandbox, GitOps und 6-Runden-Graduation-Gate) sowie den Export von **7 JSON Schemas** aus.

---

## 🐙 GitHub GitOps-Protokoll

| Auslöser | Beispiel | Plattform-Aktion |
| :--- | :--- | :--- |
| **PR-Label** | `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` setzen | Startet isolierte Sandbox und aktualisiert PR-Kommentar & CheckRun |
| **Manueller Start** | `/ai-qa run --mode=L2 --personas=mobile,pm` | Prüft Schreibrechte und startet gezielten Lauf |
| **Fehlalarm unterdrücken** | `/ai-qa ignore #BUG-02 --reason="Compliance"` | Speichert Regel in `.ai-qa/guardrails.md` auf dem PR-Branch |
| **Fortsetzen nach Pause** | `/ai-qa resume --hint="Zustände prüfen"` | Setzt `Suspended`-Lauf mit Entwicklerhinweis fort |
| **Neuer Commit** | PR-`synchronize`-Event | Bricht alten Lauf (`Superseded`) ab und startet neu auf aktuellem SHA |
| **Not-Stopp** | `/ai-qa stop` | Beendet laufenden Test sofort und räumt Container auf |

---

## 📚 Dokumentation & Lizenz

Alle Architekturspezifikationen finden Sie unter [`docs/README.md`](./docs/README.md) sowie im [Produktions-Deployment-Handbuch](./docs/06-production-deployment-and-shadow-calibration.md).

Issues und Pull Requests sind herzlich willkommen! Wenn Ihnen dieses Projekt hilft, freuen wir uns über einen **⭐ Star**. Lizenziert unter der [MIT-Lizenz](./LICENSE).
