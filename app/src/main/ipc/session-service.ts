import path from 'node:path';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { IpcEventChannel, IpcEventMap, IpcInvokeMap, IpcSendMap, ModelSwitchStatePayload } from '../../../contracts/ipc-channels';
import type { ReviewNotice } from '../chain-engine';
import type { CreateSessionRequest, SessionEvents, SessionInfo } from '../pty/session-manager';
import { normalizeSelection } from './model-ids';
import { isStrictTerminalReply, isTerminalFocusReport } from './terminal-reply';

/**
 * 세션 IPC 서비스(TASK-019 REQ-1).
 * - session:create: 등록된 프로젝트 폴더만 cwd로 허용 → 표시 모델명을 CLI 모델 ID로 정규화 → PtySessionManager로 스폰.
 * - PTY 이벤트 → session:output · session:state · model:switch-state 푸시.
 * - session:input: 'user'는 그대로, 'terminal-reply'는 엄격 DA/CPR 패턴만 PTY로 보내고 사용자 활동·체이닝 판단에서 뺀다(DEC-33 ②).
 *   단말 응답과 터미널 초점 보고(ESC[I · ESC[O)는 세션 상태(작업 중/입력 대기)도 바꾸지 않는다.
 */

export type SessionManagerLike = {
  create(req: CreateSessionRequest): SessionInfo;
  input(id: string, data: string, source: 'user' | 'automation' | 'terminal'): boolean;
  resize(id: string, cols: number, rows: number): void;
  ack(id: string, seq: number): void;
  kill(id: string): Promise<void>;
  disposeAll(): Promise<void>;
  get(id: string): SessionInfo | undefined;
  list(): SessionInfo[];
  setSessionRef(id: string, sessionRef: string): void;
  switchModel(id: string, to: ModelSelection): Promise<ModelSwitchStatePayload>;
  decideModelSwitch(switchId: string, approve: boolean): Promise<ModelSwitchStatePayload | null>;
};

export interface SessionAdapterLike {
  readonly transcript: { locate(cwd: string, sessionRef: string | null): Promise<string | null> };
  formatTrigger(kind: 'run' | 'review', taskId: string): string;
}

export interface SessionServiceDeps {
  readonly push: <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;
  readonly adapters: ReadonlyMap<CliId, SessionAdapterLike>;
  /** 등록된 프로젝트 폴더면 정규화된 경로, 아니면 null. */
  readonly isAllowedCwd: (cwd: string) => Promise<string | null>;
  /** 대화 기록 파일 수정 시각(ms). 없으면 null. */
  readonly mtimeMs: (filePath: string) => Promise<number | null>;
  readonly now?: () => number;
  /** PTY의 공급자 세션 참조를 찾을 수 있는 시간(기본 20초). */
  readonly locateTimeoutMs?: number;
  /** 사용자가 직접 친 입력만 알린다(terminal-reply 제외). */
  readonly onUserInput?: (sessionId: string) => void;
  readonly audit?: (record: Readonly<Record<string, string | number | boolean | null>>) => void;
  readonly startTimers?: boolean;
}

interface Tracked {
  readonly id: string;
  readonly cli: CliId;
  readonly cwd: string;
  readonly startedAt: number;
  tailPath: string | null;
}

/** 기록 파일 mtime이 세션 시작보다 이만큼 이전이면 다른(이전) 세션의 기록으로 본다. */
const MTIME_SLACK_MS = 2_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function sessionRefFromFile(filePath: string): string | null {
  const matches = path.basename(filePath).match(UUID);
  return matches === null ? null : matches[matches.length - 1]!.toLowerCase();
}

