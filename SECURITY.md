# Security Policy / 보안 정책

## Supported Versions / 지원 버전

| Version / 버전 | Supported / 보안 패치 지원 |
| :--- | :---: |
| `1.12.x` (latest / 최신) | ✅ Yes |
| `< 1.12.0` | ❌ No (upgrade to latest / 최신 버전 업그레이드 권장) |

---

## Reporting a Vulnerability / 취약점 비공개 제보 절차

**English:**
Please **do NOT** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

1. Use **GitHub Private Vulnerability Reporting** (`Security` tab → `Advisories` → `Report a vulnerability`) on this repository.
2. Include the affected component/file, reproduction steps, impact assessment, and any suggested mitigation.
3. Do not include real API keys, tokens, or personal credentials in your report.

**한국어:**
보안 취약점은 공개 GitHub 이슈, 토론, PR에 게시하지 마세요.

1. 본 저장소의 **GitHub Private Vulnerability Reporting** (`Security` 탭 → `Advisories` → `Report a vulnerability`)을 통해 비공개로 제보해 주세요.
2. 영향받는 모듈/파일 경로, 재현 절차, 예상 영향 범위, 완화 방안을 함께 적어 주세요.
3. 제보 본문에 실제 API 키, 봇 토큰, 개인 인증정보를 포함하지 마세요.

---

## Response SLA / 응답 및 조치 목표 일정

| Stage / 단계 | Target SLA / 목표 시간 |
| :--- | :--- |
| Initial acknowledgement / 접수 확인 | Within 48 hours / 48시간 이내 |
| Triage & severity assessment / 분류 및 심각도 판정 | Within 5 business days / 영업일 5일 이내 |
| Critical / High fix release / 치명·높음 패치 배포 | Within 14 days / 14일 이내 (최우선 처리) |
| Coordinated public disclosure / 공개 공지 | After patch release or 90 days / 패치 배포 후 또는 최대 90일 |

---

## AI-Stro Security Boundaries / AI-Stro 보안 경계 요약

AI-Stro is a local-first Windows Electron desktop orchestrator for official AI CLIs. Its defense-in-depth boundaries include:

- **Electron Renderer Isolation:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP, `will-navigate` / `setWindowOpenHandler` restrictions, and explicit denial of main-session web permission requests (`setPermissionRequestHandler` / `setPermissionCheckHandler`).
- **IPC Validation:** Strict channel allowlist in preload, sender-origin verification, and Zod schema validation in the main process (`app/src/main/ipc/guard.ts`).
- **Child CLI & MCP Isolation:** `shell: false` process spawning, cross-CLI & internal token stripping (`api-token-env.ts`, `mcp-toolbox/policy.ts`), version-pinned official `npx` MCP presets (`mcp-toolbox/catalog.ts`), and fail-closed approval for external MCP write tools.
- **Secret Handling:** Secrets such as TOTP and Drive OAuth tokens are encrypted via OS DPAPI (`safeStorage`). AI provider API keys are never persisted by AI-Stro and are masked in logs/transcripts (`shutdown/mask.ts`).
- **Safety Core:** Emergency stop (E-STOP), web-taint escalation for indirect prompt injection, TOTP verification for high-risk remote approvals, and SHA-256 verification for release updates (`updater/service.ts`).

For the full trust-boundary analysis, see [docs/SECURITY_THREAT_MODEL.md](docs/SECURITY_THREAT_MODEL.md).
