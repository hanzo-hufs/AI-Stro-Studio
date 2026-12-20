import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createWinDesktopBackend, isComputerUseEstopActive, setComputerUseEstopFile, writeClaudeDesktopMcpConfig,
} from '../../../src/main/computer-use';

let folder: string;
beforeEach(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'aistro-desktop-mcp-')); });
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { force: true, recursive: true });
});

it('Claude의 설정을 원자적으로 기록하고 E-STOP 파일을 안전하게 켜고 끈다', async () => {
  const execPath = path.join(folder, 'Electron runner.exe');
  const entryScriptPath = path.join(folder, 'dist', 'mcp-entry.js');
  const estopFilePath = path.join(folder, 'computer-use', 'estop');
  expect(await isComputerUseEstopActive(estopFilePath)).toBe(true);
  const config = await writeClaudeDesktopMcpConfig({ userDataDir: folder, execPath, entryScriptPath, estopFilePath });
  expect(config).toBe(path.join(folder, 'computer-use', 'claude-mcp.json'));
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual({ mcpServers: { ai_stro_desktop: {
    command: execPath, args: [entryScriptPath],
    env: { ELECTRON_RUN_AS_NODE: '1', AISTRO_COMPUTER_USE_ESTOP_FILE: estopFilePath },
  } } });
  expect(await isComputerUseEstopActive(estopFilePath)).toBe(false);
  await setComputerUseEstopFile(estopFilePath, true);
  expect(await readFile(estopFilePath, 'utf8')).toBe('1\n');
  await writeFile(estopFilePath, '');
  expect(await isComputerUseEstopActive(estopFilePath)).toBe(true);
  await setComputerUseEstopFile(estopFilePath, false);
  expect(await isComputerUseEstopActive(estopFilePath)).toBe(false);
  await setComputerUseEstopFile(estopFilePath, false);
  await writeClaudeDesktopMcpConfig({ userDataDir: folder, execPath, entryScriptPath, estopFilePath });
  expect(await readdir(path.dirname(config))).toEqual(['claude-mcp.json']);
});

it('구성 누락·상대 경로·디렉터리 표식은 안전하게 중지된다', async () => {
  expect(await isComputerUseEstopActive(undefined)).toBe(true);
  expect(await isComputerUseEstopActive('relative')).toBe(true);
  await expect(setComputerUseEstopFile('relative', true)).rejects.toThrow('absolute');
  const marker = path.join(folder, 'stop');
  await mkdir(marker);
  expect(await isComputerUseEstopActive(marker)).toBe(true);
  await expect(setComputerUseEstopFile(marker, false)).rejects.toThrow('regular file');
});

it('Win32 브리지는 고정 PowerShell 명령을 사용하고 입력은 독립 환경변수로만 전달한다', async () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  const estopFilePath = path.join(folder, 'stop');
  const exec = vi.fn<NonNullable<Parameters<typeof createWinDesktopBackend>[0]['exec']>>().mockResolvedValue('');
  const backend = createWinDesktopBackend({ estopFilePath, platform: 'win32', exec });
  const input = '텍스트 "따옴표" ; $()';
  await backend.type(input);
  const [file, args, options] = exec.mock.calls[0]!;
  expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(args.slice(0, 4)).toEqual(['-NoProfile', '-NonInteractive', '-STA', '-Command']);
  expect(args[4]).not.toContain(input);
  expect(args[4]).not.toContain(estopFilePath);
  expect(options).toMatchObject({
    shell: false, windowsHide: true, timeout: 10_000,
    env: { AISTRO_CUA_ACTION: 'type', AISTRO_CUA_TEXT: input, AISTRO_CUA_ESTOP: estopFilePath },
  });
  await setComputerUseEstopFile(estopFilePath, true);
  await expect(backend.key('Enter')).rejects.toMatchObject({ code: 'estop' });
  expect(exec).toHaveBeenCalledTimes(1);
  await expect(createWinDesktopBackend({ estopFilePath, platform: 'linux', exec }).screenshot(1280)).rejects.toMatchObject({ code: 'unsupported-platform' });
  expect(exec).toHaveBeenCalledTimes(1);
});
