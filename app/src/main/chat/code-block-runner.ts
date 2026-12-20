/**
 * TASK-294 (DEC-466): 채팅 코드 블록 `▶ 실행` 안전 셸 엔진.
 *
 * 사용자가 버튼을 직접 누른 뒤에만 프로젝트 `cwd`에서 언어 공식 실행 파일을 `shell: false`로 띄운다.
 * IPC 배선은 Set-UP 피드백 확정 후 계약 개정에 묶는다. 이 모듈은 순수 백엔드 코어다.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isCodeBlockHardBlockedReasons } from '../failover/approval-triage';
import { commandHasHighRiskGate, evaluateProactiveApproval } from '../failover/proactive-policy';
import type { ChildLike, ProcessTreeKiller, SpawnLike, SpawnOptionsLike } from '../protocol/core/process-runner';
import { buildChildEnv } from '../pty/env';
import { redactSecrets } from '../shutdown/mask';

/** TASK-379 (SEC-106): 코드 블록 자식에서 대소문자 무시로 제거할 민감 키. `ELECTRON_RUN_AS_NODE`는 `buildChildEnv`가 이미 뺀다. */
export const CODE_BLOCK_STRIP_ENV_KEYS: readonly string[] = [
  'ELECTRON_RUN_AS_NODE',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN', 'AISTRO_UPDATE_TOKEN',
  'GITHUB_TOKEN', 'GH_TOKEN', 'COPILOT_GITHUB_TOKEN',
  'AISTRO_GROK_BRIDGE_TOKEN', 'AISTRO_GROK_BRIDGE_URL',
  'DISCORD_BOT_TOKEN',
];

export const CODE_BLOCK_TIMEOUT_MS = 30_000;
export const CODE_BLOCK_MAX_OUTPUT_BYTES = 65_536;
export const CODE_BLOCK_MAX_COMMAND_BYTES = 16 * 1024;

export const SUPPORTED_CODE_BLOCK_LANGUAGES: ReadonlySet<string> = new Set([
  'powershell', 'ps1', 'pwsh', 'bash', 'sh', 'cmd', 'bat',
]);

const POWERSHELL_FAMILY = new Set(['powershell', 'ps1', 'pwsh']);
const CMD_FAMILY = new Set(['cmd', 'bat']);
const BASH_FAMILY = new Set(['bash', 'sh']);

export type CodeBlockBlockReason =
  | 'unsupported-language'
  | 'estop-active'
  | 'cwd-invalid'
  | 'control-character'
  | 'oversize-command'
  | 'spawn-failed'
  | 'run-in-progress';

export interface CodeBlockInspectResult {
  readonly hardBlocked: boolean;
  readonly reasons: readonly string[];
}

export interface CodeBlockRunInput {
  readonly runId: string;
  readonly language: string;
  readonly code: string;
  readonly workspaceRoot: string;
  readonly confirmedHighRisk?: boolean;
}

export type CodeBlockRunResult =
  | { readonly ok: false; readonly blocked: true; readonly reason: CodeBlockBlockReason }
  | { readonly ok: false; readonly requiresConfirm: true; readonly hardBlockedReasons: readonly string[] }
  | {
      readonly ok: boolean;
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
      readonly timedOut: boolean;
      readonly aborted: boolean;
    };

export interface CodeBlockRunnerDeps {
  readonly isStopped: () => boolean;
  readonly killTree: ProcessTreeKiller;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** 시험 주입. 생략 시 `shell: false` 실 프로세스. */
  readonly spawn?: SpawnLike;
  readonly platform?: NodeJS.Platform;
}

export interface CodeBlockRunner {
  run(input: CodeBlockRunInput): Promise<CodeBlockRunResult>;
  abort(runId: string): Promise<void>;
  abortAll(): Promise<void>;
}

interface ActiveRun {
  readonly child: ChildLike;
  aborting: boolean;
}

const defaultSpawn: SpawnLike = (command, args, options) =>
  nodeSpawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase();
}

