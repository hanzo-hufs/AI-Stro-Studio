import path from 'node:path';
import type { SetupDiagnoseResult, SetupToolId, SetupToolStatus } from '../../../contracts/ipc-channels';
import { detectApiKeys } from '../protocol/core/api-token-env';

export const setupTools = ['git', 'node', 'claude', 'codex', 'agy', 'copilot'] as const;
export type LoginTool = 'claude' | 'codex' | 'agy' | 'copilot';
const freePlanTools = new Set<SetupToolId>(['agy', 'codex', 'copilot']);

export function isLoginTool(value: unknown): value is LoginTool {
  return value === 'claude' || value === 'codex' || value === 'agy' || value === 'copilot';
}

export interface SetupExecResult { readonly exitCode: number | null; readonly stdout: string }
export type SetupRun = (executable: string, args: readonly string[]) => Promise<SetupExecResult>;

export interface DiagnoseDependencies {
  readonly locate: (id: SetupToolId) => Promise<string | null>;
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

async function probe(executable: string | null | undefined, run: SetupRun) {
  if (typeof executable !== 'string' || !executable || !path.isAbsolute(executable) || /[\x00-\x1f]/.test(executable)) return null;
  try {
    const result = await withProbeTimeout(run(executable, ['--version']), DIAGNOSE_PROBE_TIMEOUT_MS);
    if (result === null) return null;
    if (typeof result !== 'object' || result === null) return null;
    if (result.exitCode !== 0) return null;
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    const sanitized = stdout.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    return { path: executable, version: /\b\d+\.\d+(?:\.\d+)+(?:[-+][\w.-]+)?\b/.exec(sanitized)?.[0] ?? null };
  } catch {
    return null;
  }
}

export async function diagnoseSetup(dependencies: DiagnoseDependencies): Promise<SetupDiagnoseResult> {
  const tools = await Promise.all(setupTools.map(async (id): Promise<SetupToolStatus> => {
    const bundled = id === 'git' ? await probe(dependencies.bundledGit, dependencies.run) : null;
    let found: Awaited<ReturnType<typeof probe>> = bundled;
    if (!found) {
      try { found = await probe(await dependencies.locate(id), dependencies.run); } catch { found = null; }
    }
    let loggedIn: boolean | null = null;
    if (found && isLoginTool(id) && dependencies.loginState) {
      try { loggedIn = await dependencies.loginState(id, found.path); } catch { loggedIn = null; }
    }
    return { id, installed: found !== null, version: found?.version ?? null, path: found?.path ?? null,
      supportsFreePlan: freePlanTools.has(id), loggedIn, bundled: bundled !== null,
      detail: found ? null : '실행 파일을 찾거나 버전을 확인하지 못했습니다.' };
  }));
  const gitInstalled = tools.some((tool) => tool.id === 'git' && tool.installed);
  const freeCliInstalled = tools.some((tool) => tool.supportsFreePlan && tool.installed);
  const claudeInstalled = tools.some((tool) => tool.id === 'claude' && tool.installed);
  let keyDetected: boolean | null = null;
  if (dependencies.deepseekKeyDetected) {
    try { keyDetected = dependencies.deepseekKeyDetected() === true; } catch { keyDetected = false; }
  }
  let grok: { readonly installed: boolean; readonly version: string | null } | null = null;
  if (dependencies.locateGrok) {
    let found: Awaited<ReturnType<typeof probe>> = null;
    try { found = await probe(await dependencies.locateGrok(), dependencies.run); } catch { found = null; }
    grok = { installed: found !== null, version: found?.version ?? null };
  }
  let apiKeysDetected: SetupDiagnoseResult['apiKeysDetected'];
  try {
    apiKeysDetected = detectApiKeys(dependencies.env ?? process.env);
  } catch {
    apiKeysDetected = { claude: false, codex: false, grok: false };
  }
  const nowMs = (dependencies.now ?? Date.now)();
  const checkedAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  return { tools, readyForFreeStart: gitInstalled && freeCliInstalled,
    checkedAt,
    apiKeysDetected,
    ...(keyDetected === null ? {} : { deepseek: { claudeInstalled, keyDetected } }),
    ...(grok === null ? {} : { grok }) };
}
