# AI-Stro v5.0 앱 개발 안내 (`app/`)

AI-Stro Conductor Studio의 Windows 데스크톱 앱 소스입니다. 지금은 부팅 확인용 최소 셸만 들어 있고, PTY 세션 관리자·워처·체이닝 엔진·7화면 UI는 후속 작업에서 구현합니다.

## 1. 스크립트

모든 명령은 `app/` 폴더에서 실행합니다.

| 명령 | 하는 일 |
| :--- | :--- |
| `npm install` | 의존성 설치. Electron 실행 파일은 처음 `require('electron')` 시 자동으로 내려받습니다(npm 11 `allowScripts`가 설치 스크립트를 막아도 동작). 수동 설치: `node node_modules/electron/install.js` |
| `npm run typecheck` | main·preload·renderer·테스트/설정 파일 전체 TS 검사 (`tsconfig.main/renderer/tools.json`) |
| `npm run build` | main·preload·contracts를 `tsc`로 `dist/src/main`, `dist/src/preload`, `dist/contracts`에 컴파일하고, renderer를 Vite로 `dist/renderer`에 번들링 |
| `npm test` | Vitest 단위 테스트 (`tests/unit/**/*.test.ts`) |
| `npm start` | 빌드된 앱 실행 (`npm run build` 먼저) |
| `npm run smoke:pty` | Electron 런타임(`ELECTRON_RUN_AS_NODE=1`)에서 `node-pty` 로드 + ConPTY `echo` 실행 확인 |
| `npm run smoke:app` | 창을 띄우지 않고 실제 Electron 앱을 부팅해 렌더러 렌더링·Pretendard 로드·메인 프로세스 `node-pty` 동작을 확인하고 종료 |
| `npm run dev:renderer` | 렌더러만 Vite 개발 서버로 실행 (`http://localhost:5173`). Electron에 붙이려면 `VITE_DEV_SERVER_URL`을 지정하고 `npm start` |
| `npm run rebuild:native` | `node-pty`를 Electron ABI로 다시 빌드 (현재는 N-API 사전 빌드라 필요 없음) |
| `npm run dist:win` | `electron-builder`로 Windows 설치본(NSIS)·포터블 생성 → `release/` |

## 2. 설치된 핵심 버전 (2026-12-10 실측)

| 구분 | 패키지 | 버전 |
| :--- | :--- | :--- |
| 런타임 | `electron` | 45.7.0 (Chromium 156.0.8078.129, 내장 Node 24.23.0, `modules` 150) |
| 런타임 | `node-pty` | 1.1.0 (N-API 10 사전 빌드 `prebuilds/win32-x64`, 리빌드 불필요) |
| 렌더러 | `react` / `react-dom` | 19.3.1 / 19.3.1 |
| 터미널 | `@xterm/xterm` | 6.0.0 |
| 터미널 | `@xterm/addon-fit` · `addon-webgl` · `addon-search` · `addon-unicode11` | 0.11.0 · 0.19.0 · 0.16.0 · 0.9.0 |
| 감시·검증 | `chokidar` / `zod` | 6.0.1 / 4.6.7 |
| 폰트 | `pretendard` | 1.3.9 (`resources/fonts/PretendardVariable.woff2` 동봉, SIL OFL 1.1) |
| 빌드 | `vite` / `@vitejs/plugin-react` | 8.4.2 / 6.3.1 |
| 빌드 | `typescript` | 7.0.2 |
| 빌드 | `electron-builder` / `@electron/rebuild` | 26.18.0 / 4.2.1 |
| 테스트 | `vitest` / `@playwright/test` | 5.1.2 / 1.65.2 (Playwright 브라우저는 아직 내려받지 않음) |
| 타입 | `@types/node` / `@types/react` / `@types/react-dom` | 26.6.12 / 19.3.3 / 19.3.0 |

호스트 개발 환경: Node 26.13.1, npm 11.20.0, Windows 10 Pro 19045 x64.

## 3. 폴더 구조

```text
app/
├─ contracts/          계약 정본 C-01~C-06 (LF 고정: .gitattributes)
├─ resources/fonts/    PretendardVariable.woff2 + Pretendard-LICENSE.txt
├─ scripts/            스모크 실행기 (.cjs)
├─ src/main/           Electron 메인 프로세스
├─ src/preload/        contextBridge (sandbox preload)
├─ src/renderer/       React 렌더러 (Vite root)
├─ src/shared/         main·preload·renderer 공용 타입
└─ tests/              unit / fixtures / e2e
```

