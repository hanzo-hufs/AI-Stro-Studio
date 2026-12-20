import { useState, type ReactNode } from 'react';
import type { DeveloperModePolicyException } from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';

export interface DevExceptionProposalView {
  readonly projectId: string;
  readonly kind: DeveloperModePolicyException['kind'];
  readonly pattern: string;
  readonly reason: string;
}

export interface DevExceptionProposalCardProps {
  readonly proposal: DevExceptionProposalView;
  readonly devModeEnabled: boolean;
  readonly onApply?: (proposal: DevExceptionProposalView) => Promise<void> | void;
  readonly onDismiss?: (proposal: DevExceptionProposalView) => void;
}

/**
 * Head가 제안한 안전한 개발자 모드 예외 규칙 1건 승인 카드.
 * 자동 적용 경로 없음 — 사용자가 직접 [1클릭 예외 적용]을 눌러야 반영된다.
 */
export function DevExceptionProposalCard({
  proposal,
  devModeEnabled,
  onApply,
  onDismiss,
}: DevExceptionProposalCardProps): ReactNode {
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kindLabel = proposal.kind === 'command-prefix' ? '명령 접두사' : '경로 접두사';
  const displayPattern =
    proposal.pattern.length > 240 ? `${proposal.pattern.slice(0, 240)}...` : proposal.pattern;

  const handleApply = async (): Promise<void> => {
    if (!devModeEnabled || busy || applied) return;
    setBusy(true);
    setError(null);
    try {
      if (onApply) {
        await onApply(proposal);
        setApplied(true);
        return;
      }
      const ipc = getIpc();
      if (!ipc) {
        setError('앱 IPC 연결이 없어 예외를 적용할 수 없습니다.');
        return;
      }
      const res = await ipc.invoke('dev-mode:apply-exception', {
        projectId: proposal.projectId,
        kind: proposal.kind,
        pattern: proposal.pattern,
        reason: proposal.reason,
      });
      if (!res.ok) {
        setError(res.error ?? '예외 규칙 적용에 실패했습니다.');
        return;
      }
      setApplied(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dev-proposal-card" aria-label="개발자 모드 예외 제안">
      <div className="dev-proposal-card__head">
        <span className="dev-proposal-card__tag">Head 제안 · {kindLabel}</span>
        <span className="dev-proposal-card__project">프로젝트: {proposal.projectId}</span>
      </div>
      <div className="dev-proposal-card__pattern">
        <code>{displayPattern}</code>
      </div>
      <p className="dev-proposal-card__reason">{proposal.reason}</p>
      {!devModeEnabled && (
        <p className="dev-proposal-card__notice">개발자 모드가 꺼져 있어 적용할 수 없습니다. 설정에서 먼저 활성화해 주세요.</p>
      )}
      {error && <p className="dev-mode-error" role="alert">{error}</p>}
      {applied && <p className="dev-mode-success">예외 규칙이 적용되었습니다.</p>}
      <div className="dev-proposal-card__actions">
        <button
          type="button"
          className="dev-mode-btn dev-mode-btn--primary"
          disabled={!devModeEnabled || busy || applied}
          onClick={() => void handleApply()}
        >
          {applied ? '적용됨' : busy ? '적용 중...' : '1클릭 예외 적용'}
        </button>
        <button
          type="button"
          className="dev-mode-btn"
          disabled={busy}
          onClick={() => onDismiss?.(proposal)}
        >
          무시
        </button>
      </div>
    </section>
  );
}
