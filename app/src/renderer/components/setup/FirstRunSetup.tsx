/**
 * 첫 실행 1클릭 설치 화면(DEC-32): setup:diagnose 결과 → 없는 도구 [1클릭 자동 설치](setup:install-cli) + 진행 막대(setup:progress)
 * + [브라우저 로그인 열기](setup:login-cli). readyForFreeStart(git + agy 또는 codex)이면 지휘실 입장 허용.
 * 설치·로그인은 사용자 클릭에서만 시작한다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupDiagnoseResult, SetupProgressPayload, SetupToolId, SetupToolStatus } from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';
import { pctClass } from '../../logic/gauge';
import { useDialog } from '../common/useDialog';

interface Props {
  readonly initial: SetupDiagnoseResult | null;
  readonly onDiagnosed: (r: SetupDiagnoseResult) => void;
  readonly onEnter: () => void;
  readonly onCancel?: () => void;
}

const ROWS: readonly { readonly id: SetupToolId; readonly name: string; readonly plan: string; readonly onboardingHint?: string }[] = [
  { id: 'git', name: 'Git', plan: '내장 MinGit' },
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

export function FirstRunSetup({ initial, onDiagnosed, onEnter, onCancel }: Props) {
  const ipc = getIpc();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialog(panelRef, onCancel);
  const [result, setResult] = useState<SetupDiagnoseResult | null>(initial);
  const [progress, setProgress] = useState<Readonly<Partial<Record<SetupToolId, SetupProgressPayload>>>>({});
  const [busy, setBusy] = useState<SetupToolId | null>(null);
  const [message, setMessage] = useState<string | null>(null);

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

  const install = async (tool: SetupToolId) => {
    if (!ipc) return;
    setBusy(tool);
    setMessage(null);
    try {
      const r = await ipc.invoke('setup:install-cli', { tool });
      setMessage(r.ok ? `${tool} 설치 완료${r.version ? ` (v${r.version})` : ''}` : `${tool} 설치 실패: ${r.message}`);
      await diagnose();
    } catch (e) {
      setMessage(`${tool} 설치 실패: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const login = async (tool: LoginTool) => {
    if (!ipc) return;
    try {
      const r = await ipc.invoke('setup:login-cli', { tool });
      setMessage(r.message);
    } catch (e) {
      setMessage(`로그인 시작 실패: ${errorText(e)}`);
    }
  };

  const statusOf = (id: SetupToolId): SetupToolStatus | undefined => result?.tools.find((t) => t.id === id);
  const ready = result?.readyForFreeStart === true;

  return (
    <div className="fullscreen">
      <div className="panel" role="dialog" aria-modal="true" aria-label="첫 실행 설정" ref={panelRef} tabIndex={-1}>
        <div className="panel-head">
          <div>
            <strong>AI-Stro 첫 실행 · 공식 CLI 준비</strong>
            <div className="small muted">API 키 없이 본인 구독/무료 계정으로 로그인합니다. Git과 무료 CLI 1개(Gemini · Codex · Copilot 중 하나)만 있으면 시작할 수 있습니다.</div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void diagnose()} disabled={!ipc || busy !== null}>
            다시 진단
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
            return (
              <div className="card tool-row" key={row.id}>
                <div>
                  <div className="row">
                    <strong>{row.name}</strong>
                    <span className="ptag">{row.plan}</span>
                    <span className={`pill ${st?.installed ? 'tone-done' : 'tone-muted'}`}>{st ? (st.installed ? `설치됨${st.version ? ` · ${st.version}` : ''}` : '미설치') : '확인 전'}</span>
                    {isCli && st?.installed && <span className={`pill ${st.loggedIn ? 'tone-done' : 'tone-warn'}`}>{st.loggedIn ? '로그인됨' : '로그인 필요'}</span>}
                  </div>
                  {st?.detail && <div className="small muted">{st.detail}</div>}
                  {isCli && st?.installed && row.onboardingHint && <div className="small muted">{row.onboardingHint}</div>}
                  {p && (
                    <div className="stack stack-tight">
                      <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent ?? undefined} aria-label={`${row.name} 설치 진행`}>
                        <span className={`fill-progress ${pctClass(p.percent ?? (p.phase === 'done' ? 100 : 8))}`} />
                      </div>
                      <span className="small secondary">
                        {PHASE_LABEL[p.phase]} · {p.message}
                      </span>
                    </div>
                  )}
                </div>
                <div className="row">
                  {st && !st.installed && (
                    <button type="button" className="btn" disabled={!ipc || busy !== null || installing} onClick={() => void install(row.id)}>
                      {installing ? '설치 중…' : '1클릭 자동 설치'}
                    </button>
                  )}
                  {isLoginTool(row.id) && st?.installed && (
                    <button type="button" className="btn" disabled={!ipc} onClick={() => void login(row.id as LoginTool)}>
                      {st.loggedIn ? '초기 동의 · 로그인 다시 열기' : '로그인 · 초기 동의 열기'}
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
                    ? '코드와 대화가 DeepSeek 서버로 전송됩니다. 프로젝트 만들기 화면에서 DeepSeek를 켜면 실무 팀으로 쓸 수 있습니다.'
                    : '쓰려면 Windows 사용자 환경 변수 DEEPSEEK_API_KEY에 키를 넣은 뒤 앱을 다시 시작하세요(앱은 시작할 때 환경 변수를 읽습니다). 앱은 키를 입력받거나 저장하지 않습니다. 안 써도 시작할 수 있습니다.'}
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
                    ? '프로젝트 만들기 화면에서 Grok을 켜면 실무 팀으로 쓸 수 있습니다. 로그인은 공식 grok CLI에서 직접 하며, 앱은 인증 정보를 받거나 저장하지 않습니다.'
                    : '쓰려면 공식 grok CLI를 직접 설치하고 로그인하세요. 안 써도 시작할 수 있습니다.'}
                </div>
              </div>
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
            {onCancel && (
              <button type="button" className="btn btn-ghost" onClick={onCancel}>
                닫기
              </button>
            )}
            <button type="button" className="btn btn-accent" disabled={!ready} onClick={onEnter}>
              시작하기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
