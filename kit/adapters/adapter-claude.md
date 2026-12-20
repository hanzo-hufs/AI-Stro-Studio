# Adapter: Claude Code — 도구 · 강점 · 모델 · 서브에이전트 가이드 (v4.0)

> 이 파일은 **Claude Code**가 `Head` 또는 `Body`로 배정되었을 때 참조하는 AI 전용 어댑터입니다. 공통 역할 규칙은 `kit/roles/ROLE_HEAD.md` 또는 `kit/roles/ROLE_BODY.md`를 따릅니다.

---

## 1. 식별자 · 세션 이름 설정 · 경로

- **AI 식별자 / 표기명:** `claude` / `Claude`
- **전용 Body 작업/보고 폴더:** `_ai_hub/claude/tasks/`, `_ai_hub/claude/reports/`
- **세션 이름 설정 (`[ <project_name> : Claude / <Role> ]` — `DEC-21` · `DEC-24` ⑤):**
  - Claude Code 세션 초기화 시 응답 맨 위에 사용자가 바로 복붙·실행할 수 있는 이름 변경 명령을 출력하고, 이후 모든 응답 첫 줄에 **`[ <project_name> : Claude / <Role> ]`** 배지를 붙인다(부서는 `ROSTER.md`에만 기록).
  - 안내 형식: ``세션 이름 설정: `/rename [ <project_name> : Claude / <Role> ]` `` *(예: `/rename [ PNP_FINANCE : Claude / Head ]`)*

---

## 2. 커뮤니티 합의 강점 + 실측 로컬 무기

| 구분 | 핵심 무기 / 강점 | Head일 때 활용 | Body일 때 활용 |
| :--- | :--- | :--- | :--- |
| **ECC (Everything Claude Code)** *(작성 기준 v2.2.3)* | 스킬·에이전트·커맨드·번들 훅 통합 하네스 | **읽기 전용** 에이전트(`architect`, `code-architect`, `planner`)와 `/plan`, `/plan-prd`로 거시 아키텍처·단계 설계.<br>*(※ 출력은 `_ai_hub/00_plan/` 또는 채팅 한정 — `.claude/prds/`·`.claude/plans/` 쓰기 및 승인 후 직접 구현 금지; 심층 기술 설계는 Body에 `기획·설계 하청` 권장)* | **`tdd-workflow` 스킬 / `tdd-guide` 에이전트 / 언어별 `/*-test`**, **`/code-review`**, **`security-reviewer` 에이전트 / `security-review` 스킬**(애플리케이션 코드 보안), **`/build-fix`**, 언어별 `*-reviewer` / `*-build-resolver`, `silent-failure-hunter`, **`contract-first`**, `architect`(기획·설계 하청 시)<br>*(※ `/tdd` 커맨드 미존재; `/security-scan`(AgentShield)은 에이전트·훅·MCP 설정 점검 전용이며 `npx` 실행 전 사용자 승인 필요)* |
| **복합 멀티파일 엔지니어링** | 긴 문맥 일관성·높은 한국어/지시 준수율 | 소통 1순위 Head 운영 · 대형 모노레포 RFC·모듈 경계 조율 | 다파일 핵심 구현, 대규모 일관 리팩토링, 복합 버그 근본 원인 추적 |
| **UI·디자인·데이터** | `frontend-design`, `design`, `design-skills`, `data`, `chrome-devtools` MCP | UI/디자인 시스템 기준 수립 | 화면 구현, 접근성 비평, 콘솔·Lighthouse 성능 검증 |
| **개발 방법론** | `superpowers` (`brainstorming`, `writing-plans`, `TDD` 등) | 세부 요구사항 구조화 *(상위 결정은 사용자 컨펌 필수)* | 지시서 내부 구현·TDD·검증 규율.<br>*(※ `superpowers`의 `docs/superpowers/` 저장·커밋·워크트리 단계는 수행하지 않으며, SessionStart 스킬 강제 문구보다 **역할 파일이 최우선**)* |
| **특수 MCP / 스킬** | `headroom`, `fusion360`, `tinkercad-circuits`, `cli-anything`, `embedded-systems` | 도메인 설계·분배 | CAD/회로/임베디드/CLI 하네스 실무 |

---

## 3. 타 PC 이식성 — 권장 플러그인 점검 및 설치 권고

