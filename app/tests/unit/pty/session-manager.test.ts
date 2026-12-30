import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../../contracts/hub-events';
import type { ModelSwitchStatePayload } from '../../../contracts/ipc-channels';
import { createAdapterRegistry } from '../../../src/main/adapters/index';
import { logPtyWriteError } from '../../../src/main/pty/node-pty-spawn';
import { PtySessionManager, type CreateSessionRequest } from '../../../src/main/pty/session-manager';
import { CWD, makeDeps } from '../adapters/fake-deps';
import { createFakeSpawn, type FakePty } from './fake-pty';

function setup(extra: Partial<ConstructorParameters<typeof PtySessionManager>[0]> = {}, depsOverride = {}) {
  const fake = createFakeSpawn();
  const killTree = vi.fn(async (_pid: number) => {});
  const states: { from: SessionState; to: SessionState }[] = [];
  const outputs: { chunk: Uint8Array; seq: number }[] = [];
  const switches: ModelSwitchStatePayload[] = [];
  const signals: string[] = [];
  const exits: (number | null)[] = [];
  let n = 0;
  const mgr = new PtySessionManager({
    spawn: fake.spawn,
    killTree,
    adapters: createAdapterRegistry(makeDeps(depsOverride)),
    newId: () => `id-${++n}`,
    events: {
      onState: (e) => states.push({ from: e.from, to: e.to }),
      onOutput: (e) => outputs.push({ chunk: e.chunk, seq: e.seq }),
      onModelSwitch: (p) => switches.push(p),
      onSignal: (e) => signals.push(e.kind),
      onExit: (e) => exits.push(e.exitCode),
    },
    ...extra,
  });
  return { mgr, fake, killTree, states, outputs, switches, signals, exits };
}

const req = (o: Partial<CreateSessionRequest> = {}): CreateSessionRequest => ({
  cli: 'claude',
  role: 'Body',
  cwd: CWD,
  selection: { model: 'opus', effort: 'high' },
  sessionRef: 'sess-1',
  ...o,
});

/** 출력 → 3초 무출력 → 입력 대기 프롬프트 확인으로 IDLE_PROMPT까지 보낸다. */
async function toIdle(pty: FakePty): Promise<void> {
  pty.emitData('작업 완료\r\n> ');
  await vi.advanceTimersByTimeAsync(3000);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PTY 종료와 입력 경합', () => {
  it('입력 소켓 오류 처리기는 종료 경합 코드만 흡수하고 다른 오류는 기록한다', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const code of ['EAGAIN', 'EPIPE', 'EIO']) {
        logPtyWriteError(Object.assign(new Error('write ' + code), { code }));
      }
      expect(log).not.toHaveBeenCalled();
      const fatal = Object.assign(new Error('write EBADF'), { code: 'EBADF' });
      logPtyWriteError(fatal);
      expect(log).toHaveBeenCalledWith('PTY 입력 실패', fatal);
    } finally {
      log.mockRestore();
    }
  });

  it('종료 요청 뒤 exit 통지 전에도 단말 보고를 쓰지 않는다', async () => {
    const { mgr, fake } = setup();
    fake.setExitOnKill(false);
    const { id } = mgr.create(req());
    const closing = mgr.kill(id);
    expect(mgr.input(id, '\x1b[I', 'terminal')).toBe(false);
    expect(fake.ptys[0]!.writes).toEqual([]);
    fake.ptys[0]!.emitExit(0);
    await closing;
  });

  it('write 예외 뒤 추가 쓰기를 막고 실제 exit 통지로 한 번만 종료한다', async () => {
    const { mgr, fake, exits } = setup();
    fake.setExitOnKill(false);
    const { id } = mgr.create(req());
    const pty = fake.ptys[0]!;
    const write = vi.spyOn(pty, 'write').mockImplementation(() => {
      throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    });
    expect(mgr.input(id, '\x1b[I', 'terminal')).toBe(false);
    expect(mgr.input(id, 'hello', 'user')).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(pty.killCalls).toBe(1);
    pty.emitExit(7);
    await vi.advanceTimersByTimeAsync(3000);
    expect(exits).toEqual([7]);
    expect(mgr.get(id)?.state).toBe('EXITED');
  });
});

