/**
 * TASK-162 REQ-2·3: Electron 내장 Chromium `WebContentsView` 도킹 — 순수 바운드 변환(`toPreviewBounds`)과 도킹 컨트롤러의 전 생명주기
 * (`preview:show-view` → `preview:set-bounds` → `preview:close-view`: 언마운트·목록 전환·뷰어 전환·실패 폴백), 데모 폴백, 구조 규칙(HEX·인라인 style·`<webview>` 없음).
 * 실제 Electron·메인 프로세스 없이 모의 `invoke`만 쓴다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, PreviewEntry, PreviewViewBounds } from '../../../contracts/ipc-channels';
import type { PreviewSource } from '../../../contracts/preview-viewer';
import { LibraryList } from '../../../src/renderer/components/preview/LibraryList';
import { PreviewPane } from '../../../src/renderer/components/preview/PreviewPane';
import {
  boundsEqual,
  createViewDock,
  hasVisibleArea,
  toPreviewBounds,
  toViewTarget,
  type DockState,
  type PreviewViewIpc,
} from '../../../src/renderer/preview/native-view';
import { fileSource, localhostSource } from '../../../src/renderer/preview/registry';

const read = (relative: string) => readFileSync(path.resolve(__dirname, '../../../', relative), 'utf8');
const B1: PreviewViewBounds = { x: 10, y: 40, width: 480, height: 600 };
const B2: PreviewViewBounds = { x: 10, y: 40, width: 360, height: 600 };

interface Call { readonly channel: string; readonly payload: unknown }

/** 모의 IPC: 호출 기록 + 채널별 응답. `show`를 직접 열고 닫을 수 있는 지연 응답도 지원한다. */
function fakeIpc(options: { show?: () => Promise<{ ok: boolean; reason?: string }>; throwOn?: string } = {}) {
  const calls: Call[] = [];
  const ipc = {
    invoke: vi.fn(async (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      if (options.throwOn === channel) throw new Error('boom');
      if (channel === 'preview:show-view') return options.show ? options.show() : { ok: true };
      return { ok: true };
    }),
  };
  return { ipc: ipc as unknown as PreviewViewIpc, calls, channels: () => calls.map((c) => c.channel) };
}

const target = toViewTarget(fileSource('media/demo.mp4', 1024, null)!);

/** 서버 렌더 결과에서 접근 이름이 `label`인 여는 태그만 뽑는다(속성 순서에 기대지 않으려고). */
function buttonTag(html: string, label: string): string {
  const match = new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html);
  if (!match) throw new Error(`버튼을 찾지 못했습니다: ${label}`);
  return match[0];
}

describe('toPreviewBounds · 헬퍼', () => {
  it('좌표·크기를 정수로 반올림하고 0 이상으로 만든다', () => {
    expect(toPreviewBounds({ x: 10.4, y: 39.6, width: 479.5, height: 600.49 })).toEqual({ x: 10, y: 40, width: 480, height: 600 });
    expect(toPreviewBounds({ x: -5.2, y: -0.4, width: -10, height: 20 })).toEqual({ x: 0, y: 0, width: 0, height: 20 });
  });

  it('비정상 값(NaN·Infinity)은 0으로 막고, x/y가 없으면 left/top을 쓴다', () => {
    expect(toPreviewBounds({ x: Number.NaN, y: Number.POSITIVE_INFINITY, width: Number.NaN, height: 8 })).toEqual({ x: 0, y: 0, width: 0, height: 8 });
    expect(toPreviewBounds({ left: 3.2, top: 4.8, width: 100, height: 50 })).toEqual({ x: 3, y: 5, width: 100, height: 50 });
  });

  it('폭·높이가 모두 양수일 때만 보일 면적이 있다', () => {
    expect(hasVisibleArea(B1)).toBe(true);
    expect(hasVisibleArea({ ...B1, width: 0 })).toBe(false);
    expect(hasVisibleArea({ ...B1, height: 0 })).toBe(false);
    expect(boundsEqual(B1, { ...B1 })).toBe(true);
    expect(boundsEqual(B1, B2)).toBe(false);
  });

  it('원천을 메인에 보낼 대상으로 바꾼다(파일은 경로, localhost는 URL)', () => {
    expect(toViewTarget(fileSource('docs/spec.pdf', 1, null)!)).toEqual({ type: 'file', path: 'docs/spec.pdf' });
    expect(toViewTarget(localhostSource('http://localhost:5173/')!)).toEqual({ type: 'localhost', url: 'http://localhost:5173/' });
  });
});

