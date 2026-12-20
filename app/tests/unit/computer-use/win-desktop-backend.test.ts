import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DesktopBackendError } from '../../../src/main/computer-use/types';
import { createWinDesktopBackend, parseInspectPayload } from '../../../src/main/computer-use/win-desktop-backend';

it('Windows에서 실제 inspect()가 Add-Type 오류 없이 창 목록을 돌려준다', async () => {
  expect(process.platform).toBe('win32');
  const folder = await mkdtemp(path.join(os.tmpdir(), 'aistro-cua-inspect-'));
  const estopFilePath = path.join(folder, 'estop.flag');
  try {
    const result = await createWinDesktopBackend({ estopFilePath, platform: 'win32' }).inspect();
    expect(Array.isArray(result.windows)).toBe(true);
    expect(typeof result.foregroundHwnd).toBe('string');
    expect(result.dpi).toBeGreaterThan(0);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}, 20_000);

it('E-STOP 표식이 있으면 inspect()는 PowerShell을 띄우지 않고 거부한다', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'aistro-cua-estop-'));
  const estopFilePath = path.join(folder, 'estop.flag');
  try {
    await writeFile(estopFilePath, '1\n');
    const exec = vi.fn<NonNullable<Parameters<typeof createWinDesktopBackend>[0]['exec']>>();
    const pending = createWinDesktopBackend({ estopFilePath, platform: 'win32', exec }).inspect();
    await expect(pending).rejects.toBeInstanceOf(DesktopBackendError);
    await expect(pending).rejects.toMatchObject({ code: 'estop' });
    expect(exec).toHaveBeenCalledTimes(0);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
});

it('비-Windows 플랫폼에서 inspect()는 unsupported-platform으로 거부한다', async () => {
  const exec = vi.fn<NonNullable<Parameters<typeof createWinDesktopBackend>[0]['exec']>>();
  const pending = createWinDesktopBackend({
    estopFilePath: path.join(os.tmpdir(), 'unused-estop.flag'),
    platform: 'linux',
    exec,
  }).inspect();
  await expect(pending).rejects.toBeInstanceOf(DesktopBackendError);
  await expect(pending).rejects.toMatchObject({ code: 'unsupported-platform' });
  expect(exec).toHaveBeenCalledTimes(0);
});

it('parseInspectPayload는 창 레코드를 정규화하고 잘못된 입력을 거절한다', () => {
  const parsed = parseInspectPayload(JSON.stringify({
    windows: [{
      title: 'AI-Stro', x: 1, y: 2, width: 3, height: 4,
      hwnd: '11', pid: 100, parentPid: 7, zOrder: 2,
      exePath: 'C:\\app\\AI-\u0000Stro.exe\u007f',
    }, {
      title: 'drop-hwnd', x: 1, y: 2, width: 3, height: 4,
      hwnd: '11\u0001', pid: 1, parentPid: 0, zOrder: 0, exePath: 'a.exe',
    }],
    foregroundHwnd: '11',
    dpi: 0,
  }));
  expect(parsed.windows).toHaveLength(1);
  expect(parsed.windows[0]).toMatchObject({
    title: 'AI-Stro', hwnd: '11', pid: 100, parentPid: 7, zOrder: 2,
    exePath: 'C:\\app\\AI-Stro.exe',
  });
  expect(parsed.dpi).toBe(96);
  expect(() => parseInspectPayload('{')).toThrow();
  expect(() => parseInspectPayload(JSON.stringify({ windows: { title: 'no' } }))).toThrow('Invalid window list');
  expect(parseInspectPayload(JSON.stringify({ windows: [], dpi: -5 })).dpi).toBe(96);
});
