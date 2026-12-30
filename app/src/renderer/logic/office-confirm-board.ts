import type { GateOpenedPayload, ModelSwitchStatePayload, RoleFailoverStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import type { IssuedTask, StudioSession } from '../data/useStudio';
import type { ApprovalViewItem, ChatView } from './chat-stream';
import { needsSwitchApproval, sanitizeDisplayText } from './readable';
import type { RoleRetirement } from './role-retire';
import { taskWithTitle } from './task-lifecycle';
import { parseUserChoice, pendingUserChoices, withPeerReplies } from './user-choice';

export type ApprovalCenterFilter = 'all' | 'tools' | 'choices' | 'gates' | 'work';
type ConfirmKind = 'critical' | 'approval' | 'choice' | 'switch' | 'work';

export interface ConfirmBoardItem {
  readonly id: string;
  readonly kind: ConfirmKind;
  readonly filter: Exclude<ApprovalCenterFilter, 'all'>;
  readonly tagLabel: string;
  readonly summary: string;
  readonly createdAtMs: number | null;
  readonly stale: boolean;
}

interface ConfirmSources {
  readonly sessions: readonly StudioSession[];
  readonly chats: Readonly<Record<string, ChatView>>;
  readonly gates: readonly GateOpenedPayload[];
  readonly switches: readonly ModelSwitchStatePayload[];
  readonly issued: readonly IssuedTask[];
  readonly roleProposals: readonly RoleProposalPayload[];
  readonly roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>;
  readonly retirements: readonly RoleRetirement[];
  /** taskId → 지시서 한 줄 요약(DEC-230). 없으면 `TASK-NNN`만 표시한다. */
  readonly taskTitles?: Readonly<Record<string, string>>;
}

export function collectPendingConfirmations(props: ConfirmSources) {
  // TASK-527(REQ-1): 종료됐거나 연결되지 않은 세션에는 승인 응답을 보낼 수 없다 — 과거 기록에 남은 미결 승인은 세지 않는다.
  const tools = props.sessions.flatMap((session) => {
    const view = props.chats[session.key];
    if (view === undefined || session.sessionId === null || view.exited || view.state === 'EXITED') return [];
    return view.items
      .filter((item): item is ApprovalViewItem => item.kind === 'approval' && item.outcome === null)
      .map((approval) => ({ session, approval }));
  });
  // TASK-227: 원래 Head 슬롯과 권한대행 슬롯 중 한쪽에만 답이 도착해도 같은 질문 번호 카드는 양쪽에서 답변됨으로 본다.
  const headKeys = props.sessions.filter((session) => session.role?.rank === 'Head').map((session) => session.key);
  const answerChats = withPeerReplies(props.chats, headKeys);
  const choices = props.sessions.flatMap((session) => pendingUserChoices(answerChats[session.key])
    .map(({ turnId, choice }) => ({ session, turnId, choice })));
  // TASK-527(REQ-1): 묶인 세션이 하나라도 있으면 현재 프로젝트 세션의 전환 요청만 센다(타 프로젝트·종료 세션의 유령 숫자 차단).
  const activeSessionIds = new Set(props.sessions.flatMap((session) => session.sessionId === null ? [] : [session.sessionId]));
  const switches = props.switches.filter((item) => needsSwitchApproval(item) && (activeSessionIds.size === 0 || activeSessionIds.has(item.sessionId)));
  const takeovers = Object.values(props.roleFailovers).filter((state) => state.status === 'takeover-pending');
  const retirements = props.retirements.filter((request) => !['done', 'rejected', 'cancelled'].includes(request.phase));
  return { tools, choices, gates: props.gates, switches, takeovers, issued: props.issued, proposals: props.roleProposals, retirements };
}

const cardTypes = {
  critical: { filter: 'gates', tagLabel: '게이트' },
  approval: { filter: 'tools', tagLabel: '승인' },
  choice: { filter: 'choices', tagLabel: '질문' },
  switch: { filter: 'gates', tagLabel: '전환' },
  work: { filter: 'work', tagLabel: '작업' },
} as const;
const priority = { critical: 0, approval: 1, choice: 2, switch: 3, work: 4 } as const;

export function isConfirmStale(createdAtMs: number | null, nowMs: number): boolean {
  return createdAtMs !== null && nowMs - createdAtMs >= 15 * 60_000;
}

export function sortConfirmBoardItems(items: readonly ConfirmBoardItem[]): ConfirmBoardItem[] {
  return [...items].sort((a, b) => priority[a.kind] - priority[b.kind] ||
    (a.createdAtMs ?? Infinity) - (b.createdAtMs ?? Infinity));
}

export function buildConfirmBoardItems(props: ConfirmSources, nowMs: number): ConfirmBoardItem[] {
  const pending = collectPendingConfirmations(props);
  const bySessionId = new Map(props.sessions.map((session) => [session.sessionId, session.role.dept]));
  const byKey = new Map(props.sessions.map((session) => [session.key, session.role.dept]));
  const card = (kind: ConfirmKind, id: string, title: string, dept?: string, at?: string): ConfirmBoardItem => {
    const parsed = at ? Date.parse(at) : NaN;
    const createdAtMs = Number.isFinite(parsed) ? parsed : null;
    const summary = sanitizeDisplayText([dept, title].filter(Boolean).join(' · '), 120).replace(/\s+/g, ' ').trim();
    return { id: `${kind}:${id}`, kind, ...cardTypes[kind], summary: summary || cardTypes[kind].tagLabel, createdAtMs, stale: isConfirmStale(createdAtMs, nowMs) };
  };
  return sortConfirmBoardItems([
    ...pending.gates.map((gate) => card('critical', gate.gateId, [gate.ruleId, gate.taskId ? taskWithTitle(gate.taskId, props.taskTitles?.[gate.taskId]) : gate.taskId].filter(Boolean).join(' · '), gate.sessionId ? bySessionId.get(gate.sessionId) : undefined)),
    ...pending.tools.map(({ session, approval }) => card('approval', `${session.key}:${approval.approvalId}`, approval.title, session.role.dept, approval.at)),
    ...pending.choices.map(({ session, turnId, choice }) => {
      const source = props.chats[session.key]?.items.find((item) => item.kind === 'assistant' && item.turnId === turnId && parseUserChoice(item.markdown));
      return card('choice', `${session.key}:${turnId}`, choice.title, session.role.dept, source?.at);
    }),
    ...pending.switches.map((item) => card('switch', item.switchId, `${item.from.model} → ${item.to.model}`, bySessionId.get(item.sessionId))),
    ...pending.takeovers.map((state) => card('work', `takeover:${state.roleKey}`, '권한대행 취임 확인', byKey.get(state.roleKey) ?? state.roleKey, state.updatedAt)),
    // TASK-152(DEC-230): `TASK-NNN · 한 줄 요약 배정`(요약이 없으면 기존 `TASK-NNN 배정`).
    ...pending.issued.map((task) => card('work', `task:${task.taskId}`, `${taskWithTitle(task.taskId, task.title ?? props.taskTitles?.[task.taskId])} 배정`)),
    ...pending.proposals.map((proposal) => card('work', `proposal:${proposal.proposalId}`, '부서 제안', proposal.role.dept, proposal.createdAt)),
    ...pending.retirements.map((request) => card('work', `retire:${request.retireId}`, '부서 해체', request.role.dept, request.requestedAt)),
  ]);
}

export function formatConfirmAge(createdAtMs: number | null, nowMs: number): string {
  if (createdAtMs === null) return '';
  const minutes = Math.floor((nowMs - createdAtMs) / 60_000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분`;
  return `${Math.floor(minutes / 60)}시간`;
}

export function sliceConfirmBoardItems(items: readonly ConfirmBoardItem[]) {
  const visible = items.slice(0, 4);
  return { visible, overflowCount: items.length - visible.length };
}
