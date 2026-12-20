/**
 * TASK-162(DEC-232·DEC-233): 메인 프로세스 Electron 내장 Chromium `WebContentsView` 도킹 컨트롤러(DOM·React 무관, 순수 로직).
 * 라이브러리 칸의 호스트 영역 좌표를 `preview:show-view` → `preview:set-bounds` → `preview:close-view`로 맞춰, 뷰가 남거나 겹치지 않게 한다.
 *
 * - 좌표는 정수로 반올림하고 0 미만·비정상 값은 0으로 막는다(`toPreviewBounds`). 폭·높이가 0이면 호출하지 않고 기다린다(`invalid-bounds`는 메인의 거절 사유).
 * - `close()`는 `show` 시도가 한 번이라도 있었으면 반드시 `preview:close-view`를 부른다(여러 번 불러도 안전, 이미 닫혔으면 호출하지 않는다).
 * - `show`가 진행되는 동안 `close()`·`dispose()`가 오면 늦게 도착한 응답은 버리고, 그 사이 열린 뷰가 있으면 다시 닫는다(누수 방지).
 */

import type { AiStroIpcBridge, PreviewViewBounds, PreviewViewTarget } from '../../../contracts/ipc-channels';
import type { PreviewSource } from '../../../contracts/preview-viewer';

/** 컨트롤러가 쓰는 IPC 면. 렌더러 `AiStroIpcBridge`의 `invoke`와 같은 모양이라 그대로 넘기면 된다. */
export type PreviewViewIpc = Pick<AiStroIpcBridge, 'invoke'>;

export interface RectLike {
  readonly x?: number;
  readonly y?: number;
  readonly left?: number;
  readonly top?: number;
  readonly width: number;
  readonly height: number;
}

