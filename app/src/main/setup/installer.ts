import { execFile } from 'node:child_process';
import path from 'node:path';
import type { IpcInvokeMap, SetupProgressPayload, SetupToolId } from '../../../contracts/ipc-channels';
import { createTaskkillTreeKiller } from '../pty/kill-tree';
import { redactEmails, truncateChars } from '../protocol/core/truncate';
import { redactSecrets } from '../shutdown/mask';
import { isLoginTool, resolveSetupExecutable, type LoginTool, type SetupExecResult, type SetupRun } from './diagnose';

/** 로그인 진입을 열 수 있는 도구. Grok은 진단 대상(`LoginTool`)이 아니지만 격리 프로필 로그인만 지원한다. */
export type LoginTarget = LoginTool | 'grok';

type InstallReason = 'npm-not-found' | 'winget-not-found' | 'powershell-blocked' | 'unsafe-path'
  | 'empty-output' | 'verification-failed' | 'cancelled' | 'timeout' | 'install-failed';
type InstallResult = IpcInvokeMap['setup:install-cli']['response'] & {
  readonly reason?: InstallReason;
  readonly prerequisite?: 'node';
  readonly manualUrl?: string;
};
type InstallProgress = SetupProgressPayload & { readonly elapsedMs: number; readonly cancelling?: true };
type LoginResult = IpcInvokeMap['setup:login-cli']['response'];

/** 새 PC에서는 약관 동의 프롬프트를 띄울 창이 없어 winget이 멈춘다. */
const WINGET_UNATTENDED = ['--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'] as const;
const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download';

const commands = {
  git: ['winget', ['install', '--id', 'Git.Git', '--exact', '--source', 'winget', ...WINGET_UNATTENDED]],
  node: ['winget', ['install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--source', 'winget', ...WINGET_UNATTENDED]],
  claude: ['winget', ['install', '--id', 'Anthropic.ClaudeCode', '--exact', '--source', 'winget', ...WINGET_UNATTENDED]],
  codex: ['npm', ['install', '--global', '@openai/codex']],
  copilot: ['npm', ['install', '--global', '@github/copilot']],
} as const;

/** 호스트 러너 허용 목록의 정본(이 표에 있는 [실행 파일, 인자]만 실행된다). */
export const INSTALL_COMMANDS: Readonly<Record<keyof typeof commands, readonly [string, readonly string[]]>> = commands;

/**
 * agy 공식 설치(DEC-33 ③): Antigravity 공식 install.ps1만 PowerShell로 받아 실행한다.
 * 실행 정책 우회(-ExecutionPolicy Bypass)·인코딩 명령(-EncodedCommand)은 쓰지 않는다.
 * 호스트는 System32의 powershell.exe 절대 경로로만 실행한다(src/main/ipc/setup-host.ts).
 */
export const AGY_OFFICIAL_INSTALL_URL = 'https://antigravity.google/cli/install.ps1';
export const AGY_INSTALL_ARGS: readonly string[] = Object.freeze([
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  `& { $ErrorActionPreference = 'Stop'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod -UseBasicParsing -Uri '${AGY_OFFICIAL_INSTALL_URL}' | Invoke-Expression }`,
]);

/**
 * 공식 로그인 진입 인자(보이는 새 콘솔에서 사용자가 직접 진행).
 * codex는 `codex login` 서브커맨드, claude·agy는 첫 대화형 실행 시 로그인 절차를 띄운다(실기동 미확인 → 보고서 §6).
 */
export const LOGIN_ARGS: Readonly<Record<LoginTarget, readonly string[]>> = Object.freeze({
  claude: Object.freeze([]),
  codex: Object.freeze(['login']),
  agy: Object.freeze([]),
  copilot: Object.freeze(['login']),
  grok: Object.freeze(['login']),
});

