import path from 'node:path';
import { statSync } from 'node:fs';
import type { SetupDiagnoseResult, SetupToolId, SetupToolStatus } from '../../../contracts/ipc-channels';
import { createExecutableResolver } from '../pty/resolve';
import { detectApiKeys, mergeLiveUserApiEnv } from '../protocol/core/api-token-env';

export const setupTools = ['git', 'node', 'claude', 'codex', 'agy', 'copilot'] as const;
export type LoginTool = 'claude' | 'codex' | 'agy' | 'copilot';
const freePlanTools = new Set<SetupToolId>(['agy', 'codex', 'copilot']);

export function isLoginTool(value: unknown): value is LoginTool {
  return value === 'claude' || value === 'codex' || value === 'agy' || value === 'copilot';
}

export type SetupProbeStatus = 'ok' | 'not-found' | 'timeout' | 'blocked';
export interface SetupExecResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly probeStatus?: Exclude<SetupProbeStatus, 'ok'>;
}
export type SetupRun = (executable: string, args: readonly string[]) => Promise<SetupExecResult>;

export function resolveSetupExecutable(name: 'winget.exe' | 'npm.cmd' | 'node.exe', env = process.env): string | null {
  if (process.platform !== 'win32') return null;
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const dirs = pathValue.split(path.delimiter).map(dir => dir.trim()).filter(dir => path.isAbsolute(dir) && !dir.startsWith('\\\\'));
  const resolve = createExecutableResolver(dirs, file => {
    try { return statSync(file).isFile(); }
    catch { return false; }
  }, '.EXE;.CMD');
  return resolve(name);
}

export interface DiagnoseDependencies {
  readonly locate: (id: SetupToolId) => Promise<string | null>;
  readonly locateWinget?: () => Promise<string | null>;
  /** 이 runner는 신뢰된 실행 경로와 --version만 받는다. */
  readonly run: SetupRun;
  readonly bundledGit?: string;
  /** 로컬에서 확인한 로그인 상태. 확인 불가 상태는 null이다. */
  readonly loginState?: (tool: LoginTool, executable: string) => Promise<boolean | null>;
  readonly now?: () => number;
  /** 딥시크 키(`DEEPSEEK_API_KEY`)가 환경에 있는가. 값은 읽어 오지 않고 있는지만 돌려준다. 없으면 결과에 `deepseek` 항목을 넣지 않는다. */
  readonly deepseekKeyDetected?: () => boolean;
  /** TASK-156: Grok Build 실행 파일 위치(없으면 null). 있으면 결과에 `grok`(설치 여부·버전) 항목을 넣는다. 로그인 정보는 읽지 않는다. 없으면 `grok` 항목을 넣지 않는다. */
  readonly locateGrok?: () => Promise<string | null>;
  /** TASK-181: API 키 감지에 쓸 환경. 없으면 `process.env`. 키 값은 결과에 싣지 않는다. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** 버전 확인 명령 1회의 최대 대기 시간(ms). 주입 실행기가 응답하지 않아도 진단이 끝나게 한다. */
export const DIAGNOSE_PROBE_TIMEOUT_MS = 15_000;

async function withProbeTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
  });
  task.catch(() => undefined);
  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type ProbeResult = { readonly status: SetupProbeStatus; readonly path: string | null; readonly version: string | null };
const unavailable = (status: SetupProbeStatus, value: string | null = null): ProbeResult => ({ status, path: value, version: null });

function errorProbeStatus(error: unknown): 'not-found' | 'timeout' | 'blocked' {
  const { code, killed } = (error ?? {}) as NodeJS.ErrnoException & { killed?: boolean };
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not-found';
  return code === 'ETIMEDOUT' || killed ? 'timeout' : 'blocked';
}

async function probe(executable: string | null | undefined, run: SetupRun): Promise<ProbeResult> {
  if (!executable) return unavailable('not-found');
  if (!path.isAbsolute(executable) || /[\x00-\x1f]/.test(executable)) return unavailable('blocked');
  try {
    const result = await withProbeTimeout(run(executable, ['--version']), DIAGNOSE_PROBE_TIMEOUT_MS);
    if (result === null) return unavailable('timeout', executable);
    if (result.exitCode !== 0) {
      const status = result.probeStatus ?? 'blocked';
      return unavailable(status, status === 'not-found' ? null : executable);
    }
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    const sanitized = stdout.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    return { status: 'ok', path: executable, version: /\b\d+\.\d+(?:\.\d+)*(?:[-+][\w.-]+)?\b/.exec(sanitized)?.[0] ?? null };
  } catch (error) {
    const status = errorProbeStatus(error);
    return unavailable(status, status === 'not-found' ? null : executable);
  }
}

