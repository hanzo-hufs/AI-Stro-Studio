import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import { createHubProjection } from '../../src/main/ipc/hub-projection';
import { createAssetRegistry } from '../../src/main/preview/asset-registry';
import { createIsolatedViewManager, type ViewLike } from '../../src/main/preview/isolated-view';
import { createViewDock, type PreviewViewIpc } from '../../src/renderer/preview/native-view';

const bounds = { x: 0, y: 0, width: 100, height: 100 };
const file = { type: 'file', path: 'index.html' } as const;
const localhost = { type: 'localhost', url: 'http://localhost:5173/' } as const;
const issued = { type: 'task.issued', ai: 'codex', taskId: 'TASK-434', size: 'S', dep: 'D0', recommendedModel: null, contracts: [] } as const;

afterEach(() => {
  vi.useRealTimers();
});

function dockFixture() {
  const completions: Array<() => void> = [];
  const invoke = vi.fn((channel: string, _payload: unknown) => {
    if (channel !== 'preview:set-bounds') return Promise.resolve({ ok: true });
    return new Promise<{ ok: boolean }>(resolve => completions.push(() => resolve({ ok: true })));
  });
  const dock = createViewDock({ ipc: { invoke } as unknown as PreviewViewIpc, target: file });
  return {
    dock,
    completions,
    sent: () => invoke.mock.calls.filter(([channel]) => channel === 'preview:set-bounds').map(([, payload]) => payload),
  };
}

describe('네이티브 프리뷰 좌표 병합', () => {
  it('첫 요청이 끝날 때까지 한 건만 진행하고 마지막 좌표만 이어서 보낸다', async () => {
    const { dock, completions, sent } = dockFixture();
    await dock.update(bounds);
    const updates = Array.from({ length: 10 }, (_, index) => dock.update({ ...bounds, x: index + 1 }));
    expect(sent()).toEqual([{ bounds: { ...bounds, x: 1 } }]);
    completions.shift()!();
    await Promise.resolve();
    expect(sent()).toEqual([{ bounds: { ...bounds, x: 1 } }, { bounds: { ...bounds, x: 10 } }]);
    completions.shift()!();
    await Promise.all(updates);
  });

  it.each(['close', 'dispose'] as const)('%s 호출 즉시 대기 좌표와 예약 프레임을 폐기한다', async method => {
    vi.useFakeTimers();
    const { dock, completions, sent } = dockFixture();
    await dock.update(bounds);
    const first = dock.update({ ...bounds, x: 1 });
    const queued = dock.update({ ...bounds, x: 2 });
    const sync = vi.fn();
    dock.scheduleSync(sync);
    await dock[method]();
    completions.shift()!();
    await Promise.all([first, queued]);
    await vi.runAllTimersAsync();
    expect(sync).not.toHaveBeenCalled();
    expect(sent()).toEqual([{ bounds: { ...bounds, x: 1 } }]);
  });

  it('테스트 환경 폴백에서도 한 프레임에 한 번만 좌표를 측정한다', async () => {
    vi.useFakeTimers();
    const { dock } = dockFixture();
    const sync = vi.fn();
    for (let index = 0; index < 10; index += 1) dock.scheduleSync(sync);
    expect(sync).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(sync).toHaveBeenCalledTimes(1);
  });
});

