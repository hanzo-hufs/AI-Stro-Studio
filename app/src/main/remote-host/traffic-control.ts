/**
 * TASK-526 REQ-2 (`DEC-577`): 서버·클라이언트 교통정리 순수 엔진 (외부 npm 0).
 * 집 PC(메인 서버) · 원격 노트북(PC-PC) · 모바일(PC-MOBILE) 동시 접속 시
 * 이중 승인 · 중복 전송 · 동시 입력 충돌 · 원격/로컬 프로젝트 이중 실행을 차단한다.
 */

export const DEFAULT_APPROVAL_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_APPROVAL_MAX_ENTRIES = 1_000;

export const DEFAULT_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_IDEMPOTENCY_MAX_ENTRIES = 2_000;
/** 재전송용으로 보관하는 응답 본문의 합계 상한. 넘으면 오래된 본문부터 버리고 중복 표시만 남긴다. */
export const DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export const DEFAULT_COMMANDER_LEASE_TTL_MS = 30 * 60 * 1000;

export const ESTOP_CHANNEL = 'chain:estop' as const;

export interface ApprovalActor {
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly decision?: string;
}

export interface AtomicApprovalGateOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export type AtomicApprovalResult =
  | { readonly accepted: true; readonly winner: ApprovalActor; readonly resolvedAt: number }
  | { readonly accepted: false; readonly alreadyResolvedBy: ApprovalActor; readonly resolvedAt: number };

export interface AtomicApprovalGate {
  resolve(approvalId: string, actor: ApprovalActor): AtomicApprovalResult;
  peek(approvalId: string): { readonly winner: ApprovalActor; readonly resolvedAt: number; readonly expiresAt: number } | null;
  size(): number;
  clear(): void;
}

interface ApprovalEntry {
  readonly winner: ApprovalActor;
  readonly resolvedAt: number;
  readonly expiresAt: number;
}

function pruneAndEnforceLru<V extends { readonly expiresAt: number }>(
  map: Map<string, V>,
  now: number,
  maxEntries: number,
): void {
  for (const [key, entry] of map) {
    if (entry.expiresAt <= now) map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

/**
 * 이중 승인 차단 게이트: 동일 `approvalId`에 대해 최초 1회만 수락하고
 * 후속 경합 기기는 선점 승자(`alreadyResolvedBy`)와 함께 거부한다.
 * 기본 TTL 1시간 · 최대 1,000건 LRU.
 */
export function createAtomicApprovalGate(options?: AtomicApprovalGateOptions): AtomicApprovalGate {
  const ttlMs = Math.max(1, options?.ttlMs ?? DEFAULT_APPROVAL_TTL_MS);
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_APPROVAL_MAX_ENTRIES);
  const nowFn = options?.now ?? Date.now;
  const entries = new Map<string, ApprovalEntry>();

  const resolve = (approvalId: string, actor: ApprovalActor): AtomicApprovalResult => {
    const now = nowFn();
    const existing = entries.get(approvalId);
    if (existing !== undefined && existing.expiresAt > now) {
      // LRU 갱신
      entries.delete(approvalId);
      entries.set(approvalId, existing);
      return {
        accepted: false,
        alreadyResolvedBy: existing.winner,
        resolvedAt: existing.resolvedAt,
      };
    }
    if (existing !== undefined) entries.delete(approvalId);
    pruneAndEnforceLru(entries, now, maxEntries);
    const created: ApprovalEntry = {
      winner: { ...actor },
      resolvedAt: now,
      expiresAt: now + ttlMs,
    };
    entries.set(approvalId, created);
    return {
      accepted: true,
      winner: created.winner,
      resolvedAt: created.resolvedAt,
    };
  };

  const peek = (approvalId: string) => {
    const now = nowFn();
    const existing = entries.get(approvalId);
    if (existing === undefined) return null;
    if (existing.expiresAt <= now) {
      entries.delete(approvalId);
      return null;
    }
    return { winner: existing.winner, resolvedAt: existing.resolvedAt, expiresAt: existing.expiresAt };
  };

  const size = (): number => {
    const now = nowFn();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
    return entries.size;
  };

  const clear = (): void => {
    entries.clear();
  };

  return { resolve, peek, size, clear };
}

export interface IdempotencyWindowOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly maxResponseBytes?: number;
  readonly now?: () => number;
}

