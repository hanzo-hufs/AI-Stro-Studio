/**
 * 프로젝트 초기 셋업 진행 팝업(블러 배경으로 뒤 UI 클릭·스크롤 차단).
 * - 사용자가 마법사에서 입력한 주제(START.md 초기 컨텍스트)와 조직 편성·진행 절차를 보여 준다.
 * - Head 세션이 IDLE_PROMPT에 도달하면 완료로 바뀌며, 승인 대기(AWAITING_USER_TUI)가 감지되면
 *   무한 대기에 갇히지 않도록 Head 대화창(승인 카드)으로 가는 버튼을 즉시 활성화한다.
 * - Head 세션이 종료됐거나(EXITED) 아예 시작하지 못한 경우(실행 파일 없음 등)에도 팝업에 갇히지 않게
 *   원인을 알리고 지휘실로 나가는 버튼을 항상 준다(TASK-020 E2E 발견 버그).
 * - START.md 킥오프 지시는 메인 프로세스가 1회 보낸다(C-07 KICKOFF_RULE). 이 팝업은 대화 기록의 origin 'kickoff'로
 *   읽은 상태(대기 → 전송 완료)만 단계로 보여 준다. 보낸 뒤에는 Head가 응답 중이어도 바로 입장할 수 있다(DEC-35).
 * - Head 조직도 모델이 G-19 초고비용 조합이면 자동 기동하지 않고, 사용자의 동의 체크 + 클릭으로만 시작한다.
 */

import { useEffect, useRef, useState } from 'react';
import type { SessionState } from '../../../../contracts/hub-events';
import type { ProjectSummary } from '../../../../contracts/ipc-channels';
import { CLI_LABEL } from '../../data/bridge';
import { canEnterStudio, setupPhase, type KickoffStatus, type SetupPhase } from '../../logic/setup-phase';
import { usePageVisible } from '../../logic/visibility';
import { ORG_NAMES } from '../../logic/wizard';
import { useDialog } from '../common/useDialog';

interface Props {
  readonly project: ProjectSummary;
  readonly topic: string;
  readonly headState: SessionState | undefined;
  /** Head 세션 시작(session:create) 자체가 실패했을 때의 사유. 없으면 null. */
  readonly startError?: string | null;
  /** START.md 킥오프 전송 상태. 아직 등록 전이면 null(대기로 표시). */
  readonly kickoff?: KickoffStatus | null;
  readonly onReadyEnter: () => void;
  readonly onOpenTerminal: () => void;
  readonly onRestartHead: () => void;
  /** 세션 없이 지휘실로 나간다(시작 실패 시 설정·진단 화면에 접근할 수 있도록). 없으면 onOpenTerminal. */
  readonly onSkip?: () => void;
  /** Head가 G-19 초고비용 조합이라 자동 기동을 멈춘 경우: 표시할 조합 이름과 동의 후 시작 콜백. */
  readonly highCostStart?: { readonly label: string; readonly onStart: () => void } | null;
}

const START_STEPS = [
  '① 지휘자(Head)가 입력하신 주제를 80% 이상 이해할 때까지 핵심 질문 진행',
  '② 기획·계약(CONTRACTS.md) 확정 후 의사결정 로그(DECISION_LOG.md) 기록',
  '③ 실무 부서(Body)에 경로 충돌 없는 병렬 지시서(TASK-XXX) 발행',
  '④ 보고서 6대 항목 자동 검수 · 라이브러리(코드·문서·표·이미지·PDF·WEB·3D 등 12종) 확인',
] as const;

type PhaseText = Readonly<Record<SetupPhase, string>>;

