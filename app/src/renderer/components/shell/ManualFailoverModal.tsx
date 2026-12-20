import { useEffect, useId, useRef, useState } from 'react';
import type { CliId, ModelSelection } from '../../../../contracts/cli-adapter';
import type { SessionState } from '../../../../contracts/hub-events';
import type { PersonalPlansConfig } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, errorText } from '../../data/bridge';
import { needsHighCostConsent, recommendDispatchModel } from '../../logic/dispatch';
import { failoverCandidateView, FAILOVER_CANDIDATE_CLIS } from '../../logic/failover-candidates';
import { pctClass } from '../../logic/gauge';
import type { QuotaSnapshots } from '../../logic/quota';
import { cliToAi, effortsFor, modelsFor } from '../../logic/wizard';

/** DEC-259: 6-AI 전부(DeepSeek·Grok 포함) Head·Body 권한대행 후보로 선택 가능하다. */
const CANDIDATES: readonly CliId[] = FAILOVER_CANDIDATE_CLIS;

export { manualFailoverActions } from '../../logic/failover-candidates';

export interface ManualFailoverProps {
  readonly dept: string;
  readonly originalCli: CliId;
  readonly currentCli: CliId;
  /** 대상 역할의 직책. 생략하면 Head로 본다(딥시크 후보 없음). */
  readonly rank?: 'Head' | 'Body';
  readonly acting: boolean;
  /**
   * TASK-202(DEC-287): 이미 대행 중인 세션에서 [다른 AI로 전환]으로 연 경우 true.
   * 이때는 `acting`이어도 제출을 막지 않고 후보 카드에서 현재 대행 AI를 `현재 대행 중` 배지로 비활성화한다.
   */
  readonly switchMode?: boolean;
  readonly state?: SessionState;
  readonly awaitingApproval?: boolean;
  readonly pending?: boolean;
  readonly plans: PersonalPlansConfig;
  readonly quota: QuotaSnapshots | null;
  readonly onClose: () => void;
  readonly onConfirm: (cli: CliId, selection: ModelSelection, allowHighCost: boolean) => Promise<{ readonly ok: boolean; readonly error: string | null }>;
}

