/**
 * 오피스 봇 인스펙터(오른쪽 칸, ai_stro_v1_full_ui_draft.html 정합):
 * 프로필(픽셀 봇 아바타 · 엔진/모델 · 상태) · 현재 작업 주제 카드 · Head 모델(DEC-41) ·
 * 하위 세션(실행 고정 / 완료 접힘) · 토큰/컨텍스트/잔여 3열 지표 + 5시간/주간(copilot은 월간) 게이지 · 하단 [💬 채팅창 열기].
 * 게이지 너비는 CSS 클래스(pct-N)로만 정한다 — 인라인 style 금지(DEC-33).
 */

import { useState, type ReactNode } from 'react';
import type { CliId, ModelSelection } from '../../../../contracts/cli-adapter';
import type { SessionState } from '../../../../contracts/hub-events';
import type { CliQuotaPayload, GateOpenedPayload, GlobalAppSettings, ModelSwitchStatePayload, PersonalPlansConfig, QuotaWindowPayload } from '../../../../contracts/ipc-channels';
import type { ApprovalDecision } from '../../../../contracts/protocol-engine';
import { CLI_LABEL, formatClock } from '../../data/bridge';
import type { IssuedTask, StudioSession } from '../../data/useStudio';
import { pendingApprovals, subSessionsOf, type ApprovalViewItem, type ChatView } from '../../logic/chat-stream';
import { roleForTask, routeAroundCondition } from '../../logic/dispatch';
import { formatBotTaskLine, type TaskLifecycleStatus } from '../../logic/task-lifecycle';
import { pctClass } from '../../logic/gauge';
import {
  CONDITION_LABEL,
  ZONE_LABEL,
  conditionOf,
  conditionTier,
  formatResetLabel,
  isApiZombieActive,
  isWorking,
  remainingPctOf,
  resetsAtOf,
  restKindOf,
  zoneOf,
  type OfficeZone,
} from '../../logic/office';
import { GATE_LABELS } from '../../logic/policy';
import { deepseekBudgetPct, deepseekLine, quotaWindows, resetDate, windowName } from '../../logic/quota';
import { needsSwitchApproval, sanitizeDisplayText, SESSION_STATE_VIEW } from '../../logic/readable';
import { cliToAi } from '../../logic/wizard';
import { ModelSwitcher } from '../session/ModelSwitcher';
import { DispatchConfirmCard } from '../shell/DispatchConfirmCard';
import type { DispatchContext } from '../shell/Inspector';
import { PixelBot } from './PixelBot';

interface Props {
  /** 맨 위에 보여 줄 부서 신설 제안 카드(DEC-45). */
  readonly proposalSlot?: ReactNode;
  readonly session: StudioSession;
  readonly view: ChatView | undefined;
  readonly state: SessionState | undefined;
  readonly quota: CliQuotaPayload | undefined;
  readonly settings: GlobalAppSettings;
  readonly plans: PersonalPlansConfig;
  readonly dispatch?: DispatchContext;
  readonly gates?: readonly GateOpenedPayload[];
  readonly switches?: readonly ModelSwitchStatePayload[];
  readonly onDecideApproval?: (key: string, approvalId: string, decision: ApprovalDecision) => void;
  readonly onOpenApprovals?: () => void;
  readonly onOpenChat: (key: string) => void;
  readonly onModelSwitch: (key: string, to: ModelSelection) => Promise<boolean | null>;
  readonly onClose: () => void;
  /** 오피스에서 계산된 현재 구역(생략 시 한도·역할·승인 상태로 계산). */
  readonly zone?: OfficeZone;
  /** 이 봇의 작업 생명주기(`taskLifecycle[key]`). 있으면 `TASK-NNN · 요약 처리 중` 한 줄을 보인다(TASK-152). */
  readonly taskStatus?: TaskLifecycleStatus;
  /** TASK-360(DEC-505): 공급자별 동적 감지 모델 ID 목록(생략 시 정적 목록만 사용). */
  readonly dynamicModelsByCli?: Readonly<Partial<Record<CliId, readonly string[]>>>;
}

