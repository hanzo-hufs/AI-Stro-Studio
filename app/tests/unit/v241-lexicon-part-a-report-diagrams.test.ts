/**
 * v2.4.1 전문용어 도우미 Part A (`report-dataviz` 50종 · `diagrams-flow` 50종) 이식 검증 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import REPORT_DATAVIZ_PACK from '../../src/renderer/logic/design-lexicon/packs/report-dataviz';
import DIAGRAMS_FLOW_PACK from '../../src/renderer/logic/design-lexicon/packs/diagrams-flow';
import {
  compileLexiconIndex,
  detectDesignLexiconMatches,
} from '../../src/renderer/logic/design-lexicon/matcher';
import ReportDatavizPreviews from '../../src/renderer/components/design-lexicon/previews/packs/ReportDatavizPreviews';
import DiagramsFlowPreviews from '../../src/renderer/components/design-lexicon/previews/packs/DiagramsFlowPreviews';

const LEGACY_REPORT_IDS = [
  'rp-kpi',
  'rp-waterfall',
  'rp-sankey',
  'rp-bullet',
  'rp-spark',
  'rp-tree',
  'rp-heat',
  'rp-radar',
  'rp-matrix',
  'rp-gantt',
] as const;

const LEGACY_DIAGRAM_IDS = [
  'dia-flowchart',
  'dia-sequence',
  'dia-swimlane',
  'dia-state-machine',
  'dia-c4-model',
  'dia-erd',
  'dia-user-journey',
  'dia-funnel',
  'dia-mindmap',
] as const;

describe('v2.4.1 Lexicon Part A — report-dataviz(50) & diagrams-flow(50)', () => {
  it('report-dataviz 팩은 기존 10종을 보존하고 중복 없이 정확히 50종을 제공한다', () => {
    expect(REPORT_DATAVIZ_PACK.packId).toBe('report-dataviz');
    expect(Object.isFrozen(REPORT_DATAVIZ_PACK)).toBe(true);
    expect(Object.isFrozen(REPORT_DATAVIZ_PACK.terms)).toBe(true);
    expect(REPORT_DATAVIZ_PACK.terms).toHaveLength(50);

    const ids = REPORT_DATAVIZ_PACK.terms.map((t) => t.id);
    expect(new Set(ids).size).toBe(50);

    for (const legacyId of LEGACY_REPORT_IDS) {
      expect(ids).toContain(legacyId);
    }
    for (const term of REPORT_DATAVIZ_PACK.terms) {
      expect(term.packId).toBe('report-dataviz');
      expect(term.categoryId).toBe('report-dataviz');
      expect(term.previewId).toBe(term.id);
      expect(term.labelKo.trim().length).toBeGreaterThan(0);
      expect(term.labelEn.trim().length).toBeGreaterThan(0);
      expect(term.summaryKo.trim().length).toBeGreaterThan(0);
    }
  });

  it('diagrams-flow 팩은 기존 9종을 보존하고 중복 없이 정확히 50종을 제공한다', () => {
    expect(DIAGRAMS_FLOW_PACK.packId).toBe('diagrams-flow');
    expect(Object.isFrozen(DIAGRAMS_FLOW_PACK)).toBe(true);
    expect(Object.isFrozen(DIAGRAMS_FLOW_PACK.terms)).toBe(true);
    expect(DIAGRAMS_FLOW_PACK.terms).toHaveLength(50);

    const ids = DIAGRAMS_FLOW_PACK.terms.map((t) => t.id);
    expect(new Set(ids).size).toBe(50);

    for (const legacyId of LEGACY_DIAGRAM_IDS) {
      expect(ids).toContain(legacyId);
    }
    for (const term of DIAGRAMS_FLOW_PACK.terms) {
      expect(term.packId).toBe('diagrams-flow');
      expect(term.categoryId).toBe('diagrams-flow');
      expect(term.previewId).toBe(term.id);
      expect(term.labelKo.trim().length).toBeGreaterThan(0);
      expect(term.labelEn.trim().length).toBeGreaterThan(0);
      expect(term.summaryKo.trim().length).toBeGreaterThan(0);
    }
  });

  it('report-dataviz 50종 모든 previewId가 폴백 없이 고유 <svg viewBox="0 0 120 56">를 렌더링한다', () => {
    const rendered = new Set<string>();
    for (const term of REPORT_DATAVIZ_PACK.terms) {
      const markup = renderToStaticMarkup(
        createElement(ReportDatavizPreviews, { previewId: term.previewId }),
      );
      expect(markup).toContain('<svg viewBox="0 0 120 56"');
      expect(markup).not.toContain('data-fallback="true"');
      rendered.add(markup);
    }
    expect(rendered.size).toBe(50);
  });

  it('diagrams-flow 50종 모든 previewId가 폴백 없이 고유 <svg viewBox="0 0 120 56">를 렌더링한다', () => {
    const rendered = new Set<string>();
    for (const term of DIAGRAMS_FLOW_PACK.terms) {
      const markup = renderToStaticMarkup(
        createElement(DiagramsFlowPreviews, { previewId: term.previewId }),
      );
      expect(markup).toContain('<svg viewBox="0 0 120 56"');
      expect(markup).not.toContain('data-fallback="true"');
      rendered.add(markup);
    }
    expect(rendered.size).toBe(50);
  });

  it('대표 신규 키워드가 compileLexiconIndex + detectDesignLexiconMatches에서 정확히 감지된다', () => {
    const index = compileLexiconIndex([REPORT_DATAVIZ_PACK, DIAGRAMS_FLOW_PACK]);

    const reportSamples = [
      '분기별 목표 달성률을 불릿 차트로 비교해 줘',
      '점수 분포를 바이올린 그래프로 그려 줘',
      '월별 가입자 코호트 분석 표 만들어 줘',
      '요금 변화는 캔들스틱이나 계단 차트로 보여 줘',
    ];
    for (const text of reportSamples) {
      const matches = detectDesignLexiconMatches(text, text.length, index);
      expect(matches.some((m) => m.categoryId === 'report-dataviz'), `sample: ${text}`).toBe(true);
    }

    const diagramSamples = [
      '결제 승인 업무를 BPMN 2.0으로 설계해 줘',
      '고객 접점을 서비스 블루프린트로 정리해 줘',
      '도메인 경계를 이벤트 스토밍 보드로 그려 줘',
      '클라우드 VPC 토폴로지 구성도 만들어 줘',
    ];
    for (const text of diagramSamples) {
      const matches = detectDesignLexiconMatches(text, text.length, index);
      expect(matches.some((m) => m.categoryId === 'diagrams-flow'), `sample: ${text}`).toBe(true);
    }
  });

  it('수정한 4개 소스 파일은 DEC-33(dangerouslySetInnerHTML·style=·HEX 리터럴 0건)을 준수한다', () => {
    const appRoot = resolve(__dirname, '../..');
    const sourceFiles = [
      'src/renderer/logic/design-lexicon/packs/report-dataviz.ts',
      'src/renderer/logic/design-lexicon/packs/diagrams-flow.ts',
      'src/renderer/components/design-lexicon/previews/packs/ReportDatavizPreviews.tsx',
      'src/renderer/components/design-lexicon/previews/packs/DiagramsFlowPreviews.tsx',
    ];

    for (const rel of sourceFiles) {
      const content = readFileSync(resolve(appRoot, rel), 'utf8');
      expect(content, `${rel} dangerouslySetInnerHTML`).not.toMatch(/dangerouslySetInnerHTML/);
      expect(content, `${rel} inline style=`).not.toMatch(/\bstyle\s*=/);
      expect(content, `${rel} hex color literal`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
