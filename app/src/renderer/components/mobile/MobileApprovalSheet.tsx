/**
 * AI-Stro Beta 2.0.0 모바일 통합 승인 · 기기 신뢰 등급(`trusted` OTP 면제 / `readonly` 잠금 / `standard` Google OTP) 시트
 * (`DEC-33` 인라인 스타일·문자열 이벤트 0건 · 근거: DEC-563 · REMOTE_HOST_PROTOCOL_SPEC.md §4.3 · §5.2)
 */
import { useState } from 'react';
import type { MobileDeviceTrustTier } from './MobileSettingsTab';

export type MobileApprovalDecision = 'allow-once' | 'deny';

export interface MobileApprovalItem {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly requiresTotp: boolean;
  readonly kind: string;
  readonly createdAt: string;
}

export interface MobileApprovalSheetProps {
  readonly items: readonly MobileApprovalItem[];
  readonly submittingId?: string | null;
  readonly errorById?: Readonly<Record<string, string>>;
  readonly trustTier?: MobileDeviceTrustTier;
  readonly onDecide: (
    id: string,
    decision: MobileApprovalDecision,
    totpCode?: string,
  ) => void | Promise<void>;
}

export function sanitizeTotpCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

export function isValidTotpCode(value: string): boolean {
  return /^\d{6}$/.test(value);
}

export function MobileApprovalSheet({
  items,
  submittingId = null,
  errorById,
  trustTier = 'standard',
  onDecide,
}: MobileApprovalSheetProps) {
  const [totpById, setTotpById] = useState<Record<string, string>>({});
  const [localErrorById, setLocalErrorById] = useState<Record<string, string>>({});

  const isReadonly = trustTier === 'readonly';
  const isTrusted = trustTier === 'trusted';

  const handleTotpChange = (id: string, rawValue: string) => {
    const cleaned = sanitizeTotpCode(rawValue);
    setTotpById((prev) => ({ ...prev, [id]: cleaned }));
    setLocalErrorById((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const clearTotpForItem = (id: string) => {
    setTotpById((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleDeny = (item: MobileApprovalItem) => {
    if (isReadonly) return;
    clearTotpForItem(item.id);
    setLocalErrorById((prev) => {
      if (!prev[item.id]) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    void onDecide(item.id, 'deny');
  };

  const handleAllow = (item: MobileApprovalItem) => {
    if (isReadonly) return;
    if (!item.requiresTotp || isTrusted) {
      clearTotpForItem(item.id);
      void onDecide(item.id, 'allow-once');
      return;
    }
    const code = totpById[item.id] ?? '';
    if (!isValidTotpCode(code)) {
      setLocalErrorById((prev) => ({
        ...prev,
        [item.id]: 'Google OTP 6자리 숫자를 정확히 입력해 주세요.',
      }));
      return;
    }
    clearTotpForItem(item.id);
    setLocalErrorById((prev) => {
      if (!prev[item.id]) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    void Promise.resolve(onDecide(item.id, 'allow-once', code)).finally(() => {
      clearTotpForItem(item.id);
    });
  };

  return (
    <section className="mobile-approval-sheet" aria-label="통합 승인 대기함">
      <header className="mobile-approval-header">
        <h2 className="mobile-approval-title">승인 대기함</h2>
        <span className="mobile-approval-count">{items.length}건</span>
      </header>

      {isReadonly && (
        <div className="mobile-approval-readonly-notice" role="status">
          관제 전용 기기입니다 (메인 PC에서 등급 변경 가능)
        </div>
      )}

      {items.length === 0 ? (
        <div className="mobile-approval-empty" role="status">
          <p className="mobile-approval-empty-title">대기 중인 승인 요청이 없습니다.</p>
          <p className="mobile-approval-empty-desc">
            새로운 승인 요청이 도착하면 이 화면에서 바로 허용하거나 거절할 수 있습니다.
          </p>
        </div>
      ) : (
        <ul className="mobile-approval-list">
          {items.map((item) => {
            const isSubmitting = submittingId === item.id;
            const needsOtpInput = item.requiresTotp && !isTrusted && !isReadonly;
            const totpCode = totpById[item.id] ?? '';
            const visibleError = errorById?.[item.id] ?? localErrorById[item.id] ?? null;
            const inputId = `mobile-approval-totp-${item.id}`;

            return (
              <li
                key={item.id}
                className={item.requiresTotp ? 'mobile-approval-card is-totp' : 'mobile-approval-card'}
              >
                <div className="mobile-approval-card-head">
                  <span className="mobile-approval-kind">{item.kind}</span>
                  {item.requiresTotp && isTrusted && (
                    <span className="mobile-approval-trusted-badge">⚡ 신뢰 기기 · OTP 면제</span>
                  )}
                  {item.requiresTotp && !isTrusted && (
                    <span className="mobile-approval-totp-badge">Google OTP 필수</span>
                  )}
                  <time className="mobile-approval-time" dateTime={item.createdAt}>
                    {item.createdAt}
                  </time>
                </div>

                <h3 className="mobile-approval-card-title">{item.title}</h3>
                <p className="mobile-approval-card-detail">{item.detail}</p>

                {needsOtpInput && (
                  <div className="mobile-approval-totp-box">
                    <label htmlFor={inputId} className="mobile-approval-totp-label">
                      Google OTP 6자리 확인 코드
                    </label>
                    <input
                      id={inputId}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      className="mobile-approval-totp-input"
                      value={totpCode}
                      onChange={(event) => handleTotpChange(item.id, event.target.value)}
                      placeholder="123456"
                      disabled={isSubmitting}
                    />
                  </div>
                )}

                {visibleError && (
                  <div className="mobile-approval-error" role="alert">
                    {visibleError}
                  </div>
                )}

                <div className="mobile-approval-actions">
                  <button
                    type="button"
                    className="mobile-approval-btn-deny"
                    onClick={() => handleDeny(item)}
                    disabled={isSubmitting || isReadonly}
                  >
                    거절
                  </button>
                  <button
                    type="button"
                    className={
                      item.requiresTotp && !isTrusted
                        ? 'mobile-approval-btn-allow is-totp'
                        : 'mobile-approval-btn-allow'
                    }
                    onClick={() => handleAllow(item)}
                    disabled={isSubmitting || isReadonly}
                  >
                    {isSubmitting ? '처리 중…' : '허용'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
