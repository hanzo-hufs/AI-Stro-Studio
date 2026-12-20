/**
 * TASK-321 · REQ-2 (`DEC-335` · `DEC-409`) — Computer Use 상단 화면 제어 경고 배너.
 * - `active === true` 또는 `grant !== null`일 때만 앱 최상단에 표시하며, 평소(`!active && !grant`)에는 `null`을 반환한다.
 * - `DEC-33`: 인라인 `style=` 0건 · HEX 0건(스타일은 `styles/v17-ui.css`).
 */

import type { ComputerUseStatePayload } from '../../../../contracts/ipc-channels';
import { CLI_LABEL } from '../../data/bridge';
import { sanitizeDisplayText } from '../../logic/readable';

export interface ComputerUseBannerProps {
  readonly state: ComputerUseStatePayload | null | undefined;
  readonly onGrant?: () => void;
  readonly onRevokeGrant?: () => void;
  readonly onEmergencyStop?: () => void;
}

export function isComputerUseBannerVisible(state: ComputerUseStatePayload | null | undefined): boolean {
  if (!state) return false;
  return state.active === true || state.grant !== null;
}

export function ComputerUseBanner({ state, onGrant, onRevokeGrant, onEmergencyStop }: ComputerUseBannerProps) {
  if (!state || !isComputerUseBannerVisible(state)) return null;

  const actor = state.holder ?? state.grant;
  const dept = actor ? sanitizeDisplayText(actor.dept, 80) : 'AI 세션';
  const cliLabel = actor ? (CLI_LABEL[actor.cli] ?? actor.cli) : null;
  const lastTool = state.holder?.lastTool && state.holder.lastTool.trim() !== ''
    ? sanitizeDisplayText(state.holder.lastTool, 120)
    : null;
  const grantTaskId = state.grant?.taskId && state.grant.taskId.trim() !== ''
    ? sanitizeDisplayText(state.grant.taskId, 40)
    : null;

  return (
    <div
      className="v17-cu-banner"
      role="alert"
      aria-live="assertive"
      data-cu-active={state.active ? 'true' : 'false'}
    >
      <div className="v17-cu-main">
        <span className="v17-cu-pulse" aria-hidden="true" />
        <strong className="v17-cu-title">
          {state.grant !== null ? 'AI가 화면을 제어 중입니다' : 'AI가 화면 제어 허가를 대기 중입니다'}
        </strong>
        <span className="v17-cu-actor">
          {dept}
          {cliLabel ? ` · ${cliLabel}` : ''}
        </span>
        {lastTool !== null && (
          <span className="v17-cu-tool mono">최근 도구: {lastTool}</span>
        )}
        {state.active === true && state.grant === null && (
          <span className="v17-cu-hint" role="note">
            조작 실행 전 [1회 화면 제어 허가]를 눌러 주세요
          </span>
        )}
        {state.grant !== null && (
          <span className="v17-cu-grant-pill">
            1회 허가 활성{grantTaskId ? ` · ${grantTaskId}` : ''}
          </span>
        )}
      </div>
      <div className="v17-cu-actions">
        {state.active === true && state.grant === null && onGrant && (
          <button
            type="button"
            className="btn btn-sm v17-cu-grant"
            onClick={onGrant}
          >
            1회 화면 제어 허가
          </button>
        )}
        {state.grant !== null && (
          <button
            type="button"
            className="btn btn-sm v17-cu-revoke"
            disabled={!onRevokeGrant}
            onClick={onRevokeGrant}
          >
            허가 회수
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-danger v17-cu-estop"
          disabled={!onEmergencyStop}
          onClick={onEmergencyStop}
        >
          즉시 긴급 정지 (E-STOP)
        </button>
      </div>
    </div>
  );
}
