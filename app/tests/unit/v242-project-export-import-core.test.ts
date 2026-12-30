import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectRecord, ProjectTransferProgress } from '../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, type DriverStartRequest, type NormalizedChatEvent, type ProtocolSessionDriver, type UserInputPart,
} from '../../contracts/protocol-engine';
import { ChatService } from '../../src/main/chat';
import { ChatStore } from '../../src/main/chat-store';
import { createAppServices } from '../../src/main/ipc/app-services';
import { ChatEventBus } from '../../src/main/protocol';
import { exportProjectBundle, importProjectBundle, inspectProjectBundle, isSafeBundleEntry } from '../../src/main/projects/project-transfer';
import { createProjectService } from '../../src/main/projects/registry';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));

const at = '2026-12-15T00:00:00.000Z';

async function seed(root: string) {
  const userDataDir = path.join(root, 'profile');
  const workspace = path.join(root, '원본 작업 공간');
  const project: ProjectRecord = {
    id: 'project-id', name: '프로젝트 이름', initials: 'P', dirPath: workspace, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'GPT-6.2 Sol', effort: 'high' }],
    hasHub: true, hasGit: true, lastOpenedAt: at, permissionMode: 'ask', roleKeys: ['role-stable'],
  };
  const files = {
    '.git/HEAD': 'ref: refs/heads/main', '_ai_hub/00_plan/STATUS.md': '현재 계획 요지',
    '한글 파일명.txt': '한글 내용', '😀.txt': '다국어 경로', '.env': 'TEST=1', 'node_modules/pkg/index.js': 'export {}',
  };
  async function put(file: string, contents: string) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
  for (const [name, contents] of Object.entries(files)) await put(path.join(workspace, name), contents);
  const registryPath = path.join(userDataDir, 'projects.json');
  await put(registryPath, JSON.stringify([project]));
  const attachment = path.join(userDataDir, 'attachments', project.id, 'img.png');
  await put(attachment, 'image');
  await put(path.join(userDataDir, 'activity', project.id, 'log.txt'), 'activity');
  await put(path.join(userDataDir, 'chat', project.id, 'sessionRef.json'), '"old"');
  await put(path.join(userDataDir, 'dispatch-ledger.json'), JSON.stringify({ version: 1, entries: [
    { projectId: project.id, ai: 'codex', taskId: 'TASK-001', at, outcome: 'queued' },
    { projectId: 'unrelated', ai: 'codex', taskId: 'TASK-002', at, outcome: 'ok' },
  ] }));
  await put(path.join(userDataDir, 'dispatch-queue.json'), JSON.stringify([
    { projectId: project.id, taskId: 'TASK-001', cli: 'codex', roleKey: 'role-0', stableRole: 'role-stable',
      selection: { model: 'GPT-6.2 Sol', effort: 'high' }, allowHighCost: false, queuedAt: 1, priority: 1 },
  ]));
  const store = new ChatStore(userDataDir);
  await store.upsertSession({ projectId: project.id, roleKey: 'role-stable', cli: 'codex',
    providerSessionId: '00000000-0000-4000-8000-000000000001', kickoffSent: true });
  await store.appendItem(project.id, 'role-stable', {
    kind: 'user', id: 'message', at, turnId: 'turn', text: '이전 프로젝트 질문', origin: 'user',
    pathAttachments: [{ kind: 'file', path: attachment, name: 'img.png' }],
  });
  await store.flush();
  return { project, userDataDir, files, workspace, registryPath, projects: createProjectService({ registryPath }) };
}

