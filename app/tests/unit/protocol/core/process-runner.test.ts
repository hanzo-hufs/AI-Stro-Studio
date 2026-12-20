import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProcessRunner,
  createLaunchEnv,
  resolveSpawnTarget,
  type ProcessExit,
  type ProcessRunnerOptions,
} from '../../../../src/main/protocol/core/process-runner';
import { FakeChild, createFakeSpawn, errno } from './fake-child';

function setup(overrides: Partial<ProcessRunnerOptions> = {}, child = new FakeChild()) {
  const fake = createFakeSpawn(child);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exits: ProcessExit[] = [];
  const writeErrors: string[] = [];
  const killed: number[] = [];
  const runner = new ProcessRunner({
    command: 'C:\\tools\\claude.exe',
    args: ['--print'],
    cwd: 'C:\\work',
    env: { Path: 'C:\\Windows' },
    platform: 'win32',
    comSpec: 'C:\\Windows\\System32\\cmd.exe',
    spawn: fake.spawn,
    killTree: async (pid) => {
      killed.push(pid);
    },
    closeGraceMs: 3_000,
    killWaitMs: 2_000,
    onStdout: (chunk) => stdout.push(Buffer.from(chunk).toString('utf8')),
    onStderr: (chunk) => stderr.push(Buffer.from(chunk).toString('utf8')),
    onExit: (exit) => exits.push(exit),
    onWriteError: (code) => writeErrors.push(code),
    ...overrides,
  });
  return { runner, child, calls: fake.calls, stdout, stderr, exits, writeErrors, killed };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('프로세스 실행', () => {
  it('stdin/stdout/stderr를 모두 파이프로, 셸 없이, 창 없이 띄운다', () => {
    const { runner, calls } = setup();
    runner.start();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('C:\\tools\\claude.exe');
    expect(calls[0]?.args).toEqual(['--print']);
    expect(calls[0]?.options).toMatchObject({ cwd: 'C:\\work', stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true });
    expect(calls[0]?.options.env).toEqual({ Path: 'C:\\Windows' });
    expect(runner.running).toBe(true);
    expect(runner.pid).toBe(4242);
  });

  it('.cmd는 cmd.exe /d /c로 감싼다', () => {
    const { runner, calls } = setup({ command: 'C:\\npm\\codex.cmd', args: ['app-server'] });
    runner.start();
    expect(calls[0]?.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(calls[0]?.args).toEqual(['/d', '/c', 'C:\\npm\\codex.cmd', 'app-server']);
  });

  it('.cmd 인자에 cmd 메타문자가 있으면 띄우지 않고 예외를 던진다', () => {
    expect(() => resolveSpawnTarget('C:\\npm\\codex.cmd', ['a&calc'], 'win32', 'cmd.exe')).toThrow();
  });

  it('win32가 아니면 .cmd를 감싸지 않는다', () => {
    expect(resolveSpawnTarget('/usr/bin/tool.cmd', ['x'], 'linux', 'cmd.exe')).toEqual({ command: '/usr/bin/tool.cmd', args: ['x'] });
  });

  it('start()를 두 번 부르면 두 번째는 예외다', () => {
    const { runner } = setup();
    runner.start();
    expect(() => runner.start()).toThrow();
  });

  it('stdout·stderr 청크를 그대로 넘긴다', () => {
    const { runner, child, stdout, stderr } = setup();
    runner.start();
    child.stdout.emit('data', Buffer.from('{"a":1}\n'));
    child.stderr.emit('data', Buffer.from('warn'));
    expect(stdout).toEqual(['{"a":1}\n']);
    expect(stderr).toEqual(['warn']);
  });

  it('spawn이 동기적으로 실패하면 예외 대신 종료로 알린다', () => {
    const { runner, exits } = setup({
      spawn: () => {
        throw errno('ENOENT', 'spawn C:\\tools\\claude.exe ENOENT');
      },
    });
    expect(() => runner.start()).not.toThrow();
    expect(runner.running).toBe(false);
    expect(exits).toHaveLength(1);
    expect(exits[0]?.spawnError).toBe('ENOENT');
  });

  it('error 이벤트(실행 파일 없음)를 종료로 알리고 한 번만 알린다', () => {
    const { runner, child, exits } = setup({}, new FakeChild(null));
    runner.start();
    child.emit('error', errno('ENOENT'));
    child.emit('close', -4058, null);
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({ code: null, spawnError: 'ENOENT', forced: false });
    expect(runner.running).toBe(false);
  });
});

describe('stdin 쓰기', () => {
  it('실행 중이면 쓰고 true를 돌려준다', () => {
    const { runner, child } = setup();
    runner.start();
    expect(runner.write('{"type":"user"}\n')).toBe(true);
    expect(child.stdin.writes).toEqual(['{"type":"user"}\n']);
  });

  it('시작 전과 종료 뒤에는 쓰지 않고 false를 돌려준다', () => {
    const { runner, child } = setup();
    expect(runner.write('early\n')).toBe(false);
    runner.start();
    child.exit(0);
    expect(runner.write('late\n')).toBe(false);
    expect(child.stdin.writes).toEqual([]);
  });

  it.each(['EPIPE', 'EAGAIN', 'EIO'])('stdin error 이벤트 %s가 와도 미처리 예외가 없다', (code) => {
    const { runner, child, writeErrors } = setup();
    runner.start();
    expect(child.stdin.listenerCount('error')).toBeGreaterThan(0);
    expect(() => child.stdin.emit('error', errno(code))).not.toThrow();
    expect(writeErrors).toEqual([code]);
  });

  it('EPIPE 뒤에는 더 쓰지 않는다', () => {
    const { runner, child } = setup();
    runner.start();
    child.stdin.emit('error', errno('EPIPE'));
    expect(runner.write('after\n')).toBe(false);
    expect(child.stdin.writes).toEqual([]);
  });

  it('EAGAIN은 일시 오류라 그 뒤에도 쓸 수 있다', () => {
    const { runner, child } = setup();
    runner.start();
    child.stdin.emit('error', errno('EAGAIN'));
    expect(runner.write('retry\n')).toBe(true);
  });

  it('write가 동기적으로 던져도(ERR_STREAM_DESTROYED) 예외가 새지 않고 false다', () => {
    const { runner, child, writeErrors } = setup();
    runner.start();
    child.stdin.throwOnWrite = errno('ERR_STREAM_DESTROYED');
    expect(runner.write('x\n')).toBe(false);
    expect(writeErrors).toEqual(['ERR_STREAM_DESTROYED']);
    expect(runner.write('y\n')).toBe(false);
  });

  it('write 콜백으로 온 EPIPE도 예외 없이 처리한다', () => {
    const { runner, child, writeErrors } = setup();
    runner.start();
    child.stdin.callbackError = errno('EPIPE');
    expect(() => runner.write('x\n')).not.toThrow();
    expect(writeErrors).toEqual(['EPIPE']);
    expect(runner.write('y\n')).toBe(false);
  });

  it('stdin이 destroyed면 쓰지 않는다', () => {
    const { runner, child } = setup();
    runner.start();
    child.stdin.destroyed = true;
    expect(runner.write('x\n')).toBe(false);
  });
});

describe('종료', () => {
  it('close()는 stdin을 닫고, 프로세스가 스스로 끝나면 killTree를 부르지 않는다', async () => {
    const { runner, child, killed, exits } = setup();
    runner.start();
    const closing = runner.close();
    expect(child.stdin.ended).toBe(true);
    child.exit(0);
    await expect(closing).resolves.toMatchObject({ code: 0, signal: null, forced: false, spawnError: null });
    expect(killed).toEqual([]);
    expect(exits).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('유예 시간 안에 끝나지 않으면 프로세스 트리를 끝낸다', async () => {
    const { runner, child, killed } = setup();
    runner.start();
    const closing = runner.close();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(killed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(killed).toEqual([4242]);
    child.exit(1);
    await expect(closing).resolves.toMatchObject({ code: 1, forced: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('killTree가 실패해도 close()는 끝나고 child.kill()을 마지막으로 시도한다', async () => {
    const { runner, child } = setup({
      killTree: async () => {
        throw new Error('access denied');
      },
    });
    runner.start();
    const closing = runner.close();
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(closing).resolves.toMatchObject({ forced: true, code: null });
    expect(child.killSignals.length).toBe(1);
    expect(runner.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('close()를 여러 번 불러도 stdin은 한 번만 닫고 같은 결과를 준다', async () => {
    const { runner, child, exits } = setup();
    runner.start();
    const first = runner.close();
    const second = runner.close();
    child.exit(0);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(exits).toHaveLength(1);
    await expect(runner.close()).resolves.toEqual(a);
  });

  it('시작하지 않은 채 close()하면 바로 끝난다', async () => {
    const { runner, calls } = setup();
    await expect(runner.close()).resolves.toMatchObject({ code: null, forced: false });
    expect(calls).toEqual([]);
  });

  it('exit만 오고 close가 오지 않아도 잠시 뒤 종료로 확정한다', async () => {
    const { runner, child, exits } = setup();
    runner.start();
    child.emit('exit', 0, null);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(exits).toHaveLength(1);
    expect(exits[0]?.code).toBe(0);
  });

  it('exit 뒤 close 전에 온 stdout도 종료 알림보다 먼저 전달된다', () => {
    const order: string[] = [];
    const { runner, child } = setup({
      onStdout: () => order.push('stdout'),
      onExit: () => order.push('exit'),
    });
    runner.start();
    child.emit('exit', 0, null);
    child.stdout.emit('data', Buffer.from('{"type":"result"}\n'));
    child.emit('close', 0, null);
    expect(order).toEqual(['stdout', 'exit']);
  });

  it('신호로 죽으면 signal을 알린다', () => {
    const { runner, child, exits } = setup();
    runner.start();
    child.exit(null, 'SIGKILL');
    expect(exits[0]).toMatchObject({ code: null, signal: 'SIGKILL' });
  });

  it('처리기가 예외를 던져도 실행기는 멈추지 않는다', () => {
    const { runner, child } = setup({
      onStdout: () => {
        throw new Error('handler failed');
      },
      onExit: () => {
        throw new Error('handler failed');
      },
    });
    runner.start();
    expect(() => child.stdout.emit('data', Buffer.from('x'))).not.toThrow();
    expect(() => child.exit(0)).not.toThrow();
    expect(runner.running).toBe(false);
  });
});

describe('자식 환경 변수', () => {
  it('buildChildEnv 규칙을 그대로 쓴다(ELECTRON_RUN_AS_NODE 제거, LANG·PYTHONIOENCODING, PATH 병합)', () => {
    const env = createLaunchEnv({ Path: 'C:\\A', ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_BASE_URL: 'keep' }, ['C:\\B'], 'win32');
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(env['LANG']).toBe('ko_KR.UTF-8');
    expect(env['PYTHONIOENCODING']).toBe('utf-8');
    expect(env['Path']).toBe('C:\\A;C:\\B');
    expect(env['ANTHROPIC_BASE_URL']).toBe('keep');
  });
});
