# START.md — AI-Stro 멀티 AI 능동 협업 체제 단일 부트스트랩 진입점 (v4.0)

> **사용법:** 새 프로젝트 시작 시 **Gemini (Antigravity), Claude Code, Codex (GPT) 중 아무 AI에나 이 파일(`START.md`) 1개만 전달**하세요.
> 이 파일을 전달받은 AI는 **AI-Stro (AI + Maestro)**의 **임시 부트스트랩 진행자(Bootstrapper)** 역할을 수행하며, 사용자와 깊이 있는 기획 인터뷰를 거쳐 **3단계 모델 포지셔닝(소통·중간·실행) + 2축 직교 회사 조직도(`직책 × 부서`) + 병목·계약 방어 체제**를 구성하고, 최종 Head AI에게 무손실 인수인계합니다.

---

## 0. 부트스트랩 절대 원칙

1. **언어 원칙:** 사용자가 읽는 모든 질문·답변·요약·문서는 **한국어**로 작성한다(코드 식별자·경로·명령어·고유 기술 용어만 원문 유지).
2. **80%↑ 초고해상도 이해 원칙 (목표: 추론 허용치 20% 이하 / 결정 유형 기준):**
   - 사용자가 머릿속에 상상하는 그림을 **80% 이상 명확히 이해할 때까지**(즉, 추론이 **20%를 초과**하거나 아래 6대 핵심 영역 중 미확정·상충 항목이 남아 있는 동안) 성급히 역할을 배정하거나 구현 계획을 확정하지 않는다.
   - **질문 피로도 방지:** 결정을 묻는 모든 질문은 **`논안`(무엇을 정해야 하는지) + `1안`·`2안`(필요하면 추천안과 이유)** 포맷(`_ai_hub/00_plan/HEAD_RULES.md` R4)으로 제시하거나, **AI가 합리적 가정을 일괄 제시하고 사용자가 틀린 것만 고치는 방식**을 우선 활용한다.
   - **Head 고정 규칙:** Head는 `_ai_hub/00_plan/HEAD_RULES.md`(고정 규칙) R1~R4를 따른다(Step 4의 초기 문서 생성에서 `kit/templates/head_rules.md`를 이 이름으로 복사해 둔다).
3. **고위험·비가역 작업 사전 승인:** Git 초기화, 외부 파일 다운로드, 기존 파일 변경 전에는 계획을 안내하고 사용자 승인을 받는다. *(참고: Claude Code 환경에서는 ECC `gateguard-fact-force` 훅이 첫 파일 쓰기·압축 해제 명령을 1회 거부할 수 있으며, 사실 근거를 제시한 뒤 재시도한다.)*
4. **100% 세션 분리 원칙 (`DEC-18`):** 동일 AI가 Head와 Body를 모두 맡는 경우에도 **반드시 2개의 별도 세션(Head 세션 / Body 세션)**으로 분리 운영하도록 편성한다.
5. **표준 세션 이름 규칙 (`[ <project_name> : <AI_name> / <Role> ]` — `DEC-21` · `DEC-24` ⑤):**
   - 모든 세션은 셋업 시 반드시 **`[ <project_name> : <AI_name> / <Role> ]`** 형식으로 세션 이름을 설정하고 매 응답 첫 줄 배지로 사용한다(예: `[ PNP_FINANCE : Gemini / Body ]`, `[ PNP_FINANCE : Claude / Head ]`). **소속 부서는 세션 이름에 넣지 않고 `ROSTER.md` 표·Mermaid 조직도에만 기록**한다.
   - `<AI_name>`은 `Gemini` / `Claude` / `Codex`, `<Role>`은 `Bootstrap` / `Head` / `Body`로 통일한다.
   - 부트스트랩 세션은 프로젝트명 확정 시 `[ <project_name> : <AI_name> / Bootstrap ]`으로 표기하며(앱이 자동 이름 변경을 지원하면 즉시 변경, 미지원 시 변경 명령 안내), Step 4 내비게이션 카드에 각 Head/Body 세션의 정확한 세션 이름을 함께 출력한다.

---

## Step 1. 환경 점검 및 적용 버전 결정 (다운로드 전 먼저 확정)

