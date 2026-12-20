import { isRecord, safeJson, str } from '../transcript/text-utils';

/**
 * `agy usage --json` 출력 파서(읽기 전용 쿼터 표시용).
 * 구조 근거: 2026-12-11 agy 1.5.28 1회 실측 — command.data.groups[].buckets[]{id,name,window,remaining_fraction,reset_time?}.
 * 응답 텍스트(response)·대화 ID는 결과에 넣지 않는다.
 */

export const AGY_USAGE_ARGS = ['usage', '--json'] as const;

export interface AgyUsageBucket {
  readonly id: string;
  readonly name: string;
  readonly window: string;
  /** 0~1로 자른 남은 비율. */
  readonly remainingFraction: number;
  readonly resetAt: string | null;
}

export interface AgyUsageGroup {
  readonly name: string;
  readonly models: readonly string[];
  readonly buckets: readonly AgyUsageBucket[];
}

export interface AgyUsageSummary {
  readonly status: string;
  readonly groups: readonly AgyUsageGroup[];
}

const MODELS_PREFIX = /^Models within this group:\s*/i;

function parseModels(description: string | undefined): string[] {
  if (description === undefined || !MODELS_PREFIX.test(description)) return [];
  return description
    .replace(MODELS_PREFIX, '')
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m !== '');
}

function parseBucket(value: unknown): AgyUsageBucket | null {
  if (!isRecord(value)) return null;
  const id = str(value['id']);
  const fraction = value['remaining_fraction'];
  if (id === undefined || typeof fraction !== 'number' || !Number.isFinite(fraction)) return null;
  const reset = str(value['reset_time']);
  return {
    id,
    name: str(value['name']) ?? id,
    window: str(value['window']) ?? '',
    remainingFraction: Math.min(1, Math.max(0, fraction)),
    resetAt: reset !== undefined && !Number.isNaN(Date.parse(reset)) ? reset : null,
  };
}

export function parseAgyUsage(jsonText: string): AgyUsageSummary | null {
  try {
    // 일부 Windows 셸 출력은 UTF-8 BOM을 앞에 붙인다.
    const root = safeJson(typeof jsonText === 'string' && jsonText.charCodeAt(0) === 0xFEFF ? jsonText.slice(1) : jsonText);
    if (!isRecord(root)) return null;
    const command = root['command'];
    if (!isRecord(command) || command['name'] !== 'usage' || !isRecord(command['data'])) return null;
    const groups = command['data']['groups'];
    if (!Array.isArray(groups)) return null;

    const parsedGroups: AgyUsageGroup[] = [];
    for (const group of groups) {
      if (!isRecord(group)) continue;
      const buckets = Array.isArray(group['buckets']) ? group['buckets'].map(parseBucket).filter((b): b is AgyUsageBucket => b !== null) : [];
      parsedGroups.push({ name: str(group['name']) ?? '', models: parseModels(str(group['description'])), buckets });
    }
    return { status: str(root['status']) ?? '', groups: parsedGroups };
  } catch {
    return null;
  }
}
