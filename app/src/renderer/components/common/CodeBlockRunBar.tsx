/**
 * TASK-295(DEC-466): 채팅 셸 코드 블록 헤더 바 — 복사 · ▶ 실행 · ■ 중단 · 하드 치명 2차 확인 · 인라인 출력.
 * - 순수 콜백 props 기반(IPC 연결은 후속 배선에서 주입). 사용자 클릭 전용: 자동 실행 경로 없음.
 * - DEC-33: 인라인 style 0건 · HEX 색 0건 · dangerouslySetInnerHTML 0건 (스타일은 v16-features.css).
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export interface CodeBlockRunRequest {
  readonly lang: string;
  readonly code: string;
  readonly confirmedHighRisk?: boolean;
  /** 실행 시작 시 미리 만든 id. 응답이 오기 전에도 ■ 중단이 이 값으로 abort를 보낸다. */
  readonly runId?: string;
}

/** 코드 블록 실행 id. crypto.randomUUID가 없으면 시간+난수로 대체. */
export function createCodeBlockRunId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `run-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

export interface CodeBlockRunResult {
  readonly ok: boolean;
  readonly runId?: string;
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly truncated?: boolean;
  readonly timedOut?: boolean;
  readonly requiresConfirm?: boolean;
  readonly hardBlockedReasons?: readonly string[];
  readonly error?: string;
}

const RUNNABLE_LANGS: ReadonlySet<string> = new Set(['powershell', 'ps1', 'pwsh', 'bash', 'sh', 'cmd', 'bat']);

/** 실행 가능한 셸 언어인지(대소문자 무시). */
export function isRunnableShellLang(lang?: string): boolean {
  return typeof lang === 'string' && RUNNABLE_LANGS.has(lang.trim().toLowerCase());
}

export type CodeBlockRunPhase = 'idle' | 'running' | 'confirm' | 'done';

export interface CodeBlockRunState {
  readonly phase: CodeBlockRunPhase;
  readonly runId?: string;
  readonly reasons: readonly string[];
  readonly result?: CodeBlockRunResult;
  /** 출력 패널 접힘 여부(기본 펼침). */
  readonly collapsed: boolean;
}

export const IDLE_RUN_STATE: CodeBlockRunState = { phase: 'idle', reasons: [], collapsed: false };

/** 실행기 응답 → 다음 UI 상태. requiresConfirm 이면 2차 확인, 아니면 결과 표시. */
export function resolveRunOutcome(result: CodeBlockRunResult): CodeBlockRunState {
  if (result.requiresConfirm === true) {
    return { phase: 'confirm', runId: result.runId, reasons: result.hardBlockedReasons ?? [], collapsed: false };
  }
  return { phase: 'done', runId: result.runId, reasons: [], result, collapsed: false };
}

/** 종료 코드 배지 문구: 성공 0 / 오류 N / 시간 초과. */
export function exitBadgeLabel(result: CodeBlockRunResult): string {
  if (result.timedOut === true) return '시간 초과';
  if (result.exitCode === 0 && result.ok) return '성공 0';
  if (typeof result.exitCode === 'number') return `오류 ${result.exitCode}`;
  return '오류';
}

function exitBadgeClass(result: CodeBlockRunResult): string {
  if (result.timedOut === true) return 'v16-badge v16-badge--off';
  return result.ok && result.exitCode === 0 ? 'v16-badge v16-badge--local' : 'v16-badge v16-badge--danger';
}

export interface CodeBlockRunViewProps {
  readonly lang: string;
  readonly code: string;
  readonly state: CodeBlockRunState;
  readonly canRun: boolean;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onRun: () => void;
  readonly onAbort: () => void;
  readonly onConfirm: () => void;
  readonly onCancelConfirm: () => void;
  readonly onToggleOutput: () => void;
  readonly onCloseOutput: () => void;
}

/** 상태를 그리기만 하는 표현 컴포넌트(SSR 테스트 가능). */
export function CodeBlockRunView(p: CodeBlockRunViewProps): ReactNode {
  const { state } = p;
  const running = state.phase === 'running';
  const result = state.result;
  return (
    <div className="v16-codeblock" data-run-phase={state.phase}>
      <div className="v16-codeblock-head">
        <span className="v16-badge v16-badge--lang">{p.lang}</span>
        <span className="v16-codeblock-spacer" />
        <button type="button" className="v16-btn v16-btn--ghost v16-codeblock-btn" onClick={p.onCopy}>
          {p.copied ? '복사됨' : '복사'}
        </button>
        {p.canRun &&
          (running ? (
            <button type="button" className="v16-btn v16-btn--danger v16-codeblock-btn" onClick={p.onAbort}>
              ■ 중단
            </button>
          ) : (
            <button type="button" className="v16-btn v16-btn--primary v16-codeblock-btn" onClick={p.onRun} disabled={state.phase === 'confirm'}>
              ▶ 실행
            </button>
          ))}
      </div>
      <pre data-lang={p.lang || undefined}>
        <code>{p.code}</code>
      </pre>
      {state.phase === 'confirm' && (
        <div className="v16-codeblock-confirm" role="alert">
          <strong>⚠ 위험한 명령이 감지되었습니다</strong>
          {state.reasons.length > 0 && (
            <ul>
              {state.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          <div className="v16-codeblock-confirm-actions">
            <button type="button" className="v16-btn v16-btn--danger v16-codeblock-btn" onClick={p.onConfirm}>
              위험 이해 · 실행
            </button>
            <button type="button" className="v16-btn v16-btn--ghost v16-codeblock-btn" onClick={p.onCancelConfirm}>
              취소
            </button>
          </div>
        </div>
      )}
      {state.phase === 'done' && result && (
        <div className="v16-codeblock-output" data-collapsed={state.collapsed ? 'true' : 'false'}>
          <div className="v16-codeblock-output-head">
            <span className={exitBadgeClass(result)}>{exitBadgeLabel(result)}</span>
            {result.truncated === true && <span className="v16-badge v16-badge--off">출력 일부 생략</span>}
            <span className="v16-codeblock-spacer" />
            <button type="button" className="v16-btn v16-btn--ghost v16-codeblock-btn" onClick={p.onToggleOutput}>
              {state.collapsed ? '펼치기' : '접기'}
            </button>
            <button type="button" className="v16-btn v16-btn--ghost v16-codeblock-btn" onClick={p.onCloseOutput}>
              출력 닫기
            </button>
          </div>
          {!state.collapsed && (
            <>
              {result.error && <div className="v16-codeblock-error">{result.error}</div>}
              {result.stdout ? <pre className="v16-codeblock-stdout">{result.stdout}</pre> : null}
              {result.stderr ? <pre className="v16-codeblock-stderr">{result.stderr}</pre> : null}
              {!result.error && !result.stdout && !result.stderr && <div className="v16-codeblock-empty">(출력 없음)</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export interface CodeBlockRunBarProps {
  readonly lang: string;
  readonly code: string;
  readonly onRunCodeBlock?: (req: CodeBlockRunRequest) => Promise<CodeBlockRunResult>;
  readonly onAbortCodeBlock?: (runId: string) => void;
}

export function CodeBlockRunBar({ lang, code, onRunCodeBlock, onAbortCodeBlock }: CodeBlockRunBarProps): ReactNode {
  const [state, setState] = useState<CodeBlockRunState>(IDLE_RUN_STATE);
  const [copied, setCopied] = useState(false);
  const token = useRef(0); // 중단/재실행 시 늦게 도착한 응답을 버리기 위한 세대 번호
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const runIdRef = useRef<string | undefined>(undefined);
  const canRun = isRunnableShellLang(lang) && typeof onRunCodeBlock === 'function';

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const start = useCallback(
    async (confirmedHighRisk: boolean) => {
      if (!onRunCodeBlock) return;
      const my = ++token.current;
      const runId = createCodeBlockRunId();
      runIdRef.current = runId;
      setState({ phase: 'running', runId, reasons: [], collapsed: false });
      let next: CodeBlockRunState;
      try {
        const res = await onRunCodeBlock({
          lang,
          code,
          runId,
          ...(confirmedHighRisk ? { confirmedHighRisk: true } : {}),
        });
        next = resolveRunOutcome(res);
      } catch (e) {
        next = resolveRunOutcome({ ok: false, error: e instanceof Error ? e.message : '실행 중 알 수 없는 오류' });
      }
      if (my !== token.current) return; // 중단되었거나 새 실행으로 대체됨
      runIdRef.current = next.runId;
      setState(next);
    },
    [onRunCodeBlock, lang, code],
  );

  const abort = useCallback(() => {
    token.current += 1;
    if (runIdRef.current) onAbortCodeBlock?.(runIdRef.current);
    setState(IDLE_RUN_STATE);
  }, [onAbortCodeBlock]);

  const copy = useCallback(() => {
    const done = () => {
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    };
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clip?.writeText) void clip.writeText(code).then(done, () => undefined);
  }, [code]);

  return (
    <CodeBlockRunView
      lang={lang}
      code={code}
      state={state}
      canRun={canRun}
      copied={copied}
      onCopy={copy}
      onRun={() => void start(false)}
      onAbort={abort}
      onConfirm={() => void start(true)}
      onCancelConfirm={() => setState(IDLE_RUN_STATE)}
      onToggleOutput={() => setState((s) => ({ ...s, collapsed: !s.collapsed }))}
      onCloseOutput={() => setState(IDLE_RUN_STATE)}
    />
  );
}