const PHASE_TONE: PhaseText = { ready: 'tone-done', tui: 'tone-warn', exited: 'tone-err', failed: 'tone-err', running: 'tone-run' };
const STEP_CLASS: PhaseText = { ready: 'done', tui: 'warn', exited: 'err', failed: 'err', running: 'run' };
const STEP_LABEL: PhaseText = { ready: '완료', tui: '승인 대기', exited: '종료됨', failed: '시작 실패', running: '연결 중' };
const TITLE_SUFFIX: PhaseText = {
  ready: '초기 셋업 완료',
  tui: '초기 셋업 — 승인 필요',
  exited: '초기 셋업 — Head 세션 종료됨',
  failed: '초기 셋업 — Head 세션 시작 실패',
  running: '초기 셋업 진행 중…',
};
const SUBTITLE: PhaseText = {
  ready: '지휘자(Head) 세션이 준비되었습니다. 아래 버튼을 눌러 지휘실로 들어가세요.',
  tui: 'Head 대화창에 승인 카드가 열렸습니다. 대화창에서 내용을 확인하고 직접 결정해 주세요.',
  exited: '초기 세션이 예기치 않게 종료되었습니다. 다시 시작하거나 대화창에서 종료 사유를 확인하세요.',
  failed: '지휘자(Head) CLI를 시작하지 못했습니다. 다시 시도하거나, 지휘실로 이동해 설정에서 CLI 진단을 확인하세요.',
  running: '초기 셋업이 끝나기 전까지 배경 화면은 보호됩니다.',
};
const KICKOFF_SENT_SUBTITLE = '지휘자(Head)에게 START.md 킥오프 지시가 전달되었습니다. 지휘실에서 Head의 첫 질문에 답해 주세요.';
const FOOT_NOTE: PhaseText = {
  ready: '모든 초기 준비가 끝났습니다.',
  tui: '승인 결정은 항상 사용자 클릭으로만 전달됩니다(G-03).',
  exited: 'Head 세션이 종료된 상태입니다.',
  failed: 'Head 세션이 시작되지 않았습니다.',
  running: 'Head 세션 응답을 기다리는 중입니다…',
};

