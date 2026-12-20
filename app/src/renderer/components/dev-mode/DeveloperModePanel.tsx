import { useEffect, useState, type ReactNode } from 'react';
import { CLI_IDS, type CliId } from '../../../../contracts/cli-adapter';
import type {
  DeveloperModeCliOverride,
  DeveloperModeDiagnosticsPayload,
  DeveloperModePolicyException,
  DeveloperModeSettings,
} from '../../../../contracts/ipc-channels';
import { CLI_LABEL, errorText, getIpc } from '../../data/bridge';

export type DeveloperModePanelSection = 'all' | 'global' | 'project';

export interface DeveloperModePanelProps {
  readonly value: DeveloperModeSettings;
  readonly projectId?: string | null;
  /** TASK-461(DEC-545): 'global'(전역 토글+CLI 오버라이드) / 'project'(예외 규칙+진단) / 'all'(기본값, 호환). */
  readonly section?: DeveloperModePanelSection;
  /** section='project'에서 개발자 모드가 OFF일 때 전역 보안 탭으로 이동하는 콜백. */
  readonly onOpenGlobalSecurity?: () => void;
  readonly onChange: (next: DeveloperModeSettings) => void;
  readonly onRequestDiagnostics?: (projectId?: string | null) => Promise<DeveloperModeDiagnosticsPayload>;
  readonly onResetDefaults?: () => Promise<DeveloperModeSettings>;
  readonly onApplyException?: (req: {
    readonly projectId: string;
    readonly kind: DeveloperModePolicyException['kind'];
    readonly pattern: string;
    readonly reason: string;
  }) => Promise<{ readonly ok: boolean; readonly settings?: DeveloperModeSettings; readonly error?: string | null }>;
}

const IMMUTABLE_CORE_ITEMS = [
  'Electron 샌드박스',
  'CSP',
  '비밀키',
  '치명 4종',
  '계약 잠금됨',
] as const;

interface CliOverrideDraft {
  readonly executablePath: string;
  readonly extraArgs: string;
}

function buildCliDrafts(
  overrides: Partial<Record<CliId, DeveloperModeCliOverride>>,
): Record<CliId, CliOverrideDraft> {
  const drafts = {} as Record<CliId, CliOverrideDraft>;
  for (const cli of CLI_IDS) {
    const ov = overrides[cli];
    drafts[cli] = {
      executablePath: ov?.executablePath ?? '',
      extraArgs: (ov?.extraArgs ?? []).join(' '),
    };
  }
  return drafts;
}

