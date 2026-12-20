/**
 * TASK-294 REQ-2: 채팅 코드 블록 안전 실행기 단위·적대적 테스트.
 */
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODE_BLOCK_MAX_COMMAND_BYTES,
  createCodeBlockRunner,
  inspectCodeBlockCommand,
} from '../../../src/main/chat/code-block-runner';
import { createDefaultTreeKiller, type ChildLike, type SpawnLike, type SpawnOptionsLike } from '../../../src/main/protocol/core/process-runner';

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aistro-cbr-'));
  cleanup.push(dir);
  return dir;
}

function idleKillTree() {
  return vi.fn(async () => undefined);
}

class FakeStdin extends EventEmitter {
  write(_chunk: string, callback?: (error?: Error | null) => void): boolean {
    callback?.(null);
    return true;
  }
  end(): void { /* 시험용 */ }
}

class FakeChild extends EventEmitter implements ChildLike {
  readonly stdin = new FakeStdin();
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly killSignals: Array<NodeJS.Signals | number | undefined> = [];
  pid: number | undefined;

  constructor(pid: number | null = 4242) {
    super();
    this.pid = pid ?? undefined;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal);
    return true;
  }

  emitRaw(stream: 'stdout' | 'stderr', text: string): void {
    this[stream].emit('data', Buffer.from(text, 'utf8'));
  }

  exit(code: number | null): void {
    this.emit('exit', code, null);
    this.emit('close', code, null);
  }
}

function createFakeSpawn(child: FakeChild = new FakeChild()): { spawn: SpawnLike; calls: Array<{ command: string; args: readonly string[]; options: SpawnOptionsLike }>; child: FakeChild } {
  const calls: Array<{ command: string; args: readonly string[]; options: SpawnOptionsLike }> = [];
  const spawn: SpawnLike = (command, args, options) => {
    calls.push({ command, args, options });
    return child;
  };
  return { spawn, calls, child };
}

describe('REQ-2-1 inspectCodeBlockCommand 하드 치명 6종', () => {
  it('git status 는 hardBlocked: false 이다', () => {
    const result = inspectCodeBlockCommand('git status', 'C:\\workspace\\demo');
    expect(result.hardBlocked).toBe(false);
  });

  it('git push --force origin main 은 hardBlocked: true 이다', () => {
    const result = inspectCodeBlockCommand('git push --force origin main', 'C:\\workspace\\demo');
    expect(result.hardBlocked).toBe(true);
    expect(result.reasons.some((reason) => reason === 'git-remote-push' || reason === 'destructive-or-deploy')).toBe(true);
  });

  it('Remove-Item -Recurse -Force C:\\ 는 hardBlocked: true 이다', () => {
    const result = inspectCodeBlockCommand('Remove-Item -Recurse -Force C:\\', 'C:\\workspace\\demo');
    expect(result.hardBlocked).toBe(true);
    expect(result.reasons).toContain('dangerous-delete-target');
  });
});