export function ProjectSetupModal({ project, topic, headState, startError = null, kickoff = null, onReadyEnter, onOpenTerminal, onRestartHead, onSkip, highCostStart = null }: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const startedAtRef = useRef<number>(Date.now());
  const pageVisible = usePageVisible();
  const [elapsedSec, setElapsedSec] = useState(0);
  const [consent, setConsent] = useState(false);
  const phase = setupPhase(headState, startError, kickoff);
  const ready = canEnterStudio(phase, kickoff);
  const kickoffSent = kickoff === 'sent';
  const shouldTickElapsed = phase === 'running' && pageVisible;

  // 셋업 완료 전에는 Escape로 닫히지 않게 막아 뒤 기능 오접근을 차단한다.
  useDialog(panelRef, ready ? onReadyEnter : undefined);

  useEffect(() => {
    if (!shouldTickElapsed) return;
    const syncElapsed = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)));
    };
    syncElapsed();
    const timer = window.setInterval(syncElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [shouldTickElapsed]);

  const headRole = project.roles.find((r) => r.rank === 'Head') ?? project.roles[0];
  const orgTitle = ORG_NAMES[project.orgPreset] ?? project.orgPreset;
  const headPill: PhaseText = { ready: '준비 완료', tui: '확인 필요', exited: '종료됨', failed: '시작 실패', running: `초기화 중 (${elapsedSec}s)` };

  return (
    <div className="setup-backdrop" role="presentation">
      <div className="panel setup-modal" role="dialog" aria-modal="true" aria-label="프로젝트 초기 셋업 진행" ref={panelRef} tabIndex={-1}>
        <div className="panel-head">
          <div className="row">
            {phase === 'running' && <span className="spinner" aria-hidden />}
            <div>
              <strong>{`${project.name} ${TITLE_SUFFIX[phase]}`}</strong>
              <div className="small muted">{phase === 'ready' && kickoffSent ? KICKOFF_SENT_SUBTITLE : SUBTITLE[phase]}</div>
            </div>
          </div>
          <span className={`pill ${PHASE_TONE[phase]}`}>{headPill[phase]}</span>
        </div>

        <div className="panel-body">
          <div className="card stack">
            <div className="row-between">
              <strong>초기 셋업 단계</strong>
              <span className="small muted mono">{project.dirPath}</span>
            </div>
            <div className="setup-steps">
              <div className="setup-step done">
                <span className="pill tone-done">완료</span>
                <span>
                  작업 폴더 · <code className="setup-file-path">_ai_hub/</code> · <code className="setup-file-path">ROSTER.md</code> · <code className="setup-file-path">STATUS.md</code> 부트스트랩
                </span>
              </div>
              <div className="setup-step done">
                <span className="pill tone-done">완료</span>
                <span>
                  <code className="setup-file-path">START.md</code> 협업 규칙 · 조직도({orgTitle}, {project.roles.length}개 세션) 편성
                </span>
              </div>
              <div className={`setup-step ${STEP_CLASS[phase]}`}>
                <span className={`pill ${PHASE_TONE[phase]}`}>{STEP_LABEL[phase]}</span>
                <span>
                  지휘자(Head) CLI 세션 기동
                  {headRole ? ` — ${CLI_LABEL[headRole.cli]} · ${headRole.model} (${headRole.effort})` : ''}
                </span>
              </div>
              <div className={`setup-step kickoff-step ${kickoffSent ? 'done' : 'wait'}`}>
                <span className={`pill ${kickoffSent ? 'tone-done' : 'tone-muted'}`}>{kickoffSent ? '전송 완료' : '대기'}</span>
                <span>
                  <code className="setup-file-path">START.md</code>
                  {kickoffSent
                    ? ' 킥오프 실행 — Head에게 초기 인터뷰(핵심 질문 3~5개) 지시가 전달되었습니다'
                    : ' 킥오프 실행 — Head 세션이 준비되면 앱이 초기 인터뷰 지시를 1회 자동 전송'}
                </span>
              </div>
            </div>
          </div>

          <div className="card stack">
            <div className="row-between">
              <strong>START.md · 프로젝트 초기 목표 &amp; 진행 절차</strong>
              <span className="ptag">{project.kitVersion}</span>
            </div>
            <div className="setup-topic selectable">{topic.trim() || '프로젝트 주제가 입력되지 않았습니다. 지휘실 입장 후 바로 목표를 말씀해 주세요.'}</div>
            <ul className="start-flow-list">
              {START_STEPS.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>

          {phase === 'tui' && (
            <div className="alert alert-warn" role="alert">
              <span className="alert-badge">승인 대기</span>
              <span>Head가 승인을 요청했습니다. 아래 버튼을 누르면 Head 대화창의 승인 카드로 이동합니다.</span>
            </div>
          )}
          {highCostStart && (
            <div className="alert alert-warn" role="alert">
              <span className="alert-badge">G-19</span>
              <div className="stack stack-tight">
                <span>지휘자(Head) 모델이 초고비용 조합({highCostStart.label})이라 자동으로 시작하지 않았습니다.</span>
                <label className="row small">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span>이 조합으로 Head 세션을 실행하는 데 동의합니다.</span>
                </label>
                <div className="row">
                  <button type="button" className="btn btn-sm" disabled={!consent} onClick={highCostStart.onStart}>
                    동의하고 Head 시작
                  </button>
                </div>
              </div>
            </div>
          )}
          {phase === 'failed' && (
            <div className="alert alert-err" role="alert">
              <span className="alert-badge">오류</span>
              <span className="selectable">세션 시작 실패: {startError}</span>
            </div>
          )}
        </div>

        <div className="panel-foot">
          <span className="small muted">{FOOT_NOTE[phase]}</span>
          <div className="row">
            {phase === 'exited' && (
              <>
                <button type="button" className="btn" onClick={onOpenTerminal}>
                  대화창에서 종료 사유 보기
                </button>
                <button type="button" className="btn btn-accent" onClick={onRestartHead}>
                  세션 다시 시작
                </button>
              </>
            )}
            {phase === 'failed' && (
              <>
                <button type="button" className="btn" onClick={onSkip ?? onOpenTerminal}>
                  지휘실로 이동
                </button>
                <button type="button" className="btn btn-accent" onClick={onRestartHead}>
                  다시 시도
                </button>
              </>
            )}
            {(phase === 'tui' || (phase === 'running' && elapsedSec >= 6)) && (
              <button type="button" className={phase === 'tui' ? 'btn btn-accent' : 'btn'} onClick={onOpenTerminal}>
                {phase === 'tui' ? 'Head 대화창에서 승인하기' : 'Head 대화창 먼저 보기'}
              </button>
            )}
            <button
              type="button"
              className={phase === 'tui' || phase === 'exited' || phase === 'failed' ? 'btn' : 'btn btn-accent'}
              disabled={!ready}
              onClick={onReadyEnter}
            >
              지휘실 시작하기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
