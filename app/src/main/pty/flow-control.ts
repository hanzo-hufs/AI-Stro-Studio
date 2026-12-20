/** 재접속·렌더러 재생용 출력 링버퍼(바이트 상한). 최신 청크 하나는 상한을 넘어도 남긴다. */
export interface OutputChunk {
  readonly seq: number;
  readonly chunk: Uint8Array;
}

export class OutputRingBuffer {
  private chunks: OutputChunk[] = [];
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  get byteLength(): number {
    return this.bytes;
  }

  push(seq: number, chunk: Uint8Array): void {
    this.chunks.push({ seq, chunk });
    this.bytes += chunk.byteLength;
    while (this.bytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      if (dropped) this.bytes -= dropped.chunk.byteLength;
    }
  }

  /** seq보다 뒤의 청크들. */
  since(seq: number): OutputChunk[] {
    return this.chunks.filter((c) => c.seq > seq);
  }
}

/**
 * C-02 `session:ack` seq 기반 백프레셔.
 * 렌더러가 확인하지 않은 바이트가 highWater를 넘으면 PTY를 pause, lowWater 이하로 내려가면 resume.
 */
export class FlowControl {
  private queue: { seq: number; bytes: number }[] = [];
  private pending = 0;
  private isPaused = false;

  constructor(
    private readonly highWater: number,
    private readonly lowWater: number,
  ) {}

  get pendingBytes(): number {
    return this.pending;
  }

  get paused(): boolean {
    return this.isPaused;
  }

  /** 보낸 청크를 기록한다. 이번 호출로 pause가 필요해지면 true. */
  sent(seq: number, bytes: number): boolean {
    this.queue.push({ seq, bytes });
    this.pending += bytes;
    if (!this.isPaused && this.pending > this.highWater) {
      this.isPaused = true;
      return true;
    }
    return false;
  }

  /** seq 이하를 확인 처리한다. 이번 호출로 resume이 필요해지면 true. */
  ack(seq: number): boolean {
    while (this.queue.length > 0 && (this.queue[0]?.seq ?? Infinity) <= seq) {
      const head = this.queue.shift();
      if (head) this.pending -= head.bytes;
    }
    if (this.isPaused && this.pending <= this.lowWater) {
      this.isPaused = false;
      return true;
    }
    return false;
  }
}