1. **작업 폴더·기존 파일 점검:**
   - 현재 폴더가 OneDrive/Dropbox 등 클라우드 동기화 경로 안이라면 동기화 충돌 사본 위험을 안내한다.
   - 기존 파일(`CLAUDE.md`, `GEMINI.md`, `GPT.md`, `.gitignore`, `.gitattributes`, `_ai_hub/`, `kit/`) 존재 여부를 읽기 전용으로 확인한다.
2. **적용 버전 결정 (인터뷰/다운로드 전에 먼저 결정):**
   - **기본 정책:** 사용자가 별도로 버전을 지정하거나 *"내 프로젝트에 가장 맞는 버전을 추천해줘"*라고 요청하지 않으면 **항상 이 `START.md`와 같은 메이저 버전의 최신 정식 태그(`v4.*`, 기본 `v4.0`)**를 사용한다.
   - **최적 버전 추천 요청 시:** 아래 예/아니오 기준으로 판정한다:
     1. 회사 조직도(`직책 × 부서`), 소통 1순위 Head + 기획 하청, 부서장 하위 에이전트 팬아웃, 비동기 개별 검수·대기열 상한·계약 해시 무효화 방어가 필요한가? → **예: `v4.0`**
     2. 위까지는 과하지만 동적 Head/Body 배정·2세션 분리·80%↑ 인터뷰가 필요한가? → **예: `v3.0.1`**
     3. Gemini Head 고정 + Claude/Codex Body 고정으로 가장 단순하게 시작하고 싶은가? → **예: `v2.1`**
   - **`v2.1` 선택 시 분기 (조기 종료):** `v2.1`에는 `kit/` 폴더가 없다. `v2.1` 태그 압축 파일에서 루트 3파일(`GEMINI.md`, `CLAUDE.md`, `GPT.md`), `_ai_hub/`, `README_SETUP.md`만 배치한 뒤 본 `START.md` 절차를 종료하고 `README_SETUP.md` 안내를 따른다.
3. **로컬 키트 존재 여부 확인 (`v4.*` 진행 시):**
   - 현재 폴더에 `kit/roles/`, `kit/adapters/`, `kit/routers/`, `kit/templates/`, `kit/VERSION`이 모두 존재하고 `kit/VERSION`이 `4.`으로 시작하면 다운로드를 생략하고 로컬 `kit/`을 사용한다.
