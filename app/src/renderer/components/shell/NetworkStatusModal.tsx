/**
 * TASK-325 · REQ-1 — 인터넷 연결 끊김 경고 팝업 · 상단 오프라인 배지 · 온라인 복구 알림.
 * - `window` `offline`/`online` 이벤트와 `navigator.onLine`으로 네트워크 상태를 감지한다.
 * - 오프라인 감지 시 중앙 경고 팝업을 열고, 사용자가 닫으면 강제 재팝업 없이 상단 `⚠ 오프라인 상태` 배지만 유지한다.
 * - 온라인 복구(이벤트 또는 `[연결 다시 확인]` 성공) 시 팝업을 자동으로 닫고 4초간 상단 복구 알림을 표시한다.
 * - `DEC-33`: 인라인 스타일 0건 · HEX 0건(스타일은 `styles/v17-ui.css`).
 */

import { useCallback, useEffect, useId, useReducer, useRef } from 'react';
import { useDialog } from '../common/useDialog';

export const RECOVERY_NOTICE_DURATION_MS = 4000;

export type NetworkStatusMode = 'online' | 'offline-modal' | 'offline-badge' | 'recovered';

export interface NetworkStatusState {
  readonly mode: NetworkStatusMode;
  readonly checkFeedback: string | null;
  readonly checkCount: number;
}

export type NetworkStatusAction =
  | { readonly type: 'offline' }
  | { readonly type: 'online' }
  | { readonly type: 'dismiss' }
  | { readonly type: 'reopen' }
  | { readonly type: 'recheck'; readonly online: boolean }
  | { readonly type: 'recovery-timeout' };

/** 현재 런타임의 `navigator.onLine` 값을 안전하게 읽는다(SSR·미지원 환경은 온라인으로 간주). */
export function readNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

/** 초기 네트워크 알림 상태를 만든다(`online === false`면 즉시 중앙 경고 팝업). */
export function createInitialNetworkStatus(online: boolean = readNavigatorOnline()): NetworkStatusState {
  return {
    mode: online ? 'online' : 'offline-modal',
    checkFeedback: null,
    checkCount: 0,
  };
}

/** 중앙 오프라인 팝업이 현재 열려 있는지 판별한다(`Studio` `anyModalOpen` 연동용). */
export function isNetworkModalOpen(state: NetworkStatusState): boolean {
  return state.mode === 'offline-modal';
}

/** 네트워크 알림 상태 전이 리듀서(순수 함수). */
export function reduceNetworkStatus(state: NetworkStatusState, action: NetworkStatusAction): NetworkStatusState {
  switch (action.type) {
    case 'offline':
      // 사용자가 닫아 상단 배지로 내린 상태라면 오프라인이 계속돼도 강제 재팝업하지 않는다.
      if (state.mode === 'offline-badge' || state.mode === 'offline-modal') return state;
      return { mode: 'offline-modal', checkFeedback: null, checkCount: 0 };
    case 'online':
      if (state.mode !== 'offline-modal' && state.mode !== 'offline-badge') return state;
      return { mode: 'recovered', checkFeedback: null, checkCount: 0 };
    case 'dismiss':
      if (state.mode !== 'offline-modal') return state;
      return { mode: 'offline-badge', checkFeedback: null, checkCount: 0 };
    case 'reopen':
      if (state.mode !== 'offline-badge') return state;
      return { mode: 'offline-modal', checkFeedback: null, checkCount: 0 };
    case 'recheck': {
      if (action.online) {
        return { mode: 'recovered', checkFeedback: null, checkCount: 0 };
      }
      const nextCount = state.checkCount + 1;
      const suffix = nextCount > 1 ? ` (${nextCount}회 확인)` : '';
      return {
        mode: state.mode === 'online' || state.mode === 'recovered' ? 'offline-modal' : state.mode,
        checkFeedback: `아직 오프라인 상태입니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.${suffix}`,
        checkCount: nextCount,
      };
    }
    case 'recovery-timeout':
      if (state.mode !== 'recovered') return state;
      return { mode: 'online', checkFeedback: null, checkCount: 0 };
  }
}

interface NetworkOfflineDialogProps {
  readonly checkFeedback: string | null;
  readonly onRecheck: () => void;
  readonly onDismiss: () => void;
}

