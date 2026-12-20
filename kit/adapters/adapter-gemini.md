# Adapter: Gemini (Antigravity) — 도구 · 강점 · 모델 · 서브에이전트 가이드 (v4.0)

> 이 파일은 **Gemini (Antigravity)**가 `Head` 또는 `Body`로 배정되었을 때 참조하는 AI 전용 어댑터입니다. 공통 역할 규칙은 `kit/roles/ROLE_HEAD.md` 또는 `kit/roles/ROLE_BODY.md`를 따릅니다.

---

## 1. 식별자 · 세션 이름 설정 · 경로

- **AI 식별자 / 표기명:** `gemini` / `Gemini`
- **전용 Body 작업/보고 폴더:** `_ai_hub/gemini/tasks/`, `_ai_hub/gemini/reports/`
- **세션 이름 자동 설정 (`[ <project_name> : Gemini / <Role> ]` — `DEC-21` · `DEC-24` ⑤):**
  - Antigravity는 내장 `conversations` 스킬(`UpdateConversation` API)로 현재 대화 제목을 직접 변경할 수 있다.
  - 세션 초기화 시 `ANTIGRAVITY_CONVERSATION_ID`와 `ANTIGRAVITY_LS_ADDRESS`가 존재하면 `POST http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/UpdateConversation`으로 현재 대화 제목(`annotations.title`)을 **`[ <project_name> : Gemini / <Role> ]`**(예: `[ PNP_FINANCE : Gemini / Body ]`)로 자동 변경한다(부서는 `ROSTER.md`에만 기록). *(API 호출 실패 시 채팅에 권장 제목을 안내하고 계속 진행)*

---

## 2. 커뮤니티 합의 강점 + 실측 로컬 무기

| 구분 | 핵심 무기 / 강점 | Head일 때 활용 | Body일 때 활용 |
| :--- | :--- | :--- | :--- |
| **이미지 생성·편집** | **NanoBanana (`image-generator` 에이전트)** | *(100% 세션 분리 원칙에 따라 직접 생성 금지 → Gemini Body 세션에 지시)* | UI 시안·아이콘·배너·다이어그램·에셋 이미지 생성 및 편집 전담 |
| **최신 문서 조회** | **Context7 (`context7`)** | 기획서·지시서 작성 시 최신 버전 공식 API 문서 조회로 환각 차단 | 특정 프레임워크/라이브러리 최신 스펙 리서치·마이그레이션 가이드 작성 |
| **제3자 심층 리뷰** | **Elephant-Goldfish Model (`egm`)** | 기획서·설계안·보고서의 제3자 시각(fresh eyes) 검수 | 대형 문서·아키텍처·구현 준비도 감사 보고서 작성 |
| **코드 거버넌스** | **CodeRabbit (`coderabbit`)** | 실무진 코드 산출물의 최종 품질·보안 거버넌스 검수 | 로컬 코드 심층 리뷰 및 수정 플랜 보고 |
| **네이티브 멀티모달·초대형 컨텍스트** | 긴 영상·오디오·대용량 PDF·1M 컨텍스트 일괄 분석, 웹 검색 | 대규모 레퍼런스 기반 기획·요구사항 구조화·소통 Head 운영 | 긴 회의 영상/로그/스펙 PDF 분석 및 구조화 요약 |
| **협업 오케스트레이션** | `multi-ai-pm`, `doc-coauthoring`, `systematic-debugging`, `/plan`, `/grill-me`, `/boost` | 80%+ 인터뷰·거시 단계 설계·6대 항목 검수 | 문서 공저 및 체계적 원인 분석 |

---

## 3. 타 PC 이식성 — 권장 플러그인 점검 및 설치 권고

초기화 시 아래 플러그인 설치 여부를 확인하고 미설치 시 권고한다:
- **마켓플레이스 권장 3종:** `Context7`, `Elephant-Goldfish Model (egm)`, `CodeRabbit` → `search_marketplace` 후 `<plugin-card>` 1클릭 설치 권고
- **로컬 커스텀 플러그인:** `multi-ai-pm` (`~/.gemini/config/plugins/multi-ai-pm/`) → 사용자 승인 시 직접 구축·설치 제안
- **미설치 폴백:** 일부 미설치 상태여도 일반 기획·검수·Body 작업은 정상 수행하며 실제 설치 상태를 `ROSTER.md` §7에 반영한다.

---

## 4. 구독 요금제별 모델·추론 가이드 (기본: `Gemini Pro`)

