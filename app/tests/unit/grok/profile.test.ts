/**
 * TASK-144 REQ-2·REQ-4: 격리 프로필(`GROK_HOME`)·훅 설정·훅 스크립트 생성기. 사용자의 `~/.grok`을 건드리지 않고, 토큰을 디스크에 쓰지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GROK_ENV_BRIDGE_TOKEN, GROK_ENV_BRIDGE_URL, GROK_ENV_HOME, GROK_ENV_HOOK_TIMEOUT_MS, GROK_HOOK_DEFAULT_TIMEOUT_MS, GROK_HOOK_SCRIPT, GROK_HOOK_SCRIPT_NAME,
  GROK_LOGIN_HINT, GROK_SETTINGS_NAME, buildGrokLaunchEnv, ensureGrokProfile,
} from '../../../src/main/grok';

let scratch: string;
let fakeHome: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'aistro-grok-profile-'));
  fakeHome = path.join(scratch, 'home');
  await mkdir(path.join(fakeHome, '.grok'), { recursive: true });
});
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

const profileDir = () => path.join(scratch, 'userData', 'grok-profile');

describe('ensureGrokProfile', () => {
  it('격리 프로필에 훅 설정과 훅 스크립트를 만든다(PreToolUse · failClosed · 토큰 없음)', async () => {
    const profile = await ensureGrokProfile(profileDir(), { homeDir: fakeHome });
    expect(path.basename(profile.settingsPath)).toBe(GROK_SETTINGS_NAME);
    expect(path.basename(profile.hookScriptPath)).toBe(GROK_HOOK_SCRIPT_NAME);
    expect(await readFile(profile.hookScriptPath, 'utf8')).toBe(GROK_HOOK_SCRIPT);
    const settings = JSON.parse(await readFile(profile.settingsPath, 'utf8')) as { hooks: { PreToolUse: { matcher: string; hooks: Record<string, unknown>[] }[] } };
    const entry = settings.hooks.PreToolUse[0]!;
    expect(entry.matcher).toBe('*');
    expect(entry.hooks).toHaveLength(1);
    expect(entry.hooks[0]).toMatchObject({ type: 'command', failClosed: true, command: profile.hookCommand });
    expect(profile.hookCommand).toBe(`node "${profile.hookScriptPath}"`);
    expect(entry.hooks[0]!['timeout']).toBe(Math.ceil(GROK_HOOK_DEFAULT_TIMEOUT_MS / 1000) + 10);
    // 사용자의 ~/.grok에는 아무것도 쓰지 않았다.
    expect(await readdir(path.join(fakeHome, '.grok'))).toEqual([]);
  });

  it('Node 경로는 공백이 있을 때만 따옴표로 감싼다', async () => {
    const plain = await ensureGrokProfile(profileDir(), { homeDir: fakeHome, nodeCommand: 'C:\\node\\node.exe' });
    expect(plain.hookCommand).toBe(`C:\\node\\node.exe "${plain.hookScriptPath}"`);
    const spaced = await ensureGrokProfile(profileDir(), { homeDir: fakeHome, nodeCommand: 'C:\\Program Files\\nodejs\\node.exe' });
    expect(spaced.hookCommand).toBe(`"C:\\Program Files\\nodejs\\node.exe" "${spaced.hookScriptPath}"`);
  });

  it('주소·토큰은 환경 변수로만 가고 디스크의 어떤 파일에도 쓰이지 않는다', async () => {
    const profile = await ensureGrokProfile(profileDir(), { homeDir: fakeHome });
    const token = 'f'.repeat(64);
    const env = buildGrokLaunchEnv(profile, { env: { AISTRO_GROK_BRIDGE_URL: 'http://127.0.0.1:4555/pretooluse', AISTRO_GROK_BRIDGE_TOKEN: token } });
    expect(env).toEqual({
      [GROK_ENV_HOME]: profile.profileDir,
      [GROK_ENV_BRIDGE_URL]: 'http://127.0.0.1:4555/pretooluse',
      [GROK_ENV_BRIDGE_TOKEN]: token,
      [GROK_ENV_HOOK_TIMEOUT_MS]: String(GROK_HOOK_DEFAULT_TIMEOUT_MS),
    });
    for (const name of await readdir(profile.profileDir)) {
      const text = await readFile(path.join(profile.profileDir, name), 'utf8');
      expect(text, name).not.toContain(token);
      expect(text, name).not.toContain('127.0.0.1:4555');
    }
    expect(JSON.stringify(profile)).not.toContain(token);
  });

  it('여러 번 불러도 같은 결과이고(멱등), 설정은 새 대기 시간으로 갱신되며 임시 파일이 남지 않는다', async () => {
    const first = await ensureGrokProfile(profileDir(), { homeDir: fakeHome });
    const second = await ensureGrokProfile(profileDir(), { homeDir: fakeHome, hookTimeoutMs: 60_000 });
    expect(second.profileDir).toBe(first.profileDir);
    const settings = JSON.parse(await readFile(second.settingsPath, 'utf8')) as { hooks: { PreToolUse: { hooks: { timeout: number }[] }[] } };
    expect(settings.hooks.PreToolUse[0]!.hooks[0]!.timeout).toBe(70);
    expect((await readdir(first.profileDir)).sort()).toEqual([GROK_HOOK_SCRIPT_NAME, GROK_SETTINGS_NAME].sort());
  });

  it('사용자의 ~/.grok·홈 디렉터리 자체·그 안쪽은 격리 프로필로 쓸 수 없다', async () => {
    for (const bad of [path.join(fakeHome, '.grok'), path.join(fakeHome, '.grok', 'profile'), fakeHome]) {
      await expect(ensureGrokProfile(bad, { homeDir: fakeHome }), bad).rejects.toThrow('격리 프로필 경로가 필요합니다.');
    }
    expect(await readdir(path.join(fakeHome, '.grok'))).toEqual([]);
  });

  it('~/.grok을 가리키는 링크(정션) 아래도 거부한다(링크를 푼 실제 경로로 본다)', async () => {
    const link = path.join(scratch, 'link');
    try {
      await symlink(path.join(fakeHome, '.grok'), link, 'junction');
    } catch {
      return; // 링크를 만들 수 없는 환경(권한)에서는 건너뛴다
    }
    await expect(ensureGrokProfile(path.join(link, 'profile'), { homeDir: fakeHome })).rejects.toThrow('격리 프로필 경로가 필요합니다.');
    expect(await readdir(path.join(fakeHome, '.grok'))).toEqual([]);
  });

  it('설정 경로가 일반 파일이 아니면 거부하고, 위험한 Node 경로·대기 시간도 거부한다', async () => {
    const dir = profileDir();
    await mkdir(path.join(dir, GROK_SETTINGS_NAME), { recursive: true });
    await expect(ensureGrokProfile(dir, { homeDir: fakeHome })).rejects.toThrow('일반 파일이 아닙니다');
    await expect(ensureGrokProfile(path.join(scratch, 'p2'), { homeDir: fakeHome, nodeCommand: 'node" & calc & "' })).rejects.toThrow('Node 경로');
    await expect(ensureGrokProfile(path.join(scratch, 'p3'), { homeDir: fakeHome, hookTimeoutMs: 5 })).rejects.toThrow('대기 시간');
    await expect(ensureGrokProfile(path.join(scratch, 'p4'), { homeDir: fakeHome, hookTimeoutMs: Number.NaN })).rejects.toThrow('대기 시간');
  });

  it('buildGrokLaunchEnv는 브리지 정보가 없으면 던진다', async () => {
    const profile = await ensureGrokProfile(profileDir(), { homeDir: fakeHome });
    expect(() => buildGrokLaunchEnv(profile, { env: {} })).toThrow('승인 브리지 정보가 없습니다.');
    expect(() => buildGrokLaunchEnv(profile, { env: { AISTRO_GROK_BRIDGE_URL: 'http://127.0.0.1:1/x', AISTRO_GROK_BRIDGE_TOKEN: '' } })).toThrow();
  });

  it('로그인 안내 문구가 있고 키·토큰 값은 들어 있지 않다', () => {
    expect(GROK_LOGIN_HINT).toContain('GROK_HOME');
    expect(GROK_LOGIN_HINT).not.toMatch(/sk-|xai-/i);
  });
});

describe('훅 스크립트 본문', () => {
  it('Node 문법 검사를 통과하고, 외부 패키지 없이 내장 http만 쓰며, 토큰을 출력하는 코드가 없다', async () => {
    const profile = await ensureGrokProfile(profileDir(), { homeDir: fakeHome });
    const check = spawnSync(process.execPath, ['--check', profile.hookScriptPath], { encoding: 'utf8' });
    expect(check.status, check.stderr).toBe(0);
    const requires = [...GROK_HOOK_SCRIPT.matchAll(/require\(([^)]*)\)/g)].map((match) => match[1]);
    expect(requires).toEqual(["'node:http'"]);
    expect(GROK_HOOK_SCRIPT).not.toMatch(/console\./);
    expect(GROK_HOOK_SCRIPT).not.toMatch(/(?:stdout|stderr)\.write\([^)]*token/i);
    expect((await stat(profile.hookScriptPath)).isFile()).toBe(true);
  });

  it('허용 경로는 종료 코드 0 하나뿐이다(allow() 한 곳, 나머지는 block → 종료 코드 2)', () => {
    expect([...GROK_HOOK_SCRIPT.matchAll(/process\.exit\(0\)/g)]).toHaveLength(1);
    expect(GROK_HOOK_SCRIPT).toContain('const BLOCK_EXIT = 2;');
    expect(GROK_HOOK_SCRIPT).toContain("parsed.allow === true");
    expect(GROK_HOOK_SCRIPT).toContain('response.statusCode === 200');
  });

  it('쓰기 전용 파일로 기존 사용자 파일을 덮어쓰지 않는다(다른 이름의 파일은 그대로)', async () => {
    const dir = profileDir();
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'auth.json'), '{"keep":true}');
    await ensureGrokProfile(dir, { homeDir: fakeHome });
    expect(await readFile(path.join(dir, 'auth.json'), 'utf8')).toBe('{"keep":true}');
  });
});
