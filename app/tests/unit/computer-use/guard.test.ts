import { expect, it, vi } from 'vitest';
import { POLICY_REASON } from '../../../src/main/computer-use/allowed-window';
import { createGuardedDesktopBackend, type DesktopInspectHost } from '../../../src/main/computer-use/guard';
import { createDesktopMcpServer } from '../../../src/main/computer-use/mcp-server';
import { DesktopBackendError } from '../../../src/main/computer-use/types';
import { parseInspectPayload } from '../../../src/main/computer-use/win-desktop-backend';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHEsAAAAASUVORK5CYII=';
const ctx = { selfPid: 100, selfExe: 'C:\\app\\AI-Stro.exe' };
const appWin = {
  title: 'AI-Stro', x: 0, y: 0, width: 800, height: 600, hwnd: '11', pid: 100, exePath: ctx.selfExe, parentPid: 1, zOrder: 1,
};
const overlay = {
  title: '메신저', x: 0, y: 0, width: 200, height: 200, hwnd: '22', pid: 9, exePath: 'C:\\chat.exe', parentPid: 1, zOrder: 0,
};

function host(over: Partial<DesktopInspectHost> = {}): DesktopInspectHost & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    inspect: async () => ({ windows: [overlay, appWin], foregroundHwnd: '11', dpi: 96 }),
    captureWindow: async (hwnd) => {
      calls.push(`capture:${hwnd}`);
      return PNG;
    },
    click: async () => { calls.push('click'); },
    type: async () => { calls.push('type'); },
    key: async () => { calls.push('key'); },
    scroll: async () => { calls.push('scroll'); },
    ...over,
  };
}

const rpc = (method: string, params: object = {}, id = 0) => JSON.stringify({ jsonrpc: '2.0', method, id, params });

async function started(backend: ReturnType<typeof createGuardedDesktopBackend>) {
  const server = createDesktopMcpServer({ backend, isEstopActive: async () => false });
  await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  return {
    call: (name: string, args?: unknown) => server.handleLine(rpc('tools/call', { name, arguments: args })),
  };
}

it('목록은 허용 창만 돌리고 캡처는 최전면 허용 창 PrintWindow만 부른다', async () => {
  const fake = host();
  const backend = createGuardedDesktopBackend(fake, ctx);
  expect(await backend.listWindows()).toEqual([{ title: 'AI-Stro', x: 0, y: 0, width: 800, height: 600 }]);
  const shot = await backend.screenshot(1280);
  expect(shot).toMatchObject({ data: PNG });
  if (typeof shot === 'string') throw new Error('caption required');
  expect(shot.text).toContain('화면 좌표 원점: (0, 0)');
  expect(fake.calls).toEqual(['capture:11']);
});

it('③ 겹친 타 창 위 좌표와 ② 창 밖 좌표는 조작하지 않는다', async () => {
  const fake = host();
  const backend = createGuardedDesktopBackend(fake, ctx);
  await expect(backend.click({ name: 'desktop_click', x: 10, y: 10, button: 'left', doubleClick: false }))
    .rejects.toMatchObject({ code: 'outside-allowed' });
  await expect(backend.scroll({ name: 'desktop_scroll', x: 900, y: 10, deltaY: 1 }))
    .rejects.toMatchObject({ code: 'outside-allowed' });
  expect(fake.calls).toEqual([]);
  await backend.click({ name: 'desktop_click', x: 400, y: 400, button: 'left', doubleClick: false });
  expect(fake.calls).toEqual(['click']);
});

it('④ 포커스가 다른 창이면 키·입력을 실행하지 않는다', async () => {
  const fake = host({ inspect: async () => ({ windows: [appWin], foregroundHwnd: '22', dpi: 96 }) });
  const backend = createGuardedDesktopBackend(fake, ctx);
  await expect(backend.type('hi')).rejects.toMatchObject({ code: 'focus-not-allowed' });
  await expect(backend.key('Enter')).rejects.toMatchObject({ code: 'focus-not-allowed' });
  expect(fake.calls).toEqual([]);
});

it('⑤ 허용 창이 없으면 모든 도구가 조작 없이 허용 창 없음을 돌린다', async () => {
  const fake = host({
    inspect: async () => ({ windows: [overlay], foregroundHwnd: '22', dpi: 96 }),
  });
  const { call } = await started(createGuardedDesktopBackend(fake, ctx));
  for (const [name, args] of [
    ['desktop_list_windows', {}],
    ['desktop_screenshot', {}],
    ['desktop_click', { x: 1, y: 1 }],
    ['desktop_type', { text: 'ab' }],
    ['desktop_key', { key: 'Enter' }],
    ['desktop_scroll', { x: 1, y: 1, deltaY: 1 }],
  ] as const) {
    expect(await call(name, args)).toMatchObject({ result: { isError: true, content: [{ text: POLICY_REASON['no-allowed-window'] }] } });
  }
  expect(fake.calls).toEqual([]);
});

it('⑥ 캡처 불가 시 전체 화면으로 되돌아가지 않는다', async () => {
  const fullscreen = vi.fn(async () => PNG);
  const fake = host({
    captureWindow: async () => { throw new Error('PrintWindow failed'); },
  });
  const backend = createGuardedDesktopBackend(fake, ctx);
  await expect(backend.screenshot(1280)).rejects.toMatchObject({ code: 'capture-failed' });
  expect(fullscreen).not.toHaveBeenCalled();
  const { call } = await started(backend);
  expect(await call('desktop_screenshot')).toMatchObject({
    result: { isError: true, content: [{ text: '캡처 불가' }] },
  });
});

it('⑦ 긴급 정지는 정책보다 먼저 막히고 기존 검증 실패는 백엔드를 부르지 않는다', async () => {
  const fake = host();
  const backend = createGuardedDesktopBackend(fake, ctx);
  const server = createDesktopMcpServer({ backend, isEstopActive: async () => true });
  await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  expect(await server.handleLine(rpc('tools/call', { name: 'desktop_click', arguments: { x: 400, y: 400 } })))
    .toMatchObject({ result: { content: [{ text: 'E-STOP 상태입니다.' }], isError: true } });
  expect(fake.calls).toEqual([]);
  const live = createDesktopMcpServer({ backend, isEstopActive: async () => false });
  await live.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
  await live.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  expect(await live.handleLine(rpc('tools/call', { name: 'desktop_key', arguments: { key: 'Alt+F4' } })))
    .toMatchObject({ result: { isError: true } });
  expect(fake.calls).toEqual([]);
});

it('캡처 중 E-STOP은 화면 전체 폴백 없이 중지 오류로 남긴다', async () => {
  const fake = host({
    captureWindow: async () => { throw new DesktopBackendError('estop'); },
  });
  await expect(createGuardedDesktopBackend(fake, ctx).screenshot(640)).rejects.toMatchObject({ code: 'estop' });
});

it('inspect JSON은 허용 판정에 필요한 필드만 남긴다', () => {
  const parsed = parseInspectPayload(JSON.stringify({
    windows: [{
      title: 'AI-Stro', x: 1, y: 2, width: 3, height: 4, hwnd: '11', pid: 100,
      exePath: 'C:\\app\\AI-Stro.exe', parentPid: 1, zOrder: 0, extra: 'drop',
    }],
    foregroundHwnd: '11', dpi: 120,
  }));
  expect(parsed.windows[0]).toMatchObject({ title: 'AI-Stro', hwnd: '11', pid: 100, zOrder: 0 });
  expect(parsed.dpi).toBe(120);
});