4. **GitHub 키트 다운로드 (공식 소스: `https://github.com/hanzo-hufs/AI-Stro`):**
   - **사전 방어:** 이미 `kit/` 폴더가 존재하면 덮어쓰지 않고 중단해 사용자에게 기존 `kit/` 교체·백업·유지 중 선택받는다.
   - **공통 태그·검증 정책 (`TASK-010` 반영):** 사용자가 특정 태그(예: `v3.0.1`)를 지정하면 `$RequestedTag` / `REQUESTED_TAG`에 넣고, 미지정 시 원격 정식 `v4.*` 태그 중 최신을 자동 선택한다. **원격 조회 실패**와 **정식 태그 0개**를 명확히 구분해 에러로 중단하며, **16개 키트 파일 전수(v3.*는 `contracts_template.md` 제외 15개) 및 `kit/VERSION` 메이저 일치**를 검증한 뒤 `kit/`으로 승격한다.
   - **Windows (PowerShell) — 종료형 오류 · 16개 전수 검증 · `try/finally` 정리:**
     ```powershell
     $ErrorActionPreference = 'Stop'
     if (Test-Path -LiteralPath 'kit') { throw '이미 kit/ 폴더가 존재합니다. 기존 키트 처리 방식을 사용자에게 먼저 확인하세요.' }
     $repo = 'https://github.com/hanzo-hufs/AI-Stro'
     $RequestedTag = $null # 특정 이전 버전 지정 시 예: 'v3.0.1'
     $tag = $RequestedTag
     if (-not $tag) {
       if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'git 명령을 찾을 수 없어 최신 태그를 자동 조회할 수 없습니다. $RequestedTag를 명시하거나 git을 설치하세요.' }
       $rawTags = git ls-remote --tags --refs "$repo.git" 'v4.*' 2>&1
       if ($LASTEXITCODE -ne 0) { throw "원격 태그 조회 실패(네트워크/샌드박스 확인 필요): $rawTags" }
       $tag = $rawTags |
         ForEach-Object { ($_ -split 'refs/tags/')[1] } |
         Where-Object { $_ -match '^v4\.\d+(\.\d+)?$' } |
         Sort-Object { [version]($_.TrimStart('v')) } -Descending |
         Select-Object -First 1
       if (-not $tag) { throw '원격 저장소에서 정식 v4.* 태그를 찾지 못했습니다(태그 0건). 배포 상태를 확인하세요.' }
     }
     $major = ($tag.TrimStart('v') -split '\.')[0]
     $runTmp = ".kit_tmp_$([guid]::NewGuid().ToString('N'))"
     $zipPath = "$runTmp.zip"
     try {
       curl.exe -fsSL "$repo/archive/refs/tags/$tag.zip" -o $zipPath
       if ($LASTEXITCODE -ne 0) { throw "키트 다운로드 실패(태그 존재 여부 확인): $tag" }
       Expand-Archive -LiteralPath $zipPath -DestinationPath $runTmp
       $src = Get-ChildItem -LiteralPath $runTmp -Directory | Select-Object -First 1
       $kitSrc = Join-Path $src.FullName 'kit'
       $reqFiles = @(
         'VERSION','roles\ROLE_HEAD.md','roles\ROLE_BODY.md',
         'adapters\adapter-gemini.md','adapters\adapter-claude.md','adapters\adapter-codex.md',
         'routers\router-GEMINI.md','routers\router-CLAUDE.md','routers\router-GPT.md',
         'templates\task_template.md','templates\report_template.md','templates\status_template.md',
         'templates\roster_template.md','templates\charter_template.md','templates\decision_log_template.md'
       )
       if ([int]$major -ge 4) { $reqFiles += 'templates\contracts_template.md' }
       foreach ($req in $reqFiles) {
         if (-not (Test-Path -LiteralPath (Join-Path $kitSrc $req))) { throw "키트 구조 검증 실패(누락: $req): $($src.Name)" }
       }
       $ver = (Get-Content -LiteralPath (Join-Path $kitSrc 'VERSION') -Raw).Trim()
       if (-not $ver.StartsWith("$major.")) { throw "키트 VERSION 불일치(기대: $major.x, 실제: $ver)" }
       if (Test-Path -LiteralPath 'kit') { throw '다운로드 중 kit/ 폴더가 생성되었습니다. 중단합니다.' }
       Move-Item -LiteralPath $kitSrc -Destination 'kit'
     } finally {
       Remove-Item -LiteralPath $runTmp, $zipPath -Recurse -Force -ErrorAction SilentlyContinue
     }
     ```
   - **macOS / Linux (POSIX) — 최신 태그 자동 조회 · 16개 전수 검증 · `trap` 정리:**
     ```bash
     set -euo pipefail
     [ -e kit ] && { echo "이미 kit/ 폴더가 존재합니다."; exit 1; }
     repo="https://github.com/hanzo-hufs/AI-Stro"
     tag="${REQUESTED_TAG:-}"
     if [ -z "$tag" ]; then
       command -v git >/dev/null 2>&1 || { echo "git 없음: REQUESTED_TAG를 명시하세요."; exit 1; }
       raw_tags="$(git ls-remote --tags --refs "$repo.git" 'v4.*')"
       tag="$(printf '%s\n' "$raw_tags" | awk -F'refs/tags/' '{print $2}' | grep -E '^v4\.[0-9]+(\.[0-9]+)?$' | sort -V -r | head -n 1 || true)"
       [ -n "$tag" ] || { echo "원격 저장소에서 정식 v4.* 태그를 찾지 못했습니다(태그 0건)."; exit 1; }
     fi
     major="${tag#v}"; major="${major%%.*}"
     tmp_dir="$(mktemp -d .kit_tmp_XXXXXX)"
     trap 'rm -rf "$tmp_dir"' EXIT
     curl -fsSL "$repo/archive/refs/tags/$tag.tar.gz" -o "$tmp_dir/kit.tar.gz"
     tar -xzf "$tmp_dir/kit.tar.gz" -C "$tmp_dir"
     src_kit="$(find "$tmp_dir" -maxdepth 2 -type d -name kit | head -n 1)"
     req_files="VERSION roles/ROLE_HEAD.md roles/ROLE_BODY.md adapters/adapter-gemini.md adapters/adapter-claude.md adapters/adapter-codex.md routers/router-GEMINI.md routers/router-CLAUDE.md routers/router-GPT.md templates/task_template.md templates/report_template.md templates/status_template.md templates/roster_template.md templates/charter_template.md templates/decision_log_template.md"
     [ "$major" -ge 4 ] && req_files="$req_files templates/contracts_template.md"
     for f in $req_files; do
       [ -f "$src_kit/$f" ] || { echo "키트 구조 검증 실패(누락: $f)"; exit 1; }
     done
     ver="$(tr -d '\r\n ' < "$src_kit/VERSION")"
     case "$ver" in "$major."*) ;; *) echo "키트 VERSION 불일치(기대: $major.x, 실제: $ver)"; exit 1 ;; esac
     [ ! -e kit ] || { echo "다운로드 중 kit/ 폴더가 생성되었습니다."; exit 1; }
     mv "$src_kit" ./kit
     ```
   - **오프라인·샌드박스 폴백:** 네트워크나 명령 실행이 차단되면 우회하지 말고 위 PowerShell(또는 POSIX) 명령을 그대로 사용자에게 제시해 직접 실행하도록 안내한 뒤 진행한다.

