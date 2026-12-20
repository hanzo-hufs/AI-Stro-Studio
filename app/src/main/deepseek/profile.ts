import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { secureEndpoint } from './provider';

export async function ensureIsolatedClaudeProfile(dir: string, config: {
  readonly baseUrl: string;
  readonly authToken: string;
  readonly model: string;
}) {
  const baseUrl = secureEndpoint(config.baseUrl);
  const target = path.resolve(dir);
  const home = path.resolve(homedir());
  const canonicalHome = await realpath(home).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EPERM' || error.code === 'EACCES') return home;
    throw error;
  });
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const userConfig = normalize(path.join(canonicalHome, '.claude'));
  const declaredConfig = normalize(path.join(home, '.claude'));
  const within = (value: string, root: string) => value === root || value.startsWith(root + path.sep);
  const rejectUserConfig = (value: string) => {
    const canonical = normalize(value);
    if (canonical === normalize(canonicalHome) || canonical === normalize(home)
      || within(canonical, userConfig) || within(canonical, declaredConfig)) throw new Error('격리 프로필 경로가 필요합니다.');
  };

  // 생성 전에 가장 가까운 기존 디렉터리의 실제 경로를 검사한다.
  rejectUserConfig(target);
  let ancestor = target;
  while (true) {
    const existing = await realpath(ancestor).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing !== null) {
      rejectUserConfig(path.join(existing, path.relative(ancestor, target)));
      break;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('격리 프로필을 준비할 수 없습니다.');
    ancestor = parent;
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  const directory = await realpath(target);
  rejectUserConfig(directory);
  const file = path.join(directory, '.claude.json');
  const tmp = path.join(directory, `.claude-onboarding-${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, '{"hasCompletedOnboarding":true}\n', { flag: 'wx', mode: 0o600 });
    try {
      await link(tmp, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (!(await lstat(file)).isFile()) throw new Error('격리 프로필 설정 경로가 일반 파일이 아닙니다.');
      const existing: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!existing || typeof existing !== 'object' || !('hasCompletedOnboarding' in existing) || existing.hasCompletedOnboarding !== true) {
        throw new Error('기존 격리 프로필의 온보딩 설정을 확인하세요.');
      }
    }
  } finally {
    await unlink(tmp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
  return {
    ANTHROPIC_BASE_URL: baseUrl.toString().replace(/\/$/, ''),
    ANTHROPIC_AUTH_TOKEN: config.authToken,
    ANTHROPIC_MODEL: config.model,
    CLAUDE_CONFIG_DIR: directory,
  };
}