type DiagnosedTool = SetupToolStatus & { readonly probeStatus: SetupProbeStatus };
export type SetupDiagnosis = SetupDiagnoseResult & { readonly tools: readonly DiagnosedTool[]; readonly wingetAvailable: boolean };

export async function diagnoseSetup(dependencies: DiagnoseDependencies): Promise<SetupDiagnosis> {
  const locateAndProbe = async (locate: () => Promise<string | null>) => {
    try {
      const executable = await withProbeTimeout(locate().then(value => ({ value })), DIAGNOSE_PROBE_TIMEOUT_MS);
      return executable === null ? unavailable('timeout') : await probe(executable.value, dependencies.run);
    } catch (error) {
      return unavailable(errorProbeStatus(error));
    }
  };
  const winget = locateAndProbe(dependencies.locateWinget ?? (async () => resolveSetupExecutable('winget.exe')));
  const tools = await Promise.all(setupTools.map(async (id): Promise<DiagnosedTool> => {
    const bundled = id === 'git' ? await probe(dependencies.bundledGit, dependencies.run) : null;
    const detected = bundled?.status === 'ok' ? bundled : await locateAndProbe(() => dependencies.locate(id));
    const found = detected.status === 'not-found' && bundled?.path ? bundled : detected;
    let loggedIn: boolean | null = null;
    if (found.status === 'ok' && found.path !== null && isLoginTool(id) && dependencies.loginState) {
      try { loggedIn = await withProbeTimeout(dependencies.loginState(id, found.path), DIAGNOSE_PROBE_TIMEOUT_MS); }
      catch { loggedIn = null; }
    }
    const detail = { ok: null, 'not-found': '실행 파일을 찾지 못했습니다.', timeout: '설치 확인 시간이 초과됐습니다.', blocked: '실행이 차단됐거나 버전을 확인하지 못했습니다.' };
    return { id, installed: found.path !== null, version: found.version, path: found.path,
      supportsFreePlan: freePlanTools.has(id), loggedIn, bundled: bundled?.status === 'ok',
      probeStatus: found.status, detail: detail[found.status] };
  }));
  const gitReady = tools.some(tool => tool.id === 'git' && tool.probeStatus === 'ok');
  const cliReady = tools.some(tool => isLoginTool(tool.id) && tool.probeStatus === 'ok'
    && (dependencies.loginState === undefined || tool.loggedIn === true));
  const claudeInstalled = tools.some(tool => tool.id === 'claude' && tool.probeStatus === 'ok');
  let keyDetected: boolean | null = null;
  if (dependencies.deepseekKeyDetected) {
    try { keyDetected = dependencies.deepseekKeyDetected() === true; } catch { keyDetected = false; }
  }
  let grok: { readonly installed: boolean; readonly version: string | null } | null = null;
  if (dependencies.locateGrok) {
    const found = await locateAndProbe(dependencies.locateGrok);
    grok = { installed: found.path !== null, version: found.version };
  }
  let apiKeysDetected: SetupDiagnoseResult['apiKeysDetected'];
  try {
    const { claude, codex, grok, gemini, deepseek } = detectApiKeys(dependencies.env ?? mergeLiveUserApiEnv(process.env));
    apiKeysDetected = { claude, codex, grok, ...(gemini === true ? { gemini } : {}) };
    if (keyDetected !== null) keyDetected ||= deepseek === true;
  } catch {
    apiKeysDetected = { claude: false, codex: false, grok: false };
  }
  const nowMs = (dependencies.now ?? Date.now)();
  const checkedAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  return { tools, readyForFreeStart: gitReady && cliReady, wingetAvailable: (await winget).status === 'ok',
    checkedAt,
    apiKeysDetected,
    ...(keyDetected === null ? {} : { deepseek: { claudeInstalled, keyDetected } }),
    ...(grok === null ? {} : { grok }) };
}
