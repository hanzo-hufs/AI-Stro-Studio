import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { HeadFailoverStatus, RoleFailoverScope } from '../../../contracts/ipc-channels';
import { writeFileAtomically } from '../projects/atomic-file';
import { redactHandoverText } from './brief-builder';

/** 이전 앱이 쓴 4종·5종 기록도 그대로 읽힌다(`deepseek`·`grok`는 새 값일 뿐 필수 필드가 아니다). */
const CLI_IDS = ['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok'] as const satisfies readonly CliId[];
const STORE_SCHEMA_VERSION = 2 as const;
const modelSelectionSchema = z.object({
  model: z.string(),
  effort: z.string().nullable(),
}).strict();

const HEAD_STATUSES = ['normal', 'takeover-pending', 'acting', 'return-pending', 'all-exhausted'] as const satisfies readonly HeadFailoverStatus[];

/** v1 디스크 전용(이관 입력). 옛 Head 전용 계약 타입은 쓰지 않는다. */
const v1HeadStateSchema = z.object({
  projectId: z.string().min(1),
  status: z.enum(HEAD_STATUSES),
  originalHeadCli: z.enum(CLI_IDS),
  originalHeadRoleKey: z.string().min(1),
  actingCli: z.enum(CLI_IDS).nullable(),
  actingRoleKey: z.string().nullable(),
  actingSessionId: z.string().nullable(),
  actingModel: modelSelectionSchema.nullable(),
  activeHeadRoleKey: z.string().min(1),
  reason: z.string().nullable(),
  originalResetsAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
}).strict().superRefine((state, context) => {
  if (state.actingCli && state.actingRoleKey !== `head-acting:${state.actingCli}`) {
    context.addIssue({ code: 'custom', message: '대행 Head 슬롯 키가 CLI와 일치하지 않습니다.' });
  }
});

export interface BodyFailoverState {
  readonly originalRoleKey: string;
  readonly originalCli: CliId;
  readonly status: 'acting' | 'return-pending';
  readonly actingCli: CliId;
  readonly actingRoleKey: string;
  readonly actingSessionId: string;
  readonly actingModel: ModelSelection;
  readonly reason: string | null;
  readonly updatedAt: string;
}

const v1BodyStateSchema = z.object({
  originalRoleKey: z.string().min(1),
  originalCli: z.enum(CLI_IDS),
  status: z.enum(['acting', 'return-pending']),
  actingCli: z.enum(CLI_IDS),
  actingRoleKey: z.string().min(1),
  actingSessionId: z.string().min(1),
  actingModel: modelSelectionSchema,
  reason: z.string().nullable(),
  updatedAt: z.string(),
}).strict().superRefine((state, context) => {
  if (state.actingRoleKey !== `body-acting:${state.originalRoleKey}:${state.actingCli}`) {
    context.addIssue({ code: 'custom', message: '대행 Body 슬롯 키가 원래 역할 또는 CLI와 일치하지 않습니다.' });
  }
});

const v1ProjectStateSchema = z.object({
  head: v1HeadStateSchema.nullable(),
  bodyFailovers: z.record(z.string(), v1BodyStateSchema),
}).strict();

export interface PersistedRoleFailover {
  readonly scope: RoleFailoverScope;
  readonly roleKey: string;
  readonly originalCli: CliId;
  readonly status: HeadFailoverStatus;
  readonly actingCli: CliId | null;
  readonly actingModel: ModelSelection | null;
  readonly actingSessionId: string | null;
  readonly actingProviderSessionKey: string | null;
  readonly originalModel: ModelSelection | null;
  readonly hotSwapped: boolean;
  readonly reason: string | null;
  readonly originalResetsAt: string | null;
  readonly startedAt: string | null;
  readonly updatedAt: string;
}

