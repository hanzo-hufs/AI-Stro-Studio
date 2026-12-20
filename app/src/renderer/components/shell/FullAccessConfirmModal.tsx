/**
 * TASK-321 · REQ-3 (`DEC-478`) · TASK-337 (`DEC-495`) · TASK-341 (`DEC-497`) — `'full-access'`(전체 권한 · 위험) 2단계 위험 고지 동의 모달.
 * - 쉬운 한국어 위험 고지(이 프로젝트의 모든 AI 세션 일괄 적용, 모든 명령·파일·Git 자동 실행, 자리비움 중에도 전체 권한 유지 · E-STOP 긴급정지·지시서 발행 전 사전 설명 원칙만 유지, Head 사전 브리핑 제공).
 * - 체크박스 2개를 모두 동의해야 `[전체 권한 켜기]`가 활성화되며, Esc/취소 시 기존 권한 모드를 유지한다.
 * - `DEC-33`: 인라인 스타일 0건 · HEX 0건(스타일은 `styles/v17-ui.css`).
 */

import { useId, useRef, useState } from 'react';
import { useDialog } from '../common/useDialog';

export interface FullAccessConfirmModalProps {
  readonly targetLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** SSR·테스트용 초기 체크 상태(기본 [false, false]). */
  readonly initialChecked?: readonly [boolean, boolean];
}

/** 두 위험 고지 체크박스에 모두 동의했을 때만 `full-access` 전환을 허용한다. */
export function canConfirmFullAccess(ackExecutionRisk: boolean, ackSafeguardLimit: boolean): boolean {
  return ackExecutionRisk === true && ackSafeguardLimit === true;
}

export function FullAccessConfirmModal({
  targetLabel,
  onConfirm,
  onCancel,
  initialChecked = [false, false],
}: FullAccessConfirmModalProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [ackExecutionRisk, setAckExecutionRisk] = useState<boolean>(initialChecked[0]);
  const [ackSafeguardLimit, setAckSafeguardLimit] = useState<boolean>(initialChecked[1]);

  useDialog(panelRef, onCancel);

  const canConfirm = canConfirmFullAccess(ackExecutionRisk, ackSafeguardLimit);

  return (
    <div
      className="setup-backdrop v17-fa-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        className="panel v17-fa-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="panel-head v17-fa-head">
          <strong id={titleId} className="v17-fa-title">
            ⚠ 전체 권한 (위험) 활성화 확인
          </strong>
          <span className="pill tone-err">고위험 모드</span>
        </div>

        <div className="panel-body v17-fa-body">
          <p className="v17-fa-sub">
            <strong>{targetLabel}</strong>의 권한 모드를 <strong>전체 권한 (위험)</strong>으로 바꾸면 <strong>이 프로젝트의 모든 AI 세션(Head + 전 부서)</strong>에 일괄 적용됩니다. 변경 전 아래 내용을 확인해 주세요.
          </p>

          <div className="v17-fa-risk-box" role="note" aria-label="전체 권한 위험 안내">
            <ul className="v17-fa-risk-list">
              <li>
                <strong>모든 명령·파일·Git 자동 실행:</strong> 이 프로젝트의 모든 AI 세션(Head + 전 부서)에서 파일 수정·삭제, 터미널 명령, Git 작업이 확인 창 없이 즉시 실행됩니다.
              </li>
              <li>
                <strong>유지되는 보호 장치:</strong> 자리비움 중에도 전체 권한이 유지되며, E-STOP 긴급정지와 지시서 발행 전 사전 설명 원칙만 유지됩니다.
              </li>
              <li>
                <strong>Head 사전 브리핑 제공:</strong> 큰 변경이나 위험 작업 전에는 Head가 사전 브리핑으로 진행 계획을 안내합니다.
              </li>
            </ul>
          </div>

          <div className="v17-fa-checks" role="group" aria-label="전체 권한 활성화 필수 동의 항목">
            <label className="v17-fa-check">
              <input
                type="checkbox"
                checked={ackExecutionRisk}
                onChange={(event) => setAckExecutionRisk(event.target.checked)}
              />
              <span>
                이 프로젝트의 모든 AI 세션(Head + 전 부서)에서 모든 명령·파일·Git 작업이 확인 없이 자동 실행될 수 있으며, 의도치 않은 삭제나 변경 위험을 이해했습니다.
              </span>
            </label>
            <label className="v17-fa-check">
              <input
                type="checkbox"
                checked={ackSafeguardLimit}
                onChange={(event) => setAckSafeguardLimit(event.target.checked)}
              />
              <span>
                자리비움 중에도 전체 권한이 유지되며, E-STOP 긴급정지와 지시서 발행 전 사전 설명 원칙만 유지되고, 언제든 상단 프로젝트 헤더의 <strong>[안전 심사로 내리기]</strong> 버튼으로 프로젝트 전체를 <strong>AI 안전 심사</strong>로 즉시 복귀할 수 있음을 확인했습니다.
              </span>
            </label>
          </div>

          <div className="v17-fa-actions">
            <button type="button" className="btn btn-sm" onClick={onCancel}>
              취소 (기존 권한 유지)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger v17-fa-confirm-btn"
              disabled={!canConfirm}
              onClick={() => {
                if (canConfirm) onConfirm();
              }}
            >
              전체 권한 켜기
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
