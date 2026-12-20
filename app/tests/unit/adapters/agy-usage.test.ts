import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGY_USAGE_ARGS, parseAgyUsage } from '../../../src/main/adapters/agy-usage';

// 구조는 2026-12-11 `agy usage --json`(agy 1.5.28) 1회 실측, 값은 합성.
const sample = readFileSync(new URL('./fixtures/agy-usage.sample.json', import.meta.url), 'utf8');

describe('agy usage 파서(읽기 전용 쿼터 표시)', () => {
  it('JSON 출력 인자는 usage --json이다', () => {
    expect(AGY_USAGE_ARGS).toEqual(['usage', '--json']);
  });

  it('그룹·모델 목록·버킷(남은 비율, 초기화 시각)을 뽑는다', () => {
    expect(parseAgyUsage(sample)).toEqual({
      status: 'SUCCESS',
      groups: [
        {
          name: 'Gemini Models',
          models: ['Model A', 'Model B'],
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.75, resetAt: '2026-12-17T00:00:00Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.5, resetAt: '2026-12-11T05:00:00Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          models: ['Model C'],
          buckets: [{ id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 1, resetAt: null }],
        },
      ],
    });
  });

  it('응답 텍스트·대화 ID는 결과에 넣지 않는다', () => {
    expect(JSON.stringify(parseAgyUsage(sample))).not.toContain('합성 픽스처');
  });

  it('남은 비율은 0~1로 자르고 잘못된 시각은 null', () => {
    const doc = JSON.parse(sample) as { command: { data: { groups: { buckets: Record<string, unknown>[] }[] } } };
    const bucket = doc.command.data.groups[0]?.buckets[0];
    if (!bucket) throw new Error('fixture');
    bucket['remaining_fraction'] = 1.7;
    bucket['reset_time'] = 'not-a-date';
    const parsed = parseAgyUsage(JSON.stringify(doc));
    expect(parsed?.groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 1, resetAt: null });
  });

  it('형식이 다르거나 깨진 입력은 null(예외 없음)', () => {
    expect(parseAgyUsage('not json')).toBeNull();
    expect(parseAgyUsage('{}')).toBeNull();
    expect(parseAgyUsage(JSON.stringify({ command: { name: 'other', data: { groups: [] } } }))).toBeNull();
    expect(parseAgyUsage(JSON.stringify({ command: { name: 'usage', data: { groups: 'x' } } }))).toBeNull();
  });
});
