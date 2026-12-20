import { describe, expect, it } from 'vitest';
import { CHAT_LIMITS } from '../../../../contracts/protocol-engine';
import {
  ELLIPSIS,
  limitApprovalDetail,
  limitDiff,
  limitToolInput,
  limitToolOutput,
  redactEmails,
  stringifyForDisplay,
  stripAccountFields,
  truncateChars,
} from '../../../../src/main/protocol/core/truncate';

describe('문자 상한 절단', () => {
  it('상한 이하면 그대로 둔다', () => {
    expect(truncateChars('가나다', 3)).toBe('가나다');
    expect(truncateChars('', 5)).toBe('');
  });

  it('상한을 넘으면 자르고 끝에 …를 붙이며 전체 길이는 상한을 넘지 않는다', () => {
    const out = truncateChars('0123456789', 5);
    expect(out).toBe(`0123${ELLIPSIS}`);
    expect(out.length).toBe(5);
  });

  it('서로게이트 쌍의 가운데를 자르지 않는다', () => {
    const out = truncateChars('ab🙂cd', 4);
    expect(out).toBe(`ab${ELLIPSIS}`);
    expect(out).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(out).not.toMatch(/[\uD800-\uDBFF]…$/);
  });

  it('상한이 0 이하면 빈 문자열이다', () => {
    expect(truncateChars('abc', 0)).toBe('');
    expect(truncateChars('abc', -1)).toBe('');
  });

  it('C-07 CHAT_LIMITS를 필드별 상한으로 쓴다', () => {
    const long = 'x'.repeat(CHAT_LIMITS.diffChars + 10);
    expect(limitToolInput(long).length).toBe(CHAT_LIMITS.toolInputChars);
    expect(limitToolOutput(long).length).toBe(CHAT_LIMITS.toolOutputChars);
    expect(limitApprovalDetail(long).length).toBe(CHAT_LIMITS.approvalDetailChars);
    expect(limitDiff(long).length).toBe(CHAT_LIMITS.diffChars);
    expect(limitToolInput(long).endsWith(ELLIPSIS)).toBe(true);
    expect(limitToolInput('short')).toBe('short');
  });
});

describe('표시용 문자열 만들기', () => {
  it('문자열은 그대로, 객체는 JSON으로, 없으면 빈 문자열로 만든다', () => {
    expect(stringifyForDisplay('text')).toBe('text');
    expect(stringifyForDisplay({ file_path: 'a.txt', content: '가' })).toBe('{"file_path":"a.txt","content":"가"}');
    expect(stringifyForDisplay(null)).toBe('');
    expect(stringifyForDisplay(undefined)).toBe('');
    expect(stringifyForDisplay(12)).toBe('12');
  });

  it('순환 참조가 있어도 예외를 던지지 않는다', () => {
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    expect(() => stringifyForDisplay(loop)).not.toThrow();
  });
});

describe('계정 정보 제거', () => {
  it('문장 속 이메일 주소를 가린다', () => {
    const out = redactEmails('Logged in as Some.User+tag@example-mail.co.kr (org: Acme)');
    expect(out).not.toContain('@');
    expect(out).not.toContain('Some.User');
    expect(out).toContain('Logged in as');
  });

  it('이메일이 없으면 그대로 둔다', () => {
    expect(redactEmails('npm install @scope/pkg')).toBe('npm install @scope/pkg');
    expect(redactEmails('')).toBe('');
  });

  it('계정·조직 식별 키를 깊은 곳까지 지운다', () => {
    const input = {
      claude_code_version: '2.1.332',
      account: { email: 'a@b.co', organization: 'Acme', subscriptionType: 'max' },
      models: [{ value: 'sonnet', displayName: 'Sonnet' }],
      nested: { accountUuid: 'u-1', organizationUuid: 'o-1', emailAddress: 'a@b.co', keep: 1, list: [{ user_id: 'x', keep: 2 }] },
      installationId: 'i-1',
    };
    const out = stripAccountFields(input);
    expect(JSON.stringify(out)).not.toContain('a@b.co');
    expect(JSON.stringify(out)).not.toContain('Acme');
    expect(JSON.stringify(out)).not.toContain('u-1');
    expect(JSON.stringify(out)).not.toContain('o-1');
    expect(JSON.stringify(out)).not.toContain('i-1');
    expect(out).toEqual({
      claude_code_version: '2.1.332',
      models: [{ value: 'sonnet', displayName: 'Sonnet' }],
      nested: { keep: 1, list: [{ keep: 2 }] },
    });
  });

  it('원본을 바꾸지 않는다', () => {
    const input = { account: { email: 'a@b.co' }, keep: true };
    stripAccountFields(input);
    expect(input).toEqual({ account: { email: 'a@b.co' }, keep: true });
  });

  it('남은 문자열 값 속 이메일도 가린다', () => {
    const out = stripAccountFields({ message: 'contact a@b.co now' });
    expect(JSON.stringify(out)).not.toContain('a@b.co');
  });
});
