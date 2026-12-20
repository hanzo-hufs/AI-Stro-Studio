/**
 * 프로토콜 엔진용 자식 프로세스 실행기.
 * PTY를 쓰지 않고 stdin/stdout/stderr를 모두 파이프로 연다(C-07 `ProtocolLaunchSpec.stdio: 'pipe'`).
 *
 * 규칙(설계서 §3-5)
 * - 종료는 stdin을 닫는 것으로 한다. 유예 시간 안에 끝나지 않으면 프로세스 트리를 끝낸다(`pty/kill-tree.ts`와 같은 방식).
 * - stdin에는 항상 오류 처리기를 붙이고, 프로세스가 끝난 뒤에는 쓰지 않는다(EPIPE·EAGAIN·EIO로 앱이 죽지 않게 한다).
 * - `.cmd`/`.bat`는 `cmd.exe /d /c`로 감싸되 메타문자가 든 인자는 거부한다(`adapters/common.ts`의 `wrapForWindows`).
 * - 자식 환경 변수는 `pty/env.ts`의 `buildChildEnv` 규칙을 그대로 쓴다. 자격 증명을 주입하지 않는다.
 * - 이 실행기의 어떤 처리기도 예외를 밖으로 내보내지 않는다.
 */

import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { wrapForWindows } from '../../adapters/common';
import { buildChildEnv } from '../../pty/env';
import { createTaskkillTreeKiller } from '../../pty/kill-tree';

export interface WritableLike {
  write(chunk: string, callback?: (error?: Error | null) => void): boolean;
  end(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
  readonly destroyed?: boolean;
}

export interface ReadableLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface ChildLike {
  readonly pid?: number | undefined;
  readonly stdin: WritableLike | null;
  readonly stdout: ReadableLike | null;
  readonly stderr: ReadableLike | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Node의 ChildProcess.on 오버로드와 맞추기 위함
  on(event: string, listener: (...args: any[]) => void): unknown;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export interface SpawnOptionsLike {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdio: readonly ['pipe', 'pipe', 'pipe'];
  readonly shell: false;
  readonly windowsHide: true;
}

export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptionsLike) => ChildLike;

export type ProcessTreeKiller = (pid: number) => Promise<void>;

export interface ProcessExit {
  readonly code: number | null;
  readonly signal: string | null;
  /** 유예 시간이 지나 프로세스 트리를 강제로 끝냈으면 true. */
  readonly forced: boolean;
  /** 실행 자체가 실패했으면 오류 코드(예: 'ENOENT'). 정상적으로 떴으면 null. */
  readonly spawnError: string | null;
}

export interface ProcessRunnerOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly platform?: NodeJS.Platform;
  /** `.cmd` 래핑에 쓰는 cmd.exe 경로. 기본은 env의 ComSpec, 없으면 'cmd.exe'. */
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  /** stdin을 닫은 뒤 스스로 끝나기를 기다리는 시간(ms). 기본 3000. */
  readonly closeGraceMs?: number;
  /** 프로세스 트리를 끝낸 뒤 종료 이벤트를 기다리는 시간(ms). 기본 2000. */
  readonly killWaitMs?: number;
  /** `exit` 뒤 `close`가 오지 않을 때 종료로 확정하기까지 기다리는 시간(ms). 기본 500. */
  readonly exitFlushMs?: number;
  onStdout(chunk: Uint8Array): void;
  onStderr?(chunk: Uint8Array): void;
  /** 프로세스당 정확히 한 번 불린다. */
  onExit?(exit: ProcessExit): void;
  /** stdin 쓰기 오류 코드(EPIPE·EAGAIN·EIO 등). 진단용이며 실패 판정에 쓰지 않는다. */
  onWriteError?(code: string): void;
}

const DEFAULT_CLOSE_GRACE_MS = 3_000;
const DEFAULT_KILL_WAIT_MS = 2_000;
const DEFAULT_EXIT_FLUSH_MS = 500;
const DEFAULT_TASKKILL_TIMEOUT_MS = 5_000;

/** 다시 시도하면 될 수 있는 일시 오류. 그 밖의 쓰기 오류는 stdin이 닫힌 것으로 본다. */
const TRANSIENT_WRITE_ERRORS = new Set(['EAGAIN', 'EWOULDBLOCK', 'EINTR']);

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code !== '' ? code : 'UNKNOWN';
}

