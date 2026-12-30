/**
 * TASK-182(Q-27:2 · DEC-95): 안전 종료 프로토콜 진행 모달.
 * - `app:shutdown-progress`가 flow === 'running'으로 오면 5단계 진행(인수인계서 생성 · Body 작업 임시 중단 · 세션 정상 종료 · 리소스 정리 · 앱 종료),
 *   중단된 Body 목록, 인수인계서 상태를 보여 준다.
 * - [종료 취소]는 S3(stop-sessions)가 아직 pending일 때만 활성, [강제 종료]는 onForce(사용자 클릭)에서만 호출된다.
 * - 자동 결정 없음(사용자 클릭 전용). 인라인 style 0건 · HEX 0건.
 */

import { useRef, type KeyboardEvent } from 'react';
import type { BodySuspendRecord, ShutdownProgressPayload, ShutdownStepId, ShutdownStepState, ShutdownStepStatus } from '../../../../contracts/ipc-channels';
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

export const SHUTDOWN_STEP_LABELS: Readonly<Record<ShutdownStepId, string>> = {
  handover: '인수인계서 생성',
  'suspend-bodies': 'Body 작업 임시 중단',
  'stop-sessions': '세션 정상 종료',
  cleanup: '리소스 정리',
  quit: '앱 종료',
};

const STEP_ORDER: readonly ShutdownStepId[] = ['handover', 'suspend-bodies', 'stop-sessions', 'cleanup', 'quit'];

const STEP_STATUS_LABEL: Readonly<Record<ShutdownStepStatus, string>> = {
  pending: '대기',
  running: '진행 중',
  done: '완료',
  skipped: '건너뜀',
  failed: '실패',
};

const BODY_RESULT_LABEL: Readonly<Record<BodySuspendRecord['result'], string>> = {
  suspended: '중단됨',
  idle: '유휴(영향 없음)',
  failed: '실패',
  timeout: '시간 초과',
};

/** S3(세션 정상 종료)가 아직 시작되지 않았는가 — 취소 가능 조건. */
export function canCancelShutdown(progress: ShutdownProgressPayload): boolean {
  const s3 = progress.steps.find((s) => s.id === 'stop-sessions');
  return s3 === undefined || s3.status === 'pending';
}

function stepOf(progress: ShutdownProgressPayload, id: ShutdownStepId): ShutdownStepState | undefined {
  return progress.steps.find((s) => s.id === id);
}

interface Props {
  readonly progress: ShutdownProgressPayload;
  readonly busy?: boolean;
  /** [종료 취소] — S3 시작 전까지만 활성. */
  readonly onCancel?: () => void;
  /** [강제 종료] — 즉시 종료 요청(app:shutdown-start({ force: true })). */
  readonly onForce?: () => void;
}

export function ShutdownModal({ progress, busy = false, onCancel, onForce }: Props) {
  const cancelable = canCancelShutdown(progress) && onCancel !== undefined && !busy;
  const panelRef = useRef<HTMLElement | null>(null);
  useDialog(panelRef, cancelable ? onCancel : undefined);
  const handover = progress.handover;
  const stepDone = progress.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;

  return (
    <div
      className="setup-backdrop shutdown-backdrop"
      role="presentation"
      onKeyDown={(event) => {
        trapDialogFocus(panelRef.current, event);
        // TASK-322: Escape는 취소 가능한 상태에서만 닫기(=종료 취소)로 동작한다. 강제 종료·세션 종료 단계 중에는 무시한다.
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (cancelable) onCancel?.();
      }}
    >
      <section ref={panelRef} className="panel shutdown-modal" role="dialog" aria-modal="true" aria-labelledby="shutdown-title" tabIndex={-1}>
        <div className="panel-head">
          <strong id="shutdown-title">안전 종료 진행 중</strong>
          <span className="pill tone-warn">{stepDone}/{progress.steps.length || STEP_ORDER.length}단계</span>
        </div>
        <div className="panel-body">
          <p className="small secondary">
            작업 중인 Body를 안전하게 멈추고 인수인계서를 남긴 뒤 앱을 종료합니다. 세션 종료 단계가 시작되면 취소할 수 없습니다.
          </p>
          <ol className="shutdown-steps" aria-label="안전 종료 5단계">
            {STEP_ORDER.map((id) => {
              const step = stepOf(progress, id);
              const status: ShutdownStepStatus = step?.status ?? 'pending';
              return (
                <li key={id} className={`shutdown-step is-${status}`} data-step-id={id} data-step-status={status}>
                  <span className="shutdown-step-dot" aria-hidden />
                  <span className="shutdown-step-label">{SHUTDOWN_STEP_LABELS[id]}</span>
                  <span className={`pill tone-${status === 'done' ? 'done' : status === 'failed' ? 'err' : status === 'running' ? 'run' : 'muted'}`}>
                    {STEP_STATUS_LABEL[status]}
                  </span>
                  {step?.detail && <span className="small muted shutdown-step-detail">{step.detail}</span>}
                </li>
              );
            })}
          </ol>

          <section className="shutdown-section" aria-label="인수인계서 상태">
            <strong className="shutdown-section-title">인수인계서</strong>
            {handover.written ? (
              <p className="small">
                작성됨{handover.truncated ? ' (용량 상한으로 일부 절삭)' : ''} · <code className="mono">{handover.path}</code>
              </p>
            ) : handover.error ? (
              <p className="small shutdown-handover-err" role="alert">작성 실패: {handover.error}</p>
            ) : (
              <p className="small muted">아직 작성되지 않았습니다.</p>
            )}
          </section>

          <section className="shutdown-section" aria-label="중단된 Body 목록">
            <strong className="shutdown-section-title">Body 작업 중단 ({progress.bodies.length}건)</strong>
            {progress.bodies.length === 0 ? (
              <p className="small muted">중단할 작업 중인 Body가 없습니다.</p>
            ) : (
              <ul className="shutdown-bodies">
                {progress.bodies.map((body) => (
                  <li key={body.sessionKey} className={`shutdown-body is-${body.result}`}>
                    <strong>{body.dept}</strong> <span className="small muted">{body.ai}{body.taskId ? ` · ${body.taskId}` : ''}</span>
                    <span className={`pill tone-${body.result === 'suspended' ? 'done' : body.result === 'idle' ? 'muted' : 'warn'}`}>
                      {BODY_RESULT_LABEL[body.result]}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="panel-foot">
          <button type="button" className="btn btn-sm" disabled={!cancelable} onClick={() => onCancel?.()} title={cancelable ? undefined : '세션 종료 단계가 시작된 뒤에는 취소할 수 없습니다'}>
            종료 취소
          </button>
          <button type="button" className="btn btn-danger btn-sm" disabled={busy || onForce === undefined} onClick={() => onForce?.()}>
            강제 종료
          </button>
        </div>
      </section>
    </div>
  );
}
