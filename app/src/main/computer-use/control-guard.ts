/**
 * TASK-319 REQ-2 (DEC-335 · DEC-409) · TASK-353: Computer Use 제어 가드.
 *
 * - 1-AI 배타 락: 한 번에 한 세션만 화면을 제어한다. 같은 세션의 재진입은 `lastTool`만 갱신한다.
 * - 작업당 1회 허가: 사용자가 직접 누른 클릭(`user-click`)만 허가를 만든다. 작업 종료·세션 종료·E-STOP이면 락과 허가를 즉시 비운다.
 * - 상태 발행: 상단 `"AI가 화면을 제어 중입니다"` 배너용 `ComputerUseStatePayload`를 변할 때마다 `onStateChange`로 보낸다.
 * - 선택 리스 파일: `leaseFilePath`가 있으면 활성 락·허가를 `control-lease.json`에 원자 기록하고, 해제·E-STOP·dispose 때 삭제한다.
 *
 * E-STOP 상태를 읽지 못하면(예외) E-STOP으로 본다(fail-safe). E-STOP·발행은 주입한다. 리스 파일은 옵션이다.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ComputerUseGrantState, ComputerUseHolder, ComputerUseStatePayload } from '../../../contracts/ipc-channels';
import { LEASE_HELD_MESSAGE, LEASE_NOT_GRANTED_MESSAGE } from './types';

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export type ComputerUseLockResult =
  | { readonly acquired: true; readonly holder: ComputerUseHolder }
  | { readonly acquired: false; readonly reason: 'locked-by-other'; readonly holder: ComputerUseHolder }
  | { readonly acquired: false; readonly reason: 'estop-active' | 'invalid-holder' };

export type ComputerUseGrantResult =
  | { readonly granted: true }
  | { readonly granted: false; readonly reason: 'origin-not-user-click' | 'invalid-grant' | 'estop-active' };

export interface ComputerUseLeasePayload {
  readonly sessionId: string;
  readonly projectId: string;
  readonly cli: string;
  readonly updatedAt: string;
  readonly granted: boolean;
}

export interface ComputerUseControlGuardDeps {
  readonly isEstopActive: () => boolean;
  /** 상태가 바뀔 때마다 한 번 호출한다. 예외는 무시한다. */
  readonly onStateChange?: (state: ComputerUseStatePayload) => void;
  /** 있으면 락·허가 변경을 이 경로의 JSON에 원자 동기화한다. */
  readonly leaseFilePath?: string;
  readonly now?: () => Date;
  /** 테스트 주입. 생략하면 `leaseFilePath`에 동기 원자 쓰기/삭제. */
  readonly persistLease?: (payload: ComputerUseLeasePayload | null) => void;
}

export type ComputerUseGrantOrigin = 'user-click' | 'remote-totp';

export interface ComputerUseControlGuard {
  tryAcquireLock(holder: ComputerUseHolder): ComputerUseLockResult;
  /** `origin`이 `'user-click'` 또는 `'remote-totp'`일 때만 허가한다. 다른 세션의 기존 허가는 대체한다. */
  grantOnce(grant: ComputerUseGrantState, origin: ComputerUseGrantOrigin): ComputerUseGrantResult;
  /** 허가만 회수한다(락은 그대로). `sessionId`를 주면 그 세션의 허가일 때만 회수한다. */
  revokeGrant(sessionId?: string): boolean;
  /** 세션이 끝났을 때: 그 세션의 락과 허가를 비운다. */
  releaseForSession(sessionId: string): void;
  /** 작업(턴)이 끝났을 때: 그 세션의 락과 허가를 비운다. */
  onTurnFinished(sessionId: string): void;
  /** E-STOP이 켜졌을 때: 누구의 락·허가든 모두 비운다. */
  onEstopActivated(): void;
  /** 앱 종료: 락·허가를 비우고 리스 파일을 삭제한다. */
  dispose(): void;
  /** E-STOP 꺼짐 + 그 세션의 유효한 허가 + 다른 세션의 락 없음일 때만 true. */
  canSkipPerToolConfirm(sessionId: string): boolean;
  getState(): ComputerUseStatePayload;
}