const ENGINE_LABEL: Readonly<Record<CliId, string>> = {
  claude: 'stream-json',
  codex: 'app-server',
  agy: 'agy acp',
  copilot: 'copilot-acp',
  deepseek: 'stream-json (DeepSeek)',
  grok: 'grok-acp',
};

function fmtK(n: number | null): string {
  if (n === null) return '-';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

/** 현재 작업 주제: 마지막 사용자 턴의 앞 84자. 권한대행 인계 브리핑(origin 'handover')은 주제가 아니므로 건너뛴다(TASK-084). */
export function topicOf(view: ChatView | undefined): string | null {
  if (!view) return null;
  for (let i = view.items.length - 1; i >= 0; i -= 1) {
    const it = view.items[i];
    if (it?.kind === 'user' && it.origin !== 'handover') return it.text.length > 84 ? `${it.text.slice(0, 84)}…` : it.text;
  }
  return null;
}

function latestToolOf(view: ChatView | undefined): string | null {
  if (!view) return null;
  for (let i = view.items.length - 1; i >= 0; i -= 1) {
    const it = view.items[i];
    if (it?.kind === 'tool') return `${it.name || it.toolKind}: ${it.title || it.status}`;
  }
  return null;
}

function QuotaRow({ label, w, settings }: { readonly label: string; readonly w: QuotaWindowPayload | null; readonly settings: GlobalAppSettings }) {
  if (!w) {
    return (
      <div className="quota-cell">
        <div className="ins-row small">
          <span className="muted">{label}</span>
          <span className="mono muted">정보 없음</span>
        </div>
      </div>
    );
  }
  const tier = conditionTier(w.remainingPct, { tiredMaxPct: settings.quotaTiredMaxPct, overheatedMaxPct: settings.quotaOverheatedMaxPct });
  return (
    <div className="quota-cell">
      <div className="ins-row small">
        <span className="muted">{label}</span>
        <span className="mono">
          {Math.round(w.remainingPct)}%{w.resetsAt ? ` · ${w.windowLabel === 'monthly' ? resetDate(w.resetsAt) : formatClock(w.resetsAt)}` : ''}
        </span>
      </div>
      <div className={`gauge tone-${tier}`} role="img" aria-label={`${label} 남은 한도 ${Math.round(w.remainingPct)}%`}>
        <span className={pctClass(w.remainingPct)} />
      </div>
    </div>
  );
}

const DECISION_LABEL: Readonly<Record<ApprovalDecision, string>> = {
  'allow-once': '이번만 허용',
  'allow-session': '세션 동안 허용',
  deny: '거부',
  cancel: '취소',
};

function BotApprovalItem({
  approval,
  onDecide,
}: {
  readonly approval: ApprovalViewItem;
  readonly onDecide: (approvalId: string, decision: ApprovalDecision) => void;
}) {
  const [sent, setSent] = useState<ApprovalDecision | null>(null);
  const choices: readonly ApprovalDecision[] = approval.allowed.length > 0 ? approval.allowed : ['allow-once', 'deny'];
  return (
    <div className="approval-card" role="alert">
      <div className="row-between">
        <strong>{sanitizeDisplayText(approval.title, 120)}</strong>
        {approval.gateRules.length > 0 && <span className="pill tone-warn">{approval.gateRules.join(' · ')}</span>}
      </div>
      {approval.toolName && <span className="small muted">도구: {sanitizeDisplayText(approval.toolName, 80)}</span>}
      {approval.detail !== '' && <pre>{sanitizeDisplayText(approval.detail, 1200)}</pre>}
      {approval.changes.length > 0 && (
        <ul className="evidence" aria-label="변경 경로">
          {approval.changes.map((change, index) => (
            <li key={`${change.path}:${index}`}><code>{sanitizeDisplayText(change.path, 300)}</code></li>
          ))}
        </ul>
      )}
      <div className="row">
        {choices.map((d) => (
          <button
            key={d}
            type="button"
            disabled={sent !== null}
            className={`btn btn-sm${d === 'deny' || d === 'cancel' ? ' btn-danger' : d === 'allow-once' ? ' btn-accent' : ''}`}
            onClick={() => {
              if (sent !== null) return;
              setSent(d);
              onDecide(approval.approvalId, d);
            }}
          >
            {DECISION_LABEL[d]}
          </button>
        ))}
        {sent !== null && <span className="small muted">{DECISION_LABEL[sent]} 전송됨</span>}
      </div>
    </div>
  );
}

/** 선택된 봇에 걸린 배정 컨펌 지시서 목록: Head는 전체 미결, Body는 자기 담당 또는 우회 라우팅 대상. */
export function issuedTasksForBot(session: StudioSession, dispatch: DispatchContext | undefined): readonly IssuedTask[] {
  if (!dispatch || dispatch.issued.length === 0) return [];
  if (session.role.rank === 'Head') return dispatch.issued.slice(0, 3);
  const myAi = cliToAi(session.role.cli);
  return dispatch.issued
    .filter((task) => {
      if (task.ai === myAi) return true;
      const target = roleForTask(dispatch.roles, task.ai);
      if (!target) return false;
      const route = routeAroundCondition(target, dispatch.roles, dispatch.conditions);
      return route.roleKey === session.key;
    })
    .slice(0, 3);
}

export function BotInspector({
  session,
  view,
  state,
  quota,
  settings,
  plans,
  dispatch,
  gates = [],
  switches = [],
  onDecideApproval,
  onOpenApprovals,
  onOpenChat,
  onModelSwitch,
  onClose,
  proposalSlot,
  zone,
  taskStatus,
  dynamicModelsByCli,
}: Props) {
  const { role } = session;
  const restKind = restKindOf(quota);
  const tier = conditionOf(quota, { tiredMaxPct: settings.quotaTiredMaxPct, overheatedMaxPct: settings.quotaOverheatedMaxPct });
  const stateView = state ? SESSION_STATE_VIEW[state] : null;
  const working = isWorking(state);
  const awaiting = (view?.openApprovals.length ?? 0) > 0 || state === 'AWAITING_USER_TUI';
  const apiZombie = isApiZombieActive(role.cli, quota, settings.apiTokenModes);
  const currentZone = zone ?? zoneOf(role.rank, tier, awaiting, restKind, apiZombie);
  const zoneLabel = ZONE_LABEL[currentZone];
  const resetText = tier === 'exhausted' ? formatResetLabel(resetsAtOf(quota), restKind) : null;
  const animated = settings.officeAnimation === '2fps';
  const usage = view?.usage ?? null;
  const totalTok = usage && (usage.inputTokens !== null || usage.outputTokens !== null) ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) : null;
  const ctxPct = usage && usage.contextUsed !== null && usage.contextSize ? Math.round((usage.contextUsed / usage.contextSize) * 100) : null;
  const remPct = remainingPctOf(quota);
  const windows = quotaWindows(quota);
  const subs = view ? subSessionsOf(view) : [];
  const running = subs.filter((s) => s.running);
  const done = subs.filter((s) => !s.running);
  const topic = topicOf(view);
  const toolLine = latestToolOf(view);
  const modelText = `${view?.model ?? role.model}${view?.effort ?? role.effort ? ` + ${view?.effort ?? role.effort}` : ''}`;
  const openApprovals = view ? pendingApprovals(view) : [];
  const botGates = session.sessionId ? gates.filter((g) => g.sessionId === session.sessionId) : [];
  const botSwitches = session.sessionId ? switches.filter((s) => s.sessionId === session.sessionId && needsSwitchApproval(s)) : [];
  const matchedIssued = issuedTasksForBot(session, dispatch);
  // TASK-152(DEC-230): `TASK-NNN · 한 줄 요약 처리 중`(상태에 맞는 라벨). 요약이 없으면 `TASK-NNN 처리 중`.
  const taskLine = formatBotTaskLine(taskStatus, taskStatus?.taskId ? dispatch?.taskTitles?.[taskStatus.taskId] : undefined);
  const totalPendingApprovals = openApprovals.length + botGates.length + botSwitches.length;

  return (
    <aside className="inspector bot-inspector" aria-label={`${session.title} 봇 정보`}>
      <div className="bot-insp-scroll">
        {proposalSlot}

        {/* P0-3: 미결 승인 카드 (봇 클릭 직후 1클릭 처리) */}
        {totalPendingApprovals > 0 && (
          <section aria-label="미결 승인 대기">
            <div className="ins-head">
              <span>승인 대기 ({totalPendingApprovals})</span>
              {onOpenApprovals && (botGates.length > 0 || botSwitches.length > 0) && (
                <button type="button" className="link-btn" onClick={onOpenApprovals}>
                  승인함 열기
                </button>
              )}
            </div>
            <div className="ins-list">
              {openApprovals.map((a) =>
                onDecideApproval ? (
                  <BotApprovalItem key={a.approvalId} approval={a} onDecide={(id, d) => onDecideApproval(session.key, id, d)} />
                ) : (
                  <div className="approval-card" key={a.approvalId} role="alert">
                    <strong>{sanitizeDisplayText(a.title, 120)}</strong>
                    <button type="button" className="btn btn-sm btn-accent" onClick={() => onOpenChat(session.key)}>
                      채팅창에서 승인
                    </button>
                  </div>
                ),
              )}
              {botSwitches.map((s) => (
                <button type="button" key={s.switchId} className="card warn file-btn" onClick={onOpenApprovals}>
                  <span>G-19 초고비용 승격 · {s.to.model}</span>
                </button>
              ))}
              {botGates.map((g) => (
                <button type="button" key={g.gateId} className={`card file-btn ${g.ruleId === 'G-07' ? 'err' : 'warn'}`} onClick={onOpenApprovals}>
                  <span>
                    {g.ruleId} · {GATE_LABELS[g.ruleId] ?? ''}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* P0-3: 지시서 배정 컨펌 카드 (봇 클릭 직후 1클릭 처리) */}
        {dispatch && matchedIssued.length > 0 && (
          <section aria-label="지시서 배정 컨펌">
            <div className="ins-head">
              <span>지시서 배정 컨펌 ({matchedIssued.length})</span>
            </div>
            <div className="ins-list">
              {matchedIssued.map((task) => (
                <DispatchConfirmCard
                  key={task.taskId}
                  task={task}
                  roles={dispatch.roles}
                  plans={dispatch.plans}
                  conditions={dispatch.conditions}
                  allowAutoHighCost={dispatch.allowAutoHighCost}
                  quota={dispatch.quota}
                  onConfirm={dispatch.onConfirm}
                  onDismiss={() => dispatch.onDismiss(task.taskId)}
                />
              ))}
            </div>
          </section>
        )}

        {/* 프로필 헤더 */}
        <div className="bot-insp-header">
          <div className="bot-insp-id">
            <div className="bot-avatar-box">
              <PixelBot cli={role.cli} tier={tier} working={working} animated={animated} restKind={restKind} apiZombie={apiZombie} label={session.title} className="bot-avatar-svg" />
            </div>
            <div className="bot-insp-titles">
              <strong className="bot-insp-name">
                {role.dept} · {CLI_LABEL[role.cli]}
              </strong>
              <span className="small muted mono bot-insp-sub">
                {ENGINE_LABEL[role.cli]} · {modelText}
              </span>
              <span
                className="small muted bot-insp-sub"
                title={resetText ? `위치: ${zoneLabel} · 복구 예정 ${resetText}` : `위치: ${zoneLabel}`}
              >
                위치: {zoneLabel}{resetText ? ` · 복구 예정 ${resetText}` : ''}
              </span>
            </div>
          </div>
          {stateView ? (
            <span className={`pill tone-${stateView.tone}`}>{stateView.label}</span>
          ) : (
            <span className="pill tone-muted">{session.sessionId ? '대기' : '미시작'}</span>
          )}
        </div>

        {/* 현재 작업 주제 카드 */}
        <section className="card-deep">
          <div className="ins-row small">
            <span className="muted">현재 작업 주제</span>
            <span className="row">
              {apiZombie && <span className="bot-badge is-api-zombie">🧟 API 사용중</span>}
              <span className={`bot-badge tier-${tier}`}>{CONDITION_LABEL[tier]}</span>
            </span>
          </div>
          {taskLine !== null && <div className="bot-task-line task-title-line" title={taskLine}>{taskLine}</div>}
          <div className="bot-topic-text">{topic ?? '지시 대기 중 — 채팅창에서 작업을 시작하세요.'}</div>
          <div className="small muted mono bot-tool-line">{toolLine ?? (working ? '실시간 스트리밍 처리 중…' : 'idle: 호출 대기')}</div>
        </section>

        {/* Head 모델 스위처 (DEC-41) */}
        {role.rank === 'Head' && (
          <section>
            <div className="ins-head">
              <span>Head 모델 전환</span>
            </div>
            <div className="card-deep">
              <ModelSwitcher
                cli={role.cli}
                model={view?.model ?? role.model}
                effort={view?.effort ?? role.effort}
                plans={plans}
                disabled={session.sessionId === null}
                dynamicModels={dynamicModelsByCli?.[role.cli]}
                deepseekRawPlanLabel={role.cli === 'deepseek' ? quota?.rawPlanLabel : undefined}
                onRequest={(to) => onModelSwitch(session.key, to)}
              />
            </div>
          </section>
        )}

        {/* 하위 세션 (오피스 2+N) */}
        <section>
          <div className="ins-head">
            <span>하위 세션</span>
            <span className="mono">
              실행 {running.length} · 완료 {done.length}
            </span>
          </div>
          <div className="sub-list">
            {subs.length === 0 && <div className="card-deep small muted">활성 하위 세션 없음</div>}
            {running.map((s) => (
              <div className="card-deep sub-row" key={s.id}>
                <span className="sub-title">{s.label}</span>
                <span className="pill tone-warn">실행</span>
              </div>
            ))}
            {done.length > 0 && (
              <details className="sub-done-details">
                <summary className="small muted">완료 {done.length}건 펼쳐보기</summary>
                <div className="sub-list">
                  {done.map((s) => (
                    <div className="card-deep sub-row done" key={s.id}>
                      <span className="sub-title">{s.label}</span>
                      <span className="pill tone-done">완료</span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </section>

        {/* 토큰 사용량 & 컨텍스트 3열 지표 + 남은 한도 게이지 */}
        <section>
          <div className="ins-head">
            <span>토큰 사용량 &amp; 컨텍스트</span>
          </div>
          <div className="metric-grid-3">
            <div className="card-deep metric-tile">
              <span className="small muted">세션</span>
              <strong className="mono">{fmtK(totalTok)}</strong>
            </div>
            <div className="card-deep metric-tile">
              <span className="small muted">컨텍스트</span>
              <strong className="mono">{ctxPct !== null ? `${ctxPct}%` : '-'}</strong>
            </div>
            <div className="card-deep metric-tile">
              <span className="small muted">잔여</span>
              <strong className="mono">{role.cli === 'deepseek' ? (deepseekBudgetPct(quota) !== null ? `${deepseekBudgetPct(quota)}%` : '종량제') : remPct !== null ? `${Math.round(remPct)}%` : '-'}</strong>
            </div>
          </div>
          <div className="card-deep ins-list quota-stack">
            {role.cli === 'deepseek' ? (
              // TASK-139: 딥시크는 종량제라 5시간·주간 막대 대신 "종량제 · 잔액 …" 한 줄(키 없음·확인 불가 포함).
              <p className="small mono deepseek-balance-line">{deepseekLine(quota)}</p>
            ) : windows.length > 0 ? (
              windows.map((w) => <QuotaRow key={w.windowLabel} label={`${windowName(w.windowLabel)} 한도`} w={w} settings={settings} />)
            ) : role.cli === 'copilot' ? (
              <QuotaRow label="월간 한도" w={null} settings={settings} />
            ) : (
              <>
                <QuotaRow label="5시간 한도" w={null} settings={settings} />
                <QuotaRow label="주간 한도" w={null} settings={settings} />
              </>
            )}
          </div>
        </section>
      </div>

      {/* 하단 고정 액션 바 */}
      <div className="bot-insp-foot">
        <button type="button" className="btn btn-accent bot-open-chat" onClick={() => onOpenChat(session.key)}>
          💬 채팅창 열기
        </button>
        <button type="button" className="btn bot-inspect-all" onClick={onClose}>
          관제 현황
        </button>
      </div>
    </aside>
  );
}