describe('도킹 컨트롤러 생명주기: show-view → set-bounds → close-view', () => {
  it('처음 보일 크기가 되면 show-view, 이어서 크기가 바뀔 때만 set-bounds, 닫으면 close-view 한 번', async () => {
    const { ipc, calls, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.update(B1);
    await dock.update(B1); // 같은 값은 되풀이하지 않는다(ResizeObserver 중복 방지)
    await dock.update(B2);
    expect(channels()).toEqual(['preview:show-view', 'preview:set-bounds']);
    expect(calls[0]!.payload).toEqual({ target, bounds: B1 });
    expect(calls[1]!.payload).toEqual({ bounds: B2 });
    expect(dock.state()).toEqual({ phase: 'shown', reason: null });
    await dock.close();
    await dock.close(); // 여러 번 불러도 close-view는 한 번
    expect(channels()).toEqual(['preview:show-view', 'preview:set-bounds', 'preview:close-view']);
    expect(calls[2]!.payload).toEqual({});
  });

  it('폭 또는 높이가 0이면 호출을 생략하고 보일 크기를 기다린다', async () => {
    const { ipc, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.update({ ...B1, width: 0 });
    await dock.update({ ...B1, height: 0 });
    expect(channels()).toEqual([]);
    expect(dock.state().phase).toBe('idle');
    await dock.update(B1);
    expect(channels()).toEqual(['preview:show-view']);
  });

  it('show를 한 번도 시도하지 않았다면 close·dispose는 close-view를 보내지 않는다', async () => {
    const { ipc, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.close();
    await dock.dispose();
    expect(channels()).toEqual([]);
  });

  it('언마운트(dispose)는 열린 뷰를 닫고, 그 뒤 크기 변화가 와도 다시 붙이지 않는다(겹침·잔존 차단)', async () => {
    const { ipc, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.update(B1);
    await dock.dispose();
    await dock.update(B2);
    await dock.reload();
    await dock.dispose();
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view']);
  });

  it('close()(닫기 버튼) 뒤 늦게 오는 ResizeObserver 호출은 뷰를 다시 붙이지 못하고, 새로고침만 다시 연다', async () => {
    const { ipc, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.update(B1);
    await dock.close();
    await dock.update(B2);
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view']);
    await dock.reload();
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view', 'preview:show-view']);
    await dock.dispose();
    expect(channels().at(-1)).toBe('preview:close-view');
  });

  it('[↻ 새로고침]은 마지막 바운드로 show-view를 다시 보내고, 바운드가 없으면 아무것도 하지 않는다', async () => {
    const { ipc, calls, channels } = fakeIpc();
    const dock = createViewDock({ ipc, target });
    await dock.reload();
    expect(channels()).toEqual([]);
    await dock.update(B1);
    await dock.update(B2);
    await dock.reload();
    expect(channels()).toEqual(['preview:show-view', 'preview:set-bounds', 'preview:show-view']);
    expect(calls[2]!.payload).toEqual({ target, bounds: B2 });
  });

  it('show가 { ok: false, reason }이면 실패 상태와 사유를 알리고, 그 뒤 크기 변화는 보내지 않으며, 떠날 때는 안전하게 close-view로 정리한다', async () => {
    const { ipc, channels } = fakeIpc({ show: async () => ({ ok: false, reason: 'url-not-allowed' }) });
    const states: DockState[] = [];
    const dock = createViewDock({ ipc, target, onState: (s) => states.push(s) });
    await dock.update(B1);
    expect(dock.state()).toEqual({ phase: 'failed', reason: 'url-not-allowed' });
    await dock.update(B2); // 실패 뒤에는 [↻ 새로고침]으로만 다시 시도한다.
    expect(channels()).toEqual(['preview:show-view']);
    expect(states.map((s) => s.phase)).toEqual(['showing', 'failed']);
    await dock.dispose();
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view']);
  });

  it('실패 사유가 없으면 load-failed, 호출 자체가 던지면 not-wired로 본다(앱이 죽지 않는다)', async () => {
    const noReason = createViewDock({ ipc: fakeIpc({ show: async () => ({ ok: false }) }).ipc, target });
    await noReason.update(B1);
    expect(noReason.state()).toEqual({ phase: 'failed', reason: 'load-failed' });
    const throwing = createViewDock({ ipc: fakeIpc({ throwOn: 'preview:show-view' }).ipc, target });
    await expect(throwing.update(B1)).resolves.toBeUndefined();
    expect(throwing.state()).toEqual({ phase: 'failed', reason: 'not-wired' });
  });

  it('실패 뒤 새로고침이 성공하면 다시 보임 상태가 된다', async () => {
    let ok = false;
    const { ipc, channels } = fakeIpc({ show: async () => (ok ? { ok: true } : { ok: false, reason: 'load-failed' }) });
    const dock = createViewDock({ ipc, target });
    await dock.update(B1);
    expect(dock.state().phase).toBe('failed');
    ok = true;
    await dock.reload();
    expect(dock.state()).toEqual({ phase: 'shown', reason: null });
    await dock.update(B2);
    expect(channels()).toEqual(['preview:show-view', 'preview:show-view', 'preview:set-bounds']);
  });

  it('set-bounds·close-view 호출이 던져도 삼키고 계속 동작한다', async () => {
    const a = createViewDock({ ipc: fakeIpc({ throwOn: 'preview:set-bounds' }).ipc, target });
    await a.update(B1);
    await expect(a.update(B2)).resolves.toBeUndefined();
    const b = createViewDock({ ipc: fakeIpc({ throwOn: 'preview:close-view' }).ipc, target });
    await b.update(B1);
    await expect(b.dispose()).resolves.toBeUndefined();
  });

  it('show 응답을 기다리는 사이 언마운트되면 close-view를 보내고, 늦게 온 응답은 상태를 되살리지 않는다(누수 방지)', async () => {
    let release: (value: { ok: boolean }) => void = () => undefined;
    const pending = new Promise<{ ok: boolean }>((resolve) => { release = resolve; });
    const { ipc, channels } = fakeIpc({ show: () => pending });
    const states: DockState[] = [];
    const dock = createViewDock({ ipc, target, onState: (s) => states.push(s) });
    const showing = dock.update(B1);
    await dock.dispose(); // 응답 전에 언마운트
    release({ ok: true });
    await showing;
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view']);
    expect(dock.state().phase).toBe('closed');
    expect(states.map((s) => s.phase)).toEqual(['showing']); // 'shown'으로 되살아나지 않는다
  });

  it('show 응답을 기다리는 사이 크기가 바뀌면, 응답 직후 최신 바운드로 set-bounds를 한 번 더 보낸다(메인이 뷰 생성 전 호출을 버리는 경우 대비)', async () => {
    let release: (value: { ok: boolean }) => void = () => undefined;
    const pending = new Promise<{ ok: boolean }>((resolve) => { release = resolve; });
    const { ipc, calls, channels } = fakeIpc({ show: () => pending });
    const dock = createViewDock({ ipc, target });
    const showing = dock.update(B1);
    await dock.update(B2); // show 응답 전 크기 변화
    release({ ok: true });
    await showing;
    expect(channels()).toEqual(['preview:show-view', 'preview:set-bounds', 'preview:set-bounds']);
    expect(calls[0]!.payload).toEqual({ target, bounds: B1 });
    expect(calls.at(-1)!.payload).toEqual({ bounds: B2 });
    // 크기 변화가 없었다면 되풀이하지 않는다.
    const plain = fakeIpc();
    const steady = createViewDock({ ipc: plain.ipc, target });
    await steady.update(B1);
    expect(plain.channels()).toEqual(['preview:show-view']);
  });

  it('보이는 동안 뷰어를 바꾸는 흐름: 이전 컨트롤러는 닫고 새 컨트롤러가 새 대상을 붙인다(겹침 없음)', async () => {
    const { ipc, calls, channels } = fakeIpc();
    const first = createViewDock({ ipc, target });
    await first.update(B1);
    await first.dispose(); // PreviewPane의 effect cleanup
    const next = createViewDock({ ipc, target: toViewTarget(fileSource('data/result.json', 5, null)!) });
    await next.update(B1);
    expect(channels()).toEqual(['preview:show-view', 'preview:close-view', 'preview:show-view']);
    expect(calls[2]!.payload).toMatchObject({ target: { type: 'file', path: 'data/result.json' } });
    await next.dispose();
    expect(channels().at(-1)).toBe('preview:close-view');
  });
});

describe('PreviewPane 도킹 분기(서버 렌더 · 효과 없음)', () => {
  const entry = (source: PreviewSource | null): PreviewEntry => ({ source: source!, sourceTaskId: null, detectedAt: '2026-12-17T00:00:00Z' });
  const base = { entries: [] as PreviewEntry[], newPreviewPaths: new Set<string>(), theme: 'nocturne' as const, onSelect: () => undefined, onClose: () => undefined };
  const stubIpc = () => {
    const invoke = vi.fn();
    return { ipc: { invoke } as unknown as AiStroIpcBridge, invoke };
  };

  it.each(['media/demo.mp4', 'media/voice.mp3', 'data/result.json', 'out/index.html', 'out/spec.pdf'])('데모(ipc=null)에서 %s는 도킹을 시도하지 않고 안내 슬롯을 보인다', (file) => {
    const source = fileSource(file, 100, null)!;
    const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: source, ipc: null }));
    expect(html).toContain('data-demo-slot=');
    expect(html).toContain('데모 모드에서는 내장 Chromium 뷰를 붙이지 않습니다.');
    expect(buttonTag(html, '새로고침')).toContain('disabled');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>외부에서 열기/);
  });

  it('앱(ipc 연결)에서 도킹 종류는 호스트 영역·툴바 3종([↻ 새로고침]·외부에서 열기·✕ 닫기)을 가지고, 렌더 중 IPC를 부르지 않는다', () => {
    const { ipc, invoke } = stubIpc();
    const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: fileSource('media/demo.mp4', 100, null)!, ipc }));
    expect(html).toContain('class="preview-native-host"');
    expect(html).toContain('data-native-host="video"');
    expect(html).toContain('↻ 새로고침');
    expect(html).toContain('외부에서 열기');
    expect(html).toContain('aria-label="라이브러리 닫기"');
    expect(html).toContain('동영상'); // 종류 배지
    expect(html).not.toContain('data-demo-slot');
    expect(buttonTag(html, '새로고침')).not.toContain('disabled');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('localhost 원천도 도킹 종류(web)로 호스트 영역을 만든다', () => {
    const { ipc } = stubIpc();
    const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: localhostSource('http://localhost:5173/')!, ipc }));
    expect(html).toContain('data-native-host="web"');
  });

  it('크기 상한을 넘는 도킹 종류는 호스트 대신 한국어 사유와 "외부에서 열기" 안내만 보인다(요청 없음)', () => {
    const { ipc, invoke } = stubIpc();
    const huge = fileSource('media/huge.mp4', 600 * 1024 * 1024, null)!;
    const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: huge, ipc }));
    expect(html).toContain('크기 상한을 넘어 미리보기를 생략했습니다.');
    expect(html).toContain('&quot;외부에서 열기&quot;로 기본 앱에서 확인할 수 있습니다.');
    expect(buttonTag(html, '새로고침')).toContain('disabled');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('image·markdown·model3d는 도킹 호스트 없이 기존 뷰어 경로를 쓰고 새로고침 버튼이 없다(무회귀)', () => {
    const { ipc } = stubIpc();
    for (const file of ['shot.png', 'README.md', 'part.stl']) {
      const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: fileSource(file, 100, null)!, ipc }));
      expect(html, file).not.toContain('preview-native-host');
      expect(html, file).not.toContain('새로고침');
      expect(html, file).toContain('외부에서 열기');
      expect(html, file).toContain('불러오는 중…');
    }
  });

  it('목록 화면에서는 도킹 호스트가 없다(목록으로 바꾸면 미리보기가 언마운트되어 뷰가 닫힌다)', () => {
    const html = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: fileSource('media/demo.mp4', 1, null)!, ipc: null, listMode: true, entries: [entry(fileSource('media/demo.mp4', 1, null))] }));
    expect(html).not.toContain('preview-native-host');
    expect(html).toContain('aria-label="산출물 목록"');
  });
});