function existingAbsoluteDir(workspaceRoot: string): boolean {
  if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') return false;
  if (!path.isAbsolute(workspaceRoot)) return false;
  try {
    return fs.statSync(workspaceRoot).isDirectory();
  } catch {
    return false;
  }
}

export function childEnv(
  base: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const built = buildChildEnv(base, [], platform);
  const blocked = new Set(CODE_BLOCK_STRIP_ENV_KEYS.map((key) => key.toLowerCase()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(built)) {
    if (blocked.has(key.toLowerCase())) continue;
    env[key] = value;
  }
  return env;
}

function resolveLaunch(
  language: string,
  code: string,
  platform: NodeJS.Platform,
): { readonly command: string; readonly args: readonly string[] } | null {
  if (POWERSHELL_FAMILY.has(language)) {
    const command = language === 'pwsh'
      ? (platform === 'win32' ? 'pwsh.exe' : 'pwsh')
      : (platform === 'win32' ? 'powershell.exe' : 'pwsh');
    return { command, args: ['-NoProfile', '-NonInteractive', '-Command', code] };
  }
  if (CMD_FAMILY.has(language)) {
    return { command: platform === 'win32' ? 'cmd.exe' : 'cmd', args: ['/d', '/s', '/c', code] };
  }
  if (BASH_FAMILY.has(language)) {
    const command = language === 'sh' ? 'sh' : 'bash';
    return { command, args: ['-c', code] };
  }
  return null;
}

function commandEvent(code: string) {
  return {
    type: 'approval.requested' as const,
    sessionId: 'code-block',
    seq: 1,
    at: '1970-01-01T00:00:00.000Z',
    turnId: 'code-block',
    approvalId: 'code-block',
    toolCallId: null,
    toolName: 'Bash',
    kind: 'command' as const,
    title: code.slice(0, 200),
    detail: code,
    changes: [] as const,
    allowed: ['allow-once', 'deny'] as const,
    gateRules: ['G-03'] as const,
  };
}

/** 하드 치명 6종 + TASK-379 2차 확인 대상 사전 검사. 프로세스를 띄우지 않는다. */
export function inspectCodeBlockCommand(code: string, workspaceRoot: string): CodeBlockInspectResult {
  const root = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? workspaceRoot : path.parse(process.cwd()).root;
  const policy = evaluateProactiveApproval({
    permissionMode: 'proactive',
    event: commandEvent(code),
    workspaceRoot: root,
  });
  const reasons = policy.reasons;
  const hardBlocked = isCodeBlockHardBlockedReasons(reasons) || commandHasHighRiskGate(code, root);
  return { hardBlocked, reasons };
}

export function createCodeBlockRunner(deps: CodeBlockRunnerDeps): CodeBlockRunner {
  const timeoutMs = deps.timeoutMs ?? CODE_BLOCK_TIMEOUT_MS;
  const maxOutputBytes = deps.maxOutputBytes ?? CODE_BLOCK_MAX_OUTPUT_BYTES;
  const spawn = deps.spawn ?? defaultSpawn;
  const platform = deps.platform ?? process.platform;
  const active = new Map<string, ActiveRun>();

  async function stopChild(run: ActiveRun): Promise<void> {
    run.aborting = true;
    const pid = run.child.pid;
    if (pid !== undefined) {
      try {
        await deps.killTree(pid);
      } catch {
        // 이미 종료된 트리. 로그에 명령/비밀을 남기지 않는다.
      }
    }
    try {
      run.child.kill();
    } catch {
      // 이미 종료됨.
    }
  }

  async function abort(runId: string): Promise<void> {
    const run = active.get(runId);
    if (run === undefined) return;
    await stopChild(run);
  }

  async function abortAll(): Promise<void> {
    const runs = [...active.values()];
    await Promise.all(runs.map((run) => stopChild(run)));
  }

  async function run(input: CodeBlockRunInput): Promise<CodeBlockRunResult> {
    const language = normalizeLanguage(input.language);
    if (!SUPPORTED_CODE_BLOCK_LANGUAGES.has(language)) {
      return { ok: false, blocked: true, reason: 'unsupported-language' };
    }
    if (deps.isStopped()) {
      return { ok: false, blocked: true, reason: 'estop-active' };
    }
    if (!existingAbsoluteDir(input.workspaceRoot)) {
      return { ok: false, blocked: true, reason: 'cwd-invalid' };
    }
    if (input.code.includes('\0')) {
      return { ok: false, blocked: true, reason: 'control-character' };
    }
    if (Buffer.byteLength(input.code, 'utf8') > CODE_BLOCK_MAX_COMMAND_BYTES) {
      return { ok: false, blocked: true, reason: 'oversize-command' };
    }

    const inspected = inspectCodeBlockCommand(input.code, input.workspaceRoot);
    if (inspected.hardBlocked && input.confirmedHighRisk !== true) {
      return { ok: false, requiresConfirm: true, hardBlockedReasons: inspected.reasons };
    }

    if (active.has(input.runId)) {
      return { ok: false, blocked: true, reason: 'run-in-progress' };
    }

    const launch = resolveLaunch(language, input.code, platform);
    if (launch === null) {
      return { ok: false, blocked: true, reason: 'unsupported-language' };
    }

    const options: SpawnOptionsLike = {
      cwd: input.workspaceRoot,
      env: childEnv(process.env, platform),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    };

    let child: ChildLike;
    try {
      child = spawn(launch.command, launch.args, options);
    } catch {
      return { ok: false, blocked: true, reason: 'spawn-failed' };
    }

    const tracked: ActiveRun = { child, aborting: false };
    active.set(input.runId, tracked);

    return await new Promise<CodeBlockRunResult>((resolve) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let bytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let exitCode: number | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let killWait: ReturnType<typeof setTimeout> | undefined;

      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (killWait !== undefined) clearTimeout(killWait);
        active.delete(input.runId);
        const aborted = tracked.aborting && !timedOut;
        const stdout = redactSecrets(Buffer.concat(stdoutChunks).toString('utf8'));
        const stderr = redactSecrets(Buffer.concat(stderrChunks).toString('utf8'));
        resolve({
          ok: !timedOut && !aborted && code === 0,
          exitCode: code,
          stdout,
          stderr,
          truncated,
          timedOut,
          aborted,
        });
      };

      const take = (chunk: Uint8Array, target: Buffer[]): void => {
        if (truncated) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = maxOutputBytes - bytes;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        if (buf.length > remaining) {
          target.push(buf.subarray(0, remaining));
          bytes += remaining;
          truncated = true;
          return;
        }
        target.push(buf);
        bytes += buf.length;
      };

      const onTimeout = (): void => {
        timedOut = true;
        tracked.aborting = true;
        void stopChild(tracked);
        killWait = setTimeout(() => finish(exitCode), 2_000);
        killWait.unref?.();
      };

      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(onTimeout, timeoutMs);
        timer.unref?.();
      }

      child.stdout?.on('data', (chunk) => take(chunk, stdoutChunks));
      child.stderr?.on('data', (chunk) => take(chunk, stderrChunks));
      child.stdout?.on('error', () => undefined);
      child.stderr?.on('error', () => undefined);
      child.stdin?.on('error', () => undefined);
      child.on('error', () => {
        if (!settled) {
          active.delete(input.runId);
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          resolve({ ok: false, blocked: true, reason: 'spawn-failed' });
        }
      });
      child.on('exit', (code: number | null) => {
        exitCode = typeof code === 'number' ? code : null;
      });
      child.on('close', (code: number | null) => {
        finish(typeof code === 'number' ? code : exitCode);
      });

      try {
        child.stdin?.end();
      } catch {
        // stdin이 이미 닫힌 경우.
      }
    });
  }

  return { run, abort, abortAll };
}
