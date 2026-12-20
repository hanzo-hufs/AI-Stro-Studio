import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildChildEnv, mergePathDirs } from '../../../src/main/pty/env';
import { createTaskkillTreeKiller } from '../../../src/main/pty/kill-tree';
import { expandWinEnv, parseRegQueryPath, readRegistryPathDirs } from '../../../src/main/pty/registry-path';
import { createExecutableResolver } from '../../../src/main/pty/resolve';
import { resolveComSpec, system32Path, windowsBuild } from '../../../src/main/pty/runtime';

describe('자식 프로세스 환경(buildChildEnv)', () => {
  it('ELECTRON_RUN_AS_NODE를 지우고 LANG·PYTHONIOENCODING을 UTF-8로 설정한다', () => {
    const env = buildChildEnv({ ELECTRON_RUN_AS_NODE: '1', Path: 'C:\\a', HOME: 'x', EMPTY: undefined }, [], 'win32');
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(env['LANG']).toBe('ko_KR.UTF-8');
    expect(env['PYTHONIOENCODING']).toBe('utf-8');
    expect('EMPTY' in env).toBe(false);
  });

  it('LANG·PYTHONIOENCODING 외에 새 키(비밀값 등)를 더하지 않는다', () => {
    const base = { Path: 'C:\\a', USERPROFILE: 'C:\\Users\\t' };
    const added = Object.keys(buildChildEnv(base, ['C:\\b'], 'win32')).filter((k) => !(k in base));
    expect(added.sort()).toEqual(['LANG', 'PYTHONIOENCODING']);
  });

  it('PATH는 대소문자 변형을 하나로 합치고 레지스트리 PATH를 중복 없이 뒤에 붙인다', () => {
    const env = buildChildEnv({ Path: 'C:\\a;C:\\b\\', PATH: 'ignored' }, ['c:\\B', 'C:\\agy\\bin', ''], 'win32');
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path')).toEqual(['Path']);
    expect(env['Path']).toBe('C:\\a;C:\\b\\;C:\\agy\\bin');
  });

  it('레지스트리 PATH 중 상대 경로·미확장 %변수%는 병합하지 않는다(현재 폴더 하이재킹 방지)', () => {
    const env = buildChildEnv({ Path: 'C:\\a' }, ['.', 'bin', '%NOPE%\\x', 'C:\\ok'], 'win32');
    expect(env['Path']).toBe('C:\\a;C:\\ok');
  });

  it('mergePathDirs는 순서를 유지하고 빈 항목을 버린다', () => {
    expect(mergePathDirs(['A', '', 'b'], ['a\\', 'C'])).toEqual(['A', 'b', 'C']);
  });
});

describe('레지스트리 PATH', () => {
  const sample = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;%LOCALAPPDATA%\\agy\\bin;%NOPE%\r\n\r\n';

  it('reg query 출력에서 Path 값을 뽑고 %변수%를 대소문자 무시로 펼친다', () => {
    const raw = parseRegQueryPath(sample);
    expect(raw).toBe('%USERPROFILE%\\bin;%LOCALAPPDATA%\\agy\\bin;%NOPE%');
    expect(expandWinEnv(raw ?? '', { UserProfile: 'C:\\Users\\t', LOCALAPPDATA: 'C:\\L' })).toBe('C:\\Users\\t\\bin;C:\\L\\agy\\bin;%NOPE%');
    expect(parseRegQueryPath('ERROR: not found')).toBeNull();
  });

  it('HKLM·HKCU 두 키를 셸 없이 reg.exe로 조회하고 실패는 무시한다', async () => {
    const exec = vi.fn(async (_file: string, args: readonly string[]) => {
      if (String(args[1]).startsWith('HKLM')) throw new Error('denied');
      return { stdout: sample };
    });
    const dirs = await readRegistryPathDirs(exec, { USERPROFILE: 'C:\\U', LOCALAPPDATA: 'C:\\L' });
    expect(dirs).toEqual(['C:\\U\\bin', 'C:\\L\\agy\\bin', '%NOPE%']);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls.map((c) => c[0])).toEqual(['reg.exe', 'reg.exe']);
  });
});

