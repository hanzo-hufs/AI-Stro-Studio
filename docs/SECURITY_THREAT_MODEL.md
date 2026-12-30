# AI-Stro Security Threat Model (STRIDE)

본 문서는 AI-Stro (Windows Electron 로컬-퍼스트 멀티-AI 지휘 데스크톱 앱)의 신뢰 경계(Trust Boundaries), STRIDE 위협 분석, 불변 안전 코어를 1페이지로 요약한다.

---

## 1. Trust Boundaries (신뢰 경계)

```text
[ Untrusted Web / External Content ]
        | (HTTPS / MCP responses / GitHub releases)
        v
+-----------------------------------------------------------------------+
|  AI-Stro Electron Main Process (Trusted Orchestrator Core)            |
|  - IPC Guard (origin + Zod strict)     - E-STOP & TOTP Gate           |
|  - OS DPAPI safeStorage                - Secret Redaction (mask.ts)   |
+---+---------------+---------------+---------------+---------------+---+
    | IPC (preload) | spawn(no shell)| stdio / JSON  | HTTPS / WS    | HTTPS
    v               v               v               v               v
[ Renderer UI ] [ Official CLIs ] [ MCP Servers ] [ Mobile/Tablet ] [ Drive / GitHub ]
(Sandboxed,     (Claude/Codex/    (Pinned npx &   (Remote control (Backup OAuth &
 No Node,        Gemini/Copilot/   Local Verify,   & 6-category    Release SHA-256
 Strict CSP)     DeepSeek/Grok)    Env Stripped)   push, TOTP)     Updater)
```

---

## 2. STRIDE Threat Matrix

| STRIDE 축 | 주요 위협 시나리오 | AI-Stro 현재 방어선 (코드 근거) |
| :--- | :--- | :--- |
| **S — Spoofing (위장)** | 악성 웹뷰·외부 페이지가 IPC를 호출하거나 원격 승인 요청을 위조 | `ipc/guard.ts` 발신자 검증, `preview/isolated-view.ts` 비영구 무프리로드 격리 세션, `grok/hook-bridge.ts` 루프백+세션 랜덤 Bearer 토큰, `remote-approval/totp-store.ts` TOTP 및 일회용 WeakMap 토큰 |
| **T — Tampering (변조)** | 업데이터 바이너리 변조, `HEAD_RULES.md` 변조, MCP `npx` 패키지 Rug-Pull, 경로 탈출/심볼릭링크 변조 | `updater/service.ts` `SHA256SUMS.txt` 검증 + GitHub Actions SLSA Provenance, `head-rules/index.ts` SHA-256 고정본 검증, `mcp-toolbox/catalog.ts` 공식 `npx` 버전 고정, `preview/safe-path.ts` `realpath`·`nlink > 1`·UNC/ADS 차단 |
| **R — Repudiation (부인)** | 위험 승인·도구 실행·원격 조작 이력 누락 또는 본문 유출 | `ipc/audit-log.ts` 본문 0바이트 화이트리스트 감사 로그, E-STOP 및 승인 결정 기록 |
| **I — Information Disclosure (정보 유출)** | 자식 CLI/MCP로 내부 토큰·타 AI API 키 상속, 로그/오류에 비밀 평문 노출, 로컬 디스크 토큰 탈취 | `protocol/core/api-token-env.ts` 교차 CLI 키 제거, `mcp-toolbox/policy.ts` `sanitizeMcpChildEnv` 민감 환경변수 제거, `shutdown/mask.ts` `redactSecrets` 마스킹, Windows DPAPI `safeStorage` 암호화 |
| **D — Denial of Service (서비스 거부)** | 렌더러 크래시 무한 재로드, 대용량 파일/RPC 프레임 폭주, MCP 핸드셰이크 행(hang) | `index.ts` 30초 내 최대 2회 자동 재로드 제한, `mcp-toolbox/types.ts` 파일·RPC 상한(`MAX_RPC_FRAME_BYTES`), `connection-test.ts` 타임아웃 및 자식 프로세스 트리 정리 |
| **E — Elevation of Privilege (권한 상승)** | 간접 프롬프트 인젝션으로 자동 쓰기·명령 실행 승격, 렌더러 웹 권한(카메라/마이크) 획득, 셸 명령 주입 | `failover/approval-triage.ts` + `chat/chat-service.ts` 오염 턴 승인 승격(`web-content-tainted`), `failover/web-lookup-guard.ts`, `mcp-toolbox/policy.ts` 외부 MCP 쓰기 fail-closed 승인, `index.ts` `setPermissionRequestHandler`/`setPermissionCheckHandler` 전면 거부, `code-block-runner.ts` `shell: false` |

---

## 3. Immutable Safety Core (불변 안전 코어)

1. **Zero Secret Persistence for AI Keys:** AI 공급자 API 키는 앱 설정 파일이나 `--mcp-config` JSON에 저장하지 않는다.
2. **Fail-Closed External Actions:** 외부 MCP 쓰기 도구, 오염 턴 이후 쓰기 행동, E-STOP 활성 상태, 허용 창 밖 Computer Use 요청은 모두 기본 거부/승인 대기로 동작한다.
3. **Strict Renderer Sandbox:** 렌더러는 `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` 및 메인 세션 권한 전면 거부를 유지한다.
4. **Public Hygiene Gate:** 공개 배포 전 `app/scripts/verify-public-hygiene.mjs`와 CI(`security.yml`, `release.yml`, `dependabot.yml`)로 비밀·로컬 경로·라이선스·취약점을 자동 검증한다.
