import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultTreeKiller, type SpawnLike } from '../protocol/core/process-runner';

export interface VoiceBrainstormCompleteRequest {
  mode: 'conversational' | 'organize';
  prompt: string;
}

export interface VoiceBrainstormCompleteResult {
  text: string;
  provider: 'claude' | 'codex';
}

export type VoiceBrainstormCompletion =
  (request: VoiceBrainstormCompleteRequest) => Promise<VoiceBrainstormCompleteResult>;

const errors = {
  400: '음성 브레인스토밍 요청이 올바르지 않습니다.',
  423: '긴급 정지 중에는 음성 브레인스토밍을 실행할 수 없습니다.',
  429: '음성 브레인스토밍이 진행 중입니다. 잠시 후 다시 시도해 주세요.',
  502: '음성 브레인스토밍 응답을 받지 못했습니다.',
} as const;

export class VoiceBrainstormError extends Error {
  constructor(readonly status: keyof typeof errors) {
    super(errors[status]);
  }
}

export function isVoiceBrainstormRequest(value: unknown): value is VoiceBrainstormCompleteRequest {
  if (value === null || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
  const { mode, prompt } = value as Partial<VoiceBrainstormCompleteRequest>;
  return (mode === 'conversational' || mode === 'organize')
    && typeof prompt === 'string' && prompt.length <= 28_000 && prompt.trim().length > 0;
}

const MAX_OUTPUT_BYTES = 64 * 1024;
const CLAUDE_ARGS = [
  '-p', '--no-session-persistence', '--output-format', 'text', '--tools', '',
  '--strict-mcp-config', '--setting-sources', '', '--settings', '{"disableAllHooks":true}',
];
const CODEX_ARGS = [
  'exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config',
  '--disable', 'shell_tool', '--disable', 'plugins', '--disable', 'hooks', '--disable', 'multi_agent_v2',
  '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'forced_login_method="chatgpt"', '-',
];

interface RunnerOptions {
  timeoutMs?: number;
  spawn?: SpawnLike;
  resolveExecutable?: (name: string) => string | null;
  getStopSignal?: () => AbortSignal;
}

function isFile(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function findCodexBinary(shim: string): string | null {
  // npm의 Windows shim과 같은 설치 디렉터리에 있는 네이티브 실행 파일을 사용한다.
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : null;
  if (!arch) return null;
  const root = path.join(path.dirname(shim), 'node_modules', '@openai');
  const vendor = path.join('vendor', `${arch}-pc-windows-msvc`, 'bin', 'codex.exe');
  const platformPackage = `codex-win32-${process.arch}`;
  return [
    path.join(root, 'codex', 'node_modules', '@openai', platformPackage, vendor),
    path.join(root, platformPackage, vendor),
    path.join(root, 'codex', vendor),
  ].find(isFile) ?? null;
}

const spawnProcess: SpawnLike = (file, args, options) =>
  spawn(file, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });

export function createVoiceBrainstormRunner(options: RunnerOptions = {}): VoiceBrainstormCompletion {
  const platform = process.platform;
  const spawnImpl = options.spawn ?? spawnProcess;
  const killTree = createDefaultTreeKiller(platform);
  const timeoutMs = options.timeoutMs ?? 30_000;
  let busy = false;

  function executable(provider: VoiceBrainstormCompleteResult['provider']): string | null {
    const name = platform === 'win32' ? `${provider}.exe` : provider;
    const resolve = options.resolveExecutable ?? ((file: string) => (process.env.PATH ?? '')
      .split(path.delimiter).filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, file)).find(isFile) ?? null);
    const direct = resolve(name);
    if (direct || platform !== 'win32' || provider !== 'codex') return direct;
    const shim = resolve('codex.cmd');
    return shim ? findCodexBinary(shim) : null;
  }

  return async (request) => {
    if (!isVoiceBrainstormRequest(request)) throw new VoiceBrainstormError(400);
    const stopSignal = options.getStopSignal?.();
    if (stopSignal?.aborted) throw new VoiceBrainstormError(423);
    if (busy) throw new VoiceBrainstormError(429);
    busy = true;
    const controller = new AbortController();
    const onStop = () => controller.abort(new VoiceBrainstormError(423));
    stopSignal?.addEventListener('abort', onStop, { once: true });
    const timer = setTimeout(() => controller.abort(new VoiceBrainstormError(502)), timeoutMs);
    const { signal } = controller;
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
        value !== undefined && (!/^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|OPENAI_|CODEX_|CHATGPT_|AWS_|GOOGLE_|AZURE_)/i.test(key)
          || key.toUpperCase() === 'CODEX_HOME'))) as Record<string, string>;
      const cwd = tmpdir();
      for (const provider of ['claude', 'codex'] as const) {
        try {
          signal.throwIfAborted();
          const file = options.spawn && !options.resolveExecutable ? provider : executable(provider);
          if (!file) continue;
          const run = (args: readonly string[], stdin: string) =>
            collect(file, args, stdin, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
              spawnImpl, options.spawn ? undefined : killTree, signal);
          const auth = await run(provider === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'], '');
          if (provider === 'claude') {
            const status = JSON.parse(auth.stdout);
            if (status?.loggedIn !== true || status.authMethod !== 'claude.ai' || status.apiProvider !== 'firstParty') continue;
          } else if (!/^Logged in using ChatGPT\s*$/.test(auth.stdout || auth.stderr)) {
            continue;
          }
          signal.throwIfAborted();
          const result = await run(provider === 'claude' ? CLAUDE_ARGS : CODEX_ARGS, request.prompt);
          signal.throwIfAborted();
          if (result.stdout) return { text: result.stdout, provider };
        } catch {
          signal.throwIfAborted();
        }
      }
      throw new VoiceBrainstormError(502);
    } finally {
      clearTimeout(timer);
      stopSignal?.removeEventListener('abort', onStop);
      busy = false;
    }
  };
}

