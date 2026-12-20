import path from 'node:path';
import type { SetupToolId } from '../../../contracts/ipc-channels';
import { wrapForWindows } from '../adapters/common';
import type { LoginTool, SetupExecResult } from '../setup/diagnose';
import { AGY_INSTALL_ARGS, INSTALL_COMMANDS, LOGIN_ARGS } from '../setup/installer';

/**
 * 설치·진단·로그인 호스트 러너(TASK-019 REQ-1, DEC-32/33).
 * - 셸 문자열을 만들지 않는다: 실행 파일 절대 경로 + 고정 인자 배열만 execFile류로 넘긴다.
 * - 설치는 installer.ts의 INSTALL_COMMANDS 표와 정확히 같은 호출만, 버전 확인은 절대 경로 + ['--version']만 허용한다.
 * - .cmd/.bat은 adapters/common.ts wrapForWindows(cmd 메타문자·공백 인자 거부)로만 감싼다.
 * - 실제 실행 함수(exec·spawnDetached)는 주입받는다 → 단위 테스트에서는 절대 실제 설치·로그인을 실행하지 않는다.
 */

export type HostExec = (file: string, args: readonly string[], options: { readonly timeoutMs: number }) => Promise<SetupExecResult>;
/** 보이는 새 콘솔로 띄우고 기다리지 않는다. 시작했으면 true. */
export type HostSpawn = (file: string, args: readonly string[], cwd: string) => Promise<boolean>;

export interface SetupHostDeps {
  /** 고정 실행 파일 이름 → PATH(레지스트리 PATH 포함)에서 찾은 절대 경로. */
  readonly resolveExecutable: (name: string) => string | null;
  readonly comSpec: string;
  readonly systemRoot: string;
  readonly homeDir: string;
  readonly exec: HostExec;
  readonly spawnDetached: HostSpawn;
}

const EXECUTABLES: Readonly<Record<SetupToolId, string>> = {
  git: 'git.exe',
  node: 'node.exe',
  claude: 'claude.exe',
  codex: 'codex.cmd',
  agy: 'agy.exe',
  copilot: 'copilot.cmd',
};
const INSTALLER_EXECUTABLES: Readonly<Record<string, string>> = { winget: 'winget.exe', npm: 'npm.cmd' };

const INSTALL_TIMEOUT_MS = 20 * 60_000;
const VERSION_TIMEOUT_MS = 15_000;
const DENIED: SetupExecResult = Object.freeze({ exitCode: null, stdout: '' });

function sameArgs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function safeAbsolute(file: string): boolean {
  return path.win32.isAbsolute(file) && !/^[\\/]{2}/.test(file) && !/[\x00-\x1f]/.test(file);
}

export function createSetupHost(deps: SetupHostDeps) {
  const powershell = path.win32.join(deps.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  async function execWrapped(file: string, args: readonly string[], timeoutMs: number): Promise<SetupExecResult> {
    let command: { command: string; args: string[] };
    try {
      command = wrapForWindows(file, args, deps.comSpec);
    } catch {
      return DENIED;
    }
    try {
      return await deps.exec(command.command, command.args, { timeoutMs });
    } catch {
      return DENIED;
    }
  }

  return {
    /** createSetupInstaller의 run: 고정 설치 명령표와 정확히 일치할 때만 실행한다. */
    async runInstall(file: string, args: readonly string[]): Promise<SetupExecResult> {
      const allowed = Object.values(INSTALL_COMMANDS).some(([f, a]) => f === file && sameArgs(a, args));
      const name = INSTALLER_EXECUTABLES[file];
      if (!allowed || name === undefined) return DENIED;
      const resolved = deps.resolveExecutable(name);
      if (resolved === null || !safeAbsolute(resolved)) return DENIED;
      return execWrapped(resolved, args, INSTALL_TIMEOUT_MS);
    },

    /** diagnoseSetup·verify의 run: 절대 경로 + ['--version']만. */
    async runVersion(file: string, args: readonly string[]): Promise<SetupExecResult> {
      if (!safeAbsolute(file) || !sameArgs(args, ['--version'])) return DENIED;
      return execWrapped(file, args, VERSION_TIMEOUT_MS);
    },

    async locate(id: SetupToolId): Promise<string | null> {
      const name = EXECUTABLES[id];
      if (name === undefined) return null;
      const found = deps.resolveExecutable(name);
      return found !== null && safeAbsolute(found) ? found : null;
    },

    /** agy 공식 install.ps1 실행(사용자 승인 후 installer가 호출). */
    async installAgy(): Promise<boolean> {
      try {
        return (await deps.exec(powershell, [...AGY_INSTALL_ARGS], { timeoutMs: INSTALL_TIMEOUT_MS })).exitCode === 0;
      } catch {
        return false;
      }
    },

    /** 공식 로그인 절차를 보이는 새 콘솔에서 연다(사용자가 직접 진행). */
    async login(tool: LoginTool): Promise<boolean> {
      const exe = deps.resolveExecutable(EXECUTABLES[tool]);
      if (exe === null || !safeAbsolute(exe)) return false;
      let command: { command: string; args: string[] };
      try {
        command = wrapForWindows(exe, LOGIN_ARGS[tool], deps.comSpec);
      } catch {
        return false;
      }
      try {
        return await deps.spawnDetached(command.command, command.args, deps.homeDir);
      } catch {
        return false;
      }
    },
  };
}

export type SetupHost = ReturnType<typeof createSetupHost>;