export function parseComputerUseLease(raw: string): ComputerUseLeasePayload | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!isObject(value) || !isId(value.sessionId)) return null;
    if (typeof value.projectId !== 'string' || typeof value.cli !== 'string') return null;
    if (typeof value.updatedAt !== 'string' || typeof value.granted !== 'boolean') return null;
    return {
      sessionId: value.sessionId,
      projectId: value.projectId,
      cli: value.cli,
      updatedAt: value.updatedAt,
      granted: value.granted,
    };
  } catch {
    return null;
  }
}

/** 조작 도구 직전 호출. 미허가(ENOENT·granted=false)와 타 세션 점유/손상을 구분해 fail-closed 메시지 반환, 통과면 null. */
export async function computerUseLeaseDenial(
  filePath: string,
  sessionId: string | undefined,
  readLease: (file: string) => Promise<string> = (file) => readFile(file, 'utf8'),
): Promise<string | null> {
  let raw: string;
  try {
    raw = await readLease(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return LEASE_NOT_GRANTED_MESSAGE;
    }
    return LEASE_HELD_MESSAGE;
  }
  const lease = parseComputerUseLease(raw);
  if (lease === null) return LEASE_HELD_MESSAGE;
  if (!isId(sessionId) || lease.sessionId !== sessionId) return LEASE_HELD_MESSAGE;
  if (lease.granted !== true) return LEASE_NOT_GRANTED_MESSAGE;
  return null;
}