const persistedRoleSchema = z.object({
  scope: z.enum(['Head', 'Body']),
  roleKey: z.string().min(1),
  originalCli: z.enum(CLI_IDS),
  status: z.enum(HEAD_STATUSES),
  actingCli: z.enum(CLI_IDS).nullable(),
  actingModel: modelSelectionSchema.nullable(),
  actingSessionId: z.string().nullable(),
  actingProviderSessionKey: z.string().nullable(),
  originalModel: modelSelectionSchema.nullable(),
  hotSwapped: z.boolean(),
  reason: z.string().nullable(),
  originalResetsAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
}).strict().superRefine((state, context) => {
  if (state.roleKey !== state.roleKey.trim()) {
    context.addIssue({ code: 'custom', message: 'roleKey는 비어 있을 수 없습니다.' });
  }
  if (state.actingCli && state.actingProviderSessionKey === `head-acting:${state.actingCli}` && state.scope !== 'Head') {
    context.addIssue({ code: 'custom', message: '대행 Head 슬롯 키가 Body 기록에 있습니다.' });
  }
  if (state.scope === 'Head' && state.actingCli && state.actingProviderSessionKey !== `head-acting:${state.actingCli}`) {
    context.addIssue({ code: 'custom', message: '대행 Head 슬롯 키가 CLI와 일치하지 않습니다.' });
  }
  if (state.scope === 'Body' && state.actingCli
    && state.actingProviderSessionKey !== `body-acting:${state.roleKey}:${state.actingCli}`) {
    context.addIssue({ code: 'custom', message: '대행 Body 슬롯 키가 원래 역할 또는 CLI와 일치하지 않습니다.' });
  }
});

const projectStateSchema = z.object({
  roleFailovers: z.record(z.string(), persistedRoleSchema),
}).strict();

function projectKeysMatch(_id: string, project: z.infer<typeof projectStateSchema>): boolean {
  return Object.entries(project.roleFailovers).every(([key, role]) => role.roleKey === key);
}

const storeSchema = z.object({
  schemaVersion: z.literal(STORE_SCHEMA_VERSION),
  projects: z.record(z.string(), projectStateSchema),
}).strict().refine(snapshot => Object.entries(snapshot.projects).every(([id, project]) => projectKeysMatch(id, project)));

const v1StoreSchema = z.object({
  schemaVersion: z.literal(1),
  projects: z.record(z.string(), v1ProjectStateSchema),
}).strict().refine(snapshot => Object.entries(snapshot.projects).every(([id, project]) =>
  (project.head === null || project.head.projectId === id)
  && Object.entries(project.bodyFailovers).every(([key, body]) => body.originalRoleKey === key)));

const handoverLogEntrySchema = z.object({
  timestamp: z.string().min(1).max(64),
  scope: z.enum(['Head', 'Body']),
  event: z.enum(['takeover', 'return', 'takeover-failed', 'return-failed']),
  originalCli: z.enum(CLI_IDS),
  actingCli: z.enum(CLI_IDS),
  reason: z.string().max(1_000),
}).strict();

export type HeadFailoverProjectState = z.infer<typeof projectStateSchema>;
export type HeadFailoverStoreSnapshot = z.infer<typeof storeSchema>;
export interface FailoverStoreRecovery {
  readonly mode: 'previous' | 'salvaged' | 'empty';
  readonly backupFile: string | null;
  readonly projects: number;
  readonly at: string;
}

const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.then(operation, operation);
  queues.set(key, current);
  const release = () => {
    if (queues.get(key) === current) queues.delete(key);
  };
  void current.then(release, release);
  return current;
}

function emptySnapshot(): HeadFailoverStoreSnapshot {
  return { schemaVersion: STORE_SCHEMA_VERSION, projects: {} };
}

function emptyProject(): HeadFailoverProjectState {
  return { roleFailovers: {} };
}

function hotSwappedOf(status: HeadFailoverStatus): boolean {
  return status === 'acting' || status === 'return-pending';
}

function fromV1Head(head: z.infer<typeof v1HeadStateSchema>): PersistedRoleFailover {
  return {
    scope: 'Head',
    roleKey: head.originalHeadRoleKey,
    originalCli: head.originalHeadCli,
    status: head.status,
    actingCli: head.actingCli,
    actingModel: head.actingModel,
    actingSessionId: head.actingSessionId,
    actingProviderSessionKey: head.actingRoleKey,
    originalModel: null,
    hotSwapped: hotSwappedOf(head.status),
    reason: head.reason,
    originalResetsAt: head.originalResetsAt,
    startedAt: head.startedAt,
    updatedAt: head.updatedAt,
  };
}

function fromV1Body(body: BodyFailoverState): PersistedRoleFailover {
  return {
    scope: 'Body',
    roleKey: body.originalRoleKey,
    originalCli: body.originalCli,
    status: body.status,
    actingCli: body.actingCli,
    actingModel: body.actingModel,
    actingSessionId: body.actingSessionId,
    actingProviderSessionKey: body.actingRoleKey,
    originalModel: null,
    hotSwapped: true,
    reason: body.reason,
    originalResetsAt: null,
    startedAt: null,
    updatedAt: body.updatedAt,
  };
}

