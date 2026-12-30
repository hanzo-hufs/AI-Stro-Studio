import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAppServices } from '../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import {
  classifyRemoteInvokeChannel, isRemoteEventAllowed, isRemoteReadonlyChannel,
} from '../../src/main/remote-host/rpc-policy';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(),
  watchHub: () => ({
    close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }),
}));

/** 예약 명령은 메인 PC에 열린 프로젝트만 받는다. 대상 프로젝트를 등록하고 경로를 돌려준다. */
async function seedProject(root: string, userDataDir: string): Promise<string> {
  const dirPath = path.join(root, 'project');
  await mkdir(path.join(dirPath, '_ai_hub'), { recursive: true });
  await mkdir(userDataDir, { recursive: true });
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([{
    id: 'project-1', name: 'project', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', dept: '기획', cli: 'claude', model: 'demo', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
  }]));
  return dirPath;
}

const target = { projectId: 'project-1', roleKey: 'role-0' };
const item = { id: 'q-1', text: '예약', createdAt: '2026-12-25T13:30:00.000Z', attachmentCount: 1 };

it('예약 채널을 기기 신뢰 등급과 이벤트 방향에 맞춰 분류한다', () => {
  expect(classifyRemoteInvokeChannel('chat:queued-sync')).toBe('LOCAL_ONLY');
  expect(classifyRemoteInvokeChannel('chat:queued-list')).toBe('ALLOW');
  expect(isRemoteReadonlyChannel('chat:queued-list')).toBe(true);
  expect(classifyRemoteInvokeChannel('chat:queued-mutate')).toBe('ALLOW');
  expect(isRemoteReadonlyChannel('chat:queued-mutate')).toBe(false);
  expect(isRemoteEventAllowed('chat:queued-updated')).toBe(true);
  expect(isRemoteEventAllowed('chat:queued-command')).toBe(false);
});

it('예약 IPC 스키마는 항목 수, 텍스트 길이, 명령 종류와 첨부 메타데이터를 검증한다', () => {
  const sync = INVOKE_SCHEMAS['chat:queued-sync'];
  const mutate = INVOKE_SCHEMAS['chat:queued-mutate'];
  expect(sync.safeParse({ ...target, items: [item] }).success).toBe(true);
  expect(sync.safeParse({ ...target, items: Array(101).fill(item) }).success).toBe(false);
  expect(sync.safeParse({ ...target, items: [{ ...item, path: '/private' }] }).success).toBe(false);
  expect(sync.safeParse({ ...target, items: [{ ...item, text: 'x'.repeat(100_001) }] }).success).toBe(false);
  expect(mutate.safeParse({ ...target, action: 'add', text: 'x'.repeat(100_001) }).success).toBe(false);
  expect(mutate.safeParse({ ...target, action: 'unknown' }).success).toBe(false);
});

it('실제 메인 핸들러가 스냅샷을 분리해 저장하고 유효한 명령만 전달한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-queued-')));
  const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  try {
    const dirPath = await seedProject(root, path.join(root, 'profile'));
    const push = vi.fn();
    const services = await createAppServices({
      userDataDir: path.join(root, 'profile'), resourcesPath: root, push,
      trashItem: async () => undefined,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '',
    });
    try {
      const { invoke, send } = services.handlers;
      expect(await invoke['chat:queued-sync']({ ...target, items: [item] })).toEqual({ ok: true, count: 1 });
      expect(push).toHaveBeenCalledWith('chat:queued-updated', { ...target, items: [item] });
      await invoke['chat:queued-sync']({ ...target, roleKey: 'role-1', items: [item] });
      expect(await invoke['chat:queued-list']({ projectId: target.projectId })).toEqual({
        projectId: target.projectId, byRole: { 'role-0': [item], 'role-1': [item] },
      });
      expect(await invoke['chat:queued-list'](target)).toEqual({
        projectId: target.projectId, byRole: { 'role-0': [item] },
      });
      expect(await invoke['chat:queued-list']({ projectId: 'other' })).toEqual({ projectId: 'other', byRole: {} });
      await invoke['chat:queued-sync']({ ...target, items: [] });
      expect(await invoke['chat:queued-list'](target)).toMatchObject({ byRole: { 'role-0': [] } });

      expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
      const commands = [
        { action: 'add', text: '등록' }, { action: 'edit', itemId: item.id, text: '수정' },
        { action: 'remove', itemId: item.id }, { action: 'send-now', itemId: item.id },
        { action: 'force-send', text: '강제 전송' },
      ] as const;
      for (const command of commands) {
        const request = { ...target, ...command };
        expect(await invoke['chat:queued-mutate'](request)).toEqual({ ok: true });
        expect(push).toHaveBeenLastCalledWith('chat:queued-command', request);
      }
      push.mockClear();
      expect(await invoke['chat:queued-mutate']({ ...target, action: 'add', text: '  ' })).toMatchObject({ ok: false });
      expect(await invoke['chat:queued-mutate']({ ...target, action: 'edit', text: '수정' })).toMatchObject({ ok: false });
      expect(await invoke['chat:queued-mutate']({ ...target, action: 'remove' })).toMatchObject({ ok: false });
      expect(push.mock.calls.some(([channel]) => channel === 'chat:queued-command')).toBe(false);
      send['chain:estop']({ active: true });
      expect(await invoke['chat:queued-mutate']({ ...target, ...commands[0] })).toEqual({
        ok: false, error: 'ESTOP_ACTIVE',
      });
      expect(push.mock.calls.some(([channel]) => channel === 'chat:queued-command')).toBe(false);
    } finally {
      await services.dispose();
    }
  } finally {
    fakeHome.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('PC 훅이 예약 변경을 올리고 명령 다섯 가지를 기존 처리기로 연결한다', () => {
  const source = readFileSync(new URL('../../src/renderer/data/useStudio.ts', import.meta.url), 'utf8');
  expect(source).toContain("ipc.invoke('chat:queued-sync', { projectId, roleKey, items })");
  expect(source).toContain('[ipc, projectId, queuedMessages, queueRetryTick]');
  expect(source).toContain("ipc.on('chat:queued-command'");
  expect(source).toContain('command.projectId !== projectRef.current?.id');
  for (const [action, handler] of [
    ['add', 'sendChat'], ['edit', 'editQueuedText'], ['remove', 'cancelQueued'],
    ['send-now', 'sendQueuedNow'], ['force-send', 'steerChat'],
  ]) {
    expect(source).toMatch(new RegExp(`case '${action}':[\\s\\S]*?${handler}\\(roleKey`));
  }
});
