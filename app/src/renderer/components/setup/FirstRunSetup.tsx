/**
 * 첫 실행 자동 설치 화면(DEC-32): setup:diagnose 결과 → 없는 도구 [자동 설치](setup:install-cli) + 진행 막대(setup:progress)
 * + [브라우저 로그인 열기](setup:login-cli). readyForFreeStart(git + agy 또는 codex)이면 지휘실 입장 허용.
 * 설치·로그인은 사용자 클릭에서만 시작한다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SetupDiagnoseResult, SetupProgressPayload, SetupToolId, SetupToolStatus } from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';
import { formatFriendlyError, type FriendlyError } from '../../logic/error-text';
import { pctClass } from '../../logic/gauge';
import { resolveAppLanguage, t, type AppLanguage } from '../../logic/i18n';
import { summarizeSetupReadiness } from '../../logic/setup-helper';
import { useDialog } from '../common/useDialog';

export interface FirstRunPcPluginCandidate {
  readonly candidateId: string;
  readonly name: string;
  readonly description: string;
  readonly sourceCli: 'agy' | 'claude' | 'codex' | 'copilot' | 'agents';
  readonly entryKind: 'plugin' | 'skill' | 'bundle';
  readonly alreadyImported?: boolean;
}

interface Props {
  readonly initial: SetupDiagnoseResult | null;
  readonly onDiagnosed: (r: SetupDiagnoseResult) => void;
  readonly onEnter: () => void;
  readonly onCancel?: () => void;
  readonly onOpenRemotePcConnect?: () => void;
  readonly onCancelInstall?: (tool?: SetupToolId) => void;
  readonly lang?: AppLanguage;
  readonly initialPcPlugins?: readonly FirstRunPcPluginCandidate[];
  readonly onScanPcPlugins?: () => Promise<readonly FirstRunPcPluginCandidate[]>;
  readonly onImportPcPlugins?: (
    candidateIds: readonly string[],
  ) => Promise<{ imported: number; message?: string }>;
}

const ROWS: readonly { readonly id: SetupToolId; readonly name: string; readonly plan: string; readonly onboardingHint?: string }[] = [
  { id: 'git', name: 'Git', plan: '내장 MinGit' },
  { id: 'node', name: 'Node.js LTS', plan: 'Codex·Copilot 설치 필수' },
  { id: 'agy', name: 'Gemini (agy)', plan: '무료 가능', onboardingHint: '최초 1회: 브라우저 로그인 후 터미널에서 색상 선택 → 약관 [Done]까지 마치고 창을 닫아 주세요.' },
  { id: 'codex', name: 'Codex (ChatGPT)', plan: '무료 가능', onboardingHint: '최초 1회: 브라우저 ChatGPT 로그인 완료 후 창을 닫아 주세요.' },
  { id: 'claude', name: 'Claude Code', plan: '유료 Pro+ 필요 · 선택', onboardingHint: '최초 1회: 로그인 및 테마 선택을 완료하고 창을 닫아 주세요.' },
  { id: 'copilot', name: 'GitHub Copilot CLI', plan: '무료/학생 무료 시작 가능', onboardingHint: '최초 1회: GitHub 계정으로 로그인(기기 인증)을 마치고 창을 닫아 주세요. 학생 인증을 마친 계정은 Pro가 무료입니다.' },
];

/** 로그인 버튼이 있는 CLI 도구(git·node 제외). */
const LOGIN_TOOLS = ['claude', 'codex', 'agy', 'copilot'] as const;
type LoginTool = (typeof LOGIN_TOOLS)[number];
const isLoginTool = (id: SetupToolId): id is LoginTool => (LOGIN_TOOLS as readonly string[]).includes(id);

const PHASE_LABEL: Readonly<Record<SetupProgressPayload['phase'], string>> = {
  starting: '시작',
  downloading: '내려받는 중',
  installing: '설치 중',
  verifying: '확인 중',
  done: '완료',
  failed: '실패',
};

