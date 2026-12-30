/**
 * TASK-422 · REQ-1 — Computer Use 전 화면 중앙 허가 요청 팝업.
 * - AI가 실제 화면 제어를 요청할 때(`active === true && grant === null && holder !== null && !estopActive`)만 표시한다.
 * - `DEC-33`: 인라인 `style=` 0건 · HEX 0건(스타일은 `styles/v17-ui.css`).
 */

import { useRef, type KeyboardEvent } from 'react';
import type { ComputerUseStatePayload } from '../../../../contracts/ipc-channels';
import { CLI_LABEL } from '../../data/bridge';
import { sanitizeDisplayText } from '../../logic/readable';
import { useDialog } from '../common/useDialog';

const FOCUSABLE_SELECTOR = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function trapDialogFocus(container: HTMLElement | null, event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab' || !container) return;
  const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  if (focusables.length === 0) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey) {
    if (active === first || active === container || !container.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

export interface ComputerUseGrantModalProps {
  readonly state: ComputerUseStatePayload;
  readonly estopActive: boolean;
  readonly onGrant: () => void;
  readonly onDismiss: () => void;
  readonly onEmergencyStop: () => void;
}

export function computerUseRequestKey(state: ComputerUseStatePayload | null | undefined): string | null {
  if (!state?.holder) return null;
  return `${state.holder.sessionId}:${state.holder.acquiredAt}`;
}

export function shouldShowComputerUseGrantModal(
  state: ComputerUseStatePayload | null | undefined,
  estopActive: boolean,
  dismissedKey: string | null,
): boolean {
  if (!state) return false;
  if (state.active !== true || state.grant !== null || estopActive || state.holder === null) return false;
  const reqKey = computerUseRequestKey(state);
  return reqKey !== null && reqKey !== dismissedKey;
}

export function ComputerUseGrantModal({
  state,
  estopActive,
  onGrant,
  onDismiss,
  onEmergencyStop,
}: ComputerUseGrantModalProps) {
  const holder = state.holder;
  const panelRef = useRef<HTMLElement | null>(null);
  useDialog(panelRef, holder ? onDismiss : undefined);
  if (!holder) return null;

  const dept = sanitizeDisplayText(holder.dept, 80);
  const cliLabel = CLI_LABEL[holder.cli] ?? holder.cli;
  const lastTool =
    holder.lastTool && holder.lastTool.trim() !== ''
      ? sanitizeDisplayText(holder.lastTool, 120)
      : null;

  return (
    <div className="setup-backdrop v17-cu-modal-backdrop" role="presentation">
      <section
        ref={panelRef}
        tabIndex={-1}
        className="panel v17-cu-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cu-grant-modal-title"
        onKeyDown={(event) => trapDialogFocus(panelRef.current, event)}
      >
        <div className="panel-head v17-cu-modal-head">
          <strong id="cu-grant-modal-title" className="v17-cu-modal-title">
            화면 제어 허가 요청
          </strong>
          <span className="pill tone-warn">1회 허가 대기</span>
        </div>
        <div className="panel-body v17-cu-modal-body">
          <div className="v17-cu-modal-actor">
            <span className="v17-cu-modal-actor-label">요청 AI</span>
            <strong className="v17-cu-modal-actor-name">
              {dept} · {cliLabel}
            </strong>
            {lastTool !== null && (
              <span className="v17-cu-tool mono">최근 도구: {lastTool}</span>
            )}
          </div>
          <p className="v17-cu-modal-desc">
            이 AI가 앱 화면을 클릭·입력하려고 합니다. 허가하면 현재 작업 1회 동안 앱 창 제어가 허용됩니다.
          </p>
          <div className="v17-cu-modal-actions">
            <button
              type="button"
              className="btn btn-sm btn-danger v17-cu-estop"
              onClick={onEmergencyStop}
            >
              긴급 정지 (E-STOP)
            </button>
            <div className="v17-cu-modal-actions-right">
              <button
                type="button"
                className="btn btn-sm v17-cu-modal-dismiss"
                onClick={onDismiss}
              >
                지금은 거절
              </button>
              <button
                type="button"
                className="btn btn-sm btn-accent v17-cu-modal-grant"
                disabled={estopActive}
                onClick={onGrant}
              >
                1회 화면 제어 허가
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