function collect(
  file: string,
  args: readonly string[],
  stdin: string,
  options: Parameters<SpawnLike>[2],
  spawnImpl: SpawnLike,
  killTree: ReturnType<typeof createDefaultTreeKiller> | undefined,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, args, options);
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    const settle = () => {
      if (settled) return false;
      settled = true;
      signal.removeEventListener('abort', stop);
      return true;
    };
    const stop = () => {
      if (!settle()) return;
      void (async () => {
        try {
          if (killTree && child.pid !== undefined) await killTree(child.pid);
          else child.kill('SIGKILL');
        } catch {
          try { child.kill('SIGKILL'); } catch { /* 이미 종료됨 */ }
        } finally {
          reject(new VoiceBrainstormError(502));
        }
      })();
    };

    child.on('error', () => {
      if (child.pid !== undefined) stop();
      else if (settle()) reject(new VoiceBrainstormError(502));
    });
    child.on('close', (code: number | null) => {
      if (!settle()) return;
      if (code !== 0) reject(new VoiceBrainstormError(502));
      else resolve({
        stdout: Buffer.concat(stdout).toString('utf8').trim(),
        stderr: Buffer.concat(stderr).toString('utf8').trim(),
      });
    });
    child.stdout?.on('data', (chunk) => {
      if (settled) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_OUTPUT_BYTES) stop();
      else stdout.push(Buffer.from(chunk));
    });
    child.stderr?.on('data', (chunk) => {
      if (settled || stderrBytes >= MAX_OUTPUT_BYTES) return;
      stderr.push(Buffer.from(chunk.subarray(0, MAX_OUTPUT_BYTES - stderrBytes)));
      stderrBytes += chunk.byteLength;
    });
    child.stdout?.on('error', stop);
    child.stderr?.on('error', stop);
    child.stdin?.on('error', stop);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) {
      stop();
      return;
    }
    try {
      if (stdin) child.stdin?.write(stdin);
      child.stdin?.end();
    } catch {
      stop();
    }
  });
}
