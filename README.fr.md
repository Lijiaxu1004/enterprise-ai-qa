<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**Plateforme d'Assurance Qualité Autonome par Personas IA & Auto-Réparation (V4.0)**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | **Français** | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-démarrage-rapide-en-5-minutes)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[Démarrage Rapide](#-démarrage-rapide-en-5-minutes) · [Architecture](#%EF%B8%8F-architecture-du-système) · [Comparatif](#-pourquoi-enterprise-ai-qa-) · [Protocole GitOps](#-protocole-github-gitops) · [Spécifications](./docs/README.md)

</div>

---

## 🚀 Nouveautés (V2.0 – V4.0)

| Version | Principales évolutions |
| :--- | :--- |
| **V4.0** | **Architecture Agent Autonome** : `ReActAgentLoop` + `ToolRegistry` (isolation L1/L2/L3), `ReActCodingAgentAdapter` d'investigation multi-fichiers, mémoire persistante `ProjectMemoryStore`, handoffs `AgentSwarmCoordinator` et reprise humaine `waiting_human` dans `/workbench`. |
| **V3.0** | **Exploration multi-pages & boucle en un clic** : découverte `discoverRoutes`, connexion SPA `sessionStorage`, sélecteurs tolérants et liste de couverture dans la Vue 2. |
| **V2.x** | **Vision multimodale, CLI `fix` & Workbench Web** : audit visuel Critic/Judge (`v2.0`), console `/workbench` sans connexion (`v2.1`), `ai-qa fix` (`v2.2`) et panneau d'auto-réparation dans la Vue 3 (`v2.3`). |

Voir [CHANGELOG.md](./CHANGELOG.md) pour l'historique complet.

---

## 💡 Présentation

**Enterprise AI QA** est une plateforme **auto-hébergée de tests autonomes et d'auto-réparation** conçue pour les équipes d'ingénierie sur **Web PC, Mobile H5 et APIs Backend**.

Contrairement aux scripts E2E fragiles ou aux prototypes IA qui consultent le code source et inondent les Pull Requests de faux positifs, cette plateforme industrialise l'**isolation physique, le débruitage déterministe en 7 étapes, la réparation encadrée et le GitOps natif** :

- **Exploration Boîte Noire Sans Triche** : `Tester-Bot` opère dans un bac à sable sans accès au code source en incarnant 5 personas réalistes (utilisateur mobile impatient, débutant, PM exigeant, testeur de limites malveillant, auditeur de privilèges). Chaque action formule un `expect` préalable et recueille des preuves vérifiables (captures, Playwright Trace, HAR, erreurs console, géométrie DOM et sondes BDD en lecture seule).
- **Pipeline de Débruitage en 7 Étapes (S1–S7)** : Chaque anomalie passe par **S1 Porte de Preuves → S2 Filtre Guardrails → S3 Signaux Objectifs → S4 Juge Indépendant Multi-Fournisseurs (verrou anti-escalade) → S5 Rejeu Déterministe 2x → S6 Regroupement par Empreinte & Sémantique → S7 Score de Maturité Commerciale**.
- **Autonomie Progressive (L1 → L2 → L3)** : Choisissez votre niveau — **L1** (tests aveugles + rapport/Issues), **L2** (diagnostic de cause racine inter-dépôts en lecture seule) ou **L3** (réparation autonome Ralph Loop + `ScopeGuard` + régression zéro-token + Draft PR).
- **GitHub Fort · Web Léger** : Tout se pilote via les labels PR (`ai-qa:L1/L2/L3`) et les commandes `/ai-qa`, accompagné d'un **Portail de Rapport 4 Vues** en lecture seule (`:ro`) sans authentification pour rejouer les timelines et comparer les captures Avant/Après.

---

## 🆚 Pourquoi Enterprise AI QA ?

| Critère | Scripts E2E Classiques | Démos IA Naïves | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **Maintenance** | Sélecteurs cassés à chaque refonte UI | Prompts instables et boucles | Double sélecteur + cache d'ancres + attribution en 3 classes |
| **Faux Positifs** | Assertions manuelles uniquement | P0 hallucinés et bruit subjectif | **Pipeline S1–S7** + Juge Indépendant + rejeu 2x |
| **Sécurité & Anti-Triche** | Pas de boucle de correction | Risque de supprimer des tests | **Sandbox sans sortie réseau** + `FixTicket` filtré + `ScopeGuard` (6 règles) |
| **Anti-Régression** | Écrit à la main | Consomme des tokens à chaque tour | Scripts Playwright/API **zéro-token** gérés côté plateforme |
| **LLM & Budget** | N/A | Clés exposées et coûts incontrôlés | `model-gateway` 5 niveaux (**DeepSeek** / Claude / Gemini / OpenAI) + **coupe-circuit HTTP 402** |
| **Intégration** | Portail QA lourd | Logs CLI éphémères | **GitOps Natif** (labels, commandes, Draft PR) + **Web Lecture Seule** |

---

## 🏗️ Architecture du Système