export function FirstRunSetup({
  initial,
  onDiagnosed,
  onEnter,
  onCancel,
  onOpenRemotePcConnect,
  onCancelInstall,
  lang,
  initialPcPlugins = [],
  onScanPcPlugins,
  onImportPcPlugins,
}: Props) {
  const appLang = resolveAppLanguage(lang);
  const ipc = getIpc();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialog(panelRef, onCancel);
  const [result, setResult] = useState<SetupDiagnoseResult | null>(initial);
  const [progress, setProgress] = useState<Readonly<Partial<Record<SetupToolId, SetupProgressPayload>>>>({});
  const [busy, setBusy] = useState<SetupToolId | null>(null);
  const [installElapsedSec, setInstallElapsedSec] = useState(0);
  const [installErrors, setInstallErrors] = useState<Readonly<Partial<Record<SetupToolId, FriendlyError>>>>({});
  const loginPending = useRef(false);
  const focusRediagnosePending = useRef(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // TASK-500 (DEC-559): 선택적 PC 플러그인 불러오기 카드 상태
  const [pcImportDismissed, setPcImportDismissed] = useState(false);
  const [pcScanning, setPcScanning] = useState(false);
  const [pcImporting, setPcImporting] = useState(false);
  const [pcScanned, setPcScanned] = useState(initialPcPlugins.length > 0);
  const [pcCandidates, setPcCandidates] = useState<readonly FirstRunPcPluginCandidate[]>(initialPcPlugins);
  const [selectedPcIds, setSelectedPcIds] = useState<readonly string[]>(() =>
    initialPcPlugins.filter((item) => !item.alreadyImported).map((item) => item.candidateId),
  );
  const [pcImportMessage, setPcImportMessage] = useState<string | null>(null);

  const diagnose = useCallback(async () => {
    if (!ipc) return;
    try {
      const r = await ipc.invoke('setup:diagnose', {});
      setResult(r);
      onDiagnosed(r);
    } catch (e) {
      setMessage(`진단 실패: ${errorText(e)}`);
    }
  }, [ipc, onDiagnosed]);

  useEffect(() => {
    if (!ipc) return;
    const off = ipc.on('setup:progress', (p) => setProgress((prev) => ({ ...prev, [p.tool]: p })));
    if (initial === null) void diagnose();
    return off;
  }, [ipc, initial, diagnose]);

  useEffect(() => {
    if (busy === null) {
      setInstallElapsedSec(0);
      return;
    }
    const started = Date.now();
    setInstallElapsedSec(0);
    const id = window.setInterval(() => {
      setInstallElapsedSec(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [busy]);

  useEffect(() => {
    if (!ipc || typeof window === 'undefined') return;
    const onFocus = () => {
      if (!focusRediagnosePending.current) return;
      focusRediagnosePending.current = false;
      void diagnose();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [ipc, diagnose]);

  const install = async (tool: SetupToolId) => {
    if (!ipc) return;
    setBusy(tool);
    setMessage(null);
    setInstallErrors((prev) => {
      const next = { ...prev };
      delete next[tool];
      return next;
    });
    try {
      const r = await ipc.invoke('setup:install-cli', { tool });
      if (r.ok) {
        setMessage(`${tool} 설치 완료${r.version ? ` (v${r.version})` : ''}`);
      } else {
        setInstallErrors((prev) => ({ ...prev, [tool]: formatFriendlyError(r.message) }));
      }
      await diagnose();
    } catch (e) {
      setInstallErrors((prev) => ({ ...prev, [tool]: formatFriendlyError(e) }));
    } finally {
      setBusy(null);
    }
  };

  const handleCancelInstall = (tool: SetupToolId) => {
    onCancelInstall?.(tool);
    setBusy(null);
    setMessage('설치 취소를 요청했습니다.');
  };

  const login = async (tool: LoginTool | 'grok') => {
    if (!ipc || loginPending.current) return;
    loginPending.current = true;
    setLoggingIn(true);
    try {
      const r = await ipc.invoke('setup:login-cli', { tool: tool as LoginTool });
      setMessage(r.message);
      focusRediagnosePending.current = true;
    } catch (e) {
      setMessage(`로그인 시작 실패: ${errorText(e)}`);
    } finally {
      loginPending.current = false;
      setLoggingIn(false);
    }
  };

  const scanPcPlugins = async () => {
    if (!onScanPcPlugins) return;
    setPcScanning(true);
    setPcImportMessage(null);
    try {
      const found = await onScanPcPlugins();
      setPcCandidates(found);
      setPcScanned(true);
      setSelectedPcIds(found.filter((item) => !item.alreadyImported).map((item) => item.candidateId));
      setPcImportMessage(
        found.length > 0
          ? `이 PC에서 플러그인·스킬 ${found.length}개를 찾았습니다.`
          : '이 PC에서 불러올 기존 AI 플러그인을 찾지 못했습니다.',
      );
    } catch (e) {
      setPcImportMessage(`PC 플러그인 스캔 실패: ${errorText(e)}`);
    } finally {
      setPcScanning(false);
    }
  };

  const togglePcCandidate = (candidateId: string) => {
    setSelectedPcIds((prev) =>
      prev.includes(candidateId) ? prev.filter((item) => item !== candidateId) : [...prev, candidateId],
    );
  };

  const importPcPlugins = async () => {
    if (!onImportPcPlugins || selectedPcIds.length === 0) return;
    setPcImporting(true);
    setPcImportMessage(null);
    try {
      const res = await onImportPcPlugins(selectedPcIds);
      setPcImportMessage(
        res.message && res.message !== ''
          ? res.message
          : `플러그인 ${res.imported}개를 AI-Stro 전역 관리 플러그인으로 등록했습니다.`,
      );
      setSelectedPcIds([]);
    } catch (e) {
      setPcImportMessage(`플러그인 불러오기 실패: ${errorText(e)}`);
    } finally {
      setPcImporting(false);
    }
  };

  const statusOf = (id: SetupToolId): SetupToolStatus | undefined => result?.tools.find((t) => t.id === id);
  const readiness = useMemo(() => summarizeSetupReadiness(result), [result]);
  const gitReady = statusOf('git')?.installed === true;
  const readyAiCount =
    readiness.loggedInClis.length
    + (result?.grok?.installed ? 1 : 0)
    + (result?.deepseek?.keyDetected && result.deepseek.claudeInstalled !== false ? 1 : 0);
  const hasAnyReadyAi = readiness.hasAnyReadyAi;
  const ready = result?.readyForFreeStart === true;

  return (
    <div className="fullscreen">
      <div className="panel" role="dialog" aria-modal="true" aria-label={t(appLang, 'firstRun.title')} ref={panelRef} tabIndex={-1}>
        <div className="panel-head">
          <div>
            <strong>{appLang === 'en' ? t(appLang, 'firstRun.title') : `${t(appLang, 'firstRun.title')} · 공식 CLI 준비`}</strong>
            <div className="small muted">{t(appLang, 'firstRun.subtitle')}</div>
            <div className="row row-wrap">
              <span className={`pill ${gitReady ? 'tone-done' : 'tone-warn'}`}>Git {gitReady ? '준비됨' : '미설치'}</span>
              <span className={`pill ${readyAiCount > 0 ? 'tone-done' : 'tone-warn'}`}>준비된 AI {readyAiCount}개</span>
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void diagnose()} disabled={!ipc || busy !== null}>
            {t(appLang, 'firstRun.diagnose')}
          </button>
        </div>
        <div className="panel-body">
          {!ipc && (
            <div className="alert alert-warn">
              <span className="alert-badge">데모</span>
              <span>앱 IPC가 연결되지 않은 실행입니다. 아래는 합성 진단 예시이며 설치·로그인 버튼은 동작하지 않습니다.</span>
            </div>
          )}
          {result === null && ipc && <div className="muted">진단 중…</div>}
          {ROWS.map((row) => {
            const st = statusOf(row.id);
            const p = progress[row.id];
            const installing = busy === row.id || (p !== undefined && p.phase !== 'done' && p.phase !== 'failed');
            const isCli = isLoginTool(row.id);
            const err = installErrors[row.id] ?? (p?.phase === 'failed' ? formatFriendlyError(p.message) : undefined);
            const justInstalledNeedsLogin = isCli && st?.installed && st.loggedIn !== true && p?.phase === 'done';
            return (
              <div className="card tool-row" key={row.id}>
                <div>
                  <div className="row">
                    <strong>{row.name}</strong>
                    <span className="ptag">{row.plan}</span>
                    <span className={`pill ${st?.installed ? 'tone-done' : 'tone-muted'}`}>{st ? (st.installed ? `설치됨${st.version ? ` · ${st.version}` : ''}` : '미설치') : '확인 전'}</span>
                    {isCli && st?.installed && (
                      <span className={`pill ${st.loggedIn === true ? 'tone-done' : st.loggedIn === false ? 'tone-warn' : 'tone-muted'}`}>
                        {st.loggedIn === true ? '로그인됨' : st.loggedIn === false ? '로그인 필요' : '로그인 미확인'}
                      </span>
                    )}
                  </div>
                  {st?.detail && <div className="small muted">{st.detail}</div>}
                  {isCli && st?.installed && row.onboardingHint && <div className="small muted">{row.onboardingHint}</div>}
                  {p && p.phase !== 'failed' && (
                    <div className="stack stack-tight">
                      <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent ?? undefined} aria-label={`${row.name} 설치 진행`}>
                        <span className={`fill-progress ${pctClass(p.percent ?? (p.phase === 'done' ? 100 : 8))}`} />
                      </div>
                      <span className="small secondary">
                        {PHASE_LABEL[p.phase]} · {p.message}{installing ? ` · 경과 ${installElapsedSec}초` : ''}
                      </span>
                    </div>
                  )}
                  {!p && installing && (
                    <div className="small secondary">설치 준비 중… 경과 {installElapsedSec}초</div>
                  )}
                  {err && (
                    <div className="alert alert-err" role="alert">
                      <span className="alert-badge">오류</span>
                      <div className="stack stack-tight">
                        <span>{err.summary}</span>
                        {err.hint && <span className="small muted">{err.hint}</span>}
                        <details>
                          <summary className="small muted">자세히 보기</summary>
                          <pre className="mono small selectable">{err.detail}</pre>
                        </details>
                      </div>
                    </div>
                  )}
                </div>
                <div className="row">
                  {st && !st.installed && (
                    <>
                      <button
                        type="button"
                        className={`btn${!hasAnyReadyAi ? ' btn-accent' : ''}`}
                        disabled={!ipc || busy !== null || installing}
                        onClick={() => void install(row.id)}
                      >
                        {installing ? `설치 중… (${installElapsedSec}초)` : err ? '다시 시도' : '자동 설치'}
                      </button>
                      {installing && onCancelInstall && (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => handleCancelInstall(row.id)}>
                          취소
                        </button>
                      )}
                    </>
                  )}
                  {isLoginTool(row.id) && st?.installed && (
                    <button
                      type="button"
                      className={`btn${justInstalledNeedsLogin || (!hasAnyReadyAi && st.loggedIn !== true) ? ' btn-accent' : ''}`}
                      disabled={!ipc || loggingIn}
                      onClick={() => void login(row.id as LoginTool)}
                    >
                      {justInstalledNeedsLogin ? '이어서 로그인' : st.loggedIn ? '초기 동의 · 로그인 다시 열기' : '로그인 · 초기 동의 열기'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {result?.deepseek && (
            // TASK-139 DEC-193: 딥시크(선택, 종량제). 앱은 키를 받거나 저장하지 않고 Windows 사용자 환경 변수 DEEPSEEK_API_KEY가 있는지(있음/없음)만 보여 준다.
            <div className="card tool-row" data-testid="deepseek-setup-row">
              <div>
                <div className="row">
                  <strong>DeepSeek</strong>
                  <span className="ptag">선택 · 종량제 · 실무(Body) · Head 대행 가능</span>
                  <span className={`pill ${result.deepseek.keyDetected ? 'tone-done' : 'tone-muted'}`}>{result.deepseek.keyDetected ? '키 감지됨' : '키 없음'}</span>
                  {!result.deepseek.claudeInstalled && <span className="pill tone-warn">Claude Code 필요</span>}
                </div>
                <div className="small muted">
                  {result.deepseek.keyDetected
                    ? 'Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다. 프로젝트 만들기 화면에서 DeepSeek를 켜면 실무 팀으로 쓸 수 있습니다.'
                    : 'DEEPSEEK_API_KEY는 Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다. 설정 도우미의 보안 입력 카드에서 바로 저장할 수 있습니다.'}
                </div>
              </div>
            </div>
          )}
          {result?.grok && (
            // TASK-156 DEC-191·DEC-219: Grok Build(선택, 실무 Body 전용). 로그인·인증 정보는 앱이 읽거나 저장하지 않고, 설치 여부·버전만 보여 준다.
            <div className="card tool-row" data-testid="grok-setup-row">
              <div>
                <div className="row">
                  <strong>Grok Build</strong>
                  <span className="ptag">선택 · 실무(Body) · Head 대행 가능</span>
                  <span className={`pill ${result.grok.installed ? 'tone-done' : 'tone-muted'}`}>
                    {result.grok.installed ? `설치됨${result.grok.version ? ` · ${result.grok.version}` : ''}` : '미설치'}
                  </span>
                </div>
                <div className="small muted">
                  {result.grok.installed
                    ? '프로젝트 만들기 화면에서 Grok을 켜면 실무 팀으로 쓸 수 있습니다. AI-Stro 격리 프로필(GROK_HOME)로 안전하게 로그인할 수 있으며, 기존 ~/.grok 설정은 건드리지 않습니다.'
                    : '쓰려면 공식 grok CLI를 직접 설치하고 로그인하세요. 안 써도 시작할 수 있습니다.'}
                </div>
              </div>
              {result.grok.installed && (
                <div className="row">
                  <button type="button" className="btn" disabled={!ipc || loggingIn} onClick={() => void login('grok')}>
                    격리 프로필 로그인
                  </button>
                </div>
              )}
            </div>
          )}
          {!pcImportDismissed && (
            <div className="card stack" data-testid="first-run-pc-plugins-card">
              <div className="row">
                <strong>이 PC의 기존 AI 플러그인 불러오기 (선택)</strong>
                <span className="ptag">원본 폴더 불변</span>
              </div>
              <div className="small muted">
                이 PC에 이미 설치된 AI 플러그인·스킬을 안전 사본으로 불러와 AI-Stro 전역 관리 플러그인으로 등록할 수 있습니다. 불러온 플러그인은 설정 → 플러그인 관리 탭에서 다운로드 플러그인과 동일하게 관리됩니다.
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={pcScanning || pcImporting || !onScanPcPlugins}
                  onClick={() => void scanPcPlugins()}
                >
                  {pcScanning ? '찾는 중…' : 'PC 플러그인 찾아보기'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={pcScanning || pcImporting}
                  onClick={() => setPcImportDismissed(true)}
                >
                  건너뛰기
                </button>
              </div>
              {pcScanned && pcCandidates.length > 0 && (
                <div className="stack">
                  <ul className="ins-list">
                    {pcCandidates.map((item) => (
                      <li key={item.candidateId} className="ins-row">
                        <label className="row small">
                          <input
                            type="checkbox"
                            className="check"
                            checked={selectedPcIds.includes(item.candidateId)}
                            disabled={pcImporting}
                            onChange={() => togglePcCandidate(item.candidateId)}
                          />
                          <strong>{item.name}</strong>
                          <span className="pill tone-muted">{item.sourceCli}</span>
                          {item.alreadyImported && <span className="pill tone-done">이미 불러옴</span>}
                        </label>
                        {item.description !== '' && <div className="small muted">{item.description}</div>}
                      </li>
                    ))}
                  </ul>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      disabled={pcImporting || selectedPcIds.length === 0 || !onImportPcPlugins}
                      onClick={() => void importPcPlugins()}
                    >
                      {pcImporting ? '불러오는 중…' : `선택한 플러그인 불러오기 (${selectedPcIds.length})`}
                    </button>
                  </div>
                </div>
              )}
              {pcImportMessage && (
                <div className="small muted" role="status">
                  {pcImportMessage}
                </div>
              )}
            </div>
          )}
          {message && (
            <div className="alert alert-info" role="status">
              <span className="alert-badge">안내</span>
              <span>{message}</span>
            </div>
          )}
        </div>
        <div className="panel-foot">
          <span className={`small ${ready ? '' : 'muted'}`}>{ready ? '무료 계정 기준 최소 실행 조건을 충족했습니다.' : 'Git과 Gemini · Codex · Copilot 중 하나가 필요합니다.'}</span>
          <div className="row">
            {onOpenRemotePcConnect && (
              <button type="button" className="btn btn-ghost" onClick={onOpenRemotePcConnect}>
                {appLang === 'en' ? t(appLang, 'firstRun.connectPc') : '다른 PC의 AI-Stro에 연결'}
              </button>
            )}
            {onCancel && (
              <button type="button" className="btn btn-ghost" onClick={onCancel}>
                닫기
              </button>
            )}
            <button
              type="button"
              className={`btn${ready ? ' btn-accent' : ''}`}
              disabled={!ready}
              title={!ready ? 'AI 도구를 1개 이상 설치·로그인하면 시작할 수 있습니다.' : undefined}
              onClick={onEnter}
            >
              {appLang === 'en' ? t(appLang, 'firstRun.startWizard') : '시작하기'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