describe('세션 생성', () => {
  it('어댑터 실행 명세대로 useConptyDll:true로 띄우고 STARTING 상태가 된다', () => {
    const { mgr, fake } = setup();
    const info = mgr.create(req());
    const pty = fake.ptys[0];
    expect(pty?.file).toBe('C:\\bin\\claude.exe');
    expect(pty?.args).toEqual(['--model', 'opus', '--effort', 'high']);
    expect(pty?.options).toMatchObject({ useConptyDll: true, name: 'xterm-256color', cols: 120, rows: 32, cwd: CWD });
    expect(pty?.options.env['LANG']).toBe('ko_KR.UTF-8');
    expect(info).toMatchObject({ id: 'id-1', cli: 'claude', state: 'STARTING', pid: pty?.pid, sessionRef: 'sess-1' });
  });

  it('G-19: 처음부터 초고비용 모델·effort로 띄우려면 명시 승인(allowHighCost)이 필요하다', () => {
    const { mgr, fake } = setup();
    expect(() => mgr.create(req({ selection: { model: 'opus', effort: 'xhigh' } }))).toThrowError(
      expect.objectContaining({ code: 'HIGH_COST_APPROVAL_REQUIRED' }) as Error,
    );
    expect(fake.ptys).toHaveLength(0);
    mgr.create(req({ selection: { model: 'opus', effort: 'xhigh' }, allowHighCost: true }));
    expect(fake.ptys).toHaveLength(1);
  });

  it('금지 플래그가 섞이면 프로세스를 띄우지 않고 예외', () => {
    const { mgr, fake } = setup({}, { extraArgs: { claude: ['--dangerously-skip-permissions'] } });
    expect(() => mgr.create(req())).toThrowError(expect.objectContaining({ code: 'FORBIDDEN_ARG' }) as Error);
    expect(fake.ptys).toHaveLength(0);
  });

  it('등록되지 않은 CLI는 거부한다', () => {
    const { mgr } = setup({ adapters: new Map() });
    expect(() => mgr.create(req())).toThrow(/어댑터/);
  });
});

describe('출력 · UTF-8 · 재생', () => {
  it('한글 출력을 UTF-8 바이트로 seq와 함께 내보내고 replay로 다시 준다', () => {
    const { mgr, fake, outputs } = setup();
    const { id } = mgr.create(req());
    fake.ptys[0]?.emitData('AI-Stro 지휘실 한글 테스트');
    expect(outputs).toHaveLength(1);
    expect(outputs[0]?.seq).toBe(1);
    expect(new TextDecoder().decode(outputs[0]?.chunk)).toBe('AI-Stro 지휘실 한글 테스트');
    expect(mgr.replay(id, 0).map((c) => new TextDecoder().decode(c.chunk))).toEqual(['AI-Stro 지휘실 한글 테스트']);
  });
});

describe('리사이즈 디바운스(100ms)', () => {
  it('연속 요청은 마지막 크기만 한 번 적용한다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    mgr.resize(id, 100, 30);
    mgr.resize(id, 90, 28);
    await vi.advanceTimersByTimeAsync(50);
    mgr.resize(id, 80, 24);
    await vi.advanceTimersByTimeAsync(99);
    expect(fake.ptys[0]?.resizes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.ptys[0]?.resizes).toEqual([[80, 24]]);
  });

  it('정수가 아니거나 범위를 벗어난 크기는 RangeError', () => {
    const { mgr } = setup();
    const { id } = mgr.create(req());
    expect(() => mgr.resize(id, 0, 24)).toThrow(RangeError);
    expect(() => mgr.resize(id, 80.5, 24)).toThrow(RangeError);
    expect(() => mgr.resize(id, 80, 10_000)).toThrow(RangeError);
  });

  it('ConPTY가 종료 이벤트보다 먼저 닫히면 크기 조정에서 예외가 새지 않는다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0]!;
    vi.spyOn(pty, 'resize').mockImplementationOnce(() => {
      throw new Error('Cannot resize a pty that has already exited');
    });
    mgr.resize(id, 80, 24);
    await vi.advanceTimersByTimeAsync(100);
    expect(pty.resize).toHaveBeenCalledWith(80, 24);
  });
});

