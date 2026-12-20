/**
 * TASK-283 REQ-2: 부서별 MCP 서버와 Computer Use 데스크톱 MCP를
 * 단일 Claude `--mcp-config` JSON으로 안전 병합·기록한다.
 * API 키·비밀 원문은 JSON에 쓰지 않는다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DESKTOP_SERVER_NAME, ESTOP_ENV, LEASE_ENV, LEASE_SESSION_ENV } from '../computer-use/types';
import { getOfficialPreset } from './catalog';
import { buildRoleMcpServers, sanitizeMcpChildEnv } from './policy';
import { LOCAL_VERIFY_SERVER_ID, type BuildRoleMcpServersInput, type McpServerLaunch } from './types';

export const MCP_CONFIGS_DIR_NAME = 'mcp-configs';

export interface DesktopMcpEntry {
  readonly execPath: string;
  readonly entryScriptPath: string;
  readonly estopFilePath: string;
  readonly leaseFilePath?: string;
  readonly leaseSessionId?: string;
}

export interface WriteMergedClaudeMcpConfigInput extends BuildRoleMcpServersInput {
  readonly userDataDir: string;
  readonly computerUse: boolean;
  readonly desktopMcpEntry?: DesktopMcpEntry;
}

function isAbsoluteLocal(value: string): boolean {
  return typeof value === 'string' && path.isAbsolute(value) && !/[\u0000-\u001f\u007f]/.test(value);
}

export function roleMcpConfigHash(projectId: string, roleKey: string): string {
  return createHash('sha256').update(JSON.stringify([projectId, roleKey]), 'utf8').digest('hex').slice(0, 16);
}

function desktopLaunch(entry: DesktopMcpEntry): McpServerLaunch {
  return {
    command: entry.execPath,
    args: [entry.entryScriptPath],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      [ESTOP_ENV]: entry.estopFilePath,
      ...(typeof entry.leaseFilePath === 'string' && entry.leaseFilePath !== '' ? { [LEASE_ENV]: entry.leaseFilePath } : {}),
      ...(typeof entry.leaseSessionId === 'string' && entry.leaseSessionId !== '' ? { [LEASE_SESSION_ENV]: entry.leaseSessionId } : {}),
    },
  };
}

const SYNC_RENAME_RETRY_MS = [40, 120, 240] as const;
const SYNC_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SYNC_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(SYNC_SLEEP_BUF, 0, 0, ms);
}

function writeFileAtomicSync(destination: string, content: string): void {
  const directory = path.dirname(destination);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = path.join(directory, `.role-mcp-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    let lastError: unknown;
    for (let attempt = 0; attempt <= SYNC_RENAME_RETRY_MS.length; attempt += 1) {
      try {
        renameSync(temp, destination);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (typeof code !== 'string' || !SYNC_RENAME_RETRY_CODES.has(code) || attempt === SYNC_RENAME_RETRY_MS.length) {
          throw error;
        }
        sleepSync(SYNC_RENAME_RETRY_MS[attempt]!);
      }
    }
    if (lastError !== undefined) throw lastError;
  } finally {
    try { unlinkSync(temp); } catch { /* rename 성공이거나 파일이 없음 */ }
  }
}

export function writeMergedClaudeMcpConfig(input: WriteMergedClaudeMcpConfigInput): string | null {
  if (!isAbsoluteLocal(input.userDataDir)) throw new Error('An absolute local path is required');

  const role = buildRoleMcpServers(input);
  const mcpServers: Record<string, McpServerLaunch> = {};

  for (const [serverId, launch] of Object.entries(role.mcpServers)) {
    const spec = getOfficialPreset(serverId) ?? input.state.customServers.find((server) => server.id === serverId);
    const requiredEnv = spec?.requiredEnv ?? [];
    const baseEnv = launch.env === undefined ? undefined : sanitizeMcpChildEnv(launch.env, requiredEnv);

    if (serverId === LOCAL_VERIFY_SERVER_ID) {
      mcpServers[serverId] = baseEnv === undefined ? launch : { ...launch, env: baseEnv };
      continue;
    }

    // SEC-01: 부모 환경변수 중 정제 대상 비밀 키(requiredEnv 제외)는 빈 값으로 덮어써 자식 MCP 상속을 차단한다.
    // 비밀 원문은 절대 JSON에 기록하지 않는다.
    const kept = sanitizeMcpChildEnv(input.env, requiredEnv);
    const envOverrides: Record<string, string> = { ...(baseEnv ?? {}) };
    for (const [key, value] of Object.entries(input.env)) {
      if (value !== undefined && !Object.hasOwn(kept, key)) {
        envOverrides[key] = '';
      }
    }
    mcpServers[serverId] = Object.keys(envOverrides).length > 0 ? { ...launch, env: envOverrides } : launch;
  }

  if (input.computerUse === true && input.desktopMcpEntry !== undefined) {
    const entry = input.desktopMcpEntry;
    for (const value of [entry.execPath, entry.entryScriptPath, entry.estopFilePath]) {
      if (!isAbsoluteLocal(value)) throw new Error('An absolute local path is required');
    }
    const rawDesktop = desktopLaunch(entry);
    const safeDesktopEnv = rawDesktop.env === undefined ? undefined : sanitizeMcpChildEnv(rawDesktop.env, []);
    mcpServers[DESKTOP_SERVER_NAME] = safeDesktopEnv === undefined ? rawDesktop : { ...rawDesktop, env: safeDesktopEnv };
  }

  if (Object.keys(mcpServers).length === 0) return null;

  const destination = path.join(
    input.userDataDir,
    MCP_CONFIGS_DIR_NAME,
    `role-${roleMcpConfigHash(input.projectId, input.roleKey)}.json`,
  );
  writeFileAtomicSync(destination, `${JSON.stringify({ mcpServers }, null, 2)}\n`);
  return destination;
}
