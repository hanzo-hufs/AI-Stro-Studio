/**
 * TASK-298: 인앱 2트랙 사용 가이드 — 연속 스크롤 · Scroll-Spy 목차 · 클릭 자동 슬라이드.
 * TASK-348(DEC-492): 전 챕터 상단 인터랙티브 스크린샷 슬라이드 · SVG 번호 콜아웃 핀 · 전체화면 라이트박스.
 * TASK-365(DEC-508): 시작 & 활용 가이드 상단 단계 여정 스텝 바 + 각 장 하단 이전/다음 단계 이동 버튼.
 * 상단 2트랙 탭(🚀 시작 & 활용 가이드 | 📘 제품 사용설명서) + 챕터 키워드 검색 +
 * 좌측 고정 챕터 목차(.guide-toc) + 우측 전 섹션 연속 MarkdownView(.guide-body).
 * DEC-33: 인라인 스타일 속성 0건 — 모든 스타일은 layout.css / v18-guide-slides.css 규칙을 쓴다.
 */

import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  GUIDE_TRACKS,
  filterGuideSections,
  getGuideTrack,
  parseGuideSections,
  resolveActiveGuideSectionId,
  sectionToMarkdown,
  type GuideSection,
  type GuideSectionOffset,
  type GuideTrackId,
} from '../../logic/guide-docs';
import {
  clampSlideIndex,
  formatCircledPinNumber,
  getSlidesForGuideSection,
  stepSlideIndex,
  type GuideSlide,
} from '../../logic/guide-slides';
import { MarkdownView } from '../common/MarkdownView';

/** 목차 클릭 자동 슬라이드 중 Scroll-Spy가 중간 섹션으로 튀지 않게 막는 시간. */
const SCROLL_SPY_LOCK_MS = 500;
const MAX_JOURNEY_LABEL_LEN = 18;

/**
 * 튜토리얼 여정 스텝 바/이전·다음 버튼용 간결한 라벨을 추출한다.
 * 앞번호(`1. `, `02) `, `[M-01] ` 등)와 괄호 부제(`(...)`)를 제거하고 최대 18자로 정돈한다.
 */
export function extractJourneyStepLabel(sectionTitle: string, index: number): string {
  const withoutPrefix = sectionTitle
    .trim()
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/^\d+\s*[.)]\s*/, '');
  const withoutParens = withoutPrefix.replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const base = withoutParens.length > 0 ? withoutParens : withoutPrefix.trim();
  if (base.length === 0) return `단계 ${index + 1}`;
  if (base.length <= MAX_JOURNEY_LABEL_LEN) return base;
  return `${base.slice(0, MAX_JOURNEY_LABEL_LEN - 1).trimEnd()}…`;
}

export interface GuideViewProps {
  /** 첫 렌더 시 선택할 트랙(기본: 시작 & 활용 가이드). */
  readonly initialTrack?: GuideTrackId;
  /** 첫 렌더 시 검색어(기본: 빈 문자열). */
  readonly initialQuery?: string;
  /** 첫 렌더 시 강조할 챕터 ID. `'all'`·생략은 첫 챕터(본문은 항상 전 섹션 연속 렌더). */
  readonly initialSectionId?: string | 'all' | null;
  /** 설정 하위 탭 안에서 여백·높이를 맞출 때 `.guide-page.is-embedded`를 부여한다. */
  readonly embedded?: boolean;
}

export interface GuideSlideCarouselProps {
  readonly slides: readonly GuideSlide[];
  readonly activeIndex: number;
  readonly sectionTitle: string;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onOpenLightbox: (slide: GuideSlide, initialPin: number | null) => void;
}

export interface GuideSlideLightboxProps {
  readonly slide: GuideSlide | null;
  readonly initialPin?: number | null;
  readonly onClose: () => void;
}

