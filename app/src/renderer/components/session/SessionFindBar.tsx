import { useEffect, useRef, type KeyboardEvent } from 'react';

interface Props {
  readonly query: string;
  readonly current: number;
  readonly total: number;
  readonly onQuery: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}

export function SessionFindBar({ query, current, total, onQuery, onPrevious, onNext, onClose }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) onPrevious();
      else onNext();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const countText = query.length === 0 ? '찾기' : total === 0 ? '0/0' : `${current + 1}/${total}`;

  return (
    <div className="session-find-bar" role="search" aria-label="세션 대화 찾기">
      <input
        ref={inputRef}
        className="session-find-input"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="대화 검색어"
        placeholder="대화에서 찾기"
      />
      <span className="session-find-count" aria-live="polite">{countText}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onPrevious} aria-label="이전 검색 결과">↑</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onNext} aria-label="다음 검색 결과">↓</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="찾기 닫기">×</button>
    </div>
  );
}
