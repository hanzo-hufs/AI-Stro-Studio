/**
 * TASK-731: 데스크톱 창·세션·미리보기 화면의 반응성 최적화 회귀 테스트.
 * 순수 함수는 Node에서, 실제 DOM이 필요한 동작(다시 그리기·초안 저장·윈도잉·이미지)은 Chromium에서 확인한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedChatEvent } from '../src/contracts/protocol-engine';
import { getLedger, activateLedgerProject, LEDGER_PROJECT_LIMIT, recordLedgerEvent, resetLedgerStore } from '../src/renderer/data/reportLedger';
import { PROCESSED_HEAD_TURN_LIMIT, rememberProcessedHeadTurn } from '../src/renderer/data/useRoleRetirement';
import { createChatEventQueue, keepRecordIfSame, pruneIssued } from '../src/renderer/data/useStudio';
import { sessionStagePropsEqual } from '../src/renderer/components/session/SessionStage';
import { sameActivityGroup } from '../src/renderer/components/session/NativeChatView';
import { ROW_WINDOW_MIN, rowWindow } from '../src/renderer/components/preview/RichFileViewers';
import { keepSettledChats } from '../src/renderer/components/shell/Studio';
import { emptyChatView } from '../src/renderer/logic/chat-stream';

const renderer = new URL('../src/renderer/', import.meta.url);
const readRenderer = (path: string) => readFileSync(new URL(path, renderer), 'utf8');

const TOUCHED = [
  'data/useStudio.ts',
  'data/reportLedger.ts',
  'data/useRoleRetirement.ts',
  'components/shell/Studio.tsx',
  'components/shell/OrgSidebar.tsx',
  'components/shell/Inspector.tsx',
  'components/session/SessionStage.tsx',
  'components/session/NativeChatView.tsx',
  'components/session/Composer.tsx',
  'components/session/RawTerminal.tsx',
  'components/preview/viewers.tsx',
  'components/preview/RichFileViewers.tsx',
  'components/preview/LibraryList.tsx',
  'components/views/ActivityView.tsx',
] as const;

const event = (type: string, seq: number): NormalizedChatEvent => ({ type, seq, turnId: 't1', text: `${seq}` }) as unknown as NormalizedChatEvent;

describe('REQ-1 상태 참조 보존과 프레임 병합', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('제거할 작업이 없으면 배정 목록의 참조를 그대로 돌려준다', () => {
    const issued = [{ taskId: 'TASK-001' }, { taskId: 'TASK-002' }] as unknown as Parameters<typeof pruneIssued>[0];
    expect(pruneIssued(issued, new Set(['TASK-999']))).toBe(issued);
    expect(pruneIssued(issued, new Set(['TASK-001'])).map((task) => task.taskId)).toEqual(['TASK-002']);
    const states = { a: 'BUSY', b: 'IDLE' };
    expect(keepRecordIfSame(states, { a: 'BUSY', b: 'IDLE' })).toBe(states);
    expect(keepRecordIfSame(states, { a: 'BUSY' })).toEqual({ a: 'BUSY' });
  });

  it('글자 조각은 한 프레임에 한 번만 반영하고 순서를 지킨다', () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0; });
    const commit = vi.fn();
    const queue = createChatEventQueue(commit);
    for (let seq = 1; seq <= 50; seq += 1) queue.push('p:head', [event('text.delta', seq)]);
    queue.push('p:body', [event('thinking.delta', 1)]);
    expect(commit).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    frames[0]!();
    expect(commit).toHaveBeenCalledTimes(1);
    const batch = commit.mock.calls[0]![0] as ReadonlyMap<string, readonly NormalizedChatEvent[]>;
    expect(batch.get('p:head')!.map((item) => (item as unknown as { seq: number }).seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(batch.get('p:body')).toHaveLength(1);
  });

  it('승인·상태 이벤트는 모아 둔 조각과 함께 즉시 반영하고, 프레임이 없는 환경에서도 즉시 반영한다', () => {
    const commit = vi.fn();
    const queue = createChatEventQueue(commit);
    queue.push('p:head', [event('text.delta', 1)]);
    expect(commit).toHaveBeenCalledTimes(1);

    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    queue.push('p:head', [event('text.delta', 2)]);
    expect(commit).toHaveBeenCalledTimes(1);
    queue.push('p:head', [event('approval.requested', 3)]);
    expect(commit).toHaveBeenCalledTimes(2);
    const batch = commit.mock.calls[1]![0] as ReadonlyMap<string, readonly NormalizedChatEvent[]>;
    expect(batch.get('p:head')!.map((item) => item.type)).toEqual(['text.delta', 'approval.requested']);
  });

  it('스트리밍 중인 글만 바뀌면 배정 보드가 쓰는 대화 참조를 유지한다', () => {
    const view = (markdown: string, streaming: boolean) => ({
      ...emptyChatView('BUSY'),
      items: [{ kind: 'assistant', id: 'a1', at: '', turnId: 't1', markdown, streaming }],
    }) as unknown as ReturnType<typeof emptyChatView>;
    const first = { head: view('가', true) };
    expect(keepSettledChats(first, { head: view('가나', true) })).toBe(first);
    const done = { head: view('가나', false) };
    expect(keepSettledChats(first, done)).toBe(done);
  });

  it('보고서 장부는 16개, 처리한 Head 턴은 500개까지만 남긴다', () => {
    resetLedgerStore();
    const report = (taskId: string) => ({ type: 'report.state', taskId, ai: 'claude', state: 'COMPLETE' }) as unknown as Parameters<typeof recordLedgerEvent>[1];
    activateLedgerProject('p0');
    for (let i = 0; i <= LEDGER_PROJECT_LIMIT + 3; i += 1) recordLedgerEvent(`p${i}`, report('TASK-001'), 1);
    const kept = Array.from({ length: LEDGER_PROJECT_LIMIT + 4 }, (_, i) => `p${i}`).filter((id) => getLedger(id) !== getLedger('없음'));
    expect(LEDGER_PROJECT_LIMIT).toBe(16);
    expect(kept).toHaveLength(16);
    expect(kept).toContain('p0');
    expect(kept).not.toContain('p1');
    resetLedgerStore();

    const processed = new Set<string>();
    for (let i = 0; i < PROCESSED_HEAD_TURN_LIMIT + 20; i += 1) rememberProcessedHeadTurn(processed, `t${i}`, PROCESSED_HEAD_TURN_LIMIT);
    expect(PROCESSED_HEAD_TURN_LIMIT).toBe(500);
    expect(processed.size).toBe(500);
    expect(processed.has('t0')).toBe(false);
    expect(processed.has('t519')).toBe(true);
  });

  it('숨긴 대화 무대만 건너뛰고 보이는 무대·터미널·세션 교체는 다시 그린다', () => {
    const items = [{ kind: 'user', id: 'u1' }];
    const base = {
      slot: 'hidden', surface: 'chat', terminalId: null, ipc: null, theme: 'nocturne',
      session: { key: 'head', sessionId: 's1' }, view: { ...emptyChatView(), items },
    } as unknown as Parameters<typeof sessionStagePropsEqual>[0];
    const streamed = { ...base, view: { ...base.view } };
    expect(sessionStagePropsEqual(base, streamed)).toBe(true);
    expect(sessionStagePropsEqual({ ...base, slot: 'first' }, { ...streamed, slot: 'first' })).toBe(false);
    expect(sessionStagePropsEqual(base, { ...streamed, slot: 'first' })).toBe(false);
    expect(sessionStagePropsEqual({ ...base, surface: 'terminal' }, { ...streamed, surface: 'terminal' })).toBe(false);
    expect(sessionStagePropsEqual(base, { ...streamed, terminalId: 'term-1' })).toBe(false);
    expect(sessionStagePropsEqual(base, { ...streamed, session: { ...base.session, sessionId: 's2' } })).toBe(false);
  });

  it('도구 묶음은 앞쪽 항목이 늦게 끝나도 다시 그린다', () => {
    const [a, b] = [{ id: 'a' }, { id: 'b' }];
    const group = (items: unknown[]) => ({ id: 'g', items }) as unknown as Parameters<typeof sameActivityGroup>[0];
    expect(sameActivityGroup(group([a, b]), group([a, b]))).toBe(true);
    expect(sameActivityGroup(group([a, b]), group([{ id: 'a' }, b]))).toBe(false);
  });

  it('Inspector 메모 높이 측정에는 의존성 배열이 있고, 우측 창 폭은 CSS 변수와 프레임으로 바꾼다', () => {
    const inspector = readRenderer('components/shell/Inspector.tsx');
    expect(inspector).toMatch(/useMeasureLayoutEffect\(\(\) => \{\s*applyMemoHeight\(\);\s*\}, \[memoDraft, editingMemoId, editingMemoDraft, [^\]]+\]\);/);
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain("setProperty('--aistro-right-pane-w'");
    expect(readRenderer('components/shell/OrgSidebar.tsx')).toContain('{(hovered || focused) && <QuotaPopover');
    expect(readRenderer('components/session/RawTerminal.tsx')).toContain('REFIT_DEBOUNCE_MS = 60');
  });
});

describe('REQ-2 줄 윈도잉 범위', () => {
  it('짧은 파일은 전부 그리고, 긴 파일은 화면 주변만 그리며 끝까지 닿는다', () => {
    expect(rowWindow(ROW_WINDOW_MIN, 20, 0, 480)).toEqual({ start: 0, end: ROW_WINDOW_MIN });
    for (const top of [0, 1_000, 55_555, 99_999_999]) {
      const { start, end } = rowWindow(5_000, 20, top, 480);
      expect(end - start).toBeLessThanOrEqual(90);
      const first = Math.min(Math.floor(top / 20), 5_000 - 24);
      expect(start).toBeLessThanOrEqual(first);
      expect(end).toBeGreaterThanOrEqual(first + 24);
    }
    expect(rowWindow(5_000, 20, 99_999_999, 480).end).toBe(5_000);
  });
});

it('DEC-33: 수정한 파일에 인라인 style= 과 하드코딩 HEX가 없다', () => {
  for (const path of TOUCHED) {
    const source = readRenderer(path);
    expect(source.match(/\sstyle=[{"']/g) ?? [], path).toEqual([]);
    expect(source.match(/['"`:\s]#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b(?=['"`;\s])/gi) ?? [], path).toEqual([]);
  }
});

describe('Chromium 실동작', () => {
  const ORIGIN = 'http://fixture.test/';
  const DRAFTS = 'aistro:composer-drafts:v1';
  let browser: Browser;
  let page: Page;
  let bundle: string;
  let csp = '';

  beforeAll(async () => {
    const entry = 'v262-reactivity-fixture';
    const from = (path: string) => JSON.stringify(fileURLToPath(new URL(path, renderer)).replaceAll('\\', '/'));
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      oxc: { jsx: { runtime: 'automatic', development: false } },
      plugins: [{
        name: entry,
        resolveId: (id) => (id === entry ? `\0${entry}` : undefined),
        load: (id) => (id === `\0${entry}` ? `
          import { createElement as h } from 'react';
          import { flushSync } from 'react-dom';
          import { createRoot } from 'react-dom/client';
          import { Composer } from ${from('components/session/Composer.tsx')};
          import { SessionStage } from ${from('components/session/SessionStage.tsx')};
          import { CodeDiffView, SpreadsheetTableView } from ${from('components/preview/RichFileViewers.tsx')};
          import { createBuiltinRegistry } from ${from('components/preview/viewers.tsx')};
          import { emptyChatView } from ${from('logic/chat-stream.ts')};
          const root = createRoot(document.getElementById('root'));
          window.T = {
            Composer, SessionStage, CodeDiffView, SpreadsheetTableView, emptyChatView,
            registry: createBuiltinRegistry(),
            show: (type, props) => flushSync(() => root.render(type ? h(type, props) : null)),
          };
        ` : undefined),
      }],
      build: { write: false, rolldownOptions: { input: entry }, lib: { entry, name: 'ReactivityFixture', formats: ['iife'] } },
    });
    const output = Array.isArray(result) ? result[0]! : result;
    if (!('output' in output)) throw new Error('테스트 번들을 읽을 수 없습니다.');
    bundle = output.output.find((item) => item.type === 'chunk')!.code;
    const executablePath = chromium.executablePath();
    browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : { channel: 'msedge' });
  }, 60_000);

  const open = async () => {
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    await page.route('**/*', (route) => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head>${csp}<style>${readRenderer('styles/tokens.css')}${readRenderer('styles/v16-features.css')}</style></head><body><div id="root" class="theme-nocturne"></div></body></html>`,
    }));
    await page.goto(ORIGIN);
    await page.evaluate(bundle);
  };
  beforeEach(async () => { csp = ''; await open(); });
  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); });

  // page.evaluate 안에서 쓰는 전역(`window.T`)은 위 번들이 만든다.
  const run = <R,>(body: string) => page.evaluate(`(async () => { const T = window.T; ${body} })()`) as Promise<R>;
  const drafts = () => page.evaluate((key) => localStorage.getItem(key) ?? '', DRAFTS);

  const showComposer = (extra = '') => run(`
    window.renders = 0;
    const quotes = [];
    Object.defineProperty(quotes, 'some', { value: () => { window.renders += 1; return false; } });
    window.showComposer = () => T.show(T.Composer, { target: 'Head', draftKey: 'p:head', disabled: false, quotes, onSend: () => true, ${extra} });
    window.showComposer();
  `);

  it('Composer: 부모가 새 콜백으로 다시 그려도 값이 같으면 건너뛴다', async () => {
    await showComposer();
    const before = await run<number>('return window.renders;');
    expect(before).toBeGreaterThan(0);
    await run('for (let i = 0; i < 20; i += 1) window.showComposer();');
    expect(await run<number>('return window.renders;')).toBe(before);
  });

  it('Composer: 연속 입력은 400ms 뒤 한 번만 저장하고, 비밀값은 저장하지 않는다', async () => {
    await showComposer();
    await run(`
      window.writes = 0;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (...args) { window.writes += 1; return original.apply(this, args); };
    `);
    const input = page.locator('textarea').first();
    await input.pressSequentially('hello world');
    expect(await run<number>('return window.writes;')).toBe(0);
    await page.waitForFunction((key) => (localStorage.getItem(key) ?? '').includes('hello world'), DRAFTS);
    expect(await run<number>('return window.writes;')).toBe(1);

    const secret = `ghp_${'a1B2'.repeat(9)}`;
    await input.fill(`키 ${secret}`);
    expect(await drafts()).not.toContain('hello world');
    await page.waitForTimeout(500);
    expect(await drafts()).not.toContain('ghp_');
    await input.fill('비밀값을 지운 글');
    await page.waitForFunction((key) => (localStorage.getItem(key) ?? '').includes('비밀값을 지운 글'), DRAFTS);
  });

  it('Composer: 언마운트와 pagehide 때 미룬 저장을 바로 끝낸다', async () => {
    await showComposer();
    const input = page.locator('textarea').first();
    await input.fill('닫기 직전 글');
    expect(await drafts()).not.toContain('닫기 직전 글');
    await run('T.show(null);');
    expect(await drafts()).toContain('닫기 직전 글');

    await showComposer();
    expect(await input.inputValue()).toBe('닫기 직전 글');
    await input.fill('창을 떠나기 직전 글');
    expect(await drafts()).not.toContain('창을 떠나기 직전 글');
    await run("window.dispatchEvent(new Event('pagehide'));");
    expect(await drafts()).toContain('창을 떠나기 직전 글');
  });

  it('Composer: 여러 줄이면 커지고 짧은 한 줄로 돌아오면 최소 높이로 줄어든다', async () => {
    await showComposer();
    const input = page.locator('textarea').first();
    const height = () => input.evaluate((el) => parseFloat((el as HTMLElement).style.height));
    await input.fill('가');
    const single = await height();
    await input.fill('가\n나\n다\n라');
    expect(await height()).toBeGreaterThan(single);
    await input.fill('나');
    expect(await height()).toBe(single);
  });

  it('Composer: 첨부 썸네일은 원본 대신 작은 그림을 쓰고, 디자인 사전 UI는 켰을 때만 그린다', async () => {
    await showComposer(`onStageImage: async (input) => { window.staged = input.dataBase64.length; return { ok: true, path: 'C:/tmp/a.png', error: null }; }`);
    await run(`
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 600;
      const context = canvas.getContext('2d');
      const noise = context.createImageData(600, 600);
      for (let i = 0; i < noise.data.length; i += 1) noise.data[i] = i % 4 === 3 ? 255 : (i * 7919) % 251;
      context.putImageData(noise, 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'a.png', { type: 'image/png' }));
      document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    `);
    const thumb = page.locator('img.attach-thumb');
    await thumb.waitFor();
    const src = (await thumb.getAttribute('src'))!;
    expect(src).toMatch(/^data:image\//);
    expect(src.length).toBeLessThan((await run<number>('return window.staged;')) / 4);
    expect(await thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(84);

    const composer = readRenderer('components/session/Composer.tsx');
    expect(composer).not.toMatch(/^import \{ DesignLexicon(?:ChipBar|Popover) \}/m);
    expect(composer).toMatch(/\{designLexiconEnabled === true && \(\s*<Suspense fallback=\{null\}>\s*<DesignLexiconPopover/);
  });

  it('SessionStage: 숨긴 대화는 스트리밍에 다시 그리지 않고, 다시 보이면 최신 글을 그린다', async () => {
    await run(`
      window.renders = 0;
      const noop = () => {};
      const session = {
        key: 'head', title: 'Head · Claude', sessionId: 's1',
        get role() { window.renders += 1; return { rank: 'Head', dept: '총괄', cli: 'claude', model: 'claude-opus-5-6', effort: 'high' }; },
      };
      window.stage = (slot, surface, text) => T.show(T.SessionStage, {
        projectId: 'p1', projectName: '시험', session, slot, surface,
        view: { ...T.emptyChatView('BUSY'), items: [{ kind: 'assistant', id: 'a1', at: '2026-12-31T00:00:00.000Z', turnId: 't1', markdown: text, streaming: true }] },
        terminalId: null, state: 'BUSY', loadingMore: false, plans: window.plans ??= {}, ipc: null, theme: 'nocturne', selectedPreviewPath: null, demo: true,
        onSend: () => true, onStart: noop, onInterrupt: noop, onClose: noop, onNewChat: noop, onPermissionMode: noop, onSwitchSurface: noop,
        onDecide: noop, onLoadMore: noop, onModelSwitch: async () => true, onOpenMedia: noop,
      });
    `);
    const count = () => run<number>('return window.renders;');
    await run("window.stage('hidden', 'chat', '처음');");
    const hidden = await count();
    await run("for (let i = 0; i < 20; i += 1) window.stage('hidden', 'chat', '조각 ' + i);");
    expect(await count()).toBe(hidden);

    await run("window.stage('first', 'chat', '최신 글');");
    expect(await page.locator('#root').textContent()).toContain('최신 글');

    await run("window.stage('hidden', 'terminal', '가');");
    const terminal = await count();
    await run("window.stage('hidden', 'terminal', '나');");
    expect(await count()).toBeGreaterThan(terminal);
  });

  const showCode = (count: number) => run(`
    const codeLines = Array.from({ length: ${count} }, (_, i) => ({ tokens: [{ text: 'line ' + (i + 1) + (i === 4321 ? ' 찾을말' : '') }] }));
    T.show(T.CodeDiffView, { codeLines, onCopy: (text) => { window.copied = text; } });
  `);
  const rows = () => page.locator('.v16-code-line').count();

  it('CodeDiffView: 5,000줄을 일부만 그리고 끝까지 스크롤·검색·전체 복사가 된다', async () => {
    await showCode(5_000);
    expect(await rows()).toBeLessThan(150);
    const body = page.locator('.v16-code-body');
    const { full, line } = await body.evaluate((el) => {
      const lines = el.querySelectorAll<HTMLElement>('.v16-code-line');
      return { full: el.scrollHeight, line: lines[0]!.getBoundingClientRect().height };
    });
    expect(Math.abs(full - line * 5_000)).toBeLessThan(line * 30);

    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.getByText('line 5000', { exact: true }).waitFor();
    expect(await page.getByText('line 5000', { exact: true }).isVisible()).toBe(true);
    expect(await rows()).toBeLessThan(150);

    await page.getByRole('button', { name: '복사' }).click();
    expect((await run<string>('return window.copied;')).split('\n')).toHaveLength(5_000);

    await page.getByRole('searchbox').fill('찾을말');
    expect(await page.locator('.v16-code-line').allTextContents()).toEqual(['4322line 4322 찾을말']);
    await page.getByRole('searchbox').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.v16-code-line').length > 20);
    expect(await rows()).toBeLessThan(150);
  });

  it('CodeDiffView: 글자를 고른 채 스크롤해도 선택한 줄이 지워지지 않고, 짧은 파일은 전부 그린다', async () => {
    await showCode(5_000);
    await run(`
      const lines = document.querySelectorAll('.v16-code-text');
      getSelection().setBaseAndExtent(lines[2].firstChild.firstChild, 0, lines[5].firstChild.firstChild, 3);
      document.querySelector('.v16-code-body').scrollTop = 6000;
    `);
    await page.getByText('line 310', { exact: true }).waitFor();
    expect(await run<string>('return getSelection().toString();')).toContain('line 4');
    expect(await page.getByText('line 3', { exact: true }).count()).toBe(1);

    await showCode(ROW_WINDOW_MIN);
    await page.waitForFunction((count) => document.querySelectorAll('.v16-code-line').length === count, ROW_WINDOW_MIN);
  });

  it('SpreadsheetTableView: 긴 표를 일부만 그리고 정렬·필터·시트 전환이 전체 행에 적용된다', async () => {
    await run(`
      const sheet = (name) => ({ name, rows: [['번호', '값'], ...Array.from({ length: 3000 }, (_, i) => [i + 1, name + '-' + (i + 1)])] });
      T.show(T.SpreadsheetTableView, { sheets: [sheet('가'), sheet('나')] });
    `);
    const body = page.locator('.v16-table-scroll');
    const cells = page.locator('tbody tr[data-row]');
    expect(await cells.count()).toBeLessThan(150);
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.getByText('가-3000', { exact: true }).waitFor();

    await page.getByRole('tab', { name: '나' }).click();
    await page.getByText('나-1', { exact: true }).waitFor();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);

    const header = page.locator('thead th').first().locator('button');
    await header.click();
    await header.click();
    expect(await cells.first().textContent()).toContain('나-3000');
    await page.getByRole('searchbox').fill('나-2999');
    expect(await cells.count()).toBe(1);
  });

  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const mountImage = () => run(`
    window.revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => { window.revoked.push(url); revoke(url); };
    const host = document.createElement('div');
    document.body.append(host);
    const data = Uint8Array.from(atob('${PNG}'), (c) => c.charCodeAt(0));
    window.handle = T.registry.list().find((viewer) => viewer.kind === 'image').mount(host, { type: 'bytes', data, mime: 'image/png' });
  `);

  it('ImageViewer: blob:이 허용된 화면에서는 ObjectURL을 쓰고 닫을 때 해제한다', async () => {
    await mountImage();
    await page.waitForFunction(() => (document.querySelector('.viewer img') as HTMLImageElement | null)?.naturalWidth === 1);
    const src = await page.locator('.viewer img').getAttribute('src');
    expect(src).toMatch(/^blob:/);
    await run('window.handle.dispose();');
    await page.waitForFunction(() => (window as unknown as { revoked: string[] }).revoked.length > 0);
    expect(await run<string[]>('return window.revoked;')).toEqual([src]);
  });

  it('ImageViewer: 현재 index.html 보안 정책에서는 data URL로 그림이 그대로 보인다', async () => {
    await page.close();
    csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readRenderer('index.html'))![0];
    await open();
    await mountImage();
    await page.waitForFunction(() => (document.querySelector('.viewer img') as HTMLImageElement | null)?.naturalWidth === 1);
    const src = (await page.locator('.viewer img').getAttribute('src'))!;
    expect(src.startsWith('blob:')).toBe(/img-src [^;]*blob:/.test(csp));
  });
});