---

## Step 2. 초고해상도 기획 인터뷰 (이해도 80%↑ · 6대 영역 상태표)

1. **프로젝트 규모 3등급 판정 (첫 응답 시):**
   - 사용자의 초기 설명을 듣고 **소형**(단일 기능/스크립트 — 1라운드 압축) / **중형**(일반 앱·웹·자동화 — 1~2라운드) / **대형**(다중 서비스·복합 아키텍처 — 2~3라운드)으로 인터뷰 깊이를 조절한다.
2. **6대 핵심 영역 집중 인터뷰 (라운드당 3~5문항, 최대 3라운드):**

| # | 영역 | 반드시 명확히 해야 할 질문 축 |
| :--- | :--- | :--- |
| **1** | **궁극 목표 & 성공 기준** *(필수 확정)* | 무엇을 만들며, 어떤 상태가 되면 "성공/완료"인가? (MVP 기준) |
| **2** | **핵심 사용자 & 시나리오** | 누가 어떤 상황에서 어떻게 사용하는가? 핵심 플로우 2~3가지는? |
| **3** | **필수 기능 vs 제외 범위** *(필수 확정)* | 꼭 넣어야 할 기능과 **이번에 절대 넣지 않을 범위(Non-Goals)**는? |
| **4** | **결과물 형태·UI/UX·에셋** | 웹/앱/CLI/문서/이미지 등 형태는? `NanoBanana` 등 이미지 에셋이 필요한가? |
| **5** | **기술 스택·환경·제약** | 선호 언어/프레임워크, OS/배포 환경, 기존 코드/레퍼런스 유무는? |
| **6** | **품질·보안·속도 우선순위** | 프로토타입 속도 우선인가, 보안·TDD·E2E·아키텍처 견고함 우선인가? |

3. **통과 조건 (객관 판정):**
   - 6개 영역을 각각 `확정` / `미정-Head이월` / `해당없음` 중 하나로 표기한다.
   - **통과 조건:** **6개 영역 중 5개 이상이 `확정` 또는 `해당없음`이며, 영역 1(목표)·영역 3(범위)은 반드시 `확정`**되어야 한다.
   - 3라운드 이후에도 남은 미확정 세부 사항은 `PROJECT_CHARTER.md` §6(`미확정 사항 및 가정`)에 명시해 Head가 세부 컨펌하도록 이월한다.

---

## Step 3. 3단계 모델 포지셔닝 · 요금제 · 2축 조직도 편성 및 통합 컨펌

사용자 왕복을 줄이기 위해 **① 이해도 요약 + 6대 영역 상태표 ② 구독 요금제 확인 ③ 3단계 포지셔닝(Head 후보) ④ 조직도 프리셋(A/B/C) + 2축 직교(`직책 × 부서`) 편성안**을 가능한 한 **하나의 구조화된 메시지**로 묶어 최종 컨펌을 받는다.

### 3-0. 3단계 모델 포지셔닝 판정 (`DEC-24` ⑥ · `DEC-25` ①③)

