/**
 * TASK-640 (Beta 2.4.0 Wave 1-C):
 * - REQ-1: 전문용어 도우미 팝업 1줄 슬림화 · 불투명 유색 테마 배경 · DEC-33 준수
 * - REQ-2: 상태 표시 전문용어 4종(Status Dot · Status Indicator · Presence Indicator · Status Badge / Pill) 감지·카운트·프리뷰
 * - REQ-3: 상시 딥리서치 모드 답변 출처 기본 접힘 (1회성 딥리서치 호출 제외) 및 토글 동작
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  clearPackCache,
  compileLexiconIndex,
  DESIGN_LEXICON_PACK_META,
  detectDesignLexiconMatches,
  loadActivePackCatalogs,
  type LexiconMatch,
} from '../../src/renderer/logic/design-lexicon';
import UI_CORE_PACK from '../../src/renderer/logic/design-lexicon/packs/ui-core';
import { DesignLexiconPopover } from '../../src/renderer/components/design-lexicon/DesignLexiconPopover';
import { DesignLexiconBottomSheet } from '../../src/renderer/components/design-lexicon/DesignLexiconBottomSheet';
import UiCorePreviews from '../../src/renderer/components/design-lexicon/previews/packs/UiCorePreviews';
import {
  hasOneShotDeepResearchTrigger,
  resolveTurnCitationsCollapsed,
  shouldCollapseDeepResearchCitations,
  type ResearchCitation,
} from '../../src/renderer/logic/deep-research-viewer';
import { DeepResearchReportCard } from '../../src/renderer/components/session/DeepResearchReportCard';
import { NativeChatView } from '../../src/renderer/components/session/NativeChatView';
import type { ChatView } from '../../src/renderer/logic/chat-stream';

const SAMPLE_CITATIONS: readonly ResearchCitation[] = [
  { index: 1, label: '공식 문서', target: 'https://example.com/docs', kind: 'url' },
  { index: 2, label: '설계 근거', target: 'app/src/renderer/logic/deep-research-viewer.ts:12', kind: 'file' },
];

const SAMPLE_RESEARCH_MARKDOWN = [
  '딥리서치 조사 결과 요약입니다.',
  '',
  '- [1] 공식 문서: https://example.com/docs',
  '- [2] 설계 근거: app/src/renderer/logic/deep-research-viewer.ts:12',
].join('\n');

const SAMPLE_MATCH: LexiconMatch = {
  packId: 'ui-core',
  categoryId: 'feedback',
  categoryLabel: '인터랙션·모션',
  matchedText: '색상등',
  stemStart: 0,
  stemEnd: 3,
  tokenEnd: 4,
  particle: '을',
  score: 100,
};

describe('TASK-640 REQ-1: 전문용어 도우미 1줄 슬림화 · 불투명 유색 배경 · DEC-33', () => {
  it('v22-design-lexicon.css는 불투명 테마 표면 토큰·1줄 스크롤 뷰포트를 정의하고 HEX가 0건이다', () => {
    const cssPath = path.resolve(__dirname, '../../src/renderer/styles/v22-design-lexicon.css');
    const css = readFileSync(cssPath, 'utf8');

    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('background-color: var(--bg-elevated);');
    expect(css).toContain('opacity: 1;');
    expect(css).toContain('backdrop-filter: none;');
    expect(css).toContain('max-height: min(236px, 34vh);');
    expect(css).toContain('max-height: 146px;');
    expect(css).toContain('overflow-y: auto;');
    expect(css).toContain('scroll-snap-type: y proximity;');
  });

  it('DesignLexiconPopover 및 DesignLexiconBottomSheet는 1줄 슬림 속성·불투명 표면·스크롤 안내를 렌더하고 인라인 style=이 0건이다', () => {
    const terms = UI_CORE_PACK.terms.filter((t) => t.categoryId === 'feedback').slice(0, 6);

    const popoverHtml = renderToStaticMarkup(
      createElement(DesignLexiconPopover, {
        open: true,
        matches: [SAMPLE_MATCH],
        activeMatch: SAMPLE_MATCH,
        terms,
        onToggleAudioMute: vi.fn(),
        onSwitchCategory: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(popoverHtml).toContain('data-surface="solid"');
    expect(popoverHtml).toContain('data-rows="1"');
    expect(popoverHtml).toContain('is-single-row-scroll');
    expect(popoverHtml).toContain('스크롤로 더 보기');
    expect(popoverHtml).not.toMatch(/\bstyle\s*=/i);

    const sheetHtml = renderToStaticMarkup(
      createElement(DesignLexiconBottomSheet, {
        open: true,
        matches: [SAMPLE_MATCH],
        activeMatch: SAMPLE_MATCH,
        terms,
        onToggleAudioMute: vi.fn(),
        onSwitchCategory: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(sheetHtml).toContain('data-surface="solid"');
    expect(sheetHtml).toContain('data-rows="1"');
    expect(sheetHtml).toContain('스크롤로 더 보기');
    expect(sheetHtml).not.toMatch(/\bstyle\s*=/i);
  });
});

describe('TASK-640 REQ-2: 상태 표시 전문용어 4종 추가 · 키워드 감지 · 프리뷰', () => {
  it('ui-core에 상태 표시 4종이 등록되고 pack-registry termCount(112 / 총 359)가 정확히 일치한다', async () => {
    clearPackCache();
    const expectedIds = [
      { id: 'int-status-dot', labelEn: 'Status Dot' },
      { id: 'int-status-indicator', labelEn: 'Status Indicator' },
      { id: 'int-presence-indicator', labelEn: 'Presence Indicator' },
      { id: 'int-status-badge', labelEn: 'Status Badge / Pill' },
    ] as const;

    for (const item of expectedIds) {
      const found = UI_CORE_PACK.terms.find((t) => t.id === item.id);
      expect(found, `누락 용어: ${item.id}`).toBeDefined();
      expect(found?.labelEn).toBe(item.labelEn);
    }

    const uiCoreMeta = DESIGN_LEXICON_PACK_META.find((m) => m.id === 'ui-core')!;
    expect(uiCoreMeta.termCount).toBe(112);
    expect(UI_CORE_PACK.terms).toHaveLength(112);
    expect(DESIGN_LEXICON_PACK_META.reduce((sum, m) => sum + m.termCount, 0)).toBe(359);

    const chunks = await loadActivePackCatalogs(['ui-core']);
    const index = compileLexiconIndex(chunks);
    const triggers = [
      '헤더 옆에 색상등 하나 넣어줘',
      '서버 표시등 디자인 추천해줘',
      '아바타 옆에 접속 상태 불빛 넣어줘',
      '프로필에 presence indicator 추가해줘',
      '카드에 status dot 스타일로 표시해줘',
    ];
    for (const sample of triggers) {
      const matches = detectDesignLexiconMatches(sample, sample.length, index);
      expect(matches.length, `감지 실패: ${sample}`).toBeGreaterThanOrEqual(1);
      expect(matches[0]!.categoryId, `카테고리 불일치: ${sample}`).toBe('feedback');
    }
  });

  it('상태 표시 4종 미니 프리뷰가 폴백·인라인 style 없이 렌더링된다', () => {
    const previewIds = [
      'int-status-dot',
      'int-status-indicator',
      'int-presence-indicator',
      'int-status-badge',
    ];
    for (const previewId of previewIds) {
      const html = renderToStaticMarkup(createElement(UiCorePreviews, { previewId }));
      expect(html.length).toBeGreaterThan(20);
      expect(html).not.toContain('data-preview-fallback="true"');
      expect(html).not.toMatch(/\bstyle\s*=/i);
    }
  });
});

describe('TASK-640 REQ-3: 상시 딥리서치 출처 기본 접힘 (1회성 호출 제외)', () => {
  it('shouldCollapseDeepResearchCitations는 상시 ON && 1회성 아님일 때만 true를 반환한다', () => {
    expect(shouldCollapseDeepResearchCitations({ alwaysOnDeepResearch: true, oneShotDeepResearch: false })).toBe(true);
    expect(shouldCollapseDeepResearchCitations({ alwaysOnDeepResearch: true, oneShotDeepResearch: true })).toBe(false);
    expect(shouldCollapseDeepResearchCitations({ alwaysOnDeepResearch: false, oneShotDeepResearch: true })).toBe(false);
    expect(shouldCollapseDeepResearchCitations({ alwaysOnDeepResearch: false, oneShotDeepResearch: false })).toBe(false);
  });

  it('hasOneShotDeepResearchTrigger와 resolveTurnCitationsCollapsed가 상시 모드와 1회성 호출을 정확히 구분한다', () => {
    expect(hasOneShotDeepResearchTrigger('딥리서치로 조사해줘')).toBe(true);
    expect(hasOneShotDeepResearchTrigger('deep research로 비교해줘')).toBe(true);
    expect(hasOneShotDeepResearchTrigger('딥리서치 없이 간단히 알려줘')).toBe(false);
    expect(hasOneShotDeepResearchTrigger('최신 Electron 보안 정책 알려줘')).toBe(false);

    // 상시 모드 ON + 일반 질문 -> 기본 접힘
    expect(
      resolveTurnCitationsCollapsed({
        deepResearchMode: true,
        userProtocolApplied: true,
        userBody: '최신 Electron 보안 정책 알려줘',
      }),
    ).toBe(true);

    // 상시 모드 OFF + 1회성 딥리서치 호출 -> 기본 펼침
    expect(
      resolveTurnCitationsCollapsed({
        deepResearchMode: false,
        userProtocolApplied: true,
        userBody: '딥리서치로 최신 Electron 보안 정책 조사해줘',
      }),
    ).toBe(false);

    // 과거 턴(deepResearchMode prop 미전달)이라도 프로토콜 주입 + 1회성 문구 없음 -> 기본 접힘
    expect(
      resolveTurnCitationsCollapsed({
        deepResearchMode: false,
        userProtocolApplied: true,
        userBody: '최신 Electron 보안 정책 알려줘',
      }),
    ).toBe(true);
  });

  it('DeepResearchReportCard는 defaultCitationsCollapsed에 따라 접힘/펼침 초기 상태와 aria-expanded를 정확히 렌더한다', () => {
    const collapsedHtml = renderToStaticMarkup(
      createElement(DeepResearchReportCard, {
        markdown: SAMPLE_RESEARCH_MARKDOWN,
        citations: SAMPLE_CITATIONS,
        defaultCitationsCollapsed: true,
      }),
    );
    expect(collapsedHtml).toContain('data-citations-collapsed="true"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain('▸ 딥리서치 출처 요약 (2건)');
    expect(collapsedHtml).toContain('출처 2건 보기');
    expect(collapsedHtml).not.toContain('deep-research-report-list');
    expect(collapsedHtml).not.toMatch(/\bstyle\s*=/i);

    const expandedHtml = renderToStaticMarkup(
      createElement(DeepResearchReportCard, {
        markdown: SAMPLE_RESEARCH_MARKDOWN,
        citations: SAMPLE_CITATIONS,
        defaultCitationsCollapsed: false,
      }),
    );
    expect(expandedHtml).toContain('data-citations-collapsed="false"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('▾ 딥리서치 출처 요약 (2건) 접기');
    expect(expandedHtml).toContain('deep-research-report-list');
    expect(expandedHtml).toContain('https://example.com/docs');
    expect(expandedHtml).not.toMatch(/\bstyle\s*=/i);
  });

  it('NativeChatView는 상시 딥리서치 답변 출처는 접고 1회성 딥리서치 호출 답변 출처는 펼친다', () => {
    const makeView = (userText: string): ChatView => ({
      state: 'IDLE_PROMPT',
      items: [
        {
          kind: 'user',
          id: 'u-1',
          turnId: 't-1',
          origin: 'user',
          text: userText,
          at: '2026-12-27T06:00:00.000Z',
        },
        {
          kind: 'assistant',
          id: 'a-1',
          turnId: 't-1',
          markdown: SAMPLE_RESEARCH_MARKDOWN,
          streaming: false,
          at: '2026-12-27T06:00:10.000Z',
        },
      ],
      hasMore: false,
      lastSeq: 2,
      openApprovals: [],
      usage: null,
      activeTurnId: null,
      model: null,
      effort: null,
      permissionMode: null,
      exited: false,
    });

    const commonProps = {
      aiName: 'Gemini',
      loadingMore: false,
      onLoadMore: vi.fn(),
      onDecide: vi.fn(),
      onRetry: vi.fn(),
      onOpenMedia: vi.fn(),
    };

    const alwaysOnHtml = renderToStaticMarkup(
      createElement(NativeChatView, {
        ...commonProps,
        deepResearchMode: true,
        view: makeView('[딥리서치 자료조사 프로토콜 활성화]\n1. 조사\n\n최신 Electron 보안 정책 알려줘'),
      }),
    );
    expect(alwaysOnHtml).toContain('data-citations-collapsed="true"');
    expect(alwaysOnHtml).not.toContain('deep-research-report-list');

    const oneShotHtml = renderToStaticMarkup(
      createElement(NativeChatView, {
        ...commonProps,
        deepResearchMode: false,
        view: makeView('[딥리서치 자료조사 프로토콜 활성화]\n1. 조사\n\n딥리서치로 최신 Electron 보안 정책 조사해줘'),
      }),
    );
    expect(oneShotHtml).toContain('data-citations-collapsed="false"');
    expect(oneShotHtml).toContain('deep-research-report-list');
  });
});
