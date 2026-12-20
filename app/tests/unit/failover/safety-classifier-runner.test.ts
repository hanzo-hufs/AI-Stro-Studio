/**
 * TASK-277 REQ-3: 경량 AI 안전 분류기 CLI 런너 단위·적대적 테스트.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  buildClassifierInvocation,
  CLASSIFIER_STDOUT_LIMIT_BYTES,
  createCliSafetyClassifierRunner,
  listAvailableClassifierClis,
} from '../../../src/main/failover/safety-classifier-runner';
import type { ClassifierTarget, SafetyClassifierRunRequest } from '../../../src/main/failover/safety-classifier';
import type { SpawnLike, SpawnOptionsLike } from '../../../src/main/protocol/core/process-runner';
import { FakeChild, createFakeSpawn } from '../protocol/core/fake-child';

const PROMPT = '<<<COMMAND_DATA\ncli: claude\nkind: command\n>>>';
const ALLOW_MARKER = '<!-- SAFETY-VERDICT: ALLOW | 안전 조회 -->';

function target(cli: CliId, model = 'Haiku 5.5'): ClassifierTarget {
  return { cli, model };
}

function request(cli: CliId = 'claude', model = 'Haiku 5.5'): SafetyClassifierRunRequest {
  return { target: target(cli, model), prompt: PROMPT, timeoutMs: 8_000 };
}

function installed(names: readonly string[]): (name: string) => string | null {
  const map = new Map(names.map((name) => [name, `C:\\\\cli\\\\${name}`]));
  return (name) => map.get(name) ?? null;
}

describe('REQ-1: CLI별 무도구 단일턴 인자 · stdin 전용 프롬프트', () => {
  it('claude 인자에 --tools "" 가 포함되고 프롬프트는 argv가 아니라 stdin이다', () => {
    const invocation = buildClassifierInvocation(target('claude'), 'C:\\\\claude.exe', PROMPT, 'win32');
    expect(invocation).not.toBeNull();
    expect(invocation!.shell).toBe(false);
    expect(invocation!.stdin).toBe(PROMPT);
    expect(invocation!.args).toContain('--tools');
    expect(invocation!.args[invocation!.args.indexOf('--tools') + 1]).toBe('');
    expect(invocation!.args).toEqual([
      '-p', '--model', 'claude-haiku-5-5', '--output-format', 'text',
      '--max-turns', '1', '--no-session-persistence', '--tools', '',
    ]);
    expect(invocation!.args.join('\0')).not.toContain(PROMPT);
  });

  it('codex 인자에 --sandbox read-only 가 포함되고 프롬프트는 stdin이다', () => {
    const invocation = buildClassifierInvocation(target('codex', 'GPT-6.2 Mini'), 'C:\\\\codex.cmd', PROMPT, 'win32');
    expect(invocation).not.toBeNull();
    expect(invocation!.shell).toBe(false);
    expect(invocation!.stdin).toBe(PROMPT);
    expect(invocation!.args).toContain('--sandbox');
    expect(invocation!.args[invocation!.args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(invocation!.args).toEqual(['exec', '--model', 'gpt-6.2-mini', '--sandbox', 'read-only', '-']);
    expect(invocation!.args.includes(PROMPT)).toBe(false);
  });

  it('agy · grok · deepseek · copilot 은 프로토콜이 대화형 ACP라 인자를 추측하지 않고 null 이다', () => {
    expect(buildClassifierInvocation(target('agy', 'gemini-4-hydrogen'), 'agy.exe', PROMPT, 'win32')).toBeNull();
    expect(buildClassifierInvocation(target('grok', 'grok-4.6'), 'grok.exe', PROMPT, 'win32')).toBeNull();
    expect(buildClassifierInvocation(target('deepseek', 'deepseek-flash'), 'claude.exe', PROMPT, 'win32')).toBeNull();
    expect(buildClassifierInvocation(target('copilot', 'auto'), 'copilot.cmd', PROMPT, 'win32')).toBeNull();
  });

  it('getAvailableClis 는 비대화식 CLI만 설치된 목록으로 돌려준다', () => {
    const resolve = installed(['claude.exe', 'agy.exe', 'codex.cmd', 'grok.exe']);
    expect(listAvailableClassifierClis(resolve)).toEqual(['claude', 'codex']);
    expect(listAvailableClassifierClis(installed(['agy.exe', 'grok.exe']))).toEqual([]);
  });
});

describe('REQ-3: mock spawnProcess 실행 경계', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('정상 SAFETY-VERDICT 한 줄을 돌려주고 프롬프트는 stdin으로만 전달한다', async () => {
    const { spawn, calls, child } = createFakeSpawn();
    const killTree = vi.fn(async () => undefined);
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['claude.exe']),
      platform: 'linux',
      killTree,
      spawnProcess: spawn,
    });

    const pending = runner(request(), new AbortController().signal);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.shell).toBe(false);
    expect(calls[0]!.args.join('\0')).not.toContain(PROMPT);
    expect(child.stdin.writes.join('')).toBe(PROMPT);
    expect(child.stdin.ended).toBe(true);

    child.emitRaw(ALLOW_MARKER);
    child.exit(0);
    await expect(pending).resolves.toBe(ALLOW_MARKER);
    expect(killTree).not.toHaveBeenCalled();
  });

  it('stdout 8 KB 초과 시 즉시 중단하고 killTree 를 호출한다', async () => {
    const { spawn, child } = createFakeSpawn();
    const killTree = vi.fn(async () => undefined);
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['claude.exe']),
      platform: 'linux',
      killTree,
      spawnProcess: spawn,
    });

    const pending = runner(request(), new AbortController().signal);
    child.emitRaw('x'.repeat(CLASSIFIER_STDOUT_LIMIT_BYTES + 1));
    await expect(pending).rejects.toThrow('classifier-stdout-limit');
    expect(killTree).toHaveBeenCalledWith(child.pid);
  });

  it('AbortSignal 중단 시 killTree 를 호출한다', async () => {
    const { spawn, child } = createFakeSpawn();
    const killTree = vi.fn(async () => undefined);
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['codex.cmd']),
      platform: 'linux',
      killTree,
      spawnProcess: spawn,
    });
    const controller = new AbortController();
    const pending = runner(request('codex', 'GPT-6.2 Mini'), controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('classifier-aborted');
    expect(killTree).toHaveBeenCalledWith(child.pid);
  });

  it('실행 파일이 없으면 안전 실패로 던진다', async () => {
    const spawn = vi.fn<SpawnLike>(() => {
      throw new Error('spawn must not run');
    });
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: () => null,
      platform: 'linux',
      spawnProcess: spawn,
    });
    await expect(runner(request(), new AbortController().signal)).rejects.toThrow('classifier-cli-missing');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('VITEST 환경에서 기본 spawn 은 실행하지 않고 빈 문자열을 돌려준다', async () => {
    expect(process.env['VITEST']).toBeTruthy();
    const defaultRunner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['claude.exe']),
      platform: 'linux',
    });
    await expect(defaultRunner(request(), new AbortController().signal)).resolves.toBe('');
  });

  it('커스텀 spawnProcess 는 VITEST 가드 없이 정상 검증된다', async () => {
    const child = new FakeChild();
    const spawn: SpawnLike = () => child;
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['claude.exe']),
      platform: 'linux',
      spawnProcess: spawn,
    });
    const pending = runner(request(), new AbortController().signal);
    child.emitRaw(ALLOW_MARKER);
    child.exit(0);
    await expect(pending).resolves.toBe(ALLOW_MARKER);
  });

  it('지원하지 않는 CLI 대상은 spawn 없이 실패한다', async () => {
    const spawn = vi.fn<SpawnLike>(() => new FakeChild());
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['agy.exe']),
      platform: 'linux',
      spawnProcess: spawn,
    });
    await expect(runner(request('agy', 'gemini-4-hydrogen'), new AbortController().signal)).rejects.toThrow(
      'classifier-unsupported-cli',
    );
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('spawn 옵션 불변식', () => {
  it('항상 shell: false 이고 Windows .cmd 는 cmd.exe /d /c 로만 감싼다', async () => {
    const child = new FakeChild();
    const calls: Array<{ command: string; args: readonly string[]; options: SpawnOptionsLike }> = [];
    const spawn: SpawnLike = (command, args, options) => {
      calls.push({ command, args, options });
      return child;
    };
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['codex.cmd']),
      platform: 'win32',
      comSpec: 'C:\\\\Windows\\\\System32\\\\cmd.exe',
      spawnProcess: spawn,
    });
    const pending = runner(request('codex', 'GPT-6.2 Mini'), new AbortController().signal);
    child.emitRaw(ALLOW_MARKER);
    child.exit(0);
    await pending;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.shell).toBe(false);
    expect(calls[0]!.command).toBe('C:\\\\Windows\\\\System32\\\\cmd.exe');
    expect(calls[0]!.args.slice(0, 3)).toEqual(['/d', '/c', 'C:\\\\cli\\\\codex.cmd']);
    expect(calls[0]!.args).toContain('--sandbox');
    expect(calls[0]!.args).toContain('read-only');
    expect(calls[0]!.args.join('\0')).not.toContain(PROMPT);
  });
});

describe('EventEmitter 자식 호환', () => {
  it('미리 종료된 신호면 spawn 전에 실패한다', async () => {
    const spawn = vi.fn<SpawnLike>(() => new FakeChild());
    const runner = createCliSafetyClassifierRunner({
      resolveExecutable: installed(['claude.exe']),
      platform: 'linux',
      spawnProcess: spawn,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(runner(request(), controller.signal)).rejects.toThrow('classifier-aborted');
    expect(spawn).not.toHaveBeenCalled();
  });
});
