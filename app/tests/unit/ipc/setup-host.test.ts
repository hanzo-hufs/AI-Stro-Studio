import { describe, expect, it, vi } from 'vitest';
import { AGY_INSTALL_ARGS, AGY_OFFICIAL_INSTALL_URL, LOGIN_ARGS, createSetupInstaller } from '../../../src/main/setup/installer';
import { createSetupHost, type HostExec, type HostSpawn } from '../../../src/main/ipc/setup-host';

const SYS = 'C:\\Windows';
const PATHS: Record<string, string> = {
  'winget.exe': 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe',
  'npm.cmd': 'C:\\Program Files\\nodejs\\npm.cmd',
  'claude.exe': 'C:\\Users\\u\\.local\\bin\\claude.exe',
  'codex.cmd': 'C:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd',
  'agy.exe': 'C:\\Users\\u\\AppData\\Local\\agy\\agy.exe',
  'git.exe': 'C:\\Program Files\\Git\\cmd\\git.exe',
};

function hostSetup(found: Record<string, string> = PATHS) {
  const exec = vi.fn<HostExec>(async () => ({ exitCode: 0, stdout: 'tool 1.2.3' }));
  const spawn = vi.fn<HostSpawn>(async () => true);
  const host = createSetupHost({
    resolveExecutable: (name) => found[name] ?? null,
    comSpec: `${SYS}\\System32\\cmd.exe`,
    systemRoot: SYS,
    homeDir: 'C:\\Users\\u',
    exec,
    spawnDetached: spawn,
  });
  return { host, exec, spawn };
}

