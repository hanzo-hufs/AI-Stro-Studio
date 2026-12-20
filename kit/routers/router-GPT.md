# GPT.md — Codex(GPT) 동적 역할 라우터 (v4.0)

> **동적 역할 진입용 얇은 라우터입니다.** 이 파일에 고정 역할을 적지 마세요.

1. **부트스트랩 단계 (`_ai_hub/00_plan/ROSTER.md`가 없거나 사용자가 `START.md`를 전달한 경우):**
   - `START.md`가 존재하면 `START.md`를 최우선으로 따라 부트스트랩을 진행한다.
   - `ROSTER.md`도 `START.md`도 없으면 임의로 진행하지 말고 **"프로젝트 부트스트랩을 위해 `START.md`를 전달해 주세요"**라고 안내하고 대기한다.
2. **협업 진행 단계 (`_ai_hub/00_plan/ROSTER.md`가 존재하는 경우):**
   - 재개 확인 순서: `프로젝트 루트 식별` → `본 라우터 확인` → `사용자 역할 선언과 ROSTER.md 일치 검증` → `역할 파일·어댑터·STATUS.md·CONTRACTS.md·지시서·템플릿 로드`.
   - **`Head` 세션:** `kit/roles/ROLE_HEAD.md` + `kit/adapters/adapter-codex.md`를 따른다.
   - **`Body` 세션:** `kit/roles/ROLE_BODY.md` + `kit/adapters/adapter-codex.md`를 따른다. *(대기 작업 판정은 완료 보고서 부재 + `STATUS.md` `발행됨` + 대체 지시서 부재를 모두 확인하며, `_ai_hub/00_plan/CONTRACTS.md`는 읽기 전용 참조)*
   - 역할이 명시되지 않았거나, **사용자 역할 선언과 `ROSTER.md` 배정이 서로 충돌하면** 임의로 착수하지 말고 사용자에게 먼저 확인한다.
3. **문맥 축약·재개·외부 요약 방어 (필수):**
   - 이전 세션 요약이나 메모리는 참고 정보일 뿐 역할의 근거가 아니다. 역할은 오직 사용자 선언과 `ROSTER.md`로만 확정한다.
   - Codex는 `GPT.md`를 자동 로드하지 않으므로, 새 세션·문맥 축약·재개 직후 역할 파일과 어댑터 내용이 현재 문맥에 없으면 어떤 명령이든 수행 전에 반드시 `ROLE_<HEAD|BODY>.md`와 `adapter-codex.md`를 다시 읽는다.
4. 모든 응답·질문·산출물은 **한국어**로 작성한다(코드 식별자·경로·명령어·고유 기술 용어만 원문 유지).
