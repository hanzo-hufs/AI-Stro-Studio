/**
 * TASK-104 REQ-3: 켜진 세션이 있는 Body의 부서 이름만 바뀌어도(= 저장 키가 유지되어) 세션·대화 기록이 그대로 이어진다.
 * 대상: app/src/main/chat/chat-service.ts `ChatService.reconfigureRoles`(수정 없음). 대조로 저장 키가 바뀌는 경우(이름 변경 규칙 도입 전 동작)도 고정한다.
 * 기존 시험(tests/unit/ipc/role-session-lifecycle.test.ts)은 수정하지 않는다.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { IpcEventMap, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, type ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus } from '../../../src/main/protocol';

const AT = '2026-12-14T00:00:00.000Z';
const REF = '00000000-0000-4000-8000-000000000001';
const engine = 'codex-app-server';

function fakeDriver() {
  let bus: ChatEventBus;
  const close = vi.fn(async () => { bus.emit({ type: 'session.exited', exitCode: 0, signal: null, reason: 'user-closed' }); });
  let listener: Parameters<ProtocolSessionDriver['onEvent']>[0];
  return {
    cli: 'codex', engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec: () => { throw new Error('실제 프로세스를 띄우지 않습니다.'); },
    async start(request) {
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on(listener);
      const result = { providerSessionId: REF, resumed: request.resume !== null, model: 'gpt-6.2-sol', effort: 'high' };
      bus.emit({ type: 'session.bound', ...result, cli: 'codex', engine, cliVersion: null, permissionMode: 'ask' });
      return result;
    },
    onEvent(onEvent) { listener = onEvent; return () => {}; },
    close,
    loadHistory: async () => [],
    sendTurn: async () => ({ accepted: true, turnId: 'turn' }),
    interrupt: async () => {},
    decideApproval: async () => false,
    setModel: async () => true,
    setPermissionMode: async () => true,
  } satisfies ProtocolSessionDriver;
}

const spec = (dept: string, rank: 'Head' | 'Body'): ProjectRoleSpec => ({ dept, rank, cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' });

async function harness() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-role-rename-'));
  const store = new ChatStore(base);
  const driver = vi.fn(fakeDriver);
  const surfaces: IpcEventMap['chat:surface-state'][] = [];
  let roles = [spec('기획', 'Head'), spec('코어·UI 개발팀', 'Body'), spec('QA팀', 'Body')];
  let roleKeys = ['role-0', 'role-stable-ui', 'role-2'];
  const chat = new ChatService({
    store, createDriver: driver, homeDir: base,
    getProject: async () => ({ dirPath: base, isNew: false, roles, roleKeys }),
    terminal: { create() { throw new Error('터미널은 쓰지 않습니다.'); }, get: () => undefined, kill: async () => {} },
    push: (channel, payload) => { if (channel === 'chat:surface-state') surfaces.push(payload as IpcEventMap['chat:surface-state']); },
  });
  const open = { projectId: 'project', cli: 'codex', role: 'Body', selection: null, start: true, resumeMode: 'auto' } as const;
  return {
    base, store, driver, surfaces, chat, open,
    reconfigure: (nextRoles: ProjectRoleSpec[], nextKeys: string[]) => chat.reconfigureRoles('project', async (settle) => {
      roles = nextRoles; roleKeys = nextKeys; await settle(nextKeys);
    }),
    dispose: async () => { await chat.dispose(); await rm(base, { recursive: true, force: true }); },
  };
}

it('이름만 바뀌어 저장 키가 같으면 켜진 세션이 그대로 이어지고 대화 기록이 보인다', async () => {
  const t = await harness();
  try {
    const opened = await t.chat.open({ ...t.open, roleKey: 'role-1' });
    expect(opened.sessionId).not.toBeNull();
    await t.store.appendItem('project', 'role-stable-ui', { kind: 'assistant', id: 'kept', turnId: 'turn', at: AT, markdown: '이전 대화' });
    const surfaceCount = t.surfaces.length;

    await t.reconfigure([spec('기획', 'Head'), spec('코어 개발팀', 'Body'), spec('QA팀', 'Body')], ['role-0', 'role-stable-ui', 'role-2']);

    expect(t.driver.mock.results[0]?.value.close).not.toHaveBeenCalled();
    expect(t.surfaces.length).toBe(surfaceCount); // 화면 슬롯 이동·해제 알림 없음
    expect(await t.chat.open({ ...t.open, roleKey: 'role-1', start: false })).toMatchObject({ sessionId: opened.sessionId, items: [{ id: 'kept' }] });
  } finally { await t.dispose(); }
});

it('대조: 저장 키가 바뀌면(이름 변경 규칙 도입 전 동작) 세션이 종료되고 대화 기록이 보이지 않는다', async () => {
  const t = await harness();
  try {
    const opened = await t.chat.open({ ...t.open, roleKey: 'role-1' });
    await t.store.appendItem('project', 'role-stable-ui', { kind: 'assistant', id: 'orphan', turnId: 'turn', at: AT, markdown: '이전 대화' });

    await t.reconfigure([spec('기획', 'Head'), spec('코어 개발팀', 'Body'), spec('QA팀', 'Body')], ['role-0', 'role-brand-new', 'role-2']);

    expect(t.driver.mock.results[0]?.value.close).toHaveBeenCalledOnce();
    const after = await t.chat.open({ ...t.open, roleKey: 'role-1', start: false });
    expect(after.sessionId).toBeNull();
    expect(after.items).toEqual([]);
    expect(opened.sessionId).not.toBeNull(); // 닫히기 전에는 세션이 있었다
    // 옛 키의 기록은 디스크에 남아 있다(고아).
    expect((await t.store.readPage('project', 'role-stable-ui')).items).toMatchObject([{ id: 'orphan' }]);
  } finally { await t.dispose(); }
});

it('이름이 바뀐 Body 옆의 다른 Body 세션에는 영향이 없다', async () => {
  const t = await harness();
  try {
    const ui = await t.chat.open({ ...t.open, roleKey: 'role-1' });
    const qa = await t.chat.open({ ...t.open, roleKey: 'role-2' });
    await t.reconfigure([spec('기획', 'Head'), spec('코어 개발팀', 'Body'), spec('QA팀', 'Body')], ['role-0', 'role-stable-ui', 'role-2']);
    expect(await t.chat.open({ ...t.open, roleKey: 'role-1', start: false })).toMatchObject({ sessionId: ui.sessionId });
    expect(await t.chat.open({ ...t.open, roleKey: 'role-2', start: false })).toMatchObject({ sessionId: qa.sessionId });
    for (const result of t.driver.mock.results) expect(result.value.close).not.toHaveBeenCalled();
  } finally { await t.dispose(); }
});