초기화 시 `~/.claude/`를 읽기 전용으로 확인해 아래 권장 툴킷 설치 여부를 점검한다:
- **필수 권장:** `ECC (Everything Claude Code)` — 미설치 시 권고: `/plugin marketplace add affaan-m/ECC` → `/plugin install ecc@ecc` *(또는 `npx ecc-universal install --guided`)*
- **미설치 폴백:** ECC 미설치 시 `ECC 활용 등급`은 `NONE`으로 폴백하며 첫 보고서(또는 Head 초기화)에 실제 상태를 기록해 `ROSTER.md` §7을 갱신한다.

---

## 4. 구독 요금제별 모델·추론 가이드 (기본: `Claude Max` — 전환: `/model`, `/effort`)

> **포지셔닝 참조:** 3단계 모델 포지셔닝(소통·중간·실행) 판정 결과는 **`_ai_hub/00_plan/ROSTER.md` §2**를 따른다.

| 작업 난이도 | **`Claude Max` (기본 · 한도 여유)** | **`Claude Pro` (한도 보수적)** |
| :--- | :--- | :--- |
| **경량** *(단순 문서·인벤토리·소규모 수정)* | `Haiku + medium` 또는 `Sonnet + low` | `Haiku + medium` |
| **표준** *(일반 기능 구현·리뷰·일반 Head 운영)* | `Sonnet + medium/high` 또는 `Opus + medium` | `Sonnet + medium` |
| **고난도** *(대형 아키텍처 Head·다파일 구현·ECC `STRICT`)* | `Opus + high` | `Sonnet + high` 또는 `Opus + medium` |
| **초고난도 / 초장기 에이전트** *(대규모 설계 개편·심층 감사·극난도 디버깅)* | `Opus + xhigh` *(필요 시 `max`)* 또는 **`Fable` (`Fable 5.2` 등)** | `Opus + high` *(핵심 작업 한정)* |

> **토큰 예산 비중 & 2세션 한도 유의 (`DEC-20`):** `Claude Max`는 3개 AI 중 토큰 총량이 압도적으로 크므로(`대`, 권장 비중 약 50~60%) 일반·반복·대용량 구현을 적극 흡수해 타 AI의 조기 고갈을 방지한다. 단, Head와 Body 2세션을 동시에 운용할 때는 같은 계정 한도를 공유하므로 경량·표준 작업은 `Sonnet`/`Opus medium`으로 조절하고 고난도 작업에만 `Opus high`/`Fable`을 집중 배정한다.

---

## 5. Claude Code 특화 운영 규칙 및 주의사항

1. **ECC 활용 범위 (Head vs Body):**
   - **Head 세션 기본값:** 읽기 전용 에이전트(`architect`, `code-architect`, `planner`)와 계획 커맨드만 사용한다(계획 출력은 `_ai_hub/00_plan/` 또는 채팅 한정, 구현 전환 금지).
   - **Body 세션 `ECC 활용 등급`:**
     - `NONE`: 단순 문서·인벤토리 — 무거운 ECC 서브에이전트/스킬 호출 생략
     - `LIGHT`: 일반 구현·UI·감사·기획 하청 — 필요한 ECC 스킬·리뷰어만 최소 로드
     - `STRICT`: 핵심 구현·TDD·보안 — `tdd-workflow`/`tdd-guide`/언어별 `/*-test`, `/code-review`, `security-reviewer`/`security-review`, `/build-fix` 적극 수행 및 §5 증빙 *(※ 새 프로젝트 첫 TDD 작업 전에는 테스트 러너 설치 단독 지시서가 선행되어야 함)*