> **조회 정책 (`DEC-25` ③):** 아래 **동봉 최신 판정 스냅샷**을 기본 사용해 빠르고 안정적으로 편성한다. 단, **① 스냅샷 날짜로부터 90일 경과 ② 새 모델 세대 출시 ③ 구독 요금제 변경 ④ 사용자의 최신 갱신 요청** 중 하나라도 해당하면 아래 루브릭(표 R-1~R-3)으로 실시간 웹 검색을 수행해 재채점한다. 조회 실패 지표는 추정하지 않고 `미확인`으로 표기한다.

**동봉 검증 스냅샷 (기준일: `2026-12-10` · 기본 요금제 `Claude Max / Gemini Pro / GPT Plus` · 주 언어: 한국어):**
*(주요 실측 출처: LMArena Text 2026-11-22 [Instruction Following / Multi-Turn / Korean / Longer Query], Scale MultiChallenge, Artificial Analysis Intelligence Index, Vals Terminal-Bench 4.0 2026-12-08, Hacker News 50535230·50722618 — 재채점 시 동일 지표명으로 재조회해 `ROSTER.md` §2에 지표별 URL·조회일·가용 요금제를 기록한다.)*

| 포지셔닝 단계 | 추천 AI · 모델 | 축 1 소통 | 축 2 중간 | 축 3 실행 | 핵심 근거 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **소통 (Head 1순위 후보)** | **Claude `Opus 5.5`** ∥ **Gemini 4 `Neon`/`Hydrogen`** *(0.5점 차이 동률)* | `11.5` vs `11.0` | `5.5` vs `4.0` | `3.0` vs `1.0` | Claude: Arena 한국어 1위(1,502)·지시 준수 1,517 / Gemini: Arena 멀티턴 1,519·MultiChallenge 80.60·지시 준수 1,517. **동률(≤1.0점) → 사용자 직접 선택**(`DEC-25` ①) |
| **중간 · 교량** | **Gemini 4 `Neon`** *(또는 Head 미선택 측)* | `11.0` | `4.0` | `1.0` | 1M 컨텍스트·장문 질의(1,522)·속도 + `Context7`/`EGM`/`CodeRabbit`/`NanoBanana` |
| **실행 (핵심 Body)** | **Claude `Opus 5.5` / `Fable 5.2`** *(별도 세션)* + **Codex `GPT-6.2 Sol/Astra`** *(표적 실행·검증)* | `11.5` / `3.0`* | `5.5` / `2.5` | `3.0` / `1.5` | Vals Terminal-Bench 4.0 1위(Claude 65.15%), 차점(GPT-6.2 Astra 63.13%). *GPT는 Arena 15위 밖·HN 지시준수 감점(-0.5)·Plus 소예산 보정(-1.0) 반영 |

**표 R-1. 세대 교체 대응 재채점 필수 지표:**

| 축 | 필수 지표 (우선순위 순) | 가중 | 비고 |
| :--- | :--- | :--- | :--- |
| **축 1 소통 (Head 선출)** | ① Arena Text — Instruction Following ② Arena Text — Multi-Turn ③ Arena Text — 사용자 주 언어(한국어 등) ④ Scale MultiChallenge | ③은 비영어권 ×1.5 | 커뮤니티 감점 C-1 적용 |
| **축 2 중간 (교량·리서치·검토)** | ① Artificial Analysis Intelligence Index ② Arena Text — Longer Query ③ 작업당 시간·출력 속도(AA) | 각 ×1 | 제조사 장문 문맥 수치는 참고만 |
| **축 3 실행 (핵심 Body)** | ① Vals Terminal-Bench 최신(동일 하네스) ② SWE-Bench Pro 최신(현세대 행 존재 시) ③ 제조사 에이전트 지표(동일 표 타사 비교 한정) | ①② ×1, ③ ×0.5 | 커뮤니티 감점 C-1 적용 |

