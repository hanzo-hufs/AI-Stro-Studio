/**
 * TASK-690 (`DEC-663` · `DEC-664` Wave 2-B):
 * 메인 PC가 보조 PC에 요청한 `R2`(주의) / `R3`(고위험) 피어 작업을 실행 전 사용자에게 확인받는 모달.
 * DEC-33 준수: 인라인 style= 및 문자열 이벤트 핸들러 0건.
 */
import type { PeerAgentActionKind } from '../../../../contracts/ipc-channels';
import { PEER_ACTION_LABELS } from '../../logic/peer-client-helpers';
import '../../styles/v244-pc-connect.css';

export interface PeerActionConfirmRequest {
  readonly requestId: string;
  readonly action: string;
  readonly riskTier: 'R0' | 'R1' | 'R2' | 'R3';
  readonly payload?: unknown;
  readonly approved?: boolean;
}

export interface PeerActionConfirmModalProps {
  readonly request: PeerActionConfirmRequest;
  readonly hostLabel?: string | null;
  readonly busy?: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
}

function asPayloadRecord(payload: unknown): Readonly<Record<string, unknown>> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return payload as Readonly<Record<string, unknown>>;
}

function actionLabelOf(action: string): string {
  return (PEER_ACTION_LABELS as Readonly<Record<string, string>>)[action as PeerAgentActionKind] ?? action;
}

function formatDetailEntries(payload: Readonly<Record<string, unknown>> | null): readonly { readonly label: string; readonly value: string }[] {
  if (!payload) return [];
  const entries: { label: string; value: string }[] = [];
  const known: readonly (readonly [string, string])[] = [
    ['cwd', '작업 폴더'],
    ['serial', '대상 기기 시리얼'],
    ['packageId', '앱 패키지 ID'],
    ['filename', '파일 이름'],
    ['targetPath', '저장 경로'],
    ['downloadUrl', '다운로드 주소'],
  ];
  for (const [key, label] of known) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      entries.push({ label, value: val });
    }
  }
  return entries;
}

export function PeerActionConfirmModal({
  request,
  hostLabel = null,
  busy = false,
  onApprove,
  onReject,
}: PeerActionConfirmModalProps) {
  const isHighRisk = request.riskTier === 'R3';
  const riskBadgeClass = isHighRisk ? 'tone-err' : 'tone-warn';
  const riskBadgeText = isHighRisk ? '고위험' : request.riskTier === 'R2' ? '주의' : '확인';
  const record = asPayloadRecord(request.payload);
  const commandText = typeof record?.command === 'string' && record.command.trim().length > 0
    ? record.command
    : null;
  const detailEntries = formatDetailEntries(record);
  const hasRawFallback = record !== null && commandText === null && detailEntries.length === 0 && Object.keys(record).length > 0;

  return (
    <div className="remote-connect-backdrop" data-testid="peer-action-confirm-backdrop">
      <div
        className="remote-connect-modal peer-confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="peer-confirm-title"
        data-testid="peer-action-confirm-modal"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (!busy) onReject();
        }}
      >
        <div className="peer-confirm-head">
          <h2 id="peer-confirm-title" className="remote-connect-title">
            원격 작업 실행 확인
          </h2>
          <span className={`pill ${riskBadgeClass}`} data-testid="peer-confirm-risk-badge">
            {riskBadgeText}
          </span>
        </div>

        <p className="remote-connect-subtitle">
          {hostLabel || '메인 PC'}에서 이 PC의 작업을 요청했습니다. 내용을 확인한 뒤 허용 여부를 선택해 주세요.
        </p>

        <dl className="peer-confirm-meta">
          <div className="peer-confirm-meta-row">
            <dt className="small muted">요청 출처</dt>
            <dd>{hostLabel || '메인 PC'}</dd>
          </div>
          <div className="peer-confirm-meta-row">
            <dt className="small muted">작업 종류</dt>
            <dd>
              <strong>{actionLabelOf(request.action)}</strong>
            </dd>
          </div>
          {detailEntries.map((entry) => (
            <div key={entry.label} className="peer-confirm-meta-row">
              <dt className="small muted">{entry.label}</dt>
              <dd className="peer-confirm-mono">{entry.value}</dd>
            </div>
          ))}
        </dl>

        {commandText !== null && (
          <div className="peer-confirm-command-box">
            <span className="small muted">실행 명령 전문</span>
            <pre className="peer-confirm-code" data-testid="peer-confirm-command">
              {commandText}
            </pre>
          </div>
        )}

        {hasRawFallback && (
          <div className="peer-confirm-command-box">
            <span className="small muted">요청 상세</span>
            <pre className="peer-confirm-code">{JSON.stringify(record, null, 2)}</pre>
          </div>
        )}

        <div className="peer-confirm-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onReject}
          >
            거절
          </button>
          <button
            type="button"
            className={`btn ${isHighRisk ? 'pc-connect-disconnect-btn' : 'btn-accent'}`}
            disabled={busy}
            onClick={onApprove}
          >
            {busy ? '실행 중…' : '1회 허용'}
          </button>
        </div>
      </div>
    </div>
  );
}
