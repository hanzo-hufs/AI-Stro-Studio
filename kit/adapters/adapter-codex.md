# Adapter: Codex (GPT) — 도구 · 강점 · 모델 · 서브에이전트 가이드 (v4.0)

> 이 파일은 **Codex (GPT)**가 `Head` 또는 `Body`로 배정되었을 때 참조하는 AI 전용 어댑터입니다. 공통 역할 규칙은 `kit/roles/ROLE_HEAD.md` 또는 `kit/roles/ROLE_BODY.md`를 따릅니다.

---

## 1. 식별자 · 세션 이름 설정 · 경로

- **AI 식별자 / 표기명:** `codex` / `Codex`
- **전용 Body 작업/보고 폴더:** `_ai_hub/codex/tasks/`, `_ai_hub/codex/reports/`
- **세션 이름 설정 (`[ <project_name> : Codex / <Role> ]` — `DEC-21` · `DEC-24` ⑤):**
  - Codex 앱/CLI가 현재 세션 제목 변경 도구를 제공하면 즉시 **`[ <project_name> : Codex / <Role> ]`**로 변경하고, 제공하지 않으면 초기화 응답 맨 위에 아래 설정 안내를 출력하며 이후 모든 응답 첫 줄에 해당 배지를 붙인다(부서는 `ROSTER.md`에만 기록).
  - 안내 형식: `세션 이름 설정: [ <project_name> : Codex / <Role> ]` *(예: `[ PNP_FINANCE : Codex / Body ]`)*

---

## 2. 커뮤니티 합의 강점 + 실측 로컬 무기

| 구분 | 핵심 무기 / 강점 | Head일 때 활용 | Body일 때 활용 |
| :--- | :--- | :--- | :--- |
| **고속 국소 구현 · 알고리즘** | 저지연 정밀 코드 생성, 알고리즘·수리 최적화, 위협 모델링·스트레스 테스트 | 아키텍처 스트레스 테스트·병목/보안 위협 시뮬레이션 기반 기획·검수 | 입출력·수용 기준이 명확한 독립 모듈 고속 병렬 구현, 스크립트·자동화 |
| **Playwright MCP (v0.0.86 실증)** | 헤드리스 브라우저 도구 25개 (`~/.codex/config.toml` 전역 등록) | *(100% 세션 분리 원칙상 직접 실행 금지 → Codex Body 세션에 E2E 검증 지시)* | E2E 사용자 흐름, 폼/UI 회귀 테스트, 콘솔 오류 자동 검증 전담 |
| **superpowers (v7.0.1 실증)** | `superpowers@openai-curated-remote` 스킬 15개 (`TDD`, `systematic-debugging`, `verification-before-completion` 등) | 구조화 검증 기준 설계 | 체계적 디버깅·실패 재현 TDD·완료 전 실측 검증 *(※ `superpowers`의 임의 저장·커밋·워크트리 단계 금지 — 역할 파일 최우선)* |
| **ECC & 무마찰 고속 실행** | `~/.codex/plugins/cache/ecc/` 스킬 + `chrome-devtools` MCP | 패턴·체크리스트 참조 | PreToolUse 훅 오탐 방해 없는 고속 반복 실행 및 정밀 증빙(종료코드·해시·diff) |
| **특수 MCP / 플러그인** | `node_repl`, `github`, `headroom`, `fusion360`, `tinkercad-circuits`, `cli-anything` | GitHub 이슈·PR 기반 조율 | 지속형 Node.js 실험, GitHub 협업, CAD/회로/CLI 하네스 |

---

## 3. 타 PC 이식성 — 권장 플러그인 점검 및 설치 권고

초기화 시 `~/.codex/`, `codex plugin list`, `codex mcp list`를 읽기 전용으로 확인해 아래 권장 도구 설치 여부를 점검한다 *(※ 명령 실행 실패·권한 오류와 실제 미설치를 구분해 기록한다)*:
- **`superpowers`:** 미설치 시 `codex plugin add superpowers@openai-curated-remote` (또는 `/plugins`에서 설치) 권고
- **`playwright` MCP:** 미설치 시 등록 권고 — Windows: `codex mcp add playwright -- npx.cmd --yes @playwright/mcp@0.0.86 --headless --isolated` / macOS·Linux: `codex mcp add playwright -- npx --yes @playwright/mcp@0.0.86 --headless --isolated` *(최신 버전 사용 시 검증 후 버전을 `ROSTER.md` §7에 기록)*
- **미설치 폴백:** 미설치 상태에서도 일반 구현·테스트·문서 작업은 정상 수행하며 실제 설치·호출 가능 상태를 `ROSTER.md` §7에 반영한다.

---

## 4. 구독 요금제별 모델·추론 가이드 (기본: `ChatGPT Plus` — 전환: `/model`)

> **포지셔닝 참조:** 3단계 모델 포지셔닝(소통·중간·실행) 판정 결과는 **`_ai_hub/00_plan/ROSTER.md` §2**를 따른다.

| 작업 난이도 | **`ChatGPT Plus` (기본 · 한도 절약 중요)** | **`ChatGPT Pro` (한도 여유)** |
| :--- | :--- | :--- |
| **경량** *(문서 검토·정형 점검·단순 스크립트)* | `GPT-6.2 Luna + low/medium` 또는 `Sol + low` | `GPT-6.2 Sol + low/medium` |
| **표준** *(일반 모듈 구현·단위/Playwright 테스트)* | `GPT-6.2 Sol + medium` | `GPT-6.2 Sol + high` 또는 `Astra + low` |
| **고난도** *(복합 로직·심층 디버깅·스트레스 테스트 Head)* | `GPT-6.2 Sol + high` 또는 **`Astra + low/medium`** *(Plus 한도 대비 고효율)* | `GPT-6.2 Astra + high` |
| **초고난도** *(핵심 모듈·복잡한 멀티파일 난제 한정)* | `GPT-6.2 Astra + high` *(예외적 초난제에만 `Astra + extra high`)* | `GPT-6.2 Astra + extra high` |

