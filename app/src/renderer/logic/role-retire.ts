import type { SessionState } from '../../../contracts/hub-events';
import type { ProjectRoleSpec, RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import { subSessionsOf, type ChatView } from './chat-stream';
import { removeRole, type SlotUse } from './roles';
import { sanitizeDisplayText } from './readable';

export type RetirePhase =
  | 'reporting'
  | 'fallback-pending'
  | 'awaiting-head'
  | 'waiting-idle'
  | 'removing'
  | 'done'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export type RetireSource = 'body-report' | 'automatic-summary';

export interface RoleRetirement {
  readonly retireId: string;
  readonly projectId: string;
  readonly roleKey: string;
  readonly role: ProjectRoleSpec;
  readonly phase: RetirePhase;
  readonly requestedAt: string;
  readonly source: RetireSource | null;
  readonly report: string | null;
  readonly startItemIds: readonly string[];
  readonly headQueueMessageId: string | null;
  readonly fallbackReason: string | null;
  readonly error: string | null;
}

export interface CanRetireRoleInput {
  readonly role: ProjectRoleSpec | undefined;
  readonly roleKey: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly state: SessionState | null | undefined;
  readonly hasSession: boolean;
  readonly isTerminal: boolean;
  readonly openApprovalCount: number;
  readonly hasPendingChoice: boolean;
  readonly queuedCount: number;
  readonly roleFailover?: RoleFailoverStatePayload;
  readonly retirementInProgress: boolean;
  readonly slotUse: SlotUse | null;
}

export type CanRetireRoleResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export function canRetireRole(input: CanRetireRoleInput): CanRetireRoleResult {
  const { role, roleKey, roles } = input;
  if (!role) return { ok: false, reason: '부서를 찾을 수 없습니다.' };
  if (role.rank === 'Head') return { ok: false, reason: 'Head 부서는 해체할 수 없습니다.' };
  if (input.isTerminal) return { ok: false, reason: '비상 터미널을 닫은 뒤 해체할 수 있어요.' };
  if (input.hasSession && input.state == null) return { ok: false, reason: '세션 상태를 확인한 뒤 다시 시도해 주세요.' };
  if (input.state === 'BUSY' || input.state === 'STARTING') return { ok: false, reason: '응답 생성이 끝난 뒤 해체할 수 있어요.' };
  if (input.openApprovalCount > 0 || input.hasPendingChoice || input.state === 'AWAITING_USER_TUI') {
    return { ok: false, reason: '대기 중인 승인이나 직보 선택을 먼저 처리해 주세요.' };
  }
  if (input.queuedCount > 0) return { ok: false, reason: '예약 메시지를 모두 처리한 뒤 해체할 수 있어요.' };
  if (input.roleFailover && ['takeover-pending', 'acting', 'return-pending'].includes(input.roleFailover.status)) {
    return { ok: false, reason: '권한대행이 끝난 뒤 해체할 수 있어요.' };
  }
  if (input.retirementInProgress) return { ok: false, reason: '다른 부서 해체 절차가 진행 중입니다.' };
  const match = /^role-(\d+)$/.exec(roleKey);
  const index = match ? Number(match[1]) : -1;
  if (index < 0 || roles[index] !== role) return { ok: false, reason: '부서 순서를 확인할 수 없습니다.' };
  const result = removeRole(roles, index, input.slotUse);
  return result.ok ? { ok: true } : { ok: false, reason: result.error };
}

const CLI_NAMES = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' } as const;

function oneLine(text: string, limit: number): string {
  return sanitizeDisplayText(text.replace(/[\r\n\t]+/g, ' ').trim(), limit);
}

export function buildRetireReportPrompt(role: ProjectRoleSpec): string {
  const dept = oneLine(role.dept, 80);
  return `[부서 해체 예정] 이 부서(${dept})에서 맡았던 ①역할 ②수행한 주요 작업(지시서 ID 포함) ③미완료·진행 중 항목 ④Head가 이어받아야 할 인계 사항 ⑤주의점을 15줄 이내 한국어 보고서로 작성해 주세요. 파일 수정이나 도구 실행은 하지 마세요.`;
}

export function adoptRetireReport(markdown: string): string | null {
  const withoutComments = markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const clean = sanitizeDisplayText(withoutComments.trim(), 4000).slice(0, 4000).trim();
  return clean.length > 0 ? clean : null;
}

export interface RetireFallbackInput {
  readonly role: ProjectRoleSpec;
  readonly userTurnCount: number;
  readonly recentUserMessages: readonly string[];
  readonly subSessionCount: number;
  readonly reason: string;
}

export function buildRetireFallbackSummary(input: RetireFallbackInput): string {
  const recent = input.recentUserMessages.slice(-3).map((text) => `- ${oneLine(text.split(/\r?\n/, 1)[0] ?? '', 80)}`);
  return [
    `부서: ${oneLine(input.role.dept, 80)}`,
    `AI·모델: ${CLI_NAMES[input.role.cli]} · ${oneLine(input.role.model, 100)} + ${oneLine(input.role.effort, 40)}`,
    `사용자 턴 수: ${Math.max(0, Math.floor(input.userTurnCount))}`,
    '최근 사용자 메시지:',
    ...(recent.length > 0 ? recent : ['- 없음']),
    `하위 세션 수: ${Math.max(0, Math.floor(input.subSessionCount))}`,
    `출처: 자동 요약(사유: ${oneLine(input.reason, 240)})`,
  ].join('\n');
}

export function buildHeadRetireReviewRequest(input: {
  readonly role: ProjectRoleSpec;
  readonly retireId: string;
  readonly requestedAt: string;
  readonly source: RetireSource;
  readonly report: string;
}): string {
  const { role } = input;
  const dept = oneLine(role.dept, 80);
  const ai = CLI_NAMES[role.cli];
  const model = oneLine(role.model, 100);
  const report = adoptRetireReport(input.report) ?? '보고서 본문이 비어 있습니다.';
  const source = input.source === 'body-report' ? 'Body 직접 보고' : '자동 요약';
  return [
    `[부서 해체 확인 요청] ${dept} (${ai} · ${model}) — 요청 시각 ${oneLine(input.requestedAt, 64)} — 해체 ID ${oneLine(input.retireId, 100)}`,
    `출처: ${source}`,
    report,
    '검토 후 승인하면 아래 줄을 그대로 한 줄로 출력하세요:',
    `<!-- RETIRE-DECISION: {"retireId":"${oneLine(input.retireId, 100)}","decision":"approve"} -->`,
    '거절하면 아래 형식으로 출력하세요:',
    `<!-- RETIRE-DECISION: {"retireId":"${oneLine(input.retireId, 100)}","decision":"reject","reason":"<사유>"} -->`,
    '인계가 필요하면 승인 전에 필요한 후속 지시를 먼저 정리하세요.',
  ].join('\n');
}

export type RetireDecision =
  | { readonly retireId: string; readonly decision: 'approve' }
  | { readonly retireId: string; readonly decision: 'reject'; readonly reason: string };

export function parseRetireDecision(markdown: string): RetireDecision | null {
  const markers: string[] = [];
  let fence: '`' | '~' | null = null;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    const fenceStart = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fenceStart) {
      const marker = fenceStart[0] as '`' | '~';
      fence = fence === marker ? null : (fence ?? marker);
      continue;
    }
    if (fence !== null) continue;
    const match = /^<!-- RETIRE-DECISION: (\{[^\r\n]*\}) -->$/.exec(line);
    if (match?.[1]) markers.push(match[1]);
  }
  if (markers.length !== 1) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(markers[0]!);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  if (typeof value.retireId !== 'string' || value.retireId.length < 1 || value.retireId.length > 100) return null;
  if (value.decision === 'approve' && Object.keys(value).every((key) => key === 'retireId' || key === 'decision')) {
    return { retireId: value.retireId, decision: 'approve' };
  }
  if (
    value.decision === 'reject' &&
    typeof value.reason === 'string' &&
    Object.keys(value).every((key) => key === 'retireId' || key === 'decision' || key === 'reason')
  ) {
    return { retireId: value.retireId, decision: 'reject', reason: sanitizeDisplayText(value.reason, 300).trim() };
  }
  return null;
}

