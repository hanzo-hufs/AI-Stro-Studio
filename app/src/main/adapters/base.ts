import path from 'node:path';
import {
  HIGH_COST_RULES,
  SUPPORTED_EFFORTS,
  type CliId,
  type CliLaunchSpec,
  type LaunchConstraint,
  type ModelSelection,
  type ModelSwitchSpec,
  type PromptDetection,
  type PtySpawnPolicy,
  type TranscriptSource,
} from '../../../contracts/cli-adapter';
import {
  AdapterError,
  applyLaunchConstraints,
  assertModelName,
  assertNoForbiddenArgs,
  assertSessionRef,
  assertTaskId,
  isHighCostUpgrade,
  normalizeEffort,
  parseVersion,
  wrapForWindows,
} from './common';
import type { AdapterDeps, AdapterFs, AiStroCliAdapter, VersionRunner } from './types';
import {
  encodeVersionProbeFailure,
  type VersionProbeFailure,
} from '../protocol/core/version-guard';
import { filterDriverEnvForCli } from '../protocol/core/api-token-env';

/** TASK-216: `--version` 시도별 제한(기존 10초보다 넉넉하게). */
export const VERSION_PROBE_TIMEOUT_MS = 20_000;
export const VERSION_PROBE_TIMEOUT_SEC = 20;
export const VERSION_PROBE_MAX_ATTEMPTS = 3;
/** 1회 실패 뒤·2회 실패 뒤 대기. 첫 성공에는 쓰지 않는다. */
export const VERSION_PROBE_GAPS_MS = [500, 1_500] as const;
/** runVersion이 PATH 없음·시간 초과를 출력에 남길 때 쓰는 표식. */
export const VERSION_EXEC_ENOENT_MARK = 'AI-STRO-VERSION-ENOENT';
export const VERSION_EXEC_TIMEOUT_MARK = 'AI-STRO-VERSION-TIMEOUT';

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function resolveSleep(deps: AdapterDeps): (ms: number) => Promise<void> {
  const extra = deps as AdapterDeps & { readonly sleep?: (ms: number) => Promise<void> };
  return extra.sleep ?? defaultSleep;
}

function isEnoentError(error: unknown): boolean {
  if (error instanceof AdapterError && error.code === 'NOT_FOUND') return true;
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { readonly code?: unknown }).code;
  return code === 'ENOENT';
}

/** execFile 콜백을 VersionRunner 결과로 바꾼다. 시간 초과·ENOENT를 표식으로 구분한다. */
export function versionExecResultFromCallback(
  error: { readonly code?: string | number; readonly killed?: boolean } | null,
  stdout: string,
  stderr: string,
): { readonly exitCode: number | null; readonly output: string } {
  const output = `${stdout}${stderr}`;
  if (error === null) return { exitCode: 0, output };
  if (error.code === 'ENOENT') return { exitCode: null, output: VERSION_EXEC_ENOENT_MARK };
  if (error.killed === true || error.code === 'ETIMEDOUT') {
    return { exitCode: null, output: output.length > 0 ? output : VERSION_EXEC_TIMEOUT_MARK };
  }
  const exitCode = typeof error.code === 'number' ? error.code : null;
  if (exitCode === null) return { exitCode: null, output: output.length > 0 ? output : VERSION_EXEC_TIMEOUT_MARK };
  return { exitCode, output };
}

type ProbeAttempt =
  | { readonly ok: true; readonly version: string; readonly exitCode: number | null; readonly rawOutput: string }
  | { readonly ok: false; readonly retry: boolean; readonly failure: VersionProbeFailure; readonly exitCode: number | null; readonly rawOutput: string };

function classifyProbeResult(result: { readonly exitCode: number | null; readonly output: string }): ProbeAttempt {
  const rawOutput = result.output;
  if (rawOutput === VERSION_EXEC_ENOENT_MARK) {
    return { ok: false, retry: false, failure: { type: 'not-found' }, exitCode: null, rawOutput };
  }
  const version = parseVersion(rawOutput);
  if (version !== null) return { ok: true, version, exitCode: result.exitCode, rawOutput };
  if (result.exitCode === 0) {
    return { ok: false, retry: true, failure: { type: 'no-version', output: rawOutput }, exitCode: 0, rawOutput };
  }
  if (typeof result.exitCode === 'number') {
    return { ok: false, retry: true, failure: { type: 'exit', code: result.exitCode }, exitCode: result.exitCode, rawOutput };
  }
  return {
    ok: false,
    retry: true,
    failure: { type: 'timeout', seconds: VERSION_PROBE_TIMEOUT_SEC },
    exitCode: null,
    rawOutput,
  };
}