**표 R-2. 채점 및 역할 배정 규칙:**
- **순위 점수:** 각 지표에서 사용자 요금제로 쓸 수 있는 최고 모델을 골라 1위 3점 / 2위 2점 / 3위 1점 부여. 동점(Arena Elo ≤5점, 신뢰구간 중복, 독립 지표 ≤1%p)은 순위 점수 평균.
- **신선도·미확인·C-1·요금제 보정:** 90일 초과/`Archived` 리더보드 제외; 미확인 지표는 전체 제외 또는 최하위 확정(상위 15위 밖 확인 시 최하위) 명시; 최근 60일 내 서로 다른 공개 스레드 2건↑ 원문 결함 확인 시 해당 축 `-0.5`; 접근 불가 모델 제외 + Head 후보의 토큰 예산이 `소`이면 축 1 `-1.0`.
- **Head 선출 및 동률 해소 (`DEC-25` ①):**
  1. **축 1 최고점 모델군을 Head 1순위로 선정**한다(심층 기술 설계·ECC `/plan`은 필요 시 실행 최강 부서 Body에 공식 `기획·설계 하청`으로 위임).
  2. **1·2위 차이가 1.0점 이내면 동률로 판정**하고, 두 후보의 강점·근거를 나란히 제시해 **사용자가 직접 Head를 선택**하도록 묻는다.
  3. 사용자가 선택을 위임하면 **토큰 예산이 큰 쪽**을 기본값으로 자동 배정하며, 이미 진행 중인 프로젝트의 재판정에서는 전환 비용을 줄이기 위해 **현행 Head 유지**를 우선 권고한다.
  4. 축 3 최고점을 **핵심 실행 Body**, 남은 모델군 중 축 2 최고점을 **중간·교량**으로 배정한다. 같은 AI가 Head와 핵심 실행을 겸하면 **반드시 2세션으로 분리**한다(`DEC-18`).

### 3-1. 구독 요금제 및 토큰 균등 소비 비중 (`DEC-20`)

- 현재 사용 중인 각 AI의 구독 요금제(기본 프로필: `Claude: Max` / `Gemini: Pro` / `GPT(Codex): Plus`) 변동 여부를 확인한다.
- 특정 AI만 조기 고갈되지 않도록 상대 토큰 총량에 비례해 권장 작업 비중(%)을 산정해 `ROSTER.md` §3에 기록한다:
  - 기본 예시: **`Claude Max` (대 · 약 50~60%)** / **`Gemini Pro` (중 · 약 25~30%)** / **`GPT Plus` (소 · 약 15~25%)**.

### 3-2. 회사 조직도 프리셋 선택 및 2축 직교(`직책 × 부서`) 편성 (`DEC-23` ① · `DEC-24` ⑥ · `DEC-25` ②)

- **2축 직교 원칙:** **`지휘 직책(Head / Body)`**과 **`소속 부서`**는 독립적으로 배정한다. 한 Body 세션이 여러 부서를 겸임(부서장)할 수 있으며, 지시서 내에서 네이티브 서브에이전트로 병렬 팬아웃 후 투명 보고한다.
- 프로젝트 성격에 따라 아래 **3종 프리셋** 중 하나를 선택하고, 실제 사용하지 않는 빈 부서는 `ROSTER.md`에서 삭제한다:

| 프리셋 | 부서 구성 | 추천 프로젝트 성격 |
| :--- | :--- | :--- |
| **A. 모듈형 5대 코어 본부 (기본)** | 경영/PM · 기획/총무 · 디자인/에셋 · 전산/개발 · QA/감사 | 대부분의 소·중형 프로젝트 |
| **B. IT 개발 특화** | 경영/PM · 기획/총무 · 디자인/UI · 프론트엔드 · 백엔드/인프라 · QA/테스트 · 보안 | 웹·앱·API 등 코드 산출물 중심 |
| **C. 일반 기업 풀 조직도** | 경영/PM · 기획/전략 · 총무/문서 · 마케팅/콘텐츠 · 디자인/에셋 · 전산/IT · 재무/데이터 · QA/감사 | 문서·콘텐츠·운영 업무가 섞인 비개발 프로젝트 |

---

## Step 4. 협업 허브 생성, 덮어쓰기 방어 및 내비게이션 카드 출력

사용자가 통합 컨펌을 승인하면 아래 순서로 프로젝트를 초기화한다:

