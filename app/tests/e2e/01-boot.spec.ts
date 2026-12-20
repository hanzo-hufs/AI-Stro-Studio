/**
 * 시나리오 1 · 부팅 · 폰트 · IPC 보안 경계(TASK-020 REQ-2 ①).
 */
import path from 'node:path';
import { expect, test, type BridgeWindow } from './support/harness';
import type { PageWindow } from './support/page-dom';

test('부팅: 창 제목 · Pretendard 로드 · IPC 브리지 노출과 허용 목록 밖 채널 거부', async ({ aistro }) => {
  const { app, page } = aistro;

  // 격리 확인: 앱이 쓰는 userData가 임시 폴더이고 사용자의 실제 %APPDATA%\AI-Stro 가 아니다.
  const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  expect(path.resolve(userData).toLowerCase()).toBe(path.resolve(aistro.userDataDir).toLowerCase());
  expect(userData.toLowerCase()).not.toContain(`${path.sep}roaming${path.sep}ai-stro`);

  await expect(page).toHaveTitle('AI-Stro');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle())).toBe('AI-Stro');

  // 동봉 Pretendard @font-face 가 실제로 'loaded' 상태인지(document.fonts.check 는 미선언 글꼴도 true 를 줄 수 있다).
  const fontLoaded = await page.evaluate(async () => {
    const { document } = globalThis as unknown as PageWindow;
    await document.fonts.load('16px "Pretendard Variable"', '가나다 AI-Stro');
    return [...document.fonts].some((f) => f.family.includes('Pretendard') && f.status === 'loaded');
  });
  expect(fontLoaded).toBe(true);
  expect(await page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    return w.getComputedStyle(w.document.body).fontFamily;
  })).toContain('Pretendard');
  expect(await page.evaluate(() => (globalThis as unknown as PageWindow).document.documentElement.lang)).toBe('ko');

  // 렌더러 보안 경계: Node 접근 불가, preload 브리지만 노출.
  const boundary = await page.evaluate(async () => {
    const w = globalThis as unknown as Record<string, unknown>;
    const ipc = (globalThis as unknown as BridgeWindow).aiStro?.ipc;
    const outcome = (fn: () => unknown): string => {
      try {
        fn();
        return 'no-throw';
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    const loose = ipc as unknown as { invoke(c: string, r: unknown): unknown; send(c: string, p: unknown): void; on(c: string, l: unknown): unknown };
    return {
      hasRequire: typeof w['require'] !== 'undefined',
      hasProcess: typeof w['process'] !== 'undefined',
      exposed: !!ipc && typeof ipc.invoke === 'function' && typeof ipc.send === 'function' && typeof ipc.on === 'function',
      frozen: Object.isFrozen(ipc),
      roundTrip: ipc ? await ipc.invoke('queue:list', {}).then((r) => Array.isArray(r.items)) : false,
      badInvoke: outcome(() => loose.invoke('shell:exec', {})),
      badSend: outcome(() => loose.send('session:output', {})),
      badOn: outcome(() => loose.on('project:create', () => undefined)),
      badListener: outcome(() => loose.on('session:state', 'not-a-function')),
    };
  });
  expect(boundary.hasRequire).toBe(false);
  expect(boundary.hasProcess).toBe(false);
  expect(boundary.exposed).toBe(true);
  expect(boundary.frozen).toBe(true);
  expect(boundary.roundTrip).toBe(true);
  expect(boundary.badInvoke).toContain('허용되지 않은 invoke 채널');
  expect(boundary.badSend).toContain('허용되지 않은 send 채널');
  expect(boundary.badOn).toContain('허용되지 않은 event 채널');
  expect(boundary.badListener).not.toBe('no-throw');

  // CSP 메타가 배포 빌드에 그대로 들어 있다.
  const csp = await page.evaluate(() => (globalThis as unknown as PageWindow).document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("object-src 'none'");

  // 외부 이동·새 창 차단: window.open 은 창을 만들지 못한다.
  expect(await page.evaluate(() => (globalThis as unknown as PageWindow).open('https://example.com/') === null)).toBe(true);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // 첫 실행(프로젝트 없음): 가짜 CLI로 진단을 통과하면 3단계 마법사가 바로 열린다.
  await expect(page.getByRole('dialog', { name: '새 프로젝트 만들기' })).toBeVisible();
  await expect(page.getByText('단계 1 / 3 · 폴더 · 방식')).toBeVisible();
  expect(aistro.errorLog()).toEqual([]);
});

test('하네스 자가 점검: 콘솔 오류 · 처리되지 않은 예외 · CSP 위반이 생기면 실제로 잡아낸다', async ({ aistro }) => {
  const { page, diagnostics } = aistro;
  expect(diagnostics.unexpected(), '부팅 직후에는 오류가 없다').toEqual([]);

  await page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    console.error('E2E 자가 점검용 콘솔 오류');
    setTimeout(() => {
      throw new Error('E2E 자가 점검용 예외');
    }, 0);
    // 인라인 스크립트는 CSP(script-src 'self')가 막는다.
    const script = w.document.createElement('script');
    (script as unknown as { textContent: string }).textContent = 'globalThis.__aistroInlineRan = true;';
    w.document.body.appendChild(script);
    script.remove();
  });

  await expect.poll(() => diagnostics.consoleErrors.some((line) => line.includes('E2E 자가 점검용 콘솔 오류'))).toBe(true);
  await expect.poll(() => diagnostics.pageErrors.some((line) => line.includes('E2E 자가 점검용 예외'))).toBe(true);
  await expect
    .poll(async () => {
      await aistro.drainCspEvents();
      return diagnostics.cspViolations.some((line) => line.startsWith('securitypolicyviolation: script-src'));
    })
    .toBe(true);
  expect(await page.evaluate(() => (globalThis as unknown as { __aistroInlineRan?: boolean }).__aistroInlineRan === true), '막힌 스크립트는 실행되지 않았다').toBe(false);
  const kinds = new Set(diagnostics.unexpected().map((line) => line.slice(0, line.indexOf(']') + 1)));
  expect([...kinds].sort()).toEqual(['[console.error]', '[csp]', '[pageerror]']);

  // 일부러 낸 오류이므로 비운다(비우지 않으면 픽스처가 이 테스트를 실패시킨다 = 수집이 판정으로 이어진다는 뜻).
  diagnostics.clearRendererErrors();
});
