/**
 * TASK-277 (DEC-463): 2단계 경량 AI 안전 분류기 CLI 런너.
 *
 * `safety-classifier.ts`의 `SafetyClassifierRunner`를 설치된 공식 CLI에 연결한다.
 * 도구 0개 · 비대화식 1회 호출 · `shell: false` · 프롬프트는 stdin 전용 · 출력 8 KB 상한.
 *
 * 프로토콜(`app/src/main/protocol/**`)에 확인된 비대화식 무도구 경로만 쓴다.
 * agy/grok/copilot은 ACP 대화형(`acp` / `agent stdio` / `--acp --stdio`)뿐이라 `null` → 다음 후보.
 * deepseek는 Claude 세션 드라이버 + 격리 환경이라 1회 print 경로가 불확실하므로 `null`.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import os from 'node:os';
import type { CliId } from '../../../contracts/cli-adapter';
import { GROK_EXECUTABLE_NAMES } from '../chat/driver-factory';
import { toCliModelId } from '../ipc/model-ids';
import { buildChildEnv } from '../pty/env';
import { filterDriverEnvForCli } from '../protocol/core/api-token-env';
import {
  resolveSpawnTarget,
  type ChildLike,
  type ProcessTreeKiller,
  type SpawnLike,
  type SpawnOptionsLike,
} from '../protocol/core/process-runner';
import type { ClassifierTarget, SafetyClassifierRunner, SafetyClassifierRunRequest } from './safety-classifier';

export const CLASSIFIER_STDOUT_LIMIT_BYTES = 8 * 1024;

/** 프로토콜에 비대화식·무도구 1회 호출이 확인된 CLI만. 우선순위는 `selectClassifierTarget`이 정한다. */
export const CLASSIFIER_NONINTERACTIVE_CLIS: readonly CliId[] = ['claude', 'codex'];

const CLI_EXECUTABLE_CANDIDATES: Readonly<Record<CliId, readonly string[]>> = {
  claude: ['claude.exe', 'claude'],
  codex: ['codex.cmd', 'codex'],
  agy: ['agy.exe', 'agy'],
  copilot: ['copilot.cmd', 'copilot.exe', 'copilot'],
  grok: [...GROK_EXECUTABLE_NAMES, 'grok'],
  deepseek: ['claude.exe', 'claude'],
};

export interface ClassifierInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin: string;
  readonly shell: false;
}

export interface CliSafetyClassifierRunnerDeps {
  readonly resolveExecutable: (name: string) => string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly killTree?: ProcessTreeKiller;
  readonly comSpec?: string;
  readonly spawnProcess?: SpawnLike;
  readonly cwd?: string;
}

const defaultSpawn: SpawnLike = (command, args, options) =>
  nodeSpawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

function isTestRuntime(): boolean {
  const vitest = process.env['VITEST'];
  if (vitest !== undefined && vitest !== '') return true;
  return process.env['NODE_ENV'] === 'test';
}

export function resolveClassifierExecutable(
  cli: CliId,
  resolveExecutable: (name: string) => string | null,
): string | null {
  for (const name of CLI_EXECUTABLE_CANDIDATES[cli]) {
    const found = resolveExecutable(name);
    if (found !== null && found !== '') return found;
  }
  return null;
}

/**
 * 설치된 CLI 중 비대화식 1회 호출이 가능한 것만 돌려준다.
 * `selectClassifierTarget`이 agy 등 ACP 전용 CLI를 집어 fail-closed 하는 일을 막는다.
 */
export function listAvailableClassifierClis(
  resolveExecutable: (name: string) => string | null,
): CliId[] {
  const available: CliId[] = [];
  for (const cli of CLASSIFIER_NONINTERACTIVE_CLIS) {
    if (resolveClassifierExecutable(cli, resolveExecutable) !== null) available.push(cli);
  }
  return available;
}

/**
 * CLI별 무도구·단일턴 인자. 프롬프트는 argv에 넣지 않고 `stdin`으로만 전달한다.
 * 프로토콜에 1회 호출 근거가 없으면 `null`(다음 후보 / fail-safe escalate).
 */
export function buildClassifierInvocation(
  target: ClassifierTarget,
  executable: string,
  prompt: string,
  _platform: NodeJS.Platform,
): ClassifierInvocation | null {
  const modelId = toCliModelId(target.cli, target.model);
  if (modelId === null) return null;

  switch (target.cli) {
    case 'claude':
      return {
        command: executable,
        args: ['-p', '--model', modelId, '--output-format', 'text', '--max-turns', '1', '--no-session-persistence', '--tools', ''],
        stdin: prompt,
        shell: false,
      };
    case 'codex':
      return {
        command: executable,
        args: ['exec', '--model', modelId, '--sandbox', 'read-only', '-'],
        stdin: prompt,
        shell: false,
      };
    case 'agy':
    case 'grok':
    case 'deepseek':
    case 'copilot':
      return null;
  }
}