/** `pty/env.ts`의 `buildChildEnv`를 그대로 쓴다(세 드라이버 공통 진입점). */
export function createLaunchEnv(
  base: Readonly<Record<string, string | undefined>>,
  registryPathDirs: readonly string[],
  platform: NodeJS.Platform,
): Record<string, string> {
  return buildChildEnv(base, registryPathDirs, platform);
}

/** Windows에서 `.cmd`/`.bat`를 `cmd.exe /d /c`로 감싼다. 안전하지 않은 인자는 예외(`AdapterError`)다. */
export function resolveSpawnTarget(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform,
  comSpec: string,
): { command: string; args: string[] } {
  if (platform !== 'win32') return { command, args: [...args] };
  return wrapForWindows(command, args, comSpec);
}

/** Windows는 `taskkill /T /F`(자체 기한 부여 — CRASH-A05), 그 밖은 SIGKILL. */
export function createDefaultTreeKiller(platform: NodeJS.Platform, taskkillTimeoutMs = DEFAULT_TASKKILL_TIMEOUT_MS): ProcessTreeKiller {
  if (platform === 'win32') {
    return createTaskkillTreeKiller(
      (file, args) =>
        new Promise((resolve, reject) => {
          execFile(file, [...args], { windowsHide: true, timeout: taskkillTimeoutMs }, (error, stdout) => {
            if (error) reject(error);
            else resolve({ stdout: String(stdout) });
          });
        }),
    );
  }
  return async (pid) => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch (error) {
      if (errorCode(error) !== 'ESRCH') throw error;
    }
  };
}

const defaultSpawn: SpawnLike = (command, args, options) =>
  nodeSpawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

export class ProcessRunner {
  private readonly options: ProcessRunnerOptions;
  private readonly platform: NodeJS.Platform;
  private child: ChildLike | null = null;
  private started = false;
  private stdinOpen = false;
  private exitInfo: ProcessExit | null = null;
  /** `exit`은 왔지만 `close`를 기다리는 중의 값. */
  private pendingExit: { code: number | null; signal: string | null } | null = null;
  private exitFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private closing: Promise<ProcessExit> | null = null;
  private forced = false;
  private readonly exitWaiters: ((exit: ProcessExit) => void)[] = [];

  constructor(options: ProcessRunnerOptions) {
    this.options = options;
    this.platform = options.platform ?? process.platform;
  }

  get running(): boolean {
    return this.started && this.exitInfo === null;
  }

