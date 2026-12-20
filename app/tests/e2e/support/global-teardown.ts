import { rmSync } from 'node:fs';
import path from 'node:path';
import { RUN_BASE, SHARED_ENV } from './paths';

/**
 * 실행 후 1회 정리: 공용 대역 실행 파일 폴더를 지운다(임시 폴더 기준 경로인지 확인한 뒤에만).
 * 파일이 잠겨 지우지 못해도 테스트 결과를 뒤집지 않는다: 남은 폴더는 다음 실행의 global-setup 이 치운다.
 */
export default function globalTeardown(): void {
  const shared = process.env[SHARED_ENV];
  if (shared === undefined || shared === '') return;
  const resolved = path.resolve(shared);
  if (path.dirname(resolved) !== path.resolve(RUN_BASE) || !path.basename(resolved).startsWith('shared-')) return;
  try {
    rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.warn(`[AI-Stro E2E] 공용 임시 폴더를 지우지 못했습니다(다음 실행 때 정리): ${resolved} — ${error instanceof Error ? error.message : String(error)}`);
  }
}