describe('실행 파일 탐색', () => {
  const files = new Set([path.join('C:\\npm', 'codex.cmd'), path.join('C:\\agy\\bin', 'agy.exe'), path.join('C:\\a', 'claude.exe')]);
  const resolve = createExecutableResolver(['C:\\a', 'C:\\npm', 'C:\\agy\\bin'], (p) => files.has(p), '.COM;.EXE;.CMD');

  it('PATH 순서대로 찾고, 확장자가 없으면 PATHEXT를 붙여 본다', () => {
    expect(resolve('agy.exe')).toBe(path.join('C:\\agy\\bin', 'agy.exe'));
    expect(resolve('codex')).toBe(path.join('C:\\npm', 'codex.cmd'));
    expect(resolve('nothing.exe')).toBeNull();
  });

  it('상대 경로 PATH 항목은 탐색하지 않는다', () => {
    const rel = createExecutableResolver(['.', 'bin', 'C:\\a'], (p) => p === path.join('.', 'claude.exe') || p === path.join('C:\\a', 'claude.exe'), '.EXE');
    expect(rel('claude.exe')).toBe(path.join('C:\\a', 'claude.exe'));
  });

  it('경로 구분자가 든 이름은 PATH 탐색하지 않는다', () => {
    expect(resolve('..\\evil.exe')).toBeNull();
    expect(resolve(path.join('C:\\a', 'claude.exe'))).toBe(path.join('C:\\a', 'claude.exe'));
  });

  it('copilot 탐색 시 VS Code의 빈 copilot-shim 폴더를 건너뛰고 실제 npm copilot.cmd를 선택한다', () => {
    const shimDir = 'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim';
    const npmDir = 'C:\\Users\\u\\AppData\\Roaming\\npm';
    const existing = new Set([path.join(shimDir, 'copilot.exe'), path.join(npmDir, 'copilot.cmd')]);
    const copilotResolve = createExecutableResolver([shimDir, npmDir], (p) => existing.has(p), '.COM;.EXE;.CMD');
    expect(copilotResolve('copilot')).toBe(path.join(npmDir, 'copilot.cmd'));
    expect(copilotResolve('copilot.cmd')).toBe(path.join(npmDir, 'copilot.cmd'));
  });
});

describe('프로세스 트리 종료(taskkill)', () => {
  it('셸 없이 taskkill.exe /PID <pid> /T /F를 호출하고 실패(이미 종료)는 삼킨다', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('not found'), { code: 128 });
    });
    await expect(createTaskkillTreeKiller(exec)(4321)).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledWith('taskkill.exe', ['/PID', '4321', '/T', '/F']);
  });

  it('이미 종료(128) 외의 실패(권한 거부 등)는 호출자에게 알린다', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('Access is denied'), { code: 1 });
    });
    await expect(createTaskkillTreeKiller(exec)(4321)).rejects.toThrow('Access is denied');
  });

  it('taskkill 실행 파일은 절대 경로로 지정할 수 있다', async () => {
    const exec = vi.fn(async () => ({ stdout: '' }));
    await createTaskkillTreeKiller(exec, 'C:\\Windows\\System32\\taskkill.exe')(7);
    expect(exec).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/PID', '7', '/T', '/F']);
  });

  it('정수가 아닌 PID는 거부한다', async () => {
    const exec = vi.fn(async () => ({ stdout: '' }));
    await expect(createTaskkillTreeKiller(exec)(Number.NaN)).rejects.toThrow(RangeError);
    await expect(createTaskkillTreeKiller(exec)(0)).rejects.toThrow(RangeError);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('시스템 도구 절대 경로', () => {
  it('System32 경로를 만들고 ComSpec은 절대 경로 cmd.exe만 믿는다', () => {
    expect(system32Path({ SystemRoot: 'D:\\Win' }, 'reg.exe')).toBe(path.join('D:\\Win', 'System32', 'reg.exe'));
    expect(system32Path({}, 'reg.exe')).toBe(path.join('C:\\Windows', 'System32', 'reg.exe'));
    expect(resolveComSpec({ ComSpec: 'C:\\Windows\\system32\\cmd.exe', SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(resolveComSpec({ ComSpec: 'evil.exe', SystemRoot: 'C:\\Windows' })).toBe(path.join('C:\\Windows', 'System32', 'cmd.exe'));
    expect(resolveComSpec({ ComSpec: 'cmd.exe', SystemRoot: 'C:\\Windows' })).toBe(path.join('C:\\Windows', 'System32', 'cmd.exe'));
  });
});

describe('Windows 빌드 번호', () => {
  it('os.release()에서 빌드 번호를 뽑는다', () => {
    expect(windowsBuild('10.0.19045')).toBe(19045);
    expect(windowsBuild('6.1')).toBeNull();
  });
});