export interface WaitForComputerUseLeaseOptions {
  readonly pollMs?: number;
  readonly timeoutMs?: number;
  readonly isEstopActive?: () => boolean | Promise<boolean>;
  readonly readLease?: (file: string) => Promise<string>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const defaultLeaseSleep = (ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/** 조작 도구 직전 대기. 허가 시 null, E-STOP·본인 리스 삭제([지금은 거절])·타 세션 점유·만료 시 즉시 실패 메시지 반환. */
export async function waitForComputerUseLeaseGrant(
  filePath: string,
  sessionId: string | undefined,
  options: WaitForComputerUseLeaseOptions = {},
): Promise<string | null> {
  const pollMs = Math.max(0, options.pollMs ?? 250);
  const timeoutMs = Math.max(0, options.timeoutMs ?? 120_000);
  const readLease = options.readLease ?? ((file: string) => readFile(file, 'utf8'));
  const sleep = options.sleep ?? defaultLeaseSleep;
  const now = options.now ?? (() => Date.now());
  const estopActive = async (): Promise<boolean> => {
    try { return (await options.isEstopActive?.()) === true; } catch { return true; }
  };
  const deadline = now() + timeoutMs;
  let sawOwnPendingLease = false;

  for (;;) {
    if (await estopActive()) return LEASE_NOT_GRANTED_MESSAGE;
    let raw: string | null = null;
    let missing = false;
    try {
      raw = await readLease(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        missing = true;
      } else {
        return LEASE_HELD_MESSAGE;
      }
    }
    if (!missing && raw !== null) {
      const lease = parseComputerUseLease(raw);
      if (lease === null) return LEASE_HELD_MESSAGE;
      if (!isId(sessionId) || lease.sessionId !== sessionId) return LEASE_HELD_MESSAGE;
      if (lease.granted === true) return null;
      sawOwnPendingLease = true;
    } else if (missing && sawOwnPendingLease) {
      return LEASE_NOT_GRANTED_MESSAGE;
    }
    const remaining = deadline - now();
    if (remaining <= 0) return LEASE_NOT_GRANTED_MESSAGE;
    await sleep(Math.min(pollMs, remaining));
  }
}

function persistLeaseFile(filePath: string, payload: ComputerUseLeasePayload | null): void {
  if (payload === null) {
    try { unlinkSync(filePath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return;
  }
  const directory = path.dirname(filePath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.lease-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(payload)}\n`, { flag: 'wx', mode: 0o600 });
    try {
      renameSync(temporary, filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM') throw error;
      unlinkSync(filePath);
      renameSync(temporary, filePath);
    }
  } finally {
    try { unlinkSync(temporary); } catch { /* rename 성공이거나 파일이 없음 */ }
  }
}

/** 테스트·진단용 동기 읽기. 없거나 손상되면 null. */
export function readComputerUseLeaseSync(filePath: string): ComputerUseLeasePayload | null {
  try {
    return parseComputerUseLease(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function createComputerUseControlGuard(deps: ComputerUseControlGuardDeps): ComputerUseControlGuard {
  let holder: ComputerUseHolder | null = null;
  let grant: ComputerUseGrantState | null = null;
  let snapshot: ComputerUseStatePayload = Object.freeze({ active: false, holder: null, grant: null });
  const now = deps.now ?? (() => new Date());

  const estopActive = (): boolean => {
    try { return deps.isEstopActive() === true; } catch { return true; }
  };

  const syncLease = (forceDelete = false): void => {
    const owner = grant ?? holder;
    const payload: ComputerUseLeasePayload | null = forceDelete || owner === null ? null : {
      sessionId: owner.sessionId,
      projectId: owner.projectId,
      cli: owner.cli,
      updatedAt: now().toISOString(),
      granted: grant !== null,
    };
    try {
      if (deps.persistLease !== undefined) deps.persistLease(payload);
      else if (typeof deps.leaseFilePath === 'string' && deps.leaseFilePath !== '') persistLeaseFile(deps.leaseFilePath, payload);
    } catch { /* 리스 파일 실패가 락 결정을 막지 않는다 */ }
  };

  const publish = (): void => {
    snapshot = Object.freeze({ active: holder !== null, holder, grant });
    syncLease();
    try { deps.onStateChange?.(snapshot); } catch { /* 화면 신호 실패가 제어 결정을 막지 않는다 */ }
  };

  const clear = (match: (sessionId: string) => boolean): void => {
    let changed = false;
    if (holder !== null && match(holder.sessionId)) { holder = null; changed = true; }
    if (grant !== null && match(grant.sessionId)) { grant = null; changed = true; }
    if (changed) publish();
  };

  const releaseForSession = (sessionId: string): void => {
    if (isId(sessionId)) clear((id) => id === sessionId);
  };
  const onEstopActivated = (): void => clear(() => true);
  const dispose = (): void => {
    const changed = holder !== null || grant !== null;
    holder = null;
    grant = null;
    if (changed) {
      snapshot = Object.freeze({ active: false, holder: null, grant: null });
      try { deps.onStateChange?.(snapshot); } catch { /* 화면 신호 실패가 제어 결정을 막지 않는다 */ }
    }
    syncLease(true);
  };

  return {
    tryAcquireLock(request) {
      if (!isObject(request) || !isId(request.sessionId)) return { acquired: false, reason: 'invalid-holder' };
      if (estopActive()) return { acquired: false, reason: 'estop-active' };
      if (holder === null) {
        holder = Object.freeze({ ...request });
        publish();
        return { acquired: true, holder };
      }
      if (holder.sessionId !== request.sessionId) return { acquired: false, reason: 'locked-by-other', holder };
      const lastTool = request.lastTool ?? holder.lastTool;
      if (lastTool !== holder.lastTool) {
        holder = Object.freeze({ ...holder, ...(lastTool === undefined ? {} : { lastTool }) });
        publish();
      }
      return { acquired: true, holder };
    },

    grantOnce(request, origin) {
      if (origin !== 'user-click' && origin !== 'remote-totp') return { granted: false, reason: 'origin-not-user-click' };
      if (!isObject(request) || !isId(request.sessionId)) return { granted: false, reason: 'invalid-grant' };
      if (estopActive()) return { granted: false, reason: 'estop-active' };
      grant = Object.freeze({ ...request });
      publish();
      return { granted: true };
    },

    revokeGrant(sessionId) {
      if (grant === null || (sessionId !== undefined && grant.sessionId !== sessionId)) return false;
      grant = null;
      publish();
      return true;
    },

    releaseForSession,
    onTurnFinished: releaseForSession,
    onEstopActivated,
    dispose,

    canSkipPerToolConfirm(sessionId) {
      if (!isId(sessionId)) return false;
      if (estopActive()) { onEstopActivated(); return false; }
      return grant !== null && grant.sessionId === sessionId && (holder === null || holder.sessionId === sessionId);
    },

    getState: () => snapshot,
  };
}