export interface IdempotencyCheckResult {
  readonly duplicate: boolean;
  readonly firstSeenAt: number;
}

/** 첫 요청의 응답(성공·오류). 본문은 전송한 JSON 원문이다. */
export interface IdempotentResponse {
  readonly status: number;
  readonly body: string;
}

export type IdempotencyClaim =
  /** 처음 본 요청. 처리한 뒤 `settle`로 응답을 남긴다. */
  | { readonly kind: 'first'; readonly settle: (response: IdempotentResponse | null) => void }
  /** 같은 요청의 재전송. 첫 요청이 처리 중이면 끝날 때까지 기다린다. 보관한 응답이 없으면 null. */
  | { readonly kind: 'replay'; readonly response: Promise<IdempotentResponse | null> }
  /** 같은 ID를 다른 채널·내용에 다시 쓴 요청. */
  | { readonly kind: 'conflict' };

export interface IdempotencyWindow {
  check(deviceId: string, clientRequestId: string): IdempotencyCheckResult;
  /** `fingerprint`는 채널과 요청 내용을 대표하는 값이다. */
  claim(deviceId: string, clientRequestId: string, fingerprint: string): IdempotencyClaim;
  has(deviceId: string, clientRequestId: string): boolean;
  size(): number;
  clear(): void;
}

interface IdempotencyEntry {
  readonly firstSeenAt: number;
  readonly expiresAt: number;
  readonly fingerprint?: string;
  response?: Promise<IdempotentResponse | null>;
  responseBytes?: number;
}

function idempotencyKey(deviceId: string, clientRequestId: string): string {
  return `${deviceId}\0${clientRequestId}`;
}

/**
 * 네트워크 재시도·중복 클릭에 의한 중복 전송 차단 창.
 * 최근 5분(최대 2,000건 LRU) 내 동일 `(deviceId, clientRequestId)` 재전송이면 `{ duplicate: true }` 반환.
 */
export function createIdempotencyWindow(options?: IdempotencyWindowOptions): IdempotencyWindow {
  const ttlMs = Math.max(1, options?.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS);
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_IDEMPOTENCY_MAX_ENTRIES);
  const maxResponseBytes = Math.max(0, options?.maxResponseBytes ?? DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES);
  const nowFn = options?.now ?? Date.now;
  const entries = new Map<string, IdempotencyEntry>();

  const touch = (
    deviceId: string, clientRequestId: string, fingerprint?: string,
  ): { readonly duplicate: boolean; readonly entry: IdempotencyEntry } => {
    const now = nowFn();
    const key = idempotencyKey(deviceId, clientRequestId);
    const existing = entries.get(key);
    if (existing !== undefined && existing.expiresAt > now) {
      entries.delete(key);
      entries.set(key, existing);
      return { duplicate: true, entry: existing };
    }
    if (existing !== undefined) entries.delete(key);
    pruneAndEnforceLru(entries, now, maxEntries);
    const entry: IdempotencyEntry = { firstSeenAt: now, expiresAt: now + ttlMs, fingerprint };
    entries.set(key, entry);
    return { duplicate: false, entry };
  };

  const check = (deviceId: string, clientRequestId: string): IdempotencyCheckResult => {
    const { duplicate, entry } = touch(deviceId, clientRequestId);
    return { duplicate, firstSeenAt: entry.firstSeenAt };
  };

  const trimResponses = (): void => {
    let total = 0;
    for (const entry of entries.values()) total += entry.responseBytes ?? 0;
    for (const entry of entries.values()) {
      if (total <= maxResponseBytes) return;
      if (!entry.responseBytes) continue;
      total -= entry.responseBytes;
      entry.responseBytes = undefined;
      entry.response = undefined;
    }
  };

  const claim = (deviceId: string, clientRequestId: string, fingerprint: string): IdempotencyClaim => {
    const { duplicate, entry } = touch(deviceId, clientRequestId, fingerprint);
    if (duplicate) {
      return entry.fingerprint === fingerprint
        ? { kind: 'replay', response: entry.response ?? Promise.resolve(null) }
        : { kind: 'conflict' };
    }
    let resolveResponse!: (response: IdempotentResponse | null) => void;
    entry.response = new Promise((resolve) => { resolveResponse = resolve; });
    return {
      kind: 'first',
      settle: (response) => {
        // 이미 기다리던 재전송에는 크기와 무관하게 응답한다. 상한은 보관에만 적용한다.
        resolveResponse(response);
        entry.responseBytes = response ? Buffer.byteLength(response.body, 'utf8') : 0;
        trimResponses();
      },
    };
  };

  const has = (deviceId: string, clientRequestId: string): boolean => {
    const now = nowFn();
    const key = idempotencyKey(deviceId, clientRequestId);
    const existing = entries.get(key);
    if (existing === undefined) return false;
    if (existing.expiresAt <= now) {
      entries.delete(key);
      return false;
    }
    return true;
  };

  const size = (): number => {
    const now = nowFn();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
    return entries.size;
  };

  const clear = (): void => {
    entries.clear();
  };

  return { check, claim, has, size, clear };
}