it('Windows bsdtar로 실제 파일, 대화와 조직을 복원하고 첫 사용자 턴에만 맥락을 보낸다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-transfer-')));
  try {
    const { project, userDataDir, files, workspace, projects } = await seed(root);
    const destPath = path.join(root, '내보낸 프로젝트.aistro.zip');
    const push = vi.fn();
    const options = { projects, userDataDir, appVersion: '2.4.2', push, unlist: vi.fn() };
    expect(await exportProjectBundle({ projectId: project.id, destPath: path.join(workspace, 'self.aistro.zip'),
      unlistAfterExport: false }, options)).toMatchObject({ ok: false });
    const exported = await exportProjectBundle({ projectId: project.id, destPath, unlistAfterExport: false }, options);
    expect(exported).toMatchObject({ ok: true, manifest: { hasGit: true, chatMessageCount: 1, attachmentCount: 1 } });
    expect((await readFile(destPath)).readUInt16LE(8)).toBe(8);
    expect(await inspectProjectBundle({ archivePath: destPath }, projects)).toMatchObject({ ok: true, nameConflict: true });
    const request = { archivePath: destPath, destParentDir: root, folderName: '새 폴더' };
    const imported = await importProjectBundle(request, options);
    expect(imported).toMatchObject({ ok: true, restoredAttachments: 1, project: { roles: project.roles, plans: project.plans } });
    const restored = imported.project!;
    expect(restored.id).not.toBe(project.id);
    expect(await projects.readTransferRecord(restored.id)).toMatchObject({ roles: project.roles, roleKeys: project.roleKeys });
    const ledger = JSON.parse(await readFile(path.join(userDataDir, 'dispatch-ledger.json'), 'utf8'));
    expect(ledger.entries.filter((row: { projectId: string }) => row.projectId === restored.id))
      .toEqual([expect.objectContaining({ taskId: 'TASK-001' })]);
    const queue = JSON.parse(await readFile(path.join(userDataDir, 'dispatch-queue.json'), 'utf8'));
    expect(queue).toContainEqual(expect.objectContaining({ projectId: restored.id, taskId: 'TASK-001' }));
    for (const [name, contents] of Object.entries(files)) expect(await readFile(path.join(restored.dirPath, name), 'utf8')).toBe(contents);
    expect(await importProjectBundle(request, options)).toMatchObject({ ok: false });
    const occupied = path.join(root, '기존 폴더');
    await mkdir(occupied);
    await writeFile(path.join(occupied, 'keep.txt'), 'keep');
    expect(await importProjectBundle({ ...request, folderName: '기존 폴더' }, options)).toMatchObject({ ok: false });
    expect(await readFile(path.join(occupied, 'keep.txt'), 'utf8')).toBe('keep');
    const newProfile = path.join(root, '다른 프로필');
    const newProjects = createProjectService({ registryPath: path.join(newProfile, 'projects.json') });
    expect(await importProjectBundle({ ...request, folderName: '다른 환경' },
      { ...options, projects: newProjects, userDataDir: newProfile })).toMatchObject({ ok: true, project: { id: project.id } });
    const link = path.join(workspace, '연결된 폴더');
    await symlink(occupied, link, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      expect(await exportProjectBundle({ projectId: project.id, destPath: path.join(root, '링크.aistro.zip'),
        unlistAfterExport: false }, options)).toMatchObject({ ok: false });
    } finally { await rm(link); }
    const chatDir = path.join(userDataDir, 'chat', restored.id);
    await expect(readFile(path.join(chatDir, 'sessionRef.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const store = new ChatStore(userDataDir);
    expect(await store.getSession(restored.id, 'role-stable')).toMatchObject({ providerSessionId: null });
    expect((await store.readPage(restored.id, 'role-stable')).items).toMatchObject([{
      text: '이전 프로젝트 질문',
      pathAttachments: [{ path: path.join(userDataDir, 'attachments', restored.id, 'img.png') }],
    }]);

    let bus: ChatEventBus;
    const sent = vi.fn(async (_parts: readonly UserInputPart[]) => ({ accepted: true as const, turnId: 'sent' }));
    const start = vi.fn(async (req: DriverStartRequest) => {
      bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(at) });
      bus.on((event) => listener?.(event));
      const bound = { providerSessionId: null, resumed: false, model: null, effort: null };
      bus.emit({ type: 'session.bound', ...bound, cli: 'codex', cliVersion: null,
        engine: 'codex-app-server', permissionMode: req.permissionMode });
      return bound;
    });
    let listener: ((event: NormalizedChatEvent) => void) | undefined;
    const driver: ProtocolSessionDriver = {
      cli: 'codex', engine: 'codex-app-server', capabilities: DRIVER_CAPABILITIES['codex-app-server'], supportedVersions: '*',
      launchSpec: () => { throw new Error('테스트용 드라이버'); },
      start, loadHistory: async () => [], sendTurn: sent, interrupt: async () => undefined,
      decideApproval: async () => true, setModel: async () => true, setPermissionMode: async () => true,
      close: async () => undefined,
      onEvent: callback => { listener = callback; return () => { listener = undefined; }; },
    };
    const chat = new ChatService({
      store, importedHandoverUserDataDir: userDataDir, homeDir: root, createDriver: () => driver,
      getProject: async () => ({ ...restored, isNew: false }),
      terminal: { create: () => { throw new Error('테스트용 드라이버'); }, get: () => undefined, kill: async () => undefined },
      push: () => undefined,
    });
    try {
      const opened = await chat.open({ projectId: restored.id, roleKey: 'role-0', cli: 'codex', role: 'Head',
        selection: null, resumeMode: 'auto', start: true });
      expect(opened.error).toBeNull();
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ resume: null }));
      const first = [{ type: 'text', text: '첫 메시지' }] as const;
      expect(await chat.send(opened.sessionId!, first)).toMatchObject({ accepted: true });
      expect(sent.mock.calls[0]?.[0]).toEqual([
        { type: 'text', text: expect.stringContaining('이전 프로젝트 질문') }, ...first,
      ]);
      expect(sent.mock.calls[0]?.[0]?.[0]).toMatchObject({ text: expect.stringContaining('현재 계획 요지') });
      const second = [{ type: 'text', text: '두 번째 메시지' }] as const;
      expect(await chat.send(opened.sessionId!, second)).toMatchObject({ accepted: true });
      expect(sent.mock.calls[1]?.[0]).toEqual(second);
    } finally { await chat.dispose(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

it('IPC 내보내기 성공 후 프로젝트 목록만 정리한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-transfer-ipc-')));
  const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  try {
    const { userDataDir, project, workspace, registryPath } = await seed(root);
    const trashItem = vi.fn();
    const destPath = path.join(root, '이식.aistro.zip');
    const services = await createAppServices({
      userDataDir, resourcesPath: root, trashItem, push: vi.fn(),
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      pickExportDest: async () => ({ canceled: false, filePath: destPath }),
      pickImportFile: async () => ({ canceled: false, filePath: destPath }),
      openExternalUrl: async () => undefined, openPath: async () => '',
    });
    try {
      const ipc = services.handlers.invoke;
      expect(await ipc['project:export-pick-dest']({ projectId: project.id })).toEqual({ canceled: false, filePath: destPath });
      expect(await ipc['project:export']({ projectId: project.id, destPath: path.join(workspace, 'self.aistro.zip'),
        unlistAfterExport: true })).toMatchObject({ ok: false });
      expect(JSON.parse(await readFile(registryPath, 'utf8'))).toHaveLength(1);
      const exported = await ipc['project:export']({ projectId: project.id, destPath, unlistAfterExport: true });
      expect(exported, exported.error)
        .toMatchObject({ ok: true, unlisted: true });
      expect(JSON.parse(await readFile(registryPath, 'utf8'))).toEqual([]);
      expect(await readFile(path.join(workspace, '.git', 'HEAD'), 'utf8')).toContain('refs/heads/main');
      expect(trashItem).not.toHaveBeenCalled();
      expect(await ipc['project:import-pick-file']({})).toEqual({ canceled: false, filePath: destPath });
      expect(await ipc['project:import-inspect']({ archivePath: destPath })).toMatchObject({ ok: true, nameConflict: false });
      expect(await ipc['project:import']({ archivePath: destPath, destParentDir: root, folderName: '복원' }))
        .toMatchObject({ ok: true, project: { roles: project.roles } });
    } finally { await services.dispose(); }
  } finally {
    fakeHome.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('번들 엔트리 검사에서 범위를 벗어나는 경로 및 Windows 예약 경로를 거부한다', () => {
  for (const name of ['../evil.txt', 'workspace/../file', '/workspace/file', 'C:/workspace/file',
    'workspace/dir\\file', 'workspace/nul.txt', 'workspace/file\0', 'workspace/file:stream']) {
    expect(isSafeBundleEntry(name)).toBe(false);
  }
  expect(isSafeBundleEntry('workspace/한글 파일명.txt')).toBe(true);
});

it('임계치 이상의 번들을 ZIP store 방식으로 내보내고 바이트 단위로 복원한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-transfer-store-')));
  try {
    const { project, userDataDir, files, workspace, projects } = await seed(root);
    const binary = Buffer.from([0, 255, 128, 42]);
    await writeFile(path.join(workspace, 'binary.dat'), binary);
    const destPath = path.join(root, 'stored.aistro.zip');
    const storeThresholdBytes = Object.values(files).reduce((size, contents) => size + Buffer.byteLength(contents), binary.length);
    const options = { projects, userDataDir, appVersion: '2.4.2', push: vi.fn(), unlist: vi.fn(), storeThresholdBytes };
    const exported = await exportProjectBundle({ projectId: project.id, destPath, unlistAfterExport: false }, options);
    expect(exported, exported.error).toMatchObject({ ok: true });
    const zip = await readFile(destPath);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.readUInt16LE(8)).toBe(0);
    expect(await inspectProjectBundle({ archivePath: destPath }, projects)).toMatchObject({ ok: true });
    const imported = await importProjectBundle({ archivePath: destPath, destParentDir: root, folderName: 'stored' }, options);
    expect(imported, imported.error).toMatchObject({ ok: true, restoredAttachments: 1 });
    const restored = imported.project!;
    expect(await readFile(path.join(restored.dirPath, 'binary.dat'))).toEqual(binary);
    for (const [name, contents] of Object.entries(files)) {
      expect(await readFile(path.join(restored.dirPath, name))).toEqual(Buffer.from(contents));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

it('아카이빙 중 기록량을 알리고 검증 전에 진행률 타이머를 정리한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-transfer-progress-')));
  const setIntervalOriginal = globalThis.setInterval;
  const interval = vi.spyOn(globalThis, 'setInterval')
    .mockImplementation((callback, delay) => setIntervalOriginal(callback, delay === 750 ? 1 : delay));
  const clear = vi.spyOn(globalThis, 'clearInterval');
  try {
    const { project, userDataDir, workspace, projects } = await seed(root);
    await writeFile(path.join(workspace, 'payload.dat'), Buffer.alloc(8 * 1024 * 1024, 0xff));
    const push = vi.fn((event: ProjectTransferProgress) => {
      if (event.phase === 'verifying') {
        expect(clear).toHaveBeenCalledWith(interval.mock.results[0]?.value);
      }
    });
    const result = await exportProjectBundle({
      projectId: project.id, destPath: path.join(root, 'progress.aistro.zip'), unlistAfterExport: false,
    }, { projects, userDataDir, appVersion: '2.4.2', push, unlist: vi.fn(), storeThresholdBytes: 1 });
    expect(result, result.error).toMatchObject({ ok: true });
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 750);
    const events = push.mock.calls.map(([event]) => event);
    const verifying = events.findIndex(event => event.phase === 'verifying');
    const archiving = events.filter(event => event.phase === 'archiving');
    expect(archiving[0]?.percent).toBe(20);
    expect(archiving.some(event => event.percent > 20 && event.detail.includes('작성됨'))).toBe(true);
    expect(archiving.every(event => event.percent <= 72)).toBe(true);
    expect(events.slice(verifying).every(event => event.phase !== 'archiving')).toBe(true);
  } finally {
    interval.mockRestore();
    clear.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
