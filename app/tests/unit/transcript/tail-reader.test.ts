import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonlTailReader, LineSplitter, nodeTailFs, type TailFs } from '../../../src/main/transcript/tail-reader';

class MemoryFs implements TailFs {
  data = new Uint8Array(0);
  missing = false;
  async size(): Promise<number | null> {
    return this.missing ? null : this.data.length;
  }
  async read(_p: string, start: number, length: number): Promise<Uint8Array> {
    return this.data.slice(start, start + length);
  }
  append(text: string | Uint8Array): void {
    const add = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    const next = new Uint8Array(this.data.length + add.length);
    next.set(this.data);
    next.set(add, this.data.length);
    this.data = next;
  }
}

describe('LineSplitter', () => {
  it('개행으로 끝나지 않은 마지막 줄은 다음 push까지 보류하고 CRLF의 CR을 지운다', () => {
    const s = new LineSplitter();
    expect(s.push('a\r\nb')).toEqual(['a']);
    expect(s.pending).toBe('b');
    expect(s.push('c\n')).toEqual(['bc']);
    expect(s.pending).toBe('');
  });
});

describe('LineSplitter 상한', () => {
  it('개행 없는 부분 줄이 상한을 넘으면 그 줄 전체를 버리고 다음 줄부터 이어 간다', () => {
    const s = new LineSplitter(8);
    expect(s.push('{"a":1}\n0123456789')).toEqual(['{"a":1}']);
    expect(s.pending).toBe('');
    expect(s.push('more-of-huge-line')).toEqual([]);
    expect(s.push('tail\n{"b":2}\n')).toEqual(['{"b":2}']);
  });
});

describe('JsonlTailReader', () => {
  it('완결된 줄만 돌려주고 부분 줄은 다음 poll에서 이어 붙인다', async () => {
    const fs = new MemoryFs();
    const r = new JsonlTailReader('x.jsonl', fs);
    fs.append('{"a":1}\n{"b":');
    expect(await r.poll()).toEqual({ lines: ['{"a":1}'], truncated: false, missing: false });
    fs.append('2}\n');
    expect((await r.poll()).lines).toEqual(['{"b":2}']);
    expect((await r.poll()).lines).toEqual([]);
  });

  it('여러 바이트 한글 문자가 읽기 경계에서 잘려도 깨지지 않는다', async () => {
    const fs = new MemoryFs();
    const r = new JsonlTailReader('x.jsonl', fs, { maxReadBytes: 4 });
    fs.append('{"t":"한글"}\n');
    const lines: string[] = [];
    for (let i = 0; i < 10; i += 1) lines.push(...(await r.poll()).lines);
    expect(lines).toEqual(['{"t":"한글"}']);
  });

  it('startAtEnd면 기존 내용은 건너뛰고 새 줄만 읽는다', async () => {
    const fs = new MemoryFs();
    fs.append('old\n');
    const r = new JsonlTailReader('x.jsonl', fs, { startAtEnd: true });
    await r.init();
    fs.append('new\n');
    expect((await r.poll()).lines).toEqual(['new']);
  });

  it('파일이 줄어들면(교체·잘림) 처음부터 다시 읽고 truncated를 알린다', async () => {
    const fs = new MemoryFs();
    const r = new JsonlTailReader('x.jsonl', fs);
    fs.append('aaaa\nbbbb\n');
    await r.poll();
    fs.data = new TextEncoder().encode('c\n');
    expect(await r.poll()).toEqual({ lines: ['c'], truncated: true, missing: false });
  });

  it('파일이 없으면 missing을 알리고 예외를 던지지 않는다', async () => {
    const fs = new MemoryFs();
    fs.missing = true;
    expect(await new JsonlTailReader('x.jsonl', fs).poll()).toEqual({ lines: [], truncated: false, missing: true });
  });
});

describe('nodeTailFs (실제 파일)', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('임시 파일에 이어 쓴 줄을 읽는다', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aistro-tail-'));
    const file = path.join(dir, 's.jsonl');
    writeFileSync(file, '{"n":1}\n');
    const r = new JsonlTailReader(file, nodeTailFs);
    expect((await r.poll()).lines).toEqual(['{"n":1}']);
    appendFileSync(file, '{"n":2}\n');
    expect((await r.poll()).lines).toEqual(['{"n":2}']);
    expect(await nodeTailFs.size(path.join(dir, 'none.jsonl'))).toBeNull();
  });
});