describe('ACK 백프레셔', () => {
  it('미확인 바이트가 상한을 넘으면 PTY를 pause하고, ACK로 하한 이하가 되면 resume', () => {
    const { mgr, fake } = setup({ highWaterBytes: 10, lowWaterBytes: 4 });
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    pty?.emitData('abcdef');
    expect(pty?.paused).toBe(false);
    pty?.emitData('ghijkl');
    expect(pty?.paused).toBe(true);
    mgr.ack(id, 1);
    expect(pty?.paused).toBe(true);
    mgr.ack(id, 2);
    expect(pty?.paused).toBe(false);
  });
});

describe('세션 상태 전이', () => {
  it('출력 → BUSY, 3초 무출력 + 프롬프트 → IDLE_PROMPT, 자동 입력은 IDLE에서만', async () => {
    const { mgr, fake, states } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    pty.emitData('생각 중...');
    expect(mgr.get(id)?.state).toBe('BUSY');
    expect(mgr.input(id, 'TASK-015 진행해\r', 'automation')).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(mgr.get(id)?.state).toBe('BUSY'); // 프롬프트가 안 보이면 유휴로 보지 않는다
    await toIdle(pty);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
    expect(mgr.input(id, 'TASK-015 보고 확인해\r', 'automation')).toBe(true);
    expect(pty.writes).toEqual(['TASK-015 보고 확인해\r']);
    expect(mgr.get(id)?.state).toBe('BUSY');
    expect(states.map((s) => s.to)).toEqual(['BUSY', 'IDLE_PROMPT', 'BUSY']);
  });

  it('승인·선택 메뉴(모델 확인 게이트 등)는 AWAITING_USER_TUI로 막고, 사용자 입력만 받는다', async () => {
    const { mgr, fake, signals } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    pty.emitData('[모델 확인 게이트]\r\n- 대상 작업: TASK-015\r\n> ');
    expect(mgr.get(id)?.state).toBe('AWAITING_USER_TUI');
    expect(signals).toEqual(['userTuiRequired']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mgr.get(id)?.state).toBe('AWAITING_USER_TUI');
    expect(mgr.input(id, '진행\r', 'automation')).toBe(false);
    expect(mgr.input(id, '진행\r', 'user')).toBe(true);
    expect(mgr.get(id)?.state).toBe('BUSY');
  });

  it('단말이 자동으로 내는 보고(초점·DA 응답)는 PTY로만 쓰고 상태·프롬프트 판정을 건드리지 않는다(TASK-020)', async () => {
    const { mgr, fake, states } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    await toIdle(pty);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
    // 터미널에 초점이 들어오고 나가도(ESC[I / ESC[O) 입력 대기 상태가 유지된다.
    expect(mgr.input(id, '\x1b[I', 'terminal')).toBe(true);
    expect(mgr.input(id, '\x1b[O', 'terminal')).toBe(true);
    expect(mgr.input(id, '\x1b[?1;2c', 'terminal')).toBe(true);
    expect(pty.writes).toEqual(['\x1b[I', '\x1b[O', '\x1b[?1;2c']);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
    expect(states.map((s) => s.to)).toEqual(['BUSY', 'IDLE_PROMPT']);
    // 그래서 자동 입력(체이닝)도 계속 허용된다.
    expect(mgr.input(id, 'TASK-020 보고 확인해\r', 'automation')).toBe(true);
  });

  it('출력 직후(유휴 확인 대기 중) 단말 보고가 와도 프롬프트 기록을 지우지 않아 제때 IDLE_PROMPT가 된다(TASK-020)', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    pty.emitData('작업 완료\r\n> ');
    await vi.advanceTimersByTimeAsync(1000);
    expect(mgr.input(id, '\x1b[I', 'terminal')).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
  });

  it('단말 보고도 종료된 세션·빈 값·과대 입력에는 쓰지 않는다(TASK-020)', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    expect(mgr.input(id, '', 'terminal')).toBe(false);
    expect(mgr.input(id, 'x'.repeat(64 * 1024 + 1), 'terminal')).toBe(false);
    pty.emitExit(0);
    expect(mgr.input(id, '\x1b[I', 'terminal')).toBe(false);
    expect(pty.writes).toEqual([]);
  });

  it('사용량 한도·인증 메시지는 신호를 한 번만 낸다', () => {
    const { mgr, fake, signals } = setup();
    mgr.create(req());
    fake.ptys[0]?.emitData('Claude usage limit reached.\r\n');
    fake.ptys[0]?.emitData('more output\r\n');
    expect(signals).toEqual(['quotaOrAuth']);
  });

  it('PAUSED 중에는 자동 입력을 막고, 해제 시 프롬프트가 보이면 IDLE_PROMPT', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    if (!pty) throw new Error('no pty');
    await toIdle(pty);
    mgr.setPaused(id, true);
    expect(mgr.get(id)?.state).toBe('PAUSED');
    expect(mgr.input(id, 'x', 'automation')).toBe(false);
    mgr.setPaused(id, false);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
  });

  it('자동 입력에 제어 문자(Ctrl+C·ESC 등)가 있으면 쓰지 않는다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    await toIdle(fake.ptys[0] as FakePty);
    expect(mgr.input(id, '\x03', 'automation')).toBe(false);
    expect(mgr.input(id, 'a\x1b[2Jb\r', 'automation')).toBe(false);
    expect(mgr.input(id, 'TASK-015 진행해\r', 'automation')).toBe(true);
  });

  it('빈 입력이나 64KiB 초과 입력은 쓰지 않는다', () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    expect(mgr.input(id, '', 'user')).toBe(false);
    expect(mgr.input(id, 'x'.repeat(64 * 1024 + 1), 'user')).toBe(false);
    expect(fake.ptys[0]?.writes).toEqual([]);
  });
});

