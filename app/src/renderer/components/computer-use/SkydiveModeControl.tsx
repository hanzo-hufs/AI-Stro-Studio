/**
 * TASK-542 (DEC-581): Skydive 하이브리드 Computer Use 정책 선택 · 라이브 최초 1회 컨펌 · 사용자 개입 재개 UI.
 * 순수 props 기반이며 main/ import가 없다. 스타일은 v21-skydive.css만 쓴다(DEC-33).
 */

export type SkydivePolicy = 'diff-only' | 'auto-hybrid' | 'always-live';
export type SkydiveMode = 'active-fast-diff' | 'awaiting-initial-confirm' | 'active-live' | 'stopped';

export interface SkydiveModeControlProps {
  readonly policy: SkydivePolicy;
  readonly mode: SkydiveMode;
  readonly liveConfirmed: boolean;
  readonly humanOverridden: boolean;
  /** 라이브 전환을 요청한 이유. 컨펌 배너에만 표시한다. */
  readonly pendingReason?: string | null;
  readonly disabled?: boolean;
  readonly onChangePolicy: (policy: SkydivePolicy) => void;
  readonly onConfirmLive: () => void;
  readonly onFallbackDiff: () => void;
  readonly onResumeAfterOverride: () => void;
}

const POLICIES: readonly { readonly id: SkydivePolicy; readonly label: string; readonly description: string }[] = [
  { id: 'diff-only', label: '절약형 Diff', description: '화면 변화 시에만 캡처 · 토큰 절약' },
  { id: 'auto-hybrid', label: '자동 하이브리드', description: '평소 Diff, Head 판단 시 라이브 전환' },
  { id: 'always-live', label: '항상 라이브', description: '처음부터 실시간 라이브 영상 스트리밍' },
];

const MODE_LABELS: Readonly<Record<SkydiveMode, string>> = {
  'active-fast-diff': 'Diff 동작 중',
  'awaiting-initial-confirm': '라이브 확인 대기',
  'active-live': '라이브 동작 중',
  stopped: '종료됨',
};

export function SkydiveModeControl({
  policy,
  mode,
  liveConfirmed,
  humanOverridden,
  pendingReason,
  disabled = false,
  onChangePolicy,
  onConfirmLive,
  onFallbackDiff,
  onResumeAfterOverride,
}: SkydiveModeControlProps) {
  return (
    <section className="v21-skydive-control" aria-label="Computer Use 화면 확인 방식">
      <div className="v21-skydive-status">
        <span className="v21-skydive-badge" data-mode={mode}>{MODE_LABELS[mode]}</span>
        {liveConfirmed ? <span className="v21-skydive-note">이 세션의 라이브 확인을 마쳤습니다.</span> : null}
      </div>

      {humanOverridden ? (
        <div className="v21-skydive-banner" role="alert">
          <strong>사용자 조작을 감지해 AI 제어를 일시정지했습니다</strong>
          <p>직접 하던 작업을 마친 뒤 이어가기를 누르세요.</p>
          <div className="v21-skydive-actions">
            <button type="button" className="btn btn-accent" disabled={disabled || mode === 'stopped'} onClick={() => onResumeAfterOverride()}>
              AI 제어 다시 이어가기
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'awaiting-initial-confirm' ? (
        <div className="v21-skydive-banner" role="alert">
          <strong>라이브 모드를 시작할까요?</strong>
          <p>이 세션에서는 한 번만 확인하며, 마우스를 움직이거나 E-STOP을 누르면 즉시 중단됩니다.</p>
          {pendingReason ? <p className="v21-skydive-note">요청 이유: {pendingReason}</p> : null}
          <div className="v21-skydive-actions">
            <button type="button" className="btn btn-accent" disabled={disabled} onClick={() => onConfirmLive()}>
              라이브 모드로 진행 (세션 1회 확인)
            </button>
            <button type="button" className="btn" disabled={disabled} onClick={() => onFallbackDiff()}>
              절약형 Diff로 유지
            </button>
          </div>
        </div>
      ) : null}

      <div className="v21-skydive-policies" role="radiogroup" aria-label="화면 확인 정책">
        {POLICIES.map((item) => (
          <label key={item.id} className="v21-skydive-policy">
            <input
              type="radio"
              name="v21-skydive-policy"
              value={item.id}
              checked={policy === item.id}
              disabled={disabled}
              onChange={() => onChangePolicy(item.id)}
            />
            <span className="v21-skydive-policy-text">
              <strong>{item.label}</strong>
              <span className="v21-skydive-note">{item.description}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