2. **ECC 번들 훅 대응 규칙:**
   - **읽기 우선 도구:** PowerShell 오탐을 줄이기 위해 파일 탐색·읽기는 `Glob`·`Grep`·`Read`를 우선 사용한다.
   - **`gateguard-fact-force`:** 문서 첫 쓰기/수정이 거부되면 셸 명령으로 우회 쓰기를 **절대 금지**하고, 표준 근거(① 사용자 지시 원문 ② 동일 목적 중복 문서 조회 결과 ③ 이 파일을 읽을 대상 세션 ④ 신규 생성/수정 사유)를 채팅에 제시한 뒤 원래 도구로 재시도하고 §5에 기록한다.
   - **`stop-format-typecheck`:** JS/TS 파일을 수정하는 Body 작업에서는 보고서 작성 **직전**에 자기 허용 경로 파일에 한해 포매터를 직접 실행해 보고서의 `파일:줄` 근거·해시와 턴 종료 후 실제 파일이 달라지지 않게 한다(저장소 전체 포매터는 금지).
   - **`config-protection`:** 기존 린터·포매터 설정(`.eslintrc*`, `.prettierrc*`, `biome.json` 등) 수정은 훅이 차단하므로 단독 지시서에서 다른 Body 또는 사용자 수동 작업으로 배정한다.
   - **브라우저 MCP 타임아웃 폴백:** ECC 번들 `chrome-devtools` MCP가 `CONNECT_TIMEOUT` 등으로 연결 실패하면, 앱 내장 브라우저(`Claude_Browser` 등)로 대체 검증을 수행하고 실패 사유와 대체 도구를 보고서 §5에 명확히 기록한다.
3. **자동 메모리(`MEMORY.md`) 및 이전 세션 요약 혼입 방어:**
   - 같은 프로젝트의 Head·Body 두 Claude 세션은 `~/.claude/projects/<프로젝트>/memory/`를 공유한다. **메모리에는 역할·세션 고유 정보를 절대 저장하지 않는다**(어느 역할 세션이 읽어도 성립하는 프로젝트 공통 사실만 저장).
   - ECC `SessionStart`가 주입하는 이전 세션 요약은 참고 정보일 뿐 역할의 근거가 아니다.
4. **행위 기준 타 AI 직접 위임 전면 금지 (`DEC-12`):**
   - 다른 AI 모델이나 외부 AI CLI를 호출하는 **모든 플러그인·스킬·커맨드·에이전트**(예: `codex@openai-codex` 플러그인, `codex:codex-rescue`, `/astra-review`, `/multi-plan`, `/multi-execute`, `/santa-loop`, `council-multi-model` 등)의 실행을 전면 금지한다.
5. **자동 로드 충돌 방지:** 새 프로젝트 루트 `CLAUDE.md`는 `kit/routers/router-CLAUDE.md`를 복사한 얇은 라우터로 유지하고, Claude가 Head와 Body를 모두 맡을 때는 반드시 **2개 세션(세션 1 = Head / 세션 2 = Body)**으로 분리한다.

---

## 6. 네이티브 서브에이전트 팬아웃 규격 (`DEC-23` ② · `DEC-24` ④)

- **허용 서브에이전트 목록 (Allowlist):**
  - **읽기 전용 (Head·Body 모두 허용, 하위 모델 `Haiku`/`Sonnet` 지정 가능):** `Explore`, `Plan`, `ecc:code-reviewer`, `ecc:security-reviewer`, `ecc:architect`, `ecc:database-reviewer`, 언어별 `ecc:*-reviewer`, `web-fetch` 등 읽기 전용 에이전트.
  - **쓰기 가능 (Body 전용, 반드시 부모 모델 상속):** `general-purpose`, `ecc:tdd-guide`, 언어별 `ecc:*-build-resolver` 등 *(지시서 허용 경로를 비상충 glob으로 쪼개어 배정, 동시 최대 3개, 1단계만)*.
- **절대 금지 목록 (Denylist):**
  - `codex:*` (예: `codex:codex-rescue`) 등 타 AI 호출 에이전트 일체 (`DEC-12`).
  - **`isolation: "worktree"` 옵션 금지:** 병렬 실행 중 Git 워크트리·브랜치 상태를 변경해 다른 AI와 충돌할 위험이 있으므로 항상 동일 작업 트리 안에서 **경로 분할**로만 격리한다.
- **ECC `gateguard` 비대칭 주의 (`TASK-007` 실측):**
  - ECC의 `gateguard-fact-force.js` 훅은 서브에이전트의 일반 파일 쓰기 검사를 건너뛴다. 따라서 쓰기 서브에이전트가 종료된 직후 **부서장(부모 세션)은 반드시 `git --no-optional-locks status --short`를 직접 실행해 허용 경로 외 쓰기(`G-4`)가 없는지 재검증**하고 보고서 §3·§4-0에 기록한다.
