import { open, stat } from 'node:fs/promises';

/** 쓰는 중인 마지막 부분 줄을 보류하는 줄 분리기. CRLF의 CR은 지운다. */
export class LineSplitter {
  private partial = '';
  /** 상한을 넘은 줄의 나머지를 다음 개행까지 버리는 중. */
  private discarding = false;

  /** @param maxPartialChars 개행 없는 부분 줄 상한(넘으면 그 줄 전체를 버린다). */
  constructor(private readonly maxPartialChars = 4 * 1024 * 1024) {}

  push(text: string): string[] {
    let input = text;
    if (this.discarding) {
      const nl = input.indexOf('\n');
      if (nl < 0) return [];
      input = input.slice(nl + 1);
      this.discarding = false;
    }
    const parts = (this.partial + input).split('\n');
    this.partial = parts.pop() ?? '';
    if (this.partial.length > this.maxPartialChars) {
      this.partial = '';
      this.discarding = true;
    }
    return parts.map((p) => (p.endsWith('\r') ? p.slice(0, -1) : p));
  }

  get pending(): string {
    return this.partial;
  }

  reset(): void {
    this.partial = '';
    this.discarding = false;
  }
}

/** tail 대상 파일 접근(테스트에서 메모리 구현으로 바꿔 끼운다). */
export interface TailFs {
  /** 파일 크기(바이트). 없으면 null. */
  size(path: string): Promise<number | null>;
  read(path: string, start: number, length: number): Promise<Uint8Array>;
}

const TAIL_RETRY_MS = [20, 60] as const;
const TAIL_RETRY_CODES = new Set(['EBUSY', 'EPERM']);

function waitTailRetry(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export const nodeTailFs: TailFs = {
  async size(path) {
    try {
      return (await stat(path)).size;
    } catch {
      return null;
    }
  },
  async read(path, start, length) {
    let lastError: unknown;
    for (let attempt = 0; attempt <= TAIL_RETRY_MS.length; attempt += 1) {
      let handle;
      try {
        handle = await open(path, 'r');
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, start);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') return new Uint8Array(0);
        lastError = error;
        if (typeof code !== 'string' || !TAIL_RETRY_CODES.has(code) || attempt === TAIL_RETRY_MS.length) {
          throw error;
        }
        await waitTailRetry(TAIL_RETRY_MS[attempt]!);
      } finally {
        await handle?.close().catch(() => undefined);
      }
    }
    throw lastError;
  },
};

export interface TailPoll {
  readonly lines: readonly string[];
  /** 파일이 줄어들어(교체·잘림) 처음부터 다시 읽었는지. */
  readonly truncated: boolean;
  readonly missing: boolean;
}

export interface JsonlTailOptions {
  /** true면 init() 시점의 파일 끝부터 읽는다(기존 기록 재생 생략). */
  readonly startAtEnd?: boolean;
  /** 한 번의 poll에서 읽을 최대 바이트. */
  readonly maxReadBytes?: number;
}

/**
 * 추가 전용 JSONL 파일을 오프셋 기준으로 따라 읽는다.
 * - UTF-8 다중 바이트 문자가 읽기 경계에서 잘려도 스트리밍 디코더가 이어 붙인다.
 * - 개행으로 끝나지 않은 마지막 줄은 다음 poll까지 보류한다(SCHEMA_NOTES §5 규칙 1).
 */
export class JsonlTailReader {
  private offset = 0;
  private decoder = new TextDecoder('utf-8');
  private readonly splitter = new LineSplitter();
  private readonly maxReadBytes: number;
  private inFlight: Promise<TailPoll> | null = null;

  constructor(
    private readonly path: string,
    private readonly fs: TailFs,
    private readonly options: JsonlTailOptions = {},
  ) {
    this.maxReadBytes = options.maxReadBytes ?? 1024 * 1024;
  }

  async init(): Promise<void> {
    if (this.options.startAtEnd === true) this.offset = (await this.fs.size(this.path)) ?? 0;
  }

  poll(): Promise<TailPoll> {
    if (this.inFlight !== null) return this.inFlight;
    const run = this.pollOnce().finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async pollOnce(): Promise<TailPoll> {
    const size = await this.fs.size(this.path);
    if (size === null) return { lines: [], truncated: false, missing: true };
    let truncated = false;
    if (size < this.offset) {
      truncated = true;
      this.offset = 0;
      this.decoder = new TextDecoder('utf-8');
      this.splitter.reset();
    }
    if (size === this.offset) return { lines: [], truncated, missing: false };

    const length = Math.min(size - this.offset, this.maxReadBytes);
    const bytes = await this.fs.read(this.path, this.offset, length);
    this.offset += bytes.length;
    const text = this.decoder.decode(bytes, { stream: true });
    return { lines: this.splitter.push(text), truncated, missing: false };
  }
}
