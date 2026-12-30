/**
 * TASK-280 REQ-2: `%APPDATA%\AI-Stro\mcp-toolbox.json` 영속 저장소.
 * 손상 JSON은 백업 후 전원 OFF 기본 상태로 fail-closed 복구한다.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';
import { getOfficialPreset } from './catalog';
import {
  CUSTOM_SERVER_ID_PATTERN,
  emptyMcpToolboxState,
  ENV_NAME_PATTERN,
  isOfficialPresetId,
  isRecord,
  MCP_TOOLBOX_FILE_NAME,
  MCP_TOOLBOX_SCHEMA_VERSION,
  OFFICIAL_PRESET_IDS,
  SHELL_META,
  type CustomServerSpec,
  type McpToolboxState,
} from './types';

export interface McpToolboxStoreDeps {
  readonly userDataDir: string;
  readonly onError?: (scope: string, error: unknown) => void;
}

export interface StoreOk {
  readonly ok: true;
  readonly state: McpToolboxState;
  readonly error: null;
}

export interface StoreFail {
  readonly ok: false;
  readonly state: McpToolboxState;
  readonly error: string;
}

export type StoreResult = StoreOk | StoreFail;

export interface McpToolboxStore {
  readonly filePath: string;
  readState(): Promise<McpToolboxState>;
  setServerEnabled(serverId: string, enabled: boolean): Promise<StoreResult>;
  addCustomServer(spec: CustomServerSpec): Promise<StoreResult>;
  removeCustomServer(serverId: string): Promise<StoreResult>;
  setRoleBindings(projectId: string, roleKey: string, serverIds: readonly string[]): Promise<StoreResult>;
  lastRecovery(): { readonly backupFile: string | null; readonly at: string } | null;
}

function ok(state: McpToolboxState): StoreOk {
  return { ok: true, state, error: null };
}

function fail(state: McpToolboxState, error: string): StoreFail {
  return { ok: false, state, error };
}

function isSafeToken(value: string): boolean {
  return value.length > 0 && value.length <= 512 && !SHELL_META.test(value);
}

export function validateCustomServerSpec(spec: CustomServerSpec, existingIds: ReadonlySet<string>): string | null {
  if (!CUSTOM_SERVER_ID_PATTERN.test(spec.id)) return '서버 ID 형식이 올바르지 않습니다.';
  if (isOfficialPresetId(spec.id) || existingIds.has(spec.id)) return '이미 있는 서버 ID입니다.';
  if (!isSafeToken(spec.command)) return '실행 파일에 허용되지 않는 문자가 있습니다.';
  if (!Array.isArray(spec.args) || spec.args.length > 32) return '인자가 올바르지 않습니다.';
  for (const arg of spec.args) {
    if (typeof arg !== 'string' || !isSafeToken(arg)) return '인자에 허용되지 않는 문자가 있습니다.';
  }
  if (!Array.isArray(spec.requiredEnv) || spec.requiredEnv.length > 16) return '환경변수 목록이 올바르지 않습니다.';
  for (const name of spec.requiredEnv) {
    if (typeof name !== 'string' || !ENV_NAME_PATTERN.test(name) || name.length > 64) {
      return '환경변수 이름이 올바르지 않습니다.';
    }
  }
  if (typeof spec.hasWriteTools !== 'boolean') return '쓰기 도구 여부가 올바르지 않습니다.';
  return null;
}

function parseCustom(value: unknown): CustomServerSpec | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.command !== 'string') return null;
  if (!Array.isArray(value.args) || !value.args.every((arg) => typeof arg === 'string')) return null;
  if (!Array.isArray(value.requiredEnv) || !value.requiredEnv.every((name) => typeof name === 'string')) return null;
  if (typeof value.hasWriteTools !== 'boolean') return null;
  const spec: CustomServerSpec = {
    id: value.id,
    command: value.command,
    args: value.args,
    requiredEnv: value.requiredEnv,
    hasWriteTools: value.hasWriteTools,
  };
  return validateCustomServerSpec(spec, new Set()) === null && !isOfficialPresetId(spec.id) ? spec : null;
}

function parseEnabled(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  const enabled: Record<string, boolean> = {};
  for (const [id, flag] of Object.entries(value)) {
    if (typeof flag === 'boolean' && (isOfficialPresetId(id) || CUSTOM_SERVER_ID_PATTERN.test(id))) {
      enabled[id] = flag;
    }
  }
  return enabled;
}

function parseBindings(value: unknown): Record<string, Record<string, readonly string[]>> {
  if (!isRecord(value)) return {};
  const bindings: Record<string, Record<string, readonly string[]>> = {};
  for (const [projectId, roles] of Object.entries(value)) {
    if (typeof projectId !== 'string' || projectId.length === 0 || projectId.length > 128 || !isRecord(roles)) continue;
    const byRole: Record<string, readonly string[]> = {};
    for (const [roleKey, ids] of Object.entries(roles)) {
      if (typeof roleKey !== 'string' || roleKey.length === 0 || roleKey.length > 128) continue;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) continue;
      byRole[roleKey] = [...new Set(ids.filter((id) => isOfficialPresetId(id) || CUSTOM_SERVER_ID_PATTERN.test(id)))];
    }
    bindings[projectId] = byRole;
  }
  return bindings;
}

function parseState(value: unknown): McpToolboxState | null {
  if (!isRecord(value) || value.version !== MCP_TOOLBOX_SCHEMA_VERSION) return null;
  const customRaw = Array.isArray(value.customServers) ? value.customServers : null;
  if (customRaw === null) return null;
  const seen = new Set<string>();
  const customServers: CustomServerSpec[] = [];
  for (const item of customRaw) {
    const spec = parseCustom(item);
    if (spec === null || seen.has(spec.id)) return null;
    seen.add(spec.id);
    customServers.push(spec);
  }
  return {
    version: MCP_TOOLBOX_SCHEMA_VERSION,
    enabled: parseEnabled(value.enabled),
    customServers,
    roleBindings: parseBindings(value.roleBindings),
  };
}

function knownIds(state: McpToolboxState): Set<string> {
  return new Set([...OFFICIAL_PRESET_IDS, ...state.customServers.map((server) => server.id)]);
}

function stripUnknownEnabled(state: McpToolboxState): McpToolboxState {
  const known = knownIds(state);
  const enabled: Record<string, boolean> = {};
  for (const [id, flag] of Object.entries(state.enabled)) {
    if (known.has(id) && flag === true) enabled[id] = true;
  }
  const roleBindings: Record<string, Record<string, readonly string[]>> = {};
  for (const [projectId, roles] of Object.entries(state.roleBindings)) {
    const byRole: Record<string, readonly string[]> = {};
    for (const [roleKey, ids] of Object.entries(roles ?? {})) {
      byRole[roleKey] = ids.filter((id) => known.has(id));
    }
    roleBindings[projectId] = byRole;
  }
  return { ...state, enabled, roleBindings };
}

export function createMcpToolboxStore(deps: McpToolboxStoreDeps): McpToolboxStore {
  const filePath = path.join(deps.userDataDir, MCP_TOOLBOX_FILE_NAME);
  let queue: Promise<unknown> = Promise.resolve();
  let recovery: { readonly backupFile: string | null; readonly at: string } | null = null;

  const onError = (scope: string, error: unknown) => {
    try { deps.onError?.(scope, error); } catch { /* 오류 보고가 저장을 막지 않는다 */ }
  };

  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.catch(() => undefined).then(run);
    queue = next;
    return next;
  }

  async function persist(state: McpToolboxState): Promise<void> {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFileAtomically(filePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  async function backupCorrupt(bytes: Buffer): Promise<string> {
    const backupFile = path.join(
      path.dirname(filePath),
      `mcp-toolbox.corrupt-${Date.now()}-${randomUUID()}.json`,
    );
    try {
      await writeFile(backupFile, bytes, { flag: 'wx', mode: 0o600 });
      return backupFile;
    } catch (error) {
      onError('mcp-toolbox.backup', error);
      throw new Error('손상된 도구함 설정을 백업하지 못했습니다.', { cause: error });
    }
  }

  async function loadUnlocked(): Promise<McpToolboxState> {
    let raw: Buffer;
    try {
      raw = await readFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return emptyMcpToolboxState();
      onError('mcp-toolbox.read', error);
      throw error;
    }
    try {
      const parsed = parseState(JSON.parse(raw.toString('utf8')) as unknown);
      if (parsed === null) throw new Error('invalid-shape');
      return stripUnknownEnabled(parsed);
    } catch {
      onError('mcp-toolbox.corrupt', new Error('도구함 설정 형식이 올바르지 않습니다.'));
      const backupFile = await backupCorrupt(raw);
      const state = emptyMcpToolboxState();
      recovery = { backupFile, at: new Date().toISOString() };
      try { await persist(state); }
      catch (saveError) {
        onError('mcp-toolbox.recover', saveError);
        throw saveError;
      }
      return state;
    }
  }

  async function mutate(update: (current: McpToolboxState) => StoreResult): Promise<StoreResult> {
    return serialized(async () => {
      const current = await loadUnlocked();
      const result = update(current);
      if (!result.ok) return result;
      try {
        await persist(result.state);
        return result;
      } catch (error) {
        onError('mcp-toolbox.save', error);
        return fail(current, '도구함 상태를 저장하지 못했습니다.');
      }
    });
  }

  return {
    filePath,
    readState: () => serialized(loadUnlocked),
    lastRecovery: () => recovery,
    setServerEnabled(serverId, enabled) {
      return mutate((current) => {
        if (!knownIds(current).has(serverId)) return fail(current, '알 수 없는 서버입니다.');
        if (typeof enabled !== 'boolean') return fail(current, '사용 여부 값이 올바르지 않습니다.');
        const nextEnabled = { ...current.enabled };
        if (enabled) nextEnabled[serverId] = true;
        else delete nextEnabled[serverId];
        return ok({ ...current, enabled: nextEnabled });
      });
    },
    addCustomServer(spec) {
      return mutate((current) => {
        const existing = new Set(current.customServers.map((server) => server.id));
        const error = validateCustomServerSpec(spec, existing);
        if (error !== null) return fail(current, error);
        const custom: CustomServerSpec = {
          id: spec.id,
          command: spec.command,
          args: [...spec.args],
          requiredEnv: [...spec.requiredEnv],
          hasWriteTools: spec.hasWriteTools,
        };
        return ok({ ...current, customServers: [...current.customServers, custom] });
      });
    },
    removeCustomServer(serverId) {
      return mutate((current) => {
        if (isOfficialPresetId(serverId)) return fail(current, '공식 프리셋은 삭제할 수 없습니다.');
        if (!current.customServers.some((server) => server.id === serverId)) {
          return fail(current, '알 수 없는 서버입니다.');
        }
        const enabled = { ...current.enabled };
        delete enabled[serverId];
        const roleBindings: Record<string, Record<string, readonly string[]>> = {};
        for (const [projectId, roles] of Object.entries(current.roleBindings)) {
          const byRole: Record<string, readonly string[]> = {};
          for (const [roleKey, ids] of Object.entries(roles ?? {})) {
            byRole[roleKey] = ids.filter((id) => id !== serverId);
          }
          roleBindings[projectId] = byRole;
        }
        return ok({
          ...current,
          enabled,
          customServers: current.customServers.filter((server) => server.id !== serverId),
          roleBindings,
        });
      });
    },
    setRoleBindings(projectId, roleKey, serverIds) {
      return mutate((current) => {
        if (typeof projectId !== 'string' || projectId.trim().length === 0 || projectId.length > 128) {
          return fail(current, '프로젝트 ID가 올바르지 않습니다.');
        }
        if (typeof roleKey !== 'string' || roleKey.trim().length === 0 || roleKey.length > 128) {
          return fail(current, '부서 키가 올바르지 않습니다.');
        }
        if (!Array.isArray(serverIds) || serverIds.length > 32) return fail(current, '서버 목록이 올바르지 않습니다.');
        const known = knownIds(current);
        const unique: string[] = [];
        for (const id of serverIds) {
          if (typeof id !== 'string' || !known.has(id)) return fail(current, '알 수 없는 서버입니다.');
          if (!unique.includes(id)) unique.push(id);
        }
        const project = { ...(current.roleBindings[projectId] ?? {}) };
        project[roleKey] = unique;
        return ok({ ...current, roleBindings: { ...current.roleBindings, [projectId]: project } });
      });
    },
  };
}

export function isServerKnown(state: McpToolboxState, serverId: string): boolean {
  return getOfficialPreset(serverId) !== undefined || state.customServers.some((server) => server.id === serverId);
}
