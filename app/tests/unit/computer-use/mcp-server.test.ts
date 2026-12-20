import { Readable, Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createDesktopMcpServer, MAX_RPC_FRAME_BYTES, runDesktopMcpStdio } from '../../../src/main/computer-use/mcp-server';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHEsAAAAASUVORK5CYII=';
const rpc = (method: string, params: object = {}, id: number | string = 0) => JSON.stringify({ jsonrpc: '2.0', method, id, params });
const initialized = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });

function harness() {
  const backend = {
    screenshot: vi.fn(async () => PNG),
    listWindows: vi.fn(async () => Array.from({ length: 41 }, (_, i) => ({
      title: `창\u0001 ${i}`, x: -5, y: 3, width: 640, height: 480,
    }))),
    click: vi.fn(async () => undefined),
    type: vi.fn(async () => undefined),
    key: vi.fn(async () => undefined),
    scroll: vi.fn(async () => undefined),
  };
  const active = vi.fn(async () => false);
  const server = createDesktopMcpServer({ backend, isEstopActive: active });
  const start = async () => {
    await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
    await server.handleLine(initialized);
  };
  const call = (name: string, args?: unknown) => server.handleLine(rpc('tools/call', { name, arguments: args }));
  return { server, backend, active, start, call };
}

it('초기화와 지원 버전을 협상하고 준비가 끝난 뒤 도구 6종을 등록한다', async () => {
  const { server } = harness();
  expect(await server.handleLine(rpc('tools/list'))).toMatchObject({ error: { code: -32000 } });
  await server.handleLine(initialized);
  expect(await server.handleLine(rpc('initialize', { protocolVersion: '2024-11-05' }, '신청'))).toMatchObject({
    id: '신청', result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'ai_stro_desktop' } },
  });
  expect(await server.handleLine(rpc('tools/list'))).toMatchObject({ error: { code: -32000 } });
  expect(await server.handleLine(initialized)).toBeUndefined();
  expect(await server.handleLine(rpc('tools/list'))).toMatchObject({ result: { tools: [
    { name: 'desktop_screenshot', inputSchema: { additionalProperties: false } }, { name: 'desktop_list_windows' },
    { name: 'desktop_click' }, { name: 'desktop_type' }, { name: 'desktop_key' }, { name: 'desktop_scroll' },
  ] } });
});

it('도구 6종을 유효한 값으로 실행하고 화면과 창 제목을 응답에만 포함한다', async () => {
  const { start, call, backend } = harness();
  await start();
  expect(await call('desktop_screenshot')).toMatchObject({ result: { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] } });
  await call('desktop_screenshot', { maxWidth: 1920 });
  expect(backend.screenshot.mock.calls).toEqual([[1280], [1920]]);
  const windows = await call('desktop_list_windows');
  const content = windows && 'result' in windows ? (windows.result as { content: { text: string }[] }).content[0]!.text : '';
  expect(JSON.parse(content)).toHaveLength(40);
  expect(JSON.parse(content)[0]).toMatchObject({ title: '창 0', x: -5 });
  for (const [name, args] of [
    ['desktop_click', { x: 0, y: 16384 }], ['desktop_type', { text: '한글과 "따옴표"' }],
    ['desktop_key', { key: 'Enter' }], ['desktop_scroll', { x: 9, y: 10, deltaY: -2400 }],
  ] as const) expect(await call(name, args)).toMatchObject({ result: { isError: false } });
  expect(backend.click).toHaveBeenCalledWith({ name: 'desktop_click', x: 0, y: 16384, button: 'left', doubleClick: false });
  expect(backend.type).toHaveBeenCalledWith('한글과 "따옴표"');
  expect(backend.key).toHaveBeenCalledWith('Enter');
  expect(backend.scroll).toHaveBeenCalledWith({ name: 'desktop_scroll', x: 9, y: 10, deltaY: -2400 });
});