function validateCliDraft(draft: CliOverrideDraft): string | null {
  const exe = draft.executablePath.trim();
  if (exe.length > 0) {
    if (/[\x00-\x1f\x7f]/.test(exe)) return '실행 파일 경로에 제어문자를 포함할 수 없습니다.';
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(exe)) return '실행 파일 경로에 상위 경로 탈출(..)을 포함할 수 없습니다.';
    if (/^(?:\\\\|\/\/)/.test(exe)) return 'UNC/디바이스 네트워크 경로는 허용되지 않습니다.';
    if (/[&|<>^%!'"\r\n;`$()]/.test(exe)) return '실행 파일 경로에 셸 메타문자 또는 따옴표를 포함할 수 없습니다.';
    const isWinAbs = /^[a-z]:[\\/]/i.test(exe);
    const isPosixAbs = exe.startsWith('/');
    if (!isWinAbs && !isPosixAbs) return '실행 파일 경로는 절대 경로여야 합니다.';
    if (isWinAbs && !/\.(?:exe|cmd|bat|ps1)$/i.test(exe)) {
      return 'Windows 실행 파일은 .exe/.cmd/.bat/.ps1 확장자여야 합니다.';
    }
  }
  const tokens = draft.extraArgs
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  for (const token of tokens) {
    if (/[\x00-\x1f\x7f]/.test(token)) return '추가 인자에 제어문자를 포함할 수 없습니다.';
    if (/^(?:-c|--config)(?:=.*|.+)?$/i.test(token)) {
      return '보안상 -c/--config 설정 덮어쓰기 인자는 허용되지 않습니다.';
    }
  }
  return null;
}

/**
 * 설정 화면 삽입용 개발자 모드 완결형 패널.
 * - 기본 OFF, 활성화 시 2중 확인 경고 체크 필수.
 * - 불변 안전 코어 잠금 배지, 프로젝트별 예외 CRUD, 6-AI CLI 오버라이드, 실시간 진단, 원클릭 복구 제공.
 */
export function DeveloperModePanel({
  value,
  projectId,
  section = 'all',
  onOpenGlobalSecurity,
  onChange,
  onRequestDiagnostics,
  onResetDefaults,
  onApplyException,
}: DeveloperModePanelProps): ReactNode {
  const showGlobal = section === 'all' || section === 'global';
  const showProject = section === 'all' || section === 'project';
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [exProjectId, setExProjectId] = useState(projectId ?? '');
  const [exKind, setExKind] = useState<DeveloperModePolicyException['kind']>('command-prefix');
  const [exPattern, setExPattern] = useState('');
  const [exReason, setExReason] = useState('');

  const [diagnostics, setDiagnostics] = useState<DeveloperModeDiagnosticsPayload | null>(null);

  const exceptions = value.policyExceptions ?? [];
  const overrides = value.cliOverrides ?? {};

  const [cliDrafts, setCliDrafts] = useState<Record<CliId, CliOverrideDraft>>(() => buildCliDrafts(overrides));
  const [cliErrors, setCliErrors] = useState<Partial<Record<CliId, string>>>({});

  useEffect(() => {
    setCliDrafts(buildCliDrafts(value.cliOverrides ?? {}));
    setCliErrors({});
  }, [value.cliOverrides]);

  useEffect(() => {
    if (projectId) setExProjectId(projectId);
  }, [projectId]);

  const handleToggleRequest = (): void => {
    setError(null);
    setNotice(null);
    if (value.enabled) {
      onChange({ ...value, enabled: false });
      setConfirmOpen(false);
      setConfirmChecked(false);
      setNotice('개발자 모드가 비활성화되었습니다.');
      return;
    }
    setConfirmOpen(true);
    setConfirmChecked(false);
  };

  const handleConfirmEnable = (): void => {
    if (!confirmChecked) return;
    onChange({ ...value, enabled: true });
    setConfirmOpen(false);
    setConfirmChecked(false);
    setNotice('개발자 모드가 활성화되었습니다. 모든 변경은 감사 로그에 기록됩니다.');
  };

  const handleAddException = async (): Promise<void> => {
    const pid = (exProjectId || projectId || '').trim();
    const pattern = exPattern.trim();
    const reason = exReason.trim();
    if (!value.enabled) {
      setError('개발자 모드가 꺼져 있어 예외 규칙을 추가할 수 없습니다.');
      return;
    }
    if (!pid || pattern.length < 3 || !reason) {
      setError('프로젝트 ID, 패턴(3자 이상), 사유를 모두 입력해 주세요.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (onApplyException) {
        const res = await onApplyException({ projectId: pid, kind: exKind, pattern, reason });
        if (!res.ok) {
          setError(res.error ?? '예외 규칙을 추가할 수 없습니다.');
          return;
        }
        if (res.settings) onChange(res.settings);
      } else {
        const ipc = getIpc();
        if (!ipc) {
          setError('앱 IPC 연결이 없어 예외 규칙을 검증·저장할 수 없습니다.');
          return;
        }
        const res = await ipc.invoke('dev-mode:apply-exception', { projectId: pid, kind: exKind, pattern, reason });
        if (!res.ok) {
          setError(res.error ?? '예외 규칙을 추가할 수 없습니다.');
          return;
        }
        if (res.settings.developerMode) onChange(res.settings.developerMode);
      }
      setExPattern('');
      setExReason('');
      setNotice('예외 규칙이 등록되었습니다.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveException = (id: string): void => {
    onChange({
      ...value,
      policyExceptions: exceptions.filter((item) => item.id !== id),
    });
  };

  const handleCliDraftChange = (cli: CliId, patch: Partial<CliOverrideDraft>): void => {
    setCliDrafts((prev) => ({
      ...prev,
      [cli]: {
        ...prev[cli],
        ...patch,
      },
    }));
    setCliErrors((prev) => {
      if (!prev[cli]) return prev;
      const next = { ...prev };
      delete next[cli];
      return next;
    });
  };

  const handleSaveCliOverride = (cli: CliId): void => {
    setError(null);
    setNotice(null);
    const draft = cliDrafts[cli];
    const validationError = validateCliDraft(draft);
    if (validationError) {
      setCliErrors((prev) => ({ ...prev, [cli]: validationError }));
      return;
    }

    const exe = draft.executablePath.trim();
    const tokens = draft.extraArgs
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const nextOverrides: Partial<Record<CliId, DeveloperModeCliOverride>> = { ...overrides };
    if (exe.length === 0 && tokens.length === 0) {
      delete nextOverrides[cli];
    } else {
      nextOverrides[cli] = {
        executablePath: exe || undefined,
        extraArgs: tokens.length > 0 ? tokens : undefined,
      };
    }
    setCliErrors((prev) => {
      if (!prev[cli]) return prev;
      const next = { ...prev };
      delete next[cli];
      return next;
    });
    onChange({ ...value, cliOverrides: nextOverrides });
    setNotice(`${CLI_LABEL[cli]} CLI 오버라이드 설정이 저장되었습니다.`);
  };

  const handleRefreshDiagnostics = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (onRequestDiagnostics) {
        setDiagnostics(await onRequestDiagnostics(projectId));
        return;
      }
      const ipc = getIpc();
      if (!ipc) {
        setError('앱 IPC 연결이 없어 진단 스냅샷을 조회할 수 없습니다.');
        return;
      }
      setDiagnostics(await ipc.invoke('dev-mode:diagnostics', { projectId: projectId ?? null }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (onResetDefaults) {
        const next = await onResetDefaults();
        onChange(next);
      } else {
        const ipc = getIpc();
        if (ipc) {
          const res = await ipc.invoke('dev-mode:reset-defaults', {});
          if (!res.ok) {
            setError(res.error ?? '안전 기본값 복구에 실패했습니다.');
            return;
          }
          onChange(res.settings.developerMode ?? { enabled: false, policyExceptions: [], cliOverrides: {} });
        } else {
          onChange({ enabled: false, policyExceptions: [], cliOverrides: {} });
        }
      }
      setConfirmOpen(false);
      setConfirmChecked(false);
      setDiagnostics(null);
      setNotice('안전 기본값(OFF · 예외 0건 · 오버라이드 0건)으로 즉시 복구되었습니다.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dev-mode-panel" aria-label={section === 'project' ? '프로젝트 개발자 예외 규칙' : '개발자 모드 설정'}>
      {showGlobal && (
        <>
          <header className="dev-mode-panel__header">
            <div>
              <h3 className="dev-mode-panel__title">개발자 모드</h3>
              <p className="dev-mode-panel__subtitle">
                권한·CLI·진단 문제를 직접 점검하고 해결하기 위한 고급 모드입니다(기본 OFF).
              </p>
            </div>
            <div className="dev-mode-panel__head-actions">
              <button
                type="button"
                className="dev-mode-btn dev-mode-btn--danger"
                disabled={busy}
                onClick={() => void handleReset()}
              >
                안전 기본값으로 즉시 복구
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={value.enabled}
                className={`dev-mode-switch${value.enabled ? ' dev-mode-switch--on' : ''}`}
                onClick={handleToggleRequest}
              >
                {value.enabled ? '활성' : '비활성'}
              </button>
            </div>
          </header>

          <div className="dev-mode-core-banner" role="note">
            <span className="dev-mode-core-banner__label">불변 안전 코어 잠금됨</span>
            <div className="dev-mode-core-chips">
              {IMMUTABLE_CORE_ITEMS.map((item) => (
                <span key={item} className="dev-mode-chip">
                  {item}
                </span>
              ))}
            </div>
          </div>

          {confirmOpen && !value.enabled && (
            <div className="dev-mode-confirm" role="alertdialog" aria-label="개발자 모드 활성화 확인">
              <p className="dev-mode-confirm__text">
                개발자 모드를 켜더라도 Electron 샌드박스·CSP·비밀키·치명 4종·계약은 절대 해제되지 않습니다.
                모든 예외 추가 및 CLI 오버라이드 변경은 감사 로그에 기록됩니다.
              </p>
              <label className="dev-mode-confirm__check">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                />
                위 불변 안전 코어 잠금과 감사 기록 안내를 확인했습니다.
              </label>
              <div className="dev-mode-confirm__actions">
                <button
                  type="button"
                  className="dev-mode-btn dev-mode-btn--primary"
                  disabled={!confirmChecked}
                  onClick={handleConfirmEnable}
                >
                  개발자 모드 활성화
                </button>
                <button
                  type="button"
                  className="dev-mode-btn"
                  onClick={() => {
                    setConfirmOpen(false);
                    setConfirmChecked(false);
                  }}
                >
                  취소
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {!showGlobal && showProject && (
        <header className="dev-mode-panel__header">
          <div>
            <h3 className="dev-mode-panel__title">개발자 예외 규칙 · 실시간 진단</h3>
            <p className="dev-mode-panel__subtitle">
              이 프로젝트 전용 예외 규칙과 진단 스냅샷을 관리합니다.
            </p>
          </div>
          {!value.enabled && onOpenGlobalSecurity && (
            <div className="dev-mode-panel__head-actions">
              <button
                type="button"
                className="dev-mode-btn dev-mode-btn--primary"
                onClick={onOpenGlobalSecurity}
              >
                전역 보안 설정에서 개발자 모드 켜기
              </button>
            </div>
          )}
        </header>
      )}

      {!showGlobal && showProject && !value.enabled && (
        <div className="dev-mode-core-banner" role="note">
          <span className="dev-mode-core-banner__label">개발자 모드 꺼짐</span>
          <span className="dev-mode-empty">
            예외 규칙을 추가하려면 전역 설정 &gt; 보안 · 기본 권한에서 개발자 모드를 켜세요.
          </span>
        </div>
      )}

      {error && <p className="dev-mode-error" role="alert">{error}</p>}
      {notice && <p className="dev-mode-success">{notice}</p>}

      {showProject && (
        <section className="dev-mode-section">
          <div className="dev-mode-section__head">
            <h4 className="dev-mode-section__title">프로젝트별 예외 규칙 ({exceptions.length}/64)</h4>
          </div>
          {exceptions.length === 0 ? (
            <p className="dev-mode-empty">등록된 예외 규칙이 없습니다.</p>
          ) : (
            <ul className="dev-mode-list">
              {exceptions.map((ex) => (
                <li key={ex.id} className="dev-mode-list__item">
                  <div className="dev-mode-list__meta">
                    <span className="dev-mode-chip">{ex.projectId}</span>
                    <span className="dev-mode-chip">{ex.kind === 'command-prefix' ? '명령' : '경로'}</span>
                    <code className="dev-mode-code">{ex.pattern}</code>
                    <span className="dev-mode-list__reason">{ex.reason}</span>
                  </div>
                  <button
                    type="button"
                    className="dev-mode-btn dev-mode-btn--sm"
                    onClick={() => handleRemoveException(ex.id)}
                  >
                    삭제
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="dev-mode-form-grid">
            <input
              type="text"
              className="dev-mode-input"
              placeholder="프로젝트 ID"
              value={exProjectId}
              onChange={(e) => setExProjectId(e.target.value)}
              disabled={!value.enabled || busy}
            />
            <select
              className="dev-mode-input"
              value={exKind}
              onChange={(e) => setExKind(e.target.value as DeveloperModePolicyException['kind'])}
              disabled={!value.enabled || busy}
            >
              <option value="command-prefix">명령 접두사</option>
              <option value="path-prefix">경로 접두사</option>
            </select>
            <input
              type="text"
              className="dev-mode-input"
              placeholder="예: vitest run 또는 src/feature"
              value={exPattern}
              onChange={(e) => setExPattern(e.target.value)}
              disabled={!value.enabled || busy}
            />
            <input
              type="text"
              className="dev-mode-input"
              placeholder="적용 사유"
              value={exReason}
              onChange={(e) => setExReason(e.target.value)}
              disabled={!value.enabled || busy}
            />
            <button
              type="button"
              className="dev-mode-btn dev-mode-btn--primary"
              disabled={!value.enabled || busy}
              onClick={() => void handleAddException()}
            >
              예외 추가
            </button>
          </div>
        </section>
      )}

      {showGlobal && (
        <section className="dev-mode-section">
          <div className="dev-mode-section__head">
            <h4 className="dev-mode-section__title">6-AI CLI 오버라이드</h4>
          </div>
          <p className="dev-mode-empty">
            실행 파일 경로는 다음 세션 시작부터 즉시 적용되며, 추가 인자는 안전 검증 후 보관됩니다.
          </p>
          <div className="dev-mode-cli-grid">
            {CLI_IDS.map((cli) => {
              const draft = cliDrafts[cli];
              const rowError = cliErrors[cli];
              return (
                <div key={cli} className="dev-mode-cli-row">
                  <span className="dev-mode-cli-row__name">{CLI_LABEL[cli]}</span>
                  <input
                    type="text"
                    className="dev-mode-input"
                    placeholder="절대 실행 파일 경로(선택)"
                    value={draft.executablePath}
                    disabled={!value.enabled || busy}
                    onChange={(e) =>
                      handleCliDraftChange(cli, { executablePath: e.target.value })
                    }
                  />
                  <input
                    type="text"
                    className="dev-mode-input"
                    placeholder="추가 인자(공백 구분 · 금지 플래그 차단)"
                    value={draft.extraArgs}
                    disabled={!value.enabled || busy}
                    onChange={(e) =>
                      handleCliDraftChange(cli, { extraArgs: e.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="dev-mode-btn dev-mode-btn--sm"
                    disabled={!value.enabled || busy}
                    onClick={() => handleSaveCliOverride(cli)}
                  >
                    저장
                  </button>
                  {rowError && (
                    <p className="dev-mode-error" role="alert">
                      {rowError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showProject && (
        <section className="dev-mode-section">
          <div className="dev-mode-section__head">
            <h4 className="dev-mode-section__title">실시간 진단 스냅샷</h4>
            <button
              type="button"
              className="dev-mode-btn"
              disabled={busy}
              onClick={() => void handleRefreshDiagnostics()}
            >
              진단 새로고침
            </button>
          </div>
          {!diagnostics ? (
            <p className="dev-mode-empty">[진단 새로고침]을 눌러 마스킹된 오류·감사 로그를 확인하세요.</p>
          ) : (
            <div className="dev-mode-diag">
              <div className="dev-mode-diag__stats">
                <span className="dev-mode-chip">활성 프리뷰 뷰: {diagnostics.activePreviewViews}</span>
                <span className="dev-mode-chip">예외 규칙: {diagnostics.policyExceptionCount}</span>
                <span className="dev-mode-chip">CLI 오버라이드: {diagnostics.cliOverrideCount}</span>
                <span className="dev-mode-chip">불변 코어: 잠금</span>
              </div>
              <div className="dev-mode-diag__logs">
                <div>
                  <h5 className="dev-mode-diag__log-title">최근 오류 로그 (최대 20줄 · 마스킹됨)</h5>
                  <pre className="dev-mode-log-box">
                    {diagnostics.recentErrors.length > 0 ? diagnostics.recentErrors.join('\n') : '기록 없음'}
                  </pre>
                </div>
                <div>
                  <h5 className="dev-mode-diag__log-title">최근 감사 로그 (최대 20줄 · 마스킹됨)</h5>
                  <pre className="dev-mode-log-box">
                    {diagnostics.recentAudits.length > 0 ? diagnostics.recentAudits.join('\n') : '기록 없음'}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {showGlobal && (
        <footer className="dev-mode-panel__footer">
          <button
            type="button"
            className="dev-mode-btn dev-mode-btn--danger"
            disabled={busy}
            onClick={() => void handleReset()}
          >
            안전 기본값으로 즉시 복구
          </button>
        </footer>
      )}
    </section>
  );
}
