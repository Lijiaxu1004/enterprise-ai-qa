<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**エンタープライズ向け AI 自律ペルソナテスト＆自己修復プラットフォーム（V1.0）**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | **日本語** | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5-分クイックスタート)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[クイックスタート](#-5-分クイックスタート) · [アーキテクチャ](#%EF%B8%8F-システムアーキテクチャ) · [比較表](#-なぜ-enterprise-ai-qa-なのか) · [GitOps コマンド](#-github-gitops-プロトコル) · [設計仕様書](./docs/README.md)

</div>

---

## 🚀 V2.0 – V4.0 主な進化と新機能

| バージョン | 主な追加・改善内容 |
| :--- | :--- |
| **V4.0** | **自律 Agent アーキテクチャ**：`ReActAgentLoop` & `ToolRegistry`（L1/L2/L3 物理ツール権限分離）、コード調査型 `ReActCodingAgentAdapter`、永続プロジェクト記憶 `ProjectMemoryStore`、`AgentSwarmCoordinator` 専門家ハンドオフ、`/workbench` の `waiting_human` 一時停止・再開に対応。 |
| **V3.0** | **全サイト自動巡回＆ワンクリック閉ループ**：`discoverRoutes` 自動ルート発見、SPA `sessionStorage` ログイン透過、曖昧ロケータ改善、View 2 ページカバレッジ一覧を追加。 |
| **V2.x** | **マルチモーダル視覚監査・CLI自己修復・Webワークベンチ**：画像ベース Critic/Judge（`v2.0`）、ログイン不要 `/workbench`（`v2.1`）、`ai-qa fix` CLI（`v2.2`）、View 3 インライン修復パネル（`v2.3`）。 |

詳細は [CHANGELOG.md](./CHANGELOG.md) をご覧ください。

---

## 💡 概要

**Enterprise AI QA** は、**PC Web・モバイル H5・バックエンド API** の全スタックを対象とした、セルフホスト型の **自律 QA ＆ 自己修復エンジニアリングプラットフォーム** です。

壊れやすい E2E 録画スクリプトや、ソースコードを覗き見して誤検知を量産する簡易 AI デモとは異なり、**物理的隔離・7 段階の決定論的ノイズ除去・ガード付き自動修復・ネイティブ GitOps** を本番品質で実装しています。

- **ソースコード非参照のブラックボックステスト**：`Tester-Bot` はソースを一切マウントしないサンドボックス内で 5 種類のリアルなユーザーペルソナ（せっかちなモバイルユーザー、初心者、厳しい PM、境界値異常テスター、権限昇格検証者）として自律探索します。行動前に必ず期待値 `expect` を宣言し、スクリーンショット、Playwright Trace、HAR、コンソールエラー、DOM 幾何遮蔽、読み取り専用 DB プローブで証拠を収集します。
- **S1–S7 の 7 段階ノイズ除去パイプライン**：すべての検知候補は **S1 証拠ゲート → S2 ガードレール除外 → S3 客観シグナル検証 → S4 異ベンダー独立ジャッジ（コードレベル昇格禁止ロック付き）→ S5 2 回決定論的リプレイ → S6 フィンガープリント＆意味クラスタリング → S7 ラウンド横断追跡＆リリース準備度スコア** を通過します。
- **段階的自律レベル（L1 → L2 → L3）**：チームの成熟度に応じて **L1**（ブラインドテスト＋レポート/Issue）、**L2**（読み取り専用クロスリポ根本原因特定）、**L3**（Ralph Loop 自動修復＋`ScopeGuard` 保護＋ゼロトークン回帰テスト＋Draft PR）を選択可能。
- **Heavy GitHub · Light Web**：PR ラベル（`ai-qa:L1/L2/L3`）と `/ai-qa` スラッシュコマンドですべて完結。ログイン不要・読み取り専用（`:ro`）の **4 ビュー検収レポートサイト** でタイムライン再生や Before/After スライダー比較を行えます。

---

## 🆚 なぜ Enterprise AI QA なのか？

| 観点 | 従来の E2E スクリプト | 一般的な AI テストデモ | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **保守性** | UI 変更ごとにロケータ崩壊 | プロンプト揺らぎ・無限ループ | デュアルロケータ＋アンカーキャッシュ＋3 分類障害帰属（製品/ドライバ/環境） |
| **誤検知抑制** | 手動アサーション依存 | 主観的ノイズや幻覚 P0 | **S1–S7 ノイズ除去**＋独立ジャッジ昇格ロック＋2 回決定論的リプレイ |
| **不正防止と安全性** | 修復ループなし | テスト削除で無理やり合格 | **外部通信遮断サンドボックス**＋情報遮断 `FixTicket`＋6 ルール `ScopeGuard` |
| **デグレ防止** | 手動で回帰テスト追加 | 毎ラウンド大量トークン消費 | **ゼロトークン** Playwright/API 回帰スクリプトをプラットフォーム側で改ざん防止管理 |
| **モデルとコスト** | モデル課金なし | API キー直書き・予算超過 | 5 段階 `model-gateway`（**DeepSeek** / Claude / Gemini / OpenAI 対応）＋ **HTTP 402 予算遮断** |
| **運用フロー** | 重厚な専用管理画面 | CLI 実行して終わり | **GitOps ネイティブ**（ラベル / コマンド / Draft PR）＋ **4 ビュー読み取り専用 Web** |

---

## 🏗️ システムアーキテクチャ

```mermaid
flowchart LR
    subgraph GH["GitHub リポジトリ (GitOps 制御面)"]
        PR["PR Label (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(外部公開ポート不要)"]
    end

    subgraph PLAT["セルフホスト常駐基盤 (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>状態機械 · 優先キュー · 85% ディスク保護"]
        PG[("PostgreSQL 16<br/>障害自動復旧")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>一時トークン · マルチLLMフェイルオーバー · 402 遮断"]
        JAN["janitor-daemon<br/>孤立コンテナ＆期限切れ自動回収"]
        WEB["report-web (/workbench + :ro)<br/>サイト網羅マトリクス · 4 ビューレポート"]
    end

    subgraph SANDBOX["実行ごとの隔離サンドボックス (internal: true 外部遮断)"]
        TESTER["自律探索エージェント (ソース非公開)<br/>GoalStack · 網羅率追跡 · マルチロール認証 · 5 ペルソナ"]
        DENOISE["S1–S7 ノイズ除去<br/>視覚ジャッジ + 2x リプレイ"]
        FIXER["V4.0 ReAct 自動修復エージェント<br/>FixerToolset + ScopeGuard + ゼロトークン回帰"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"実行横断メモリ"| MEM
    FIXER <-->|"修復履歴の再利用"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"アーティファクト出力"| WEB
    JAN -.->|"定期スイープ"| SANDBOX
    ORCH -->|"PR 要約 / CheckRun / クロスリポ Issue / Draft PR"| PR
```

---

## ✨ 6 つのエンジニアリング特徴

1. **🎭 自律目標駆動探索＆デュアルシステムテスト（`@ai-qa/persona-engine`, `@ai-qa/drivers`）**：5 つの標準ペルソナ（[`configs/personas/`](./configs/personas)）に加え、V4.0 `GoalStack`・`SiteCoverageTracker` ルート自動発見・`AuthContext` マルチロールログイン貫通、H5 実測 DOM 検査・OpenAPI/IDOR 検証に対応。
2. **🧪 S1–S7 ノイズ除去＆自己較正（`@ai-qa/denoise-pipeline`）**：PR で `/ai-qa ignore #BUG-xx --reason="..."` と返信すると `.ai-qa/guardrails.md` へ自動コミットし、次回以降の誤報を抑制します。
3. **🛡️ V4.0 ReAct 自動修復・永続メモリ＆ゼロデグレ（`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`）**：`FixerToolset` による自律マルチラウンド修復と `ProjectMemoryStore`（`.ai-qa/memory/*.json`）を統合。`ScopeGuard` 6 ルールで越境を遮断し、Draft PR は常に元のフィーチャーブランチ向けで **`main` には絶対触れず**。
4. **⚡ 耐障害マルチ LLM ゲートウェイ＆真視覚マルチモーダル監査（`@ai-qa/model-gateway`）**：`DEEPSEEK_API_KEY` 1 本から即稼働し `RESILIENT_PROVIDER_FALLBACK_ORDER` で自動フェイルオーバー。`VISION_API_KEY` / Claude / Gemini で実画面スクリーンショット監査と HTTP 402 予算制御を有効化。
5. **📊 対話型ワークベンチ（`/workbench`）＆ 4 ビューレポート（`@ai-qa/report-web`）**：ログイン不要で URL・認証ロールを設定し、リアルタイム思考ログ・サイト網羅マトリクス・中断診断を確認しながら 4 ビュー検収レポートへ遷移可能。
6. **🏆 ゴールデンベンチマーク＆12 卒業ゲート（`@ai-qa/benchmark-evaluator`）**：合成ターゲット 2 種（16 欠陥＋6 誤検知トラップ＋4 修復安全トラップ）とオフライン評価器を内蔵。

---

## 🚀 5 分クイックスタート

### 方法 1：Docker Compose で本番構成を起動（GHCR イメージ）

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# deploy/.env に DEEPSEEK_API_KEY（または Claude/Gemini/OpenAI キー）とランダム秘密鍵を設定
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **レポートビューア**：`http://localhost:8080` ｜ 🩺 **ヘルスチェック**：`http://localhost:4200/health`

### 方法 2：ローカルでフル検証を実行（Docker 不要）

```bash
npm install
npm run qa:v1-verify
```

**全 15 ワークスペースのビルド**、**TypeScript Strict 型チェック**、**22 スイート / 74 テスト**（実 Headless Chrome・Git サンドボックス・GitOps・6 ラウンド卒業ゲート含む）、**7 つの JSON Schema 出力** を一括検証します。

---

## 🐙 GitHub GitOps プロトコル

| トリガー | 例 | プラットフォーム動作 |
| :--- | :--- | :--- |
| **PR ラベル** | `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` を付与 | 隔離サンドボックスで実行し PR 要約と CheckRun を更新 |
| **手動実行** | `/ai-qa run --mode=L2 --personas=mobile,pm` | 書き込み権限を検証後、指定モード・ペルソナで起動 |
| **誤検知の学習** | `/ai-qa ignore #BUG-02 --reason="仕様通り"` | PR ブランチの `.ai-qa/guardrails.md` に自動コミット |
| **停止後の再開** | `/ai-qa resume --hint="状態遷移を確認"` | `Suspended` 状態から開発者のヒント付きで再開 |
| **新規コミット** | PR `synchronize` イベント | 旧実行を `Superseded` としてキャンセルし最新 SHA で再実行 |
| **緊急停止** | `/ai-qa stop` | 実行中のタスクを即時停止しコンテナを回収 |

---

## 📚 ドキュメント＆ライセンス

詳細な設計仕様は [`docs/README.md`](./docs/README.md) および [本番デプロイ＆シャドー較正ガイド](./docs/06-production-deployment-and-shadow-calibration.md) をご覧ください。

Issue や PR の貢献を歓迎します。プロジェクトが役に立ちましたら、右上の **⭐ Star** で応援していただけると嬉しいです！ [MIT License](./LICENSE) のもと公開しています。
