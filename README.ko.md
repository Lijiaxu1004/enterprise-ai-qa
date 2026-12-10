<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**엔터프라이즈 자율 페르소나 테스트 및 자가 치유 엔지니어링 플랫폼 (V4.0)**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | **한국어** | [Español](./README.es.md) | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-5분-빠른-시작)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[빠른 시작](#-5분-빠른-시작) · [시스템 아키텍처](#%EF%B8%8F-시스템-아키텍처) · [비교표](#-왜-enterprise-ai-qa인가) · [GitOps 명령어](#-github-gitops-프로토콜) · [설계 명세서](./docs/README.md)

</div>

---

## 🚀 V2.0 – V4.0 주요 진화 및 최적화

| 버전 | 주요 추가 및 개선 사항 |
| :--- | :--- |
| **V4.0** | **자율 Agent 아키텍처**: `ReActAgentLoop` & `ToolRegistry`(L1/L2/L3 물리적 도구 권한 격리), 코드 탐색형 `ReActCodingAgentAdapter`, 영구 프로젝트 메모리 `ProjectMemoryStore`, `AgentSwarmCoordinator` 동적 핸드오프 및 `/workbench` `waiting_human` 일시 중지/재개 지원. |
| **V3.0** | **전체 사이트 크롤러 및 원클릭 루프**: `discoverRoutes` 자동 경로 탐색, SPA `sessionStorage` 로그인 통과, 모호한 로케이터 개선 및 View 2 페이지 커버리지 체크리스트 추가. |
| **V2.x** | **멀티모달 비전 감사·CLI 자가 치유·웹 워크벤치**: 실제 스크린샷 기반 Critic/Judge(`v2.0`), 무로그인 `/workbench`(`v2.1`), `ai-qa fix` CLI(`v2.2`), View 3 인라인 자가 치유 패널(`v2.3`). |

전체 변경 내역은 [CHANGELOG.md](./CHANGELOG.md)를 참조하세요.

---

## 💡 소개

**Enterprise AI QA**는 **PC Web, 모바일 H5, 백엔드 API** 전 영역을 아우르는 셀프 호스팅 **자율 QA 및 자가 치유(Self-Healing) 엔지니어링 플랫폼**입니다.

UI 변경마다 쉽게 깨지는 기존 E2E 스크립트나 소스 코드를 엿보며 오탐(False Positive)을 양산하는 단순 AI 데모와 달리, 본 플랫폼은 **물리적 격리, 7단계 결정론적 노이즈 제거, 가드된 코드 수정, 네이티브 GitOps**를 프로덕션 수준으로 구현했습니다.

- **소스 비공개 블랙박스 탐색**: `Tester-Bot`은 소스 코드가 전혀 마운트되지 않은 샌드박스에서 5가지 실제 사용자 페르소나(성격 급한 모바일 사용자, 초보자, 까다로운 PM, 경계값 이상 테스터, 권한 상승 점검자)로 자율 탐색합니다. 모든 동작 전에 예상 결과 `expect`를 선언하고 스크린샷, Trace, HAR, 콘솔 에러, DOM 기하 가림, 읽기 전용 DB 프로브로 객관적 증거를 수집합니다.
- **S1–S7 7단계 노이즈 제거 파이프라인**: 모든 후보 결함은 **S1 증거 게이트 → S2 가드레일 필터 → S3 객관적 신호 검증 → S4 타 벤더 독립 심사관(무근거 상향 금지 잠금) → S5 2회 결정론적 재현 → S6 핑거프린트 및 시맨틱 클러스터링 → S7 라운드 추적 및 출시 준비도 점수**를 통과해야 합니다.
- **단계적 자율화 (L1 → L2 → L3)**: 팀 성숙도에 맞춰 **L1**(블라인드 테스트 + 리포트/이슈), **L2**(읽기 전용 크로스 리포 근본 원인 진단), **L3**(Ralph Loop 자동 수정 + `ScopeGuard` 경계 차단 + 제로 토큰 회귀 방지 + Draft PR)를 선택적으로 활성화할 수 있습니다.
- **Heavy GitHub · Light Web**: PR 라벨(`ai-qa:L1/L2/L3`)과 `/ai-qa` 슬래시 명령으로 전체 파이프라인을 제어하며, 로그인 불필요·읽기 전용(`:ro`) **4-뷰 검수 리포트 뷰어**에서 타임라인 재생과 Before/After 슬라이더 비교를 제공합니다.

---

## 🆚 왜 Enterprise AI QA인가?

| 항목 | 기존 E2E 스크립트 | 일반 AI 테스트 데모 | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **유지보수성** | UI 변경 시 셀렉터 대거 실패 | 프롬프트 흔들림·무한 루프 | 듀얼 로케이터 + 앵커 캐시 + 3분류 실패 귀속(제품/드라이버/환경) |
| **오탐 제어** | 수동 어서션 의존 | 주관적 불만·환각 P0 남발 | **S1–S7 노이즈 제거** + 독립 심사관 상향 잠금 + 2회 재현 |
| **부정 방지 및 보안** | 자동 수정 없음 | 테스트 삭제로 억지 통과 위험 | **외부 차단 샌드박스** + 정제된 `FixTicket` + 6규칙 `ScopeGuard` |
| **회귀 방지** | 수동 회귀 테스트 작성 | 매 라운드 토큰 재소모 | **제로 토큰** Playwright/API 회귀 스크립트를 플랫폼 측에서 위변조 방지 관리 |
| **LLM 라우팅 및 비용** | 모델 비용 없음 | API 키 노출·예산 초과 | 5티어 `model-gateway` (**DeepSeek** / Claude / Gemini / OpenAI) + **HTTP 402 예산 차단** |
| **전달 방식** | 무거운 별도 QA 포털 | CLI 일회성 로그 | **GitOps 네이티브**(라벨 / 명령어 / Draft PR) + **4-뷰 읽기 전용 웹** |

---

## 🏗️ 시스템 아키텍처

```mermaid
flowchart LR
    subgraph GH["GitHub 리포지토리 (GitOps 제어 영역)"]
        PR["PR Label (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(외부 인바운드 포트 불필요)"]
    end

    subgraph PLAT["셀프 호스팅 플랫폼 (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>상태 머신 · 우선순위 큐 · 85% 디스크 가드"]
        PG[("PostgreSQL 16<br/>장애 자동 복구")]
        MEM[("ProjectMemoryStore<br/>.ai-qa/memory/*.json")]
        GW["model-gateway<br/>임시 토큰 · 멀티 LLM 장애 조치 · 402 차단"]
        JAN["janitor-daemon<br/>고아 컨테이너 및 만료 산출물 정리"]
        WEB["report-web (/workbench + :ro)<br/>사이트 커버리지 · 4-뷰 검수 리포트"]
    end

    subgraph SANDBOX["실행별 격리 샌드박스 (internal: true 외부 차단)"]
        TESTER["자율 탐색 에이전트 (소스 비공개)<br/>GoalStack · 커버리지 추적 · 다중 역할 인증 · 5 페르소나"]
        DENOISE["S1–S7 노이즈 제거<br/>비전 심사관 + 2x 재현"]
        FIXER["V4.0 ReAct 자가 치유 에이전트<br/>FixerToolset + ScopeGuard + 제로 토큰 회귀"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER <-->|"실행 간 지속 메모리"| MEM
    FIXER <-->|"수정 이력 재사용"| MEM
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"산출물 저장"| WEB
    JAN -.->|"주기적 정리"| SANDBOX
    ORCH -->|"PR 요약 / CheckRun / 크로스 리포 Issue / Draft PR"| PR
```

---

## ✨ 6대 핵심 엔지니어링 강점

1. **🎭 자율 목표 기반 탐색 및 듀얼 시스템 테스트 (`@ai-qa/persona-engine`, `@ai-qa/drivers`)**: 5개 표준 페르소나([`configs/personas/`](./configs/personas))와 함께 V4.0 `GoalStack`, `SiteCoverageTracker` 라우트 자동 발견, `AuthContext` 다중 역할 로그인 관통, H5 DOM 검사 및 OpenAPI·IDOR 스캔을 지원합니다.
2. **🧪 S1–S7 노이즈 제거 및 자가 보정 (`@ai-qa/denoise-pipeline`)**: PR에서 `/ai-qa ignore #BUG-xx --reason="..."` 댓글을 달면 `.ai-qa/guardrails.md`에 자동 커밋되어 반복 오탐을 영구 억제합니다.
3. **🛡️ V4.0 ReAct 자가 치유, 지속 메모리 및 무회귀 (`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`)**: `FixerToolset` 멀티 턴 자율 수정과 `ProjectMemoryStore`(`.ai-qa/memory/*.json`)를 결합. `ScopeGuard` 6대 규칙으로 경계를 차단하며 Draft PR은 **`main`을 절대 건드리지 않습니다**.
4. **⚡ 고가용성 멀티 LLM 게이트웨이 및 실사 비전 감사 (`@ai-qa/model-gateway`)**: `DEEPSEEK_API_KEY` 하나로 구동되며 `RESILIENT_PROVIDER_FALLBACK_ORDER` 자동 페일오버를 지원하고, `VISION_API_KEY` / Claude / Gemini 연동 시 실제 스크린샷 기반 비전 감사와 HTTP 402 예산 차단을 수행합니다.
5. **📊 인터랙티브 워크벤치 (`/workbench`) 및 4-뷰 리포트 (`@ai-qa/report-web`)**: 로그인 없이 URL/인증 역할을 설정하고 실시간 AI 사고 로그, 사이트 커버리지 매트릭스, 중단 원인 진단을 확인하며 4-뷰 검수 리포트로 즉시 이동합니다.
6. **🏆 골든 벤치마크 및 12개 V1.0 졸업 게이트 (`@ai-qa/benchmark-evaluator`)**: 2종의 합성 타겟(결함 16개 + 오탐 함정 6개 + 수정 안전 함정 4개)과 오프라인 평가기를 내장합니다.

---

## 🚀 5분 빠른 시작

### 방법 1: Docker Compose 프로덕션 배포 (GHCR 이미지)

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# deploy/.env에 DEEPSEEK_API_KEY(또는 Claude/Gemini/OpenAI 키)와 랜덤 시크릿 입력
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **리포트 뷰어**: `http://localhost:8080` ｜ 🩺 **헬스 체크**: `http://localhost:4200/health`

### 방법 2: 로컬 풀스택 빌드 및 V4.0 전체 검증 (Docker 불필요)

```bash
npm install
npm run qa:v1-verify
```

**15개 워크스페이스 빌드**, **TypeScript Strict 타입 체크**, **22개 스위트 / 74개 테스트**(실제 Headless Chrome, 로컬 Git 샌드박스, GitOps, 6회 졸업 게이트 포함), **7개 JSON Schema 내보내기**를 한 번에 검증합니다.

---

## 🐙 GitHub GitOps 프로토콜

| 트리거 | 예시 | 플랫폼 동작 |
| :--- | :--- | :--- |
| **PR 라벨** | `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` 추가 | 격리 샌드박스 실행 및 PR 요약·CheckRun 업데이트 |
| **수동 실행** | `/ai-qa run --mode=L2 --personas=mobile,pm` | 쓰기 권한 검증 후 지정 모드·페르소나로 실행 |
| **오탐 학습** | `/ai-qa ignore #BUG-02 --reason="정책 의도"` | PR 브랜치의 `.ai-qa/guardrails.md`에 자동 커밋 |
| **중단 후 재개** | `/ai-qa resume --hint="상태 전이 확인"` | 개발자 힌트를 주입해 `Suspended` 작업 재개 |
| **신규 커밋** | PR `synchronize` 이벤트 | 이전 실행을 `Superseded` 처리하고 최신 SHA로 재실행 |
| **긴급 중지** | `/ai-qa stop` | 활성 실행을 즉시 중단하고 컨테이너 회수 |

---

## 📚 문서 및 라이선스

상세 아키텍처 명세는 [`docs/README.md`](./docs/README.md) 및 [프로덕션 배포 가이드](./docs/06-production-deployment-and-shadow-calibration.md)를 참고하세요.

이슈와 PR 기여를 환영합니다. 프로젝트가 도움이 되셨다면 우측 상단 **⭐ Star**를 눌러 응원해 주세요! [MIT License](./LICENSE)로 배포됩니다.