1. **기존 파일 덮어쓰기 방어 (필수):**
   - 루트에 `GEMINI.md`, `CLAUDE.md`, `GPT.md`, `.gitignore`, `.gitattributes` 또는 `_ai_hub/`가 이미 존재하면 **절대 임의로 덮어쓰지 않고** 사용자에게 3가지 중 선택받는다: ① 기존 파일 최상단에 라우터 블록/설정 삽입 ② `.bak` 백업 후 교체 ③ 중단.
2. **폴더 및 초기 문서 생성 (`kit/templates/` 단일 정본 사용):**
   - 폴더 생성: `_ai_hub/00_plan/`, `_ai_hub/gemini/{tasks,reports}/`, `_ai_hub/claude/{tasks,reports}/`, `_ai_hub/codex/{tasks,reports}/` *(※ 템플릿은 `kit/templates/`를 직접 참조하므로 `_ai_hub/templates/` 중복 복사 금지)*
   - 생성 파일:
     - `kit/templates/charter_template.md` → `_ai_hub/00_plan/PROJECT_CHARTER.md`
     - `kit/templates/roster_template.md` → `_ai_hub/00_plan/ROSTER.md` *(프리셋·포지셔닝·인사발령표·Mermaid 조직도 작성)*
     - `kit/templates/status_template.md` → `_ai_hub/00_plan/STATUS.md`
     - `kit/templates/contracts_template.md` → `_ai_hub/00_plan/CONTRACTS.md`
     - `kit/templates/decision_log_template.md` → `_ai_hub/00_plan/DECISION_LOG.md`
     - `kit/templates/head_rules.md` → `_ai_hub/00_plan/HEAD_RULES.md` *(이름을 바꿔 복사 · Head 고정 규칙 원문이므로 내용을 고치지 않는다 · `kit/VERSION`이 `4.0.0`이라 이 파일이 없으면 건너뛰고 사용자에게 알린다)*
   - 루트 라우터 배치: `kit/routers/router-GEMINI.md` → `GEMINI.md`, `router-CLAUDE.md` → `CLAUDE.md`, `router-GPT.md` → `GPT.md`
3. **Git 초기화 · 줄바꿈 고정 · 초기 커밋 (사용자 승인 하):**
   - `.gitignore`에 `.kit_tmp*`와 `*.stackdump`를 포함하고, `.gitattributes`에 `contracts/** text eol=lf`를 추가해 Windows/POSIX 간 계약 파일 SHA-256 거짓 불일치를 방지한다.
   - `.git`이 없으면 `git init -b main` 후 **`kit/`, `_ai_hub/`, 루트 라우터, `.gitignore`, `.gitattributes`를 함께 초기 커밋**한다.
4. **인수인계 내비게이션 카드 출력 (필수 — 사용자 혼선 방지):**

```text
============================================================
[AI-Stro v4.0 부트스트랩 완료 — 다음 행동 내비게이션 카드]
============================================================
1. 확정된 조직도(프리셋 <A/B/C>) 및 세션 이름 (100% 세션 분리 원칙):
   - H-01 Head (경영/PM · 소통):       [ <project_name> : <Head AI> / Head ]
   - B-01 Body (<담당 부서> · <단계>): [ <project_name> : <Body1 AI> / Body ]
   - B-02 Body (<담당 부서> · <단계>): [ <project_name> : <Body2 AI> / Body ]
   *(+ 추가 Body가 있으면 기재 / 부서는 ROSTER.md 표·조직도에 기록)*

2. 지금 바로 하실 일 (Head 인수인계):
   ▶ [<Head AI 앱>]에서 새 세션을 열어 이 프로젝트 폴더를 연 뒤 아래 문장을 입력하세요:
     "kit/roles/ROLE_HEAD.md 와 kit/adapters/adapter-<head_ai>.md 를 읽고 Head 시작해"
   ▶ 권장 세션 이름: [ <project_name> : <Head AI> / Head ]

3. Body 앱 실행 시점:
   - 부트스트랩을 진행한 세션은 Body로 재사용하지 말고, Head가 첫 지시서를 발행한 뒤
     각 Body 앱(또는 동일 AI의 별도 세션 2)을 새로 열어 아래 문장을 입력하세요:
     "kit/roles/ROLE_BODY.md 와 kit/adapters/adapter-<body_ai>.md 를 읽고 Body 준비해"
   ▶ 각 Body 권장 세션 이름: [ <project_name> : <Body AI> / Body ]
============================================================
```