export function createSessionService(deps: SessionServiceDeps) {
  const now = deps.now ?? Date.now;
  const locateTimeoutMs = deps.locateTimeoutMs ?? 20_000;
  const tracked = new Map<string, Tracked>();
  const stats = { userInputs: 0, terminalReplies: 0, droppedReplies: 0 };
  let manager: SessionManagerLike | null = null;
  let ticking = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function requireManager(): SessionManagerLike {
    if (manager === null) throw new Error('세션 관리자가 준비되지 않았습니다.');
    return manager;
  }

  function hasUnlocated(): boolean {
    for (const t of tracked.values()) if (t.tailPath === null) return true;
    return false;
  }

  /** 기록 파일을 아직 찾지 못한 추적 세션이 있을 때만 1초 타이머를 둔다(유휴 깨어남 0회). */
  function syncTimer(): void {
    const wanted = deps.startTimers !== false && manager !== null && hasUnlocated();
    if (wanted && timer === null) {
      timer = setInterval(() => void tickTranscripts(), 1_000);
      timer.unref?.();
    } else if (!wanted && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function untrack(sessionId: string): void {
    tracked.delete(sessionId);
    syncTimer();
  }

  function track(info: SessionInfo): void {
    if (info.sessionRef) return;
    tracked.set(info.id, { id: info.id, cli: info.cli, cwd: info.cwd, startedAt: now(), tailPath: null });
    syncTimer();
  }

  function claimed(filePath: string, except: string): boolean {
    const key = filePath.toLowerCase();
    for (const t of tracked.values()) if (t.id !== except && t.tailPath?.toLowerCase() === key) return true;
    return false;
  }

  async function tickOne(t: Tracked): Promise<void> {
    if (t.tailPath !== null) return;
    if (now() - t.startedAt >= locateTimeoutMs) {
      untrack(t.id);
      return;
    }
    const found = await deps.adapters.get(t.cli)?.transcript.locate(t.cwd, manager?.get(t.id)?.sessionRef ?? null);
    if (!found || claimed(found, t.id)) return;
    const mtime = await deps.mtimeMs(found);
    if (mtime === null || mtime < t.startedAt - MTIME_SLACK_MS || tracked.get(t.id) !== t) return;
    const ref = sessionRefFromFile(found);
    if (ref === null) return;
    manager?.setSessionRef(t.id, ref);
    t.tailPath = found;
    syncTimer();
  }

  async function tickTranscripts(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      for (const t of tracked.values()) await tickOne(t).catch(() => undefined);
    } finally {
      ticking = false;
    }
  }

  const events: Partial<SessionEvents> = {
    onOutput({ sessionId, seq, chunk }) {
      deps.push('session:output', { sessionId, seq, chunk });
    },
    onState({ sessionId, to }) {
      deps.push('session:state', { sessionId, state: to });
      if (to === 'EXITED') untrack(sessionId);
    },
    onModelSwitch(payload) {
      deps.push('model:switch-state', payload);
    },
  };

  async function create(request: IpcInvokeMap['session:create']['request']): Promise<IpcInvokeMap['session:create']['response']> {
    const m = requireManager();
    const cwd = await deps.isAllowedCwd(request.cwd);
    if (cwd === null) throw new Error('등록된 프로젝트 폴더에서만 세션을 시작할 수 있습니다.');
    const selection = normalizeSelection(request.cli, request.selection);
    const info = m.create({ cli: request.cli, role: request.role, cwd, selection, sessionRef: null, allowHighCost: request.allowHighCost === true });
    track(info);
    deps.audit?.({ kind: 'session', at: new Date(now()).toISOString(), action: 'create', sessionId: info.id, cli: info.cli, role: info.role });
    return { sessionId: info.id };
  }

  function input(payload: IpcSendMap['session:input']): void {
    const m = requireManager();
    if (payload.source === 'terminal-reply') {
      // 단말 자동 응답: 엄격 패턴만 쓰고, 사용자 활동·체이닝 판단에는 넣지 않는다.
      if (!isStrictTerminalReply(payload.data)) {
        stats.droppedReplies += 1;
        return;
      }
      if (m.input(payload.sessionId, payload.data, 'terminal')) stats.terminalReplies += 1;
      return;
    }
    // 터미널 초점 보고(ESC[I · ESC[O)는 xterm이 스스로 낸 것이다: CLI에는 전달하되 사용자 입력으로 치지 않는다.
    if (isTerminalFocusReport(payload.data)) {
      if (m.input(payload.sessionId, payload.data, 'terminal')) stats.terminalReplies += 1;
      return;
    }
    if (m.input(payload.sessionId, payload.data, 'user')) {
      stats.userInputs += 1;
      deps.onUserInput?.(payload.sessionId);
    }
  }

  async function kill(sessionId: string): Promise<{ readonly killed: boolean }> {
    const m = requireManager();
    const info = m.get(sessionId);
    if (info === undefined || info.state === 'EXITED') return { killed: false };
    await m.kill(sessionId);
    deps.audit?.({ kind: 'session', at: new Date(now()).toISOString(), action: 'kill', sessionId });
    return { killed: true };
  }

  async function switchRequest(request: IpcInvokeMap['model:switch-request']['request']): Promise<IpcInvokeMap['model:switch-request']['response']> {
    const m = requireManager();
    const info = m.get(request.sessionId);
    if (info === undefined) throw new Error('세션을 찾을 수 없습니다.');
    const to = normalizeSelection(info.cli, request.to);
    if (to === null) throw new Error('전환할 모델을 지정하세요.');
    const state = await m.switchModel(request.sessionId, to);
    deps.audit?.({ kind: 'session', at: new Date(now()).toISOString(), action: 'switch-request', sessionId: request.sessionId, state: state.status });
    return { switchId: state.switchId, highCostUpgrade: state.highCostUpgrade };
  }

  async function switchDecide(payload: IpcSendMap['model:switch-decide']): Promise<void> {
    await requireManager().decideModelSwitch(payload.switchId, payload.approve);
  }

  /** 체이닝 엔진 검토 알림 → 어댑터 트리거 문구만 자동 입력(IDLE_PROMPT 제한은 세션 관리자가 판정). */
  function notifyReview(notice: ReviewNotice): boolean {
    const m = requireManager();
    const info = m.get(notice.sessionId);
    const adapter = info === undefined ? undefined : deps.adapters.get(info.cli);
    if (info === undefined || adapter === undefined) return false;
    return m.input(info.id, `${adapter.formatTrigger('review', notice.taskId)}\r`, 'automation');
  }

  return {
    events,
    bind(m: SessionManagerLike): void {
      manager = m;
      syncTimer();
    },
    create,
    track,
    input,
    resize: (p: IpcSendMap['session:resize']) => requireManager().resize(p.sessionId, p.cols, p.rows),
    ack: (p: IpcSendMap['session:ack']) => requireManager().ack(p.sessionId, p.seq),
    kill,
    switchRequest,
    switchDecide,
    notifyReview,
    tickTranscripts,
    list: (): SessionInfo[] => manager?.list() ?? [],
    stats: () => ({ ...stats }),
    async disposeAll(): Promise<void> {
      tracked.clear();
      syncTimer();
      if (manager !== null) await manager.disposeAll();
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
