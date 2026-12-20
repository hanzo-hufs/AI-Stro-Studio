import path from 'node:path';

/**
 * 보안 리뷰 H1(TASK-019): project:create는 렌더러가 경로를 직접 보낼 수 있다(마법사의 직접 입력 지원).
 * 등록된 프로젝트 폴더는 세션 cwd·프리뷰 허용 루트가 되므로, 민감 폴더를 프로젝트로 등록하지 못하게 막는다.
 * - 드라이브 루트, 사용자 루트(C:\Users), 홈 폴더 자체
 * - Windows · Program Files(x86) · ProgramData · 홈\AppData · 앱 userData 와 그 하위
 * Windows 경로 규칙(대소문자 무시)으로 비교한다.
 */
export interface SensitiveDirEnv {
  readonly homeDir: string;
  readonly userDataDir: string;
  readonly systemRoot: string;
  readonly programFiles: readonly string[];
  readonly programData: string;
}

const win = path.win32;

function norm(value: string): string {
  return win.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
}

function insideOrEqual(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}\\`);
}

export function isSensitiveProjectDir(dir: string, env: SensitiveDirEnv): boolean {
  if (typeof dir !== 'string' || dir.trim() === '' || !win.isAbsolute(dir) || /^[\\/]{2}/.test(dir)) return true;
  const target = norm(dir);
  const resolved = win.resolve(dir);
  if (resolved.replace(/[\\/]+$/, '') === win.parse(resolved).root.replace(/[\\/]+$/, '')) return true;
  if (target === norm(env.homeDir) || target === norm(win.dirname(env.homeDir))) return true;
  const blocked = [env.systemRoot, ...env.programFiles, env.programData, win.join(env.homeDir, 'AppData'), env.userDataDir]
    .filter((p) => p.trim() !== '')
    .map(norm);
  return blocked.some((parent) => insideOrEqual(target, parent));
}