export type CommanderLeaseMode = 'shared' | 'exclusive';

export interface CommanderHolder {
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly platform?: string;
}

export interface CommanderLeaseState {
  readonly mode: CommanderLeaseMode;
  readonly holder: CommanderHolder | null;
  readonly acquiredAt: number | null;
  readonly expiresAt: number | null;
}

export interface CommanderLeaseOptions {
  readonly defaultTtlMs?: number;
  readonly now?: () => number;
}

export type AcquireExclusiveResult =
  | { readonly ok: true; readonly state: CommanderLeaseState }
  | {
    readonly ok: false;
    readonly code: 'EXCLUSIVE_COMMANDER_ACTIVE';
    readonly holder: CommanderHolder;
    readonly expiresAt: number;
  };

export interface SenderMeta {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly receivedAt: number;
}

export interface CommanderWriteInput {
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly channel: string;
}

export type CommanderWriteDecision =
  | {
    readonly allowed: true;
    readonly mode: CommanderLeaseMode;
    readonly queueOrder: number;
    readonly senderMeta: SenderMeta;
    readonly estopBypass: boolean;
  }
  | {
    readonly allowed: false;
    readonly code: 'EXCLUSIVE_COMMANDER_ACTIVE';
    readonly holder: CommanderHolder;
    readonly expiresAt: number;
  };

export interface ReclaimByHostResult {
  readonly reclaimed: boolean;
  readonly previousHolder: CommanderHolder | null;
  readonly state: CommanderLeaseState;
}

export interface CommanderLease {
  getState(): CommanderLeaseState;
  acquireExclusive(holder: CommanderHolder, ttlMs?: number): AcquireExclusiveResult;
  release(deviceId: string): { readonly released: boolean; readonly state: CommanderLeaseState };
  reclaimByHost(): ReclaimByHostResult;
  authorizeWrite(input: CommanderWriteInput): CommanderWriteDecision;
}

/**
 * 지휘권(Commander Lease) 교통정리 엔진.
 * - 기본 `'shared'`: 전 기기 쓰기를 단일 순번 대기열(`queueOrder`)로 직렬화하고 발신 기기 메타를 부착한다.
 * - `acquireExclusive(holder, ttlMs?)`: 단독 제어권 획득, 타 기기 쓰기는 `EXCLUSIVE_COMMANDER_ACTIVE`로 차단한다.
 * - `channel === 'chain:estop'`은 단독 제어 중에도 전 기기 상시 허용한다.
 * - `reclaimByHost()`로 호스트가 언제든 강제 회수하며, TTL(기본 30분) 만료 시 자동 `'shared'`로 복귀한다.
 */