describe('라이브러리 목록 8종 배지', () => {
  it('종류별 한국어 라벨이 자연스럽게 보인다', () => {
    const files = ['a.html', 'a.pdf', 'a.png', 'a.md', 'a.glb', 'a.mp4', 'a.mp3', 'a.json'];
    const entries: PreviewEntry[] = files.map((file, index) => ({ source: fileSource(file, 10, null)!, sourceTaskId: null, detectedAt: `2026-12-17T0${index}:00:00Z` }));
    const html = renderToStaticMarkup(createElement(LibraryList, { entries, newPreviewPaths: new Set<string>(), roles: [], taskAi: {}, onOpen: () => undefined, now: Date.parse('2026-12-17T12:00:00Z'), utcOffsetMinutes: 540 }));
    for (const label of ['WEB', 'PDF', '이미지', 'Markdown', '3D', '동영상', '오디오', '텍스트']) expect(html, label).toContain(`>${label}</span>`);
    expect(html).toContain('data-kind="video"');
  });
});

describe('구조 규칙: 수명주기 배선 · DEC-33 · <webview> 미사용', () => {
  const pane = read('src/renderer/components/preview/PreviewPane.tsx');
  const dock = read('src/renderer/preview/native-view.ts');

  it('PreviewPane은 ResizeObserver·창 resize로 바운드를 맞추고, effect cleanup에서 dispose(close-view)한다', () => {
    expect(pane).toContain('createViewDock');
    expect(pane).toContain('new ResizeObserver(sync)');
    expect(pane).toContain("window.addEventListener('resize', sync)");
    expect(pane).toContain("window.removeEventListener('resize', sync)");
    expect(pane).toMatch(/return \(\) => \{[\s\S]*?void controller\.dispose\(\);/);
    expect(pane).toMatch(/const rect = host\.getBoundingClientRect\(\);\s*if \(rect\.width < 2 \|\| rect\.height < 2\) \{\s*collapsedBySize = true;\s*void controller\.close\(\);\s*return;\s*\}\s*const nextBounds = toPreviewBounds\(rect\);/);
    expect(pane).toMatch(/if \(collapsedBySize\) \{\s*collapsedBySize = false;\s*void controller\.update\(nextBounds\);\s*void controller\.reload\(\);/);
    // 닫기 버튼은 onClose 전에 뷰부터 내린다.
    expect(pane).toMatch(/void dockRef\.current\?\.close\(\);[\s\S]{0,200}onClose\(\);/);
  });

  it('도킹 종류에서는 preview:read를 부르지 않는다(읽기 effect가 도킹 종류에서 먼저 반환)', () => {
    const guard = pane.indexOf('if (isNativeWebViewKind(sourceKind(selected))) return;');
    const readCall = pane.indexOf("'preview:read'");
    expect(guard).toBeGreaterThan(0);
    expect(readCall).toBeGreaterThan(guard);
    expect(pane).toMatch(/if \(native \|\| !host \|\| !payload \|\| !viewer\) return;/); // 내장 뷰어 mount는 도킹 종류에서 건너뜀
  });

  it('컨트롤러는 계약의 세 채널만 부른다', () => {
    const channels = [...dock.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]);
    expect(new Set(channels)).toEqual(new Set(['preview:show-view', 'preview:set-bounds', 'preview:close-view']));
  });

  it('인라인 style·<webview>·HEX 컬러가 없다(DEC-33)', () => {
    for (const [name, text] of [['PreviewPane', pane], ['viewers', read('src/renderer/components/preview/viewers.tsx')], ['LibraryList', read('src/renderer/components/preview/LibraryList.tsx')]] as const) {
      expect(text, `${name} style`).not.toMatch(/\sstyle=\{/);
      expect(text, `${name} webview`).not.toMatch(/<webview[\s/]/); // 주석의 `<webview>` 문구는 허용, 실제 태그(속성·자기닫힘)만 금지
    }
    const css = read('src/renderer/styles/preview.css');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toMatch(/\.preview-native-host/);
    expect(css.length).toBeGreaterThan(200);
  });
});