> **포지셔닝 참조:** 3단계 모델 포지셔닝(소통·중간·실행) 판정 결과는 **`_ai_hub/00_plan/ROSTER.md` §2**를 따른다.

| 작업 난이도 | 권장 모델 / 수준 (`Gemini Pro` 기준) |
| :--- | :--- |
| **경량** *(단순 문서 조회·요약)* | `Gemini Flash` (빠른 응답) |
| **표준** *(일반 기획·리서치·문서 작성·이미지 에셋)* | `Gemini 4 Neon / Pro (Medium)` + (`NanoBanana` 필요 시 `image-generator`) |
| **고난도 / 초고난도** *(대형 아키텍처 기획·다중 보고서 검수·복잡한 멀티모달 분석)* | `Gemini 4 Neon / Pro (High)` *(Ultra 요금제 시 `Gemini 4 Carbon` 활용 가능)* |

> **토큰 예산 비중 (`Gemini Pro` 기준 — `DEC-20`):** 상대 토큰 예산 `중`(권장 비중 약 25~30%). 대규모 멀티모달 분석·`NanoBanana` 에셋·`Context7` 리서치·`EGM`/`CodeRabbit` 검수·교량 역할에 집중 배분하고, 대량 코드 반복 작성은 한도가 더 큰 AI(`Claude Max` 등)와 균형 분산한다.

---

## 5. Gemini 운용 주의사항

- **자동 로드 충돌 방지:** Antigravity는 루트 `GEMINI.md`를 자동 로드하므로, 새 프로젝트 루트의 `GEMINI.md`는 `kit/routers/router-GEMINI.md`를 복사한 얇은 라우터로 유지하고 실제 역할은 `ROLE_HEAD.md` / `ROLE_BODY.md`로 제어한다.
- **2세션 분리 시:** Antigravity의 별도 대화 2개는 독립 컨텍스트를 유지한다. Gemini가 `Head`이면서 `NanoBanana` 이미지 생성 등 `Body` 작업도 맡을 때는 **반드시 별도 대화(세션 2)**를 열어 `ROLE_BODY.md`를 수행한다.
- **이미지 산출물 경로:** Body 세션이 생성한 이미지는 지시서의 `프로젝트 워크스페이스 생성/수정 허용 경로`(예: `assets/images/...`)에 복사·저장하고 보고서 §3에 경로를 증빙한다.
- **직접 위임 금지 (`DEC-12`):** 다른 AI 모델이나 CLI를 직접 호출·위임하지 않으며, 상대 AI가 유리한 작업은 보고서 §6 이관 제안으로 중계한다.

---

## 6. 네이티브 서브에이전트 팬아웃 규격 (`DEC-23` ② · `DEC-24` ④ — 실측 검증 완료)

Antigravity는 `invoke_subagent` 및 `define_subagent`로 병렬 서브에이전트를 공식 지원한다.

- **허용 서브에이전트 목록 (Allowlist):**
  - **읽기 전용 (Head·Body 모두 허용, `Model: "flash"` / `"flash_lite"` 지정 가능):** `research` (코드베이스·문서 탐색), `egm-*` (`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-style`, `egm-structural`, `egm-comprehension`, `egm-synthesizer`), `code-reviewer` (`CodeRabbit` 로컬 코드 리뷰), `browser` (웹 UI 시각 확인, 기본 `Model: "flash"`).
  - **쓰기·생성 가능 (Body 전용, 반드시 `Model: "inherit"`):** `image-generator` (`NanoBanana` 이미지 생성·편집), `self` (허용 경로 내 병렬 파일 작성), `define_subagent` (`EnableWriteTools: true`, `EnableSubagentTools: false`로 1단계 깊이 제한).
- **격리 및 안전 규칙:**
  - **반드시 `Workspace: "inherit"` 사용:** `Workspace: "branch"` / `"share"`는 별도 클론·워킹카피를 만들어 병렬 Body 및 Git 상태와 충돌할 수 있으므로 금지하고, 동일 워크스페이스 안에서 **비상충 쓰기 경로 분할**로 격리한다.
  - **금지:** `swarm` 도구는 사용자가 명시적으로 `/swarm`을 호출하지 않는 한 사용 금지. 서브에이전트에는 세션 이름(`UpdateConversation`)을 부여하지 않으며, 종료 후 부모 세션이 `git --no-optional-locks status --short`로 산출물과 허용 범위를 재검증해 보고서 §4-0에 기록한다.
