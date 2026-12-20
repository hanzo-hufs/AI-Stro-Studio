/**
 * 마법사 1단계 민감·보호 폴더 사전 검사(TASK-413).
 * 메인 프로세스 `app/src/main/ipc/project-guard.ts`의 `isSensitiveProjectDir` 기준을
 * 렌더러 순수 함수(node:path 미사용)로 동기화한다.
 */

export const SENSITIVE_DIR_MESSAGE =
  '프로젝트로 쓸 수 없는 시스템·보호 폴더입니다(드라이브 루트·홈·AppData·Windows 제외). C:\\Dev 같은 일반 폴더를 선택해 주세요.';

const BLOCKED_ROOT_SEGMENTS: ReadonlySet<string> = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
]);

function normalizeWindowsSegments(trimmed: string): readonly string[] | null {
  if (!/^[A-Za-z]:[\\/]/.test(trimmed)) return null;
  const rest = trimmed.slice(3);
  const stack: string[] = [];
  for (const raw of rest.split(/[\\/]+/)) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(raw.toLowerCase());
  }
  return stack;
}

/**
 * 프로젝트로 등록할 수 없는 민감·보호 폴더이면 사용자 안내 한국어 사유를 반환하고, 정상이면 `null`을 반환한다.
 */
export function detectSensitiveProjectDir(dirPath: string): string | null {
  if (typeof dirPath !== 'string') return SENSITIVE_DIR_MESSAGE;
  const trimmed = dirPath.trim();
  if (trimmed === '' || /^[\\/]{2}/.test(trimmed)) return SENSITIVE_DIR_MESSAGE;

  const segments = normalizeWindowsSegments(trimmed);
  if (segments === null || segments.length === 0) return SENSITIVE_DIR_MESSAGE;

  const first = segments[0]!;
  // 사용자 루트(C:\Users) 및 홈 폴더 자체(C:\Users\<name>)
  if (first === 'users' && segments.length <= 2) return SENSITIVE_DIR_MESSAGE;
  // 시스템·보호 최상위 폴더 및 하위 전체
  if (BLOCKED_ROOT_SEGMENTS.has(first)) return SENSITIVE_DIR_MESSAGE;
  // AppData 폴더 및 하위 전체
  if (segments.some((seg) => seg === 'appdata')) return SENSITIVE_DIR_MESSAGE;

  return null;
}
