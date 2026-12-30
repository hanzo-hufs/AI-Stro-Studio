/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 모바일 전용 스와이프 Bottom Sheet.
 * - 상단 핸들 하향 스와이프(>= 72px), 백드롭 탭, Android 뒤로가기(LIFO) 닫기 지원.
 * - DEC-33 준수: 인라인 스타일 속성 0건.
 */
import { useEffect, useRef } from 'react';
import type { MouseEvent, TouchEvent } from 'react';
import type {
  LexiconCategoryId,
  LexiconInsertMode,
  LexiconMatch,
  LexiconTerm,
} from '../../logic/design-lexicon';
import { registerAndroidBackHandler } from '../../remote/android-back';
import { DesignLexiconCardGrid } from './DesignLexiconCardGrid';
import { stopLexiconAudioSafely } from './previews/PackPreviewRouter';
import '../../styles/v22-design-lexicon.css';

const SWIPE_CLOSE_THRESHOLD_PX = 72;

export interface DesignLexiconBottomSheetProps {
  readonly open: boolean;
  readonly matches: readonly LexiconMatch[];
  readonly activeMatch: LexiconMatch | null;
  readonly terms: readonly LexiconTerm[];
  readonly reducedMotion?: boolean;
  readonly audioMuted?: boolean;
  readonly onToggleAudioMute: () => void;
  readonly onSwitchCategory: (categoryId: LexiconCategoryId) => void;
  readonly onSelect: (term: LexiconTerm, mode: LexiconInsertMode) => void;
  readonly onClose: () => void;
}

export function DesignLexiconBottomSheet({
  open,
  matches,
  activeMatch,
  terms,
  reducedMotion = false,
  audioMuted = true,
  onToggleAudioMute,
  onSwitchCategory,
  onSelect,
  onClose,
}: DesignLexiconBottomSheetProps) {
  const touchStartYRef = useRef<number | null>(null);
  const dragDeltaYRef = useRef<number>(0);
  const wasAudioActiveRef = useRef<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isVisible = open && activeMatch !== null;
  const isAudioPack = isVisible && activeMatch.packId === 'audio-haptics';
  const hasMoreRows = terms.length > 2;

  // Android 하드웨어/제스처 뒤로가기 LIFO 등록 (열려 있을 때 시트만 닫기)
  useEffect(() => {
    if (!isVisible) return;
    return registerAndroidBackHandler(() => {
      onCloseRef.current();
      return true;
    });
  }, [isVisible]);

  // 외장 키보드 Escape 닫기 지원
  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isVisible]);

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

  if (!isVisible || !activeMatch) return null;

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) {
      onClose();
    }
  };

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    touchStartYRef.current = touch ? touch.clientY : null;
    dragDeltaYRef.current = 0;
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null) return;
    const touch = event.touches[0];
    if (!touch) return;
    dragDeltaYRef.current = touch.clientY - touchStartYRef.current;
  };

  const handleTouchEnd = () => {
    const delta = dragDeltaYRef.current;
    touchStartYRef.current = null;
    dragDeltaYRef.current = 0;
    if (delta >= SWIPE_CLOSE_THRESHOLD_PX) {
      onClose();
    }
  };

  return (
    <div className="dlx-sheet-backdrop" onClick={handleBackdropClick}>
      <div
        className="dlx-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`${activeMatch.categoryLabel} 용어 선택`}
        data-surface="solid"
        data-rows="1"
        data-reduced-motion={reducedMotion ? 'true' : undefined}
      >
        <div
          className="dlx-sheet-handle-area"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
        >
          <span className="dlx-sheet-handle" aria-hidden="true" />
        </div>

        <div className="dlx-picker-head">
          <div className="dlx-picker-title-group">
            <span className="dlx-picker-title">{activeMatch.categoryLabel}</span>
            <span className="dlx-picker-sub">
              감지: “{activeMatch.matchedText}” · 탭 치환 / [+ 추가] 덧붙이기
            </span>
          </div>
          <div className="dlx-picker-controls">
            {isAudioPack && (
              <button
                type="button"
                className={`dlx-audio-toggle${audioMuted ? '' : ' is-unmuted'}`}
                aria-pressed={!audioMuted}
                onClick={onToggleAudioMute}
              >
                {audioMuted ? '🔇 음소거' : '🔊 미리듣기'}
              </button>
            )}
            <button
              type="button"
              className="dlx-picker-close"
              aria-label="용어 선택 시트 닫기"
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
            mobile
            reducedMotion={reducedMotion}
            audioMuted={audioMuted}
            onSelect={onSelect}
          />
        </div>

        <div className="dlx-picker-foot">
          <span>스와이프·바깥 탭 닫기</span>
          <span>{hasMoreRows ? `${terms.length}종 · 스크롤로 더 보기` : `${terms.length}종`}</span>
        </div>
      </div>
    </div>
  );
}