## 4. 보안 기본값

- `BrowserWindow`는 `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`로 만듭니다 (`src/main/window-options.ts`).
- 렌더러는 Node에 접근하지 못하고, preload가 `window.aiStro`로 노출한 값만 씁니다.
- `index.html` CSP는 `'self'`만 허용합니다(외부 CDN·인라인 스크립트 없음). 개발 서버에서만 React Refresh 때문에 CSP 메타 태그를 뺍니다(`vite.config.ts`).
- 새 창 열기와 외부 페이지 이동은 막혀 있습니다.
- `node-pty`는 메인 프로세스에서만 씁니다. 배포본에서는 `asarUnpack`으로 asar 밖에 둡니다(`electron-builder.yml`).

## 5. 산출물 프리뷰 칸 확장 구조 (메모)

DEC-29 ④·DEC-30의 다재다능 산출물 프리뷰 칸은 **뷰어 플러그인 레지스트리**로 확장합니다. 보고서 §3에서 감지한 산출물 경로를 확장자·MIME으로 판별해 맞는 뷰어를 고릅니다.

| 뷰어 | 대상 | 구현 방향 |
| :--- | :--- | :--- |
| WEB | `http://localhost:*`, `.html` | 격리된 `<webview>` 또는 별도 `WebContentsView`, 로컬호스트만 허용 |
| PDF | `.pdf` | Chromium 내장 PDF 뷰어 |
| 이미지 | `.png` `.jpg` `.webp` `.gif` `.svg` (NanoBanana RGBA 포함) | 갤러리, 투명 배경 체커보드 |
| Markdown | `.md` | 렌더 + 원문 토글, HTML 정화 필수 |
| 3D 모델 | `.glb` `.gltf` `.obj` `.stl` | WebGL 뷰어(예: three.js 로더) — 궤도 카메라·조명 프리셋, 대용량은 지연 로드 |

레지스트리 계약(안):

```ts
interface PreviewViewer {
  id: string;                        // 'web' | 'pdf' | 'image' | 'markdown' | 'model3d' ...
  matches(file: { path: string; mime?: string }): boolean;
  mount(host: HTMLElement, file: { path: string }): () => void; // 정리 함수 반환
}
```

뷰어는 렌더러에서만 동작하고, 파일 읽기는 preload를 거친 메인 프로세스 IPC로 허용 경로만 엽니다. 정본 계약은 C-02(IPC)·C-05(UI 토큰)에서 확정합니다.

## 6. 알려진 사항

- `vite.config.ts`·`vitest.config.ts`가 CommonJS 패키지 안의 ESM 문법이라 Vite 8이 `configLoader: 'native'` 경고를 냅니다. 빌드·테스트 결과에는 영향이 없습니다. 메인 프로세스를 CommonJS로 내보내기 때문에 `package.json`에 `"type": "module"`을 넣지 않았습니다.
- `npm install` 시 `node-pty`, `electron-winstaller`의 설치 스크립트가 `allowScripts` 미승인으로 건너뛰어집니다. `node-pty`는 사전 빌드가 있어 동작에 문제가 없습니다.
- `.gitattributes`의 `app/ export-ignore`는 디렉터리 단위로 적용됩니다. `git check-attr export-ignore -- app/`는 `set`이지만 하위 파일 경로(`app/package.json`)는 `unspecified`로 나옵니다(git의 끝 슬래시 패턴 규칙). 릴리즈 아카이브에서는 디렉터리째 빠집니다.

## 7. v1.1 권한대행·능동적 처리 계약

- `C-02 v2.4.0`: Head 권한대행·복귀·상태 변경을 포함한 **64채널** 계약.
- `C-07 v1.2.0`: `handover` 턴 출처, `failover-return` 종료 사유, `proactive` 권한 모드 계약.
- Head 권한대행의 상태 전이, 세션 격리, `chain-bridge` 단일 지휘권 라우팅, 인계 브리핑·기록 및 `proactive` 승인 규칙은 [`docs/design/v1.1/head-failover-and-proactive-protocol.md`](../docs/design/v1.1/head-failover-and-proactive-protocol.md)에 정리되어 있습니다.
- 픽스처 계약·불변 조건 테스트는 `app/`에서 `npx.cmd vitest run tests/unit/failover/fixtures-smoke.test.ts --maxWorkers=4`로 실행합니다.