```mermaid
flowchart LR
    subgraph GH["Dépôt GitHub (Plan de Contrôle GitOps)"]
        PR["Labels PR (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(Aucun port public entrant)"]
    end

    subgraph PLAT["Plateforme Auto-Hébergée (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>Machine à états · File prioritaire · Garde disque 85%"]
        PG[("PostgreSQL 16<br/>Reprise après panne")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>Tokens éphémères · Repli Multi-LLM · Coupe 402"]
        JAN["janitor-daemon<br/>Nettoyage conteneurs & rétention"]
        WEB["report-web (/workbench + :ro)<br/>Couverture Site · Visionneuse 4 Vues"]
    end

    subgraph SANDBOX["Sandbox Isolée par Run (internal: true)"]
        TESTER["Explorateur Autonome (Sans Code)<br/>GoalStack · SiteCoverage · Auth Multi-Rôle · 5 Personas"]
        DENOISE["Pipeline S1–S7<br/>Juge Visuel + Replay 2x"]
        FIXER["Agent Fixer ReAct V4.0<br/>FixerToolset + ScopeGuard + Régression Zéro-Token"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"Mémoire Persistante"| MEM
    FIXER <-->|"Historique Correctifs"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"Artefacts"| WEB
    JAN -.->|"Nettoyage"| SANDBOX
    ORCH -->|"Résumé PR / CheckRun / Issue Cross-Repo / Draft PR"| PR
```

---

## ✨ Six Piliers Techniques

1. **🎭 Exploration Autonome & Système Dual (`@ai-qa/persona-engine`, `@ai-qa/drivers`)** : 5 personas intégrés ([`configs/personas/`](./configs/personas)) enrichis en V4.0 avec `GoalStack`, découverte de routes `SiteCoverageTracker`, authentification multi-rôle `AuthContext`, inspection H5 et audit OpenAPI/IDOR.
2. **🧪 Débruitage S1–S7 & Auto-Calibration (`@ai-qa/denoise-pipeline`)** : Répondre `/ai-qa ignore #BUG-xx --reason="..."` inscrit automatiquement la règle dans `.ai-qa/guardrails.md` sur la branche du PR.
3. **🛡️ Agent Fixer ReAct V4.0, Mémoire Persistante & Zéro-Régression (`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`)** : Boucle autonome `FixerToolset` + mémoire `ProjectMemoryStore` (`.ai-qa/memory/*.json`). Les 6 règles `ScopeGuard` protègent les dépôts et les Draft PR ne touchent **jamais `main`**.
4. **⚡ Passerelle Multi-LLM Résiliente & Vision Multimodale (`@ai-qa/model-gateway`)** : Opérationnel avec `DEEPSEEK_API_KEY` et bascule automatique (`RESILIENT_PROVIDER_FALLBACK_ORDER`), ou couplé à `VISION_API_KEY` / Claude / Gemini pour l'audit visuel réel et la coupure budgétaire HTTP 402.
5. **📊 Workbench Interactif (`/workbench`) & Visionneuse 4 Vues (`@ai-qa/report-web`)** : Sans login, avec matrice de couverture en direct, diagnostic d'interruption, curseur Avant/Après et protection lecture seule `:ro`.
6. **🏆 Benchmark de Référence & 12 Portes de Graduation (`@ai-qa/benchmark-evaluator`)** : Deux cibles synthétiques (16 défauts + 6 pièges à faux positifs + 4 pièges de réparation) avec évaluateur hors-ligne.

---

## 🚀 Démarrage Rapide en 5 Minutes

### Option 1 : Déploiement Docker Compose (Images GHCR)

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# Renseignez DEEPSEEK_API_KEY (ou Claude/Gemini/OpenAI) et vos secrets aléatoires dans deploy/.env
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **Portail de Rapport** : `http://localhost:8080` ｜ 🩺 **Santé Orchestrateur** : `http://localhost:4200/health`

### Option 2 : Build Local & Vérification V4.0 Complète (Sans Docker)

```bash
npm install
npm run qa:v1-verify
```

Exécute la compilation des **15 workspaces**, le contrôle strict TypeScript, **22 suites / 74 tests** (Chrome Headless réel, sandbox Git locale, GitOps et porte de graduation sur 6 cycles) et l'export de **7 JSON Schemas**.

---

## 🐙 Protocole GitHub GitOps

| Déclencheur | Exemple | Action de la Plateforme |
| :--- | :--- | :--- |
| **Label PR** | Ajouter `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | Lance la sandbox isolée et met à jour le résumé PR & CheckRun |
| **Lancement Manuel** | `/ai-qa run --mode=L2 --personas=mobile,pm` | Vérifie les droits d'écriture et exécute le mode/personas ciblés |
| **Ignorer un Faux Positif** | `/ai-qa ignore #BUG-02 --reason="Conformité"` | Ajoute la règle dans `.ai-qa/guardrails.md` sur la branche PR |
| **Reprise Après Pause** | `/ai-qa resume --hint="Vérifier les états"` | Reprend une exécution `Suspended` avec les indications développeur |
| **Nouveau Commit** | Événement PR `synchronize` | Annule le run obsolète (`Superseded`) et relance sur le nouveau SHA |
| **Arrêt d'Urgence** | `/ai-qa stop` | Interrompt le run actif et libère les conteneurs |

---

## 📚 Documentation & Licence

Retrouvez l'ensemble des spécifications dans [`docs/README.md`](./docs/README.md) et le [Guide de Déploiement en Production](./docs/06-production-deployment-and-shadow-calibration.md).

Les Issues et PR sont les bienvenus ! Si ce projet vous est utile, pensez à ajouter une **⭐ Star**. Distribué sous licence [MIT](./LICENSE).
