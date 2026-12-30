/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 공용 카드 그리드 (PC · 태블릿 · 모바일).
 * - IntersectionObserver로 가시 카드에만 `data-in-view="true"`를 부여해 오프스크린 애니메이션 GPU 부하 차단.
 * - DEC-33 준수: 인라인 스타일 속성 0건.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type {
  DesignLexiconPackId,
  LexiconInsertMode,
  LexiconTerm,
} from '../../logic/design-lexicon';
import { PackPreviewRouter } from './previews/PackPreviewRouter';
import '../../styles/v22-design-lexicon.css';

export interface DesignLexiconCardGridProps {
  readonly terms: readonly LexiconTerm[];
  readonly packId: DesignLexiconPackId;
  readonly mobile?: boolean;
  readonly reducedMotion?: boolean;
  readonly focusedIndex?: number;
  readonly audioMuted?: boolean;
  readonly onSelect: (term: LexiconTerm, mode: LexiconInsertMode) => void;
}

function preventFocusLoss(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

export function DesignLexiconCardGrid({
  terms,
  packId,
  mobile = false,
  reducedMotion = false,
  focusedIndex = -1,
  audioMuted = true,
  onSelect,
}: DesignLexiconCardGridProps) {
  const supportsObserver = typeof IntersectionObserver !== 'undefined';
  const [inViewIds, setInViewIds] = useState<ReadonlySet<string>>(() => new Set());
  const cardNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (!supportsObserver) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setInViewIds((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const termId = (entry.target as HTMLElement).dataset.termId;
            if (!termId) continue;
            if (entry.isIntersecting) {
              if (!next.has(termId)) {
                next.add(termId);
                changed = true;
              }
            } else if (next.has(termId)) {
              next.delete(termId);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { threshold: 0.05 },
    );

    observerRef.current = observer;
    for (const node of cardNodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [supportsObserver, terms]);

  // 키보드 포커스 이동 시 활성 카드를 뷰포트 내로 스크롤
  useEffect(() => {
    if (focusedIndex < 0 || focusedIndex >= terms.length) return;
    const focusedTerm = terms[focusedIndex];
    if (!focusedTerm) return;
    const node = cardNodesRef.current.get(focusedTerm.id);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [focusedIndex, terms]);

  const registerCardRef = useCallback(
    (termId: string) => (node: HTMLDivElement | null) => {
      const map = cardNodesRef.current;
      const prevNode = map.get(termId);
      if (prevNode && prevNode !== node) {
        observerRef.current?.unobserve(prevNode);
      }
      if (node) {
        map.set(termId, node);
        observerRef.current?.observe(node);
      } else {
        map.delete(termId);
      }
    },
    [],
  );

  return (
    <div
      className={`dlx-grid is-compact-row${mobile ? ' is-mobile' : ''}`}
      role="listbox"
      aria-label="추천 용어 목록"
      data-pack-id={packId}
      data-rows="1"
      data-reduced-motion={reducedMotion ? 'true' : undefined}
    >
      {terms.map((term, index) => {
        const isFocused = index === focusedIndex;
        const isInView = !supportsObserver || inViewIds.has(term.id);

        return (
          <div
            key={term.id}
            ref={registerCardRef(term.id)}
            role="option"
            aria-selected={isFocused}
            data-term-id={term.id}
            data-in-view={isInView ? 'true' : 'false'}
            className={`dlx-card${isFocused ? ' is-focused' : ''}`}
          >
            <button
              type="button"
              className="dlx-card-main"
              onMouseDown={preventFocusLoss}
              onClick={(event) => onSelect(term, event.shiftKey ? 'append' : 'replace')}
            >
              <div className="dlx-card-preview-box">
                <PackPreviewRouter
                  packId={term.packId}
                  previewId={term.previewId}
                  audioPresetId={term.audioPresetId}
                  audioMuted={audioMuted}
                />
              </div>
              <span className="dlx-card-title">{term.labelKo}</span>
              <span className="dlx-card-en">{term.labelEn}</span>
              <span className="dlx-card-summary">{term.summaryKo}</span>
            </button>
            <div className="dlx-card-actions">
              <button
                type="button"
                className="dlx-card-append-btn"
                aria-label={`${term.labelKo} 문장 끝에 추가`}
                onMouseDown={preventFocusLoss}
                onClick={() => onSelect(term, 'append')}
              >
                + 추가
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
