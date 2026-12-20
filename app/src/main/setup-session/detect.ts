/**
 * REQ-1: 기존 폴더를 열 때 `_ai_hub/00_plan/ROSTER.md` 유무로 Set-UP 진입을 가른다 (`Q-273:1`).
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';

export const SETUP_ROSTER_RELATIVE = path.join('_ai_hub', '00_plan', 'ROSTER.md');

export async function needsSetupSession(dirPath: string): Promise<boolean> {
  if (typeof dirPath !== 'string' || dirPath.trim() === '') return true;
  const roster = path.resolve(dirPath, SETUP_ROSTER_RELATIVE);
  try {
    const info = await stat(roster);
    return !info.isFile();
  } catch {
    return true;
  }
}