export function createCommanderLease(options?: CommanderLeaseOptions): CommanderLease {
  const defaultTtlMs = Math.max(1, options?.defaultTtlMs ?? DEFAULT_COMMANDER_LEASE_TTL_MS);
  const nowFn = options?.now ?? Date.now;

  let mode: CommanderLeaseMode = 'shared';
  let holder: CommanderHolder | null = null;
  let acquiredAt: number | null = null;
  let expiresAt: number | null = null;
  let queueOrder = 0;

  const syncExpiry = (now: number): void => {
    if (mode === 'exclusive' && expiresAt !== null && expiresAt <= now) {
      mode = 'shared';
      holder = null;
      acquiredAt = null;
      expiresAt = null;
    }
  };

  const snapshot = (): CommanderLeaseState => ({
    mode,
    holder: holder ? { ...holder } : null,
    acquiredAt,
    expiresAt,
  });

  const getState = (): CommanderLeaseState => {
    syncExpiry(nowFn());
    return snapshot();
  };

  const acquireExclusive = (nextHolder: CommanderHolder, ttlMs?: number): AcquireExclusiveResult => {
    const now = nowFn();
    syncExpiry(now);
    if (mode === 'exclusive' && holder !== null && holder.deviceId !== nextHolder.deviceId && expiresAt !== null) {
      return {
        ok: false,
        code: 'EXCLUSIVE_COMMANDER_ACTIVE',
        holder: { ...holder },
        expiresAt,
      };
    }
    const effectiveTtl = Math.max(1, ttlMs ?? defaultTtlMs);
    mode = 'exclusive';
    holder = { ...nextHolder };
    acquiredAt = now;
    expiresAt = now + effectiveTtl;
    return { ok: true, state: snapshot() };
  };

  const release = (deviceId: string): { readonly released: boolean; readonly state: CommanderLeaseState } => {
    const now = nowFn();
    syncExpiry(now);
    if (mode !== 'exclusive' || holder === null || holder.deviceId !== deviceId) {
      return { released: false, state: snapshot() };
    }
    mode = 'shared';
    holder = null;
    acquiredAt = null;
    expiresAt = null;
    return { released: true, state: snapshot() };
  };

  const reclaimByHost = (): ReclaimByHostResult => {
    const now = nowFn();
    syncExpiry(now);
    const previousHolder = holder ? { ...holder } : null;
    const reclaimed = mode === 'exclusive';
    mode = 'shared';
    holder = null;
    acquiredAt = null;
    expiresAt = null;
    return { reclaimed, previousHolder, state: snapshot() };
  };

  const authorizeWrite = (input: CommanderWriteInput): CommanderWriteDecision => {
    const now = nowFn();
    syncExpiry(now);
    const senderMeta: SenderMeta = {
      deviceId: input.deviceId,
      deviceName: input.deviceName?.trim() || input.deviceId,
      receivedAt: now,
    };

    if (input.channel === ESTOP_CHANNEL) {
      queueOrder += 1;
      return {
        allowed: true,
        mode,
        queueOrder,
        senderMeta,
        estopBypass: true,
      };
    }

    if (mode === 'exclusive' && holder !== null && holder.deviceId !== input.deviceId && expiresAt !== null) {
      return {
        allowed: false,
        code: 'EXCLUSIVE_COMMANDER_ACTIVE',
        holder: { ...holder },
        expiresAt,
      };
    }

    queueOrder += 1;
    return {
      allowed: true,
      mode,
      queueOrder,
      senderMeta,
      estopBypass: false,
    };
  };

  return { getState, acquireExclusive, release, reclaimByHost, authorizeWrite };
}

export interface LocalProjectIdentity {
  readonly name: string;
  readonly gitRemoteUrl?: string | null;
}

