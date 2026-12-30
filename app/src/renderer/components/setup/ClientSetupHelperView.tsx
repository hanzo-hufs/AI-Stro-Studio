/**
 * 클라이언트 설정 도우미 세션 UI (TASK-672 · DEC-650 · Q-446/Q-447: 1안).
 * - 상단 상태 헤더: 두뇌 선택(자동/내장 가이드/준비된 AI CLI), 활성 모드 배지, 준비 요약 칩, 진단 새로고침, 첫 실행 프로젝트 바로가기.
 * - 대화 스레드: setup:helper-chunk 실시간 스트리밍, 중단(setup:helper-abort), 인라인 원클릭 확인 카드 5종.
 * - 보안 가드: 입력·전송 시 detectPastedApiSecret 감지 즉시 전송 차단 + 경고 배너 + 전용 마스킹 보안 입력 카드 오픈.
 * - DEC-33: 인라인 style= 0건 · HEX 0건.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { AnyCliId } from '../../../../contracts/cli-adapter';
import type {
  AiStroIpcBridge,
  SetupApiKeyProvider,
  SetupDiagnoseResult,
  SetupHelperAction,
  SetupHelperHistoryTurn,
  SetupProgressPayload,
  SetupToolId,
} from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';
import { formatFriendlyError, type FriendlyError } from '../../logic/error-text';
import { pctClass } from '../../logic/gauge';
import { resolveAppLanguage, t, type AppLanguage } from '../../logic/i18n';
import type { SettingsTabId } from '../../logic/settings';
import {
  HELPER_QUICK_PROMPTS,
  buildInitialHelperMessage,
  detectPastedApiSecret,
  parseHelperActions,
  runBuiltinSetupHelper,
  summarizeSetupReadiness,
  type PastedSecretDetection,
} from '../../logic/setup-helper';
import '../../styles/v244-setup-helper.css';

export type HelperBrainChoice = 'auto' | 'builtin' | AnyCliId;

export interface ClientSetupHelperViewProps {
  readonly initialDiagnose?: SetupDiagnoseResult | null;
  readonly onDiagnosed?: (result: SetupDiagnoseResult) => void;
  /** 프로젝트 0개 첫 실행 전체 화면 모드 여부. */
  readonly isFirstRun?: boolean;
  /** 환경설정 탭 이동 콜백(SettingsView 임베드 시 연결). */
  readonly onNavigateSettingsTab?: (tab: SettingsTabId) => void;
  /** 프로젝트 만들기/불러오기 마법사 열기 콜백. */
  readonly onOpenProjectWizard?: (mode: 'create' | 'import') => void;
  /** 다른 PC의 AI-Stro에 연결(3순위) 콜백. */
  readonly onOpenRemotePcConnect?: () => void;
  /** 설치 진행 중 취소 콜백(선택). */
  readonly onCancelInstall?: (tool?: SetupToolId) => void;
  /** 표시 언어(기본 'ko'). */
  readonly lang?: AppLanguage;
  /** 기존 첫 실행 체크리스트 화면 열기(선택). */
  readonly onOpenLegacySetup?: () => void;
  /** 테스트·SSR 주입용 IPC 브리지(생략 시 getIpc()). */
  readonly ipc?: AiStroIpcBridge | null;
  /** TASK-680(DEC-657): `sidebar`는 설정 화면 우측 패널용 컴팩트 배치. */
  readonly variant?: 'page' | 'sidebar';
  readonly activeSettingsTabLabel?: string;
  readonly collapsed?: boolean;
  readonly onToggleCollapsed?: () => void;
}

interface HelperChatTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly actions?: readonly SetupHelperAction[];
  readonly mode?: 'builtin' | 'ai';
  readonly usedCli?: AnyCliId | null;
  readonly fallbackReason?: string | null;
  readonly streaming?: boolean;
}

interface ApiKeyCardStatus {
  readonly tone: 'ok' | 'err';
  readonly text: string;
}

const AI_DISPLAY_NAME: Readonly<Record<AnyCliId, string>> = {
  agy: 'Gemini (agy)',
  claude: 'Claude Code',
  codex: 'Codex (ChatGPT)',
  copilot: 'GitHub Copilot CLI',
  grok: 'Grok Build',
  deepseek: 'DeepSeek',
};

const BRAIN_CLI_ORDER: readonly AnyCliId[] = ['agy', 'claude', 'codex', 'copilot', 'grok', 'deepseek'];

const API_KEY_PROVIDERS: readonly SetupApiKeyProvider[] = ['gemini', 'claude', 'codex', 'deepseek', 'grok'];

const API_KEY_META: Readonly<Record<SetupApiKeyProvider, { readonly label: string; readonly envVar: string; readonly hint: string }>> = {
  claude: { label: 'Claude API 키', envVar: 'ANTHROPIC_API_KEY', hint: 'Anthropic Console에서 발급한 키를 안전하게 저장해요.' },
  codex: { label: 'OpenAI (Codex) API 키', envVar: 'OPENAI_API_KEY', hint: 'OpenAI Platform에서 발급한 키를 안전하게 저장해요.' },
  grok: { label: 'Grok (xAI) API 키', envVar: 'XAI_API_KEY', hint: 'xAI Console에서 발급한 키를 안전하게 저장해요.' },
  deepseek: { label: 'DeepSeek API 키', envVar: 'DEEPSEEK_API_KEY', hint: 'DeepSeek Platform에서 발급한 키를 안전하게 저장해요.' },
  gemini: { label: 'Gemini API 키', envVar: 'GEMINI_API_KEY', hint: 'Google AI Studio에서 발급한 무료/유료 키를 안전하게 저장해요.' },
};