export interface InstallerDependencies {
  /** 신뢰된 호스트가 고정 실행 파일 이름을 해석한다. 사용자 제공 셸 문자열을 받지 않는다. */
  readonly run: SetupRun;
  /** 호스트 검증 및 고정 명령 해석을 마친 뒤 실행한다. 종료·정리가 끝나면 완료한다. */
  readonly runCancellable?: (file: string, args: readonly string[], signal: AbortSignal) => Promise<SetupExecResult>;
  readonly resolveInstaller?: (file: 'npm.cmd' | 'winget.exe') => string | null;
  /** 메인에서 검증한 공식 Antigravity 배포 채널. 미구성 시 설치를 보류한다. */
  readonly installAgy?: () => Promise<boolean>;
  readonly installAgyCancellable?: (signal: AbortSignal) => Promise<boolean>;
  /** 허용된 각 도구의 실제 로그인 어댑터를 메인에서 소유한다. */
  readonly login: (id: LoginTarget) => Promise<boolean>;
  readonly verify: (id: SetupToolId) => Promise<string | null>;
  readonly onProgress: (event: InstallProgress) => void;
  /** E-STOP·앱 종료 중이면 true. 새 설치·로그인을 시작하지 않는다. */
  readonly isStopped?: () => boolean;
}

/** 설치·버전 확인 단계의 최대 대기 시간(ms). 호스트 실행기의 기한이 누락돼도 설치 잠금이 영구히 묶이지 않는다. */
export const INSTALL_TIMEOUT_MS = 20 * 60_000;
export const VERIFY_TIMEOUT_MS = 60_000;
const STOPPED_MESSAGE = '비상 정지 중에는 설치·로그인을 시작할 수 없습니다. 비상 정지를 해제한 뒤 다시 시도하세요.';

/** 기한을 넘기면 거절하되, 원래 작업의 지연 거부가 미처리 예외로 남지 않게 한다. */
async function withDeadline<T>(task: Promise<T>, timeoutMs: number, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { signal } = controller;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
  });
  task.catch(() => undefined);
  try {
    return await Promise.race([task, interrupted]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort !== undefined) signal.removeEventListener('abort', abort);
  }
}