const RETIRE_TRANSITIONS: Readonly<Record<RetirePhase, readonly RetirePhase[]>> = {
  reporting: ['fallback-pending', 'awaiting-head', 'cancelled'],
  'fallback-pending': ['awaiting-head', 'cancelled'],
  'awaiting-head': ['waiting-idle', 'removing', 'rejected', 'cancelled'],
  'waiting-idle': ['removing', 'cancelled'],
  removing: ['done', 'failed'],
  done: [],
  rejected: [],
  cancelled: [],
  failed: ['removing'],
};

export function transitionRetirement(request: RoleRetirement, phase: RetirePhase): RoleRetirement | null {
  return RETIRE_TRANSITIONS[request.phase].includes(phase) ? { ...request, phase } : null;
}

export function isRetirementActive(request: RoleRetirement): boolean {
  return request.phase !== 'done' && request.phase !== 'rejected' && request.phase !== 'cancelled';
}

export function fallbackDetails(view: ChatView | undefined, reason: string): Pick<RetireFallbackInput, 'userTurnCount' | 'recentUserMessages' | 'subSessionCount' | 'reason'> {
  const users = (view?.items ?? []).filter((item): item is Extract<ChatView['items'][number], { kind: 'user' }> => item.kind === 'user' && item.origin === 'user');
  return {
    userTurnCount: users.length,
    recentUserMessages: users.slice(-3).map((item) => item.text),
    subSessionCount: view ? subSessionsOf(view).length : 0,
    reason,
  };
}
