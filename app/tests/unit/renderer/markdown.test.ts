import { describe, expect, it } from 'vitest';
import { parseMarkdown, sanitizeHref, type MdBlock, type MdInline } from '../../../src/renderer/logic/markdown';

function inlineText(nodes: readonly MdInline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
        case 'code':
          return n.text;
        case 'strong':
        case 'em':
        case 'link':
          return inlineText(n.children);
      }
    })
    .join('');
}

function allInlines(blocks: readonly MdBlock[]): MdInline[] {
  const out: MdInline[] = [];
  const walk = (nodes: readonly MdInline[]) => {
    for (const n of nodes) {
      out.push(n);
      if (n.type === 'strong' || n.type === 'em' || n.type === 'link') walk(n.children);
    }
  };
  for (const b of blocks) {
    if (b.type === 'heading' || b.type === 'paragraph') walk(b.children);
    if (b.type === 'list') b.items.forEach(walk);
    if (b.type === 'blockquote') out.push(...allInlines(b.children));
    if (b.type === 'table') {
      b.header.forEach(walk);
      b.rows.forEach((row) => row.forEach(walk));
    }
  }
  return out;
}

describe('안전한 마크다운 파서(원시 HTML 비활성)', () => {
  it('원시 HTML 태그는 요소가 아니라 글자 그대로 남는다', () => {
    const blocks = parseMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(blocks).toHaveLength(1);
    const p = blocks[0];
    expect(p?.type).toBe('paragraph');
    if (p?.type === 'paragraph') expect(inlineText(p.children)).toBe('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  });

  it('javascript:·data:·vbscript: 링크는 링크로 만들지 않고 글자만 남긴다', () => {
    for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\tscript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x']) {
      const inl = allInlines(parseMarkdown(`[클릭](${href})`));
      expect(inl.some((n) => n.type === 'link')).toBe(false);
      expect(inlineText(inl.filter((n) => n.type === 'text'))).toContain('클릭');
    }
  });

  it('http(s)·mailto·#앵커 링크만 허용한다', () => {
    expect(sanitizeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(sanitizeHref('mailto:x@example.com')).toBe('mailto:x@example.com');
    expect(sanitizeHref('#section')).toBe('#section');
    expect(sanitizeHref('file:///C:/x')).toBeNull();
    expect(sanitizeHref('//evil.com')).toBeNull();
    const link = allInlines(parseMarkdown('[문서](https://example.com)')).find((n) => n.type === 'link');
    expect(link?.type === 'link' && link.href).toBe('https://example.com');
  });

  it('이미지 문법은 원격 로드 없이 대체 텍스트만 남긴다', () => {
    const inl = allInlines(parseMarkdown('![로고](https://tracker.example/pixel.png)'));
    expect(inl.every((n) => n.type !== 'link')).toBe(true);
    expect(inlineText(inl)).toContain('로고');
  });

  it('제목·문단·굵게·기울임·인라인 코드를 파싱한다', () => {
    const blocks = parseMarkdown('# 제목\n\n**굵게** 와 *기울임* 과 `코드`');
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, children: [{ type: 'text', text: '제목' }] });
    const types = allInlines(blocks.slice(1)).map((n) => n.type);
    expect(types).toContain('strong');
    expect(types).toContain('em');
    expect(types).toContain('code');
  });

  it('코드 펜스 안 내용은 해석하지 않고 그대로 보존한다', () => {
    const blocks = parseMarkdown('```ts\nconst a = "<b>**x**</b>";\n```');
    expect(blocks).toEqual([{ type: 'code', lang: 'ts', text: 'const a = "<b>**x**</b>";' }]);
  });

  it('목록·인용·구분선·표를 파싱한다', () => {
    const blocks = parseMarkdown('- 하나\n- 둘\n\n1. 첫째\n2. 둘째\n\n> 인용\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(blocks.map((b) => b.type)).toEqual(['list', 'list', 'blockquote', 'hr', 'table']);
    const [ul, ol] = blocks;
    expect(ul?.type === 'list' && ul.ordered).toBe(false);
    expect(ol?.type === 'list' && ol.items.length).toBe(2);
    const table = blocks[4];
    if (table?.type === 'table') {
      expect(table.header.map(inlineText)).toEqual(['A', 'B']);
      expect(table.rows[0]?.map(inlineText)).toEqual(['1', '2']);
    }
  });

  it('닫히지 않은 강조 기호는 글자로 남고 예외를 던지지 않는다', () => {
    expect(() => parseMarkdown('**열림만 [링크(')).not.toThrow();
    expect(inlineText(allInlines(parseMarkdown('**열림만')))).toBe('**열림만');
  });
});

describe('마크다운 파서 — 악성 입력 시간·크기 상한(보안 리뷰 H1)', () => {
  const within = (ms: number, fn: () => void) => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0 < ms;
  };

  it('닫히지 않은 [ 가 대량 반복돼도 선형에 가깝게 끝난다', () => {
    expect(within(1500, () => parseMarkdown('[a'.repeat(100_000)))).toBe(true);
  });

  it('공백이 매우 긴 제목·표 구분 줄도 역추적 폭증 없이 끝난다', () => {
    expect(within(1500, () => parseMarkdown('# ' + ' '.repeat(100_000) + 'x'))).toBe(true);
    expect(within(1500, () => parseMarkdown('a|b\n' + ' '.repeat(100_000) + '|x'))).toBe(true);
  });

  it('전체 입력은 MARKDOWN_MAX_CHARS로 자르고 생략 안내를 붙인다', async () => {
    const { MARKDOWN_MAX_CHARS } = await import('../../../src/renderer/logic/markdown');
    const blocks = parseMarkdown('가'.repeat(MARKDOWN_MAX_CHARS + 500));
    const text = inlineText(allInlines(blocks));
    expect(text.length).toBeLessThanOrEqual(MARKDOWN_MAX_CHARS + 100);
    expect(text).toContain('생략');
  });

  it('상한을 넘는 긴 한 줄은 인라인 해석 없이 글자 그대로 남는다', async () => {
    const { MARKDOWN_MAX_LINE } = await import('../../../src/renderer/logic/markdown');
    const line = '**' + 'x'.repeat(MARKDOWN_MAX_LINE) + '**';
    const blocks = parseMarkdown(line);
    expect(blocks).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: line }] }]);
  });
});