/** 신뢰된 호스트가 해석한 Windows 실행 파일과 고정 인자만 받는다. */
export function runSetupInstallProcess(executable: string, args: readonly string[], signal: AbortSignal): Promise<SetupExecResult> {
  signal.throwIfAborted();
  if (process.platform !== 'win32' || !path.isAbsolute(executable) || executable.startsWith('\\\\')) {
    return Promise.resolve({ exitCode: null, stdout: '', probeStatus: 'blocked' });
  }
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const taskkill = path.join(path.isAbsolute(systemRoot) && !systemRoot.startsWith('\\\\') ? systemRoot : 'C:\\Windows', 'System32', 'taskkill.exe');
  const killTree = createTaskkillTreeKiller((file, parameters) => new Promise((resolve, reject) => {
    execFile(file, [...parameters], { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout });
    });
  }), taskkill);
  return new Promise((resolve, reject) => {
    let cleanup: Promise<unknown> | undefined;
    const child = execFile(executable, [...args], { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      signal.removeEventListener('abort', cancel);
      void Promise.resolve(cleanup).then(() => {
        if (signal.aborted) reject(signal.reason);
        else if (error && typeof error.code !== 'number') reject(error);
        else resolve({ exitCode: error ? Number(error.code) : 0, stdout: [stdout, stderr].filter(Boolean).join('\n') });
      }, reject);
    });
    const cancel = () => {
      if (child.pid === undefined) return;
      cleanup = killTree(child.pid);
      void cleanup.catch(() => undefined);
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** 설치 도구 출력·오류에서 사용자에게 보여 줄 마지막 몇 줄(진행 막대 제외, 비밀값 마스킹 후 절단). */
function failureSummary(raw: string): string {
  const lines = raw.split(/[\r\n]+/).map((line) => line.trim())
    .filter((line) => /[A-Za-z가-힣]{2}/.test(line) && !/complete log of this run/i.test(line));
  return truncateChars(redactSecrets(redactEmails(lines.slice(-3).join(' / '))), 300);
}

export function createSetupInstaller(deps: InstallerDependencies) {
  let active: { tool: SetupToolId; controller: AbortController } | undefined;
  function cancelInstall(tool?: SetupToolId): boolean {
    if (active === undefined || active.controller.signal.aborted || (tool !== undefined && active.tool !== tool)) return false;
    active.controller.abort('cancelled');
    return true;
  }
  async function install(id: unknown, approvedByUser: boolean): Promise<InstallResult> {
    if (!approvedByUser) return { ok: false, version: null, message: '설치하려면 사용자 확인이 필요합니다.' };
    if (typeof id !== 'string' || (id !== 'agy' && !Object.hasOwn(commands, id))) {
      return { ok: false, version: null, message: '지원하지 않는 도구입니다.' };
    }
    if (deps.isStopped?.() === true) return { ok: false, version: null, message: STOPPED_MESSAGE };
    if (active !== undefined) return { ok: false, version: null, message: '다른 설치가 진행 중입니다.' };
    const tool = id as SetupToolId;
    const startedAt = performance.now();
    let phase: SetupProgressPayload['phase'] = 'starting';
    const controller = new AbortController();
    const { signal } = controller;
    const emit = (next: SetupProgressPayload['phase'], message: string, percent: number | null = null) => {
      phase = next;
      deps.onProgress({ tool, phase, message, percent, elapsedMs: Math.round(performance.now() - startedAt),
        ...(signal.reason === 'cancelled' && phase !== 'failed' ? { cancelling: true as const } : {}) });
    };
    const notify = (message: string) => {
      try { emit(phase, message); } catch { /* UI가 닫혀도 정리를 계속한다. */ }
    };
    const onCancel = () => { if (signal.reason === 'cancelled') notify('설치 중단을 요청했습니다. 실행 중인 작업을 정리하고 있습니다.'); };
    signal.addEventListener('abort', onCancel, { once: true });
    const heartbeat = setInterval(() => notify(signal.aborted ? '설치 작업을 정리하고 있습니다.' : '설치 작업의 응답을 기다리고 있습니다.'), 1_000);
    heartbeat.unref();
    const attempt = { tool, controller };
    active = attempt;
    let pending: Promise<unknown> | undefined;
    let reason: InstallReason = 'install-failed';
    let detail = '';
    const manualUrl = tool === 'agy' ? 'https://antigravity.google/docs/getting-started/?tab=cli'
      : tool === 'git' ? 'https://git-scm.com/download/win'
        : tool === 'node' ? NODE_DOWNLOAD_URL
          : tool === 'claude' ? 'https://code.claude.com/docs/en/setup'
            : tool === 'codex' ? 'https://developers.openai.com/codex/cli/'
              : 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli';
    try {
      emit('starting', '설치 준비', 0);
      emit('installing', '승인한 도구 설치 중');
      signal.throwIfAborted();
      if (id === 'agy') {
        const execution = deps.installAgyCancellable?.(signal) ?? deps.installAgy?.();
        if (execution === undefined) throw new Error('배포 채널 미구성');
        pending = execution;
        if (!await withDeadline(execution, INSTALL_TIMEOUT_MS, controller)) {
          reason = 'empty-output';
          throw new Error();
        }
      } else {
        const [file, args] = commands[id as keyof typeof commands];
        const executable = file === 'npm' ? 'npm.cmd' : 'winget.exe';
        const missing = file === 'npm' ? 'npm-not-found' : 'winget-not-found';
        const resolved = deps.resolveInstaller?.(executable);
        if (resolved === null) { reason = missing; throw new Error(); }
        if (resolved !== undefined && /[%!^&|<>()]/.test(resolved)) { reason = 'unsafe-path'; throw new Error(); }
        const execution = deps.runCancellable?.(file, args, signal) ?? deps.run(file, args);
        pending = execution;
        const result = await withDeadline(execution, INSTALL_TIMEOUT_MS, controller);
        if (result?.exitCode !== 0) {
          detail = failureSummary(result?.stdout ?? '');
          if (result?.probeStatus === 'not-found') reason = missing;
          else if (result?.probeStatus === 'timeout') reason = 'timeout';
          else if (result?.exitCode === null && resolved === undefined) {
            const candidate = resolveSetupExecutable(executable);
            if (candidate && /[%!^&|<>()]/.test(candidate)) reason = 'unsafe-path';
            else if (candidate === null && process.platform === 'win32') reason = missing;
          }
          if (reason === 'install-failed' && detail === '') reason = 'empty-output';
          throw new Error();
        }
      }
      emit('verifying', '실행 파일과 버전 확인');
      signal.throwIfAborted();
      const verification = deps.verify(tool);
      pending = verification;
      const version = await withDeadline(verification, VERIFY_TIMEOUT_MS, controller);
      if (typeof version !== 'string' || version.trim() === '') { reason = 'verification-failed'; throw new Error(); }
      emit('done', '설치 확인', 100);
      return { ok: true, version, message: '설치와 버전을 확인했습니다.' };
    } catch (error) {
      const err = (error ?? {}) as NodeJS.ErrnoException;
      if (signal.reason === 'cancelled' || signal.reason === 'timeout') reason = signal.reason;
      else if (err.code === 'ETIMEDOUT') reason = 'timeout';
      else if (id === 'agy' && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM'
        || /ExecutionPolicy|PSSecurityException|script.+disabled|running scripts/i.test(err.message ?? ''))) reason = 'powershell-blocked';
      else if (err.code === 'ENOENT' && id !== 'agy') reason = id === 'codex' || id === 'copilot' ? 'npm-not-found' : 'winget-not-found';
      if (pending !== undefined) detail ||= failureSummary(err.message ?? '');
      const messages: Record<InstallReason, string> = {
        'npm-not-found': 'Node.js(npm)가 먼저 필요합니다. Node.js LTS를 설치한 뒤 다시 시도하세요.',
        'winget-not-found': 'App Installer(winget)가 필요합니다. Microsoft Store에서 설치하거나 아래 공식 링크를 사용하세요.',
        'powershell-blocked': 'PowerShell 실행이 제한되었습니다. 관리자에게 실행 정책을 확인하거나 공식 수동 설치 안내를 따르세요.',
        'unsafe-path': '설치 실행 경로에 셸 특수문자가 있습니다. 특수문자가 없는 경로에 다시 설치하거나 공식 수동 설치 안내를 따르세요.',
        'empty-output': '설치 명령이 실패했고 오류 출력이 비어 있습니다. 공식 수동 설치 안내를 따르세요.',
        'verification-failed': '설치 또는 버전 확인에 실패했습니다.',
        cancelled: '설치 중단을 요청했습니다. 진행 상태를 확인한 뒤 다시 시도하세요.',
        timeout: '설치 또는 버전 확인 시간이 초과됐습니다. 다시 시도하거나 공식 수동 설치 안내를 따르세요.',
        'install-failed': id === 'agy' && !deps.installAgy && !deps.installAgyCancellable
          ? '승인된 Antigravity 설치 채널을 사용할 수 없습니다.' : '설치 또는 버전 확인에 실패했습니다.',
      };
      const message = `${messages[reason]}${detail === '' || signal.aborted ? '' : ` (${detail})`}`;
      try { emit('failed', message); } catch { /* 진행 콜백 실패가 결과 반환을 막지 않는다. */ }
      return { ok: false, version: null, message, reason,
        ...(reason === 'npm-not-found' ? { prerequisite: 'node', manualUrl: NODE_DOWNLOAD_URL } : {
          manualUrl: reason === 'winget-not-found' ? 'https://aka.ms/getwinget' : manualUrl,
        }) };
    } finally {
      clearInterval(heartbeat);
      signal.removeEventListener('abort', onCancel);
      if (signal.aborted && pending !== undefined) {
        const release = () => { if (active === attempt) active = undefined; };
        void pending.then(release, release);
      } else active = undefined;
    }
  }

  async function openLogin(id: unknown, approvedByUser: boolean): Promise<LoginResult> {
    if (!approvedByUser || !(id === 'grok' || isLoginTool(id))) return { started: false, message: '로그인 요청을 확인할 수 없습니다.' };
    if (deps.isStopped?.() === true) return { started: false, message: STOPPED_MESSAGE };
    try {
      const started = await deps.login(id);
      return { started, message: started ? '로그인 절차를 열었습니다.' : '로그인 어댑터를 사용할 수 없습니다.' };
    } catch {
      return { started: false, message: '로그인 절차를 열지 못했습니다.' };
    }
  }

  return { install, cancelInstall, openLogin };
}