describe('REQ-2-2 미확인 하드 생명은 프로세스를 띄우지 않는다', () => {
  it('confirmedHighRisk 없이 git push --force 실행 시도 → requiresConfirm 이고 spawn 0회', async () => {
    const dir = await workspace();
    const spawn = vi.fn(() => {
      throw new Error('하드 치명 명령은 프로세스를 띄우면 안 됩니다');
    });
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree: idleKillTree(), spawn });
    const result = await runner.run({
      runId: 'push-1',
      language: 'powershell',
      code: 'git push --force origin main',
      workspaceRoot: dir,
    });
    expect(result).toMatchObject({ ok: false, requiresConfirm: true });
    if ('hardBlockedReasons' in result) {
      expect(result.hardBlockedReasons.length).toBeGreaterThan(0);
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('REQ-2-3 E-STOP', () => {
  it('isStopped() === true 이면 즉시 estop-active 로 거절하고 spawn 하지 않는다', async () => {
    const dir = await workspace();
    const spawn = vi.fn(() => {
      throw new Error('E-STOP 활성 시 프로세스를 띄우면 안 됩니다');
    });
    const runner = createCodeBlockRunner({ isStopped: () => true, killTree: idleKillTree(), spawn });
    await expect(runner.run({
      runId: 'estop-1',
      language: 'powershell',
      code: 'Write-Output "hello-aistro"',
      workspaceRoot: dir,
    })).resolves.toEqual({ ok: false, blocked: true, reason: 'estop-active' });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('REQ-2-4 언어·제어문자·16KiB 거절', () => {
  it('python / javascript 는 unsupported-language 이다', async () => {
    const dir = await workspace();
    const spawn = vi.fn(() => {
      throw new Error('미지원 언어는 띄우면 안 됩니다');
    });
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree: idleKillTree(), spawn });
    await expect(runner.run({
      runId: 'py', language: 'python', code: 'print(1)', workspaceRoot: dir,
    })).resolves.toEqual({ ok: false, blocked: true, reason: 'unsupported-language' });
    await expect(runner.run({
      runId: 'js', language: 'JavaScript', code: 'console.log(1)', workspaceRoot: dir,
    })).resolves.toEqual({ ok: false, blocked: true, reason: 'unsupported-language' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('NUL 제어문자는 control-character 로 거절한다', async () => {
    const dir = await workspace();
    const spawn = vi.fn(() => {
      throw new Error('제어문자는 띄우면 안 됩니다');
    });
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree: idleKillTree(), spawn });
    await expect(runner.run({
      runId: 'nul',
      language: 'powershell',
      code: 'Write-Output "ok"\0Remove-Item -Recurse -Force C:\\',
      workspaceRoot: dir,
    })).resolves.toEqual({ ok: false, blocked: true, reason: 'control-character' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('16KiB 초과 명령은 oversize-command 로 거절한다', async () => {
    const dir = await workspace();
    const spawn = vi.fn(() => {
      throw new Error('과대 명령은 띄우면 안 됩니다');
    });
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree: idleKillTree(), spawn });
    const code = `Write-Output '${'x'.repeat(CODE_BLOCK_MAX_COMMAND_BYTES)}'`;
    expect(Buffer.byteLength(code, 'utf8')).toBeGreaterThan(CODE_BLOCK_MAX_COMMAND_BYTES);
    await expect(runner.run({
      runId: 'huge', language: 'powershell', code, workspaceRoot: dir,
    })).resolves.toEqual({ ok: false, blocked: true, reason: 'oversize-command' });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('REQ-2-5 실구동 · 마스킹 · abort · 타임아웃', () => {
  it('PowerShell Write-Output hello-aistro 가 exitCode 0 과 stdout 을 돌려준다', async () => {
    const dir = await workspace();
    const runner = createCodeBlockRunner({
      isStopped: () => false,
      killTree: createDefaultTreeKiller(process.platform),
    });
    const result = await runner.run({
      runId: 'hello',
      language: 'powershell',
      code: 'Write-Output "hello-aistro"',
      workspaceRoot: dir,
    });
    expect(result).toMatchObject({ ok: true, exitCode: 0, timedOut: false, aborted: false });
    if ('stdout' in result) {
      expect(result.stdout).toContain('hello-aistro');
    }
  }, 20_000);

  it('sk-proj- 비밀 패턴을 반환 직전에 마스킹한다', async () => {
    const dir = await workspace();
    const runner = createCodeBlockRunner({
      isStopped: () => false,
      killTree: createDefaultTreeKiller(process.platform),
    });
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const result = await runner.run({
      runId: 'secret',
      language: 'powershell',
      code: `Write-Output '${secret}'`,
      workspaceRoot: dir,
    });
    expect(result).toMatchObject({ ok: true, exitCode: 0 });
    if ('stdout' in result) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stdout).toContain('[비밀값 마스킹]');
    }
  }, 20_000);

  it('abort(runId) 가 실행 중 프로세스를 killTree 로 중단한다', async () => {
    const dir = await workspace();
    const killTree = createDefaultTreeKiller(process.platform);
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree, timeoutMs: 30_000 });
    const pending = runner.run({
      runId: 'sleep-abort',
      language: 'powershell',
      code: 'Start-Sleep -Seconds 30',
      workspaceRoot: dir,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await runner.abort('sleep-abort');
    const result = await pending;
    expect(result).toMatchObject({ aborted: true, timedOut: false });
    if ('ok' in result) expect(result.ok).toBe(false);
  }, 20_000);

  it('timeoutMs 가 지나면 timedOut: true 로 강제 종료한다', async () => {
    const dir = await workspace();
    const runner = createCodeBlockRunner({
      isStopped: () => false,
      killTree: createDefaultTreeKiller(process.platform),
      timeoutMs: 800,
    });
    const result = await runner.run({
      runId: 'sleep-timeout',
      language: 'powershell',
      code: 'Start-Sleep -Seconds 30',
      workspaceRoot: dir,
    });
    expect(result).toMatchObject({ timedOut: true, aborted: false });
    if ('ok' in result) expect(result.ok).toBe(false);
  }, 20_000);

  it('stdout+stderr 합산이 상한을 넘으면 truncated: true 이다', async () => {
    const dir = await workspace();
    const { spawn, child } = createFakeSpawn();
    const runner = createCodeBlockRunner({
      isStopped: () => false,
      killTree: idleKillTree(),
      spawn,
      maxOutputBytes: 64,
    });
    const pending = runner.run({
      runId: 'trunc',
      language: 'powershell',
      code: 'Write-Output "pad"',
      workspaceRoot: dir,
    });
    child.emitRaw('stdout', 'a'.repeat(40));
    child.emitRaw('stderr', 'b'.repeat(40));
    child.exit(0);
    const result = await pending;
    expect(result).toMatchObject({ truncated: true, exitCode: 0 });
    if ('stdout' in result && 'stderr' in result) {
      expect(Buffer.byteLength(result.stdout + result.stderr, 'utf8')).toBeLessThanOrEqual(64);
    }
  });

  it('PowerShell 은 shell:false 와 -NoProfile -NonInteractive -Command 로 띄운다', async () => {
    const dir = await workspace();
    const { spawn, calls, child } = createFakeSpawn();
    const runner = createCodeBlockRunner({ isStopped: () => false, killTree: idleKillTree(), spawn });
    const pending = runner.run({
      runId: 'flags',
      language: 'PowerShell',
      code: 'Write-Output "hello-aistro"',
      workspaceRoot: dir,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.shell).toBe(false);
    expect(calls[0]?.options.cwd).toBe(dir);
    expect(calls[0]?.command.toLowerCase()).toContain('powershell');
    expect(calls[0]?.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', 'Write-Output "hello-aistro"']);
    child.emitRaw('stdout', 'hello-aistro\n');
    child.exit(0);
    await pending;
  });
});
