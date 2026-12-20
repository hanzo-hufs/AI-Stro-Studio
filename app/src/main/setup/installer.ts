import type { IpcInvokeMap, SetupProgressPayload, SetupToolId } from '../../../contracts/ipc-channels';
import { isLoginTool, type LoginTool, type SetupRun } from './diagnose';

type InstallResult = IpcInvokeMap['setup:install-cli']['response'];
type LoginResult = IpcInvokeMap['setup:login-cli']['response'];

const commands = {
  git: ['winget', ['install', '--id', 'Git.Git', '--exact', '--source', 'winget']],
  node: ['winget', ['install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--source', 'winget']],
  claude: ['winget', ['install', '--id', 'Anthropic.ClaudeCode', '--exact', '--source', 'winget']],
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
export const LOGIN_ARGS: Readonly<Record<LoginTool, readonly string[]>> = Object.freeze({
  claude: Object.freeze([]),
  codex: Object.freeze(['login']),
  agy: Object.freeze([]),
  copilot: Object.freeze(['login']),
});

export interface InstallerDependencies {
  /** 신뢰된 호스트가 고정 실행 파일 이름을 해석한다. 사용자 제공 셸 문자열을 받지 않는다. */
  readonly run: SetupRun;
  /** 메인에서 검증한 공식 Antigravity 배포 채널. 미구성 시 설치를 보류한다. */
  readonly installAgy?: () => Promise<boolean>;
  /** 허용된 각 도구의 실제 로그인 어댑터를 메인에서 소유한다. */
  readonly login: (id: LoginTool) => Promise<boolean>;
  readonly verify: (id: SetupToolId) => Promise<string | null>;
  readonly onProgress: (event: SetupProgressPayload) => void;
}

/** 설치·버전 확인 단계의 최대 대기 시간(ms). 호스트 실행기의 기한이 누락돼도 설치 잠금이 영구히 묶이지 않는다. */
export const INSTALL_TIMEOUT_MS = 20 * 60_000;
export const VERIFY_TIMEOUT_MS = 60_000;

/** 기한을 넘기면 거절하되, 원래 작업의 지연 거부가 미처리 예외로 남지 않게 한다. */
async function withTimeout<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
  });
  task.catch(() => undefined);
  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createSetupInstaller(deps: InstallerDependencies) {
  let installing = false;
  async function install(id: unknown, approvedByUser: boolean): Promise<InstallResult> {
    if (!approvedByUser) return { ok: false, version: null, message: '설치하려면 사용자 확인이 필요합니다.' };
    if (typeof id !== 'string' || (id !== 'agy' && !Object.hasOwn(commands, id))) {
      return { ok: false, version: null, message: '지원하지 않는 도구입니다.' };
    }
    if (installing) return { ok: false, version: null, message: '다른 설치가 진행 중입니다.' };
    const tool = id as SetupToolId;
    const emit = (phase: SetupProgressPayload['phase'], message: string, percent: number | null = null) =>
      deps.onProgress({ tool, phase, message, percent });
    installing = true;
    try {
      emit('starting', '설치 준비', 0);
      if (id === 'agy' && !deps.installAgy) throw new Error('배포 채널 미구성');
      emit('installing', '승인한 도구 설치 중');
      const completed = id === 'agy' ? await withTimeout(deps.installAgy!(), INSTALL_TIMEOUT_MS, '설치 명령 시간 초과') : await (async () => {
        const [file, args] = commands[id as keyof typeof commands];
        const result = await withTimeout(deps.run(file, args), INSTALL_TIMEOUT_MS, '설치 명령 시간 초과');
        return result !== null && result.exitCode === 0;
      })();
      if (!completed) throw new Error('설치 명령 실패');
      emit('verifying', '실행 파일과 버전 확인');
      const version = await withTimeout(deps.verify(tool), VERIFY_TIMEOUT_MS, '버전 확인 시간 초과');
      if (typeof version !== 'string' || version.trim() === '') throw new Error('버전 확인 실패');
      emit('done', '설치 확인', 100);
      return { ok: true, version, message: '설치와 버전을 확인했습니다.' };
    } catch {
      const message = id === 'agy' && !deps.installAgy
        ? '승인된 Antigravity 설치 채널을 사용할 수 없습니다.'
        : '설치 또는 버전 확인에 실패했습니다.';
      try { emit('failed', message); } catch { /* 진행 콜백 실패가 결과 반환을 막지 않는다. */ }
      return { ok: false, version: null, message };
    } finally {
      installing = false;
    }
  }

  async function openLogin(id: unknown, approvedByUser: boolean): Promise<LoginResult> {
    if (!approvedByUser || !isLoginTool(id)) return { started: false, message: '로그인 요청을 확인할 수 없습니다.' };
    try {
      const started = await deps.login(id);
      return { started, message: started ? '로그인 절차를 열었습니다.' : '로그인 어댑터를 사용할 수 없습니다.' };
    } catch {
      return { started: false, message: '로그인 절차를 열지 못했습니다.' };
    }
  }

  return { install, openLogin };
}
