import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ChatService, createProtocolDriverFactory } from '../../src/main/chat';
import { createDesktopMcpServer } from '../../src/main/computer-use/mcp-server';
import { resolveLiveComputerUseProvider, type LiveVideoProvider } from '../../src/main/computer-use/skydive-hybrid';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';

vi.mock('../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/chat')>(),
  createProtocolDriverFactory: vi.fn(() => vi.fn()),
}));

async function setup(provider: LiveVideoProvider | null, policy: 'always-live' | 'auto-hybrid' = 'always-live') {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-skydive-bridge-'));
  const push = vi.fn<PushFn>();
  const readComputerUseCursor = vi.fn(() => ({ x: 0, y: 0 }));
  const requestLive = vi.fn(() => policy === 'auto-hybrid');
  const services = await createAppServices({
    userDataDir: root, resourcesPath: root, push, updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    readComputerUseCursor, resolveLiveComputerUseProvider: () => provider, headRequestedSkydiveLive: requestLive,
  });
  const { invoke, send } = services.handlers;
  const identity = vi.spyOn(ChatService.prototype, 'sessionIdentity').mockReturnValue({
    projectId: 'project', roleKey: 'head', cli: 'codex', rank: 'Head',
  });
  const driver = vi.mocked(createProtocolDriverFactory).mock.lastCall![0];
  const bridgeEnv = driver.computerUseMcpServer?.({ sessionId: 'session' })?.env;
  if (!bridgeEnv) throw new Error('테스트 세션에 Skydive MCP 실행 환경이 없습니다.');
  const confirm = invoke['computer-use:skydive-confirm'];
  const click = vi.fn(async () => undefined);
  const type = vi.fn(async () => undefined);
  const preview = vi.fn();
  const server = createDesktopMcpServer({
    bridgeEnv, isEstopActive: () => false, onBeforeAction: preview,
    backend: { click, type, key: vi.fn(), scroll: vi.fn(), screenshot: vi.fn(), listWindows: vi.fn() },
  });
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  await invoke['settings:global-update']({ patch: { computerUse: { codex: true, skydivePolicy: policy } } });
  await expect(invoke['computer-use:grant']({ sessionId: 'session', action: 'grant' })).resolves.toMatchObject({ ok: true });
  const call = (name: string, args: object) => server.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args },
  }));
  const events = () => push.mock.calls.filter(([channel]) => channel === 'computer-use:overlay');
  return {
    call, push, events, click, type, preview, confirm, readComputerUseCursor,
    estop: () => send['chain:estop']({ active: true }),
    async close() {
      identity.mockRestore();
      await services.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

it.each(['always-live', 'auto-hybrid'] as const)('라이브 확인과 MCP 조작 제어를 연결한다 (%s)', async policy => {
  const t = await setup('gemini-live-proactive', policy);
  const position = { x: 10, y: 20 };
  try {
    expect(t.push).toHaveBeenCalledWith('computer-use:state', expect.objectContaining({
      skydive: expect.objectContaining({ mode: 'awaiting-initial-confirm' }),
    }));
    await expect(t.call('desktop_click', position)).resolves.toMatchObject({ result: { isError: true } });
    expect(t.events()).toHaveLength(0);
    await expect(t.confirm({ decision: 'confirm-live', source: 'user-click' })).resolves.toMatchObject({
      ok: true, state: { skydive: { mode: 'active-live', liveConfirmed: true } },
    });
    await t.call('desktop_click', position);
    expect(t.click).toHaveBeenCalledTimes(1);
    expect(t.events()[0]?.[1]).toMatchObject({ ...position, action: 'click', ttlMs: 1500 });
    expect(t.push.mock.invocationCallOrder.at(-1)).toBeLessThan(t.click.mock.invocationCallOrder[0]!);

    t.readComputerUseCursor.mockReturnValue(position);
    const secret = '비밀🙂';
    await t.call('desktop_type', { text: secret });
    expect(t.type).toHaveBeenCalledWith(secret);
    expect(t.preview).toHaveBeenLastCalledWith({ name: 'desktop_type', textLength: 4, label: '텍스트 입력 (4자)' });
    expect(t.events()[1]?.[1]).toMatchObject({ action: 'type', label: '텍스트 입력 (4자)' });
    expect(JSON.stringify([t.events(), t.preview.mock.calls])).not.toContain(secret);

    t.readComputerUseCursor.mockReturnValue({ x: 28, y: 20 });
    await expect(t.call('desktop_click', position)).resolves.toMatchObject({ result: { isError: true } });
    expect(t.click).toHaveBeenCalledTimes(1);
    expect(t.push).toHaveBeenCalledWith('computer-use:state', expect.objectContaining({
      skydive: expect.objectContaining({ humanOverridden: true }),
    }));
    await expect(t.confirm({ decision: 'resume-after-override', source: 'user-click' })).resolves.toMatchObject({
      ok: true, state: { skydive: { humanOverridden: false } },
    });
    await t.call('desktop_click', position);
    expect(t.click).toHaveBeenCalledTimes(2);

    t.estop();
    expect(t.push).toHaveBeenCalledWith('computer-use:state', expect.objectContaining({
      active: false, holder: null, grant: null,
      skydive: expect.objectContaining({ mode: 'stopped', humanOverridden: false }),
    }));
    const before = t.events().length;
    await expect(t.call('desktop_click', position)).resolves.toMatchObject({ result: { isError: true } });
    expect(t.events()).toHaveLength(before);
    for (const decision of ['confirm-live', 'resume-after-override'] as const) {
      await expect(t.confirm({ decision, source: 'user-click' })).resolves.toMatchObject({ ok: false, reason: 'estop' });
    }
  } finally {
    await t.close();
  }
});

it('라이브 공급자 미설정 이유를 표시한다', async () => {
  const t = await setup(null);
  try {
    expect(t.push).toHaveBeenCalledWith('computer-use:state', expect.objectContaining({
      skydive: expect.objectContaining({ mode: 'active-fast-diff', pendingReason: '라이브 API 미설정 — 절약형 Diff로 실행' }),
    }));
  } finally {
    await t.close();
  }
});

it('환경 프로브는 키와 세션 모델 설정을 함께 확인한다', () => {
  expect(resolveLiveComputerUseProvider({ OPENAI_API_KEY: 'synthetic' })).toBeNull();
  expect(resolveLiveComputerUseProvider({
    OPENAI_API_KEY: 'synthetic', AISTRO_OPENAI_REALTIME_MODEL: 'test-realtime',
  })).toBe('openai-realtime');
  expect(resolveLiveComputerUseProvider({
    GEMINI_API_KEY: 'synthetic', AISTRO_GEMINI_LIVE_MODEL: 'test-live',
  })).toBe('gemini-live-proactive');
});
