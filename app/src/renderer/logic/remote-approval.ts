import type { RemoteApprovalChallengePayload, RemoteApprovalSettings, RemoteApprovalStatusPayload } from '../../../contracts/ipc-channels';
import type { ApprovalKind } from '../../../contracts/protocol-engine';
import { sanitizeDisplayText } from './readable';

export const DEFAULT_REMOTE_APPROVAL_SETTINGS: RemoteApprovalSettings = {
  enabled: false,
  allowedUserIds: [],
  autoRejectMinutes: 30,
};

export function isUnifiedConfirmEnabled(settings: RemoteApprovalSettings | undefined): boolean {
  return settings?.unifiedConfirm !== false;
}

interface RemoteApprovalStatusDescription {
  readonly label: string;
  readonly detail: string;
  readonly tone: 'done' | 'warn' | 'err' | 'muted';
}

export function describeRemoteApprovalStatus(
  status: RemoteApprovalStatusPayload | null,
  settings: RemoteApprovalSettings | undefined,
): RemoteApprovalStatusDescription {
  if (settings?.enabled !== true) {
    return { label: '꺼짐', detail: '원격 승인을 켜면 디스코드 봇에 연결합니다.', tone: 'muted' };
  }
  if (status === null) {
    return { label: '상태 대기 중', detail: '디스코드 연결 상태를 기다리고 있습니다.', tone: 'muted' };
  }
  if (status.hasToken === false) {
    return { label: '봇 토큰 없음', detail: '환경 변수 AISTRO_DISCORD_BOT_TOKEN을 설정해 주세요.', tone: 'warn' };
  }
  switch (status.state) {
    case 'connected':
      return { label: '연결됨', tone: 'done', detail: status.channelId
        ? `컨펌 채널 ID 끝 4자리 ${status.channelId.slice(-4)}`
        : '카드를 받을 컨펌 채널 ID를 설정해 주세요.' };
    case 'connecting':
      return { label: '연결 중…', detail: '디스코드 봇에 연결하고 있습니다.', tone: 'warn' };
    case 'reconnecting':
      return { label: '재연결 중…', detail: '디스코드 봇 연결을 복구하고 있습니다.', tone: 'warn' };
    case 'fatal':
      return { label: '연결 오류', detail: '환경 변수의 토큰과 디스코드 봇 설정을 확인해 주세요.', tone: 'err' };
    case 'disabled':
      return { label: '꺼짐', detail: '원격 승인에 사용할 허용 계정과 컨펌 채널 설정을 확인해 주세요.', tone: 'muted' };
  }
}

export function normalizeAllowedUserIds(input: string): { readonly ok: true; readonly ids: readonly string[] } | { readonly ok: false; readonly error: string } {
  const ids = Array.from(new Set(input.split(/[,\s]+/).map((value) => value.trim()).filter(Boolean)));
  if (ids.length > 20) return { ok: false, error: '허용 디스코드 사용자 ID는 최대 20개까지 입력할 수 있습니다.' };
  if (ids.some((id) => !/^\d{1,64}$/.test(id))) return { ok: false, error: '사용자 ID는 쉼표 또는 공백으로 구분한 숫자 문자열이어야 합니다.' };
  return { ok: true, ids };
}

/** 컨펌 채널 ID(TASK-134): 숫자 17~20자리. 앞뒤 공백은 지우고, 비어 있거나 모양이 다르면 오류(저장하지 않는다). */
export function normalizeChannelId(input: string): { readonly ok: true; readonly channelId: string } | { readonly ok: false; readonly error: string } {
  const value = input.trim();
  if (!/^\d{17,20}$/.test(value)) return { ok: false, error: '컨펌 채널 ID는 숫자 17~20자리여야 합니다. 디스코드에서 채널을 우클릭해 "채널 ID 복사"를 눌러 붙여넣어 주세요(개발자 모드 필요).' };
  return { ok: true, channelId: value };
}

export function normalizeAutoRejectMinutes(input: number): number | null {
  if (!Number.isFinite(input)) return null;
  const rounded = Math.round(input);
  return rounded >= 5 && rounded <= 1440 ? rounded : null;
}

export function remoteApprovalBadgeEnabled(settings: RemoteApprovalSettings | undefined): boolean {
  return settings?.enabled === true;
}

/** Authenticator 앱에 옮겨 적기 쉽게 Base32 키를 네 글자씩 표시한다. */
export function formatTotpEnrollmentKey(key: string): string {
  return key.match(/.{1,4}/g)?.join(' ') ?? '';
}

export function remoteApprovalBadgeVisible(settings: RemoteApprovalSettings | undefined, approvalKind: ApprovalKind | null): boolean {
  return settings?.enabled === true && (approvalKind === 'command' || approvalKind === 'file-change' || approvalKind === 'tool');
}

export function remainingRemoteApprovalSeconds(payload: RemoteApprovalChallengePayload, now = Date.now()): number {
  if (!payload.expiresAt) return 0;
  const expires = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expires)) return 0;
  return Math.max(0, Math.ceil((expires - now) / 1000));
}

export interface ChallengeEntry {
  readonly payload: RemoteApprovalChallengePayload;
  readonly receivedAt: number;
  readonly code: string;
}

export interface VisibleChallenges {
  readonly current: ReadonlyMap<string, ChallengeEntry>;
  readonly latest: ChallengeEntry | null;
  readonly pendingCount: number;
}

export function applyChallengeEvent(
  current: ReadonlyMap<string, ChallengeEntry>,
  payload: RemoteApprovalChallengePayload,
  seq: number,
): ReadonlyMap<string, ChallengeEntry> {
  const next = new Map(current);
  if (payload.state === 'locked' || payload.state === 'expired' || payload.state === 'closed') {
    next.delete(payload.approvalId);
  } else if (payload.state === 'issued') {
    if (payload.code !== null) next.set(payload.approvalId, { payload, receivedAt: seq, code: payload.code });
  } else if (payload.state === 'wrong') {
    const existing = next.get(payload.approvalId);
    if (existing) {
      next.set(payload.approvalId, {
        ...existing,
        receivedAt: seq,
        payload: { ...payload, code: existing.code, expiresAt: existing.payload.expiresAt },
      });
    }
  }
  return next;
}

export function visibleChallenges(current: ReadonlyMap<string, ChallengeEntry>, now = Date.now()): VisibleChallenges {
  const next = new Map<string, ChallengeEntry>();
  for (const [approvalId, entry] of current) {
    if (remainingRemoteApprovalSeconds(entry.payload, now) > 0) next.set(approvalId, entry);
  }
  const ordered = Array.from(next.values()).sort((a, b) => b.receivedAt - a.receivedAt);
  return { current: next, latest: ordered[0] ?? null, pendingCount: Math.max(0, ordered.length - 1) };
}

export interface RemoteApprovalTarget {
  readonly approvalId: string;
  readonly department: string;
  readonly title: string;
}

export function remoteApprovalTargetText(targets: readonly RemoteApprovalTarget[], approvalId: string): string {
  const target = targets.find((item) => item.approvalId === approvalId);
  if (!target) return `승인 ${approvalId.slice(-6)}`;
  const department = sanitizeDisplayText(target.department.trim(), 80);
  const title = sanitizeDisplayText(target.title.trim(), 180);
  if (!department) return title || '승인 제목 없음';
  if (!title) return `${department} · 승인 제목 없음`;
  return `${department} · ${title}`;
}
