import path from 'node:path';

/**
 * PATH 디렉터리 순서대로 실행 파일을 찾는다. 확장자가 없으면 PATHEXT를 붙여 본다.
 * 경로 구분자가 든 이름은 PATH 탐색을 하지 않고, 절대 경로이며 파일이 있을 때만 그대로 돌려준다.
 */
export function createExecutableResolver(
  dirs: readonly string[],
  isFile: (p: string) => boolean,
  pathExt: string,
): (name: string) => string | null {
  const exts = pathExt
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith('.'));

  return (name) => {
    if (name === '') return null;
    if (/[\\/]/.test(name)) return path.isAbsolute(name) && isFile(name) ? name : null;
    const lower = name.toLowerCase();
    const candidates = exts.some((e) => lower.endsWith(e)) ? [name] : exts.map((e) => name + e);
    const isCopilot = lower === 'copilot' || lower.startsWith('copilot.');
    for (const dir of dirs) {
      if (dir.trim() === '' || !path.isAbsolute(dir.trim())) continue; // 상대 경로 PATH 항목 무시
      // VS Code의 빈 copilot-shim 폴더는 실제 GitHub Copilot CLI가 아니므로 건너뛴다(DEC-47 실측).
      if (isCopilot && /(?:^|[\\/])copilot-shim(?:[\\/]|$)/i.test(dir)) continue;
      for (const candidate of candidates) {
        const full = path.join(dir, candidate);
        if (isFile(full)) return full;
      }
    }
    return null;
  };
}
