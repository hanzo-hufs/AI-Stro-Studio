/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 입력창 상단 제안 칩 바 (PC · 태블릿 · 모바일 공용).
 * DEC-33 준수: 인라인 스타일 속성 0건.
 */
import type { MouseEvent } from 'react';
import type { LexiconCategoryId, LexiconMatch } from '../../logic/design-lexicon';
import '../../styles/v22-design-lexicon.css';

export interface DesignLexiconChipBarProps {
  readonly matches: readonly LexiconMatch[];
  readonly activeCategoryId?: LexiconCategoryId | null;
  readonly touchMode?: boolean;
  readonly getTermCount?: (categoryId: LexiconCategoryId) => number;
  readonly onToggleCategory: (categoryId: LexiconCategoryId) => void;
  readonly onDismissCategory: (categoryId: LexiconCategoryId) => void;
  readonly onDismissAll: () => void;
}

function preventFocusLoss(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

export function DesignLexiconChipBar({
  matches,
  activeCategoryId = null,
  touchMode = false,
  getTermCount,
  onToggleCategory,
  onDismissCategory,
  onDismissAll,
}: DesignLexiconChipBarProps) {
  if (matches.length === 0) return null;

  return (
    <div
      className={`dlx-chip-bar${touchMode ? ' is-touch' : ''}`}
      role="region"
      aria-label="디자인·전문 용어 제안"
    >
      <span className="dlx-chip-bar-label">용어 제안</span>
      <div className="dlx-chip-list">
        {matches.map((match) => {
          const isActive = activeCategoryId === match.categoryId;
          const count = getTermCount ? getTermCount(match.categoryId) : 0;
          return (
            <div
              key={match.categoryId}
              className={`dlx-chip-item${isActive ? ' is-active' : ''}`}
            >
              <button
                type="button"
                className="dlx-chip-btn"
                aria-expanded={isActive}
                aria-haspopup="dialog"
                onMouseDown={preventFocusLoss}
                onClick={() => onToggleCategory(match.categoryId)}
              >
                <span>{match.categoryLabel}</span>
                {count > 0 && <span className="dlx-chip-count">{count}</span>}
              </button>
              <button
                type="button"
                className="dlx-chip-dismiss"
                aria-label={`${match.categoryLabel} 제안 숨기기`}
                onMouseDown={preventFocusLoss}
                onClick={() => onDismissCategory(match.categoryId)}
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="dlx-bar-dismiss-all"
        onMouseDown={preventFocusLoss}
        onClick={onDismissAll}
      >
        닫기
      </button>
    </div>
  );
}
