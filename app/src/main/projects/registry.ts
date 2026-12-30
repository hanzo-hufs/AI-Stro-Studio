import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { GlobalAppSettings, IpcInvokeMap, PersonalPlansConfig, ProjectCreateRequest, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import type { ChatPermissionMode, CustomPermissionProfile } from '../../../contracts/protocol-engine';
import { CUSTOM_PERMISSION_CATEGORIES, normalizeCustomPermissionName } from '../failover/custom-permission';
import { PERSONAL_PLANS_SCHEMA, PROJECT_ROLES_SCHEMA } from '../ipc/schemas';
import { needsSetupSession } from '../setup-session';
import { initialAutoloadDocuments, initialDirectories, initialDocuments, initialRootDocuments, initialTemplateDocuments } from '../setup/project-documents';
import { renameWithRetry, writeFileAtomically } from './atomic-file';
import { stageOrganizationUpdate } from './organization';
import type { PlanFileChange } from './plan-files';

const text = z.string().trim().min(1).max(240).refine((value) => !/[\x00-\x1f]/.test(value));
// TASK-178(DEC-107 · A1): `scope`(담당 범위)·`group`(팀 그룹)은 선택 필드다 — 없으면 예전 저장 파일과 같고, 있으면 손실·거부 없이 보존한다.
const role = z.strictObject({ rank: z.enum(['Head', 'Body']), dept: text, cli: z.enum(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']), model: text, effort: text, scope: text.optional(), group: text.optional() });
const metadata = {
  name: text, dirPath: z.string().min(1).max(32767), kitVersion: text, plans: PERSONAL_PLANS_SCHEMA,
  orgPreset: z.enum(['A', 'B', 'C', 'D']), roles: z.array(role).max(30),
};
const requestSchema = z.strictObject({
  ...metadata,
  mode: z.enum(['new', 'open']),
  initGit: z.boolean(),
  topic: z.string().trim().max(4000),
  setupModel: z.strictObject({ cli: z.enum(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']), model: text, effort: text }).optional(),
}).superRefine((request, ctx) => {
  const setupPendingCreate = request.roles.length === 0;
  if (!setupPendingCreate && request.topic.trim() === '') {
    ctx.addIssue({ code: 'custom', path: ['topic'], message: '주제를 입력하세요.' });
  }
  if (setupPendingCreate) return;
  if (request.roles.length < 1) {
    ctx.addIssue({ code: 'custom', path: ['roles'], message: '역할을 한 명 이상 지정해야 합니다.' });
  }
  if (request.roles.filter((item) => item.rank === 'Head').length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['roles'], message: 'Head를 한 명 지정해야 합니다.' });
  }
  for (const item of request.roles) {
    // TASK-139 가정 ①: 딥시크는 Body(실무) 역할만 맡는다.
    if (item.cli === 'deepseek' && item.rank === 'Head') {
      ctx.addIssue({ code: 'custom', path: ['roles'], message: '딥시크는 Head 역할을 맡을 수 없습니다.' });
    }
    // TASK-156(DEC-191): Grok도 Body 전용이다.
    if (item.cli === 'grok' && item.rank === 'Head') {
      ctx.addIssue({ code: 'custom', path: ['roles'], message: 'Grok은 Head 역할을 맡을 수 없습니다.' });
    }
    const planKey = item.cli === 'agy' ? 'gemini' : item.cli;
    if ((request.plans[planKey] ?? 'disabled') === 'disabled') {
      ctx.addIssue({ code: 'custom', path: ['roles'], message: '비활성 CLI에 역할을 배정할 수 없습니다.' });
    }
  }
});
const PERMISSION_MODE_SCHEMA = z.enum(['ask', 'accept-edits', 'proactive', 'plan', 'full-access', 'custom']);
const GRANT_IDS = CUSTOM_PERMISSION_CATEGORIES.flatMap((category) => category.items.map((item) => item.id));
const customProfileSchema = z.object({
  name: z.unknown().transform(normalizeCustomPermissionName),
  // 아는 항목의 참·거짓 값만 남긴다.
  grants: z.record(z.string(), z.unknown()).transform((grants) => Object.fromEntries(GRANT_IDS.map((id) => [id, grants[id] === true]))),
  updatedAt: z.string().optional().catch(undefined),
});
/** DEC-677: 프로젝트 권한 정책. 형식이 깨진 값은 버린다(항목이 없으면 사용자 확인으로 동작하고, 프로젝트 목록은 계속 읽힌다). */
const permissionPolicyShape = {
  customPermissionProfile: customProfileSchema.optional().catch(undefined),
  allowHighCostAutoDispatch: z.boolean().optional().catch(undefined),
};
/** 옛 정책 파일(`project-permission-policies.json`)의 형식. */
const legacyPoliciesSchema = z.object({
  projects: z.record(z.string(), z.object({ customMode: z.literal(true).optional().catch(undefined), ...permissionPolicyShape }).catch({})),
});
const summarySchema = z.strictObject({ ...metadata, id: z.string(), initials: z.string(), hasHub: z.boolean(),
  hasGit: z.boolean(), lastOpenedAt: z.iso.datetime(), customPlansOverride: z.boolean().optional(),
  permissionMode: PERMISSION_MODE_SCHEMA.optional(),
  ...permissionPolicyShape,
  savedSessionKeys: z.array(z.string()).optional(), kickoffEligible: z.boolean().optional(),
  roleKeys: z.array(z.string().regex(/^role-[a-z0-9-]+$/)).optional(),
  setupPending: z.boolean().optional(),
}).refine((project) => project.roleKeys === undefined ||
  (project.roleKeys.length === project.roles.length && new Set(project.roleKeys).size === project.roleKeys.length))
  .refine((project) => project.setupPending === true || project.roles.length >= 1,
    'Set-UP 대기 프로젝트가 아니면 역할이 비어 있을 수 없습니다.');

type ProjectResult = IpcInvokeMap['project:create']['response'];
export type RegisteredProject = ProjectSummary & { readonly kickoffEligible?: boolean; readonly roleKeys?: readonly string[] };
/** 생략한 값은 유지한다. `customPermissionProfile: null`은 저장된 항목을 지운다. */
export interface PermissionPolicyPatch {
  readonly customPermissionProfile?: CustomPermissionProfile | null | undefined;
  readonly allowHighCostAutoDispatch?: boolean | undefined;
}
export type AfterRolesSaved = (prior: RegisteredProject, next: RegisteredProject) => Promise<void>;
const systemFs = { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile };
type ProjectFs = typeof systemFs;
export interface ProjectDependencies {
  readonly registryPath: string;
  readonly globalPlans?: () => Promise<PersonalPlansConfig>;
  readonly initGit?: (cwd: string) => Promise<void>;
  readonly now?: () => number;
  readonly fs?: ProjectFs;
  readonly onError?: (scope: string, error: unknown, meta?: Readonly<Record<string, string | number | boolean | null>>) => void;
}

/** 전역 요금제 계산에 필요한 실시간 감지 스냅샷의 최소 모양(구독형 4종 `CliQuotaPayload`·딥시크 `DeepSeekQuotaPayload` 공통). */
export interface GlobalPlanQuotaEntry { readonly installed: boolean; readonly source: string; readonly detectedPlan: string | null }
export type GlobalPlanQuota = Readonly<Partial<Record<'claude' | 'codex' | 'agy' | 'copilot' | 'deepseek' | 'grok', GlobalPlanQuotaEntry>>>;
const PLAN_AI_KEYS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;
const PLAN_AI_TO_CLI = { claude: 'claude', codex: 'codex', gemini: 'agy', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' } as const;

/**
 * TASK-147(DEC-217): 전역 요금제 단일 진실 원천 — 렌더러 `effectivePlan`/`resolveGlobalPlans`(logic/quota.ts)와 같은 우선순위.
 *  ① 수동 보정(`planOverrides`, 카탈로그에 있는 id만) ② 미설치(`installed === false`) → 'disabled' ③ 딥시크는 자동 활성화 금지(사용자 선택값만)
 *  ④ 구독형은 `source !== 'unavailable'`이고 유효한 `detectedPlan`이면 그 id ⑤ `fallbackPlans`(미지정 copilot·deepseek는 'disabled').
 */
export function resolveGlobalPlansFromQuota(quota: GlobalPlanQuota | null, settings: Pick<GlobalAppSettings, 'planOverrides' | 'fallbackPlans'>): PersonalPlansConfig {
  const valid = (ai: typeof PLAN_AI_KEYS[number], id: unknown): string | null =>
    typeof id === 'string' && PERSONAL_PLANS_SCHEMA.shape[ai].safeParse(id).success ? id : null;
  const plans: Record<string, string> = {};
  for (const ai of PLAN_AI_KEYS) {
    const fallback = (settings.fallbackPlans as unknown as Readonly<Record<string, string | undefined>>)[ai] ?? 'disabled';
    const manual = valid(ai, (settings.planOverrides as unknown as Readonly<Record<string, string | undefined>> | undefined)?.[ai]);
    const entry = quota?.[PLAN_AI_TO_CLI[ai]];
    if (manual !== null) plans[ai] = manual;
    else if (entry !== undefined && !entry.installed) plans[ai] = 'disabled';
    else if (ai === 'deepseek' || ai === 'grok') plans[ai] = fallback;
    else plans[ai] = (entry !== undefined && entry.source !== 'unavailable' ? valid(ai, entry.detectedPlan) : null) ?? fallback;
  }
  return plans as unknown as PersonalPlansConfig;
}

function localPath(value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) || /[\x00-\x1f]/.test(value)) {
    throw new Error('로컬 절대 경로가 필요합니다.');
  }
  if (value.split(/[\\/]/).some((part) => part === '..' || part === '.' || /[. ]$/.test(part))) {
    throw new Error('상위 이동 또는 모호한 경로는 허용하지 않습니다.');
  }
  const normal = path.resolve(value);
  const parsed = path.parse(normal);
  if (normal === parsed.root || normal.slice(parsed.root.length).includes(':')) throw new Error('프로젝트 폴더를 지정하세요.');
  return normal;
}

const locks = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const old = locks.get(key) ?? Promise.resolve();
  const next = old.catch(() => undefined).then(run);
  locks.set(key, next);
  void next.finally(() => { if (locks.get(key) === next) locks.delete(key); }).catch(() => undefined);
  return next;
}

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

export function summarize({ kickoffEligible: _kickoffEligible, roleKeys: _roleKeys, ...project }: RegisteredProject): ProjectSummary {
  return project;
}

function department(role: ProjectRoleSpec): string {
  return role.dept.trim().toLowerCase();
}

/**
 * 저장 키(대화 기록·대기 지시서가 붙는 이름) 부여. TASK-308(Q-301): 보수적 4단계 승계.
 * 1단계 정확 일치: `Head` 또는 `Body:<정규화 부서명>`이 이전 목록에 있고 같은 `cli`이며 아직 미사용이면 그 키를 승계.
 * 2단계 같은 순번+같은 `cli`: 1단계에서 비어 있는 새 Body가 같은 인덱스의 미사용 이전 Body와 `cli`가 같으면 승계.
 * 3단계 유일한 남은 같은 `cli`: 양쪽 미매칭 Body 중 그 `cli`가 각각 정확히 1개이면 승계.
 * 4단계: 남은 자리만 `role-${randomUUID()}`. 중복 키 금지. AI(`cli`)가 바뀐 자리는 승계하지 않는다.
 */
function assignRoleKeys(previous: RegisteredProject, roles: readonly ProjectRoleSpec[]): string[] {
  const identity = (role: ProjectRoleSpec) => role.rank === 'Head' ? 'Head' : `Body:${department(role)}`;
  const previousKey = (index: number) => previous.roleKeys?.[index] ?? `role-${index}`;
  const keys: Array<string | undefined> = roles.map(() => undefined);
  const used = new Set<string>();
  const prevUsed = new Set<number>();

  const take = (afterIndex: number, beforeIndex: number): boolean => {
    const key = previousKey(beforeIndex);
    if (used.has(key) || prevUsed.has(beforeIndex)) return false;
    keys[afterIndex] = key;
    used.add(key);
    prevUsed.add(beforeIndex);
    return true;
  };

  for (let afterIndex = 0; afterIndex < roles.length; afterIndex++) {
    const after = roles[afterIndex]!;
    let sameCli = -1;
    for (let beforeIndex = 0; beforeIndex < previous.roles.length; beforeIndex++) {
      if (prevUsed.has(beforeIndex)) continue;
      const before = previous.roles[beforeIndex]!;
      if (identity(before) !== identity(after) || before.cli !== after.cli) continue;
      sameCli = beforeIndex;
      break;
    }
    if (sameCli >= 0) take(afterIndex, sameCli);
  }

  for (let index = 0; index < roles.length; index++) {
    if (keys[index] !== undefined) continue;
    const after = roles[index]!;
    const before = previous.roles[index];
    if (after.rank !== 'Body' || before === undefined || prevUsed.has(index)) continue;
    if (before.rank !== 'Body' || before.cli !== after.cli) continue;
    take(index, index);
  }

  const unmatchedAfter = roles.flatMap((role, index) => keys[index] === undefined && role.rank === 'Body' ? [index] : []);
  const unmatchedBefore = previous.roles.flatMap((role, index) => !prevUsed.has(index) && role.rank === 'Body' ? [index] : []);
  const afterByCli = new Map<ProjectRoleSpec['cli'], number[]>();
  const beforeByCli = new Map<ProjectRoleSpec['cli'], number[]>();
  for (const index of unmatchedAfter) {
    const cli = roles[index]!.cli;
    const list = afterByCli.get(cli) ?? [];
    list.push(index);
    afterByCli.set(cli, list);
  }
  for (const index of unmatchedBefore) {
    const cli = previous.roles[index]!.cli;
    const list = beforeByCli.get(cli) ?? [];
    list.push(index);
    beforeByCli.set(cli, list);
  }
  for (const [cli, afterIndexes] of afterByCli) {
    const beforeIndexes = beforeByCli.get(cli);
    if (afterIndexes.length !== 1 || beforeIndexes?.length !== 1) continue;
    take(afterIndexes[0]!, beforeIndexes[0]!);
  }

  return keys.map((key) => key ?? `role-${randomUUID()}`);
}

export function createProjectService(options: ProjectDependencies) {
  const fs = options.fs ?? systemFs;
  const registry = localPath(options.registryPath);
  const now = options.now ?? Date.now;
  const errorResult = (message: string): ProjectResult => ({ ok: false, project: null, error: message });
  /** 마지막으로 읽거나 저장한 목록의 사용자지정 권한(동기 조회용). */
  let permissionProfiles = new Map<string, CustomPermissionProfile>();

  function rememberProfiles(entries: readonly RegisteredProject[]): void {
    permissionProfiles = new Map(entries.flatMap(({ id, customPermissionProfile: profile }) => profile ? [[id, profile] as const] : []));
  }

  async function isDir(filename: string): Promise<boolean> {
    try { return (await fs.stat(filename)).isDirectory(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }

  /** 그 이름으로 무엇이든(파일·폴더·끊어진 링크 포함) 있는지. 링크는 따라가지 않는다. */
  async function pathExists(filename: string): Promise<boolean> {
    try { await fs.lstat(filename); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }

  /**
   * 스테이징한 문서를 대상 위치에 "없을 때만" 만든다. 만들었으면 true.
   * 배타적 복사(COPYFILE_EXCL)라서, 존재 확인 뒤에 다른 프로그램이 같은 이름을 만들어도 덮어쓰지 않는다.
   */
  async function publishIfAbsent(source: string, target: string): Promise<boolean> {
    if (await pathExists(target)) return false;
    try {
      await fs.copyFile(source, target, fsConstants.COPYFILE_EXCL);
      return true;
    } catch (error) {
      // 그 사이 생긴 파일, 또는 운영체제가 EEXIST 대신 다른 코드로 알리는 기존 항목(폴더 등)은 사용자의 것이다.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST' || await pathExists(target)) return false;
      throw error;
    }
  }

  /** 하위 폴더 문서의 부모 폴더를 만든다. 링크·파일이 자리를 차지했으면 사용자의 것이므로 false. */
  async function ensureParentFolder(root: string, relative: string, created: string[]): Promise<boolean> {
    let directory = root;
    for (const segment of path.dirname(relative).split('/').filter((part) => part !== '.')) {
      directory = path.join(directory, segment);
      const info = await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (info === null) {
        await fs.mkdir(directory);
        created.push(directory);
      } else if (!info.isDirectory()) return false;
    }
    return true;
  }

  async function hasGit(directory: string): Promise<boolean> {
    try {
      const entry = await fs.stat(path.join(directory, '.git'));
      return entry.isDirectory() || entry.isFile();
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }

  function normalizeLoadedProject(project: RegisteredProject): RegisteredProject {
    if (!project.roles.some((item) => item.model === 'gemini-4-helium')) return project;
    return {
      ...project,
      roles: project.roles.map((item) => (item.model === 'gemini-4-helium' ? { ...item, model: 'gemini-helium' } : item)),
    };
  }

  const backupPath = `${registry}.bak`;
  const parseEntries = (raw: Buffer) =>
    z.array(summarySchema).parse(JSON.parse(raw.toString('utf8'))).map(normalizeLoadedProject);

  async function readRegistryFile(file: string): Promise<Buffer | null> {
    try { return await fs.readFile(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function readEntries(): Promise<RegisteredProject[]> {
    const raw = await readRegistryFile(registry);
    if (raw !== null) {
      let entries: RegisteredProject[] | undefined;
      try { entries = parseEntries(raw); }
      catch {
        await writeFileAtomically(`${registry}.corrupt-${Date.now()}-${randomUUID()}`, raw);
      }
      if (entries !== undefined) {
        rememberProfiles(entries);
        return entries;
      }
    }

    const backup = await readRegistryFile(backupPath);
    if (raw === null && backup === null) return [];
    let recovered: RegisteredProject[];
    try {
      if (backup === null) throw new Error('registry.json.bak 파일이 없습니다.');
      recovered = parseEntries(backup);
    } catch {
      throw new Error('프로젝트 레지스트리를 복구하지 못했습니다. 정상 백업이 없거나 손상되었습니다.');
    }
    await publishRegistry(backup);
    rememberProfiles(recovered);
    return recovered;
  }

  function listRegistered(): Promise<readonly RegisteredProject[]> {
    return serialized(pathKey(registry), async () => {
      const projects = await readEntries();
      // TASK-147(DEC-217): 요금제 정본은 전역 설정 1곳 — 옛 `customPlansOverride: true` 레코드도 항상 전역 값을 따른다.
      if (!options.globalPlans) return projects;
      const globalPlans = await options.globalPlans();
      return projects.map((project) => ({ ...project, plans: globalPlans }));
    });
  }

  async function list(): Promise<IpcInvokeMap['project:list']['response']> {
    return { projects: (await listRegistered()).map(summarize) };
  }

  function find(id: string): Promise<RegisteredProject | null> {
    return serialized(pathKey(registry), async () => {
      const project = (await readEntries()).find((entry) => entry.id === id);
      return project ? applyGlobalPlans(project) : null;
    });
  }

  async function applyGlobalPlans(project: RegisteredProject): Promise<RegisteredProject> {
    if (!options.globalPlans) return project;
    return { ...project, plans: await options.globalPlans() };
  }

  function readTransferRecord(id: string): Promise<RegisteredProject | null> {
    return serialized(pathKey(registry), async () => (await readEntries()).find(entry => entry.id === id) ?? null);
  }

  function registerTransfer(
    input: unknown,
    destination: string,
    name: string | undefined,
    stateExists: (id: string) => Promise<boolean>,
    restore: (project: RegisteredProject) => Promise<() => Promise<void>>,
  ): Promise<RegisteredProject> {
    return serialized(pathKey(registry), async () => {
      const entries = await readEntries();
      if (entries.some(entry => pathKey(entry.dirPath) === pathKey(destination))) {
        throw new Error('대상 폴더가 이미 프로젝트 목록에 있습니다.');
      }
      const source = summarySchema.parse(input);
      let id = source.id;
      while (entries.some(entry => entry.id.toLowerCase() === id.toLowerCase()) || await stateExists(id)) id = randomUUID();
      // 다른 PC에서 온 프로젝트는 자동 착수(kickoff) 대상이 아니다.
      const project = summarySchema.parse({ ...source, id, dirPath: destination, name: name ?? source.name,
        lastOpenedAt: new Date(options.now?.() ?? Date.now()).toISOString(), savedSessionKeys: [], kickoffEligible: false });
      const rollback = await restore(project);
      try {
        await saveEntries([project, ...entries]);
      } catch (error) {
        await rollback();
        throw error;
      }
      // 요금제는 이 PC의 전역 설정을 따른다(저장 뒤에 적용: 조회 실패가 복원을 되돌리지 않는다).
      return applyGlobalPlans(project).catch(() => project);
    });
  }

  async function publishRegistry(content: string | Buffer): Promise<void> {
    const temp = path.join(path.dirname(registry), `.ai-stro-registry-${randomUUID()}.tmp`);
    let owned = false;
    try {
      await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      owned = true;
      await renameWithRetry(temp, registry, (source, dest) => fs.rename(source, dest));
    } finally {
      if (owned) await fs.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async function saveEntries(entries: readonly RegisteredProject[]): Promise<void> {
    await fs.mkdir(path.dirname(registry), { recursive: true });
    const previous = await readRegistryFile(registry);
    if (previous !== null) {
      parseEntries(previous);
      await writeFileAtomically(backupPath, previous);
    }
    await publishRegistry(JSON.stringify(entries, null, 2) + '\n');
    rememberProfiles(entries);
  }

  function save(project: RegisteredProject, entries: readonly RegisteredProject[]): Promise<void> {
    return saveEntries([project, ...entries.filter((entry) => pathKey(entry.dirPath) !== pathKey(project.dirPath))]);
  }

  async function initialize(request: ProjectCreateRequest, parent: string, destination: string, destinationExisted: boolean): Promise<void> {
    const targetHub = path.join(destination, '_ai_hub');
    if (destinationExisted && await isDir(targetHub)) {
      const err = new Error('이미 AI-Stro 허브(_ai_hub)가 있는 폴더입니다. 기존 프로젝트 열기를 선택하세요.') as NodeJS.ErrnoException;
      err.code = 'EEXIST';
      throw err;
    }
    const needsGit = request.initGit && !(destinationExisted && await hasGit(destination));
    if (needsGit && !options.initGit) throw new Error('Git 초기화 실행기가 준비되지 않았습니다.');
    // 대상 폴더가 이미 있으면(예: C:\proj — 상위 C:\ 루트가 쓰기 제한인 경우) 대상 폴더 내부에 임시 스테이징한다.
    const stageParent = destinationExisted ? destination : parent;
    const stage = await fs.mkdtemp(path.join(stageParent, '.ai-stro-project-'));
    if (path.dirname(stage) !== stageParent || !path.basename(stage).startsWith('.ai-stro-project-')) {
      throw new Error('임시 작업 경로를 확인할 수 없습니다.');
    }
    let ownsDestination = false;
    let gitMoved = false;
    let published = false;
    // 이번 실행이 대상 폴더에 새로 만든 루트 문서(실패 시 되돌릴 대상). 원래 있던 파일은 여기에 들어가지 않는다.
    const rootMoved: string[] = [];
    const foldersMade: string[] = [];
    try {
      const hub = path.join(stage, '_ai_hub');
      for (const folder of initialDirectories) await fs.mkdir(path.join(hub, folder), { recursive: true });
      for (const [filename, content] of Object.entries(initialDocuments(request))) {
        await fs.writeFile(path.join(hub, '00_plan', filename), content, { encoding: 'utf8', flag: 'wx' });
      }
      for (const [filename, content] of Object.entries(initialTemplateDocuments())) {
        await fs.writeFile(path.join(hub, 'templates', filename), content, { encoding: 'utf8', flag: 'wx' });
      }
      await fs.writeFile(path.join(hub, '00_plan', 'CONTRACTS.md'), [
        '# 계약 목록 (CONTRACTS)', '', '- **현황판 리비전:** `rev-1`', '',
        '공식 계약 등록·SHA-256 고정은 Head가 `_ai_hub/00_plan/CONTRACTS.md`에 이어 적습니다.', '',
      ].join('\n'), { encoding: 'utf8', flag: 'wx' });
      // 루트 문서(START.md · 역할 지침)와 하위 폴더 자동 로드 안내도 먼저 스테이징한다(DEC-35).
      const rootDocs = Object.entries({ ...initialRootDocuments(request), ...initialAutoloadDocuments(request) });
      const rootStage = path.join(stage, 'root');
      await fs.mkdir(rootStage);
      for (const [filename, content] of rootDocs) {
        await fs.mkdir(path.dirname(path.join(rootStage, filename)), { recursive: true });
        await fs.writeFile(path.join(rootStage, filename), content, { encoding: 'utf8', flag: 'wx' });
      }
      if (needsGit) {
        await options.initGit!(stage);
        if (!await isDir(path.join(stage, '.git'))) throw new Error('Git 초기화 결과를 확인할 수 없습니다.');
      }
      if (!destinationExisted) {
        // 신규 폴더는 배타적으로 확보한다.
        await fs.mkdir(destination);
        ownsDestination = true;
      }
      if (needsGit) {
        await renameWithRetry(path.join(stage, '.git'), path.join(destination, '.git'), (source, dest) => fs.rename(source, dest));
        gitMoved = true;
      }
      for (const [filename] of rootDocs) {
        const target = path.join(destination, filename);
        // 같은 이름이 이미 있으면(파일·폴더 무엇이든) 사용자의 것이므로 건드리지 않는다.
        if (await ensureParentFolder(destination, filename, foldersMade) && await publishIfAbsent(path.join(rootStage, filename), target)) rootMoved.push(target);
      }
      await renameWithRetry(hub, targetHub, (source, dest) => fs.rename(source, dest));
      published = true;
    } finally {
      try {
        if (!published) {
          // 되돌리기는 항목별로 끝까지 시도한다(하나가 잠겨 있어도 나머지 정리와 .git 복귀를 막지 않는다).
          for (const target of rootMoved) await fs.rm(target, { force: true }).catch(() => undefined);
          // rmdir은 빈 폴더만 지우므로 그 사이 사용자가 넣은 파일은 남는다.
          for (const folder of foldersMade.toReversed()) await fs.rmdir(folder).catch(() => undefined);
          if (gitMoved) {
            await renameWithRetry(path.join(destination, '.git'), path.join(stage, '.git'), (source, dest) => fs.rename(source, dest))
              .catch(() => undefined);
          }
          if (ownsDestination) await fs.rmdir(destination).catch(() => undefined);
        }
      } finally { await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined); }
    }
  }

  /** 3단계 마법사 `mode: 'new'` + 빈 역할: 폴더·선택적 Git만 만들고 `_ai_hub` 문서는 Set-UP Step 3에 맡긴다. */
  async function preparePendingNew(request: ProjectCreateRequest, destination: string, destinationExisted: boolean): Promise<void> {
    const targetHub = path.join(destination, '_ai_hub');
    if (destinationExisted && await isDir(targetHub)) {
      const err = new Error('이미 AI-Stro 허브(_ai_hub)가 있는 폴더입니다. 기존 프로젝트 열기를 선택하세요.') as NodeJS.ErrnoException;
      err.code = 'EEXIST';
      throw err;
    }
    const needsGit = request.initGit && !(destinationExisted && await hasGit(destination));
    if (needsGit && !options.initGit) throw new Error('Git 초기화 실행기가 준비되지 않았습니다.');
    let ownsDestination = false;
    try {
      if (!destinationExisted) {
        await fs.mkdir(destination);
        ownsDestination = true;
      }
      if (needsGit) {
        await options.initGit!(destination);
        if (!await isDir(path.join(destination, '.git'))) throw new Error('Git 초기화 결과를 확인할 수 없습니다.');
      }
    } catch (error) {
      if (ownsDestination) await fs.rm(destination, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function current(project: RegisteredProject): Promise<RegisteredProject> {
    return { ...project,
      hasHub: await isDir(path.join(project.dirPath, '_ai_hub')),
      hasGit: await hasGit(project.dirPath),
      lastOpenedAt: new Date(now()).toISOString(),
    };
  }

  function create(input: unknown): Promise<ProjectResult> {
    return serialized(pathKey(registry), async () => {
      let initialized = false;
      try {
        const request = requestSchema.parse(input);
        const requested = localPath(request.dirPath);
        // 레지스트리 형식 오류는 프로젝트 파일을 생성하기 전에 확인한다.
        const projects = await readEntries();
        let dirPath: string;
        if (request.mode === 'new') {
          const parentRaw = path.dirname(requested);
          if (!await isDir(parentRaw)) {
            await fs.mkdir(parentRaw, { recursive: true });
          }
          const parent = await fs.realpath(parentRaw);
          if (/^[\\/]{2}/.test(parent)) return errorResult('로컬 프로젝트 폴더를 사용하세요.');
          dirPath = path.join(parent, path.basename(requested));
          let destinationExisted = false;
          try {
            const st = await fs.stat(dirPath);
            if (!st.isDirectory()) return errorResult('대상 경로에 같은 이름의 파일이 이미 존재합니다.');
            destinationExisted = true;
            dirPath = localPath(await fs.realpath(dirPath));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          if (projects.some((entry) => pathKey(entry.dirPath) === pathKey(dirPath))) {
            return errorResult('이미 등록된 프로젝트 폴더입니다. 기존 프로젝트 열기를 선택하세요.');
          }
          if (request.roles.length === 0) {
            await preparePendingNew(request, dirPath, destinationExisted);
          } else {
            await initialize(request, parent, dirPath, destinationExisted);
          }
          initialized = true;
        } else {
          dirPath = localPath(await fs.realpath(requested));
          if (!await isDir(dirPath)) return errorResult('열 수 있는 프로젝트 폴더가 아닙니다.');
        }
        const registered = projects.find((entry) => pathKey(entry.dirPath) === pathKey(dirPath));
        const needsSetup = request.roles.length === 0
          || (request.mode === 'open' && await needsSetupSession(dirPath));
        const project = await current(registered ?? {
          id: createHash('sha256').update(pathKey(dirPath)).digest('hex').slice(0, 24),
          name: request.name, initials: Array.from(request.name).slice(0, 2).join('').toUpperCase(), dirPath,
          kitVersion: request.kitVersion, orgPreset: request.orgPreset, plans: request.plans, roles: request.roles,
          hasHub: false, hasGit: false, lastOpenedAt: '',
          ...(request.mode === 'new' && request.roles.length >= 1 ? { kickoffEligible: true } : {}),
          ...(needsSetup ? { setupPending: true } : {}),
        });
        const effectiveProject = await applyGlobalPlans(project);
        await save(project, projects);
        return { ok: true, project: summarize(effectiveProject), error: null };
      } catch (error) {
        const errDir = typeof (input as { dirPath?: unknown })?.dirPath === 'string' ? (input as { dirPath: string }).dirPath : null;
        options.onError?.('project.create', error, { dirPath: errDir, initialized });
        if (initialized) return errorResult('프로젝트 폴더는 생성됐습니다. 기존 프로젝트 열기에서 목록에 다시 등록하세요.');
        if (error instanceof z.ZodError) return errorResult('마법사 입력 및 역할을 확인하세요.');
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') return errorResult('이미 AI-Stro 허브(_ai_hub)가 있는 폴더입니다. 기존 프로젝트 열기를 선택하세요.');
        if (code === 'EPERM' || code === 'EACCES') {
          return errorResult(`폴더 쓰기 권한이 부족합니다(${code}). 쓰기 가능한 경로를 선택하거나 탐색기에서 빈 폴더를 먼저 만들어 주세요.`);
        }
        const detail = error instanceof Error && error.message ? ` (${error.message.slice(0, 120)})` : '';
        return errorResult(`프로젝트 생성 또는 등록에 실패했습니다${detail}`);
      }
    });
  }

  function open(input: unknown): Promise<ProjectResult> {
    return serialized(pathKey(registry), async () => {
      try {
        const dirPath = localPath(await fs.realpath(localPath(input)));
        if (!await isDir(dirPath)) return errorResult('열 수 있는 프로젝트 폴더가 아닙니다.');
        const projects = await readEntries();
        const prior = projects.find((entry) => pathKey(entry.dirPath) === pathKey(dirPath));
        if (!prior) return errorResult('등록되지 않은 폴더입니다. 마법사의 기존 프로젝트 열기에서 먼저 등록하세요.');
        const project = await current(prior);
        const effectiveProject = await applyGlobalPlans(project);
        await save(project, projects);
        return { ok: true, project: summarize(effectiveProject), error: null };
      } catch (error) {
        options.onError?.('project.open', error, { dirPath: typeof input === 'string' ? input : null });
        return errorResult('등록된 프로젝트를 열 수 없습니다.');
      }
    });
  }

  function updatePlans(id: string, input: PersonalPlansConfig | null): Promise<IpcInvokeMap['project:plans-update']['response']> {
    return serialized(pathKey(registry), async () => {
      try {
        const entries = await readEntries();
        const prior = entries.find((entry) => entry.id === id);
        if (prior === undefined) return errorResult('등록된 프로젝트를 찾을 수 없습니다.');
        // TASK-147(DEC-217): 프로젝트별 요금제 덮어쓰기는 없다 — 입력은 검증만 하고(하위 호환) 항상 전역 정본을 따르게 정리한다.
        const parsed = input === null ? null : PERSONAL_PLANS_SCHEMA.parse(input);
        const project = {
          ...prior,
          plans: (await options.globalPlans?.()) ?? parsed ?? prior.plans,
          customPlansOverride: false,
        };
        await saveEntries(entries.map((entry) => entry.id === id ? project : entry));
        return { ok: true, project: summarize(project), error: null };
      } catch (error) {
        options.onError?.('project.updatePlans', error, { projectId: id });
        return errorResult('프로젝트 요금제를 저장하지 못했습니다.');
      }
    });
  }

  /** DEC-51 · DEC-677: 사용자가 고른 권한 모드와 권한 정책을 projects.json에 원자 저장한다(재시작·새 세션·핫스왑 시 유지). */
  function updatePermissionMode(id: string, mode: ChatPermissionMode, patch: PermissionPolicyPatch = {}): Promise<{ readonly ok: boolean; readonly error: string | null }> {
    return serialized(pathKey(registry), async () => {
      try {
        const parsed = PERMISSION_MODE_SCHEMA.safeParse(mode);
        if (!parsed.success) return { ok: false, error: '알 수 없는 권한 모드입니다.' };
        const entries = await readEntries();
        const prior = entries.find((entry) => entry.id === id);
        if (prior === undefined) return { ok: false, error: '등록된 프로젝트를 찾을 수 없습니다.' };
        const { customPermissionProfile: profile, allowHighCostAutoDispatch: highCost } = patch;
        if (prior.permissionMode === parsed.data && profile === undefined && highCost === undefined) return { ok: true, error: null };
        const updated: RegisteredProject = {
          ...prior,
          permissionMode: parsed.data,
          ...(profile === undefined ? {} : { customPermissionProfile: profile === null ? undefined
            : customProfileSchema.parse({ ...profile, updatedAt: new Date(now()).toISOString() }) }),
          ...(highCost === undefined ? {} : { allowHighCostAutoDispatch: highCost }),
        };
        await saveEntries(entries.map((entry) => entry.id === id ? updated : entry));
        return { ok: true, error: null };
      } catch (error) {
        options.onError?.('project.updatePermissionMode', error, { projectId: id });
        return { ok: false, error: '프로젝트 권한 모드를 저장하지 못했습니다.' };
      }
    });
  }

  /**
   * DEC-677: 옛 정책 파일을 projects.json으로 한 번 옮긴다. 저장에 성공한 뒤에만 원본을 `.migrated`로 바꿔 보관한다.
   * 이미 새 형식의 정책이 있는 프로젝트는 덮어쓰지 않는다. 실패해도 앱 시작을 막지 않고 다음 시작 때 다시 시도한다.
   */
  function migratePermissionPolicies(legacyPath: string): Promise<void> {
    return serialized(pathKey(registry), async () => {
      try {
        const raw = await fs.readFile(legacyPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (raw === null) return;
        let policies: z.infer<typeof legacyPoliciesSchema>['projects'] = {};
        try { policies = legacyPoliciesSchema.parse(JSON.parse(raw)).projects; }
        catch (error) { options.onError?.('project.permission-policy.read', error); }
        const entries = await readEntries();
        let changed = false;
        const next = entries.map((entry): RegisteredProject => {
          const policy = Object.hasOwn(policies, entry.id) ? policies[entry.id] : undefined;
          if (policy === undefined || entry.customPermissionProfile || entry.allowHighCostAutoDispatch !== undefined) return entry;
          changed = true;
          const { customMode, ...fields } = policy;
          return { ...entry, ...fields, ...(customMode === true && entry.permissionMode === 'ask' ? { permissionMode: 'custom' as const } : {}) };
        });
        if (changed) await saveEntries(next);
        await renameWithRetry(legacyPath, `${legacyPath}.migrated`, (source, dest) => fs.rename(source, dest));
      } catch (error) {
        options.onError?.('project.permission-policy.migrate', error);
      }
    });
  }

  function updateRoles(
    id: string,
    input: readonly ProjectRoleSpec[] | ((current: readonly ProjectRoleSpec[]) => readonly ProjectRoleSpec[]),
    afterSave?: AfterRolesSaved,
    stageCompanion?: (prior: RegisteredProject) => Promise<PlanFileChange>,
  ): Promise<IpcInvokeMap['project:roles-update']['response']> {
    return serialized(pathKey(registry), async () => {
      const documents: PlanFileChange[] = [];
      try {
        const entries = await readEntries();
        const prior = entries.find((entry) => entry.id === id);
        if (prior === undefined) return errorResult('등록된 프로젝트를 찾을 수 없습니다.');
        const validation = PROJECT_ROLES_SCHEMA.safeParse(typeof input === 'function' ? input(prior.roles) : input);
        if (!validation.success) return errorResult('역할은 1~30개이고 Head는 정확히 한 명이어야 합니다. 역할 입력값을 확인하세요.');
        const roles = validation.data;
        if (new Set(roles.map(department)).size !== roles.length) return errorResult('부서명은 중복될 수 없습니다.');
        const effectivePrior = await applyGlobalPlans(prior);
        if (roles.some((role) => (effectivePrior.plans[role.cli === 'agy' ? 'gemini' : role.cli] ?? 'disabled') === 'disabled')) {
          return errorResult('비활성 CLI에 역할을 배정할 수 없습니다.');
        }
        const roleKeys = assignRoleKeys(prior, roles);
        // Set-UP을 막 마친 프로젝트만 첫 Head 킥오프 대상이 된다. 이미 정해진 값(불러온 프로젝트의 false 등)은 그대로 둔다.
        const kickoff = prior.setupPending === true && prior.kickoffEligible === undefined ? { kickoffEligible: true } : {};
        const updated = { ...prior, roles, roleKeys, setupPending: false, ...kickoff };
        const effectiveUpdated = { ...effectivePrior, roles, roleKeys, setupPending: false, ...kickoff };
        const organization = await stageOrganizationUpdate(effectiveUpdated);
        if (organization !== null) documents.push(organization);
        if (stageCompanion !== undefined) documents.push(await stageCompanion(effectivePrior));

        let saved = false;
        try {
          for (const document of documents) await document.publish();
          await saveEntries(entries.map((entry) => entry.id === id ? updated : entry));
          saved = true;
          await afterSave?.(effectivePrior, effectiveUpdated);
        } catch (error) {
          const failures: unknown[] = [];
          if (saved) await saveEntries(entries).catch((failure) => failures.push(failure));
          for (const document of documents.toReversed()) await document.rollback().catch((failure) => failures.push(failure));
          if (failures.length > 0) throw new AggregateError([error, ...failures], '기존 역할 정보를 모두 복구하지 못했습니다.');
          throw error;
        }
        return { ok: true, project: summarize(effectiveUpdated), error: null };
      } catch (error) {
        options.onError?.('project.updateRoles', error, { projectId: id });
        return errorResult('프로젝트 역할을 저장하지 못했습니다.');
      } finally {
        await Promise.all(documents.map((document) => document.dispose()));
      }
    });
  }

  type Delete = IpcInvokeMap['project:delete'];
  async function deleteProject(
    request: Delete['request'],
    cleanup: (project: ProjectSummary) => Promise<void>,
    trashItem: (project: ProjectSummary) => Promise<void>,
  ): Promise<Delete['response']> {
    if (request.mode !== 'unlist' && request.mode !== 'trash') return { ok: false, error: '프로젝트 제거 방식을 확인하세요.' };
    try {
      const checked = await serialized(pathKey(registry), async () => {
        const entries = await readEntries();
        const project = entries.find((entry) => entry.id === request.projectId);
        if (project === undefined) return { ok: false as const, error: '등록된 프로젝트를 찾을 수 없습니다.' };
        if (request.confirmName !== project.name) return { ok: false as const, error: '확인 이름이 프로젝트명과 정확히 일치해야 합니다.' };
        return { ok: true as const, project };
      });
      if (!checked.ok) return { ok: false, error: checked.error };
      const project = checked.project;
      // 외부 콜백(cleanup · trashItem)은 직렬화 락 밖에서 실행해 콜백 내부 find()/list() 재진입 데드락을 방지한다.
      await cleanup(project);
      await serialized(pathKey(registry), async () => {
        const latest = await readEntries();
        await saveEntries(latest.filter((entry) => entry.id !== project.id));
      });
      if (request.mode === 'trash') {
        try {
          await trashItem(project);
        } catch (error) {
          await serialized(pathKey(registry), async () => {
            const latest = await readEntries();
            if (!latest.some((entry) => entry.id === project.id)) {
              await saveEntries([project, ...latest]);
            }
          });
          options.onError?.('project.trash', error, { projectId: project.id });
          return { ok: false, error: '프로젝트를 휴지통으로 이동하지 못했습니다.' };
        }
      }
      return { ok: true, error: null };
    } catch (error) {
      options.onError?.('project.delete', error, { projectId: request.projectId });
      return { ok: false, error: '프로젝트를 제거하지 못했습니다.' };
    }
  }

  return { create, open, list, listRegistered, find, updatePlans, updatePermissionMode, updateRoles, deleteProject,
    migratePermissionPolicies, permissionProfile: (id: string) => permissionProfiles.get(id), readTransferRecord, registerTransfer };
}
