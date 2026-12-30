import type { IpcInvokeMap, ProjectSummary } from '../../../contracts/ipc-channels';
import type { createProjectService } from './registry';
import { assertProjectDirectory, readProjectRules, writeProjectRules } from './rules';

export interface ProjectActionsOptions {
  readonly projects: Pick<ReturnType<typeof createProjectService>, 'find' | 'updatePlans' | 'deleteProject'>;
  readonly closeProjectSessions: (project: ProjectSummary) => Promise<void>;
  readonly deleteProjectSessions: (id: string) => Promise<unknown>;
  readonly trashItem: (directory: string) => Promise<void>;
  readonly validateProjectDir?: (project: ProjectSummary) => Promise<boolean>;
  readonly onError?: (scope: string, error: unknown, meta: { readonly projectId: string }) => void;
}

export function createProjectActions(options: ProjectActionsOptions) {
  const operations = new Map<string, Promise<unknown>>();
  function serialized<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const prior = operations.get(id) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(operation);
    operations.set(id, next);
    void next.finally(() => { if (operations.get(id) === next) operations.delete(id); }).catch(() => undefined);
    return next;
  }

  async function trustedProject(projectId: string): Promise<ProjectSummary> {
    const project = await options.projects.find(projectId);
    if (project === null) throw new Error('등록된 프로젝트를 찾을 수 없습니다.');
    if (options.validateProjectDir && !await options.validateProjectDir(project)) {
      throw new Error('프로젝트 폴더를 확인할 수 없습니다.');
    }
    return project;
  }

  type ReadRules = IpcInvokeMap['project:rules-read'];
  function readRules({ projectId }: ReadRules['request']): Promise<ReadRules['response']> {
    return serialized(projectId, async () => {
      try {
        const project = await trustedProject(projectId);
        return { ok: true, ...await readProjectRules(project.dirPath), error: null };
      } catch (error) {
        options.onError?.('project.readRules', error, { projectId });
        return {
          ok: false, files: { 'START.md': null, 'GEMINI.md': null, 'CLAUDE.md': null, 'GPT.md': null, 'DEEPSEEK.md': null, 'GROK.md': null, 'AGENTS.md': null, 'COPILOT.md': null },
          commonRules: '', error: '프로젝트 규칙을 읽지 못했습니다.',
        };
      }
    });
  }

  type WriteRules = IpcInvokeMap['project:rules-write'];
  function writeRules(request: WriteRules['request']): Promise<WriteRules['response']> {
    return serialized(request.projectId, async () => {
      try {
        const project = await trustedProject(request.projectId);
        const updatedFiles = await writeProjectRules(project.dirPath, request);
        return { ok: true, updatedFiles, error: null };
      } catch (error) {
        options.onError?.('project.writeRules', error, { projectId: request.projectId });
        return { ok: false, updatedFiles: [], error: '프로젝트 규칙을 저장하지 못했습니다.' };
      }
    });
  }

  type UpdatePlans = IpcInvokeMap['project:plans-update'];
  function updatePlans(request: UpdatePlans['request']): Promise<UpdatePlans['response']> {
    return options.projects.updatePlans(request.projectId, request.plans);
  }

  type Delete = IpcInvokeMap['project:delete'];
  function deleteProject(request: Delete['request']): Promise<Delete['response']> {
    async function validateTrashDirectory(project: ProjectSummary): Promise<void> {
      if (options.validateProjectDir && !await options.validateProjectDir(project)) {
        throw new Error('휴지통으로 이동할 프로젝트 폴더를 확인할 수 없습니다.');
      }
      await assertProjectDirectory(project.dirPath);
    }

    return serialized(request.projectId, () => options.projects.deleteProject(request, async (project) => {
      if (request.mode === 'trash') await validateTrashDirectory(project);
      await options.closeProjectSessions(project);
      await options.deleteProjectSessions(project.id);
    }, async (project) => {
      await validateTrashDirectory(project);
      await options.trashItem(project.dirPath);
    }));
  }

  return { readRules, writeRules, updatePlans, deleteProject };
}
