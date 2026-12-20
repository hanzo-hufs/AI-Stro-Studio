# 멀티 AI 3자 협업 초기 셋업 키트 가이드 (v2.1)

이 저장소는 **Gemini (Antigravity — 기획자·PM·검수자)**를 머리로 두고, **Claude Code**와 **Codex (GPT)**를 같은 프로젝트 폴더에서 **동시에 일하는 병렬 실무진(몸체)**으로 운영하기 위한 **재사용 가능한 초기 셋업 키트**입니다.

---

## 1. 새 프로젝트에 복사해 갈 파일 목록

새 프로젝트 폴더 *(가급적 OneDrive/Dropbox 등 클라우드 동기화 폴더 밖 권장)*를 만든 뒤 아래 파일과 빈 폴더 구조만 복사하세요. *(본 테스트 기록인 `TASK-001`~`TASK-004` 파일은 복사하지 않습니다.)*

```text
<새 프로젝트 루트>/
├── .gitignore
├── GEMINI.md                          # Gemini(Antigravity) 기획자/PM 지침 (v2.1)
├── CLAUDE.md                          # Claude Code 실무진 지침 (v2.1)
├── GPT.md                             # Codex(GPT) 실무진 지침 (v2.1)
├── README_SETUP.md                    # 본 사용 가이드
└── _ai_hub/
    ├── 00_plan/
    │   ├── STATUS.md                  # 작업 목록 비운 초기 상태로 시작
    │   ├── AI_CAPABILITIES.md         # 요금제·설치 플러그인 역량표
    │   ├── AI_DISPATCH_POLICY.md      # 업무 분배·ECC·모델·직접위임 금지 방침
    │   ├── HEAD_RULES.md              # Head 고정 규칙 R1~R4 (kit/templates/head_rules.md를 이 이름으로 복사)
    │   └── DECISION_LOG.md            # 새 프로젝트 의사결정 로그 (초기화)
    ├── claude/
    │   ├── tasks/.gitkeep
    │   └── reports/.gitkeep
    ├── codex/
    │   ├── tasks/.gitkeep
    │   └── reports/.gitkeep
    └── templates/
        ├── task_template.md           # 표준 지시서 템플릿 (v2.1)
        └── report_template.md         # 누락 방지 보고서 템플릿 (v2.1)
```

> **`HEAD_RULES.md`:** `kit/templates/head_rules.md`를 **이름을 바꿔** `_ai_hub/00_plan/HEAD_RULES.md`로 복사합니다. Head(Gemini 등)가 따르는 고정 규칙이므로 내용을 고치지 않습니다. Body 지침(`CLAUDE.md`·`GPT.md`)에는 이 규칙을 넣지 않습니다(단일 보고 체계).

---

## 2. 새 프로젝트 5분 초기 세팅 순서

### Step 1. Gemini (Antigravity) 초기화
1. Antigravity에서 새 프로젝트 폴더를 열고 **`GEMINI.md`**를 전달(주입)합니다.
2. Gemini가 아래 4가지를 자동으로 점검·확인합니다:
   - 클라우드 동기화 경로 여부 경고 및 **`git init` + 초기 커밋** 수행
   - 현재 PC/프로젝트의 **AI별 구독 요금제** 확인 *(기본: `Claude Max` / `GPT Plus` / `Gemini Pro` → 변동 시 `AI_CAPABILITIES.md` 자동 조정)*
   - **타 PC 이식성 점검:** Gemini 권장 플러그인(`Context7`, `EGM`, `CodeRabbit`, `multi-ai-pm`) 설치 여부 확인 및 미설치 시 설치 권고
   - 프로젝트 궁극 목표 기획 인터뷰 시작 *(45%↑ 모호성 질문 + 논안·1안·2안(필요 시 추천안) 제시 + 단계별 계획 수립)*

### Step 2. Claude Code & Codex (GPT) 앱 초기화
1. **Claude Code 앱**과 **Codex 앱**에서 동일한 새 프로젝트 폴더를 엽니다.
2. **Claude Code 앱**에 **`CLAUDE.md`**, **Codex 앱**에 **`GPT.md`**를 각각 전달합니다.
3. 두 앱 모두 작업을 바로 시작하지 않고 아래 **준비 완료 핸드셰이크**를 출력합니다:
   - 역할 및 지침 버전(`v2.1`) 확인
   - **타 PC 플러그인 점검:** Claude(`ECC`), Codex(`superpowers`, `Playwright MCP`) 설치 여부 확인 및 미설치 시 설치 방법 권고
   - 대기 중인 지시서 목록 확인

---

## 3. 일상 협업 명령어 치트시트

| 단계 | 사용하는 앱 | 입력 명령어 | 동작 |
| :--- | :--- | :--- | :--- |
| **1. 기획·분배** | Gemini (Antigravity) | *(자연어 기획 대화)* | 단계별 계획 수립 → 각 AI 폴더에 `TASK-XXX.md`(권장 모델·추론 수준·ECC 등급 포함) 발행 |
| **2. 병렬 실행** | Claude Code & Codex (동시) | `지시 진행해` / `지시 시작해` / `작업 수행해`<br>*(특정 작업: `TASK-001 진행해`)* | **모델 확인 게이트(1회)** 출력 → 모델 확인 후 `"진행"`(또는 `"ㅇㅇ"`) 답하면 단계별 실행 및 보고서 저장<br>*(빠른 패스: `모델 확인됨, 작업 수행해`)* |
| **3. 전수 검수** | Gemini (Antigravity) | `보고 확인해`<br>*(개별: `Claude 보고 확인해` / `Codex 보고 확인해`)* | 6대 항목(마지막 줄 완료 마커, REQ 1:1 매핑, 통일 상태 사전, `git status` 범위 준수, 증빙, §6 질문·이관 제안) 전수 검수 후 `STATUS.md` 갱신 |
| **4. 모호성/이관 대응** | Gemini ↔ 사용자 | *(Gemini 질문에 선택지 답변)* | 실무진 §6 모호성 질문 또는 상대 AI 이관 제안(`DEC-12`)을 Gemini가 정리해 사용자 확인 후 `TASK-XXX-R1.md` 또는 신규 지시서 발행 |

---

## 4. 타 PC 이식 시 권장 플러그인 체크리스트

다른 PC로 옮겨 작업할 때 각 AI의 초기화 응답에서 미설치 항목이 뜨면 아래 방법으로 설치하세요. *(일부 미설치 상태여도 폴백 모드로 협업은 정상 동작합니다.)*

- **Gemini (Antigravity):**
  - 마켓플레이스 3종: `Context7`, `Elephant-Goldfish Model (egm)`, `CodeRabbit` (Gemini가 띄우는 카드에서 1클릭 설치)
  - 로컬 커스텀 플러그인: `multi-ai-pm` (Gemini에 설치 허락 시 `~/.gemini/config/plugins/multi-ai-pm/` 자동 구축)
- **Claude Code:**
  - `ECC (Everything Claude Code)`: `/plugin marketplace add affaan-m/ECC` → `/plugin install ecc@ecc`
- **Codex (GPT):**
  - `superpowers`: `codex plugin add superpowers@openai-curated-remote` *(또는 `/plugins`에서 `superpowers` 설치)*
  - `Playwright MCP`: `codex mcp add playwright -- npx.cmd --yes @playwright/mcp@latest --headless --isolated`