function migrateV1Project(project: z.infer<typeof v1ProjectStateSchema>): HeadFailoverProjectState {
  const roleFailovers: Record<string, PersistedRoleFailover> = {};
  if (project.head !== null) roleFailovers[project.head.originalHeadRoleKey] = fromV1Head(project.head);
  for (const [key, body] of Object.entries(project.bodyFailovers)) {
    if (roleFailovers[key] === undefined) roleFailovers[key] = fromV1Body(body);
  }
  return { roleFailovers };
}

function migrateV1Store(snapshot: z.infer<typeof v1StoreSchema>): HeadFailoverStoreSnapshot {
  const projects: Record<string, HeadFailoverProjectState> = {};
  for (const [id, project] of Object.entries(snapshot.projects)) projects[id] = migrateV1Project(project);
  return { schemaVersion: STORE_SCHEMA_VERSION, projects };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function storePaths(userDataDir: string): { readonly directory: string; readonly file: string; readonly queueKey: string } {
  const directory = path.resolve(userDataDir);
  return {
    directory,
    file: path.join(directory, 'head-failover.json'),
    queueKey: process.platform === 'win32' ? directory.toLowerCase() : directory,
  };
}

export function createHeadFailoverStateStore(input: { readonly userDataDir: string }) {
  const paths = storePaths(input.userDataDir);
  const previousFile = path.join(paths.directory, 'head-failover.prev.json');
  let recovery: FailoverStoreRecovery | null = null;
  let backupFailure: { readonly at: string } | null = null;

  async function persist(snapshot: HeadFailoverStoreSnapshot): Promise<void> {
    const validated = storeSchema.parse(snapshot);
    await fs.mkdir(paths.directory, { recursive: true, mode: 0o700 });
    await writeFileAtomically(paths.file, `${JSON.stringify(validated, null, 2)}\n`);
  }

  function parse(bytes: Uint8Array): unknown {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return null; }
  }

  function parseSnapshot(value: unknown): HeadFailoverStoreSnapshot | null {
    const v2 = storeSchema.safeParse(value);
    if (v2.success) return v2.data;
    const v1 = v1StoreSchema.safeParse(value);
    return v1.success ? migrateV1Store(v1.data) : null;
  }

  async function readPrevious() {
    try {
      const parsed = parse(await fs.readFile(previousFile));
      const snapshot = parseSnapshot(parsed);
      return snapshot === null ? { success: false as const, data: undefined } : { success: true as const, data: snapshot };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  function salvageRole(raw: unknown, key: string, earlier?: PersistedRoleFailover): PersistedRoleFailover | undefined {
    const v2 = persistedRoleSchema.safeParse(raw);
    if (v2.success && v2.data.roleKey === key) return v2.data;
    const v1Body = v1BodyStateSchema.safeParse(raw);
    if (v1Body.success && v1Body.data.originalRoleKey === key) return fromV1Body(v1Body.data);
    const v1Head = v1HeadStateSchema.safeParse(raw);
    if (v1Head.success && v1Head.data.originalHeadRoleKey === key) return fromV1Head(v1Head.data);
    return earlier;
  }

  function salvageProject(id: string, raw: unknown, earlier?: HeadFailoverProjectState): HeadFailoverProjectState | undefined {
    const intact = projectStateSchema.safeParse(raw);
    if (intact.success && projectKeysMatch(id, intact.data)) return intact.data;
    const v1Intact = v1ProjectStateSchema.safeParse(raw);
    if (v1Intact.success && (v1Intact.data.head === null || v1Intact.data.head.projectId === id)
      && Object.entries(v1Intact.data.bodyFailovers).every(([key, body]) => body.originalRoleKey === key)) {
      return migrateV1Project(v1Intact.data);
    }
    const partial = z.object({
      roleFailovers: z.unknown().optional(),
      head: z.unknown().optional(),
      bodyFailovers: z.unknown().optional(),
    }).safeParse(raw);
    if (!partial.success) return earlier;
    const roles = new Map<string, PersistedRoleFailover>(Object.entries(earlier?.roleFailovers ?? {}));
    const parsedHead = v1HeadStateSchema.nullable().safeParse(partial.data.head);
    if (parsedHead.success && parsedHead.data !== null && parsedHead.data.projectId === id) {
      roles.set(parsedHead.data.originalHeadRoleKey, fromV1Head(parsedHead.data));
    } else if (parsedHead.success && parsedHead.data === null) {
      for (const [key, role] of [...roles]) if (role.scope === 'Head') roles.delete(key);
    }
    const rawV2 = z.record(z.string(), z.unknown()).safeParse(partial.data.roleFailovers);
    if (rawV2.success) {
      const next = new Map<string, PersistedRoleFailover>();
      for (const [key, rawRole] of Object.entries(rawV2.data)) {
        const trusted = salvageRole(rawRole, key, roles.get(key));
        if (trusted) next.set(key, trusted);
      }
      return next.size > 0 || earlier ? { roleFailovers: Object.fromEntries(next) } : undefined;
    }
    const rawBodies = z.record(z.string(), z.unknown()).safeParse(partial.data.bodyFailovers);
    if (rawBodies.success) {
      for (const [key, rawBody] of Object.entries(rawBodies.data)) {
        const trusted = salvageRole(rawBody, key, roles.get(key));
        if (trusted) roles.set(key, trusted);
        else roles.delete(key);
      }
    }
    if (earlier || roles.size > 0) return { roleFailovers: Object.fromEntries(roles) };
    return undefined;
  }

  function salvage(value: unknown, previous = emptySnapshot()): HeadFailoverStoreSnapshot {
    const container = z.object({
      schemaVersion: z.union([z.literal(1), z.literal(STORE_SCHEMA_VERSION)]),
      projects: z.record(z.string(), z.unknown()),
    }).safeParse(value);
    if (!container.success) return previous;
    const projects = new Map(Object.entries(previous.projects));
    for (const [id, raw] of Object.entries(container.data.projects)) {
      const recovered = salvageProject(id, raw, projects.get(id));
      if (recovered) projects.set(id, recovered);
    }
    return { schemaVersion: STORE_SCHEMA_VERSION, projects: Object.fromEntries(projects) };
  }

  async function loadUnlocked(): Promise<{ snapshot: HeadFailoverStoreSnapshot; validatedBytes?: Uint8Array; migrated?: boolean }> {
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(paths.file);
    } catch (error) {
      if (!isMissing(error)) throw error;
      const earlier = await readPrevious();
      const snapshot = earlier?.success ? earlier.data : emptySnapshot();
      if (earlier !== null) {
        await persist(snapshot);
        recovery = { mode: earlier.success ? 'previous' : 'empty', backupFile: null,
          projects: Object.keys(snapshot.projects).length, at: new Date().toISOString() };
      }
      return { snapshot };
    }

    const parsed = parse(bytes);
    const v2 = storeSchema.safeParse(parsed);
    if (v2.success) return { snapshot: v2.data, validatedBytes: bytes };
    const v1 = v1StoreSchema.safeParse(parsed);
    if (v1.success) {
      const snapshot = migrateV1Store(v1.data);
      try { await writeFileAtomically(previousFile, bytes); }
      catch { backupFailure = { at: new Date().toISOString() }; }
      await persist(snapshot);
      return { snapshot, validatedBytes: bytes, migrated: true };
    }

    const backupFile = `head-failover.corrupt-${Date.now()}-${randomUUID()}.json`;
    const previous = await readPrevious();
    const snapshot = salvage(parsed, previous?.success ? previous.data : undefined);
    const projects = Object.keys(snapshot.projects).length;
    const mode = previous?.success ? 'previous' : projects > 0 ? 'salvaged' : 'empty';
    await writeFileAtomically(path.join(paths.directory, backupFile), bytes);
    await persist(snapshot);
    recovery = { mode, backupFile, projects, at: new Date().toISOString() };
    return { snapshot };
  }

  function updateProject(
    projectId: string,
    update: (current: HeadFailoverProjectState) => HeadFailoverProjectState,
  ): Promise<HeadFailoverProjectState> {
    if (!projectId.trim()) return Promise.reject(new TypeError('projectId는 비어 있을 수 없습니다.'));
    return enqueue(paths.queueKey, async () => {
      const { snapshot: current, validatedBytes } = await loadUnlocked();
      const nextProject = update(current.projects[projectId] ?? emptyProject());
      const next: HeadFailoverStoreSnapshot = {
        schemaVersion: STORE_SCHEMA_VERSION,
        projects: { ...current.projects, [projectId]: nextProject },
      };
      if (validatedBytes !== undefined) {
        try { await writeFileAtomically(previousFile, validatedBytes); }
        catch { backupFailure = { at: new Date().toISOString() }; }
      }
      await persist(next);
      return nextProject;
    });
  }

  return {
    lastRecovery: () => recovery,
    lastBackupFailure: () => backupFailure,
    load(): Promise<HeadFailoverStoreSnapshot> {
      return enqueue(paths.queueKey, async () => (await loadUnlocked()).snapshot);
    },
    getProject(projectId: string): Promise<HeadFailoverProjectState> {
      return enqueue(paths.queueKey, async () => {
        const { snapshot } = await loadUnlocked();
        return snapshot.projects[projectId] ?? emptyProject();
      });
    },
    async getRoleFailovers(projectId: string): Promise<Readonly<Record<string, PersistedRoleFailover>>> {
      return (await this.getProject(projectId)).roleFailovers;
    },
    setRoleFailover(
      projectId: string,
      roleKey: string,
      state: PersistedRoleFailover | null,
    ): Promise<HeadFailoverProjectState> {
      if (!roleKey.trim()) return Promise.reject(new TypeError('roleKey는 비어 있을 수 없습니다.'));
      if (state && state.roleKey !== roleKey) {
        return Promise.reject(new TypeError('역할 상태의 roleKey가 저장 대상과 일치하지 않습니다.'));
      }
      const validated = state ? persistedRoleSchema.parse(state) : null;
      return updateProject(projectId, (current) => {
        const roleFailovers = { ...current.roleFailovers };
        if (validated) roleFailovers[roleKey] = validated;
        else delete roleFailovers[roleKey];
        return { ...current, roleFailovers };
      });
    },
  };
}

export interface HandoverLogEntry {
  readonly timestamp: string;
  readonly scope: 'Head' | 'Body';
  readonly event: 'takeover' | 'return' | 'takeover-failed' | 'return-failed';
  readonly originalCli: CliId;
  readonly actingCli: CliId;
  readonly reason: string;
}

function assertContained(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('HANDOVER_LOG.md 경로가 프로젝트 루트 밖을 가리킵니다.');
  }
}

