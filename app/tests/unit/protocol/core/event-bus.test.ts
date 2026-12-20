import { describe, expect, it } from 'vitest';
import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import { ChatEventBus, SeqCounter } from '../../../../src/main/protocol/core/event-bus';

describe('seq 발번기', () => {
  it('1부터 1씩 증가한다', () => {
    const seq = new SeqCounter();
    expect(seq.last).toBe(0);
    expect([seq.next(), seq.next(), seq.next()]).toEqual([1, 2, 3]);
    expect(seq.last).toBe(3);
  });

  it('시작 값을 정할 수 있고 1 미만은 거부한다', () => {
    expect(new SeqCounter(10).next()).toBe(10);
    expect(() => new SeqCounter(0)).toThrow();
    expect(() => new SeqCounter(1.5)).toThrow();
  });
});

describe('세션 이벤트 버스', () => {
  const fixedNow = () => new Date('2026-12-14T04:00:00.000Z');

  it('sessionId·seq·at을 붙여 내보내고 seq는 세션 안에서 단조 증가한다', () => {
    const bus = new ChatEventBus({ sessionId: 'S1', now: fixedNow });
    const seen: NormalizedChatEvent[] = [];
    bus.on((event) => seen.push(event));
    const first = bus.emit({ type: 'turn.started', turnId: 't1', origin: 'user' });
    const second = bus.emit({ type: 'text.delta', turnId: 't1', messageId: 'm1', delta: '안녕' });
    expect(first).toEqual({ type: 'turn.started', turnId: 't1', origin: 'user', sessionId: 'S1', seq: 1, at: '2026-12-14T04:00:00.000Z' });
    expect(second.seq).toBe(2);
    expect(seen).toEqual([first, second]);
    expect(bus.lastSeq).toBe(2);
  });

  it('버스마다 seq가 따로 센다', () => {
    const a = new ChatEventBus({ sessionId: 'A', now: fixedNow });
    const b = new ChatEventBus({ sessionId: 'B', now: fixedNow });
    a.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    expect(b.emit({ type: 'turn.started', turnId: 't', origin: 'user' }).seq).toBe(1);
  });

  it('구독 해지 함수는 그 청취자만 끊는다', () => {
    const bus = new ChatEventBus({ sessionId: 'S1', now: fixedNow });
    const a: number[] = [];
    const b: number[] = [];
    const offA = bus.on((event) => a.push(event.seq));
    bus.on((event) => b.push(event.seq));
    bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    offA();
    offA();
    bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    expect(a).toEqual([1]);
    expect(b).toEqual([1, 2]);
  });

  it('한 청취자가 예외를 던져도 다른 청취자는 받고 seq도 이어진다', () => {
    const errors: unknown[] = [];
    const bus = new ChatEventBus({ sessionId: 'S1', now: fixedNow, onListenerError: (error) => errors.push(error) });
    const got: number[] = [];
    bus.on(() => {
      throw new Error('listener failed');
    });
    bus.on((event) => got.push(event.seq));
    expect(() => bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' })).not.toThrow();
    bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    expect(got).toEqual([1, 2]);
    expect(errors).toHaveLength(2);
  });

  it('내보낸 이벤트 객체는 얼려 있어 청취자가 바꿀 수 없다', () => {
    const bus = new ChatEventBus({ sessionId: 'S1', now: fixedNow });
    const event = bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    expect(Object.isFrozen(event)).toBe(true);
  });

  it('청취 중에 구독을 바꿔도 그 회차의 전달은 흔들리지 않는다', () => {
    const bus = new ChatEventBus({ sessionId: 'S1', now: fixedNow });
    const got: string[] = [];
    const off = bus.on(() => {
      got.push('a');
      off();
      bus.on(() => got.push('late'));
    });
    bus.on(() => got.push('b'));
    bus.emit({ type: 'turn.started', turnId: 't', origin: 'user' });
    expect(got).toEqual(['a', 'b']);
  });
});
