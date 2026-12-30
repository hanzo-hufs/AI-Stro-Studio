import { describe, expect, it, vi } from 'vitest';
import { createUnifiedConfirmBroker, extractUserChoiceBlock } from '../../../src/main/remote-approval';
const owner = 'owner';
const settings = { enabled: true, allowedUserIds: [owner], autoRejectMinutes: 30, secondFactor: 'totp' } as const;

const block = { title: 'Q-17 새 UI?', summary: '짧은 설명', options: Array.from({ length: 6 }, (_, i) => ({
  id: String(i), label: '선택 ' + (i + 1), value: 'Q-17: 원래 값 ' + (i + 1),
})) };
const marker = (value: unknown) => '<!-- USER-CHOICE: ' + JSON.stringify(value) + ' -->';

describe('Head USER-CHOICE 마커', () => {
  it('코드 펜스 밖의 단독 유효 블록만 읽는다', () => {
    const hidden = '~~~text\n' + marker(block) + '\n' + '\x60\x60\x60\n' + marker(block) + '\n~~~';
    expect(extractUserChoiceBlock(hidden)).toBeNull();
    expect(extractUserChoiceBlock(hidden + '\n' + marker(block))).toEqual(block);
    expect(extractUserChoiceBlock('본문 ' + marker(block))).toBeNull();
  });

  it('중복 ID, 빈 선택지, 비정상 요약과 악성 마커를 거부하고 BiDi를 정화한다', () => {
    expect(extractUserChoiceBlock(marker({ ...block, options: [block.options[0], block.options[0]] }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, options: [] }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, summary: { unsafe: true } }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, title: 'x-->y' }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, title: 'Q-17 \u202E표시' }))?.title).toBe('Q-17 �표시');
  });
});

it('브로커는 만료, OTP 5회 잠금, 앱 선처리 뒤 같은 키를 다시 열지 않는다', async () => {
  const now = { value: 1 };
  const close = vi.fn();
  const broker = createUnifiedConfirmBroker({
    settings: () => settings, now: () => now.value, schedule: () => () => undefined,
    verifyTotp: () => 'wrong', onClose: close,
  });
  const submit = vi.fn(async () => true);
  const gate = { kind: 'gate', key: 'g', ruleId: 'G-19', summary: '', submit } as const;
  expect(broker.open(gate)).toBe('totp');
  for (let i = 0; i < 4; i++) expect(await broker.decide('g', owner, { action: 'allow' }, '000000')).toBe('wrong-code');
  expect(await broker.decide('g', owner, { action: 'allow' }, '000000')).toBe('locked');
  expect(broker.open(gate)).toBeNull();
  const expiring = { ...gate, key: 'e', expiresInMs: 10 };
  expect(broker.open(expiring)).toBe('totp');
  now.value += 11;
  expect(await broker.decide('e', owner, { action: 'deny' })).toBe('closed');
  expect(close).toHaveBeenCalledWith('e', 'expired');
  expect(submit).not.toHaveBeenCalled();
});