describe('종료 정리(고아 0건)', () => {
  it('kill(): PTY kill()로 정상 종료되면 taskkill 없이 EXITED', async () => {
    const { mgr, fake, killTree, exits } = setup();
    const { id } = mgr.create(req());
    await mgr.kill(id);
    expect(fake.ptys[0]?.killCalls).toBeGreaterThanOrEqual(1);
    expect(killTree).not.toHaveBeenCalled();
    expect(mgr.get(id)?.state).toBe('EXITED');
    expect(exits).toEqual([0]);
  });

  it('kill(): 유예 시간 안에 종료되지 않으면 taskkill /T /F로 트리를 정리하고 EXITED', async () => {
    const { mgr, fake, killTree } = setup();
    fake.setExitOnKill(false);
    const { id } = mgr.create(req());
    const done = mgr.kill(id);
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(killTree).toHaveBeenCalledWith(fake.ptys[0]?.pid);
    expect(mgr.get(id)?.state).toBe('EXITED');
  });

  it('자식이 스스로 종료하면 kill()로 ConPTY를 명시 해제하고 EXITED, 이후 입력은 거부', () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    fake.ptys[0]?.emitExit(0);
    expect(fake.ptys[0]?.killCalls).toBe(1);
    expect(mgr.get(id)?.state).toBe('EXITED');
    expect(mgr.input(id, 'x', 'user')).toBe(false);
  });

  it('taskkill 실패는 경고 이벤트와 실패 상태로 남기고, 재시도가 성공하면 EXITED', async () => {
    const warnings: string[] = [];
    const killTree = vi.fn(async (_pid: number) => {})
      .mockRejectedValueOnce(new Error('Access is denied'));
    const { mgr, fake } = setup({
      killTree,
      events: { onWarning: (w) => warnings.push(w.code) },
    });
    fake.setExitOnKill(false);
    const { id } = mgr.create(req());
    const failed = mgr.kill(id).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(3000);
    const error = await failed;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('프로세스 트리 정리 실패');
    expect(warnings).toEqual(['KILL_TREE_FAILED']);
    expect(mgr.getTerminationStatus(id)).toEqual({ attempts: 1, failed: true });
    expect(mgr.get(id)?.state).not.toBe('EXITED');

    const retried = mgr.kill(id);
    await vi.advanceTimersByTimeAsync(3000);
    await retried;
    expect(killTree).toHaveBeenCalledTimes(2);
    expect(mgr.getTerminationStatus(id)).toEqual({ attempts: 2, failed: false });
    expect(mgr.get(id)?.state).toBe('EXITED');
  });

  it('보낸 적 없는 큰 seq ACK는 현재 seq까지만 인정한다', () => {
    const { mgr, fake } = setup({ highWaterBytes: 10, lowWaterBytes: 4 });
    const { id } = mgr.create(req());
    const pty = fake.ptys[0];
    pty?.emitData('abcdefghijkl');
    expect(pty?.paused).toBe(true);
    mgr.ack(id, 1_000_000);
    expect(pty?.paused).toBe(false);
    pty?.emitData('abcdefghijkl'); // seq 2: 이전 과다 ACK가 미리 확인 처리하지 않는다
    expect(pty?.paused).toBe(true);
  });

  it('disposeAll은 모든 세션을 종료한다', async () => {
    const { mgr, fake } = setup();
    mgr.create(req());
    mgr.create(req({ cli: 'agy', selection: null }));
    await mgr.disposeAll();
    expect(fake.ptys.every((p) => p.exited)).toBe(true);
    expect(mgr.list().every((s) => s.state === 'EXITED')).toBe(true);
  });
});

