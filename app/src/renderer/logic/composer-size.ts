export const COMPOSER_MIN_HEIGHT = 38;
export const COMPOSER_MAX_HEIGHT = 160;
export const COMPOSER_LINE_HEIGHT = 20;

export function composerHeightForLineCount(lineCount: number): number {
  const safe = Number.isFinite(lineCount) ? Math.max(1, Math.floor(lineCount)) : 1;
  return Math.min(COMPOSER_MAX_HEIGHT, COMPOSER_MIN_HEIGHT + Math.max(0, safe - 1) * COMPOSER_LINE_HEIGHT);
}