function NetworkOfflineDialog({ checkFeedback, onRecheck, onDismiss }: NetworkOfflineDialogProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useDialog(panelRef, onDismiss);

  return (
    <div
      className="setup-backdrop v17-net-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        className="panel v17-net-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="panel-head v17-net-head">
          <strong id={titleId} className="v17-net-title">
            ⚠ 인터넷 연결이 끊겼습니다
          </strong>
          <span className="pill tone-warn">오프라인</span>
        </div>

        <div className="panel-body v17-net-body">
          <p className="v17-net-desc">
            진행 중인 AI 응답·도구 실행이 중단되거나 응답이 지연될 수 있으며, 연결이 복구되면 자동으로 알림이 닫힙니다.
          </p>

          {checkFeedback !== null && (
            <p className="v17-net-feedback" role="status" aria-live="polite">
              {checkFeedback}
            </p>
          )}

          <div className="v17-net-actions">
            <button type="button" className="btn btn-sm btn-accent" onClick={onRecheck}>
              연결 다시 확인
            </button>
            <button type="button" className="btn btn-sm" onClick={onDismiss}>
              닫기
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export interface NetworkStatusModalProps {
  /** 중앙 팝업 열림 여부 변화 콜백(`Studio.tsx`의 `anyModalOpen` 연동). */
  readonly onModalOpenChange?: (open: boolean) => void;
  /** SSR·단위 테스트용 초기 상태 주입(미지정 시 `navigator.onLine` 기준 자동 초기화). */
  readonly initialState?: NetworkStatusState;
  /** 온라인 여부 재점검 함수(미지정 시 `readNavigatorOnline`). */
  readonly checkOnline?: () => boolean;
  /** 복구 알림 자동 숨김 시간(ms, 기본 4000). */
  readonly recoveryDurationMs?: number;
}

export function NetworkStatusModal({
  onModalOpenChange,
  initialState,
  checkOnline = readNavigatorOnline,
  recoveryDurationMs = RECOVERY_NOTICE_DURATION_MS,
}: NetworkStatusModalProps) {
  const [state, dispatch] = useReducer(
    reduceNetworkStatus,
    undefined,
    () => initialState ?? createInitialNetworkStatus(checkOnline()),
  );

  const modalOpen = isNetworkModalOpen(state);
  const onModalOpenChangeRef = useRef(onModalOpenChange);
  onModalOpenChangeRef.current = onModalOpenChange;

  useEffect(() => {
    onModalOpenChangeRef.current?.(modalOpen);
  }, [modalOpen]);

  useEffect(() => () => {
    onModalOpenChangeRef.current?.(false);
  }, []);

  useEffect(() => {
    const handleOffline = () => dispatch({ type: 'offline' });
    const handleOnline = () => dispatch({ type: 'online' });
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  useEffect(() => {
    if (state.mode !== 'recovered') return;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'recovery-timeout' });
    }, recoveryDurationMs);
    return () => window.clearTimeout(timer);
  }, [state.mode, recoveryDurationMs]);

  const handleRecheck = useCallback(() => {
    dispatch({ type: 'recheck', online: checkOnline() });
  }, [checkOnline]);

  const handleDismiss = useCallback(() => {
    dispatch({ type: 'dismiss' });
  }, []);

  const handleReopen = useCallback(() => {
    dispatch({ type: 'reopen' });
  }, []);

  if (state.mode === 'offline-modal') {
    return (
      <NetworkOfflineDialog
        checkFeedback={state.checkFeedback}
        onRecheck={handleRecheck}
        onDismiss={handleDismiss}
      />
    );
  }

  if (state.mode === 'offline-badge') {
    return (
      <div className="v17-net-toast-anchor" role="status" aria-live="polite">
        <button
          type="button"
          className="v17-net-offline-badge"
          title="클릭하면 인터넷 연결 안내 팝업을 다시 엽니다"
          onClick={handleReopen}
        >
          ⚠ 오프라인 상태
        </button>
      </div>
    );
  }

  if (state.mode === 'recovered') {
    return (
      <div className="v17-net-toast-anchor" role="status" aria-live="polite">
        <div className="v17-net-recovered-toast">
          ✅ 인터넷 연결이 복구되었습니다
        </div>
      </div>
    );
  }

  return null;
}