const PROGRESS_PHASE_LABEL: Readonly<Record<SetupProgressPayload['phase'], string>> = {
  starting: '시작',
  downloading: '내려받는 중',
  installing: '설치 중',
  verifying: '확인 중',
  done: '완료',
  failed: '실패',
};

const LOGIN_ONBOARDING_HINT: Readonly<Record<'claude' | 'codex' | 'agy' | 'copilot', string>> = {
  agy: '최초 1회: 브라우저 로그인 후 터미널에서 색상 선택 → 약관 [Done]까지 마치고 창을 닫아 주세요.',
  codex: '최초 1회: 브라우저 ChatGPT 로그인 완료 후 창을 닫아 주세요.',
  claude: '최초 1회: 로그인 및 테마 선택을 완료하고 창을 닫아 주세요.',
  copilot: '최초 1회: GitHub 계정 로그인(기기 인증)을 마치고 창을 닫아 주세요.',
};

const LOGIN_TOOL_IDS: readonly string[] = ['claude', 'codex', 'agy', 'copilot'];
const isLoginToolId = (tool: SetupToolId): tool is 'claude' | 'codex' | 'agy' | 'copilot' =>
  LOGIN_TOOL_IDS.includes(tool);

const FALLBACK_REASON_TEXT: Readonly<Record<string, string>> = {
  auth: '선택한 AI 로그인이 필요해 내장 가이드로 답변했어요.',
  timeout: 'AI 응답 시간이 초과되어 내장 가이드로 전환했어요.',
  driver: 'AI 연결에 일시 오류가 있어 내장 가이드로 답변했어요.',
  permission: '읽기 전용 안전 정책에 따라 내장 가이드로 답변했어요.',
};

function isProviderDetected(diagnose: SetupDiagnoseResult | null, provider: SetupApiKeyProvider): boolean {
  if (diagnose === null) return false;
  if (provider === 'deepseek') {
    return diagnose.deepseek?.keyDetected === true;
  }
  return diagnose.apiKeysDetected?.[provider] === true;
}

function isCliReadyForBrain(diagnose: SetupDiagnoseResult | null, cli: AnyCliId): boolean {
  if (diagnose === null) return false;
  if (cli === 'deepseek') return diagnose.deepseek?.claudeInstalled === true && diagnose.deepseek.keyDetected;
  if (cli === 'grok') return diagnose.grok?.installed === true;
  return diagnose.tools.some((t) => t.id === cli && t.installed && t.loggedIn === true);
}

function mergeActions(
  serverActions: readonly SetupHelperAction[],
  parsedActions: readonly SetupHelperAction[],
): readonly SetupHelperAction[] {
  if (serverActions.length > 0) return serverActions;
  return parsedActions;
}

