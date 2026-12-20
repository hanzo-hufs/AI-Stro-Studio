import type { ExecFileLike } from './types';

/** 시스템(HKLM)·사용자(HKCU) PATH 레지스트리 키. 앱 시작 후 설치된 CLI도 찾기 위해 병합한다. */
export const REGISTRY_PATH_KEYS = ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'HKCU\\Environment'] as const;

/** `reg query <key> /v Path` 출력에서 값을 뽑는다. */
export function parseRegQueryPath(output: string): string | null {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(output);
  const value = m?.[1]?.trim();
  return value === undefined || value === '' ? null : value;
}

/** %NAME%을 env 값으로 펼친다(이름 대소문자 무시). 없는 변수는 그대로 둔다. */
export function expandWinEnv(value: string, env: Readonly<Record<string, string | undefined>>): string {
  const lookup = new Map<string, string>();
  for (const [k, v] of Object.entries(env)) if (v !== undefined) lookup.set(k.toLowerCase(), v);
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => lookup.get(name.toLowerCase()) ?? whole);
}

/** HKLM → HKCU 순서로 PATH 디렉터리를 읽는다. 조회 실패(권한·키 없음)는 건너뛴다. */
export async function readRegistryPathDirs(
  exec: ExecFileLike,
  env: Readonly<Record<string, string | undefined>>,
  regPath = 'reg.exe',
): Promise<string[]> {
  const dirs: string[] = [];
  for (const key of REGISTRY_PATH_KEYS) {
    try {
      const { stdout } = await exec(regPath, ['query', key, '/v', 'Path']);
      const raw = parseRegQueryPath(stdout);
      if (raw === null) continue;
      for (const dir of expandWinEnv(raw, env).split(';')) if (dir.trim() !== '') dirs.push(dir.trim());
    } catch {
      // 키가 없거나 읽을 수 없으면 현재 프로세스 PATH만 쓴다.
    }
  }
  return dirs;
}
