import { useEffect } from 'react';
import type { ProjectRoleSpec } from '../../../../contracts/ipc-channels';
import { CLI_LABEL } from '../../data/bridge';
import { sanitizeDisplayText } from '../../logic/readable';

interface ConfirmProps {
  readonly mode: 'confirm';
  readonly role: ProjectRoleSpec;
  readonly onStart: () => void;
  readonly onCancel: () => void;
}

interface FallbackProps {
  readonly mode: 'fallback';
  readonly role: ProjectRoleSpec;
  readonly summary: string;
  readonly reason: string;
  readonly onContinue: () => void;
  readonly onCancel: () => void;
}

type Props = ConfirmProps | FallbackProps;

export function RetireRoleDialog(props: Props) {
  // TASK-322: Escape 키로 안전하게 닫는다(해체 시작 전 확인·취소 단계).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      props.onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.onCancel]);
  const title = props.mode === 'confirm' ? '부서 해체 절차' : '자동 요약으로 진행할까요?';
  return (
    <div className="setup-backdrop retire-dialog-backdrop" role="presentation">
      <section className="panel role-modal retire-role-dialog" role="dialog" aria-modal="true" aria-labelledby="retire-role-title">
        <div className="panel-head">
          <strong id="retire-role-title">{title}</strong>
          <span className="pill tone-warn">{sanitizeDisplayText(props.role.dept, 80)}</span>
        </div>
        <div className="panel-body">
          <p className="small secondary">
            {CLI_LABEL[props.role.cli]} · {sanitizeDisplayText(props.role.model, 100)} + {sanitizeDisplayText(props.role.effort, 40)}
          </p>
          {props.mode === 'confirm' ? (
            <p>
              이 부서가 맡았던 일을 보고서로 받아 Head에게 확인을 요청하고, Head가 승인하면 삭제합니다. 작업 중이거나 승인·예약 메시지가 남아 있으면 시작할 수 없습니다.
            </p>
          ) : (
            <>
              <p role="status">Body 응답을 받을 수 없습니다: {sanitizeDisplayText(props.reason, 240)}. 아래 자동 요약을 Head에게 보내 확인을 요청할 수 있습니다.</p>
              <pre className="retire-summary">{sanitizeDisplayText(props.summary, 4000)}</pre>
            </>
          )}
          <div className="row">
            {props.mode === 'confirm' ? (
              <button type="button" className="btn btn-danger" onClick={props.onStart}>해체 절차 시작</button>
            ) : (
              <button type="button" className="btn btn-danger" onClick={props.onContinue}>자동 요약으로 계속</button>
            )}
            <button type="button" className="btn" onClick={props.onCancel}>{props.mode === 'confirm' ? '취소' : '해체 취소'}</button>
          </div>
        </div>
      </section>
    </div>
  );
}