describe('격리 프리뷰 뷰 정리', () => {
  it('반복 교체, 닫기 예외, 외부 파괴 뒤 참조와 접근 등록을 해제한다', async () => {
    const assets = createAssetRegistry();
    const children = new Set<ViewLike>();
    const removeChildView = vi.fn((view: ViewLike) => { children.delete(view); });
    const contents: Array<EventEmitter & { close: ReturnType<typeof vi.fn> }> = [];
    const manager = createIsolatedViewManager({
      assets,
      resolveFile: async path => ({ ok: true, resolved: path, kind: 'web' }),
      createView: () => {
        const events = new EventEmitter();
        const webContents = Object.assign(events, {
          isDestroyed: () => false,
          close: vi.fn(() => { events.emit('destroyed'); }),
          loadURL: async () => undefined,
          setWindowOpenHandler: vi.fn(),
        });
        contents.push(webContents);
        return { webContents, setBounds: vi.fn() };
      },
      host: {
        addChildView: view => { children.add(view); },
        removeChildView,
      },
    });

    for (let index = 0; index < 3; index += 1) {
      expect(await manager.show(file, bounds)).toEqual({ ok: true });
      const previous = contents.at(-1)!;
      expect(manager.activeViewCount()).toBe(1);
      expect(assets.size()).toBe(1);
      expect(await manager.show(localhost, bounds)).toEqual({ ok: true });
      previous.emit('destroyed');
      expect(manager.activeViewCount()).toBe(1);
      expect(assets.size()).toBe(0);
      expect([...manager.allowedOrigins()]).toEqual(['http://localhost:5173']);
      contents.at(-1)!.emit('destroyed');
      expect(manager.activeViewCount()).toBe(0);
      expect(manager.allowedOrigins().size).toBe(0);
      expect(children.size).toBe(0);
    }

    await manager.show(file, bounds);
    contents.at(-1)!.close.mockImplementation(() => { throw new Error('닫기 실패'); });
    removeChildView.mockImplementationOnce(() => { throw new Error('분리 실패'); });
    manager.close();
    expect(manager.activeViewCount()).toBe(0);
    expect(assets.size()).toBe(0);
    expect(children.size).toBe(0);
    await manager.show(localhost, bounds);
    manager.disposeAll();
    expect(manager.activeViewCount()).toBe(0);
    expect(manager.allowedOrigins().size).toBe(0);
    expect(children.size).toBe(0);
  });
});

describe('프로젝트 대기열 스냅샷 병합', () => {
  it('원시 이벤트를 순서대로 즉시 전달하고 최신 대기열을 한 번 발행한다', async () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const hub = createHubProjection({ push, queueCoalesceMs: 50 });
    const events: HubEvent[] = [issued, { ...issued, title: '최신 제목' }, {
      type: 'status.changed', taskId: issued.taskId, from: '발행됨', to: '진행중', rev: 1,
    }];
    for (const event of events) hub.handle(event);
    expect(push.mock.calls).toEqual(events.map(event => ['hub:event', event]));
    await vi.advanceTimersByTimeAsync(50);
    expect(push.mock.calls.slice(events.length)).toEqual([['queue:changed', {
      items: [expect.objectContaining({ title: '최신 제목', status: '진행중' })],
    }]]);
  });

  it('프로젝트 전환으로 취소된 이전 스냅샷은 다시 활성화해도 발행하지 않는다', async () => {
    vi.useFakeTimers();
    const previousPush = vi.fn();
    const nextPush = vi.fn();
    const previous = createHubProjection({ push: previousPush, queueCoalesceMs: 50 });
    const next = createHubProjection({ push: nextPush, queueCoalesceMs: 50 });
    previous.handle(issued);
    previous.cancelPendingQueue();
    next.handle({ ...issued, taskId: 'TASK-435' });
    await vi.advanceTimersByTimeAsync(50);
    expect(previousPush.mock.calls.map(([channel]) => channel)).toEqual(['hub:event']);
    expect(previous.queue()[0]?.taskId).toBe('TASK-434');
    expect(nextPush.mock.calls.map(([channel]) => channel)).toEqual(['hub:event', 'queue:changed']);
  });

  it('50ms 병합 타이머 생성 직후 unref()를 안전하게 호출한다', () => {
    const unref = vi.fn();
    const timer = { unref } as unknown as ReturnType<typeof setTimeout>;
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockReturnValue(timer);
    try {
      const hub = createHubProjection({ push: vi.fn(), queueCoalesceMs: 50 });
      hub.handle(issued);
      expect(unref).toHaveBeenCalledTimes(1);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('closeRuntime 내부에서 runtime.hub.cancelPendingQueue()를 호출한다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../src/main/ipc/app-services.ts'), 'utf8');
    const start = source.indexOf('async function closeRuntime(projectId: string)');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n  }', start));
    expect(body).toContain('runtime.hub.cancelPendingQueue();');
  });

  it('updateBounds 루프가 disposed 또는 stopped 상태에서 즉시 중단된다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../src/renderer/preview/native-view.ts'), 'utf8');
    const start = source.indexOf('async function updateBounds(');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n  }', start));
    expect(body).toContain('if (disposed || stopped) break;');
  });
});