describe('자동 모델 전환(switchModel)', () => {
  it('일반 전환: SWITCHING_MODEL → 기존 PTY 종료 → --resume + 새 모델로 재기동', async () => {
    const { mgr, fake, states, switches } = setup();
    const { id } = mgr.create(req());
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    await toIdle(old);
    const result = await mgr.switchModel(id, { model: 'sonnet', effort: 'medium' });
    expect(result).toMatchObject({ sessionId: id, status: 'resumed', highCostUpgrade: false });
    expect(old.exited).toBe(true);
    expect(fake.ptys[1]?.args).toEqual(['--resume', 'sess-1', '--model', 'sonnet', '--effort', 'medium']);
    expect(mgr.get(id)).toMatchObject({ state: 'STARTING', selection: { model: 'sonnet', effort: 'medium' }, pid: fake.ptys[1]?.pid });
    expect(states.slice(-2).map((s) => s.to)).toEqual(['SWITCHING_MODEL', 'STARTING']);
    expect(switches.map((s) => s.status)).toEqual(['restarting', 'resumed']);
  });

  it('codex 전환은 resume 서브커맨드와 -c model_reasoning_effort를 쓴다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req({ cli: 'codex', selection: { model: 'gpt-6-astra', effort: 'medium' }, sessionRef: 'cx-1' }));
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    old.emitData('done\r\n› ');
    await vi.advanceTimersByTimeAsync(3000);
    await mgr.switchModel(id, { model: 'gpt-6-astra', effort: 'high' });
    expect(fake.ptys[1]?.args).toEqual(['/d', '/c', 'C:\\npm\\codex.cmd', 'resume', 'cx-1', '--no-alt-screen', '-m', 'gpt-6-astra', '-c', 'model_reasoning_effort=high']);
  });

  it('G-19: 초고비용 승격은 자동 전환하지 않고 승인 요청만 낸다(프로세스 유지)', async () => {
    const { mgr, fake, switches } = setup();
    const { id } = mgr.create(req());
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    await toIdle(old);
    const result = await mgr.switchModel(id, { model: 'opus', effort: 'xhigh' });
    expect(result).toMatchObject({ status: 'awaiting-approval', highCostUpgrade: true });
    expect(fake.ptys).toHaveLength(1);
    expect(old.killCalls).toBe(0);
    expect(mgr.get(id)?.state).toBe('IDLE_PROMPT');
    expect(switches.map((s) => s.status)).toEqual(['awaiting-approval']);
  });

  it('G-19: 사용자가 거절하면 rejected, 승인하면 그때 전환한다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    await toIdle(old);
    const first = await mgr.switchModel(id, { model: 'claude-fable-5-2', effort: 'high' });
    expect(await mgr.decideModelSwitch(first.switchId, false)).toMatchObject({ status: 'rejected' });
    expect(fake.ptys).toHaveLength(1);
    expect(await mgr.decideModelSwitch(first.switchId, true)).toBeNull(); // 이미 처리됨

    const second = await mgr.switchModel(id, { model: 'opus', effort: 'max' });
    const approved = await mgr.decideModelSwitch(second.switchId, true);
    expect(approved).toMatchObject({ status: 'resumed', highCostUpgrade: true });
    expect(fake.ptys[1]?.args).toEqual(['--resume', 'sess-1', '--model', 'opus', '--effort', 'max']);
  });

  it('전환 중(기존 프로세스 종료 대기) kill()이 오면 새 프로세스를 띄우지 않고 EXITED로 끝난다(고아 방지)', async () => {
    const { mgr, fake, switches } = setup();
    fake.setExitOnKill(false);
    const { id } = mgr.create(req());
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    await toIdle(old);
    const switching = mgr.switchModel(id, { model: 'sonnet', effort: 'low' });
    expect(mgr.get(id)?.state).toBe('SWITCHING_MODEL');
    const killing = mgr.kill(id);
    await vi.advanceTimersByTimeAsync(3000);
    await killing;
    const result = await switching;
    expect(result.status).toBe('failed');
    expect(fake.ptys).toHaveLength(1);
    expect(mgr.get(id)?.state).toBe('EXITED');
    expect(switches.map((s) => s.status)).toEqual(['restarting', 'failed']);
  });

  it('전환 후 새 PTY는 마지막 터미널 크기로 뜬다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    const old = fake.ptys[0];
    if (!old) throw new Error('no pty');
    mgr.resize(id, 90, 40);
    await vi.advanceTimersByTimeAsync(100);
    await toIdle(old);
    await mgr.switchModel(id, { model: 'sonnet', effort: 'low' });
    expect(fake.ptys[1]?.options).toMatchObject({ cols: 90, rows: 40 });
  });

  it('G-19 승인 대기는 세션당 하나만 유지한다(새 요청이 이전 요청을 대체)', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    await toIdle(fake.ptys[0] as FakePty);
    const first = await mgr.switchModel(id, { model: 'opus', effort: 'xhigh' });
    const second = await mgr.switchModel(id, { model: 'opus', effort: 'max' });
    expect(await mgr.decideModelSwitch(first.switchId, true)).toBeNull();
    expect(await mgr.decideModelSwitch(second.switchId, false)).toMatchObject({ status: 'rejected' });
  });

  it('G-19 승인 대기 중 세션이 끝나면 대기 전환은 사라진다', async () => {
    const { mgr, fake } = setup();
    const { id } = mgr.create(req());
    await toIdle(fake.ptys[0] as FakePty);
    const pending = await mgr.switchModel(id, { model: 'opus', effort: 'xhigh' });
    await mgr.kill(id);
    expect(await mgr.decideModelSwitch(pending.switchId, true)).toBeNull();
    expect(fake.ptys).toHaveLength(1);
  });

  it('세션 참조가 없거나 유휴가 아니거나 effort가 잘못되면 failed이며 기존 프로세스를 건드리지 않는다', async () => {
    const { mgr, fake } = setup();
    const a = mgr.create(req({ sessionRef: null }));
    await toIdle(fake.ptys[0] as FakePty);
    expect(await mgr.switchModel(a.id, { model: 'sonnet', effort: 'low' })).toMatchObject({ status: 'failed' });

    const b = mgr.create(req());
    fake.ptys[1]?.emitData('busy');
    expect(await mgr.switchModel(b.id, { model: 'sonnet', effort: 'low' })).toMatchObject({ status: 'failed' });

    mgr.setSessionRef(a.id, 'sess-9');
    expect(await mgr.switchModel(a.id, { model: 'sonnet', effort: 'turbo' })).toMatchObject({ status: 'failed' });
    expect(fake.ptys.every((p) => p.killCalls === 0)).toBe(true);
    expect(fake.ptys).toHaveLength(2);
  });
});
