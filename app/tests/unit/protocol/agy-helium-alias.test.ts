/**
 * TASK-356 · REQ-3: `agy` `gemini-helium` 모델 ID 별칭 정규화 단위 테스트.
 * 실측 `agy models`에서 Helium만 `-4-`가 없는 `gemini-helium-{low,medium,high,xhigh}`이므로
 * 레거시 별칭 `gemini-4-helium`을 `gemini-helium`으로 정규화하고 타 모델은 그대로 둔다.
 */
import { describe, expect, it } from 'vitest';
import { agyModelId } from '../../../src/main/protocol/drivers/agy-acp';

describe('TASK-356 REQ-3 — agyModelId gemini-helium 정규화', () => {
  it('레거시 별칭 gemini-4-helium을 공식 ID gemini-helium으로 정규화한다', () => {
    expect(agyModelId({ model: 'gemini-4-helium', effort: 'low' })).toBe('gemini-helium-low');
    expect(agyModelId({ model: 'gemini-4-helium', effort: 'medium' })).toBe('gemini-helium-medium');
    expect(agyModelId({ model: 'gemini-4-helium', effort: 'high' })).toBe('gemini-helium-high');
    expect(agyModelId({ model: 'gemini-4-helium', effort: 'xhigh' })).toBe('gemini-helium-xhigh');
    expect(agyModelId({ model: 'gemini-4-helium', effort: null })).toBe('gemini-helium');
  });

  it('공식 ID gemini-helium은 그대로 유지한다', () => {
    expect(agyModelId({ model: 'gemini-helium', effort: 'medium' })).toBe('gemini-helium-medium');
    expect(agyModelId({ model: 'gemini-helium', effort: null })).toBe('gemini-helium');
  });

  it('다른 gemini-4-{neon,carbon,hydrogen} 모델 ID는 변경하지 않는다', () => {
    expect(agyModelId({ model: 'gemini-4-neon', effort: 'high' })).toBe('gemini-4-neon-high');
    expect(agyModelId({ model: 'gemini-4-carbon', effort: 'medium' })).toBe('gemini-4-carbon-medium');
    expect(agyModelId({ model: 'gemini-4-hydrogen', effort: 'low' })).toBe('gemini-4-hydrogen-low');
    expect(agyModelId({ model: 'gemini-4-hydrogen', effort: null })).toBe('gemini-4-hydrogen');
  });
});