async function invokeVersionOnce(runOnce: () => Promise<{ readonly exitCode: number | null; readonly output: string }>): Promise<{ readonly exitCode: number | null; readonly output: string }> {
  try {
    return await runOnce();
  } catch (error) {
    if (isEnoentError(error)) return { exitCode: null, output: VERSION_EXEC_ENOENT_MARK };
    return { exitCode: null, output: VERSION_EXEC_TIMEOUT_MARK };
  }
}

/** 시간 초과·비정상 종료·버전 미검출일 때만 최대 3회. 범위 밖 버전(파싱 성공)은 재시도하지 않는다. */
export async function runVersionProbeAttempts(
  runOnce: () => Promise<{ readonly exitCode: number | null; readonly output: string }>,
  options: { readonly sleep?: (ms: number) => Promise<void> } = {},
): Promise<ProbeAttempt> {
  const sleep = options.sleep ?? defaultSleep;
  let last: ProbeAttempt | null = null;
  for (let attempt = 0; attempt < VERSION_PROBE_MAX_ATTEMPTS; attempt += 1) {
    const classified = classifyProbeResult(await invokeVersionOnce(runOnce));
    if (classified.ok || !classified.retry) return classified;
    last = classified;
    const gap = VERSION_PROBE_GAPS_MS[attempt];
    if (attempt < VERSION_PROBE_MAX_ATTEMPTS - 1 && gap !== undefined) await sleep(gap);
  }
  return last ?? classifyProbeResult({ exitCode: null, output: VERSION_EXEC_TIMEOUT_MARK });
}

/** Grok 등 어댑터 밖 `runVersion` 경로에 같은 재시도를 씌운다. */
export function withVersionProbeRetry(runOnce: VersionRunner, sleep?: (ms: number) => Promise<void>): VersionRunner {
  return async (command, args) => {
    const probed = await runVersionProbeAttempts(() => runOnce(command, args), sleep === undefined ? {} : { sleep });
    return { exitCode: probed.exitCode, output: probed.rawOutput };
  };
}

export interface AdapterDefinition {
  readonly id: CliId;
  readonly displayName: 'Claude' | 'Codex' | 'Gemini' | 'Copilot';
  readonly executableName: string;
  readonly supportedVersions: string;
  /** 새 세션·resume 공통 기본 인자. */
  readonly baseArgs: readonly string[];
  readonly launchConstraints: readonly LaunchConstraint[];
  readonly detection: PromptDetection;
  readonly modelFlag: string;
  /** 검증·정규화된 effort → 인자. */
  effortArgs(effort: string): readonly string[];
  /** 검증된 세션 참조 → resume 인자(명령줄 맨 앞에 놓인다). */
  resumeArgs(sessionRef: string): readonly string[];
  readonly transcript: TranscriptSource;
}

