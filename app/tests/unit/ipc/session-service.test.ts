import { describe, expect, it, vi } from 'vitest';
import type { ModelSelection } from '../../../contracts/cli-adapter';
import type { ModelSwitchStatePayload } from '../../../contracts/ipc-channels';
import type { CreateSessionRequest, SessionInfo } from '../../../src/main/pty/session-manager';
import { createSessionService, type SessionAdapterLike, type SessionManagerLike } from '../../../src/main/ipc/session-service';

const CWD = 'C:\\work\\proj';
const L1_FILE = 'C:\\home\\.claude\\projects\\C--work-proj\\5f0c1d2e-aaaa-4bbb-8ccc-0123456789ab.jsonl';

function fakeManager() {
  const sessions = new Map<string, SessionInfo>();
  let n = 0;
  const m = {
    create: vi.fn((req: CreateSessionRequest): SessionInfo => {
      const info: SessionInfo = { id: `pty-${++n}`, cli: req.cli, role: req.role, cwd: req.cwd, state: 'STARTING', pid: 100 + n, selection: req.selection, sessionRef: req.sessionRef };
      sessions.set(info.id, info);
      return info;
    }),
    input: vi.fn((_id: string, _data: string, _source: 'user' | 'automation' | 'terminal') => true),
    resize: vi.fn(),
    ack: vi.fn(),
    kill: vi.fn(async (id: string) => {
      const s = sessions.get(id);
      if (s) sessions.set(id, { ...s, state: 'EXITED' });
    }),
    disposeAll: vi.fn(async () => undefined),
    get: (id: string) => sessions.get(id),
    list: () => [...sessions.values()],
    setSessionRef: vi.fn(),
    switchModel: vi.fn(async (id: string, to: ModelSelection): Promise<ModelSwitchStatePayload> => ({
      switchId: `${id}:switch-1`, sessionId: id, from: { model: 'a', effort: null }, to, status: 'awaiting-approval', highCostUpgrade: true, detail: null,
    })),
    decideModelSwitch: vi.fn(async () => null),
  } satisfies SessionManagerLike;
  return m;
}

function setup(overrides: { now?: () => number; fileMtime?: (clock: number) => number } = {}) {
  const pushes: [string, unknown][] = [];
  let clock = 1_000_000;
  const adapters = new Map<string, SessionAdapterLike>([
    ['claude', { transcript: { locate: vi.fn(async () => L1_FILE) }, formatTrigger: (_k, id) => `${id} 보고 확인해` }],
    ['agy', { transcript: { locate: vi.fn(async () => null) }, formatTrigger: (_k, id) => `${id} 보고 확인해` }],
  ]);
  const onUserInput = vi.fn();
  const audit = vi.fn();
  const svc = createSessionService({
    push: (channel, payload) => pushes.push([channel, payload]),
    adapters: adapters as never,
    isAllowedCwd: async (cwd) => (cwd === CWD ? CWD : null),
    mtimeMs: async () => (overrides.fileMtime ? overrides.fileMtime(clock) : clock),
    now: overrides.now ?? (() => clock),
    locateTimeoutMs: 5_000,
    onUserInput,
    audit,
    startTimers: false,
  });
  const manager = fakeManager();
  svc.bind(manager);
  return { svc, manager, pushes, onUserInput, audit, advance: (ms: number) => { clock += ms; } };
}

describe('session:create — cwd 검증 · 모델 ID 정규화 · 스폰', () => {
  it('등록된 프로젝트 폴더가 아니면 PTY를 띄우지 않는다', async () => {
    const { svc, manager } = setup();
    await expect(svc.create({ cli: 'claude', role: 'Head', cwd: 'C:\\Windows', selection: null })).rejects.toThrow();
    expect(manager.create).not.toHaveBeenCalled();
  });

  it('표시 모델명을 CLI 모델 ID로 바꿔 세션 관리자에 넘긴다', async () => {
    const { svc, manager, audit } = setup();
    const r = await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: { model: 'Opus 5.5', effort: 'High' } });
    expect(r).toEqual({ sessionId: 'pty-1' });
    expect(manager.create).toHaveBeenCalledWith({ cli: 'claude', role: 'Head', cwd: CWD, selection: { model: 'claude-opus-5-5', effort: 'high' }, sessionRef: null, allowHighCost: false });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', action: 'create', sessionId: 'pty-1', cli: 'claude', role: 'Head' }));
  });
});

