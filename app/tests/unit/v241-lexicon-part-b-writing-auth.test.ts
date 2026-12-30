import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AuthPricingPreviews from '../../src/renderer/components/design-lexicon/previews/packs/AuthPricingPreviews';
import WritingDocsPreviews from '../../src/renderer/components/design-lexicon/previews/packs/WritingDocsPreviews';
import {
  compileLexiconIndex,
  detectDesignLexiconMatches,
} from '../../src/renderer/logic/design-lexicon/matcher';
import authPricing from '../../src/renderer/logic/design-lexicon/packs/auth-pricing';
import writingDocs from '../../src/renderer/logic/design-lexicon/packs/writing-docs';

const packs = [
  { pack: writingDocs, Preview: WritingDocsPreviews, fallbackId: 'doc-tone-matrix' },
  { pack: authPricing, Preview: AuthPricingPreviews, fallbackId: 'auth-tiered-pricing' },
];
const index = compileLexiconIndex([writingDocs, authPricing]);
const sourceFiles = [
  '../../src/renderer/logic/design-lexicon/packs/writing-docs.ts',
  '../../src/renderer/logic/design-lexicon/packs/auth-pricing.ts',
  '../../src/renderer/components/design-lexicon/previews/packs/WritingDocsPreviews.tsx',
  '../../src/renderer/components/design-lexicon/previews/packs/AuthPricingPreviews.tsx',
];

describe('Part B lexicon catalogs', () => {
  it.each(packs)('$pack.packId holds 50 unique terms and retains strict intent', ({ pack }) => {
    expect(pack.terms).toHaveLength(50);
    expect(new Set(pack.terms.map(({ id }) => id)).size).toBe(50);
    expect(new Set(pack.terms.map(({ previewId }) => previewId)).size).toBe(50);
    expect(pack.categories.map(({ intentMode }) => intentMode)).toEqual(['strict']);
  });

  it('renders 100 distinct SVGs without React warnings', () => {
    const warnings = vi.spyOn(console, 'error');
    try {
      const rendered = new Set<string>();
      for (const { pack, Preview, fallbackId } of packs) {
        const fallback = renderToStaticMarkup(createElement(Preview, { previewId: 'unknown-preview' }));
        for (const { previewId } of pack.terms) {
          const html = renderToStaticMarkup(createElement(Preview, { previewId }));
          const svg = html.match(/<svg\b[^>]*viewBox="0 0 120 56"[^>]*>.+<\/svg>/);
          expect(svg?.[0], previewId).toBeDefined();
          if (svg) {
            expect(rendered.has(svg[0]), previewId).toBe(false);
            rendered.add(svg[0]);
          }
          expect(html === fallback, previewId).toBe(previewId === fallbackId);
        }
      }
      expect(rendered.size).toBe(100);
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      warnings.mockRestore();
    }
  });

  it.each([
    ['포스트모템 문서 작성해 줘', 'writing-docs', '문서'],
    ['SCQA 구조로 기획서 써 줘', 'writing-docs', '기획서'],
    ['매직 링크 로그인 UX 설계해 줘', 'auth-pricing', '매직 링크 로그인'],
    ['더닝 배너 결제 실패 화면 만들어 줘', 'auth-pricing', '결제 실패 화면'],
    ['포스트모템 작성해 줘', 'writing-docs', '포스트모템'],
    ['SCQA 구조로 써 줘', 'writing-docs', 'SCQA'],
    ['매직 링크 UX 설계해 줘', 'auth-pricing', '매직 링크'],
    ['더닝 배너 UX 설계해 줘', 'auth-pricing', '더닝 배너'],
  ])('detects intent in %s', (prompt, packId, matchedText) => {
    expect(detectDesignLexiconMatches(prompt, prompt.length, index)).toContainEqual(
      expect.objectContaining({ packId, matchedText }),
    );
  });

  it.each([
    ['포스트모템 문서 작성해 줘', 'writing-docs', '포스트모템'],
    ['SCQA 구조로 기획서 써 줘', 'writing-docs', 'SCQA'],
  ])('detects the specialized trigger at the cursor in %s', (prompt, packId, matchedText) => {
    expect(detectDesignLexiconMatches(prompt, 0, index)).toContainEqual(
      expect.objectContaining({ packId, matchedText }),
    );
  });

  it.each([
    '포스트모템에서 어제 이야기를 나눴어',
    'SCQA 관련 얘기 들었어',
    '매직 링크 로그인 오류가 재현돼',
    '더닝 배너 결제 실패 화면에서 버그가 재현돼',
    '더닝 배너를 잠깐 봤어',
  ])('suppresses ordinary prose and bug reports in %s', (prompt) => {
    expect(detectDesignLexiconMatches(prompt, prompt.length, index)).toEqual([]);
  });

  it.each(sourceFiles)('keeps DEC-33 constraints in %s', (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(source).not.toMatch(/dangerouslySetInnerHTML|\bstyle\s*=|#[\da-f]{3,8}\b/i);
  });
});
