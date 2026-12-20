import { createContext, useContext } from 'react';
import type { RoleFailoverStatePayload } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, formatClock } from '../../data/bridge';

/**
 * TASK-202(DEC-287): 권한대행 알림 바의 `[다른 AI로 전환]`이 ManualFailoverModal을 열 수 있도록 Studio가 내려 주는 콜백.
 * SessionStage가 props를 추가로 실어 나르지 않아도 되게 Context로 연결한다(값이 없으면 버튼을 숨긴다).
 */
export const RoleFailoverSwitchContext = createContext<((roleKey: string) => void) | null>(null);

interface Props {
  readonly state: RoleFailoverStatePayload;
  readonly busy: boolean;
  readonly onTakeover: () => void;
  readonly onReturn: () => void;
  /** 직접 지정이 있으면 Context보다 우선한다(테스트·재사용용). */
  readonly onSwitchAi?: () => void;
}

export function RoleFailoverBanner({ state, busy, onTakeover, onReturn, onSwitchAi }: Props) {
  const fromContext = useContext(RoleFailoverSwitchContext);
  if (state.status === 'normal') return null;
  const switchHandler = onSwitchAi ?? (fromContext ? () => fromContext(state.roleKey) : undefined);
  const original = CLI_LABEL[state.originalCli];
  const acting = state.actingCli ? CLI_LABEL[state.actingCli] : '대행 AI';
  const resets = state.originalResetsAt ? formatClock(state.originalResetsAt) : '';
  const text = state.status === 'takeover-pending'
    ? `원래 ${state.scope}(${original}) 역할을 ${acting}가 대행할 준비가 되었습니다.`
    : state.status === 'acting'
      ? `${acting}가 ${state.scope} 역할을 대행 중입니다.${resets ? ` 원래 AI 복구 예정 ${resets}` : ''}`
      : state.status === 'return-pending'
        ? `현재 턴이 끝나면 ${original} 역할로 복귀합니다.`
        : '현재 사용 가능한 대행 AI가 없습니다.';
  return (
    <div className={`failover-banner role-failover-banner${state.status === 'takeover-pending' ? ' takeover' : ''}`} role="status">
      <span className="failover-text">
        <strong>{state.scope} 권한대행</strong>
        <span>{text}</span>
        {state.status === 'takeover-pending' && <span className="muted small">취임하면 최근 대화 일부(설정한 턴 수)가 선택한 AI에 전달됩니다.</span>}
        {state.hotSwapped && state.actingModel && <span className="pill tone-accent">{acting} · {state.actingModel.model}</span>}
      </span>
      {state.status === 'takeover-pending' && (
        <button type="button" className="btn btn-sm btn-accent" disabled={busy} onClick={onTakeover}>
          권한대행 시작
        </button>
      )}
      {/* TASK-238(REQ-1): acting 상태의 두 버튼은 한 묶음으로 오른쪽 끝에 붙인다(글 영역은 왼쪽에 남음, 줄바꿈 때도 함께 이동). */}
      {state.status === 'acting' && (
        <div className="role-failover-actions">
          {switchHandler && (
            <button type="button" className="btn btn-sm btn-accent role-failover-switch" disabled={busy} onClick={switchHandler}>
              다른 AI로 전환
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={onReturn}>
            지금 원래 AI로 복귀
          </button>
        </div>
      )}
    </div>
  );
}