it.each([
  ['desktop_screenshot', { maxWidth: 639 }], ['desktop_screenshot', { maxWidth: 1921 }],
  ['desktop_list_windows', { unknown: true }], ['desktop_list_windows', null],
  ['desktop_click', { x: -1, y: 0 }], ['desktop_click', { x: 1.25, y: 0 }], ['desktop_click', { x: Infinity, y: 0 }],
  ['desktop_click', { x: 16385, y: 0 }], ['desktop_click', { x: 0, y: 0, button: 'other' }],
  ['desktop_click', { x: 0, y: 0, doubleClick: 'true' }], ['desktop_type', { text: '' }],
  ['desktop_type', { text: 'a'.repeat(501) }], ['desktop_type', { text: 'line\n' }], ['desktop_type', { text: '\u007f' }],
  ['desktop_key', { key: 'Alt+Tab' }], ['desktop_key', { key: 'Alt+F4' }], ['desktop_key', { key: 'Win+R' }], ['desktop_key', { key: 'Win+L' }],
  ['desktop_key', { key: 'Ctrl+Alt+Del' }], ['desktop_scroll', { x: 1, y: 1, deltaY: 2401 }],
])('%s는 유효하지 않은 인자를 백엔드에 보내지 않는다', async (name, args) => {
  const { start, call, backend } = harness();
  await start();
  expect(await call(name, args)).toMatchObject({ result: { isError: true } });
  for (const method of Object.values(backend)) expect(method).not.toHaveBeenCalled();
});

it('매 호출마다 E-STOP을 검사하며 조회 실패도 중지로 처리한다', async () => {
  const { start, call, active, backend } = harness();
  await start();
  expect(await call('desktop_screenshot')).toMatchObject({ result: { isError: false } });
  active.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('파일 읽기 실패'));
  expect(await call('desktop_screenshot')).toMatchObject({ result: { content: [{ text: 'E-STOP 상태입니다.' }], isError: true } });
  expect(await call('desktop_click', { x: 1, y: 1 })).toMatchObject({ result: { isError: true } });
  expect(backend.screenshot).toHaveBeenCalledTimes(1);
  expect(backend.click).not.toHaveBeenCalled();
  expect(active).toHaveBeenCalledTimes(4);
});

it('캡처 실행 중 E-STOP이 켜지면 이미지 응답을 폐기한다', async () => {
  const { start, call, active, backend } = harness();
  await start();
  active.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const result = await call('desktop_screenshot');
  expect(backend.screenshot).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ result: { isError: true, content: [{ text: 'E-STOP 상태입니다.' }] } });
  expect(JSON.stringify(result)).not.toContain(PNG);
});

it('잘못된 이미지와 백엔드 예외를 원문 없이 처리하며 알림은 호출을 실행하지 않는다', async () => {
  const { start, call, backend, server } = harness();
  await start();
  backend.screenshot.mockResolvedValueOnce('화면 원문');
  const screenshot = await call('desktop_screenshot');
  expect(screenshot).toMatchObject({ result: { isError: true } });
  expect(JSON.stringify(screenshot)).not.toContain('화면 원문');
  backend.type.mockRejectedValueOnce(new Error('입력 원문'));
  expect(JSON.stringify(await call('desktop_type', { text: '정상 문자열' }))).not.toContain('입력 원문');
  expect(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'desktop_type' } }))).toBeUndefined();
  expect(backend.type).toHaveBeenCalledTimes(1);
});

it('부분 UTF-8 프레임과 여러 요청을 읽고 과대 프레임 다음 줄에서 복구한다', async () => {
  const { server, backend } = harness();
  const buffer = Buffer.from(rpc('initialize', { protocolVersion: '2025-11-25' }) + '\n' + initialized + '\n'
    + rpc('tools/call', { name: 'desktop_type', arguments: { text: '한글' } }, '정상') + '\n');
  const split = buffer.indexOf(Buffer.from('한')) + 1;
  const input = Readable.from([buffer.subarray(0, split), buffer.subarray(split),
    Buffer.alloc(MAX_RPC_FRAME_BYTES + 1, 65), Buffer.from('\n' + rpc('ping', {}, 1) + '\n')]);
  const lines: string[] = [];
  const output = new Writable({ write(chunk: Buffer, _encoding, done) { lines.push(chunk.toString()); done(); } });
  await runDesktopMcpStdio(input, output, server);
  expect(backend.type).toHaveBeenCalledExactlyOnceWith('한글');
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { result: { protocolVersion: '2025-11-25' } }, { id: '정상', result: { isError: false } },
    { error: { code: -32600 } }, { id: 1, result: {} },
  ]);
});
