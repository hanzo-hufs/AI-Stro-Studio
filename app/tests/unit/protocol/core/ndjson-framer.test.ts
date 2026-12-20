import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_LINE_CHARS,
  NdjsonFramer,
  createNdjsonJsonReader,
  encodeNdjsonLine,
  type NdjsonError,
} from '../../../../src/main/protocol/core/ndjson-framer';

function collect(maxLineChars?: number) {
  const lines: string[] = [];
  const errors: NdjsonError[] = [];
  const framer = new NdjsonFramer({
    ...(maxLineChars === undefined ? {} : { maxLineChars }),
    onLine: (line) => lines.push(line),
    onError: (error) => errors.push(error),
  });
  return { framer, lines, errors };
}

describe('NDJSON 줄 분리기', () => {
  it('개행으로 끝난 줄만 내보내고 마지막 미완결 줄은 다음 청크를 기다린다', () => {
    const { framer, lines } = collect();
    framer.push(Buffer.from('{"a":1}\n{"b":'));
    expect(lines).toEqual(['{"a":1}']);
    framer.push(Buffer.from('2}\n'));
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('한 청크에 여러 줄이 있으면 순서대로 모두 내보낸다', () => {
    const { framer, lines } = collect();
    framer.push(Buffer.from('1\n2\n3\n'));
    expect(lines).toEqual(['1', '2', '3']);
  });

  it('한글 멀티바이트 문자가 청크 경계에서 잘려도 깨지지 않는다', () => {
    const { framer, lines } = collect();
    const bytes = Buffer.from('{"text":"안녕하세요 승인 요청"}\n', 'utf8');
    for (const byte of bytes) framer.push(Uint8Array.of(byte));
    expect(lines).toEqual(['{"text":"안녕하세요 승인 요청"}']);
    expect(lines[0]).not.toContain('�');
  });

  it('4바이트 문자(이모지)가 청크 경계에서 잘려도 깨지지 않는다', () => {
    const { framer, lines } = collect();
    const bytes = Buffer.from('"🙂끝"\n', 'utf8');
    framer.push(bytes.subarray(0, 3));
    framer.push(bytes.subarray(3));
    expect(lines).toEqual(['"🙂끝"']);
  });

  it('CRLF의 CR을 지우고 빈 줄과 공백만 있는 줄은 버린다', () => {
    const { framer, lines } = collect();
    framer.push(Buffer.from('{"a":1}\r\n\r\n   \n\n{"b":2}\r\n'));
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('상한을 넘는 줄은 버리고 오류로 알린 뒤 다음 줄부터 정상 처리한다', () => {
    const { framer, lines, errors } = collect(10);
    framer.push(Buffer.from('12345'));
    framer.push(Buffer.from('67890ABCDEF'));
    framer.push(Buffer.from('GHI\nok\n'));
    expect(lines).toEqual(['ok']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.kind).toBe('line-too-long');
  });

  it('상한 오류 문구에 줄 내용을 넣지 않는다(계정 정보 유출 방지)', () => {
    const { framer, errors } = collect(8);
    framer.push(Buffer.from('user@example.com-secret\n'));
    expect(errors[0]?.message).not.toContain('example.com');
    expect(errors[0]?.message).not.toContain('secret');
  });

  it('한 청크 안에서 끝난 긴 줄도 상한으로 막는다', () => {
    const { framer, lines, errors } = collect(5);
    framer.push(Buffer.from('123456789\nab\n'));
    expect(lines).toEqual(['ab']);
    expect(errors.map((e) => e.kind)).toEqual(['line-too-long']);
  });

  it('기본 상한은 4MB 이상이다(Claude initialize 응답 한 줄 약 23만 자)', () => {
    expect(DEFAULT_MAX_LINE_CHARS).toBeGreaterThanOrEqual(4 * 1024 * 1024);
    const { framer, lines, errors } = collect();
    const big = `{"x":"${'가'.repeat(300_000)}"}`;
    framer.push(Buffer.from(`${big}\n`, 'utf8'));
    expect(errors).toEqual([]);
    expect(lines[0]?.length).toBe(big.length);
  });

  it('end()는 남은 미완결 줄을 내보내지 않고 truncated로 알린다', () => {
    const { framer, lines, errors } = collect();
    framer.push(Buffer.from('{"done":1}\n{"half":'));
    framer.end();
    expect(lines).toEqual(['{"done":1}']);
    expect(errors.map((e) => e.kind)).toEqual(['truncated']);
  });

  it('end() 뒤의 push는 무시한다', () => {
    const { framer, lines } = collect();
    framer.end();
    framer.push(Buffer.from('late\n'));
    expect(lines).toEqual([]);
  });

  it('문자열 청크도 받는다', () => {
    const { framer, lines } = collect();
    framer.push('a\nb');
    framer.push('c\n');
    expect(lines).toEqual(['a', 'bc']);
  });

  it('줄 처리기가 예외를 던져도 분리기는 멈추지 않는다', () => {
    const errors: NdjsonError[] = [];
    const seen: string[] = [];
    const framer = new NdjsonFramer({
      onLine: (line) => {
        seen.push(line);
        if (line === 'boom') throw new Error('handler failed');
      },
      onError: (error) => errors.push(error),
    });
    expect(() => framer.push('boom\nnext\n')).not.toThrow();
    expect(seen).toEqual(['boom', 'next']);
    expect(errors.map((e) => e.kind)).toEqual(['handler-failed']);
  });
});

describe('NDJSON JSON 판독기', () => {
  it('줄마다 JSON으로 해석해 넘긴다', () => {
    const messages: unknown[] = [];
    const reader = createNdjsonJsonReader({ onMessage: (value) => messages.push(value) });
    reader.push('{"type":"system"}\n[1,2]\n');
    expect(messages).toEqual([{ type: 'system' }, [1, 2]]);
  });

  it('깨진 JSON은 예외 대신 invalid-json 오류로 알리고 다음 줄을 계속 읽는다', () => {
    const messages: unknown[] = [];
    const errors: NdjsonError[] = [];
    const reader = createNdjsonJsonReader({
      onMessage: (value) => messages.push(value),
      onError: (error) => errors.push(error),
    });
    expect(() => reader.push('{"broken":\n{"ok":true}\nnot json at all\n')).not.toThrow();
    expect(messages).toEqual([{ ok: true }]);
    expect(errors.map((e) => e.kind)).toEqual(['invalid-json', 'invalid-json']);
    expect(errors[0]?.message).not.toContain('broken');
  });

  it('onError가 없어도 깨진 JSON에 예외를 던지지 않는다', () => {
    const reader = createNdjsonJsonReader({ onMessage: () => undefined });
    expect(() => reader.push('}{\n')).not.toThrow();
  });
});

describe('NDJSON 한 줄 만들기', () => {
  it('JSON 한 줄과 개행 하나를 만든다. 값 안의 개행은 이스케이프된다', () => {
    const line = encodeNdjsonLine({ text: '첫 줄\n둘째 줄\r\n', n: 1 });
    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1)).not.toMatch(/[\r\n]/);
    expect(JSON.parse(line)).toEqual({ text: '첫 줄\n둘째 줄\r\n', n: 1 });
  });

  it('U+2028/U+2029도 한 줄을 깨지 않는다', () => {
    const line = encodeNdjsonLine({ text: 'a b c' });
    expect(line.split('\n')).toHaveLength(2);
  });
});
