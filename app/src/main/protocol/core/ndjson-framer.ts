/**
 * NDJSON(한 줄에 JSON 하나) 줄 분리기.
 * 세 프로토콜 엔진(claude stream-json · codex app-server · agy acp)이 같이 쓴다.
 *
 * - UTF-8 청크를 `StringDecoder`로 이어 붙여 멀티바이트 문자가 청크 경계에서 깨지지 않게 한다.
 * - `\n`으로 끝난 줄만 내보낸다. 끝의 CR은 지우고, 빈 줄·공백만 있는 줄은 버린다.
 * - 한 줄이 상한을 넘으면 그 줄을 버리고 오류로 알린다(메모리 방어).
 * - 오류 문구에는 줄 내용을 넣지 않는다. 공급자 응답에 계정 정보가 들어 있을 수 있다.
 */

import { StringDecoder } from 'node:string_decoder';

/** 한 줄 상한(UTF-16 문자 수). 실측한 가장 긴 줄은 Claude `initialize` 응답의 약 23만 자다. */
export const DEFAULT_MAX_LINE_CHARS = 8 * 1024 * 1024;

export type NdjsonErrorKind = 'invalid-json' | 'line-too-long' | 'truncated' | 'handler-failed';

export interface NdjsonError {
  readonly kind: NdjsonErrorKind;
  /** 줄 내용을 담지 않는 설명. */
  readonly message: string;
  /** 문제가 된 줄의 길이(문자 수). 알 수 없으면 0. */
  readonly chars: number;
}

export interface NdjsonFramerOptions {
  readonly maxLineChars?: number;
  onLine(line: string): void;
  onError?(error: NdjsonError): void;
}

export class NdjsonFramer {
  private readonly decoder = new StringDecoder('utf8');
  private readonly maxLineChars: number;
  private readonly onLine: (line: string) => void;
  private readonly onError: ((error: NdjsonError) => void) | undefined;
  /** 아직 개행을 만나지 못한 줄의 조각들. */
  private parts: string[] = [];
  private partsLength = 0;
  /** 상한을 넘은 줄을 버리는 중이면 true(다음 개행까지). */
  private discarding = false;
  private ended = false;

  constructor(options: NdjsonFramerOptions) {
    const max = options.maxLineChars ?? DEFAULT_MAX_LINE_CHARS;
    if (!Number.isFinite(max) || max < 1) throw new RangeError(`maxLineChars가 올바르지 않습니다: ${max}`);
    this.maxLineChars = Math.floor(max);
    this.onLine = options.onLine;
    this.onError = options.onError;
  }

  push(chunk: Uint8Array | string): void {
    if (this.ended) return;
    const text =
      typeof chunk === 'string'
        ? chunk
        : this.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if (text !== '') this.consume(text);
  }

  /** 입력이 끝났다. 개행 없이 남은 줄은 내보내지 않고 `truncated`로 알린다. */
  end(): void {
    if (this.ended) return;
    const tail = this.decoder.end();
    if (tail !== '') this.consume(tail);
    this.ended = true;
    const leftover = this.partsLength;
    const blank = this.parts.join('').trim() === '';
    const wasDiscarding = this.discarding;
    this.parts = [];
    this.partsLength = 0;
    this.discarding = false;
    if (leftover > 0 && !wasDiscarding && !blank) {
      this.report({ kind: 'truncated', message: '개행 없이 끝난 마지막 줄을 버렸습니다.', chars: leftover });
    }
  }

  private consume(text: string): void {
    let start = 0;
    for (;;) {
      const newline = text.indexOf('\n', start);
      if (newline < 0) {
        this.appendPartial(text.slice(start));
        return;
      }
      this.completeLine(text.slice(start, newline));
      start = newline + 1;
    }
  }

  private appendPartial(segment: string): void {
    if (segment === '' || this.discarding) return;
    if (this.partsLength + segment.length > this.maxLineChars) {
      const chars = this.partsLength + segment.length;
      this.parts = [];
      this.partsLength = 0;
      this.discarding = true;
      this.reportTooLong(chars);
      return;
    }
    this.parts.push(segment);
    this.partsLength += segment.length;
  }

  private completeLine(segment: string): void {
    if (this.discarding) {
      // 버리던 줄이 여기서 끝났다. 다음 줄부터 다시 받는다.
      this.discarding = false;
      return;
    }
    const total = this.partsLength + segment.length;
    if (total > this.maxLineChars) {
      this.parts = [];
      this.partsLength = 0;
      this.reportTooLong(total);
      return;
    }
    let line = this.parts.length === 0 ? segment : this.parts.join('') + segment;
    this.parts = [];
    this.partsLength = 0;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.trim() === '') return;
    try {
      this.onLine(line);
    } catch {
      this.report({ kind: 'handler-failed', message: '줄 처리기에서 예외가 났습니다.', chars: line.length });
    }
  }

  private reportTooLong(chars: number): void {
    this.report({ kind: 'line-too-long', message: `한 줄이 상한(${this.maxLineChars}자)을 넘어 버렸습니다.`, chars });
  }

  private report(error: NdjsonError): void {
    if (!this.onError) return;
    try {
      this.onError(error);
    } catch {
      // 오류 처리기의 예외는 삼킨다. 분리기는 stdout 'data' 처리기 안에서 돌아서 예외가 밖으로 나가면 프로세스가 죽는다.
    }
  }
}

export interface NdjsonJsonReaderOptions {
  readonly maxLineChars?: number;
  onMessage(value: unknown): void;
  onError?(error: NdjsonError): void;
}

/** 줄마다 JSON으로 해석해 넘기는 분리기. 깨진 JSON은 예외 대신 `invalid-json` 오류로 알린다. */
export function createNdjsonJsonReader(options: NdjsonJsonReaderOptions): NdjsonFramer {
  const report = (error: NdjsonError): void => {
    if (!options.onError) return;
    try {
      options.onError(error);
    } catch {
      // `NdjsonFramer.report`와 같은 이유로 삼킨다.
    }
  };
  return new NdjsonFramer({
    ...(options.maxLineChars === undefined ? {} : { maxLineChars: options.maxLineChars }),
    onLine: (line) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        report({ kind: 'invalid-json', message: 'JSON으로 해석할 수 없는 줄을 버렸습니다.', chars: line.length });
        return;
      }
      options.onMessage(value);
    },
    onError: report,
  });
}

/** JSON 한 줄 + 개행. `JSON.stringify`는 값 안의 개행을 이스케이프하므로 결과는 항상 한 줄이다. */
export function encodeNdjsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}