/** 후보 AI 카드 1장: 이름 · 상태 배지 · 5시간/주간/월간 게이지(또는 DeepSeek 잔액 한 줄). */
function CandidateCard({
  cli,
  selected,
  disabled,
  reason,
  bars,
  balanceLine,
  onSelect,
}: {
  readonly cli: CliId;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly reason: string | null;
  readonly bars: readonly { readonly key: string; readonly label: string; readonly pct: number | null }[];
  readonly balanceLine: string | null;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={`${CLI_LABEL[cli]} 후보${reason ? ` (${reason})` : ''}`}
      className={`mf-candidate${selected ? ' active' : ''}${reason ? ' is-blocked' : ''}`}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="mf-candidate-head">
        <span className="mf-candidate-name">{CLI_LABEL[cli]}</span>
        {selected && <span className="pill tone-accent mf-badge-selected">선택됨</span>}
        {reason && <span className="pill tone-warn mf-badge-blocked">{reason}</span>}
      </span>
      {balanceLine !== null ? (
        <span className="mf-balance-line mono">{balanceLine}</span>
      ) : (
        <span className="mf-bars">
          {bars.map((bar) => (
            <span className="mf-bar" key={bar.key}>
              <span className="mf-bar-label">{bar.label}</span>
              {bar.pct === null ? (
                <span className="mf-bar-unknown">미확인</span>
              ) : (
                <>
                  <span className="balance-track mf-bar-track">
                    <span className={`fill-${cli} ${pctClass(bar.pct)}`} />
                  </span>
                  <span className="mf-bar-pct mono">{bar.pct}%</span>
                </>
              )}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

export function ManualFailoverModal({ dept, originalCli, currentCli, acting, switchMode = false, state, awaitingApproval, pending, plans, quota, onClose, onConfirm }: ManualFailoverProps) {
  const id = useId();
  const candidates = CANDIDATES;
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [cli, setCli] = useState<CliId | ''>('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);

  const models = cli ? modelsFor(cliToAi(cli), plans) : [];
  const efforts = cli ? effortsFor(cliToAi(cli)) : [];
  const highCost = cli !== '' && model !== '' && needsHighCostConsent(cli, model, effort);
  // TASK-322(DEC-322 후속): 이미 대행 중인 슬롯에서도 복귀 선행 없이 다른 적격 AI로 바로 1단계 전환한다.
  // 막는 조건은 승인 대기·세션 작업 중뿐이며, 현재 대행 AI 자신만 `현재 대행 중`으로 비활성화한다.
  const blocked = state === 'AWAITING_USER_TUI' || awaitingApproval ? '승인 대기 중에는 전환할 수 없습니다.'
    : state === 'BUSY' || state === 'STARTING' || state === 'SWITCHING_MODEL' || pending ? '세션 작업이 끝난 뒤 전환할 수 있습니다.' : null;
  const selectedView = cli === '' ? null : failoverCandidateView(cli, plans, quota);
  const selectedReason = selectedView === null ? '선택 필요' : (acting && cli === currentCli ? '현재 대행 중' : selectedView.unavailableReason);
  const valid = cli !== '' && selectedReason === null && models.includes(model) && efforts.includes(effort);
  const canSubmit = valid && !blocked && !busy && (!highCost || consent);

  const pick = (candidate: CliId) => {
    setCli(candidate);
    const ai = cliToAi(candidate);
    setModel(recommendDispatchModel(candidate, modelsFor(ai, plans), null, false) ?? '');
    const available = effortsFor(ai);
    setEffort(available.includes('medium') ? 'medium' : available[0] ?? '');
    setConsent(false);
    setError(null);
  };

  const submit = async () => {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await onConfirm(cli, { model, effort }, highCost && consent);
      if (result.ok) onClose();
      else setError(result.error ?? '권한대행 전환에 실패했습니다.');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="manual-failover-modal" aria-labelledby={`${id}-title`}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (!submitting.current && !busy) onClose();
      }}
      onCancel={event => {
        event.preventDefault();
        if (!submitting.current) onClose();
      }}>
      <form className="manual-failover-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <h2 id={`${id}-title`}>{switchMode || acting ? '다른 AI로 전환' : '권한대행 전환'}</h2>
        <p>{dept} · 현재 {CLI_LABEL[currentCli]}</p>
        <span className="label" id={`${id}-cli-label`}>대행 AI</span>
        <div className="mf-candidate-grid" role="radiogroup" aria-labelledby={`${id}-cli-label`}>
          {candidates.filter(candidate => candidate !== originalCli).map(candidate => {
            const view = failoverCandidateView(candidate, plans, quota);
            const reason = acting && candidate === currentCli ? '현재 대행 중' : view.unavailableReason;
            return (
              <CandidateCard
                key={candidate}
                cli={candidate}
                selected={cli === candidate}
                disabled={busy || reason !== null}
                reason={reason}
                bars={view.bars}
                balanceLine={view.balanceLine}
                onSelect={() => pick(candidate)}
              />
            );
          })}
        </div>
        <label htmlFor={`${id}-model`}>모델</label>
        <select className="select" id={`${id}-model`} value={model} disabled={!cli || busy} onChange={event => { setModel(event.target.value); setConsent(false); }}>
          {model === '' && <option value="">모델 선택</option>}
          {models.map(value => <option key={value}>{value}</option>)}
        </select>
        <label htmlFor={`${id}-effort`}>추론 수준</label>
        <select className="select" id={`${id}-effort`} value={effort} disabled={!cli || busy} onChange={event => { setEffort(event.target.value); setConsent(false); }}>
          {effort === '' && <option value="">추론 수준 선택</option>}
          {efforts.map(value => <option key={value}>{value}</option>)}
        </select>
        {highCost && <label className="row"><input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)} /> G-19 초고비용 모델 사용에 동의합니다.</label>}
        {acting && !switchMode && <p className="small muted">이미 대행 중입니다. 다른 적격 AI를 고르면 바로 전환합니다.</p>}
        {blocked && <p role="status">{blocked}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="manual-failover-actions">
          <button className="btn" type="button" onClick={onClose} disabled={busy}>취소</button>
          <button className="btn btn-accent" type="submit" disabled={!canSubmit}>{busy ? '전환 중…' : '전환'}</button>
        </div>
      </form>
    </dialog>
  );
}
