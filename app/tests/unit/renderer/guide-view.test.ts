/**
 * TASK-262(DEC-444): 2트랙 인앱 튜토리얼 · 제품 사용설명서 뷰어(LIGHT).
 * ① 정본 docs/guides/v1.5/*.md ↔ renderer/content/*.md 100% 일치
 * ② logic/guide-docs.ts 챕터 파서(`## `) · 키워드 검색(대소문자 무시)
 * ③ GuideView.tsx 2트랙 탭 · 좌측 목차 · MarkdownView 본문 · 검색 0건 빈 상태 SSR
 * ④ OrgSidebar 📖 사용 가이드 버튼(펼침·접힘) + Studio lazy 라우팅 · 인스펙터 숨김
 * ⑤ DEC-33: .guide-* CSS HEX 0건 · GuideView 인라인 style 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import {
  GuideSlideCarousel,
  GuideSlideLightbox,
  GuideView,
  extractJourneyStepLabel,
} from '../../../src/renderer/components/views/GuideView';
import {
  GUIDE_SLIDES,
  getSlidesForGuideSection,
} from '../../../src/renderer/logic/guide-slides';
import {
  GUIDE_TRACKS,
  filterGuideSections,
  getGuideTrack,
  parseGuideSections,
  resolveActiveGuideSectionId,
  sectionToMarkdown,
} from '../../../src/renderer/logic/guide-docs';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const repoRoot = resolve(__dirname, '../../../..');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

const PROJECT: ProjectSummary = {
  id: 'p1', name: 'DEMO', initials: 'DEM', dirPath: 'C:\\Dev\\DEMO', kitVersion: 'v1.0', orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' },
  roles: [], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z',
};

describe('TASK-262 REQ-1 — 오프라인 가이드 콘텐츠 사본 일치', () => {
  it('정본 GUIDE_01/02와 renderer/content 사본이 바이트 단위로 같다', () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ['docs/guides/v1.5/GUIDE_01_HOW_TO_USE.md', 'app/src/renderer/content/guide-how-to-use.md'],
      ['docs/guides/v1.5/GUIDE_02_PRODUCT_MANUAL.md', 'app/src/renderer/content/guide-product-manual.md'],
    ];
    for (const [canonical, copy] of pairs) {
      const a = readFileSync(resolve(repoRoot, canonical));
      const b = readFileSync(resolve(repoRoot, copy));
      expect(a.length, canonical).toBeGreaterThan(1000);
      expect(b.equals(a), copy).toBe(true);
      expect(a.toString('utf8').split('\n').slice(0, 8).join('\n'), canonical).toContain('Beta 2.6.1');
    }
  });

  it('2개 트랙 정의 — 시작 & 활용 가이드 · 제품 사용설명서', () => {
    expect(GUIDE_TRACKS.map((t) => [t.id, t.icon, t.label])).toEqual([
      ['how-to-use', '🚀', '시작 & 활용 가이드'],
      ['product-manual', '📘', '제품 사용설명서'],
    ]);
    expect(getGuideTrack('how-to-use').source).toContain('## 1. 앱 켜고 내 AI 팀 연결하기 (3분 첫 준비)');
    expect(getGuideTrack('product-manual').source).toContain('## [M-14]');
    expect(getGuideTrack('product-manual').source.length).toBe(getGuideTrack('product-manual').source.length);
  });
});

describe('TASK-262 REQ-1 — parseGuideSections · filterGuideSections', () => {
  it('GUIDE_01은 7개 챕터로 빠짐없이 분리된다', () => {
    const sections = parseGuideSections(getGuideTrack('how-to-use').source);
    expect(sections).toHaveLength(7);
    expect(sections.map((s) => s.id)).toEqual(['chapter-1', 'chapter-2', 'chapter-3', 'chapter-4', 'chapter-5', 'chapter-6', 'chapter-7']);
    expect(sections[0]?.title).toBe('1. 앱 켜고 내 AI 팀 연결하기 (3분 첫 준비)');
    for (const s of sections) {
      expect(s.body.length, s.title).toBeGreaterThan(20);
      expect(s.body.startsWith('## '), s.title).toBe(false);
    }
  });

  it('GUIDE_02는 [PN] + [M-01]~[M-14] 전 챕터(+목차)를 빠짐없이 분리한다', () => {
    const sections = parseGuideSections(getGuideTrack('product-manual').source);
    const ids = sections.map((s) => s.id);
    expect(ids).toContain('pn');
    for (let n = 1; n <= 14; n += 1) {
      const id = `m-${String(n).padStart(2, '0')}`;
      expect(ids, id).toContain(id);
    }
    expect(sections.filter((s) => s.id.startsWith('m-'))).toHaveLength(14);
    const pn = sections.find((s) => s.id === 'pn');
    expect(pn?.title).toContain('패치노트 이력');
    expect(pn?.body.match(/^### v\d.*$/m)?.[0]).toBe('### v2.6.1 (Beta 2.6.1 · 2026-12-30 · PATCH · 기준 정본)');
    expect(pn?.body).toContain('v1.5.0');
    for (const s of sections) {
      expect(s.body.length, s.title).toBeGreaterThan(0);
    }
  });

  it('코드 펜스 안의 `## ` 줄은 챕터 제목으로 오인하지 않는다', () => {
    const md = [
      '# 제목',
      '도입부 문장',
      '## 첫 챕터',
      '본문',
      '```markdown',
      '## 코드 안의 가짜 제목',
      '```',
      '### 소제목',
      '더 보기',
      '## [X-1] 둘째 챕터',
      '본문2',
    ].join('\n');
    const sections = parseGuideSections(md);
    expect(sections.map((s) => s.id)).toEqual(['chapter-1', 'x-1']);
    expect(sections[0]?.body).toContain('## 코드 안의 가짜 제목');
    expect(sections[0]?.body).toContain('### 소제목');
  });

  it('filterGuideSections: Ctrl+Enter · E-STOP · Google OTP 키워드가 정확히 걸러진다', () => {
    const howTo = parseGuideSections(getGuideTrack('how-to-use').source);
    const manual = parseGuideSections(getGuideTrack('product-manual').source);

    const ctrlEnter = filterGuideSections(manual, 'Ctrl+Enter');
    expect(ctrlEnter.length).toBeGreaterThan(0);
    expect(ctrlEnter.every((s) => `${s.title}\n${s.body}`.toLowerCase().includes('ctrl+enter'))).toBe(true);
    expect(ctrlEnter.map((s) => s.id)).toContain('m-05');

    const estopHowTo = filterGuideSections(howTo, 'e-stop');
    expect(estopHowTo.length).toBeGreaterThan(0);
    expect(estopHowTo.every((s) => `${s.title}\n${s.body}`.toLowerCase().includes('e-stop'))).toBe(true);

    const otp = filterGuideSections(manual, 'Google OTP');
    expect(otp.length).toBeGreaterThan(0);
    expect(otp.map((s) => s.id)).toContain('m-09');
    expect(otp.every((s) => `${s.title}\n${s.body}`.toLowerCase().includes('google otp'))).toBe(true);

    // 빈 검색어는 전체 반환
    expect(filterGuideSections(manual, '  ')).toHaveLength(manual.length);
    // 일치 없음
    expect(filterGuideSections(howTo, '존재하지않는키워드zzz')).toEqual([]);
  });

  it('sectionToMarkdown: 선택 챕터를 `## 제목` + 본문으로 되돌린다', () => {
    const first = parseGuideSections(getGuideTrack('how-to-use').source)[0]!;
    const md = sectionToMarkdown(first);
    expect(md.startsWith(`## ${first.title}\n\n`)).toBe(true);
    expect(parseGuideSections(md)).toHaveLength(1);
  });
});

describe('TASK-298 REQ-1 — resolveActiveGuideSectionId', () => {
  const sections = [
    { id: 'a', top: 0 },
    { id: 'b', top: 200 },
    { id: 'c', top: 400 },
  ] as const;

  it('빈 목록이면 null', () => {
    expect(resolveActiveGuideSectionId({ sections: [], scrollTop: 0, clientHeight: 100, scrollHeight: 100 })).toBeNull();
  });

  it('최상단은 첫 섹션', () => {
    expect(resolveActiveGuideSectionId({ sections, scrollTop: 0, clientHeight: 100, scrollHeight: 800 })).toBe('a');
  });

  it('중간 스크롤은 cursor(scrollTop+48) 이하인 가장 마지막 섹션', () => {
    expect(resolveActiveGuideSectionId({ sections, scrollTop: 160, clientHeight: 100, scrollHeight: 800 })).toBe('b');
  });

  it('맨 아래 도달은 마지막 섹션', () => {
    expect(resolveActiveGuideSectionId({ sections, scrollTop: 700, clientHeight: 100, scrollHeight: 800 })).toBe('c');
  });

  it('넘치지 않으면(scrollHeight === clientHeight) 맨 아래 규칙을 쓰지 않고 첫 섹션을 유지한다', () => {
    expect(resolveActiveGuideSectionId({ sections, scrollTop: 0, clientHeight: 800, scrollHeight: 800 })).toBe('a');
  });

  it('cursor가 첫 섹션 top보다 작으면 첫 섹션 id', () => {
    expect(resolveActiveGuideSectionId({
      sections: [{ id: 'late', top: 80 }],
      scrollTop: 0,
      clientHeight: 100,
      scrollHeight: 400,
    })).toBe('late');
  });
});

describe('TASK-262 REQ-2 / TASK-298 — GuideView SSR (연속 스크롤 · 목차 · 검색 · 빈 상태)', () => {
  it('기본 렌더(시작 & 활용 가이드): 2탭 · 검색 입력 · 좌측 목차 7챕터 · 전 섹션 연속 출력', () => {
    const html = renderToStaticMarkup(createElement(GuideView));
    expect(html).toContain('class="page guide-page"');
    expect(html).not.toContain('is-embedded');
    expect(html).toContain('📖 사용 가이드');
    expect(html).toContain('🚀 시작 &amp; 활용 가이드');
    expect(html).toContain('📘 제품 사용설명서');
    expect((html.match(/role="tab"/g) ?? []).length).toBe(2);
    expect(html).toMatch(/role="tab" aria-selected="true" class="guide-tab active">🚀 시작 &amp; 활용 가이드<\/button>/);
    expect(html).toContain('aria-label="챕터 검색"');
    expect(html).toContain('7 / 7 챕터');
    expect(html).toContain('class="guide-layout"');
    expect(html).toContain('class="guide-toc"');
    expect(html).toContain('class="guide-toc-heading"');
    expect(html).toContain('class="guide-body"');
    expect(html).toContain('class="md guide-md"');
    expect(html).not.toContain('guide-toc-all');
    expect((html.match(/guide-toc-item/g) ?? []).length).toBe(7);
    expect((html.match(/data-guide-section="/g) ?? []).length).toBe(7);
    expect(html).toMatch(/guide-toc-item active"[^>]*title="1\. 앱 켜고 내 AI 팀 연결하기/);
    expect(html).toContain('<h2>1. 앱 켜고 내 AI 팀 연결하기 (3분 첫 준비)</h2>');
    expect(html).toContain('<h2>2. 새 프로젝트 생성');
  });

  it('embedded: .guide-page.is-embedded 클래스를 부여하고 <h1> 대신 <h3>을 사용한다', () => {
    const standalone = renderToStaticMarkup(createElement(GuideView));
    expect(standalone).toContain('<h1 class="page-title">📖 사용 가이드</h1>');
    const html = renderToStaticMarkup(createElement(GuideView, { embedded: true }));
    expect(html).toContain('class="page guide-page is-embedded"');
    expect(html).toContain('<h3 class="page-title">📖 사용 가이드</h3>');
    expect(html).not.toContain('<h1 ');
    expect((html.match(/data-guide-section="/g) ?? []).length).toBe(7);
  });

  it('제품 사용설명서 트랙: [PN]·목차·[M-01]~[M-14] 전체 목차(16챕터) · 전 섹션 연속 렌더', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { initialTrack: 'product-manual' }));
    expect(html).toMatch(/role="tab" aria-selected="true" class="guide-tab active">📘 제품 사용설명서<\/button>/);
    expect(html).toContain('16 / 16 챕터');
    expect((html.match(/guide-toc-item/g) ?? []).length).toBe(16);
    expect((html.match(/data-guide-section="/g) ?? []).length).toBe(16);
    expect(html).toContain('title="[PN] 패치노트 이력');
    for (let n = 1; n <= 14; n += 1) {
      expect(html).toContain(`title="[M-${String(n).padStart(2, '0')}]`);
    }
    expect(html).toContain('<h2>[PN] 패치노트 이력 (최신 버전이 항상 맨 위에 누적)</h2>');
    expect(html).toContain('[M-14] 안전 종료 5단계');
    expect(html).toMatch(/<h3>v1\.5\.0 \([^)]*MINOR[^)]*\)<\/h3>/);
    expect(html).toContain('<ul>');
    expect(html).toContain('<table>');
  });

  it('키워드 검색: 일치 챕터만 목차·본문에 연속 출력한다', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { initialTrack: 'product-manual', initialQuery: 'Google OTP' }));
    const tocItems = html.match(/guide-toc-item/g) ?? [];
    const sections = parseGuideSections(getGuideTrack('product-manual').source);
    const expected = filterGuideSections(sections, 'Google OTP').length;
    expect(expected).toBeGreaterThan(0);
    expect(tocItems.length).toBe(expected);
    expect((html.match(/data-guide-section="/g) ?? []).length).toBe(expected);
    expect(html).toContain(`aria-label="챕터 검색"`);
    expect(html).toContain(`${expected} / 16 챕터`);
    expect(html).toContain('Google OTP');
    expect(html).not.toContain('title="[M-01]');
    expect(html).not.toContain('guide-empty');
  });

  it('검색 결과 0건: 빈 상태 안내 문구를 표시하고 MarkdownView 본문은 비운다', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { initialQuery: '존재하지않는키워드zzz' }));
    expect(html).toContain('0 / 7 챕터');
    expect(html).toContain('class="guide-empty"');
    expect(html).toContain('‘존재하지않는키워드zzz’와 일치하는 챕터가 없습니다.');
    expect(html).toContain('초기화');
    expect(html).not.toContain('guide-md');
    // 검색어가 있으면 초기화 버튼은 활성 상태다.
    expect(html).toContain('<button type="button" class="guide-search-clear">초기화</button>');
  });

  it('layout.css: `.guide-*` 규칙 + 연속 스크롤·smooth·embedded + <820px 1단 전환 + HEX 0건', () => {
    const css = stripComments(src('styles/layout.css'));
    for (const cls of ['.guide-page', '.guide-page.is-embedded', '.guide-header', '.guide-tabs', '.guide-tab', '.guide-search', '.guide-search-input', '.guide-search-count', '.guide-search-clear', '.guide-layout', '.guide-toc', '.guide-toc-heading', '.guide-toc-item', '.guide-body', '.guide-section', '.guide-md', '.guide-empty']) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toMatch(/\.guide-layout\s*\{[^}]*grid-template-columns:\s*280px minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.guide-body\s*\{[^}]*scroll-behavior:\s*smooth/);
    expect(css).toContain('@media (max-width: 820px)');
    expect(css).not.toMatch(HEX);
  });

  it('DEC-33: GuideView.tsx·logic/guide-docs.ts에 인라인 style·HEX가 없고 SSR 결과에도 style이 없다', () => {
    for (const file of ['components/views/GuideView.tsx', 'logic/guide-docs.ts']) {
      const text = src(file);
      expect(text, file).not.toMatch(/\sstyle=\{/);
      expect(text, file).not.toMatch(HEX);
    }
    const html = renderToStaticMarkup(createElement(GuideView));
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(HEX);
  });
});

describe('TASK-298 REQ-3 — OrgSidebar 단독 사용 가이드 버튼 제거 · Studio lazy 유지', () => {
  const sidebar = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(OrgSidebar, {
    project: PROJECT, sessions: [], states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, activeKey: null, view: 'office',
    pendingCount: 0, previewCount: 0, estop: false, dryRun: true, onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
    ...over,
  }));

  it('펼침 상태: 운영 · 관리 영역에 단독 `📖 사용 가이드` 버튼이 없고 설정은 남는다', () => {
    const idle = sidebar();
    expect(idle).not.toContain('📖 사용 가이드');
    expect(idle).not.toContain('nav-item nav-guide');
    expect(idle).toContain('설정');
    const onGuide = sidebar({ view: 'guide' });
    expect(onGuide).not.toMatch(/nav-item nav-guide/);
    expect(src('components/shell/OrgSidebar.tsx')).toContain("'office' | 'worktree' | 'session' | 'settings' | 'approvals' | 'guide'");
  });

  it('접힘 상태: 40px 스트립에도 사용 가이드 아이콘 버튼이 없다', () => {
    const html = sidebar({ collapsed: true, view: 'guide' });
    expect(html).not.toContain('org-strip-guide');
    expect(html).not.toContain('aria-label="사용 가이드"');
    expect(html).toContain('aria-label="작업 트리"');
  });

  it('Studio: 옛 guide 뷰는 설정으로 리다이렉트하고(단독 GuideView 마운트 없음) 인스펙터를 숨긴다(full-wide)', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).not.toContain('<GuideView');
    expect(studio).toMatch(/if \(view === 'guide'\) openSettings\([^,]+,\s*'guide'\);/);
    expect(studio).toMatch(/\) : view === 'worktree' \? \([\s\S]*?null[\s\S]*?\) : view === 'guide' \? \([\s\S]*?null[\s\S]*?\) : botSession \? \(/);
    expect(studio).toContain("view === 'worktree' || view === 'guide' || botSession !== null");
    expect(studio).toContain("${dockedPane === null ? ' full-wide' : ''}");
  });
});

describe('TASK-348(DEC-492) — 챕터 상단 슬라이드 캐러셀 · SVG 콜아웃 핀 · 라이트박스 · DEC-33', () => {
  it('슬라이드 존재 챕터 SSR: 이미지·컨트롤(←/→·크게 보기)·페이지 표시·도트·SVG 핀·범례가 출력된다', () => {
    const slides = getSlidesForGuideSection('how-to-use', 'chapter-2');
    expect(slides.length).toBe(4);

    const html = renderToStaticMarkup(createElement(GuideSlideCarousel, {
      slides,
      activeIndex: 0,
      sectionTitle: '2. 새 프로젝트 생성',
      onChangeIndex: noop,
      onOpenLightbox: noop,
    }));

    expect(html).toContain('class="guide-slide-viewer"');
    expect(html).toContain('<img class="guide-slide-img"');
    expect(html).toContain('← 이전');
    expect(html).toContain('다음 →');
    expect(html).toContain('크게 보기');
    expect(html).toContain('1 / 4');
    expect((html.match(/class="guide-slide-dot(?:\s|")/g) ?? []).length).toBe(4);
    expect(html).toContain('viewBox="0 0 100 100"');
    expect(html).toContain('<circle class="guide-pin-circle"');
    expect(html).toContain('<text class="guide-pin-text"');
    expect(html).toContain('data-guide-pin="1"');
    expect(html).toContain('data-guide-legend="1"');
    expect(html).toContain('①');
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(HEX);
  });

  it('GuideView 통합 SSR: how-to-use 모든 챕터 상단에 슬라이드 뷰어가 배치된다', () => {
    const html = renderToStaticMarkup(createElement(GuideView, { initialTrack: 'how-to-use' }));
    expect((html.match(/class="guide-slide-viewer"/g) ?? []).length).toBe(7);
    expect(html).toContain('viewBox="0 0 100 100"');
    expect(html).toContain('보안·권한 설정');
    expect(html).not.toMatch(/\sstyle="/);
  });

  it('Beta 2.4.2 실화면 4장을 두 가이드에 매핑하고 6장은 모바일 연결 화면부터 보여 준다', () => {
    expect(GUIDE_SLIDES).toHaveLength(18);
    for (const [slideId, chapter, manual] of [
      ['15-remote-mobile-pair', 'chapter-6', 'm-09'],
      ['16-project-import-export', 'chapter-2', 'm-02'],
      ['17-tablet-portrait-office', 'chapter-4', 'm-11'],
      ['18-settings-labs', 'chapter-5', 'm-13'],
    ] as const) {
      const slide = GUIDE_SLIDES.find(({ id }) => id === slideId);
      expect(slide?.pins.map(({ num }) => num)).toEqual([1, 2, 3, 4]);
      expect(getSlidesForGuideSection('how-to-use', chapter)).toContain(slide);
      expect(getSlidesForGuideSection('product-manual', manual)).toContain(slide);
    }
    expect(getSlidesForGuideSection('how-to-use', 'chapter-6')[0]?.id).toBe('15-remote-mobile-pair');
  });

  it('슬라이드 없는 챕터 graceful fallback: 빈 배열이면 아무것도 렌더하지 않는다', () => {
    const html = renderToStaticMarkup(createElement(GuideSlideCarousel, {
      slides: [],
      activeIndex: 0,
      sectionTitle: '슬라이드 없는 챕터',
      onChangeIndex: noop,
      onOpenLightbox: noop,
    }));
    expect(html).toBe('');
  });

  it('챕터 전환 인덱스 초기화 및 키보드 좌우 화살표 지원 계약을 유지한다', () => {
    const viewSrc = src('components/views/GuideView.tsx');
    expect(viewSrc).toContain('setSlideIndices({});');
    expect(viewSrc).toContain('setSlideIndices((prev) => (prev[nextId] ? { ...prev, [nextId]: 0 } : prev));');
    expect(viewSrc).toContain("event.key === 'ArrowLeft'");
    expect(viewSrc).toContain("event.key === 'ArrowRight'");

    const slides = getSlidesForGuideSection('how-to-use', 'chapter-2');
    const second = renderToStaticMarkup(createElement(GuideSlideCarousel, {
      slides,
      activeIndex: 1,
      sectionTitle: '2. 새 프로젝트 생성',
      onChangeIndex: noop,
      onOpenLightbox: noop,
    }));
    expect(second).toContain('2 / 4');

    const resetToZero = renderToStaticMarkup(createElement(GuideSlideCarousel, {
      slides,
      activeIndex: 0,
      sectionTitle: '2. 새 프로젝트 생성',
      onChangeIndex: noop,
      onOpenLightbox: noop,
    }));
    expect(resetToZero).toContain('1 / 4');
  });

  it('라이트박스 열림/닫힘 SSR 및 Escape·닫기 버튼·배경 클릭 계약을 확인한다', () => {
    const closed = renderToStaticMarkup(createElement(GuideSlideLightbox, {
      slide: null,
      onClose: noop,
    }));
    expect(closed).toBe('');

    const first = getSlidesForGuideSection('how-to-use', 'chapter-1')[0]!;
    const opened = renderToStaticMarkup(createElement(GuideSlideLightbox, {
      slide: first,
      initialPin: 2,
      onClose: noop,
    }));
    expect(opened).toContain('class="guide-lightbox-backdrop"');
    expect(opened).toContain('role="dialog"');
    expect(opened).toContain('aria-modal="true"');
    expect(opened).toContain('aria-label="라이트박스 닫기"');
    expect(opened).toContain('data-guide-pin="2"');
    expect(opened).toContain('guide-pin is-active');
    expect(opened).not.toMatch(/\sstyle="/);

    const viewSrc = src('components/views/GuideView.tsx');
    expect(viewSrc).toContain("event.key === 'Escape'");
    expect(viewSrc).toContain('onClick={onClose}');
    expect(viewSrc).toContain('event.stopPropagation()');
  });

  it('DEC-33: v18-guide-slides.css HEX 0건 · index.css import · GuideView.tsx 주석 포함 style= 0건', () => {
    const css = stripComments(src('styles/v18-guide-slides.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of [
      '.guide-slide-viewer',
      '.guide-slide-stage',
      '.guide-pin-overlay',
      '.guide-pin-circle',
      '.guide-pin-legend',
      '.guide-lightbox-backdrop',
      '.guide-lightbox-dialog',
    ]) {
      expect(css, cls).toContain(cls);
    }
    const indexCss = src('styles/index.css');
    expect(indexCss).toContain("@import './v18-guide-slides.css';");

    const guideViewRaw = src('components/views/GuideView.tsx');
    expect(guideViewRaw).not.toContain('style=');
    expect(guideViewRaw).not.toMatch(HEX);
  });
});

describe('TASK-365(DEC-508) — 튜토리얼 상단 단계 여정 스텝 바 & 이전/다음 단계 이동', () => {
  it('extractJourneyStepLabel: 앞번호·괄호 부제 제거 및 최대 18자 정돈', () => {
    expect(extractJourneyStepLabel('1. AI-Stro는 어떤 앱인가요? (한눈에 이해하기)', 0)).toBe('AI-Stro는 어떤 앱인가요?');
    expect(extractJourneyStepLabel('02) 첫 실행과 셋업 마법사', 1)).toBe('첫 실행과 셋업 마법사');
    expect(extractJourneyStepLabel('[M-01] 메인 화면 구성 (상세)', 0)).toBe('메인 화면 구성');
    const longLabel = extractJourneyStepLabel('3. 아주 긴 튜토리얼 챕터 제목이 여기 들어가면 말줄임 처리됩니다 (부제)', 2);
    expect(longLabel.length).toBeLessThanOrEqual(18);
    expect(longLabel.endsWith('…')).toBe(true);
    expect(extractJourneyStepLabel('1. (부제만)', 4)).toBe('(부제만)');
    expect(extractJourneyStepLabel('   ', 3)).toBe('단계 4');
  });

  it('how-to-use SSR: 여정 바·스텝 수·진행률(1 / 7단계)·이전/다음·완주 배지 출력', () => {
    const sections = parseGuideSections(getGuideTrack('how-to-use').source);
    const html = renderToStaticMarkup(createElement(GuideView, { initialTrack: 'how-to-use' }));

    expect(html).toContain('class="guide-journey-bar"');
    expect(html).toContain('aria-label="튜토리얼 단계 여정"');
    expect((html.match(/class="guide-journey-step(?:\s|")/g) ?? []).length).toBe(sections.length);
    expect(html).toContain(`1 / ${sections.length}단계`);
    expect(html).toContain('aria-current="step"');
    expect((html.match(/class="guide-step-nav"/g) ?? []).length).toBe(sections.length);

    // 첫 장: 이전 단계 버튼 없음, 다음 단계 버튼 있음
    const articles = html.split('<article ');
    expect(articles.length).toBe(sections.length + 1);
    expect(articles[1]).not.toContain('guide-step-btn is-prev');
    expect(articles[1]).toContain('guide-step-btn is-next');
    expect(articles[1]).toContain('다음 단계 ·');

    // 중간 장: 이전 단계·다음 단계 버튼 모두 있음
    expect(articles[2]).toContain('guide-step-btn is-prev');
    expect(articles[2]).toContain('← 이전 단계 ·');
    expect(articles[2]).toContain('guide-step-btn is-next');
    expect(articles[2]).toContain('다음 단계 ·');

    // 마지막 장: 이전 단계 버튼과 완주 배지 있음, 다음 단계 버튼 없음
    const lastArticle = articles[sections.length]!;
    expect(lastArticle).toContain('guide-step-btn is-prev');
    expect(lastArticle).not.toContain('guide-step-btn is-next');
    expect(lastArticle).toContain('class="guide-step-complete"');
    expect(lastArticle).toContain('튜토리얼 완주');
  });

  it('how-to-use 중간 단계 활성 시 진행률 및 is-visited 상태 반영', () => {
    const html = renderToStaticMarkup(createElement(GuideView, {
      initialTrack: 'how-to-use',
      initialSectionId: 'chapter-3',
    }));
    expect(html).toContain('3 / 7단계');
    expect((html.match(/guide-journey-step is-visited/g) ?? []).length).toBe(2);
    expect((html.match(/guide-journey-step is-active/g) ?? []).length).toBe(1);
  });

  it('product-manual 트랙 및 검색 중에는 여정 바·단계 이동 버튼을 숨긴다', () => {
    const manualHtml = renderToStaticMarkup(createElement(GuideView, { initialTrack: 'product-manual' }));
    expect(manualHtml).not.toContain('guide-journey-bar');
    expect(manualHtml).not.toContain('guide-step-nav');

    const searchHtml = renderToStaticMarkup(createElement(GuideView, {
      initialTrack: 'how-to-use',
      initialQuery: 'E-STOP',
    }));
    expect(searchHtml).not.toContain('guide-journey-bar');
    expect(searchHtml).not.toContain('guide-step-nav');
  });

  it('DEC-33: 신규 여정 바/단계 이동 CSS HEX 0건 · GuideView.tsx style= 0건', () => {
    const css = stripComments(src('styles/v18-guide-slides.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of [
      '.guide-journey-bar',
      '.guide-journey-step',
      '.guide-journey-step.is-active',
      '.guide-journey-step.is-visited',
      '.guide-journey-num',
      '.guide-journey-progress',
      '.guide-step-nav',
      '.guide-step-btn',
      '.guide-step-complete',
    ]) {
      expect(css, cls).toContain(cls);
    }

    const guideViewRaw = src('components/views/GuideView.tsx');
    expect(guideViewRaw).not.toContain('style=');
    expect(guideViewRaw).not.toMatch(HEX);
  });
});
