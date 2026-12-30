import path from 'node:path';
import type { SetupToolId } from '../../../contracts/ipc-channels';
import { wrapForWindows } from '../adapters/common';
import type { SetupExecResult } from '../setup/diagnose';
import { AGY_INSTALL_ARGS, INSTALL_COMMANDS, LOGIN_ARGS, type LoginTarget } from '../setup/installer';

/**
 * 설치·진단·로그인 호스트 러너(TASK-019 REQ-1, DEC-32/33).
 * - 셸 문자열을 만들지 않는다: 실행 파일 절대 경로 + 고정 인자 배열만 execFile류로 넘긴다.
 * - 설치는 installer.ts의 INSTALL_COMMANDS 표와 정확히 같은 호출만, 버전 확인은 절대 경로 + ['--version']만 허용한다.
 * - .cmd/.bat은 adapters/common.ts wrapForWindows(cmd 메타문자·공백 인자 거부)로만 감싼다.
 * - 실제 실행 함수(exec·spawnDetached)는 주입받는다 → 단위 테스트에서는 절대 실제 설치·로그인을 실행하지 않는다.
 */

export type HostExec = (file: string, args: readonly string[], options: { readonly timeoutMs: number; readonly signal?: AbortSignal }) => Promise<SetupExecResult>;
/** 보이는 새 콘솔로 띄우고 기다리지 않는다. 시작했으면 true. `env`는 부모 환경에 덮어쓸 변수다(받으면 반드시 적용해야 한다). */
export type HostSpawn = (file: string, args: readonly string[], cwd: string, env?: Readonly<Record<string, string>>) => Promise<boolean>;

export interface SetupHostDeps {
  /** 고정 실행 파일 이름 → PATH(레지스트리 PATH 포함)에서 찾은 절대 경로. */
  readonly resolveExecutable: (name: string) => string | null;
  readonly comSpec: string;
  readonly systemRoot: string;
  readonly homeDir: string;
  readonly exec: HostExec;
  readonly spawnDetached: HostSpawn;
  /** Grok 격리 `GROK_HOME`. 없으면 Grok 로그인을 열지 않는다(사용자 `~/.grok`을 건드리지 않는다). */
  readonly grokProfileDir?: string;
}

/** 고정 실행 파일 이름 후보. 앞에서부터 처음 찾은 것을 쓴다(네이티브 설치와 npm 설치의 차이). */
const EXECUTABLES: Readonly<Record<SetupToolId | 'grok', readonly string[]>> = {
  git: ['git.exe'],
  node: ['node.exe'],
  claude: ['claude.exe', 'claude.cmd'],
  codex: ['codex.cmd', 'codex.exe'],
  agy: ['agy.exe'],
  copilot: ['copilot.cmd', 'copilot.exe'],
  grok: ['grok.exe', 'grok.cmd'],
};
const INSTALLER_EXECUTABLES: Readonly<Record<string, string>> = { winget: 'winget.exe', npm: 'npm.cmd' };

const INSTALL_TIMEOUT_MS = 20 * 60_000;
const VERSION_TIMEOUT_MS = 15_000;
const DENIED: SetupExecResult = Object.freeze({ exitCode: null, stdout: '' });
/** 설치기가 원인 안내와 먼저 설치할 도구를 고를 수 있게 실패 종류를 남긴다. */
const NOT_FOUND: SetupExecResult = Object.freeze({ exitCode: null, stdout: '', probeStatus: 'not-found' });
const BLOCKED: SetupExecResult = Object.freeze({ exitCode: null, stdout: '', probeStatus: 'blocked' });

function sameArgs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function safeAbsolute(file: string): boolean {
  return path.win32.isAbsolute(file) && !/^[\\/]{2}/.test(file) && !/[\x00-\x1f]/.test(file);
}

export function createSetupHost(deps: SetupHostDeps) {
  const powershell = path.win32.join(deps.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  function findExecutable(id: SetupToolId | 'grok'): string | null {
    for (const name of EXECUTABLES[id] ?? []) {
      const found = deps.resolveExecutable(name);
      if (found !== null && safeAbsolute(found)) return found;
    }
    return null;
  }

  async function execWrapped(file: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<SetupExecResult> {
    let command: { command: string; args: string[] };
    try {
      command = wrapForWindows(file, args, deps.comSpec);
    } catch {
      return BLOCKED;
    }
    try {
      return await deps.exec(command.command, command.args, { timeoutMs, ...(signal === undefined ? {} : { signal }) });
    } catch {
      return DENIED;
    }
  }

  return {
    /** 설치 실행 파일의 실제 경로. 없으면 null이라 설치기가 먼저 설치할 도구를 안내한다. */
    resolveInstaller: (name: 'npm.cmd' | 'winget.exe'): string | null => deps.resolveExecutable(name),

    /** createSetupInstaller의 run·runCancellable: 고정 설치 명령표와 정확히 일치할 때만 실행한다. */
    async runInstall(file: string, args: readonly string[], signal?: AbortSignal): Promise<SetupExecResult> {
      const allowed = Object.values(INSTALL_COMMANDS).some(([f, a]) => f === file && sameArgs(a, args));
      const name = INSTALLER_EXECUTABLES[file];
      if (!allowed || name === undefined) return DENIED;
      const resolved = deps.resolveExecutable(name);
      if (resolved === null) return NOT_FOUND;
      if (!safeAbsolute(resolved)) return BLOCKED;
      return execWrapped(resolved, args, INSTALL_TIMEOUT_MS, signal);
    },

    /** diagnoseSetup·verify의 run: 절대 경로 + ['--version']만. */
    async runVersion(file: string, args: readonly string[]): Promise<SetupExecResult> {
      if (!safeAbsolute(file) || !sameArgs(args, ['--version'])) return DENIED;
      return execWrapped(file, args, VERSION_TIMEOUT_MS);
    },

    async locate(id: SetupToolId): Promise<string | null> {
      return findExecutable(id);
    },

    /** agy 공식 install.ps1 실행(사용자 승인 후 installer가 호출). */
    async installAgy(signal?: AbortSignal): Promise<boolean> {
      let result: SetupExecResult;
      try {
        result = await deps.exec(powershell, [...AGY_INSTALL_ARGS], { timeoutMs: INSTALL_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) });
      } catch {
        return false;
      }
      // 실패 출력이 있으면 설치기가 마스킹·절단해 사용자에게 보여 주도록 넘긴다.
      if (result.exitCode !== 0 && result.stdout.trim() !== '') throw new Error(result.stdout);
      return result.exitCode === 0;
    },

    /** 공식 로그인 절차를 보이는 새 콘솔에서 연다(사용자가 직접 진행). */
    async login(tool: LoginTarget): Promise<boolean> {
      const exe = findExecutable(tool);
      if (exe === null) return false;
      let env: Readonly<Record<string, string>> | undefined;
      if (tool === 'grok') {
        const home = deps.grokProfileDir;
        if (home === undefined || !safeAbsolute(home)) return false;
        env = { GROK_HOME: home };
      }
      let command: { command: string; args: string[] };
      try {
        command = wrapForWindows(exe, LOGIN_ARGS[tool], deps.comSpec);
      } catch {
        return false;
      }
      try {
        return await (env === undefined
          ? deps.spawnDetached(command.command, command.args, deps.homeDir)
          : deps.spawnDetached(command.command, command.args, deps.homeDir, env));
      } catch {
        return false;
      }
    },
  };
}

export type SetupHost = ReturnType<typeof createSetupHost>;
