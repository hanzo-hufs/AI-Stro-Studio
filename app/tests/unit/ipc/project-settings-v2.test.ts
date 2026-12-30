import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRuleFileName } from '../../../contracts/ipc-channels';
import { createGlobalSettings } from '../../../src/main/projects/global-settings';
import { createProjectActions } from '../../../src/main/projects/project-actions';
import { createProjectService } from '../../../src/main/projects/registry';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const startMarker = '<!-- AISTRO-COMMON-RULES:START -->';
const endMarker = '<!-- AISTRO-COMMON-RULES:END -->';
const selectedPlans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' };
const globalPlans: PersonalPlansConfig = { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' };

let testDir: string;
beforeEach(async () => { testDir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-project-settings-')); });
afterEach(async () => {
  vi.mocked(rename).mockReset();
  await rm(testDir, { recursive: true, force: true });
});

it('자리비움과 Body 우선순위를 저장하며 자동 전환은 최신 수동 설정에 적용한다', async () => {
  const updates = vi.fn();
  const store = createGlobalSettings({ userDataDir: testDir, onAwayModeChanged: updates });
  const initial = (await store.read()).settings;
  expect(initial.awayMode).toBeUndefined();
  expect(initial.headFailover?.bodyPriority).toBeUndefined();
  const headFailover = { ...initial.headFailover!, bodyPriority: ['grok', 'deepseek'] as const };
  const awayMode = { active: true, source: 'manual' as const, expiresAt: null, autoOnScreenLock: true, updatedAt: '2026-12-17T10:00:00Z' };
  const user = store.update({ patch: { awayMode, headFailover } });
  const system = store.updateAway(current => current?.source === 'system-lock' ? { ...current, active: false } : undefined);
  expect((await user).ok).toBe(true);
  expect((await system).ok).toBe(true);
  expect(updates).toHaveBeenCalledExactlyOnceWith(awayMode);
  expect((await createGlobalSettings({ userDataDir: testDir }).read()).settings).toMatchObject({ awayMode, headFailover });
  const lidAway = { ...awayMode, source: 'lid-close' as const, autoOnLidClose: false };
  expect((await store.update({ patch: { awayMode: lidAway } })).ok).toBe(true);
  expect((await store.read()).settings.awayMode).toEqual(lidAway);
  const invalid = { ...lidAway, autoOnLidClose: 'false' } as unknown as typeof lidAway;
  expect((await store.update({ patch: { awayMode: invalid } })).ok).toBe(false);
  expect((await store.update({ patch: { awayMode: { ...awayMode, expiresAt: 'invalid' } } })).ok).toBe(false);
  expect((await store.update({ patch: { headFailover: { ...headFailover, bodyPriority: ['grok', 'grok'] } } })).ok).toBe(false);
});

async function projectFixture() {
  const dirPath = path.join(testDir, 'registered');
  const registryPath = path.join(testDir, 'userData', 'projects.json');
  const settings = createGlobalSettings({ userDataDir: path.dirname(registryPath) });
  const registryOptions = {
    registryPath,
    globalPlans: async () => (await settings.read()).settings.fallbackPlans,
  };
  const projects = createProjectService(registryOptions);
  await mkdir(dirPath);
  const created = await projects.create({
    mode: 'open', name: '이름 그대로', dirPath, kitVersion: '1.0.0', initGit: false,
    topic: '프로젝트 테스트', orgPreset: 'A', plans: selectedPlans,
    roles: [{ rank: 'Head', dept: '개발', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
  });
  if (created.project === null) throw new Error(created.error ?? '프로젝트 등록 실패');
  const projectId = created.project.id;
  const deletionSteps: string[] = [];
  const actions = createProjectActions({
    projects,
    closeProjectSessions: async (project) => { deletionSteps.push(`close:${project.id}`); },
    deleteProjectSessions: async (id) => { deletionSteps.push(`clear:${id}`); },
    trashItem: async (directory) => {
      expect(await projects.find(projectId)).toBeNull();
      deletionSteps.push(`trash:${directory}`);
    },
  });
  return { actions, projects, projectId, dirPath, deletionSteps, registryOptions, settings };
}

describe('프로젝트 규칙 저장', () => {
  it('공통 블록만 교체하고 기존 줄바꿈과 파일별 본문을 유지하며 누락 파일은 만들지 않는다', async () => {
    const { actions, projectId, dirPath } = await projectFixture();
    const start = path.join(dirPath, 'START.md');
    const gpt = path.join(dirPath, 'GPT.md');
    await writeFile(start, `# 시작\r\n\r\n${startMarker}\r\n이전 규칙\r\n${endMarker}\r\n\r\n시작 문서\r\n`);
    await writeFile(gpt, '# Codex\n');
    expect((await actions.readRules({ projectId })).commonRules).toBe('이전 규칙');

    const result = await actions.writeRules({ projectId, mode: 'common', commonRules: '공유 규칙\n둘째 줄' });

    expect(result).toEqual({ ok: true, updatedFiles: ['START.md', 'GPT.md'], error: null });
    expect(await readFile(start, 'utf8')).toBe(`# 시작\r\n\r\n${startMarker}\r\n공유 규칙\r\n둘째 줄\r\n${endMarker}\r\n\r\n시작 문서\r\n`);
    expect(await readFile(gpt, 'utf8')).toBe(`# Codex\n\n${startMarker}\n공유 규칙\n둘째 줄\n${endMarker}\n`);
    expect(await actions.readRules({ projectId })).toMatchObject({
      ok: true, commonRules: '공유 규칙\n둘째 줄', files: { 'GEMINI.md': null, 'CLAUDE.md': null },
    });
    expect((await readdir(dirPath)).sort()).toEqual(['GPT.md', 'START.md']);
  });

  it('대상 밖 이름을 거부하고 지정한 이름만 저장한다', async () => {
    const { actions, projectId, dirPath } = await projectFixture();
    const outside = path.join(testDir, 'START.md');
    await writeFile(outside, '외부 원본');

    await expect(actions.writeRules({ projectId, mode: 'single', fileName: '../START.md' as ProjectRuleFileName, content: '변경' })).resolves.toMatchObject({ ok: false });
    await expect(actions.writeRules({ projectId, mode: 'single', fileName: 'CLAUDE.md', content: '개별 지침\n' })).resolves.toEqual({ ok: true, updatedFiles: ['CLAUDE.md'], error: null });
    expect(await readFile(outside, 'utf8')).toBe('외부 원본');
    expect(await readFile(path.join(dirPath, 'CLAUDE.md'), 'utf8')).toBe('개별 지침\n');
  });

  it('대상에 잘못 닫힌 공통 블록이 있으면 다른 파일의 규칙도 유지한다', async () => {
    const { actions, projectId, dirPath } = await projectFixture();
    const start = path.join(dirPath, 'START.md');
    await writeFile(start, '원본\n');
    await writeFile(path.join(dirPath, 'GPT.md'), `# Codex\n${startMarker}\n닫히지 않은 블록`);

    await expect(actions.writeRules({ projectId, mode: 'common', commonRules: '새 규칙' })).resolves.toMatchObject({ ok: false, updatedFiles: [] });
    expect(await readFile(start, 'utf8')).toBe('원본\n');
    expect((await readdir(dirPath)).sort()).toEqual(['GPT.md', 'START.md']);
  });

  it('중간 파일 교체가 실패하면 앞에서 교체한 파일을 복구한다', async () => {
    const { actions, projectId, dirPath } = await projectFixture();
    const start = path.join(dirPath, 'START.md');
    const gemini = path.join(dirPath, 'GEMINI.md');
    await writeFile(start, 'START 원본\n');
    await writeFile(gemini, 'GEMINI 원본\n');
    const { rename: realRename } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let contentDuringFailure: string | undefined;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === gemini) {
        contentDuringFailure = await readFile(start, 'utf8');
        throw new Error('GEMINI.md 교체 오류');
      }
      return realRename(from, to);
    });

    await expect(actions.writeRules({ projectId, mode: 'common', commonRules: '새 규칙' })).resolves.toMatchObject({ ok: false, updatedFiles: [] });
    expect(contentDuringFailure).toContain('새 규칙');
    expect(await readFile(start, 'utf8')).toBe('START 원본\n');
    expect(await readFile(gemini, 'utf8')).toBe('GEMINI 원본\n');
    expect((await readdir(dirPath)).sort()).toEqual(['GEMINI.md', 'START.md']);
  });

  it('규칙 이름을 사용한 디렉터리 링크를 따라가지 않는다', async () => {
    const { actions, projectId, dirPath } = await projectFixture();
    const outside = path.join(testDir, 'outside');
    await mkdir(outside);
    await symlink(outside, path.join(dirPath, 'START.md'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(actions.readRules({ projectId })).resolves.toMatchObject({ ok: false });
    await expect(actions.writeRules({ projectId, mode: 'single', fileName: 'START.md', content: '변경' })).resolves.toMatchObject({ ok: false });
    expect(await realpath(path.join(dirPath, 'START.md'))).toBe(outside);
  });
});

describe('프로젝트 레지스트리', () => {
  it('새로 초기화한 프로젝트의 킥오프 자격만 재시작 뒤에도 복원한다', async () => {
    const { projects, registryOptions, projectId } = await projectFixture();
    const result = await projects.create({
      mode: 'new', name: '새 프로젝트', dirPath: path.join(testDir, 'new-project'), kitVersion: '1.0.0', initGit: false,
      topic: '새 프로젝트 테스트', orgPreset: 'A', plans: selectedPlans,
      roles: [{ rank: 'Head', dept: '개발', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
    });
    expect(result.ok).toBe(true);
    const created = result.project!;
    expect(created).not.toHaveProperty('kickoffEligible');

    const reopened = createProjectService(registryOptions);
    expect((await reopened.open(created.dirPath)).project).not.toHaveProperty('kickoffEligible');
    expect(await reopened.find(created.id)).toMatchObject({ kickoffEligible: true });
    expect(await reopened.find(projectId)).not.toHaveProperty('kickoffEligible');
    for (const item of (await reopened.list()).projects) expect(item).not.toHaveProperty('kickoffEligible');
  });

  it('DEC-217: project:plans-update는 프로젝트 전용 요금제를 만들지 않고 항상 전역 정본을 따른다(하위 호환)', async () => {
    const { actions, registryOptions, projects, projectId, dirPath, settings } = await projectFixture();
    expect((await projects.find(projectId))?.plans).toEqual(globalPlans);
    // 입력은 검증만 하고 전역 값으로 정리된다.
    await expect(actions.updatePlans({ projectId, plans: selectedPlans })).resolves.toMatchObject({
      ok: true, project: { plans: globalPlans, customPlansOverride: false },
    });
    // 스키마 검증은 그대로(잘못된 요금제 id는 거부).
    await expect(actions.updatePlans({ projectId, plans: { ...selectedPlans, claude: 'bogus' } as never })).resolves.toMatchObject({ ok: false });

    const reopened = createProjectService(registryOptions);
    expect((await reopened.open(dirPath)).project).toMatchObject({ plans: globalPlans });
    await expect(actions.updatePlans({ projectId, plans: null })).resolves.toMatchObject({
      ok: true, project: { plans: globalPlans, customPlansOverride: false },
    });
    const newDefault = { claude: 'ultra', codex: 'go', gemini: 'plus', copilot: 'pro_student' } as const;
    await settings.update({ patch: { fallbackPlans: newDefault } });
    expect((await reopened.find(projectId))?.plans).toEqual(newDefault);
  });

  it('DEC-217: 옛 projects.json의 customPlansOverride:true 레코드도 별도 조작 없이 전역 정본을 따른다(list·find·open)', async () => {
    const { registryOptions, projects, projectId, dirPath, settings } = await projectFixture();
    const registry = registryOptions.registryPath;
    const entries = JSON.parse(await readFile(registry, 'utf8')) as Record<string, unknown>[];
    await writeFile(registry, JSON.stringify(entries.map((entry) => ({ ...entry, plans: selectedPlans, customPlansOverride: true }))));
    const reopened = createProjectService(registryOptions);
    expect((await reopened.find(projectId))?.plans).toEqual(globalPlans);
    expect((await reopened.list()).projects[0]?.plans).toEqual(globalPlans);
    expect((await reopened.open(dirPath)).project?.plans).toEqual(globalPlans);
    const updatedGlobal = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
    await settings.update({ patch: { fallbackPlans: updatedGlobal } });
    expect((await reopened.find(projectId))?.plans).toEqual(updatedGlobal);
    expect(await projects.find(projectId)).toMatchObject({ plans: updatedGlobal });
  });

  it('DEC-217: 새 프로젝트 마법사에서 고른 요금제가 전역과 달라도 customPlansOverride를 만들지 않고 전역을 따른다', async () => {
    const { registryOptions, projects, settings } = await projectFixture();
    const customPlans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'free', copilot: 'free' };
    const createdCustom = await projects.create({
      mode: 'new', name: '커스텀 요금제', dirPath: path.join(testDir, 'custom-plans'), kitVersion: '1.0.0', initGit: false,
      topic: 'Copilot 포함 프로젝트', orgPreset: 'A', plans: customPlans,
      roles: [{ rank: 'Head', dept: '개발', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
    });
    expect(createdCustom.ok).toBe(true);
    expect(createdCustom.project).toMatchObject({ plans: globalPlans });
    expect(createdCustom.project?.customPlansOverride).toBeUndefined();

    const createdGlobal = await projects.create({
      mode: 'new', name: '전역 동일 요금제', dirPath: path.join(testDir, 'same-global'), kitVersion: '1.0.0', initGit: false,
      topic: '전역 동일 프로젝트', orgPreset: 'A', plans: globalPlans,
      roles: [{ rank: 'Head', dept: '개발', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
    });
    expect(createdGlobal.ok).toBe(true);
    expect(createdGlobal.project?.customPlansOverride).toBeUndefined();

    const updatedGlobal = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
    await settings.update({ patch: { fallbackPlans: updatedGlobal } });
    const reopened = createProjectService(registryOptions);
    expect((await reopened.find(createdCustom.project!.id))?.plans).toEqual(updatedGlobal);
    expect((await reopened.find(createdGlobal.project!.id))?.plans).toEqual(updatedGlobal);
  });

  it('프로젝트 이름이 정확히 일치할 때만 세션 정리와 휴지통 이동을 순서대로 실행한다', async () => {
    const { actions, projects, projectId, dirPath, deletionSteps } = await projectFixture();
    await expect(actions.deleteProject({ projectId, mode: 'trash', confirmName: '이름 그대로 ' })).resolves.toMatchObject({ ok: false });
    expect(deletionSteps).toEqual([]);
    expect(await projects.find(projectId)).not.toBeNull();

    await expect(actions.deleteProject({ projectId, mode: 'trash', confirmName: '이름 그대로' })).resolves.toEqual({ ok: true, error: null });
    expect(deletionSteps).toEqual([`close:${projectId}`, `clear:${projectId}`, `trash:${dirPath}`]);
    expect(await projects.find(projectId)).toBeNull();
  });

  it('목록에서만 제거할 때는 디렉터리를 그대로 두고 휴지통 실행기를 호출하지 않는다', async () => {
    const { actions, projects, projectId, dirPath, deletionSteps } = await projectFixture();
    await writeFile(path.join(dirPath, 'START.md'), '보존 파일');

    await expect(actions.deleteProject({ projectId, mode: 'unlist', confirmName: '이름 그대로' })).resolves.toEqual({ ok: true, error: null });
    expect(deletionSteps).toEqual([`close:${projectId}`, `clear:${projectId}`]);
    expect(await projects.find(projectId)).toBeNull();
    expect(await readFile(path.join(dirPath, 'START.md'), 'utf8')).toBe('보존 파일');
  });

  it('휴지통 호출에 실패하면 프로젝트를 다시 표시해 재시도할 수 있다', async () => {
    const { projects, projectId, dirPath } = await projectFixture();
    const unavailableTrash = createProjectActions({
      projects,
      closeProjectSessions: async () => {},
      deleteProjectSessions: async () => {},
      trashItem: async () => { throw new Error('휴지통 서비스 오류'); },
    });

    await expect(unavailableTrash.deleteProject({ projectId, mode: 'trash', confirmName: '이름 그대로' })).resolves.toMatchObject({ ok: false });
    expect(await projects.find(projectId)).toMatchObject({ id: projectId, dirPath });
  });
});

describe('전역 설정 영속화', () => {
  it('저장된 defaultPermissionMode full-access는 읽고 쓸 때 proactive로 되돌린다', async () => {
    const settings = createGlobalSettings({ userDataDir: testDir });
    const { settings: current } = await settings.read();
    const file = path.join(testDir, 'settings.json');
    await writeFile(file, `${JSON.stringify({ ...current, defaultPermissionMode: 'full-access' }, null, 2)}\n`);
    const loaded = await createGlobalSettings({ userDataDir: testDir }).read();
    expect(loaded.settings.defaultPermissionMode).toBe('proactive');
    const saved = await settings.update({ patch: { theme: 'paper' } });
    expect(saved.ok).toBe(true);
    expect(saved.settings.defaultPermissionMode).toBe('proactive');
    expect(JSON.parse(await readFile(file, 'utf8')).defaultPermissionMode).toBe('proactive');
  });

  it('테마 저장 성공은 리스너를 호출하고 저장 실패는 이전 테마만 유지한다', async () => {
    const themes: Array<'nocturne' | 'paper'> = [];
    const settings = createGlobalSettings({
      userDataDir: testDir,
      onThemeChanged: (theme) => themes.push(theme),
    });

    await expect(settings.update({ patch: { theme: 'paper' } })).resolves.toMatchObject({ ok: true });
    expect(themes).toEqual(['paper']);

    const settingsPath = path.join(testDir, 'settings.json');
    await rm(settingsPath, { force: true });
    await mkdir(settingsPath);
    await expect(settings.update({ patch: { theme: 'nocturne' } })).resolves.toMatchObject({ ok: false });
    expect(themes).toEqual(['paper']);
  });

  it('부분 요금제 재정의를 저장하고 비워진 값은 자동 감지로 되돌린다', async () => {
    const settings = createGlobalSettings({ userDataDir: testDir });
    const file = path.join(testDir, 'settings.json');
    const stored = { codex: 'plus', copilot: 'pro_student' } as const;
    await expect(settings.update({ patch: { planOverrides: { ...stored, claude: undefined } } })).resolves.toMatchObject({ ok: true });
    expect(JSON.parse(await readFile(file, 'utf8')).planOverrides).toStrictEqual(stored);
    const reopened = createGlobalSettings({ userDataDir: testDir });
    expect((await reopened.read()).settings.planOverrides).toStrictEqual(stored);

    await reopened.update({ patch: { theme: 'paper' } });
    expect((await reopened.read()).settings.planOverrides).toStrictEqual(stored);
    const partial = await reopened.update({ patch: { planOverrides: { copilot: 'free', codex: undefined } } });
    expect(partial.settings.planOverrides).toStrictEqual({ copilot: 'free' });

    const cleared = await reopened.update({ patch: { planOverrides: {} } });
    expect(cleared.settings).not.toHaveProperty('planOverrides');
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('planOverrides');
    await writeFile(file, JSON.stringify({ ...cleared.settings, planOverrides: {} }));
    expect((await reopened.read()).settings).not.toHaveProperty('planOverrides');

    await reopened.update({ patch: { planOverrides: stored } });
    const reset = await reopened.update({ patch: { planOverrides: undefined } });
    expect(reset.settings).not.toHaveProperty('planOverrides');
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('planOverrides');
    expect((await reopened.read()).settings).toMatchObject({ theme: 'paper', fallbackPlans: globalPlans });
  });

  it('설정이 없거나 손상되면 기본값으로 읽고 동시 패치가 각각 저장된다', async () => {
    const settings = createGlobalSettings({ userDataDir: testDir });
    const settingsFile = path.join(testDir, 'settings.json');
    const defaults = {
      theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
      officeSeasonMode: 'auto',
      quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
    };
    expect(await settings.read()).toMatchObject({ settings: defaults });
    await writeFile(settingsFile, '손상된 JSON');
    expect(await settings.read()).toMatchObject({ settings: defaults });

    const results = await Promise.all([
      settings.update({ patch: { theme: 'paper' } }),
      createGlobalSettings({ userDataDir: testDir }).update({ patch: { officeAnimation: 'static' } }),
    ]);
    expect(results.map(({ ok }) => ok)).toEqual([true, true]);
    const expected = { ...defaults, theme: 'paper', officeAnimation: 'static' };
    expect(await createGlobalSettings({ userDataDir: testDir }).read()).toMatchObject({ settings: expected });
    expect(JSON.parse(await readFile(settingsFile, 'utf8'))).toMatchObject(expected);
    const files = await readdir(testDir);
    expect(files.filter((name) => !name.startsWith('settings.json.corrupt-'))).toEqual(['settings.json']);
    expect(files.some((name) => name.startsWith('settings.json.corrupt-') && name.endsWith('.bak'))).toBe(true);
  });

  it('구버전 설정에서 시즌만 기본값으로 읽고, 변경한 시즌을 이후 패치와 재시작에도 유지한다', async () => {
    const options = { userDataDir: testDir };
    const settings = createGlobalSettings(options);
    const { officeSeasonMode, ...previousSettings } = (await settings.read()).settings;
    expect(officeSeasonMode).toBe('auto');
    const settingsPath = path.join(testDir, 'settings.json');
    const legacy = { ...previousSettings, theme: 'paper', terminalFontSize: 18 };
    await writeFile(settingsPath, JSON.stringify(legacy));

    expect((await settings.read()).settings).toEqual({ ...legacy, officeSeasonMode: 'auto' });
    await expect(settings.update({ patch: { officeSeasonMode: 'halloween' } })).resolves.toMatchObject({ ok: true });
    const reopened = createGlobalSettings(options);
    await expect(reopened.update({ patch: { terminalFontSize: 20 } })).resolves.toMatchObject({ ok: true });
    expect((await reopened.read()).settings).toEqual({ ...legacy, terminalFontSize: 20, officeSeasonMode: 'halloween' });
    expect(JSON.parse(await readFile(settingsPath, 'utf8')).officeSeasonMode).toBe('halloween');
  });

  it('설정 파일 교체에 실패하면 이전에 읽은 안전한 설정을 돌려주고 임시 파일을 치운다', async () => {
    const settingsPath = path.join(testDir, 'settings.json');
    await mkdir(settingsPath);
    const settings = createGlobalSettings({ userDataDir: testDir });

    await expect(settings.update({ patch: { theme: 'paper' } })).resolves.toMatchObject({ ok: false, settings: { theme: 'nocturne' } });
    expect((await stat(settingsPath)).isDirectory()).toBe(true);
    expect(await readdir(testDir)).toEqual(['settings.json']);
  });
});
