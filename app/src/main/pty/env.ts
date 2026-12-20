/**
 * CLI 자식 프로세스 환경.
 * - ELECTRON_RUN_AS_NODE 제거(자식 Electron/Node CLI 오동작 방지)
 * - LANG=ko_KR.UTF-8, PYTHONIOENCODING=utf-8 (한글 출력)
 * - PATH: 현재 프로세스 PATH 뒤에 레지스트리(HKLM·HKCU) PATH를 중복 없이 병합
 * 이 두 값 외에 새 키를 더하지 않는다. 비밀값을 주입하지 않는다.
 */

import path from 'node:path';

const REMOVED_KEYS = [
  'ELECTRON_RUN_AS_NODE',
  'AISTRO_GROK_BRIDGE_TOKEN',
  'AISTRO_GROK_BRIDGE_URL',
  'AISTRO_UPDATE_TOKEN',
];

function dirKey(dir: string): string {
  return dir.trim().replace(/[\\/]+$/, '').toLowerCase();
}

/** 순서를 유지하며 대소문자·끝 구분자 차이를 무시하고 중복·빈 항목을 버린다. */
export function mergePathDirs(primary: readonly string[], extra: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of [...primary, ...extra]) {
    const key = dirKey(dir);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(dir.trim());
  }
  return out;
}

export function buildChildEnv(
  base: Readonly<Record<string, string | undefined>>,
  registryPathDirs: readonly string[],
  platform: NodeJS.Platform,
): Record<string, string> {
  const win = platform === 'win32';
  const env: Record<string, string> = {};
  let pathKey: string | null = null;
  let pathValue = '';

  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (REMOVED_KEYS.some((k) => (win ? k.toLowerCase() === key.toLowerCase() : k === key))) continue;
    const isPath = win ? key.toLowerCase() === 'path' : key === 'PATH';
    if (isPath) {
      if (pathKey === null) {
        pathKey = key;
        pathValue = value;
      }
      continue;
    }
    env[key] = value;
  }

  const sep = win ? ';' : ':';
  // 레지스트리 PATH 중 상대 경로·미확장 %변수%는 현재 폴더 하이재킹 위험이 있어 병합하지 않는다.
  const isAbs = win ? path.win32.isAbsolute : path.posix.isAbsolute;
  const safeRegistryDirs = registryPathDirs.filter((d) => d.trim() !== '' && isAbs(d.trim()) && !d.includes('%'));
  env[pathKey ?? (win ? 'Path' : 'PATH')] = mergePathDirs(pathValue.split(sep), safeRegistryDirs).join(sep);
  env['LANG'] = 'ko_KR.UTF-8';
  env['PYTHONIOENCODING'] = 'utf-8';
  return env;
}

/** env에서 PATH 값(대소문자 무시)을 읽는다. */
export function getPathValue(env: Readonly<Record<string, string>>, platform: NodeJS.Platform): string {
  const key = Object.keys(env).find((k) => (platform === 'win32' ? k.toLowerCase() === 'path' : k === 'PATH'));
  return key === undefined ? '' : (env[key] ?? '');
}
