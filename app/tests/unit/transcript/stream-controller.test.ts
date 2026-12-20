import { describe, expect, it } from 'vitest';
import type { ReadableLevel, ReadableTurnEvent } from '../../../contracts/cli-adapter';
import { createL1Parser, ReadableStreamController, toAuditEntry } from '../../../src/main/transcript/index';

const T = '2026-12-11T00:00:00.000Z';

function collect(opts: Partial<ConstructorParameters<typeof ReadableStreamController>[0]> = {}) {
  const events: { event: ReadableTurnEvent; level: ReadableLevel }[] = [];
  const changes: { from: ReadableLevel; to: ReadableLevel; reason: string }[] = [];
  const c = new ReadableStreamController({
    bodyLevel: 'L1',
    l1Parser: createL1Parser('claude'),
    emit: (event, level) => events.push({ event, level }),
    onLevelChange: (from, to, reason) => changes.push({ from, to, reason }),
    ...opts,
  });
  return { c, events, changes };
}

const userLine = (text: string): string => JSON.stringify({ type: 'user', timestamp: T, message: { content: text } });
const modelLine = (model: string): string =>
  JSON.stringify({ type: 'assistant', timestamp: T, message: { model, content: [{ type: 'text', text: 'x' }] } });

describe('createL1Parser', () => {
  it('claude·codex는 L1 파서가 있고 agy는 없다(L2)', () => {
    expect(createL1Parser('claude')).toBeTypeOf('function');
    expect(createL1Parser('codex')).toBeTypeOf('function');
    expect(createL1Parser('agy')).toBeNull();
  });
});

describe('ReadableStreamController', () => {
  it('L1 줄을 파싱해 L1 수준으로 방출하고 PTY 출력은 무시한다', () => {
    const { c, events } = collect();
    c.ingestL1Lines([userLine('질문')]);
    c.ingestPty('화면 출력\n');
    c.flushPty(T);
    expect(c.level).toBe('L1');
    expect(events).toEqual([{ event: { type: 'user', text: '질문', at: T }, level: 'L1' }]);
  });

  it('같은 모델·effort의 modelObserved는 한 번만 방출한다', () => {
    const { c, events } = collect();
    c.ingestL1Lines([modelLine('m1'), modelLine('m1'), modelLine('m2')]);
    expect(events.filter((e) => e.event.type === 'modelObserved').map((e) => (e.event as { model: string }).model)).toEqual(['m1', 'm2']);
  });

  it('연속 malformed가 임계치에 이르면 L2로 폴백하고 이후 PTY 출력을 L2로 방출한다', () => {
    const { c, events, changes } = collect({ malformedThreshold: 3 });
    c.ingestL1Lines(['{bad', '{bad']);
    expect(c.level).toBe('L1');
    c.ingestL1Lines(['{bad']);
    expect(c.level).toBe('L2');
    expect(changes).toEqual([{ from: 'L1', to: 'L2', reason: 'l1-malformed' }]);
    c.ingestL1Lines([userLine('무시됨')]);
    c.ingestPty('화면 줄\n');
    c.flushPty(T);
    expect(events).toEqual([{ event: { type: 'assistant', markdown: '화면 줄', at: T }, level: 'L2' }]);
  });

  it('정상 줄이 끼면 malformed 연속 카운트를 리셋한다', () => {
    const { c } = collect({ malformedThreshold: 2 });
    c.ingestL1Lines(['{bad', userLine('ok'), '{bad']);
    expect(c.level).toBe('L1');
  });

  it('파서가 예외를 던져도 malformed로 세고 전파하지 않는다', () => {
    const { c } = collect({
      malformedThreshold: 1,
      l1Parser: () => {
        throw new Error('boom');
      },
    });
    expect(() => c.ingestL1Lines(['x'])).not.toThrow();
    expect(c.level).toBe('L2');
  });

  it('L1 원천을 찾지 못하면 L2로 폴백한다', () => {
    const { c, changes } = collect();
    c.markL1Unavailable('not-found');
    expect(c.level).toBe('L2');
    expect(changes[0]?.reason).toBe('not-found');
  });

  it('agy(bodyLevel L2, L1 파서 없음)는 L2에서 시작한다', () => {
    const { c } = collect({ bodyLevel: 'L2', l1Parser: null });
    expect(c.level).toBe('L2');
  });

  it('L2 처리 오류가 임계치에 이르면 L3(원본 터미널 전용)로 폴백하고 더 방출하지 않는다', () => {
    const { c, events, changes } = collect({ bodyLevel: 'L2', l1Parser: null, l2ErrorThreshold: 1 });
    c.ingestPty(undefined as unknown as string);
    expect(c.level).toBe('L3');
    expect(changes.at(-1)).toEqual({ from: 'L2', to: 'L3', reason: 'l2-error' });
    c.ingestPty('줄\n');
    c.flushPty(T);
    expect(events).toEqual([]);
  });

  it('수준은 아래로만 내려가고 다시 올라가지 않는다', () => {
    const { c } = collect();
    c.fallback('L3', 'user');
    c.fallback('L2', 'user');
    expect(c.level).toBe('L3');
  });
});

describe('toAuditEntry — 감사 로그 본문 비저장', () => {
  it('본문 필드(text·markdown·summary)를 빼고 메타데이터만 남긴다', () => {
    const samples: ReadableTurnEvent[] = [
      { type: 'user', text: '비밀 질문', at: T },
      { type: 'assistant', markdown: '비밀 답변', at: T },
      { type: 'thinking', summary: '비밀 생각', at: T },
      { type: 'tool', callId: 'c1', name: 'Bash', summary: '비밀 명령', at: T },
      { type: 'toolResult', callId: 'c1', isError: true, summary: '비밀 출력', at: T },
      { type: 'system', level: 'warning', text: '비밀 시스템', at: T },
      { type: 'turnBoundary', phase: 'end', at: T },
      { type: 'modelObserved', model: 'm', effort: 'high', at: T },
    ];
    const audit = samples.map((e) => toAuditEntry(e, 'L1'));
    expect(JSON.stringify(audit)).not.toMatch(/비밀/);
    expect(audit[3]).toEqual({ type: 'tool', level: 'L1', at: T, callId: 'c1', name: 'Bash' });
    expect(audit[4]).toEqual({ type: 'toolResult', level: 'L1', at: T, callId: 'c1', isError: true });
    expect(audit[5]).toEqual({ type: 'system', level: 'L1', at: T, systemLevel: 'warning' });
    expect(audit[7]).toEqual({ type: 'modelObserved', level: 'L1', at: T, model: 'm', effort: 'high' });
  });
});
