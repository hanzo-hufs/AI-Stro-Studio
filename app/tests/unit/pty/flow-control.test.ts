import { describe, expect, it } from 'vitest';
import { FlowControl, OutputRingBuffer } from '../../../src/main/pty/flow-control';

const bytes = (n: number) => new Uint8Array(n);

describe('출력 링버퍼', () => {
  it('바이트 상한을 넘으면 오래된 청크부터 버리되 최신 청크는 남긴다', () => {
    const r = new OutputRingBuffer(10);
    r.push(1, bytes(4));
    r.push(2, bytes(4));
    r.push(3, bytes(4));
    expect(r.since(0).map((c) => c.seq)).toEqual([2, 3]);
    expect(r.byteLength).toBe(8);
    r.push(4, bytes(50));
    expect(r.since(0).map((c) => c.seq)).toEqual([4]);
  });

  it('since(seq)는 그 이후 청크만 준다(재접속 재생용)', () => {
    const r = new OutputRingBuffer(100);
    r.push(1, bytes(1));
    r.push(2, bytes(1));
    expect(r.since(1).map((c) => c.seq)).toEqual([2]);
  });
});

describe('ACK 흐름 제어', () => {
  it('미확인 바이트가 상한을 넘으면 pause, 하한 이하로 ACK되면 resume 신호', () => {
    const f = new FlowControl(10, 4);
    expect(f.sent(1, 6)).toBe(false);
    expect(f.sent(2, 6)).toBe(true);
    expect(f.pendingBytes).toBe(12);
    expect(f.ack(1)).toBe(false);
    expect(f.pendingBytes).toBe(6);
    expect(f.ack(2)).toBe(true);
    expect(f.pendingBytes).toBe(0);
  });

  it('보낸 적 없는 큰 seq ACK는 전부 확인 처리, 오래된 seq ACK는 무시', () => {
    const f = new FlowControl(10, 4);
    f.sent(1, 5);
    f.sent(2, 5);
    f.ack(0);
    expect(f.pendingBytes).toBe(10);
    f.ack(99);
    expect(f.pendingBytes).toBe(0);
  });
});