function makeRequestId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  return randomUuid ?? `helper-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface ApiKeySecureCardProps {
  readonly cardId: string;
  readonly provider: SetupApiKeyProvider;
  readonly label?: string;
  readonly description?: string;
  readonly detected: boolean;
  readonly ipcAvailable: boolean;
  readonly busy: boolean;
  readonly status?: ApiKeyCardStatus | null;
  readonly onSave: (provider: SetupApiKeyProvider, value: string) => Promise<boolean>;
  readonly onClear: (provider: SetupApiKeyProvider) => Promise<void>;
}

function ApiKeySecureCard({
  cardId,
  provider,
  label,
  description,
  detected,
  ipcAvailable,
  busy,
  status,
  onSave,
  onClear,
}: ApiKeySecureCardProps) {
  const meta = API_KEY_META[provider];
  const [value, setValue] = useState('');
  const [revealed, setRevealed] = useState(false);

  const submit = async () => {
    const trimmed = value.trim();
    if (trimmed === '' || busy) return;
    // 저장 호출 즉시 입력 상태를 비워 키 원문이 메모리에 남지 않도록 한다.
    setValue('');
    setRevealed(false);
    await onSave(provider, trimmed);
  };

  return (
    <div className="helper-action-card is-api-key" data-testid={`helper-apikey-card-${provider}`}>
      <div className="helper-action-head">
        <span className="helper-action-title">{label ?? meta.label}</span>
        <span className={`pill ${detected ? 'tone-done' : 'tone-muted'}`}>{detected ? '설정됨' : '미설정'}</span>
      </div>
      <p className="helper-action-desc">{description ?? meta.hint}</p>
      <div className="helper-apikey-env">환경 변수: {meta.envVar}</div>
      <div className="helper-apikey-form">
        <label className="sr-only" htmlFor={cardId}>
          {meta.label} 보안 입력
        </label>
        <div className="helper-apikey-input-row">
          <input
            id={cardId}
            className="input"
            type={revealed ? 'text' : 'password'}
            value={value}
            autoComplete="off"
            spellCheck={false}
            disabled={!ipcAvailable || busy}
            placeholder={`${meta.envVar} 값 입력 (저장 후 즉시 지워짐)`}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!ipcAvailable || busy}
            aria-pressed={revealed}
            onClick={() => setRevealed((prev) => !prev)}
          >
            {revealed ? '숨기기' : '보기'}
          </button>
        </div>
        <div className="helper-action-foot">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={!ipcAvailable || busy || value.trim() === ''}
            onClick={() => void submit()}
          >
            {busy ? '저장 중…' : '안전하게 저장'}
          </button>
          {detected && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!ipcAvailable || busy}
              onClick={() => void onClear(provider)}
            >
              키 삭제
            </button>
          )}
        </div>
        <p className="helper-apikey-status">Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다. 저장 즉시 화면에서 비워집니다.</p>
        {status && (
          <p className={`helper-apikey-status ${status.tone === 'ok' ? 'is-ok' : 'is-err'}`} role="status">
            {status.text}
          </p>
        )}
      </div>
    </div>
  );
}

export function ClientSetupHelperView({
  initialDiagnose = null,
  onDiagnosed,
  isFirstRun = false,
  onNavigateSettingsTab,
  onOpenProjectWizard,
  onOpenRemotePcConnect,
  onCancelInstall,
  lang,
  onOpenLegacySetup,
  ipc: injectedIpc,
  variant = 'page',
  activeSettingsTabLabel,
  collapsed = false,
  onToggleCollapsed,
}: ClientSetupHelperViewProps) {
  const appLang = resolveAppLanguage(lang);
  const sidebar = variant === 'sidebar';
  const ipc = injectedIpc === undefined ? getIpc() : injectedIpc;
  const uid = useId();
  const [diagnose, setDiagnose] = useState<SetupDiagnoseResult | null>(initialDiagnose);
  const [diagnosing, setDiagnosing] = useState(false);
  const [brain, setBrain] = useState<HelperBrainChoice>('auto');
  const [lastMode, setLastMode] = useState<'builtin' | 'ai' | null>(null);
  const [lastUsedCli, setLastUsedCli] = useState<AnyCliId | null>(null);
  const [hasUserTurn, setHasUserTurn] = useState(false);
  const [turns, setTurns] = useState<readonly HelperChatTurn[]>(() => {
    const init = buildInitialHelperMessage(initialDiagnose, { isFirstRun });
    return [{ id: 'init-0', role: 'assistant', text: init.text, actions: init.actions, mode: 'builtin' }];
  });
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progressByTool, setProgressByTool] = useState<Readonly<Partial<Record<SetupToolId, SetupProgressPayload>>>>({});
  const [installingTool, setInstallingTool] = useState<SetupToolId | null>(null);
  const [installElapsedSec, setInstallElapsedSec] = useState(0);
  const [installErrorByTool, setInstallErrorByTool] = useState<Readonly<Partial<Record<SetupToolId, FriendlyError>>>>({});
  const [loggingInTool, setLoggingInTool] = useState<string | null>(null);
  const [loginPromptRediagnose, setLoginPromptRediagnose] = useState<string | null>(null);
  const [busyProvider, setBusyProvider] = useState<SetupApiKeyProvider | null>(null);
  const [apiKeyStatus, setApiKeyStatus] = useState<Readonly<Partial<Record<SetupApiKeyProvider, ApiKeyCardStatus>>>>({});
  const [secretGuard, setSecretGuard] = useState<{
    readonly reason: string;
    readonly provider: SetupApiKeyProvider;
    readonly needsProviderChoice: boolean;
  } | null>(null);

  const activeRequestIdRef = useRef<string | null>(null);
  const streamingTurnIdRef = useRef<string | null>(null);
  const focusRediagnosePendingRef = useRef(false);
  const turnSeqRef = useRef(1);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const readiness = useMemo(() => summarizeSetupReadiness(diagnose), [diagnose]);
  const gitReady = useMemo(() => diagnose?.tools.find((tool) => tool.id === 'git')?.installed === true, [diagnose]);
  const readyAiCount = useMemo(
    () =>
      readiness.loggedInClis.length
      + (diagnose?.grok?.installed ? 1 : 0)
      + (diagnose?.deepseek?.keyDetected && diagnose.deepseek.claudeInstalled !== false ? 1 : 0),
    [readiness, diagnose],
  );
  const readyClis = useMemo(
    () => BRAIN_CLI_ORDER.filter((cli) => isCliReadyForBrain(diagnose, cli)),
    [diagnose],
  );

  // 외부에서 초기 진단이 갱신되면 동기화한다.
  useEffect(() => {
    if (initialDiagnose !== null) setDiagnose(initialDiagnose);
  }, [initialDiagnose]);

  // 사용자가 아직 대화하기 전에 진단 결과가 도착하면 첫 안내 메시지와 카드를 최신화한다.
  useEffect(() => {
    if (hasUserTurn) return;
    const init = buildInitialHelperMessage(diagnose, { isFirstRun });
    setTurns([{ id: 'init-0', role: 'assistant', text: init.text, actions: init.actions, mode: 'builtin' }]);
  }, [diagnose, isFirstRun, hasUserTurn]);

  const refreshDiagnose = useCallback(async () => {
    if (!ipc) return;
    setDiagnosing(true);
    try {
      const next = await ipc.invoke('setup:diagnose', {});
      setDiagnose(next);
      onDiagnosed?.(next);
      setLoginPromptRediagnose(null);
    } catch (e) {
      setNotice(`진단 새로고침 실패: ${errorText(e)}`);
    } finally {
      setDiagnosing(false);
    }
  }, [ipc, onDiagnosed]);

  // 마운트 시 진단이 없으면 자동 진단 1회 수행 + setup:progress / setup:helper-chunk 구독.
  useEffect(() => {
    if (!ipc) return;
    if (initialDiagnose === null) void refreshDiagnose();
    const offProgress = ipc.on('setup:progress', (payload) => {
      setProgressByTool((prev) => ({ ...prev, [payload.tool]: payload }));
    });
    const offChunk = ipc.on('setup:helper-chunk', (payload) => {
      if (activeRequestIdRef.current !== payload.requestId) return;
      const targetId = streamingTurnIdRef.current;
      if (targetId === null) return;
      setTurns((prev) =>
        prev.map((turn) => {
          if (turn.id !== targetId) return turn;
          return {
            ...turn,
            text: payload.delta ? `${turn.text}${payload.delta}` : turn.text,
            streaming: !payload.done,
          };
        }),
      );
    });
    return () => {
      offProgress();
      offChunk();
    };
  }, [ipc, initialDiagnose, refreshDiagnose]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView?.({ block: 'end' });
  }, [turns.length, sending, collapsed]);

  useEffect(() => {
    if (installingTool === null) {
      setInstallElapsedSec(0);
      return;
    }
    const started = Date.now();
    setInstallElapsedSec(0);
    const id = window.setInterval(() => {
      setInstallElapsedSec(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [installingTool]);

  // 브라우저 로그인 창에서 앱으로 복귀(focus)하면 1회 자동 재진단한다.
  useEffect(() => {
    if (!ipc || typeof window === 'undefined') return;
    const onFocus = () => {
      if (!focusRediagnosePendingRef.current) return;
      focusRediagnosePendingRef.current = false;
      void refreshDiagnose();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [ipc, refreshDiagnose]);

  const activeBrainMode: 'builtin' | 'ai' = useMemo(() => {
    if (brain === 'builtin') return 'builtin';
    if (brain === 'auto') {
      if (lastMode !== null) return lastMode;
      return readiness.hasAnyReadyAi && readiness.recommendedAiCli !== null ? 'ai' : 'builtin';
    }
    return isCliReadyForBrain(diagnose, brain) ? 'ai' : 'builtin';
  }, [brain, lastMode, readiness, diagnose]);

  const activeBrainCli: AnyCliId | null = useMemo(() => {
    if (activeBrainMode === 'builtin') return null;
    if (brain !== 'auto' && brain !== 'builtin') return brain;
    return lastUsedCli ?? (readiness.recommendedAiCli as AnyCliId | null);
  }, [activeBrainMode, brain, lastUsedCli, readiness.recommendedAiCli]);

  const triggerSecretGuard = (detection: PastedSecretDetection) => {
    setDraft('');
    setSecretGuard({
      reason: detection.reason ?? 'API 키 또는 토큰으로 보이는 값을 감지해 전송을 차단했어요. 아래 보안 입력 카드를 이용해 주세요.',
      provider: detection.suspectedProvider ?? 'gemini',
      needsProviderChoice: detection.suspectedProvider === null,
    });
  };

  const handleDraftChange = (nextText: string) => {
    const detection = detectPastedApiSecret(nextText);
    if (detection.detected) {
      triggerSecretGuard(detection);
      return;
    }
    setDraft(nextText);
  };

  const sendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed === '' || sending) return;

    const detection = detectPastedApiSecret(trimmed);
    if (detection.detected) {
      triggerSecretGuard(detection);
      return;
    }

    setDraft('');
    setNotice(null);
    setHasUserTurn(true);

    const userTurnId = `turn-${turnSeqRef.current++}`;
    const assistantTurnId = `turn-${turnSeqRef.current++}`;
    const history: SetupHelperHistoryTurn[] = turns
      .filter((t) => t.id !== 'init-0' && t.text.trim() !== '')
      .slice(-8)
      .map((t) => ({ role: t.role, text: t.text }));

    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: 'user', text: trimmed },
      { id: assistantTurnId, role: 'assistant', text: '', streaming: ipc !== null && brain !== 'builtin' },
    ]);

    // IPC 미연결(단독·데모) 환경에서는 내장 규칙 응답기로 즉시 응답한다.
    if (ipc === null) {
      const builtin = runBuiltinSetupHelper(trimmed, diagnose, { isFirstRun });
      setLastMode('builtin');
      setLastUsedCli(null);
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantTurnId
            ? { ...turn, text: builtin.text, actions: builtin.actions, mode: 'builtin', usedCli: null, streaming: false }
            : turn,
        ),
      );
      return;
    }

    const requestId = makeRequestId();
    activeRequestIdRef.current = requestId;
    streamingTurnIdRef.current = assistantTurnId;
    setSending(true);
    try {
      const res = await ipc.invoke('setup:helper-send', {
        requestId,
        message: trimmed,
        cli: brain,
        history,
      });
      if (!res.ok) {
        const errMsg = res.error ?? '설정 도우미 응답을 완료하지 못했습니다.';
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === assistantTurnId
              ? { ...turn, text: turn.text.trim() || errMsg, streaming: false, mode: 'builtin' }
              : turn,
          ),
        );
        return;
      }
      const parsed = parseHelperActions(res.reply);
      const finalActions = mergeActions(res.actions, parsed.actions);
      const finalText = parsed.markdown || res.reply;
      setLastMode(res.mode);
      setLastUsedCli(res.usedCli);
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantTurnId
            ? {
                ...turn,
                text: finalText,
                actions: finalActions,
                mode: res.mode,
                usedCli: res.usedCli,
                fallbackReason: res.fallbackReason ?? null,
                streaming: false,
              }
            : turn,
        ),
      );
    } catch {
      const fallback = runBuiltinSetupHelper(trimmed, diagnose, { isFirstRun });
      setLastMode('builtin');
      setLastUsedCli(null);
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantTurnId
            ? {
                ...turn,
                text: fallback.text,
                actions: fallback.actions,
                mode: 'builtin',
                usedCli: null,
                fallbackReason: 'driver',
                streaming: false,
              }
            : turn,
        ),
      );
    } finally {
      if (activeRequestIdRef.current === requestId) {
        activeRequestIdRef.current = null;
        streamingTurnIdRef.current = null;
      }
      setSending(false);
    }
  };

  const handleAbort = async () => {
    if (!ipc || !sending) return;
    try {
      await ipc.invoke('setup:helper-abort', {});
    } catch (e) {
      setNotice(`중단 요청 실패: ${errorText(e)}`);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendMessage(draft);
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage(draft);
    }
  };

  const handleInstallCli = async (tool: SetupToolId) => {
    if (!ipc || installingTool !== null) return;
    setInstallingTool(tool);
    setNotice(null);
    setInstallErrorByTool((prev) => {
      const next = { ...prev };
      delete next[tool];
      return next;
    });
    try {
      const res = await ipc.invoke('setup:install-cli', { tool });
      if (res.ok) {
        setNotice(`${tool} 설치를 마쳤습니다${res.version ? ` (v${res.version})` : ''}.`);
      } else {
        setInstallErrorByTool((prev) => ({ ...prev, [tool]: formatFriendlyError(res.message) }));
      }
      await refreshDiagnose();
    } catch (e) {
      setInstallErrorByTool((prev) => ({ ...prev, [tool]: formatFriendlyError(e) }));
    } finally {
      setInstallingTool(null);
    }
  };

  const handleCancelInstall = (tool: SetupToolId) => {
    onCancelInstall?.(tool);
    setInstallingTool(null);
    setNotice('설치 취소를 요청했습니다.');
  };

  const handleLoginCli = async (tool: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok') => {
    if (!ipc || loggingInTool !== null) return;
    setLoggingInTool(tool);
    setNotice(null);
    try {
      const res = await ipc.invoke('setup:login-cli', {
        tool: tool as 'claude' | 'codex' | 'agy' | 'copilot',
      });
      setNotice(res.message);
      setLoginPromptRediagnose(tool);
      focusRediagnosePendingRef.current = true;
    } catch (e) {
      setNotice(`로그인 창 열기 실패: ${errorText(e)}`);
    } finally {
      setLoggingInTool(null);
    }
  };

  const handleSaveApiKey = async (provider: SetupApiKeyProvider, value: string): Promise<boolean> => {
    if (!ipc) return false;
    setBusyProvider(provider);
    try {
      const res = await ipc.invoke('setup:api-key-set', { provider, value });
      setApiKeyStatus((prev) => ({
        ...prev,
        [provider]: { tone: res.ok ? 'ok' : 'err', text: res.ok ? (res.message || t(appLang, 'helper.apiKeySaved')) : res.message },
      }));
      if (res.ok) await refreshDiagnose();
      return res.ok;
    } catch (e) {
      setApiKeyStatus((prev) => ({
        ...prev,
        [provider]: { tone: 'err', text: `저장 실패: ${errorText(e)}` },
      }));
      return false;
    } finally {
      setBusyProvider(null);
    }
  };

  const handleClearApiKey = async (provider: SetupApiKeyProvider) => {
    if (!ipc) return;
    setBusyProvider(provider);
    try {
      const res = await ipc.invoke('setup:api-key-clear', { provider });
      setApiKeyStatus((prev) => ({
        ...prev,
        [provider]: { tone: res.ok ? 'ok' : 'err', text: res.message },
      }));
      if (res.ok) await refreshDiagnose();
    } catch (e) {
      setApiKeyStatus((prev) => ({
        ...prev,
        [provider]: { tone: 'err', text: `삭제 실패: ${errorText(e)}` },
      }));
    } finally {
      setBusyProvider(null);
    }
  };

  const renderActionCard = (action: SetupHelperAction, turnId: string, index: number) => {
    const key = `${turnId}-act-${index}`;
    if (action.kind === 'install-cli') {
      const toolStatus = diagnose?.tools.find((t) => t.id === action.tool);
      const progress = progressByTool[action.tool];
      const isInstalling =
        installingTool === action.tool || (progress !== undefined && progress.phase !== 'done' && progress.phase !== 'failed');
      const cardErr = installErrorByTool[action.tool] ?? (progress?.phase === 'failed' ? formatFriendlyError(progress.message) : undefined);
      const canContinueLogin = toolStatus?.installed === true && isLoginToolId(action.tool) && toolStatus.loggedIn !== true;
      return (
        <div className="helper-action-card" key={key} data-action-kind="install-cli">
          <div className="helper-action-head">
            <span className="helper-action-title">{action.label}</span>
            <span className={`pill ${toolStatus?.installed ? 'tone-done' : 'tone-muted'}`}>
              {toolStatus?.installed ? `설치됨${toolStatus.version ? ` · ${toolStatus.version}` : ''}` : '미설치'}
            </span>
          </div>
          {action.description && <p className="helper-action-desc">{action.description}</p>}
          {progress && progress.phase !== 'failed' && (
            <div className="helper-progress-wrap">
              <div
                className="track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent ?? undefined}
                aria-label={`${action.label} 진행률`}
              >
                <span className={`fill-progress ${pctClass(progress.percent ?? (progress.phase === 'done' ? 100 : 10))}`} />
              </div>
              <span className="small secondary">
                {PROGRESS_PHASE_LABEL[progress.phase]} · {progress.message}{isInstalling ? ` · 경과 ${installElapsedSec}초` : ''}
              </span>
            </div>
          )}
          {!progress && isInstalling && (
            <p className="small secondary">설치 진행 중… 경과 {installElapsedSec}초</p>
          )}
          {cardErr && (
            <div className="alert alert-err" role="alert">
              <span className="alert-badge">오류</span>
              <div className="stack stack-tight">
                <span>{cardErr.summary}</span>
                {cardErr.hint && <span className="small muted">{cardErr.hint}</span>}
                <details>
                  <summary className="small muted">자세히 보기</summary>
                  <pre className="mono small selectable">{cardErr.detail}</pre>
                </details>
              </div>
            </div>
          )}
          <div className="helper-action-foot">
            {canContinueLogin ? (
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={!ipc || loggingInTool !== null}
                onClick={() => void handleLoginCli(action.tool as 'claude' | 'codex' | 'agy' | 'copilot')}
              >
                {loggingInTool === action.tool ? '여는 중…' : '이어서 로그인'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={!ipc || installingTool !== null || isInstalling || toolStatus?.installed === true}
                onClick={() => void handleInstallCli(action.tool)}
              >
                {toolStatus?.installed ? '설치 완료' : isInstalling ? `설치 중… (${installElapsedSec}초)` : cardErr ? '다시 시도' : '자동 설치'}
              </button>
            )}
            {isInstalling && onCancelInstall && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => handleCancelInstall(action.tool)}
              >
                취소
              </button>
            )}
          </div>
        </div>
      );
    }

    if (action.kind === 'login-cli') {
      const toolStatus = diagnose?.tools.find((t) => t.id === action.tool);
      const isGrokHint = /grok/i.test(action.label);
      const onboardingHint = LOGIN_ONBOARDING_HINT[action.tool];
      return (
        <div className="helper-action-card" key={key} data-action-kind="login-cli">
          <div className="helper-action-head">
            <span className="helper-action-title">{action.label}</span>
            <span className={`pill ${toolStatus?.loggedIn === true ? 'tone-done' : toolStatus?.loggedIn === false ? 'tone-warn' : 'tone-muted'}`}>
              {toolStatus?.loggedIn === true ? '로그인됨' : toolStatus?.loggedIn === false ? '로그인 필요' : '로그인 미확인'}
            </span>
          </div>
          {action.description && <p className="helper-action-desc">{action.description}</p>}
          {onboardingHint && <p className="helper-action-desc">{onboardingHint}</p>}
          {isGrokHint && (
            <p className="helper-action-desc">Grok은 AI-Stro 격리 프로필(GROK_HOME)로 안전하게 로그인합니다.</p>
          )}
          <div className="helper-action-foot">
            <button
              type="button"
              className="btn btn-sm btn-accent"
              disabled={!ipc || loggingInTool !== null}
              onClick={() => void handleLoginCli(action.tool)}
            >
              {loggingInTool === action.tool ? '여는 중…' : '로그인 열기'}
            </button>
            {loginPromptRediagnose === action.tool && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={!ipc || diagnosing}
                onClick={() => void refreshDiagnose()}
              >
                다시 진단
              </button>
            )}
          </div>
        </div>
      );
    }

    if (action.kind === 'api-key') {
      return (
        <ApiKeySecureCard
          key={key}
          cardId={`${uid}-${key}`}
          provider={action.provider}
          label={action.label}
          description={action.description}
          detected={isProviderDetected(diagnose, action.provider)}
          ipcAvailable={ipc !== null}
          busy={busyProvider === action.provider}
          status={apiKeyStatus[action.provider]}
          onSave={handleSaveApiKey}
          onClear={handleClearApiKey}
        />
      );
    }

    if (action.kind === 'open-settings-tab') {
      return (
        <div className="helper-action-card" key={key} data-action-kind="open-settings-tab">
          <div className="helper-action-head">
            <span className="helper-action-title">{action.label}</span>
          </div>
          {action.description && <p className="helper-action-desc">{action.description}</p>}
          <div className="helper-action-foot">
            {onNavigateSettingsTab ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onNavigateSettingsTab(action.tab as SettingsTabId)}
              >
                설정 탭 열기
              </button>
            ) : (
              <span className="small muted">프로젝트를 시작한 뒤 전역 설정(⚙)에서 이 탭을 열 수 있어요.</span>
            )}
          </div>
        </div>
      );
    }

    const wizardMode = action.mode === 'import' ? 'import' : 'create';
    return (
      <div className="helper-action-card" key={key} data-action-kind="open-project-wizard">
        <div className="helper-action-head">
          <span className="helper-action-title">{action.label}</span>
        </div>
        {action.description && <p className="helper-action-desc">{action.description}</p>}
        <div className="helper-action-foot">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={!onOpenProjectWizard}
            onClick={() => onOpenProjectWizard?.(wizardMode)}
          >
            {wizardMode === 'import' ? '프로젝트 불러오기' : '새 프로젝트 만들기'}
          </button>
        </div>
      </div>
    );
  };

  if (sidebar && collapsed) {
    return (
      <aside className="inspector is-collapsed" aria-label="설정 도우미 (접힘)">
        <div className="insp-strip">
          <button type="button" className="insp-strip-btn insp-strip-expand" aria-label="설정 도우미 펼치기" title="설정 도우미 펼치기 (Ctrl+Shift+B)" onClick={onToggleCollapsed}>
            ‹
          </button>
        </div>
      </aside>
    );
  }

  const shell = (
    <div
      className={`helper-shell ${sidebar ? 'is-sidebar' : isFirstRun ? 'is-first-run' : 'is-embedded'}`}
      data-testid="client-setup-helper-view"
      data-first-run={isFirstRun ? 'true' : 'false'}
    >
      <header className="helper-header" aria-label="클라이언트 설정 도우미 상태">
        {sidebar ? (
          <div className="helper-title-row">
            <h2 className="helper-title">설정 도우미 · 도움말</h2>
            {activeSettingsTabLabel && <span className="helper-chip" data-testid="helper-settings-tab-badge">{activeSettingsTabLabel}</span>}
            <span className="helper-resize-hint">경계선 드래그로 폭 조절</span>
            <button type="button" className="insp-collapse-btn" aria-label="설정 도우미 접기" title="설정 도우미 접기 (Ctrl+Shift+B)" onClick={onToggleCollapsed}>
              ›
            </button>
          </div>
        ) : (
        <div className="helper-header-top">
          <div className="helper-title-group">
            <div className="helper-title-row">
              <h2 className="helper-title">
                {appLang === 'en'
                  ? t(appLang, isFirstRun ? 'firstRun.title' : 'helper.title')
                  : `클라이언트 ${t(appLang, 'helper.title')}`}
              </h2>
              <span
                className={`helper-mode-badge ${activeBrainMode === 'ai' ? 'is-ai' : 'is-builtin'}`}
                data-testid="helper-active-mode-badge"
              >
                {activeBrainMode === 'ai' && activeBrainCli
                  ? `${appLang === 'en' ? t(appLang, 'helper.mode.ai') : '연결된 AI'}: ${AI_DISPLAY_NAME[activeBrainCli]}`
                  : appLang === 'en'
                    ? t(appLang, 'helper.mode.builtin')
                    : '내장 가이드'}
              </span>
            </div>
            <p className="helper-subtitle">
              {appLang === 'en'
                ? t(appLang, isFirstRun ? 'firstRun.subtitle' : 'helper.subtitle')
                : isFirstRun
                  ? t(appLang, 'firstRun.subtitle')
                  : t(appLang, 'helper.subtitle')}
            </p>
          </div>

          {isFirstRun && (
            <div className="helper-first-run-cta">
              <button
                type="button"
                className={readiness.hasAnyReadyAi ? 'btn btn-accent' : 'btn'}
                disabled={!onOpenProjectWizard}
                title={
                  readiness.hasAnyReadyAi
                    ? undefined
                    : '먼저 아래에서 AI 도구를 1개 이상 설치·로그인하면 바로 프로젝트를 시작할 수 있어요.'
                }
                data-priority={readiness.hasAnyReadyAi ? 'primary' : 'secondary'}
                onClick={() => onOpenProjectWizard?.('create')}
              >
                {t(appLang, 'firstRun.startWizard')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!onOpenProjectWizard}
                onClick={() => onOpenProjectWizard?.('import')}
              >
                프로젝트 불러오기
              </button>
              {onOpenRemotePcConnect && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={onOpenRemotePcConnect}
                >
                  {appLang === 'en' ? t(appLang, 'firstRun.connectPc') : '다른 PC의 AI-Stro에 연결'}
                </button>
              )}
              {onOpenLegacySetup && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenLegacySetup}>
                  체크리스트 보기
                </button>
              )}
            </div>
          )}
        </div>
        )}

        <div className="helper-controls-row">
          <div className="helper-brain-group">
            <label className="helper-brain-label" htmlFor={`${uid}-brain`}>
              도우미 두뇌
            </label>
            <select
              id={`${uid}-brain`}
              className="select helper-brain-select"
              aria-label="도우미 두뇌 선택"
              value={brain}
              disabled={sending}
              onChange={(e) => {
                setBrain(e.target.value as HelperBrainChoice);
                setLastMode(null);
              }}
            >
              <option value="auto">자동 (준비된 AI 우선)</option>
              <option value="builtin">{t(appLang, 'helper.mode.builtin')}</option>
              {readyClis.map((cli) => (
                <option key={cli} value={cli}>
                  {AI_DISPLAY_NAME[cli]}
                </option>
              ))}
            </select>
          </div>

          <div className="helper-summary-row" aria-label="설치 및 로그인 준비 요약">
            <span className={`helper-chip ${gitReady ? 'is-ready' : 'is-warn'}`}>
              Git {gitReady ? '준비됨' : '미설치'}
            </span>
            <span className={`helper-chip ${readyAiCount > 0 ? 'is-ready' : 'is-warn'}`}>
              준비된 AI {readyAiCount}개
            </span>
            <span className={`helper-chip ${readiness.configuredApiKeyProviders.length > 0 ? 'is-ready' : ''}`}>
              API 키 {readiness.configuredApiKeyProviders.length}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!ipc || diagnosing}
              onClick={() => void refreshDiagnose()}
            >
              {diagnosing ? '진단 중…' : appLang === 'en' ? t(appLang, 'firstRun.diagnose') : '진단 새로고침'}
            </button>
          </div>
        </div>
      </header>

      {!ipc && (
        <div className="alert alert-warn helper-notice" role="status">
          <span className="alert-badge">오프라인</span>
          <span>IPC가 연결되지 않은 환경입니다. 내장 가이드로 질문에 답해 드리며, 실제 설치·저장은 데스크톱 앱에서 동작합니다.</span>
        </div>
      )}

      {notice && (
        <div className="alert alert-info helper-notice" role="status">
          <span className="alert-badge">안내</span>
          <span>{notice}</span>
        </div>
      )}

      {secretGuard && (
        <div className="helper-secret-guard" role="alert" data-testid="helper-secret-guard-banner">
          <div className="helper-secret-guard-head">
            <span className="helper-secret-guard-title">보안 경고 · 채팅 전송 차단됨</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setSecretGuard(null)}
            >
              닫기
            </button>
          </div>
          <p className="helper-secret-guard-reason">{secretGuard.reason}</p>
          {secretGuard.needsProviderChoice && (
            <div className="helper-secret-provider-row">
              <label className="helper-brain-label" htmlFor={`${uid}-guard-provider`}>
                공급자 선택
              </label>
              <select
                id={`${uid}-guard-provider`}
                className="select helper-brain-select"
                value={secretGuard.provider}
                onChange={(e) =>
                  setSecretGuard((prev) =>
                    prev ? { ...prev, provider: e.target.value as SetupApiKeyProvider } : prev,
                  )
                }
              >
                {API_KEY_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {API_KEY_META[p].label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <ApiKeySecureCard
            cardId={`${uid}-guard-apikey`}
            provider={secretGuard.provider}
            detected={isProviderDetected(diagnose, secretGuard.provider)}
            ipcAvailable={ipc !== null}
            busy={busyProvider === secretGuard.provider}
            status={apiKeyStatus[secretGuard.provider]}
            onSave={handleSaveApiKey}
            onClear={handleClearApiKey}
          />
        </div>
      )}

      <div className="helper-thread" role="log" aria-label="설정 도우미 대화" aria-live="polite">
        {turns.map((turn) => (
          <article key={turn.id} className={`helper-turn ${turn.role === 'user' ? 'is-user' : 'is-assistant'}`}>
            <div className="helper-turn-meta">
              <span>
                {turn.role === 'user'
                  ? '나'
                  : turn.mode === 'ai' && turn.usedCli
                    ? `도우미 · ${AI_DISPLAY_NAME[turn.usedCli]}`
                    : '도우미 · 내장 가이드'}
              </span>
              {turn.fallbackReason && FALLBACK_REASON_TEXT[turn.fallbackReason] && (
                <span>· {FALLBACK_REASON_TEXT[turn.fallbackReason]}</span>
              )}
            </div>
            <div className="helper-bubble">
              {turn.text || (turn.streaming ? '답변을 준비하고 있어요…' : '')}
              {turn.streaming && <span className="helper-streaming-dot">●</span>}
            </div>
            {turn.actions && turn.actions.length > 0 && (
              <div className="helper-action-list">
                {turn.actions.map((action, idx) => renderActionCard(action, turn.id, idx))}
              </div>
            )}
          </article>
        ))}
        <div ref={threadEndRef} />
      </div>

      <form className="helper-composer-wrap" onSubmit={handleSubmit}>
        <div className="helper-quick-chips" role="group" aria-label="빠른 질문">
          {HELPER_QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="helper-quick-chip"
              disabled={sending}
              onClick={() => void sendMessage(prompt)}
            >
              {prompt}
            </button>
          ))}
        </div>

        <div className="helper-input-row">
          <label className="sr-only" htmlFor={`${uid}-input`}>
            설정 도우미에게 질문하기
          </label>
          <textarea
            id={`${uid}-input`}
            className="textarea helper-input"
            rows={2}
            value={draft}
            disabled={sending}
            placeholder={t(appLang, 'helper.inputPlaceholder')}
            onChange={(e) => handleDraftChange(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
          />
          <div className="helper-input-actions">
            {sending ? (
              <button type="button" className="btn btn-danger" onClick={() => void handleAbort()}>
                {t(appLang, 'helper.stop')}
              </button>
            ) : (
              <button type="submit" className="btn btn-accent" disabled={draft.trim() === ''}>
                {t(appLang, 'helper.send')}
              </button>
            )}
          </div>
        </div>
        <p className="helper-composer-hint">
          Enter로 전송 · Shift+Enter로 줄바꿈 · API 키 원문이 감지되면 전송을 자동 차단하고 보안 입력 카드를 열어 드려요.
        </p>
      </form>
    </div>
  );

  return sidebar ? <aside className="inspector helper-sidebar" aria-label="설정 도우미 · 도움말">{shell}</aside> : shell;
}
