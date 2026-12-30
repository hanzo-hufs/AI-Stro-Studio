/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) PC · 태블릿 공용 앵커 Popover.
 * - 키보드 화살표(←↑↓→)·Enter·Escape 탐색, 오디오 팩 음소거 토글(기본 음소거) 및 닫힘 시 오디오 정리.
 * - DEC-33 준수: 인라인 스타일 속성 0건.
 */
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type {
  LexiconCategoryId,
  LexiconInsertMode,
  LexiconMatch,
  LexiconTerm,
} from '../../logic/design-lexicon';
import { DesignLexiconCardGrid } from './DesignLexiconCardGrid';
import { stopLexiconAudioSafely } from './previews/PackPreviewRouter';
import '../../styles/v22-design-lexicon.css';

export interface DesignLexiconPopoverProps {
  readonly open: boolean;
  readonly matches: readonly LexiconMatch[];
  readonly activeMatch: LexiconMatch | null;
  readonly terms: readonly LexiconTerm[];
  readonly compact?: boolean;
  readonly reducedMotion?: boolean;
  readonly audioMuted?: boolean;
  readonly onToggleAudioMute: () => void;
  readonly onSwitchCategory: (categoryId: LexiconCategoryId) => void;
  readonly onSelect: (term: LexiconTerm, mode: LexiconInsertMode) => void;
  readonly onClose: () => void;
}

function preventFocusLoss(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

export function DesignLexiconPopover({
  open,
  matches,
  activeMatch,
  terms,
  compact = false,
  reducedMotion = false,
  audioMuted = true,
  onToggleAudioMute,
  onSwitchCategory,
  onSelect,
  onClose,
}: DesignLexiconPopoverProps) {
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const wasAudioActiveRef = useRef<boolean>(false);

  const isVisible = open && activeMatch !== null;
  const isAudioPack = isVisible && activeMatch.packId === 'audio-haptics';
  const rowCols = compact ? 2 : 3;
  const hasMoreRows = terms.length > rowCols;

  // 카테고리 전환 또는 열림 시 키보드 포커스 첫 카드로 초기화
  useEffect(() => {
    setFocusedIndex(0);
  }, [open, activeMatch?.categoryId]);

  // 오디오 팩 닫힘/이탈/음소거 전환 시 재생 중인 사운드·진동 정리
  useEffect(() => {
    if (isAudioPack) {
      wasAudioActiveRef.current = true;
      if (audioMuted) {
        stopLexiconAudioSafely();
      }
      return;
    }
    if (wasAudioActiveRef.current) {
      wasAudioActiveRef.current = false;
      stopLexiconAudioSafely();
    }
  }, [isAudioPack, audioMuted]);

  useEffect(
    () => () => {
      if (wasAudioActiveRef.current) {
        wasAudioActiveRef.current = false;
        stopLexiconAudioSafely();
      }
    },
    [],
  );

  // 키보드 탐색 (Escape, ArrowRight/Left/Down/Up, Enter)
  useEffect(() => {
    if (!isVisible) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (terms.length === 0) return;
      const cols = compact ? 2 : 3;

      switch (event.key) {
        case 'ArrowRight': {
          event.preventDefault();
          setFocusedIndex((prev) => (prev + 1) % terms.length);
          break;
        }
        case 'ArrowLeft': {
          event.preventDefault();
          setFocusedIndex((prev) => (prev - 1 + terms.length) % terms.length);
          break;
        }
        case 'ArrowDown': {
          event.preventDefault();
          setFocusedIndex((prev) => Math.min(terms.length - 1, prev + cols));
          break;
        }
        case 'ArrowUp': {
          event.preventDefault();
          setFocusedIndex((prev) => Math.max(0, prev - cols));
          break;
        }
        case 'Enter': {
          if (event.isComposing) return;
          const selected = terms[focusedIndex];
          if (!selected) return;
          event.preventDefault();
          event.stopPropagation();
          onSelect(selected, event.shiftKey ? 'append' : 'replace');
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isVisible, terms, compact, focusedIndex, onSelect, onClose]);

  if (!isVisible || !activeMatch) return null;

  return (
    <div
      className={`dlx-popover${compact ? ' is-compact' : ''}`}
      role="dialog"
      aria-label={`${activeMatch.categoryLabel} 용어 선택`}
      data-surface="solid"
      data-rows="1"
      data-reduced-motion={reducedMotion ? 'true' : undefined}
    >
      <div className="dlx-picker-head">
        <div className="dlx-picker-title-group">
          <span className="dlx-picker-title">{activeMatch.categoryLabel}</span>
          <span className="dlx-picker-sub">
            감지: “{activeMatch.matchedText}” · 클릭 치환 / Shift+클릭 추가
          </span>
        </div>
        <div className="dlx-picker-controls">
          {isAudioPack && (
            <button
              type="button"
              className={`dlx-audio-toggle${audioMuted ? '' : ' is-unmuted'}`}
              aria-pressed={!audioMuted}
              onMouseDown={preventFocusLoss}
              onClick={onToggleAudioMute}
            >
              {audioMuted ? '🔇 음소거' : '🔊 미리듣기'}
            </button>
          )}
          <button
            type="button"
            className="dlx-picker-close"
            aria-label="용어 선택 창 닫기"
            onMouseDown={preventFocusLoss}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </div>

      {matches.length > 1 && (
        <div className="dlx-picker-tabs" role="tablist" aria-label="감지된 용어 카테고리">
          {matches.map((match) => {
            const isActive = match.categoryId === activeMatch.categoryId;
            return (
              <button
                key={match.categoryId}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`dlx-picker-tab${isActive ? ' is-active' : ''}`}
                onMouseDown={preventFocusLoss}
                onClick={() => onSwitchCategory(match.categoryId)}
              >
                {match.categoryLabel}
              </button>
            );
          })}
        </div>
      )}

      <div className="dlx-picker-body is-single-row-scroll" data-rows="1">
        <DesignLexiconCardGrid
          terms={terms}
          packId={activeMatch.packId}
          reducedMotion={reducedMotion}
          focusedIndex={focusedIndex}
          audioMuted={audioMuted}
          onSelect={onSelect}
        />
      </div>

      <div className="dlx-picker-foot">
        <span>←↑↓→ 이동 · Enter 치환 · Esc 닫기</span>
        <span>{hasMoreRows ? `${terms.length}종 · 스크롤로 더 보기` : `${terms.length}종`}</span>
      </div>
    </div>
  );
}