export interface RemoteProjectIdentity {
  readonly id?: string;
  readonly name: string;
  readonly gitRemoteUrl?: string | null;
  readonly active?: boolean;
  readonly sessionCount?: number;
}

export interface DetectRemoteProjectOverlapInput {
  readonly localProject: LocalProjectIdentity;
  readonly remoteProjects: readonly RemoteProjectIdentity[];
}

export type RemoteProjectOverlapResult =
  | {
    readonly overlapped: true;
    readonly matchedBy: 'git-remote' | 'project-name';
    readonly remoteProject: RemoteProjectIdentity;
    readonly serverActive: boolean;
    readonly bannerMessage: string;
  }
  | {
    readonly overlapped: false;
    readonly matchedBy: null;
    readonly remoteProject: null;
    readonly serverActive: false;
    readonly bannerMessage: null;
  };

/** Git 원격 URL을 SSH/HTTPS/대소문자/`.git` 차이를 무시한 정규 키(`host/owner/repo`)로 변환한다. */
export function normalizeGitRemoteUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (trimmed === '') return null;
  // ssh scp-like syntax: <user>@<host>:<owner>/<repo>.git
  const scpMatch = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(trimmed);
  let normalized: string;
  if (scpMatch && !trimmed.includes('://')) {
    normalized = `${scpMatch[1]}/${scpMatch[2]}`;
  } else {
    normalized = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '').replace(/^[^@/\s]+@/, '');
  }
  normalized = normalized.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  return normalized === '' ? null : normalized;
}

function normalizeProjectName(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const normalized = name.trim().toLowerCase();
  return normalized === '' ? null : normalized;
}

/**
 * 로컬 프로젝트가 집 PC 메인 서버 목록과 중복(동일 Git 원격 URL 또는 동일 프로젝트명)인지 감지한다.
 * 중복 시 서버 활성 여부와 원격 연결 전환 안내 배너 문구를 반환한다.
 */
export function detectRemoteProjectOverlap(
  input: DetectRemoteProjectOverlapInput,
): RemoteProjectOverlapResult {
  const localRemote = normalizeGitRemoteUrl(input.localProject.gitRemoteUrl);
  const localName = normalizeProjectName(input.localProject.name);

  let matched: RemoteProjectIdentity | null = null;
  let matchedBy: 'git-remote' | 'project-name' | null = null;

  if (localRemote !== null) {
    const byRemote = input.remoteProjects.find(
      (remote) => normalizeGitRemoteUrl(remote.gitRemoteUrl) === localRemote,
    );
    if (byRemote !== undefined) {
      matched = byRemote;
      matchedBy = 'git-remote';
    }
  }

  if (matched === null && localName !== null) {
    const byName = input.remoteProjects.find(
      (remote) => normalizeProjectName(remote.name) === localName,
    );
    if (byName !== undefined) {
      matched = byName;
      matchedBy = 'project-name';
    }
  }

  if (matched === null || matchedBy === null) {
    return {
      overlapped: false,
      matchedBy: null,
      remoteProject: null,
      serverActive: false,
      bannerMessage: null,
    };
  }

  const serverActive = Boolean(matched.active || (matched.sessionCount ?? 0) > 0);
  const matchReason = matchedBy === 'git-remote' ? '동일 Git 원격 저장소' : '동일 프로젝트명';
  const bannerMessage = serverActive
    ? `집 PC 메인 서버에서 '${matched.name}' 프로젝트가 이미 실행 중입니다(${matchReason}). 이중 실행을 막기 위해 원격 연결 모드로 전환하세요.`
    : `집 PC 메인 서버에 '${matched.name}' 프로젝트가 이미 등록되어 있습니다(${matchReason}). 원격 연결로 이어서 작업하는 것을 권장합니다.`;

  return {
    overlapped: true,
    matchedBy,
    remoteProject: matched,
    serverActive,
    bannerMessage,
  };
}