function nonNegativeInt(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

/** `getBoundingClientRect()` 결과를 메인에 보낼 정수 바운드로 바꾼다(x/y/width/height ≥ 0). */
export function toPreviewBounds(rect: RectLike): PreviewViewBounds {
  return {
    x: nonNegativeInt(rect.x ?? rect.left),
    y: nonNegativeInt(rect.y ?? rect.top),
    width: nonNegativeInt(rect.width),
    height: nonNegativeInt(rect.height),
  };
}

/** 폭·높이가 모두 양수일 때만 뷰를 붙일 수 있다. */
export function hasVisibleArea(bounds: PreviewViewBounds): boolean {
  return bounds.width > 0 && bounds.height > 0;
}

export function boundsEqual(a: PreviewViewBounds, b: PreviewViewBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** 선택한 원천을 메인에 보낼 대상으로 바꾼다(파일은 경로, localhost는 URL). */
export function toViewTarget(source: PreviewSource): PreviewViewTarget {
  return source.type === 'file' ? { type: 'file', path: source.path } : { type: 'localhost', url: source.url };
}

export type DockPhase = 'idle' | 'showing' | 'shown' | 'failed' | 'closed';

export interface DockState {
  readonly phase: DockPhase;
  /** `failed`일 때 메인이 돌려준 사유(`not-allowed`·`url-not-allowed`·`load-failed`·`invalid-bounds`·`not-wired` 등). 호출 자체가 던지면 `not-wired`. */
  readonly reason: string | null;
}

export interface ViewDockController {
  scheduleSync(sync: () => void): void;
  /** 호스트 영역이 바뀔 때마다 부른다. 처음 보이는 크기가 되면 show, 이미 보이면 set-bounds. */
  update(bounds: PreviewViewBounds): Promise<void>;
  /** 현재 대상을 마지막 바운드로 다시 `preview:show-view`로 불러온다([↻ 새로고침]). */
  reload(): Promise<void>;
  /** `preview:close-view`. show 시도가 없었거나 이미 닫혔으면 아무것도 하지 않는다. */
  close(): Promise<void>;
  /** 언마운트용. 이후 응답·update를 모두 무시하고 뷰를 닫는다. */
  dispose(): Promise<void>;
  state(): DockState;
}

export interface ViewDockOptions {
  readonly ipc: PreviewViewIpc;
  readonly target: PreviewViewTarget;
  readonly onState?: (state: DockState) => void;
}

export function createViewDock({ ipc, target, onState }: ViewDockOptions): ViewDockController {
  let phase: DockPhase = 'idle';
  let reason: string | null = null;
  let bounds: PreviewViewBounds | null = null;
  /** show 시도가 시작됐고 아직 close-view로 되돌리지 않은 상태. */
  let attached = false;
  let disposed = false;
  /** `close()` 뒤에는 `reload()`가 오기 전까지 늦게 오는 크기 변화(ResizeObserver 등)가 뷰를 다시 붙이지 못하게 한다(겹침 방지). */
  let stopped = false;
  /** show/close가 일어날 때마다 올려, 늦게 도착한 show 응답을 가려낸다. */
  let generation = 0;
  /** 마지막으로 메인에 알린 바운드(같은 값을 되풀이해 보내지 않는다). */
  let sent: PreviewViewBounds | null = null;
  let pendingBounds: PreviewViewBounds | null = null;
  let updatingBounds = false;
  let cancelFrame: (() => void) | null = null;

  const emit = (next: DockPhase, why: string | null = null) => {
    phase = next;
    reason = why;
    onState?.({ phase, reason });
  };

  async function show(at: PreviewViewBounds): Promise<void> {
    const mine = ++generation;
    attached = true;
    sent = at;
    emit('showing');
    try {
      const result = await ipc.invoke('preview:show-view', { target, bounds: at });
      if (mine !== generation) {
        // 응답을 기다리는 사이 닫혔거나 다시 열렸다: 이 응답의 뷰는 버린다.
        return;
      }
      // 실패해도 `attached`는 그대로 둔다: 메인이 뷰를 붙인 뒤 불러오기에 실패했을 수 있으니, 떠날 때 close-view로 반드시 정리한다.
      if (result.ok) {
        emit('shown');
        // 응답을 기다리는 사이 보낸 set-bounds는 뷰가 아직 없던 메인이 버렸을 수 있다 — 뷰가 생긴 지금 최신 바운드로 한 번 더 맞춘다.
        const latest = bounds;
        if (!stopped && !disposed && latest !== null && hasVisibleArea(latest) && !boundsEqual(latest, at)) {
          sent = null;
          await updateBounds(latest);
        }
      } else emit('failed', result.reason ?? 'load-failed');
    } catch {
      if (mine !== generation) return;
      emit('failed', 'not-wired');
    }
  }

  async function updateBounds(next: PreviewViewBounds): Promise<void> {
    pendingBounds = next;
    if (updatingBounds) return;
    updatingBounds = true;
    try {
      while (pendingBounds !== null) {
        if (disposed || stopped) break;
        const latest = pendingBounds;
        pendingBounds = null;
        if (sent !== null && boundsEqual(sent, latest)) continue;
        sent = latest;
        try {
          await ipc.invoke('preview:set-bounds', { bounds: latest });
        } catch {
          if (sent === latest) sent = null;
        }
      }
    } finally {
      updatingBounds = false;
    }
  }

  async function sendClose(): Promise<void> {
    generation += 1;
    cancelFrame?.();
    cancelFrame = null;
    pendingBounds = null;
    if (!attached) return;
    attached = false;
    sent = null;
    try {
      await ipc.invoke('preview:close-view', {});
    } catch {
      // 닫기 실패는 화면에 알릴 방법이 없다(메인이 창 정리 때 뷰를 함께 정리한다).
    }
  }

  return {
    scheduleSync(sync) {
      if (disposed || cancelFrame !== null) return;
      const run = () => {
        cancelFrame = null;
        sync();
      };
      if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
        const frame = requestAnimationFrame(run);
        cancelFrame = () => cancelAnimationFrame(frame);
      } else {
        const timer = setTimeout(run, 16);
        cancelFrame = () => clearTimeout(timer);
      }
    },
    async update(next) {
      if (disposed) return;
      bounds = next;
      if (stopped) return;
      if (!hasVisibleArea(next)) return; // 폭·높이 0이면 호출을 생략하고 보일 크기를 기다린다.
      if (phase === 'failed') return; // 실패한 뒤에는 [↻ 새로고침]으로만 다시 시도한다.
      if (!attached) {
        await show(next);
        return;
      }
      await updateBounds(next);
    },
    async reload() {
      if (disposed || bounds === null || !hasVisibleArea(bounds)) return;
      stopped = false;
      pendingBounds = null;
      await show(bounds);
    },
    async close() {
      if (disposed) return;
      stopped = true;
      const closing = sendClose();
      emit('closed');
      await closing;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      stopped = true;
      await sendClose();
      phase = 'closed';
    },
    state: () => ({ phase, reason }),
  };
}
