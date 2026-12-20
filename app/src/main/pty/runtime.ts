import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliId } from '../../../contracts/cli-adapter';
import { VERSION_PROBE_TIMEOUT_MS, versionExecResultFromCallback } from '../adapters/base';
import { createAdapterRegistry } from '../adapters/index';
import { nodeAdapterFs } from '../adapters/node-fs';
import type { AdapterDeps, VersionRunner } from '../adapters/types';
import { buildChildEnv, getPathValue } from './env';
import { createTaskkillTreeKiller } from './kill-tree';
import { nodePtySpawn } from './node-pty-spawn';
import { readRegistryPathDirs } from './registry-path';
import { createExecutableResolver } from './resolve';
import { PtySessionManager, type SessionEvents } from './session-manager';
import type { ExecFileLike } from './types';

const EXEC_TIMEOUT_MS = 10_000;

/** os.release() "10.0.19045" → 19045. */
export function windowsBuild(release: string): number | null {
  const m = /^\d+\.\d+\.(\d+)/.exec(release);
  return m?.[1] === undefined ? null : Number(m[1]);
}

/** %SystemRoot%\\System32\\<exe> 절대 경로(현재 폴더의 같은 이름 실행 파일 하이재킹 방지). */
export function system32Path(env: Readonly<Record<string, string | undefined>>, exe: string): string {
  const root = env['SystemRoot'] ?? env['SYSTEMROOT'];
  return path.join(root !== undefined && path.win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', exe);
}

/** ComSpec은 절대 경로의 cmd.exe일 때만 믿고, 아니면 System32\\cmd.exe. */
export function resolveComSpec(env: Readonly<Record<string, string | undefined>>): string {
  const comSpec = env['ComSpec'] ?? env['COMSPEC'];
  if (comSpec !== undefined && path.win32.isAbsolute(comSpec) && /[\\/]cmd\.exe$/i.test(comSpec)) return comSpec;
  return system32Path(env, 'cmd.exe');
}

/** 셸 없이(execFile) 실행. 비정상 종료는 예외. */
const execFileText: ExecFileLike = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: EXEC_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout });
    });
  });

/** `--version` 전용. 출력(stdout+stderr)과 종료 코드만 돌려준다. 재시도는 어댑터 probeVersion이 한다. */
const runVersion: VersionRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: VERSION_PROBE_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve(versionExecResultFromCallback(error, stdout, stderr));
    });
  });

function isFile(p: string): boolean {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

export interface PtyRuntimeOptions {
  readonly events?: Partial<SessionEvents>;
  readonly extraArgs?: Partial<Record<CliId, readonly string[]>>;
}

/** 운영 배선: 레지스트리 PATH 병합 env → 실행 파일 탐색 → 어댑터 → node-pty 세션 관리자. */
export async function createPtyRuntime(options: PtyRuntimeOptions = {}): Promise<PtySessionManager> {
  const platform = process.platform;
  const registryDirs = platform === 'win32' ? await readRegistryPathDirs(execFileText, process.env, system32Path(process.env, 'reg.exe')) : [];
  const env = buildChildEnv(process.env, registryDirs, platform);
  const dirs = getPathValue(env, platform).split(path.delimiter);
  const pathExt = platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD') : '';
  const deps: AdapterDeps = {
    resolveExecutable: createExecutableResolver(dirs, isFile, pathExt),
    platform,
    osBuild: platform === 'win32' ? windowsBuild(os.release()) : null,
    homeDir: os.homedir(),
    env,
    comSpec: resolveComSpec(env),
    fs: nodeAdapterFs,
    runVersion,
    ...(options.extraArgs === undefined ? {} : { extraArgs: options.extraArgs }),
  };
  return new PtySessionManager({
    spawn: nodePtySpawn,
    killTree: createTaskkillTreeKiller(execFileText, platform === 'win32' ? system32Path(env, 'taskkill.exe') : 'taskkill.exe'),
    adapters: createAdapterRegistry(deps),
    ...(options.events === undefined ? {} : { events: options.events }),
  });
}