/** 정의 + 의존성 → C-01 CliAdapter 구현. 모든 실행 명세는 제약 적용 → 금지 플래그 검사 → .cmd 래핑을 거친다. */
export function createAdapter(def: AdapterDefinition, deps: AdapterDeps): AiStroCliAdapter {
  const efforts = SUPPORTED_EFFORTS[def.id];
  const rule = HIGH_COST_RULES[def.id];
  const pty: PtySpawnPolicy = { useConptyDll: true, name: 'xterm-256color', cols: deps.cols ?? 120, rows: deps.rows ?? 32 };
  const comSpec = deps.comSpec ?? deps.env['ComSpec'] ?? 'cmd.exe';
  const extraArgs = deps.extraArgs?.[def.id] ?? [];

  const modelSwitch: ModelSwitchSpec = {
    mechanism: 'restart-with-resume',
    supportedEfforts: efforts,
    highCost: rule,
    resumeArgs(sessionRef) {
      assertSessionRef(sessionRef);
      return def.resumeArgs(sessionRef);
    },
    modelArgs(selection) {
      assertModelName(selection.model);
      const args: string[] = [def.modelFlag, selection.model];
      if (selection.effort !== null) {
        const effort = normalizeEffort(selection.effort);
        if (!efforts.includes(effort)) {
          throw new AdapterError('INVALID_VALUE', `${def.id}에서 지원하지 않는 effort입니다: ${JSON.stringify(selection.effort)}`);
        }
        args.push(...def.effortArgs(effort));
      }
      return args;
    },
    isHighCostUpgrade(from, to) {
      return isHighCostUpgrade(from, to, rule, efforts);
    },
  };

  const selectionArgs = (selection: ModelSelection | null): readonly string[] => (selection === null ? [] : modelSwitch.modelArgs(selection));

  function resolveExecutable(): string {
    const exe = deps.resolveExecutable(def.executableName);
    if (exe === null) throw new AdapterError('NOT_FOUND', `${def.executableName}을(를) PATH에서 찾지 못했습니다.`);
    return exe;
  }

  function build(args: readonly string[], cwd: string): CliLaunchSpec {
    const exe = resolveExecutable();
    const constrained = applyLaunchConstraints(args, def.launchConstraints, deps.platform, deps.osBuild);
    assertNoForbiddenArgs(constrained);
    const wrapped = wrapForWindows(exe, constrained, comSpec);
    const filteredEnv = Object.fromEntries(
      Object.entries(filterDriverEnvForCli(def.id, deps.env, false)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    return { command: wrapped.command, args: wrapped.args, cwd, env: filteredEnv, pty };
  }

  return {
    id: def.id,
    displayName: def.displayName,
    supportedVersions: def.supportedVersions,
    executableName: def.executableName,
    launchConstraints: def.launchConstraints,
    detection: def.detection,
    transcript: def.transcript,
    modelSwitch,
    async probeVersion() {
      let exe: string;
      try {
        exe = resolveExecutable();
      } catch (error) {
        if (error instanceof AdapterError && error.code === 'NOT_FOUND') {
          return { version: encodeVersionProbeFailure({ type: 'not-found' }), exitCode: null };
        }
        return { version: encodeVersionProbeFailure({ type: 'timeout', seconds: VERSION_PROBE_TIMEOUT_SEC }), exitCode: null };
      }
      let wrapped: { command: string; args: string[] };
      try {
        wrapped = wrapForWindows(exe, ['--version'], comSpec);
      } catch {
        // 실행 파일 경로에 cmd 메타문자가 있어 감쌀 수 없으면 예외 대신 실패 표식을 남긴다.
        return { version: encodeVersionProbeFailure({ type: 'timeout', seconds: VERSION_PROBE_TIMEOUT_SEC }), exitCode: null };
      }
      const probed = await runVersionProbeAttempts(() => deps.runVersion(wrapped.command, wrapped.args), { sleep: resolveSleep(deps) });
      if (probed.ok) return { version: probed.version, exitCode: probed.exitCode };
      return { version: encodeVersionProbeFailure(probed.failure), exitCode: probed.exitCode };
    },
    launch(_role, cwd, selection) {
      return build([...def.baseArgs, ...selectionArgs(selection), ...extraArgs], cwd);
    },
    launchResumed(_role, cwd, sessionRef, selection) {
      return build([...modelSwitch.resumeArgs(sessionRef), ...def.baseArgs, ...selectionArgs(selection), ...extraArgs], cwd);
    },
    formatTrigger(kind, taskId) {
      assertTaskId(taskId);
      return kind === 'run' ? `${taskId} 진행해` : `${taskId} 보고 확인해`;
    },
  };
}

/** 디렉터리 바로 아래에서 조건에 맞는 가장 최근 수정 파일. 읽기·수정 시각 조회 실패는 "없음"으로 격리한다. */
export async function newestFile(fs: AdapterFs, dir: string, accept: (name: string) => boolean): Promise<string | null> {
  let names: readonly string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  let best: { file: string; mtime: number } | null = null;
  for (const name of names) {
    if (!accept(name)) continue;
    const file = path.join(dir, name);
    try {
      const mtime = await fs.mtimeMs(file);
      if (mtime !== null && Number.isFinite(mtime) && (best === null || mtime > best.mtime)) best = { file, mtime };
    } catch {
      continue;
    }
  }
  return best?.file ?? null;
}
