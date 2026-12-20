/**
 * TASK-136-R1 REQ-1~3: preload가 노출하는 `getPathForFile`(Electron `webUtils.getPathForFile`)의 계약.
 * electron은 모의한다(실제 드롭은 화면에서만 확인 가능 — 보고서 §6). 입력은 문자열·가짜 객체뿐이고 파일을 읽지 않는다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';
import { droppedAttachmentPath } from '../../../src/renderer/data/bridge';

const exposed: Record<string, unknown> = {};
const ipcRenderer = { invoke: vi.fn(async (..._args: unknown[]) => 'ok'), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
const webUtils = { getPathForFile: vi.fn<(file: unknown) => unknown>() };
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { exposed[key] = value; } },
  ipcRenderer,
  webUtils,
}));

interface Bridge {
  getPathForFile?: (file: unknown) => string;
  ipc: Record<string, unknown>;
  [key: string]: unknown;
}

describe('preload getPathForFile', () => {
  let bridge: Bridge;
  beforeEach(async () => {
    vi.resetModules();
    webUtils.getPathForFile.mockReset();
    for (const fn of Object.values(ipcRenderer)) fn.mockClear();
    await import('../../../src/main/preload');
    bridge = exposed['aiStro'] as Bridge;
  });

  it('① File이면 webUtils가 돌려준 경로 문자열을 그대로 돌려준다(파일·폴더 모두 File로 온다)', () => {
    const file = new File(['x'], 'report.pdf');
    webUtils.getPathForFile.mockReturnValueOnce('C:\\docs\\report.pdf');
    expect(bridge.getPathForFile!(file)).toBe('C:\\docs\\report.pdf');
    expect(webUtils.getPathForFile).toHaveBeenCalledTimes(1);
    expect(webUtils.getPathForFile).toHaveBeenCalledWith(file);

    const folder = new File([], 'specs'); // 폴더 드롭은 빈 File 모양
    webUtils.getPathForFile.mockReturnValueOnce('C:\\docs\\specs');
    expect(bridge.getPathForFile!(folder)).toBe('C:\\docs\\specs');
  });

  it('② webUtils가 던지면 빈 문자열(예외를 렌더러로 던지지 않는다)', () => {
    webUtils.getPathForFile.mockImplementation(() => { throw new Error('Electron 내부 오류 C:\\secret\\path'); });
    let result: string | undefined;
    expect(() => { result = bridge.getPathForFile!(new File(['x'], 'a.txt')); }).not.toThrow();
    expect(result).toBe('');
  });

  it('webUtils가 빈 값·문자열이 아닌 값을 돌려줘도 빈 문자열', () => {
    for (const odd of ['', undefined, null, 42, {}, ['C:\\x']]) {
      webUtils.getPathForFile.mockReturnValueOnce(odd);
      expect(bridge.getPathForFile!(new File(['x'], 'a.txt')), JSON.stringify(odd)).toBe('');
    }
  });

  it('③ File이 아닌 입력은 webUtils를 부르지 않고 빈 문자열(경로를 만들어 내는 길이 없다)', () => {
    const spoofs: unknown[] = [undefined, null, 'C:\\Windows\\System32', 123, true, [], {}, { path: 'C:\\evil' }, { name: 'a.txt', path: 'C:\\evil\\a.txt' }, () => 'C:\\x', new Blob(['x'])];
    for (const value of spoofs) expect(bridge.getPathForFile!(value), String(value)).toBe('');
    expect(webUtils.getPathForFile).not.toHaveBeenCalled();
  });

  it('태그만 File인 가짜 객체는 webUtils까지 가지만 거기서 거절되면(실제 Electron은 던짐) 빈 문자열', () => {
    webUtils.getPathForFile.mockImplementation(() => { throw new TypeError('Failed to execute getPathForFile'); });
    expect(bridge.getPathForFile!({ [Symbol.toStringTag]: 'File', path: 'C:\\evil' })).toBe('');
  });

  it('경로 문자열만 돌려주고 파일 읽기·IPC 호출을 하지 않는다', () => {
    webUtils.getPathForFile.mockReturnValueOnce('C:\\docs\\a.txt');
    const result = bridge.getPathForFile!(new File(['x'], 'a.txt'));
    expect(typeof result).toBe('string');
    expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    expect(ipcRenderer.send).not.toHaveBeenCalled();
    expect(ipcRenderer.on).not.toHaveBeenCalled();
  });

  it('④ 기존 허용 채널 집합·ipc 표면은 그대로다(노출 키는 getPathForFile 하나만 늘었다)', async () => {
    expect(Object.keys(bridge).sort()).toEqual(['getPathForFile', 'ipc', 'platform', 'versions']);
    expect(Object.keys(bridge.ipc).sort()).toEqual(['invoke', 'on', 'send']);
    expect(Object.isFrozen(bridge.ipc)).toBe(true);
    const preload = await import('../../../src/main/preload');
    expect([...preload.PRELOAD_INVOKE_CHANNELS].sort()).toEqual([...INVOKE_CHANNELS].sort());
    expect([...preload.PRELOAD_SEND_CHANNELS].sort()).toEqual([...SEND_CHANNELS].sort());
    expect([...preload.PRELOAD_EVENT_CHANNELS].sort()).toEqual([...EVENT_CHANNELS].sort());
    expect(ALL_CHANNELS).toHaveLength(109);
    expect(() => (bridge.ipc['invoke'] as (c: string, r: unknown) => unknown)('shell:exec', {})).toThrow();
  });
});

describe('렌더러가 이 이름을 그대로 소비하는지(읽기 대조, 렌더러 무변경)', () => {
  it('`globalThis.aiStro.getPathForFile`을 읽고, 빈 값은 "경로 없음"(null)으로 처리한다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/renderer/data/bridge.ts'), 'utf8');
    expect(source).toContain('host.aiStro?.getPathForFile?.(file)');
    const host = globalThis as { aiStro?: unknown };
    const file = new File(['x'], 'a.txt');
    host.aiStro = { getPathForFile: () => 'C:\\docs\\a.txt' };
    expect(droppedAttachmentPath(file)).toBe('C:\\docs\\a.txt');
    host.aiStro = { getPathForFile: () => '' };
    expect(droppedAttachmentPath(file)).toBeNull();
    host.aiStro = {}; // preload가 연결되지 않은 환경
    expect(droppedAttachmentPath(file)).toBeNull();
    delete host.aiStro;
  });
});