  /**
   * stdin에 쓸 수 있는가. 프로세스가 살아 있어도 stdin이 닫히는 오류(EPIPE 등) 뒤에는 false다.
   * 그 상태의 프로세스는 입력을 받을 수 없으므로 호출자가 `close()`로 정리한다.
   */
  get stdinWritable(): boolean {
    return this.running && this.stdinOpen && this.pendingExit === null;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  get exit(): ProcessExit | null {
    return this.exitInfo;
  }

  /** 프로세스를 띄운다. 실행 실패는 예외가 아니라 `onExit`(`spawnError`)로 알린다. 안전하지 않은 `.cmd` 인자만 예외다. */
  start(): void {
    if (this.started) throw new Error('이미 시작한 프로세스 실행기입니다.');
    const comSpec = this.options.comSpec ?? this.options.env['ComSpec'] ?? this.options.env['COMSPEC'] ?? 'cmd.exe';
    const target = resolveSpawnTarget(this.options.command, this.options.args, this.platform, comSpec);
    this.started = true;

    let child: ChildLike;
    try {
      child = (this.options.spawn ?? defaultSpawn)(target.command, target.args, {
        cwd: this.options.cwd,
        env: this.options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      this.finish({ code: null, signal: null, spawnError: errorCode(error) });
      return;
    }
    this.child = child;
    this.stdinOpen = child.stdin !== null;

    child.stdin?.on('error', (error) => this.handleStdinError(error));
    child.stdout?.on('data', (chunk: Uint8Array) => this.guard(() => this.options.onStdout(chunk)));
    child.stderr?.on('data', (chunk: Uint8Array) => this.guard(() => this.options.onStderr?.(chunk)));
    // 처리기가 없는 스트림의 `error` 이벤트는 잡히지 않는 예외가 된다. 읽기 오류는 뒤따르는 종료 이벤트로 처리한다.
    child.stdout?.on('error', () => undefined);
    child.stderr?.on('error', () => undefined);
    child.on('error', (error: unknown) => {
      // pid가 없으면 실행 자체가 실패한 것이다. pid가 있으면(kill 실패 등) 프로세스는 살아 있으므로 종료로 보지 않는다.
      if (child.pid === undefined) this.finish({ code: null, signal: null, spawnError: errorCode(error) });
    });
    child.on('exit', (code: number | null, signal: string | null) => {
      if (this.exitInfo) return;
      this.stdinOpen = false;
      this.pendingExit = { code, signal };
      // stdout에 남은 출력이 `close` 전에 올 수 있어 종료 알림을 잠시 미룬다.
      this.exitFlushTimer = setTimeout(() => this.finishFromPending(), this.options.exitFlushMs ?? DEFAULT_EXIT_FLUSH_MS);
    });
    child.on('close', (code: number | null, signal: string | null) => {
      if (this.exitInfo) return;
      this.pendingExit = this.pendingExit ?? { code, signal };
      this.finishFromPending();
    });
  }

  /** stdin에 쓴다. 프로세스가 없거나 stdin이 닫혔으면 쓰지 않고 false를 돌려준다. 예외를 던지지 않는다. */
  write(text: string): boolean {
    const stdin = this.child?.stdin;
    if (!this.running || !stdin || !this.stdinOpen || this.pendingExit !== null || stdin.destroyed === true) return false;
    try {
      stdin.write(text, (error) => {
        if (error) this.handleStdinError(error);
      });
      return this.stdinOpen;
    } catch (error) {
      this.handleStdinError(error);
      return false;
    }
  }

  /**
   * stdin을 닫아 정상 종료를 요청하고 끝날 때까지 기다린다.
   * 유예 시간이 지나면 프로세스 트리를 끝내고, 그래도 종료 이벤트가 없으면 `child.kill()`을 한 번 시도한 뒤 끝난 것으로 본다.
   */
  close(): Promise<ProcessExit> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    if (!this.started) return Promise.resolve({ code: null, signal: null, forced: false, spawnError: null });
    if (this.closing) return this.closing;

    this.closing = new Promise<ProcessExit>((resolve) => {
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      this.exitWaiters.push((exit) => {
        if (graceTimer) clearTimeout(graceTimer);
        if (killTimer) clearTimeout(killTimer);
        resolve(exit);
      });

      this.endStdin();
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (this.exitInfo) return;
        this.forced = true;
        const pid = this.child?.pid;
        // CRASH-A13: killTree가 동기 예외를 던져도 이벤트 루프로 전파되지 않게 삼키고, 최종 강제 종료 타이머를 항상 등록한다.
        try {
          const killed = pid === undefined ? Promise.resolve() : (this.options.killTree ?? createDefaultTreeKiller(this.platform))(pid);
          void Promise.resolve(killed).catch(() => undefined);
        } catch {
          // 동기 예외 무시
        }
        killTimer = setTimeout(() => {
          killTimer = null;
          if (this.exitInfo) return;
          try {
            this.child?.kill();
          } catch {
            // 이미 끝난 프로세스다.
          }
          this.finish({ code: this.pendingExit?.code ?? null, signal: this.pendingExit?.signal ?? null, spawnError: null });
        }, this.options.killWaitMs ?? DEFAULT_KILL_WAIT_MS);
      }, this.options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS);
    });
    return this.closing;
  }

  private endStdin(): void {
    const stdin = this.child?.stdin;
    if (!stdin || !this.stdinOpen) return;
    this.stdinOpen = false;
    try {
      stdin.end();
    } catch (error) {
      this.handleStdinError(error);
    }
  }

  private handleStdinError(error: unknown): void {
    const code = errorCode(error);
    if (!TRANSIENT_WRITE_ERRORS.has(code)) this.stdinOpen = false;
    this.guard(() => this.options.onWriteError?.(code));
  }

  private finishFromPending(): void {
    const pending = this.pendingExit;
    this.finish({ code: pending?.code ?? null, signal: pending?.signal ?? null, spawnError: null });
  }

  private finish(result: { code: number | null; signal: string | null; spawnError: string | null }): void {
    if (this.exitInfo) return;
    if (this.exitFlushTimer) {
      clearTimeout(this.exitFlushTimer);
      this.exitFlushTimer = null;
    }
    this.stdinOpen = false;
    this.pendingExit = null;
    const exit: ProcessExit = { code: result.code, signal: result.signal, forced: this.forced, spawnError: result.spawnError };
    this.exitInfo = exit;
    this.guard(() => this.options.onExit?.(exit));
    for (const waiter of this.exitWaiters.splice(0)) waiter(exit);
  }

  private guard(run: () => void): void {
    try {
      run();
    } catch {
      // 처리기의 예외는 삼킨다. 스트림 이벤트 처리기에서 예외가 새면 메인 프로세스가 죽는다.
    }
  }
}
