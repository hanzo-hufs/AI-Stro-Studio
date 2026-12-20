import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT, BLOCKED_LOG, RUN_BASE, SHARED_ENV } from './paths';

/**
 * 실행 전 1회 준비.
 * - 빌드본(dist) 존재 확인: 없으면 어떤 명령이 필요한지 알려 주고 멈춘다.
 * - 실제 AI CLI(claude.exe · agy.exe · codex.cmd)가 절대 실행되지 않도록 막는 대역 실행 파일을 공용 임시 폴더에 만든다(DEC-12).
 *   이 폴더는 PATH에서 사용자의 실제 PATH(레지스트리 PATH 포함)보다 앞에 놓이므로, 테스트가 가짜 CLI를 지우더라도
 *   실제 CLI까지 내려가지 않는다.
 *   - claude.exe · agy.exe: node.exe 사본. `--version` 은 버전을 내고 끝나고, CLI 인자(`--model` 등)로 부르면 "bad option"으로 즉시 종료한다.
 *     용량이 커서(수십 MB) 테스트마다 만들지 않고 실행당 한 번만 만든다.
 *   - codex.cmd: 실행 사실을 blocked.log 에 남기고 즉시 종료한다(평소에는 테스트별 가짜 codex.cmd 가 먼저 잡혀 실행되지 않는다).
 */
function linkOrCopy(source: string, target: string): void {
  try {
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

/** 중간에 죽은 이전 실행이 남긴 임시 폴더(shared-* · run-*)를 치운다. 다른 실행과 겹치지 않도록 충분히 오래된 것만. */
const STALE_MS = 6 * 60 * 60 * 1000;
function removeStaleRuns(): void {
  for (const name of readdirSync(RUN_BASE)) {
    if (!name.startsWith('shared-') && !name.startsWith('run-')) continue;
    const dir = path.join(RUN_BASE, name);
    try {
      if (Date.now() - statSync(dir).mtimeMs > STALE_MS) rmSync(dir, { recursive: true, force: true });
    } catch {
      // 잠겨 있으면 다음 실행에서 다시 시도한다.
    }
  }
}

export default function globalSetup(): void {
  if (process.platform !== 'win32') throw new Error('AI-Stro E2E는 Windows에서만 실행합니다.');
  for (const built of ['dist/src/main/index.js', 'dist/src/preload/index.js', 'dist/renderer/index.html']) {
    if (!existsSync(path.join(APP_ROOT, built))) {
      throw new Error(`빌드본이 없습니다(${built}). 먼저 app/ 에서 "npm run build"를 실행하세요.`);
    }
  }
  mkdirSync(RUN_BASE, { recursive: true });
  removeStaleRuns();
  const shared = mkdtempSync(path.join(RUN_BASE, 'shared-'));
  for (const name of ['claude.exe', 'agy.exe', 'copilot.exe', 'gh.exe']) linkOrCopy(process.execPath, path.join(shared, name));
  for (const name of ['codex.cmd', 'copilot.cmd']) {
    writeFileSync(path.join(shared, name), `@echo off\r\necho blocked>>"%~dp0${BLOCKED_LOG}"\r\necho [AI-Stro E2E] real CLI blocked\r\nexit /b 97\r\n`, 'latin1');
  }
  process.env[SHARED_ENV] = shared;
}