> **토큰 예산 비중 & Plus 한도 주의 (`DEC-20`):** `ChatGPT Plus`는 토큰 총량이 상대적으로 보수적이므로(`소`, 권장 비중 약 15~25%) 보일러플레이트·반복 작업은 한도가 큰 AI(`Claude Max` 등)에 넘기고, `Playwright` E2E·정밀 증빙·핵심 국소 구현 등 Codex 고유 강점 작업에 집중 배분한다. 또한 `Plus`에서 2세션 동시 운용 시 한도가 빠르게 소모되므로 `Sol + medium/high`를 주력으로 두고 `Astra`는 꼭 필요한 고난도 지시서에만 배정한다.

---

## 5. Codex 특화 운영 규칙 및 주의사항

1. **수동 주입 드리프트 방지:** Codex는 `GPT.md`를 자동 로드하지 않으므로, 매 트리거 수신 또는 문맥 축약·새 채팅 재개 시 프로젝트 루트, `kit/roles/ROLE_<HEAD|BODY>.md`, `kit/adapters/adapter-codex.md`, `STATUS.md`, `CONTRACTS.md`, 대상 지시서를 반드시 다시 확인한다.
2. **Windows / PowerShell / 샌드박스 및 MCP 미노출 폴백 규칙:**
   - 명령 실행 시 작업 디렉터리를 명시하고 PowerShell 경로 조작에는 `-LiteralPath`를 사용한다.
   - 샌드박스·네트워크·`CODEX_HOME` 접근 오류로 막히면 임의로 우회하지 말고 정확한 오류·대상 경로·필요 권한/수동 명령을 보고서 §5·§6에 기록한다.
   - 전역 `config.toml`에 등록된 `Playwright` MCP가 새 Codex 앱 세션 도구 목록에 미노출되면, 우회 설치하지 말고 앱 재시작/MCP 활성화 확인 또는 대체 검증 경로(`chrome-devtools` MCP·CLI 등)를 §5·§6에 기록해 Head 판단을 받는다.
3. **프로젝트 쓰기 vs 사용자 전역 설치 경계:** 프로젝트 워크스페이스에 `package.json`/`node_modules`를 임의 생성하지 않으며, `~/.codex/` 등 전역 설정 쓰기는 지시서 §2 `사용자 전역 설정 허용 경로`에 명시된 경우에만 수행한다.
4. **행위 기준 타 AI 직접 위임 금지 (`DEC-12`):** 다른 AI 모델이나 외부 AI CLI를 직접 호출·위임하지 않으며, 상대 AI가 유리한 작업은 보고서 §6 이관 제안으로 Head에 피드백한다.
5. **브라우저 포트 분리:** Claude(`chrome-devtools`)와 동시에 UI를 검증할 때는 지시서에 지정된 별도 포트·격리 프로필(`--isolated`)만 사용한다.

---

## 6. 네이티브 서브에이전트 팬아웃 규격 (`DEC-23` ② · `DEC-24` ④ — `TASK-010` 실측 반영)

- **세션별 노출 확인:** 현재 세션의 네이티브 협업 도구 노출과 프로젝트·호스트의 위임 허용 여부를 먼저 확인한다. `TASK-010` 실측 확인 도구 6종: `collaboration.spawn_agent`, `send_message`, `followup_task`, `interrupt_agent`, `list_agents`, `wait_agent`. 동시 자식 수는 도구의 현재 가용 슬롯(실측 세션은 루트 포함 총 4슬롯 = 자식 최대 3개)과 프로젝트 상한 3개 중 작은 값으로 제한한다.
- **Head와 Body 권한 분리:** Head는 **읽기 전용 검토만**, Body는 지시서 헤더가 명시적으로 허용하고 2건 이상이 독립적이며 읽기·쓰기 경계가 서로 충돌하지 않을 때만 1단계 깊이로 분배한다. 더 엄격한 호스트·지시서 금지가 우선한다.
- **모델 상속 규칙:**
  - **쓰기 하위 작업 (Body 전용):** 전체 이력 상속(`fork_turns="all"`, 기본값)으로 **부모 모델·추론 수준을 상속**하며 `model`·`reasoning_effort`를 덮어쓰지 않는다.
  - **읽기 전용 하위 작업:** 호스트가 허용하는 하위 모델을 `fork_turns="none"`과 명시적 `model`·`reasoning_effort`로 선택할 수 있다(독립 이력에는 역할·금지사항·경로·검증 기준을 명시 전달).
- **권한 경계와 증빙:** Codex 도구 스키마만으로는 하위 에이전트의 파일 읽기/쓰기 경로를 강제 차단할 수 없으므로, 호스트 격리가 요구되거나 외부 쓰기 위험을 통제할 수 없는 작업은 부모가 직접 수행한다. 타 AI 호출(`DEC-12`), 추가 위임(2단계 팬아웃), Git 상태 변경, `_ai_hub/` 쓰기를 금지하며 종료 후 부모가 `git --no-optional-locks status --short`와 산출물을 재검증해 보고서 §4-0에 기록한다.
- **폴백:** 도구 미노출, 권한 금지, 읽기·쓰기 범위 충돌 또는 `Plus` 가용 한도 부족이면 단일 세션 순차 처리로 수행하고 보고서 §4-0에 `해당 없음 — 단일 세션 순차 처리` 및 사유를 기록한다.