describe('PTY 이벤트 및 공급자 세션 참조', () => {
  it('출력과 상태만 푸시한다', async () => {
    const { svc, pushes } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    const chunk = new TextEncoder().encode('작업 완료 보고');
    svc.events.onOutput?.({ sessionId, seq: 1, chunk });
    svc.events.onState?.({ sessionId, from: 'BUSY', to: 'IDLE_PROMPT', at: '2026-12-11T00:00:00.000Z' });
    expect(pushes).toEqual([
      ['session:output', { sessionId, seq: 1, chunk }],
      ['session:state', { sessionId, state: 'IDLE_PROMPT' }],
    ]);
  });

  it('새 기록이 확인되면 PTY에 공급자 세션 ID를 연결한다', async () => {
    const { svc, manager } = setup();
    const { sessionId } = await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: null });
    await svc.tickTranscripts();
    expect(manager.setSessionRef).toHaveBeenCalledWith(sessionId, '5f0c1d2e-aaaa-4bbb-8ccc-0123456789ab');
  });

  it('세션 시작 전에 존재한 기록은 연결하지 않는다', async () => {
    const { svc, manager } = setup({ fileMtime: clock => clock - 60_000 });
    await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: null });
    await svc.tickTranscripts();
    expect(manager.setSessionRef).not.toHaveBeenCalled();
  });
});

describe('session:input — 사용자 입력과 terminal-reply 분리(DEC-33 ②)', () => {
  it('사용자 입력은 그대로 쓰고 사용자 활동으로 기록한다', async () => {
    const { svc, manager, onUserInput } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    svc.input({ sessionId, data: 'ls\r', source: 'user' });
    expect(manager.input).toHaveBeenCalledWith(sessionId, 'ls\r', 'user');
    expect(onUserInput).toHaveBeenCalledWith(sessionId);
  });

  it('엄격 패턴의 단말 응답만 PTY로 보내고 사용자 활동·체이닝 판단에는 넣지 않는다', async () => {
    const { svc, manager, onUserInput } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    svc.input({ sessionId, data: '\x1b[3;1R', source: 'terminal-reply' });
    // 'terminal': PTY에 쓰기만 하고 세션 상태(작업 중/입력 대기)는 바꾸지 않는 경로(TASK-020).
    expect(manager.input).toHaveBeenCalledWith(sessionId, '\x1b[3;1R', 'terminal');
    svc.input({ sessionId, data: '\x1b[3;1Rrm -rf .\r', source: 'terminal-reply' });
    svc.input({ sessionId, data: 'y\r', source: 'terminal-reply' });
    expect(manager.input).toHaveBeenCalledTimes(1);
    expect(onUserInput).not.toHaveBeenCalled();
    expect(svc.stats()).toEqual({ userInputs: 0, terminalReplies: 1, droppedReplies: 2 });
  });

  it('터미널 초점 보고(ESC[I · ESC[O)는 사용자 입력으로 치지 않는다(TASK-020: 터미널을 누르기만 해도 "작업 중"에 고정되던 버그)', async () => {
    const { svc, manager, onUserInput } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    svc.input({ sessionId, data: '\x1b[I', source: 'user' });
    svc.input({ sessionId, data: '\x1b[O', source: 'user' });
    svc.input({ sessionId, data: '\x1b[O\x1b[I', source: 'user' });
    expect(manager.input.mock.calls).toEqual([
      [sessionId, '\x1b[I', 'terminal'],
      [sessionId, '\x1b[O', 'terminal'],
      [sessionId, '\x1b[O\x1b[I', 'terminal'],
    ]);
    expect(onUserInput).not.toHaveBeenCalled();
    expect(svc.stats()).toEqual({ userInputs: 0, terminalReplies: 3, droppedReplies: 0 });
  });

  it('초점 보고에 다른 글자가 섞이면 평소처럼 사용자 입력이다', async () => {
    const { svc, manager, onUserInput } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    svc.input({ sessionId, data: '\x1b[Iy\r', source: 'user' });
    expect(manager.input).toHaveBeenCalledWith(sessionId, '\x1b[Iy\r', 'user');
    expect(onUserInput).toHaveBeenCalledWith(sessionId);
    // 초점 보고 모양이라도 'terminal-reply'로 오면 엄격 응답 패턴(DA/CPR)이 아니므로 버린다.
    svc.input({ sessionId, data: '\x1b[I', source: 'terminal-reply' });
    expect(manager.input).toHaveBeenCalledTimes(1);
    expect(svc.stats()).toEqual({ userInputs: 1, terminalReplies: 0, droppedReplies: 1 });
  });
});

