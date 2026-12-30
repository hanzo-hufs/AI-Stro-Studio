/**
 * 권한대행(Head·Body 공통) 순수 로직(DEC-50 · DEC-51, C-02).
 * - 상태 전이: normal → takeover-pending → acting → return-pending → normal (all-exhausted는 전원 방전 경고).
 * - TASK-239(DEC-381): Head도 Body처럼 **원래 슬롯 하나**에서 드라이버만 교체한다(메인 `swapDriverInPlace`).
 *   렌더러는 `RoleFailoverStatePayload`(`roleFailovers[roleKey]`, `hotSwapped`)만 보고 한 슬롯으로 그린다.
 *   예전의 별도 대행 세션 합성·타임라인 병합은 없다.
 * - 이 모듈은 IPC·DOM을 모른다. 렌더러 화면과 useStudio가 같은 규칙을 쓰도록 한 곳에 모은다.
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type {
  HeadFailoverMode,
  HeadFailoverSettings,
  HeadFailoverStatus,
  RoleFailoverStatePayload,
} from '../../../contracts/ipc-channels';

export const DEFAULT_HEAD_FAILOVER_SETTINGS: HeadFailoverSettings = {
  enabled: true,
  takeoverMode: 'confirm',
  autoReturnOnRecovery: true,
  candidatePriority: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'],
  handoverRecentTurns: 10,
};

/** TASK-160(Q-125:1): Body(실무) 권한대행 후보 우선순위 기본값 — 6-AI(Head 전용 4종 + deepseek·grok). */
export const DEFAULT_BODY_PRIORITY: readonly CliId[] = ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'];

export const HANDOVER_TURNS_RANGE = { min: 1, max: 30 } as const;

export const TAKEOVER_MODE_OPTIONS: readonly { readonly id: HeadFailoverMode; readonly label: string; readonly hint: string }[] = [
  { id: 'confirm', label: '확인 후 전환', hint: '원래 Head 한도가 소진되면 취임 제안 카드를 띄웁니다(기본).' },
  { id: 'auto', label: '완전 자동', hint: '한도가 소진되면 확인 없이 바로 취임시킵니다. 초고비용 모델은 자동 취임하지 않습니다(G-19).' },
  { id: 'manual', label: '수동 전용', hint: '자동 제안 없이 사용자가 직접 [권한대행 시작]을 누를 때만 취임합니다.' },
];

/** 대행 중(acting) 또는 원대복귀 예약 중(return-pending)이면 대행 AI가 이 슬롯을 쥐고 있다. */
export function isActingStatus(status: HeadFailoverStatus | null | undefined): boolean {
  return status === 'acting' || status === 'return-pending';
}

/** 상태 전이 후 새로 생기는 원대복귀(acting/return-pending → normal)인지. */
export function isReturnTransition(prev: HeadFailoverStatus | null | undefined, next: HeadFailoverStatus | null | undefined): boolean {
  return isActingStatus(prev) && next === 'normal';
}

export function clampHandoverTurns(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_HEAD_FAILOVER_SETTINGS.handoverRecentTurns;
  return Math.min(HANDOVER_TURNS_RANGE.max, Math.max(HANDOVER_TURNS_RANGE.min, Math.round(n)));
}

/** 저장된 설정(없거나 일부 누락)에 기본값을 채운 완전한 설정. TASK-160: 저장된 Body 우선순위(bodyPriority)가 있으면 6-AI로 정리해 함께 돌려준다. */
export function resolveFailoverSettings(settings: Partial<HeadFailoverSettings> | undefined): HeadFailoverSettings {
  const base = DEFAULT_HEAD_FAILOVER_SETTINGS;
  return {
    enabled: settings?.enabled ?? base.enabled,
    takeoverMode: settings?.takeoverMode ?? base.takeoverMode,
    autoReturnOnRecovery: settings?.autoReturnOnRecovery ?? base.autoReturnOnRecovery,
    candidatePriority: normalizePriority(settings?.candidatePriority),
    ...(settings?.bodyPriority === undefined ? {} : { bodyPriority: normalizeBodyPriority(settings.bodyPriority) }),
    handoverRecentTurns: clampHandoverTurns(settings?.handoverRecentTurns ?? base.handoverRecentTurns),
  };
}

/**
 * 6-AI(DeepSeek·Grok 포함, DEC-259)가 한 번씩만 들어가도록 정리한다(빠진 AI는 기본 순서대로 뒤에 붙인다).
 */
export function normalizePriority(list: readonly CliId[] | undefined): readonly CliId[] {
  const out: CliId[] = [];
  for (const cli of [...(list ?? []), ...DEFAULT_HEAD_FAILOVER_SETTINGS.candidatePriority]) if (!out.includes(cli)) out.push(cli);
  return out;
}

/** TASK-160(Q-125:1): Body 권한대행 후보 우선순위를 6-AI 전부 포함하도록 정리한다(중복 제거, 빠진 AI는 기본 순서대로 뒤에). */
export function normalizeBodyPriority(list: readonly CliId[] | undefined): readonly CliId[] {
  const out: CliId[] = [];
  for (const cli of [...(list ?? []), ...DEFAULT_BODY_PRIORITY]) if (!out.includes(cli)) out.push(cli);
  return out;
}

/** 후보 순위에서 한 칸 위/아래로 옮긴다. 끝에서 더 못 가면 같은 순서를 돌려준다. */
export function moveCandidatePriority(list: readonly CliId[], cli: CliId, dir: 'up' | 'down'): readonly CliId[] {
  const from = list.indexOf(cli);
  if (from < 0) return list;
  const to = dir === 'up' ? from - 1 : from + 1;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as CliId);
  return next;
}

/** 역할별 인플레이스 대행 푸시를 프로젝트·roleKey별로 병합하고 오래된 푸시는 버린다. */
export function acceptRoleFailoverState(
  current: Readonly<Record<string, RoleFailoverStatePayload>>,
  incoming: RoleFailoverStatePayload,
  projectId: string | null,
): Readonly<Record<string, RoleFailoverStatePayload>> {
  if (projectId === null || incoming.projectId !== projectId || incoming.roleKey === '') return current;
  const previous = current[incoming.roleKey];
  if (previous && incoming.updatedAt < previous.updatedAt) return current;
  if (previous?.updatedAt === incoming.updatedAt) return current;
  return { ...current, [incoming.roleKey]: incoming };
}

/** 취임 후보로 고를 수 있는 AI(원래 AI 본인 제외)를 우선순위대로. */
export function takeoverCandidates(priority: readonly CliId[], originalHeadCli: CliId): readonly CliId[] {
  return normalizePriority(priority).filter((cli) => cli !== originalHeadCli);
}

export const ACTING_BADGE_TEXT = '대행';
export const RETURN_BUBBLE_TEXT = '복귀 완료!';
/** 원대복귀 말풍선 표시 시간(ms). */
export const RETURN_BUBBLE_MS = 12_000;
