/**
 * TASK-118 REQ-1: 일회용 확인 코드(영문 대문자+숫자 6자, `0 O 1 I` 제외) 생성·검증.
 * 난수원·시계·솔트는 주입한다. 코드 값은 반환값 한 곳(발급 결과)에만 나타나야 하고 로그·오류·객체 속에는 남지 않는다.
 */
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

const timingSafeEqual = vi.hoisted(() => vi.fn<(a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => boolean>());
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  timingSafeEqual.mockImplementation((a, b) => actual.timingSafeEqual(a, b));
  return { ...actual, timingSafeEqual };
});

import { CODE_ALPHABET, CODE_LENGTH, CODE_MAX_WRONG, CODE_VALID_MS, createChallengeStore, generateCode } from '../../../src/main/remote-approval/challenge';

const T0 = 1_800_000_000_000;

function store(over: { now?: () => number; randomInt?: (max: number) => number } = {}) {
  const clock = { now: T0 };
  const instance = createChallengeStore({ now: over.now ?? (() => clock.now), ...(over.randomInt === undefined ? {} : { randomInt: over.randomInt }) });
  return { clock, instance };
}

describe('REQ-1 코드 규칙', () => {
  it('문자 집합은 영문 대문자+숫자 32자이고 헷갈리는 0·O·1·I가 없다', () => {
    expect(CODE_ALPHABET).toHaveLength(32);
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    expect(CODE_ALPHABET).toMatch(/^[A-Z0-9]+$/);
    for (const banned of ['0', 'O', '1', 'I']) expect(CODE_ALPHABET).not.toContain(banned);
    expect(CODE_LENGTH).toBe(6);
  });

  it('난수원을 주입해 자리마다 알파벳 크기(32) 범위의 난수로 만든다', () => {
    const asked: number[] = [];
    const picks = [0, 31, 5, 17, 9, 24];
    const code = generateCode((max) => { asked.push(max); return picks.shift() ?? 0; });
    expect(asked).toEqual([32, 32, 32, 32, 32, 32]);
    expect(code).toBe([0, 31, 5, 17, 9, 24].map((index) => CODE_ALPHABET[index]).join(''));
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  });

  it('범위를 벗어난 난수는 거부한다(편향·오류 방지)', () => {
    expect(() => generateCode(() => 32)).toThrow();
    expect(() => generateCode(() => -1)).toThrow();
    expect(() => generateCode(() => 1.5)).toThrow();
  });

  it('기본 난수원(crypto.randomInt)으로 만든 코드 5,000개가 모두 규칙을 지키고 서로 거의 겹치지 않는다', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5_000; i += 1) {
      const code = generateCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(4_990);
  });

  it('발급 결과는 코드·만료 시각(5분)·남은 시도(3)만 담는다', () => {
    const { instance } = store();
    const issued = instance.issue('card-1');
    expect(issued).not.toBeNull();
    expect(issued!.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(issued!.expiresAt).toBe(T0 + CODE_VALID_MS);
    expect(CODE_VALID_MS).toBe(5 * 60_000);
    expect(issued!.attemptsLeft).toBe(CODE_MAX_WRONG);
    expect(CODE_MAX_WRONG).toBe(3);
    expect(Object.keys(issued!).sort()).toEqual(['attemptsLeft', 'code', 'expiresAt']);
  });
});

