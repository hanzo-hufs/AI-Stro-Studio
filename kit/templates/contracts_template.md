# 프로젝트 계약 등록부 (CONTRACTS) — AI-Stro v4.0

> **관리 규칙:** 이 파일은 **`ROSTER.md`에 지정된 Head 세션만 단독으로 수정**합니다. 모든 Body 세션은 읽기 전용으로만 참고합니다.
> **계약 선행 원칙 (`DEC-24` ②):** 경계(API·타입·데이터 스키마·디자인 토큰 등)마다 정본 계약 파일은 하나입니다. 구현 Body는 계약 파일을 직접 고치지 않고 보고서 §6으로 변경을 요청하며, Head가 별도의 `S` 크기 계약 변경 지시서를 발행해 `검수완료`된 뒤에만 해시와 버전을 갱신합니다.
> **정본 바이트 규격 (`TASK-010` 실측 반영):** 정본 계약 파일은 `contracts/**` 내 **UTF-8 무 BOM(no BOM) · LF(`\n`) 줄바꿈**의 실제 원시 바이트로 유지합니다. `.gitattributes`의 `contracts/** text eol=lf`는 Git 체크아웃 필터만 보호하며, Windows 에디터나 PowerShell `Set-Content`가 CRLF로 직접 저장하면 작업 트리 diff가 없어도 원시 SHA-256이 달라집니다.

- **프로젝트명:** <프로젝트명>
- **적용 키트 버전:** `AI-Stro v4.0`
- **등록부 리비전:** `rev-1` *(Head가 편집할 때마다 +1 — `STATUS.md` 스냅샷과 엇갈림 감지용)*
- **최종 업데이트:** YYYY-MM-DD HH:MM (KST)

---

## 1. 계약 등록표

| 계약 ID | 계약 파일 | 버전 | SHA-256 (64자 소문자) | 확정 작업 | 상태 (`고정`/`변경중`/`폐기`) | 소비 작업 (의존 지시서) | 비고 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| *(없음)* | - | - | - | - | - | - | 계약 파일 확정 후 Head가 등록 |

---

## 2. 정본 검증 · 해시 계산 · 상태 전이 규칙

- **Head 등록 전 정본 검증 (필수):** Head는 계약을 `고정`으로 등록하기 전 반드시 **원시 바이트 BOM 없음 + CR(`\r`) 0개**를 확인하고 아래 명령으로 소문자 SHA-256을 기록한다.
  - Windows (PowerShell — BOM/CR 검사 + SHA-256 일괄):
    ```powershell
    $b = [IO.File]::ReadAllBytes('<계약 파일 경로>')
    $hasBom = ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF)
    $hasCr  = ($b -contains 0x0D)
    $sha    = (Get-FileHash -Algorithm SHA256 -LiteralPath '<계약 파일 경로>').Hash.ToLowerInvariant()
    "BOM=$hasBom CR=$hasCr SHA256=$sha"
    ```
  - macOS / Linux (POSIX): `python3 -c "import hashlib,pathlib; b=pathlib.Path('<계약 파일 경로>').read_bytes(); print('BOM=',b.startswith(b'\xef\xbb\xbf'),'CR=',(13 in b),'SHA256=',hashlib.sha256(b).hexdigest())"`
- **소비 Body Pre-Flight 규칙 (`P-4`):** 소비 Body는 **계약 ID · 경로 · 버전 · `고정` 상태 · BOM/CR 없음 · 3자 SHA-256 일치**를 모두 확인한다. 불일치 시 소비 Body가 계약 파일을 직접 수정하거나 줄바꿈을 정규화해 통과시키지 말고, 즉시 짧은 `차단됨` 보고서로 Head에 형식·해시 불일치를 보고한다.
- **상태 사전:**
  - `고정`: 계약 작업이 `검수완료`되고 정본 형식 검증을 통과해 소비 작업(`D1`) 발행·대기칸 배치가 허용된 상태.
  - `변경중`: 계약 변경 요청이 승인되어 계약 수정 `S` 작업이 진행 중인 상태. Head는 상태를 `변경중`으로 바꾸고 영향 소비 작업의 `STATUS.md` 상태를 모두 `보류`로 전파(`X-1`)한 뒤, 진행 중이던 소비 Body의 체크포인트 마감 보고를 확인하고 계약 파일을 갱신한다.
  - `폐기`: 더 이상 사용하지 않는 계약.