function logCell(value: string): string {
  return redactHandoverText(value).replace(/[\r\n|]/g, ' ').slice(0, 500);
}

export async function appendHandoverLog(input: {
  readonly projectRoot: string;
  readonly entry: HandoverLogEntry;
}): Promise<void> {
  const entry = handoverLogEntrySchema.parse(input.entry);
  const root = await fs.realpath(input.projectRoot);
  const hubDir = path.join(root, '_ai_hub');
  const planDir = path.join(hubDir, '00_plan');

  for (const directory of [hubDir, planDir]) {
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('HANDOVER_LOG.md의 상위 경로에 심볼릭 링크 또는 디렉터리가 아닌 항목이 있습니다.');
    }
  }

  const realPlanDir = await fs.realpath(planDir);
  assertContained(root, realPlanDir);
  if (path.resolve(realPlanDir) !== path.resolve(planDir)) {
    throw new Error('HANDOVER_LOG.md의 상위 경로가 실제 프로젝트 경로와 일치하지 않습니다.');
  }

  const file = path.join(realPlanDir, 'HANDOVER_LOG.md');
  const line = `| ${logCell(entry.timestamp)} | ${entry.scope} | ${entry.event} | ${entry.originalCli} | ${entry.actingCli} | ${logCell(entry.reason)} |\n`;
  const header = '| timestamp | scope | event | originalCli | actingCli | reason |\n| :--- | :--- | :--- | :--- | :--- | :--- |\n';
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
  const key = process.platform === 'win32' ? file.toLowerCase() : file;

  await enqueue(key, async () => {
    let hasFile = false;
    try {
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('HANDOVER_LOG.md가 일반 파일이 아닙니다.');
      }
      const realFile = await fs.realpath(file);
      assertContained(root, realFile);
      hasFile = true;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    const handle = await fs.open(file, flags, 0o600);
    try {
      if (!hasFile) await handle.writeFile(header, 'utf8');
      await handle.writeFile(line, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  });
}