describe('REQ-1 검증·일회용·만료·시도 제한', () => {
  it('맞는 코드는 한 번만 통과하고 재사용은 거부한다', () => {
    const { instance } = store();
    const { code } = instance.issue('card-1')!;
    expect(instance.verify('card-1', code).result).toBe('ok');
    expect(instance.verify('card-1', code).result).toBe('used');
  });

  it('소문자·앞뒤 공백 입력도 같은 코드로 본다', () => {
    const { instance } = store();
    const { code } = instance.issue('card-1')!;
    expect(instance.verify('card-1', `  ${code.toLowerCase()} \n`).result).toBe('ok');
  });

  it('틀린 입력 3회면 그 카드는 잠기고, 그 뒤에는 맞는 코드도 거부한다', () => {
    const { instance } = store();
    const { code } = instance.issue('card-1')!;
    const wrong = code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    expect(instance.verify('card-1', wrong)).toEqual({ result: 'wrong', attemptsLeft: 2 });
    expect(instance.verify('card-1', wrong)).toEqual({ result: 'wrong', attemptsLeft: 1 });
    expect(instance.verify('card-1', wrong)).toEqual({ result: 'locked', attemptsLeft: 0 });
    expect(instance.verify('card-1', code)).toEqual({ result: 'locked', attemptsLeft: 0 });
    expect(instance.issue('card-1')).toBeNull();
  });

  it('길이가 다르거나 이상한 글자는 틀린 입력으로 세고 비교는 같은 길이 값으로 한다', () => {
    const { instance } = store();
    instance.issue('card-1');
    for (const input of ['', 'AB', 'A'.repeat(7), 'A'.repeat(10_000), '0O1I00', '가나다라마바', 'ABC DE', 'ABCDE\u0000']) {
      const outcome = instance.verify('card-1', input);
      expect(['wrong', 'locked']).toContain(outcome.result);
    }
  });

  it('다시 발급하면 이전 코드는 무효이고, 틀린 횟수는 이어진다(재발급으로 시도 횟수를 되살릴 수 없다)', () => {
    const { instance } = store();
    const first = instance.issue('card-1')!;
    expect(instance.verify('card-1', first.code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA').attemptsLeft).toBe(2);
    const second = instance.issue('card-1')!;
    expect(second.code).not.toBe(first.code);
    expect(second.attemptsLeft).toBe(2);
    expect(instance.verify('card-1', first.code)).toEqual({ result: 'wrong', attemptsLeft: 1 }); // 이전 코드는 무효(틀린 입력으로 센다)
    expect(instance.verify('card-1', first.code)).toEqual({ result: 'locked', attemptsLeft: 0 }); // 재발급을 끼워도 합쳐서 3번 틀리면 잠긴다
    expect(instance.verify('card-1', second.code)).toEqual({ result: 'locked', attemptsLeft: 0 });
  });

  it('유효 5분이 지나면 거부하고(틀린 입력으로 세지 않는다) 새 코드를 받을 수 있다', () => {
    const { instance, clock } = store();
    const issued = instance.issue('card-1')!;
    clock.now = T0 + CODE_VALID_MS - 1;
    expect(instance.verify('card-1', issued.code).result).toBe('ok');
    const late = instance.issue('card-3')!;
    clock.now += CODE_VALID_MS;
    expect(instance.verify('card-3', late.code)).toEqual({ result: 'expired', attemptsLeft: 3 });
    const renewed = instance.issue('card-3')!;
    expect(instance.verify('card-3', renewed.code).result).toBe('ok');
  });

  it('발급하지 않은 카드·폐기한 카드는 none이다', () => {
    const { instance } = store();
    expect(instance.verify('nothing', 'ABCDEF').result).toBe('none');
    const { code } = instance.issue('card-1')!;
    instance.revoke('card-1');
    expect(instance.verify('card-1', code).result).toBe('none');
  });

  it('카드마다 독립이고 한 카드의 오입력이 다른 카드에 영향을 주지 않는다', () => {
    const { instance } = store();
    const a = instance.issue('a')!;
    const b = instance.issue('b')!;
    for (let i = 0; i < 3; i += 1) instance.verify('a', a.code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA');
    expect(instance.verify('a', a.code).result).toBe('locked');
    expect(instance.verify('b', b.code).result).toBe('ok');
  });

  it('동시에 열린 카드 수에 상한이 있어 메모리가 끝없이 늘지 않는다(오래된 카드부터 버린다)', () => {
    const { instance } = store();
    const first = instance.issue('card-0')!;
    for (let i = 1; i <= 300; i += 1) instance.issue(`card-${i}`);
    expect(instance.size()).toBeLessThanOrEqual(256);
    expect(instance.verify('card-0', first.code).result).toBe('none');
  });
});

describe('REQ-1 비교는 상수 시간, 코드 값은 어디에도 남지 않는다', () => {
  it('맞는 입력·틀린 입력·잘못된 길이 모두 같은 길이의 값끼리 timingSafeEqual로 비교한다', () => {
    const { instance } = store();
    const { code } = instance.issue('card-1')!;
    timingSafeEqual.mockClear();
    instance.verify('card-1', code);
    instance.issue('card-2');
    instance.verify('card-2', 'AAAAAA');
    instance.issue('card-3');
    instance.verify('card-3', 'A'.repeat(500));
    expect(timingSafeEqual).toHaveBeenCalledTimes(3);
    for (const [left, right] of timingSafeEqual.mock.calls) {
      expect((left as Uint8Array).byteLength).toBe((right as Uint8Array).byteLength);
      expect((left as Uint8Array).byteLength).toBe(32);
    }
  });

  it('입력의 대문자 변환은 영문·숫자에만 적용된다(유니코드 대소문자 변환으로 다른 글자가 같아지지 않는다)', () => {
    const { instance } = store({ randomInt: () => 16 }); // 알파벳 16번째 = 'S' → 코드 SSSSSS
    const { code } = instance.issue('card-1')!;
    expect(code).toBe('SSSSSS');
    expect(instance.verify('card-1', 'ſſſſſſ')).toEqual({ result: 'wrong', attemptsLeft: 2 }); // 'ſ'.toUpperCase() === 'S'
    expect(instance.verify('card-1', 'ssssss').result).toBe('ok');
  });

  it('저장소 객체 표면(검사 출력·JSON·열거)에 코드가 없다(해시만 보관)', () => {
    const { instance } = store();
    const { code } = instance.issue('card-1')!;
    expect(inspect(instance, { showHidden: true, depth: 6 })).not.toContain(code);
    expect(JSON.stringify(instance)).not.toContain(code);
    expect(JSON.stringify(Object.entries(instance))).not.toContain(code);
    expect(JSON.stringify(instance.verify('card-1', 'ZZZZZZ'))).not.toContain(code);
  });

  it('로그·오류에 코드를 쓰지 않는다(console 호출 0건, 예외 메시지에도 없음)', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    try {
      const { instance } = store();
      const { code } = instance.issue('card-1')!;
      instance.verify('card-1', 'ZZZZZZ');
      instance.verify('card-1', code);
      instance.verify('card-1', code);
      let message = '';
      try { generateCode(() => 99); } catch (error) { message = String(error); }
      expect(message).not.toMatch(/[A-HJ-NP-Z2-9]{6}/);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
