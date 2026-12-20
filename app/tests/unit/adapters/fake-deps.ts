import path from 'node:path';
import type { AdapterDeps, AdapterFs, VersionRunner } from '../../../src/main/adapters/types';

/** 메모리 파일 시스템: 디렉터리 → 자식 이름, 파일 → (수정 시각, 내용). */
export class FakeAdapterFs implements AdapterFs {
  private readonly files = new Map<string, { mtimeMs: number; content: string }>();
  private readonly dirs = new Map<string, Set<string>>();

  addFile(filePath: string, content: string, mtimeMs: number): void {
    this.files.set(filePath, { content, mtimeMs });
    let child = filePath;
    let parent = path.dirname(child);
    while (parent !== child) {
      const set = this.dirs.get(parent) ?? new Set<string>();
      set.add(path.basename(child));
      this.dirs.set(parent, set);
      child = parent;
      parent = path.dirname(child);
    }
  }

  async readdir(dir: string): Promise<readonly string[]> {
    return [...(this.dirs.get(dir) ?? [])];
  }
  async mtimeMs(p: string): Promise<number | null> {
    return this.files.get(p)?.mtimeMs ?? null;
  }
  async exists(p: string): Promise<boolean> {
    return this.files.has(p) || this.dirs.has(p);
  }
  async readFirstLine(p: string): Promise<string | null> {
    const f = this.files.get(p);
    return f ? (f.content.split('\n')[0] ?? null) : null;
  }
}

export const HOME = 'C:\\Users\\tester';
export const CWD = 'C:\\work\\AI_Connect_TEST\\app';

export function makeDeps(
  overrides: Partial<AdapterDeps> & { sleep?: (ms: number) => Promise<void> } = {},
): AdapterDeps & { fs: FakeAdapterFs; calls: { command: string; args: readonly string[] }[]; sleep: (ms: number) => Promise<void> } {
  const calls: { command: string; args: readonly string[] }[] = [];
  const userRun = overrides.runVersion;
  const runVersion: VersionRunner = async (command, args) => {
    calls.push({ command, args });
    if (userRun !== undefined) return userRun(command, args);
    return { exitCode: 0, output: '9.9.9' };
  };
  const fs = new FakeAdapterFs();
  const { runVersion: _ignored, ...rest } = overrides;
  return {
    resolveExecutable: (name) =>
      ({
        'claude.exe': 'C:\\bin\\claude.exe',
        'codex.cmd': 'C:\\npm\\codex.cmd',
        'agy.exe': 'C:\\agy\\bin\\agy.exe',
        'copilot.cmd': 'C:\\npm\\copilot.cmd',
      })[name] ?? null,
    platform: 'win32',
    osBuild: 19045,
    homeDir: HOME,
    env: { PATH: 'C:\\bin', LANG: 'ko_KR.UTF-8', PYTHONIOENCODING: 'utf-8' },
    comSpec: 'C:\\Windows\\System32\\cmd.exe',
    runVersion,
    sleep: async () => {},
    ...rest,
    fs,
    calls,
  };
}
