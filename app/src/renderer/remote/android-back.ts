/**
 * Android 하드웨어/제스처 뒤로가기 LIFO 핸들러 스택 및 단계별 화면 히스토리 유틸.
 * - MainActivity.java의 OnBackPressedCallback이 `window.__aistroHandleAndroidBack()`을 호출한다.
 * - 가장 늦게 등록된(가장 위 레이어) 핸들러부터 실행하며, `true`를 반환한 첫 핸들러에서 중단한다.
 * - 모든 핸들러가 `false`를 반환하면(최상위 루트 화면) 네이티브가 앱을 종료(`finish()`)한다.
 */
export type AndroidBackHandler = () => boolean;

interface AndroidBackWindow {
  __aistroHandleAndroidBack?: () => boolean;
}

const handlers: AndroidBackHandler[] = [];

/** 등록된 핸들러를 LIFO(최상위 레이어 우선) 순으로 실행한다. */
export function dispatchAndroidBack(): boolean {
  const snapshot = handlers.slice();
  for (let i = snapshot.length - 1; i >= 0; i -= 1) {
    const handler = snapshot[i];
    if (handler && handler()) return true;
  }
  return false;
}

/** 뒤로가기 핸들러를 스택 최상단에 등록하고 해제 함수를 반환한다. */
export function registerAndroidBackHandler(handler: AndroidBackHandler): () => void {
  handlers.push(handler);
  if (typeof window !== 'undefined') {
    (window as unknown as AndroidBackWindow).__aistroHandleAndroidBack = dispatchAndroidBack;
  }
  return () => {
    const idx = handlers.lastIndexOf(handler);
    if (idx !== -1) handlers.splice(idx, 1);
  };
}

/** 테스트 전용: 전역 핸들러 스택을 초기화한다. */
export function resetAndroidBackHandlersForTest(): void {
  handlers.length = 0;
}

/**
 * 화면/탭 이동 시 이전 화면을 히스토리 스택에 기록한다.
 * - 동일 화면 이동은 무시한다.
 * - 루트(홈) 화면으로 돌아가면 스택을 비워 홈에서 뒤로가기 시 앱 종료가 자연스럽게 이어지도록 한다.
 */
export function pushNavHistory<T>(
  stack: readonly T[],
  from: T,
  to: T,
  root: T,
  limit = 16,
): readonly T[] {
  if (from === to) return stack;
  if (to === root) return [];
  if (stack.length > 0 && stack[stack.length - 1] === from) return stack;
  const next = [...stack, from];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export interface PopNavHistoryResult<T> {
  readonly handled: boolean;
  readonly next: T;
  readonly rest: readonly T[];
}

/**
 * 뒤로가기 시 직전 화면(또는 루트 화면)을 꺼낸다.
 * - 이미 루트 화면이고 스택이 비어 있으면 `handled: false`를 반환한다.
 */
export function popNavHistory<T>(
  stack: readonly T[],
  current: T,
  root: T,
): PopNavHistoryResult<T> {
  const rest = stack.slice();
  while (rest.length > 0) {
    const prev = rest.pop() as T;
    if (prev !== current) {
      return { handled: true, next: prev, rest };
    }
  }
  if (current !== root) {
    return { handled: true, next: root, rest: [] };
  }
  return { handled: false, next: current, rest: [] };
}