describe('agy 공식 설치 명세(DEC-33 ③)', () => {
  it('공식 install.ps1 URL만 PowerShell로 받아 실행하며 실행 정책 우회 인자는 쓰지 않는다', () => {
    expect(AGY_OFFICIAL_INSTALL_URL).toBe('https://antigravity.google/cli/install.ps1');
    const joined = AGY_INSTALL_ARGS.join(' ');
    expect(joined.split(AGY_OFFICIAL_INSTALL_URL)).toHaveLength(2);
    expect(AGY_INSTALL_ARGS).toContain('-NoProfile');
    expect(AGY_INSTALL_ARGS).toContain('-NonInteractive');
    expect(joined).not.toMatch(/bypass|unrestricted|-enc/i);
  });

  it('호스트는 System32 절대 경로의 powershell.exe로만 실행한다', async () => {
    const { host, exec } = hostSetup();
    await expect(host.installAgy()).resolves.toBe(true);
    expect(exec).toHaveBeenCalledWith(`${SYS}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, [...AGY_INSTALL_ARGS], expect.objectContaining({ timeoutMs: expect.any(Number) }));
  });
});

describe('설치 호스트 러너 — 허용 명령만, 셸 없이', () => {
  it('설치기의 고정 명령(winget·npm)만 통과하고 .cmd는 cmd.exe /d /c 래핑한다', async () => {
    const { host, exec } = hostSetup();
    const installer = createSetupInstaller({
      run: host.runInstall,
      installAgy: host.installAgy,
      login: host.login,
      verify: async () => '1.0.0',
      onProgress: () => undefined,
    });
    await expect(installer.install('git', true)).resolves.toMatchObject({ ok: true });
    expect(exec).toHaveBeenLastCalledWith(PATHS['winget.exe'], ['install', '--id', 'Git.Git', '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], expect.anything());
    await expect(installer.install('codex', true)).resolves.toMatchObject({ ok: true });
    expect(exec).toHaveBeenLastCalledWith(`${SYS}\\System32\\cmd.exe`, ['/d', '/c', PATHS['npm.cmd'], 'install', '--global', '@openai/codex'], expect.anything());
    await expect(installer.install('claude', true)).resolves.toMatchObject({ ok: true });
    expect(exec).toHaveBeenLastCalledWith(PATHS['winget.exe'], ['install', '--id', 'Anthropic.ClaudeCode', '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], expect.anything());
  });

  it('허용 목록 밖 명령·인자는 실행하지 않는다', async () => {
    const { host, exec } = hostSetup();
    expect(await host.runInstall('winget', ['install', '--id', 'Evil.Tool', '--exact', '--source', 'winget'])).toEqual({ exitCode: null, stdout: '' });
    expect(await host.runInstall('powershell', ['-c', 'calc'])).toEqual({ exitCode: null, stdout: '' });
    expect(await host.runInstall('npm', ['install', '--global', '@openai/codex', '&&', 'calc'])).toEqual({ exitCode: null, stdout: '' });
    expect(exec).not.toHaveBeenCalled();
  });

  it('설치 도구가 없거나 경로가 위험하면 실패 종류를 남기고, 중단 신호를 실행기에 넘긴다', async () => {
    const install = ['install', '--global', '@openai/codex'];
    const missing = hostSetup({});
    expect(missing.host.resolveInstaller('npm.cmd')).toBeNull();
    expect(await missing.host.runInstall('npm', install)).toEqual({ exitCode: null, stdout: '', probeStatus: 'not-found' });
    const unsafe = hostSetup({ 'npm.cmd': 'C:\\Tools & Bad\\npm.cmd' });
    expect(await unsafe.host.runInstall('npm', install)).toEqual({ exitCode: null, stdout: '', probeStatus: 'blocked' });
    expect(unsafe.exec).not.toHaveBeenCalled();
    const { host, exec } = hostSetup();
    const { signal } = new AbortController();
    await host.runInstall('npm', install, signal);
    await host.installAgy(signal);
    expect(exec.mock.calls.map(([, , options]) => options.signal)).toEqual([signal, signal]);
  });

  it('버전 확인은 절대 경로 + --version만 허용한다', async () => {
    const { host, exec } = hostSetup();
    await expect(host.runVersion(PATHS['git.exe']!, ['--version'])).resolves.toEqual({ exitCode: 0, stdout: 'tool 1.2.3' });
    await expect(host.runVersion(PATHS['codex.cmd']!, ['--version'])).resolves.toEqual({ exitCode: 0, stdout: 'tool 1.2.3' });
    expect(exec).toHaveBeenLastCalledWith(`${SYS}\\System32\\cmd.exe`, ['/d', '/c', PATHS['codex.cmd'], '--version'], expect.anything());
    expect(await host.runVersion('git.exe', ['--version'])).toEqual({ exitCode: null, stdout: '' });
    expect(await host.runVersion(PATHS['git.exe']!, ['config', '--list'])).toEqual({ exitCode: null, stdout: '' });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('도구 위치는 고정 실행 파일 이름으로만 찾는다', async () => {
    const { host } = hostSetup();
    await expect(host.locate('codex')).resolves.toBe(PATHS['codex.cmd']);
    await expect(host.locate('node')).resolves.toBeNull();
  });
});

describe('로그인 호스트 러너 — 공식 로그인 플로우를 보이는 콘솔로', () => {
  it('설치된 CLI만 고정 인자로 새 콘솔에서 연다', async () => {
    const { host, spawn } = hostSetup();
    expect(LOGIN_ARGS.codex).toEqual(['login']);
    await expect(host.login('codex')).resolves.toBe(true);
    expect(spawn).toHaveBeenLastCalledWith(`${SYS}\\System32\\cmd.exe`, ['/d', '/c', PATHS['codex.cmd'], 'login'], 'C:\\Users\\u');
    await expect(host.login('claude')).resolves.toBe(true);
    expect(spawn).toHaveBeenLastCalledWith(PATHS['claude.exe'], [...LOGIN_ARGS.claude], 'C:\\Users\\u');
    const missing = hostSetup({});
    await expect(missing.host.login('agy')).resolves.toBe(false);
    expect(missing.spawn).not.toHaveBeenCalled();
  });
});
