import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { IpcInvokeMap, ProjectCreateRequest, ProjectSummary } from '../../../contracts/ipc-channels';
import { initialDirectories, initialDocuments, initialRootDocuments, initialTemplateDocuments } from './project-documents';

const text = z.string().trim().min(1).max(240).refine((value) => !/[\x00-\x1f]/.test(value));
const plans = z.strictObject({
  claude: z.enum(['ultra', 'max', 'pro', 'disabled']),
  codex: z.enum(['pro_500', 'pro_200', 'pro_100', 'plus', 'go', 'free', 'disabled']),
  gemini: z.enum(['ultra_20x', 'ultra_5x', 'pro', 'plus', 'free', 'disabled']),
});
const role = z.strictObject({ rank: z.enum(['Head', 'Body']), dept: text, cli: z.enum(['claude', 'codex', 'agy']), model: text, effort: text });
const metadata = {
  name: text, dirPath: z.string().min(1).max(32767), kitVersion: text, plans,
  orgPreset: z.enum(['A', 'B', 'C', 'D']), roles: z.array(role).min(1).max(30),
};
const requestSchema = z.strictObject({ ...metadata, mode: z.enum(['new', 'open']), initGit: z.boolean(),
  topic: z.string().trim().min(1).max(4000),
}).superRefine((request, ctx) => {
  if (request.roles.filter((item) => item.rank === 'Head').length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['roles'], message: 'Head를 한 명 지정해야 합니다.' });
  }
  for (const item of request.roles) {
    if (request.plans[item.cli === 'agy' ? 'gemini' : item.cli] === 'disabled') {
      ctx.addIssue({ code: 'custom', path: ['roles'], message: '비활성 CLI에 역할을 배정할 수 없습니다.' });
    }
  }
});
const summarySchema = z.strictObject({ ...metadata, id: z.string(), initials: z.string(), hasHub: z.boolean(),
  hasGit: z.boolean(), lastOpenedAt: z.iso.datetime() });

type ProjectResult = IpcInvokeMap['project:create']['response'];
const systemFs = { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile };
type ProjectFs = typeof systemFs;
export interface ProjectDependencies {
  readonly registryPath: string;
  readonly initGit?: (cwd: string) => Promise<void>;
  readonly now?: () => number;
  readonly fs?: ProjectFs;
  readonly onError?: (scope: string, error: unknown, meta?: Readonly<Record<string, string | number | boolean | null>>) => void;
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

export function createProjectService(options: ProjectDependencies) {
  const fs = options.fs ?? systemFs;
  const registry = localPath(options.registryPath);
  const now = options.now ?? Date.now;
  const errorResult = (message: string): ProjectResult => ({ ok: false, project: null, error: message });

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

  async function hasGit(directory: string): Promise<boolean> {
    try {
      const entry = await fs.stat(path.join(directory, '.git'));
      return entry.isDirectory() || entry.isFile();
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }

  async function list(): Promise<IpcInvokeMap['project:list']['response']> {
    try { return { projects: z.array(summarySchema).parse(JSON.parse(await fs.readFile(registry, 'utf8'))) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { projects: [] }; throw error; }
  }

  async function save(project: ProjectSummary) {
    const { projects } = await list();
    const entries = [project, ...projects.filter((entry) => pathKey(entry.dirPath) !== pathKey(project.dirPath))];
    await fs.mkdir(path.dirname(registry), { recursive: true });
    const temp = path.join(path.dirname(registry), '.ai-stro-registry-' + randomUUID() + '.tmp');
    let owned = false;
    try {
      await fs.writeFile(temp, JSON.stringify(entries, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      owned = true;
      await fs.rename(temp, registry);
    } catch (error) {
      if (owned) await fs.rm(temp, { force: true });
      throw error;
    }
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
    try {
      const hub = path.join(stage, '_ai_hub');
      for (const folder of initialDirectories) await fs.mkdir(path.join(hub, folder), { recursive: true });
      for (const [filename, content] of Object.entries(initialDocuments(request))) {
        await fs.writeFile(path.join(hub, '00_plan', filename), content, { encoding: 'utf8', flag: 'wx' });
      }
      for (const [filename, content] of Object.entries(initialTemplateDocuments())) {
        await fs.writeFile(path.join(hub, 'templates', filename), content, { encoding: 'utf8', flag: 'wx' });
      }
      // 루트 문서(START.md · 역할 지침 3종)도 먼저 스테이징한다(DEC-35).
      const rootDocs = Object.entries(initialRootDocuments(request));
      const rootStage = path.join(stage, 'root');
      await fs.mkdir(rootStage);
      for (const [filename, content] of rootDocs) {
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
        await fs.rename(path.join(stage, '.git'), path.join(destination, '.git'));
        gitMoved = true;
      }
      for (const [filename] of rootDocs) {
        const target = path.join(destination, filename);
        // 같은 이름이 이미 있으면(파일·폴더 무엇이든) 사용자의 것이므로 건드리지 않는다.
        if (await publishIfAbsent(path.join(rootStage, filename), target)) rootMoved.push(target);
      }
      await fs.rename(hub, targetHub);
      published = true;
    } finally {
      try {
        if (!published) {
          // 되돌리기는 항목별로 끝까지 시도한다(하나가 잠겨 있어도 나머지 정리와 .git 복귀를 막지 않는다).
          for (const target of rootMoved) await fs.rm(target, { force: true }).catch(() => undefined);
          if (gitMoved) await fs.rename(path.join(destination, '.git'), path.join(stage, '.git'));
          if (ownsDestination) await fs.rmdir(destination);
        }
      } finally { await fs.rm(stage, { recursive: true, force: true }); }
    }
  }

  async function current(project: ProjectSummary): Promise<ProjectSummary> {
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
        const { projects } = await list();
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
          await initialize(request, parent, dirPath, destinationExisted);
          initialized = true;
        } else {
          dirPath = localPath(await fs.realpath(requested));
          if (!await isDir(dirPath)) return errorResult('열 수 있는 프로젝트 폴더가 아닙니다.');
        }
        const registered = projects.find((entry) => pathKey(entry.dirPath) === pathKey(dirPath));
        const project = await current(registered ?? {
          id: createHash('sha256').update(pathKey(dirPath)).digest('hex').slice(0, 24),
          name: request.name, initials: Array.from(request.name).slice(0, 2).join('').toUpperCase(), dirPath,
          kitVersion: request.kitVersion, orgPreset: request.orgPreset, plans: request.plans, roles: request.roles,
          hasHub: false, hasGit: false, lastOpenedAt: '',
        });
        await save(project);
        return { ok: true, project, error: null };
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
        const { projects } = await list();
        const prior = projects.find((entry) => pathKey(entry.dirPath) === pathKey(dirPath));
        if (!prior) return errorResult('등록되지 않은 폴더입니다. 마법사의 기존 프로젝트 열기에서 먼저 등록하세요.');
        const project = await current(prior);
        await save(project);
        return { ok: true, project, error: null };
      } catch (error) {
        options.onError?.('project.open', error, { dirPath: typeof input === 'string' ? input : null });
        return errorResult('등록된 프로젝트를 열 수 없습니다.');
      }
    });
  }

  return { create, open, list };
}