describe('세션 종료 · 모델 전환 · 검토 알림', () => {
  it('kill은 살아 있는 세션만 종료하고, 없는 세션은 killed:false', async () => {
    const { svc, manager } = setup();
    const { sessionId } = await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    await expect(svc.kill(sessionId)).resolves.toEqual({ killed: true });
    expect(manager.kill).toHaveBeenCalledWith(sessionId);
    await expect(svc.kill(sessionId)).resolves.toEqual({ killed: false });
    await expect(svc.kill('nope')).resolves.toEqual({ killed: false });
  });

  it('전환 요청도 모델 ID를 정규화하고 G-19 여부를 돌려준다', async () => {
    const { svc, manager } = setup();
    const { sessionId } = await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: null });
    await expect(svc.switchRequest({ sessionId, to: { model: 'Opus 5.5', effort: 'xhigh' } })).resolves.toEqual({ switchId: `${sessionId}:switch-1`, highCostUpgrade: true });
    expect(manager.switchModel).toHaveBeenCalledWith(sessionId, { model: 'claude-opus-5-5', effort: 'xhigh' });
    await svc.switchDecide({ switchId: `${sessionId}:switch-1`, approve: false });
    expect(manager.decideModelSwitch).toHaveBeenCalledWith(`${sessionId}:switch-1`, false);
    await expect(svc.switchRequest({ sessionId: 'nope', to: { model: 'Opus 5.5', effort: null } })).rejects.toThrow();
  });

  it('체이닝 검토 알림은 어댑터 트리거 문구만 자동 입력(IDLE 제한은 세션 관리자가 판정)', async () => {
    const { svc, manager } = setup();
    const { sessionId } = await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: null });
    expect(svc.notifyReview({ kind: 'review', projectId: 'p', taskId: 'TASK-001', sessionId, planRev: 1 })).toBe(true);
    expect(manager.input).toHaveBeenCalledWith(sessionId, 'TASK-001 보고 확인해\r', 'automation');
    expect(svc.notifyReview({ kind: 'review', projectId: 'p', taskId: 'TASK-001', sessionId: 'nope', planRev: 1 })).toBe(false);
  });

  it('disposeAll은 모든 PTY 정리를 세션 관리자에 위임한다(고아 프로세스 0)', async () => {
    const { svc, manager } = setup();
    await svc.create({ cli: 'agy', role: 'Body', cwd: CWD, selection: null });
    await svc.disposeAll();
    expect(manager.disposeAll).toHaveBeenCalled();
  });

  it('DEC-34: allowHighCost가 명시된 경우에만 세션 관리자에 true를 전달한다', async () => {
    const { svc, manager } = setup();
    await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: { model: 'Opus 5.5', effort: 'max' }, allowHighCost: true });
    expect(manager.create).toHaveBeenLastCalledWith(expect.objectContaining({ allowHighCost: true }));
    await svc.create({ cli: 'claude', role: 'Head', cwd: CWD, selection: { model: 'Opus 5.5', effort: 'high' } });
    expect(manager.create).toHaveBeenLastCalledWith(expect.objectContaining({ allowHighCost: false }));
  });
});