function SlidePinStage(props: {
  readonly slide: GuideSlide;
  readonly highlightedPin: number | null;
  readonly onHighlightPin: (pinNum: number | null) => void;
  readonly onTogglePin: (pinNum: number) => void;
  readonly onStageClick?: () => void;
  readonly interactiveStage?: boolean;
}) {
  const { slide, highlightedPin, onHighlightPin, onTogglePin, onStageClick, interactiveStage } = props;

  const handleStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactiveStage || !onStageClick) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onStageClick();
    }
  };

  return (
    <div
      className={`guide-slide-stage${interactiveStage ? ' is-zoomable' : ''}`}
      onClick={interactiveStage ? onStageClick : undefined}
      onKeyDown={interactiveStage ? handleStageKeyDown : undefined}
      role={interactiveStage ? 'button' : undefined}
      tabIndex={interactiveStage ? 0 : undefined}
      aria-label={interactiveStage ? `${slide.title} 크게 보기` : undefined}
    >
      <img
        className="guide-slide-img"
        src={slide.imageUrl}
        alt={`${slide.title} — ${slide.caption}`}
        loading="lazy"
        draggable={false}
      />
      <svg
        className="guide-pin-overlay"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${slide.title} 번호 콜아웃`}
      >
        {slide.pins.map((item) => {
          const isActive = highlightedPin === item.num;
          const circled = formatCircledPinNumber(item.num);
          return (
            <g
              key={item.num}
              className={`guide-pin${isActive ? ' is-active' : ''}`}
              data-guide-pin={item.num}
              role="button"
              tabIndex={0}
              aria-label={`${circled} ${item.label}: ${item.detail}`}
              onMouseEnter={() => onHighlightPin(item.num)}
              onMouseLeave={() => onHighlightPin(null)}
              onFocus={() => onHighlightPin(item.num)}
              onBlur={() => onHighlightPin(null)}
              onClick={(event) => {
                event.stopPropagation();
                onTogglePin(item.num);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.stopPropagation();
                  onTogglePin(item.num);
                }
              }}
            >
              <circle className="guide-pin-ring" cx={item.xPct} cy={item.yPct} r={3.6} />
              <circle className="guide-pin-circle" cx={item.xPct} cy={item.yPct} r={2.5} />
              <text
                className="guide-pin-text"
                x={item.xPct}
                y={item.yPct}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {item.num}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function SlidePinLegend(props: {
  readonly slide: GuideSlide;
  readonly highlightedPin: number | null;
  readonly onHighlightPin: (pinNum: number | null) => void;
  readonly onTogglePin: (pinNum: number) => void;
}) {
  const { slide, highlightedPin, onHighlightPin, onTogglePin } = props;
  return (
    <ol className="guide-pin-legend" aria-label={`${slide.title} 번호 설명`}>
      {slide.pins.map((item) => {
        const isActive = highlightedPin === item.num;
        return (
          <li key={item.num}>
            <button
              type="button"
              className={`guide-pin-legend-item${isActive ? ' is-active' : ''}`}
              data-guide-legend={item.num}
              aria-pressed={isActive}
              onMouseEnter={() => onHighlightPin(item.num)}
              onMouseLeave={() => onHighlightPin(null)}
              onFocus={() => onHighlightPin(item.num)}
              onBlur={() => onHighlightPin(null)}
              onClick={() => onTogglePin(item.num)}
            >
              <span className="guide-pin-badge">{formatCircledPinNumber(item.num)}</span>
              <span className="guide-pin-legend-text">
                <strong>{item.label}</strong>
                {' — '}
                {item.detail}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function GuideSlideCarousel(props: GuideSlideCarouselProps) {
  const { slides, activeIndex, sectionTitle, onChangeIndex, onOpenLightbox } = props;
  const [activePin, setActivePin] = useState<number | null>(null);

  if (slides.length === 0) return null;

  const safeIndex = clampSlideIndex(activeIndex, slides.length);
  const slide = slides[safeIndex]!;
  const highlightedPin = slide.pins.some((item) => item.num === activePin) ? activePin : null;
  const canNavigate = slides.length > 1;

  const go = (delta: number) => {
    if (!canNavigate) return;
    setActivePin(null);
    onChangeIndex(stepSlideIndex(safeIndex, delta, slides.length));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!canNavigate) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      go(1);
    }
  };

  const togglePin = (pinNum: number) => {
    setActivePin((prev) => (prev === pinNum ? null : pinNum));
  };

  return (
    <section
      className="guide-slide-viewer"
      aria-label={`${sectionTitle} 화면 슬라이드`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="guide-slide-head">
        <div className="guide-slide-meta">
          <strong className="guide-slide-title">{slide.title}</strong>
          <p className="guide-slide-caption">{slide.caption}</p>
        </div>
        <div className="guide-slide-controls">
          <button
            type="button"
            className="guide-slide-btn"
            disabled={!canNavigate}
            aria-label="이전 슬라이드"
            onClick={() => go(-1)}
          >
            ← 이전
          </button>
          <span className="guide-slide-counter mono" aria-live="polite">
            {safeIndex + 1} / {slides.length}
          </span>
          <button
            type="button"
            className="guide-slide-btn"
            disabled={!canNavigate}
            aria-label="다음 슬라이드"
            onClick={() => go(1)}
          >
            다음 →
          </button>
          <button
            type="button"
            className="guide-slide-btn guide-slide-zoom-btn"
            onClick={() => onOpenLightbox(slide, highlightedPin)}
          >
            크게 보기
          </button>
        </div>
      </div>

      <SlidePinStage
        slide={slide}
        highlightedPin={highlightedPin}
        onHighlightPin={setActivePin}
        onTogglePin={togglePin}
        onStageClick={() => onOpenLightbox(slide, highlightedPin)}
        interactiveStage
      />

      <div className="guide-slide-dots" role="group" aria-label={`${sectionTitle} 슬라이드 선택`}>
        {slides.map((item, idx) => {
          const isCurrent = idx === safeIndex;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isCurrent}
              aria-label={`${idx + 1}번 슬라이드: ${item.title}`}
              className={`guide-slide-dot${isCurrent ? ' is-active' : ''}`}
              onClick={() => {
                setActivePin(null);
                onChangeIndex(idx);
              }}
            />
          );
        })}
      </div>

      <SlidePinLegend
        slide={slide}
        highlightedPin={highlightedPin}
        onHighlightPin={setActivePin}
        onTogglePin={togglePin}
      />
    </section>
  );
}

export function GuideSlideLightbox(props: GuideSlideLightboxProps) {
  const { slide, initialPin = null, onClose } = props;
  const [activePin, setActivePin] = useState<number | null>(initialPin);

  useEffect(() => {
    setActivePin(initialPin);
  }, [slide?.id, initialPin]);

  useEffect(() => {
    if (slide === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [slide, onClose]);

  if (slide === null) return null;

  const highlightedPin = slide.pins.some((item) => item.num === activePin) ? activePin : null;
  const togglePin = (pinNum: number) => {
    setActivePin((prev) => (prev === pinNum ? null : pinNum));
  };

  return (
    <div
      className="guide-lightbox-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="guide-lightbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`${slide.title} 크게 보기`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="guide-lightbox-head">
          <div className="guide-slide-meta">
            <strong className="guide-slide-title">{slide.title}</strong>
            <p className="guide-slide-caption">{slide.caption}</p>
          </div>
          <button
            type="button"
            className="guide-slide-btn guide-lightbox-close"
            aria-label="라이트박스 닫기"
            onClick={onClose}
          >
            ✕ 닫기
          </button>
        </div>

        <SlidePinStage
          slide={slide}
          highlightedPin={highlightedPin}
          onHighlightPin={setActivePin}
          onTogglePin={togglePin}
        />

        <SlidePinLegend
          slide={slide}
          highlightedPin={highlightedPin}
          onHighlightPin={setActivePin}
          onTogglePin={togglePin}
        />
      </div>
    </div>
  );
}

function initialActiveId(id: GuideViewProps['initialSectionId']): string | null {
  if (typeof id !== 'string' || id === 'all') return null;
  return id;
}

function collectSectionOffsets(body: HTMLElement): GuideSectionOffset[] {
  const nodes = body.querySelectorAll<HTMLElement>('[data-guide-section]');
  const offsets: GuideSectionOffset[] = [];
  nodes.forEach((node) => {
    const id = node.getAttribute('data-guide-section');
    if (id === null || id.length === 0) return;
    offsets.push({ id, top: node.offsetTop });
  });
  return offsets;
}

export function GuideView(props: GuideViewProps) {
  const [trackId, setTrackId] = useState<GuideTrackId>(props.initialTrack ?? 'how-to-use');
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [activeId, setActiveId] = useState<string | null>(() => initialActiveId(props.initialSectionId));
  const [slideIndices, setSlideIndices] = useState<Record<string, number>>({});
  const [lightbox, setLightbox] = useState<{ readonly slide: GuideSlide; readonly pin: number | null } | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const tocRef = useRef<HTMLElement | null>(null);
  const spyLockUntilRef = useRef(0);

  const track = getGuideTrack(trackId);
  const sections = useMemo(() => parseGuideSections(track.source), [track.source]);
  const filtered = useMemo(() => filterGuideSections(sections, query), [sections, query]);
  const searching = query.trim().length > 0;
  const visible = searching ? filtered : sections;
  const resolvedActiveId = visible.some((section) => section.id === activeId)
    ? activeId
    : (visible[0]?.id ?? null);

  const scrollBodyTop = () => {
    const el = bodyRef.current;
    if (el !== null && typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
  };

  const selectTrack = (nextId: GuideTrackId) => {
    if (nextId === trackId) return;
    setTrackId(nextId);
    setQuery('');
    setActiveId(null);
    setSlideIndices({});
    setLightbox(null);
    scrollBodyTop();
  };

  const selectSection = (nextId: string) => {
    setActiveId(nextId);
    setSlideIndices((prev) => (prev[nextId] ? { ...prev, [nextId]: 0 } : prev));
    const body = bodyRef.current;
    if (body === null) return;
    const target = body.querySelector<HTMLElement>(`[data-guide-section="${nextId}"]`);
    if (target === null || typeof body.scrollTo !== 'function') return;
    spyLockUntilRef.current = Date.now() + SCROLL_SPY_LOCK_MS;
    body.scrollTo({ top: Math.max(0, target.offsetTop), behavior: 'smooth' });
  };

  const onBodyScroll = (event: { readonly currentTarget: HTMLDivElement }) => {
    if (Date.now() < spyLockUntilRef.current) return;
    const el = event.currentTarget;
    const next = resolveActiveGuideSectionId({
      sections: collectSectionOffsets(el),
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
    if (next !== null && next !== activeId) setActiveId(next);
  };

  const clearQuery = () => setQuery('');

  useEffect(() => {
    const nav = tocRef.current;
    if (nav === null || resolvedActiveId === null) return;
    const btn = nav.querySelector<HTMLElement>(`[data-guide-toc="${resolvedActiveId}"]`);
    if (btn !== null && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest' });
    }
  }, [resolvedActiveId]);

  const originalIndex = new Map<string, number>();
  sections.forEach((section, index) => originalIndex.set(section.id, index));
  const showJourneyBar = trackId === 'how-to-use' && !searching && sections.length > 1;
  const showStepNav = trackId === 'how-to-use' && !searching && visible.length > 1;
  const rawActiveIndex = resolvedActiveId === null
    ? 0
    : sections.findIndex((section) => section.id === resolvedActiveId);
  const activeIndex = rawActiveIndex >= 0 ? rawActiveIndex : 0;

  return (
    <div className={`page guide-page${props.embedded === true ? ' is-embedded' : ''}`}>
      <header className="guide-header">
        <div className="guide-head-text">
          {props.embedded === true ? (
            <h3 className="page-title">📖 사용 가이드</h3>
          ) : (
            <h1 className="page-title">📖 사용 가이드</h1>
          )}
          <p className="small muted guide-subtitle">{track.description}</p>
        </div>
        <div className="guide-tabs" role="tablist" aria-label="가이드 트랙">
          {GUIDE_TRACKS.map((item) => {
            const active = item.id === trackId;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`guide-tab${active ? ' active' : ''}`}
                onClick={() => selectTrack(item.id)}
              >
                {item.icon} {item.label}
              </button>
            );
          })}
        </div>
        <div className="guide-search" role="search">
          <input
            type="search"
            className="guide-search-input"
            aria-label="챕터 검색"
            placeholder="챕터 검색 (예: Ctrl+Enter, E-STOP, Google OTP)"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className="guide-search-count mono" aria-live="polite">
            {filtered.length} / {sections.length} 챕터
          </span>
          <button type="button" className="guide-search-clear" disabled={query.length === 0} onClick={clearQuery}>
            초기화
          </button>
        </div>
      </header>

      {showJourneyBar ? (
        <nav className="guide-journey-bar" aria-label="튜토리얼 단계 여정">
          <div className="guide-journey-steps">
            {sections.map((section, index) => {
              const isActive = resolvedActiveId === section.id;
              const isVisited = index < activeIndex;
              const label = extractJourneyStepLabel(section.title, index);
              return (
                <button
                  key={section.id}
                  type="button"
                  className={`guide-journey-step${isActive ? ' is-active' : ''}${isVisited ? ' is-visited' : ''}`}
                  aria-current={isActive ? 'step' : undefined}
                  title={section.title}
                  onClick={() => selectSection(section.id)}
                >
                  <span className="guide-journey-num mono">{index + 1}</span>
                  <span className="guide-journey-label">{label}</span>
                </button>
              );
            })}
          </div>
          <span className="guide-journey-progress mono" aria-live="polite">
            {activeIndex + 1} / {sections.length}단계
          </span>
        </nav>
      ) : null}

      <div className="guide-layout">
        <nav className="guide-toc" aria-label="챕터 목차" ref={tocRef}>
          <div className="guide-toc-heading">
            <span className="guide-toc-title">목차</span>
            <span className="guide-toc-num mono">{visible.length}</span>
          </div>
          {filtered.map((section: GuideSection) => {
            const active = resolvedActiveId === section.id;
            const number = (originalIndex.get(section.id) ?? 0) + 1;
            return (
              <button
                key={section.id}
                type="button"
                className={`guide-toc-item${active ? ' active' : ''}`}
                aria-current={active ? 'true' : undefined}
                data-guide-toc={section.id}
                title={section.title}
                onClick={() => selectSection(section.id)}
              >
                <span className="guide-toc-num mono">{String(number).padStart(2, '0')}</span>
                <span className="guide-toc-title">{section.title}</span>
              </button>
            );
          })}
        </nav>

        <div className="guide-body" ref={bodyRef} onScroll={onBodyScroll}>
          {searching && filtered.length === 0 ? (
            <div className="guide-empty" role="status">
              <strong>‘{query.trim()}’와 일치하는 챕터가 없습니다.</strong>
              <span className="small muted">다른 키워드로 검색하거나 [초기화]를 눌러 전체 목차로 돌아가세요.</span>
            </div>
          ) : (
            visible.map((section, index) => {
              const sectionSlides = getSlidesForGuideSection(trackId, section.id);
              const sectionSlideIndex = slideIndices[section.id] ?? 0;
              const prevSection = index > 0 ? visible[index - 1]! : null;
              const nextSection = index < visible.length - 1 ? visible[index + 1]! : null;
              return (
                <article
                  key={section.id}
                  data-guide-section={section.id}
                  className="guide-section"
                >
                  <GuideSlideCarousel
                    slides={sectionSlides}
                    activeIndex={sectionSlideIndex}
                    sectionTitle={section.title}
                    onChangeIndex={(next) => setSlideIndices((prev) => ({ ...prev, [section.id]: next }))}
                    onOpenLightbox={(slide, pin) => setLightbox({ slide, pin })}
                  />
                  <MarkdownView source={sectionToMarkdown(section)} className="md guide-md" />
                  {showStepNav ? (
                    <div className="guide-step-nav" aria-label="단계 이동">
                      {prevSection !== null ? (
                        <button
                          type="button"
                          className="guide-step-btn is-prev"
                          onClick={() => selectSection(prevSection.id)}
                        >
                          ← 이전 단계 · {extractJourneyStepLabel(prevSection.title, index - 1)}
                        </button>
                      ) : (
                        <span className="guide-step-spacer" aria-hidden="true" />
                      )}
                      {nextSection !== null ? (
                        <button
                          type="button"
                          className="guide-step-btn is-next"
                          onClick={() => selectSection(nextSection.id)}
                        >
                          다음 단계 · {extractJourneyStepLabel(nextSection.title, index + 1)} →
                        </button>
                      ) : (
                        <span className="guide-step-complete">
                          ✓ 튜토리얼 완주 · 상세 사전은 제품 사용설명서 탭에서 확인하세요
                        </span>
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })
          )}
        </div>
      </div>

      <GuideSlideLightbox
        slide={lightbox?.slide ?? null}
        initialPin={lightbox?.pin ?? null}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}
