import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

/**
 * Playwright Electron E2E(TASK-020).
 * - 브라우저를 내려받지 않는다: 설치된 electron 바이너리로 app/ 빌드본을 직접 띄운다(tests/e2e/support/harness.ts).
 * - 산출물(스크린샷·실패 기록)은 저장소 밖 OS 임시 폴더에 둔다 → 저장소에 test-results/ 가 생기지 않는다.
 * - 실제 창 하나를 차례로 조작하므로 병렬 실행하지 않는다.
 */
export const E2E_OUTPUT_DIR = path.join(os.tmpdir(), 'aistro-e2e', 'output');

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: E2E_OUTPUT_DIR,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 150_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalSetup: './tests/e2e/support/global-setup.ts',
  globalTeardown: './tests/e2e/support/global-teardown.ts',
});