export function createCliSafetyClassifierRunner(deps: CliSafetyClassifierRunnerDeps): SafetyClassifierRunner {
  const platform = deps.platform ?? process.platform;
  const spawnImpl = deps.spawnProcess;
  const allowSpawn = spawnImpl !== undefined || !isTestRuntime();
  const spawn = spawnImpl ?? defaultSpawn;

  return async (request: SafetyClassifierRunRequest, signal: AbortSignal): Promise<string> => {
    if (!allowSpawn) return '';
    if (signal.aborted) throw new Error('classifier-aborted');

    const executable = resolveClassifierExecutable(request.target.cli, deps.resolveExecutable);
    if (executable === null) throw new Error('classifier-cli-missing');

    const invocation = buildClassifierInvocation(request.target, executable, request.prompt, platform);
    if (invocation === null) throw new Error('classifier-unsupported-cli');

    const comSpec = deps.comSpec ?? deps.env?.['ComSpec'] ?? deps.env?.['COMSPEC'] ?? 'cmd.exe';
    const wrapped = resolveSpawnTarget(invocation.command, invocation.args, platform, comSpec);
    const filteredEnv = filterDriverEnvForCli(request.target.cli, deps.env ?? process.env, false);
    const env = buildChildEnv(filteredEnv, [], platform);
    const cwd = deps.cwd ?? os.tmpdir();
    const options: SpawnOptionsLike = {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    };

    let child: ChildLike;
    try {
      child = spawn(wrapped.command, wrapped.args, options);
    } catch {
      throw new Error('classifier-spawn-failed');
    }

    return await collectClassifierOutput({
      child,
      stdin: invocation.stdin,
      signal,
      killTree: deps.killTree,
      timeoutMs: request.timeoutMs,
    });
  };
}

function collectClassifierOutput(input: {
  readonly child: ChildLike;
  readonly stdin: string;
  readonly signal: AbortSignal;
  readonly killTree?: ProcessTreeKiller;
  readonly timeoutMs: number;
}): Promise<string> {
  const { child, stdin, signal } = input;
  const chunks: Buffer[] = [];
  let bytes = 0;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return new Promise<string>((resolve, reject) => {
    const finish = (error: Error | null, output = '') => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (error !== null) {
        void stopChild().finally(() => reject(error));
        return;
      }
      resolve(output);
    };

    const onAbort = () => finish(new Error('classifier-aborted'));

    async function stopChild(): Promise<void> {
      const pid = child.pid;
      if (pid !== undefined && input.killTree !== undefined) {
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<void>(resolveKill => {
            killTimer = setTimeout(resolveKill, 2_000);
            killTimer.unref?.();
          });
          await Promise.race([
            Promise.resolve().then(() => input.killTree!(pid)),
            timeout,
          ]);
        } catch {
          // 이미 종료된 프로세스. 로그에 프롬프트/비밀을 남기지 않는다.
        } finally {
          if (killTimer !== undefined) clearTimeout(killTimer);
        }
      }
      try {
        child.kill();
      } catch {
        // 이미 종료됨.
      }
    }

    if (signal.aborted) {
      finish(new Error('classifier-aborted'));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    const timeoutMs = input.timeoutMs;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => finish(new Error('classifier-timeout')), timeoutMs);
      timer.unref?.();
    }

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      bytes += buf.length;
      if (bytes > CLASSIFIER_STDOUT_LIMIT_BYTES) {
        finish(new Error('classifier-stdout-limit'));
        return;
      }
      chunks.push(buf);
    });
    // stderr 본문은 프롬프트·비밀이 섞일 수 있어 로그에 남기지 않는다.
    child.stderr?.on('data', () => undefined);
    child.stdout?.on('error', () => undefined);
    child.stderr?.on('error', () => undefined);
    child.stdin?.on('error', () => undefined);
    child.on('error', () => finish(new Error('classifier-spawn-error')));
    child.on('close', () => {
      finish(null, Buffer.concat(chunks).toString('utf8'));
    });
    child.on('exit', () => {
      // stdout 잔여 플러시를 위해 `close`를 기다린다. `close`가 없으면 아래 타이머가 확정한다.
    });

    try {
      child.stdin?.write(stdin);
      child.stdin?.end();
    } catch {
      finish(new Error('classifier-stdin-error'));
    }
  });
}
