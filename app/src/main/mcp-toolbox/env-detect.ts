/**
 * TASK-280 REQ-1: requiredEnv 존재 여부(boolean)만 반환.
 * 환경변수 원문은 반환값·오류·로그에 0바이트도 넣지 않는다.
 */
import type { EnvPresence } from './types';

export function detectRequiredEnv(
  requiredEnv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): EnvPresence {
  const presence: Record<string, boolean> = {};
  for (const name of requiredEnv) {
    const raw = env[name];
    presence[name] = typeof raw === 'string' && raw.trim().length > 0;
  }
  return presence;
}

export function missingRequiredEnvKeys(
  requiredEnv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const presence = detectRequiredEnv(requiredEnv, env);
  return requiredEnv.filter((name) => presence[name] !== true);
}
