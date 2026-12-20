import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CONTROL_CHAR, DESKTOP_SERVER_NAME, ESTOP_ENV, LEASE_ENV, LEASE_SESSION_ENV } from './types';

function assertLocalPath(value: string): void {
  if (!path.isAbsolute(value) || /^[\\/]{2}/.test(value) || CONTROL_CHAR.test(value)
    || value.slice(path.parse(value).root.length).includes(':')) throw new Error('An absolute local path is required');
}

function isError(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

export async function writeClaudeDesktopMcpConfig(options: {
  readonly userDataDir: string;
  readonly execPath: string;
  readonly entryScriptPath: string;
  readonly estopFilePath: string;
  readonly leaseFilePath?: string;
  readonly leaseSessionId?: string;
}): Promise<string> {
  for (const value of [options.userDataDir, options.execPath, options.entryScriptPath, options.estopFilePath]) assertLocalPath(value);
  if (typeof options.leaseFilePath === 'string' && options.leaseFilePath !== '') assertLocalPath(options.leaseFilePath);
  const directory = path.join(options.userDataDir, 'computer-use');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = path.join(directory, 'claude-mcp.json');
  const temp = path.join(directory, `.claude-mcp-${randomUUID()}.tmp`);
  const config = {
    mcpServers: {
      [DESKTOP_SERVER_NAME]: {
        command: options.execPath, args: [options.entryScriptPath],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          [ESTOP_ENV]: options.estopFilePath,
          ...(typeof options.leaseFilePath === 'string' && options.leaseFilePath !== '' ? { [LEASE_ENV]: options.leaseFilePath } : {}),
          ...(typeof options.leaseSessionId === 'string' && options.leaseSessionId !== '' ? { [LEASE_SESSION_ENV]: options.leaseSessionId } : {}),
        },
      },
    },
  };
  try {
    await writeFile(temp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, destination);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
  return destination;
}

export async function isComputerUseEstopActive(filePath: string | undefined): Promise<boolean> {
  try {
    if (!filePath) return true;
    assertLocalPath(filePath);
    // 표식 파일은 내용이나 파일 종류와 관계없이 존재하는 것만으로 중지 신호다.
    await lstat(filePath);
    return true;
  } catch (error) {
    if (!filePath || !isError(error, 'ENOENT')) return true;
    // 부모 경로가 없어 표식을 만들 수 없는 구성은 안전하게 중지한다.
    return !await stat(path.dirname(filePath)).then(parent => parent.isDirectory(), () => false);
  }
}

export async function setComputerUseEstopFile(filePath: string, active: boolean): Promise<void> {
  assertLocalPath(filePath);
  if (active) {
    await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    await writeFile(filePath, '1\n', { flag: 'wx', mode: 0o600 }).catch(error => {
      if (!isError(error, 'EEXIST')) throw error;
    });
    return;
  }
  try {
    const marker = await lstat(filePath);
    if (!marker.isFile()) throw new Error('E-STOP marker is not a regular file');
    await unlink(filePath);
  } catch (error) {
    if (!isError(error, 'ENOENT')) throw error;
  }
}
