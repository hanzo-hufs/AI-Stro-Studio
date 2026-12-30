/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 공용 상태 훅 (PC · 태블릿 · 모바일).
 * - 마스터 OFF 또는 활성 팩 0개일 때 `loadActivePackCatalogs`를 절대 호출하지 않는다(초기 번들 0KB).
 * - 180ms 디바운스(한글 IME 조합 중에도 읽기 전용 감지) + 삽입만 조합 완료 뒤로 보류 + scopeKey/빈 텍스트 시 dismissed 자동 초기화.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  DISMISSED_ALL_SENTINEL,
  applyLexiconTerm,
  compileLexiconIndex,
  detectDesignLexiconMatches,
  loadActivePackCatalogs,
} from '../../logic/design-lexicon';
import type {
  AppliedLexiconTerm,
  CompiledLexiconIndex,
  DesignLexiconPackId,
  LexiconCategoryId,
  LexiconDismissedKey,
  LexiconInsertMode,
  LexiconMatch,
  LexiconTerm,
} from '../../logic/design-lexicon';

const DETECT_DEBOUNCE_MS = 180;
const EMPTY_MATCHES: readonly LexiconMatch[] = [];
const EMPTY_TERMS: readonly LexiconTerm[] = [];

export interface UseDesignLexiconOptions {
  readonly enabled: boolean;
  readonly packs: readonly DesignLexiconPackId[];
  readonly text: string;
  readonly cursor: number;
  readonly scopeKey: string; // 부서·세션 변경 시 dismissed 초기화
  readonly suppressed?: boolean; // 슬래시·멘션 팝업 열림 또는 readonly 시 숨김
  readonly isComposing?: () => boolean; // 한글 IME 조합 중에는 용어 삽입만 보류
}

export interface UseDesignLexiconResult {
  readonly matches: readonly LexiconMatch[];
  readonly openCategoryId: LexiconCategoryId | null;
  readonly activeMatch: LexiconMatch | null;
  readonly activeTerms: readonly LexiconTerm[];
  readonly isAudioPackActive: boolean;
  readonly muted: boolean;
  readonly setMuted: Dispatch<SetStateAction<boolean>>;
  readonly openCategory: (id: LexiconCategoryId) => void;
  readonly toggleCategory: (id: LexiconCategoryId) => void;
  readonly closePicker: () => void;
  readonly dismissCategory: (id: LexiconCategoryId) => void;
  readonly dismissAll: () => void;
  readonly selectTerm: (
    term: LexiconTerm,
    mode: LexiconInsertMode,
    onApply: (result: AppliedLexiconTerm, term: LexiconTerm) => void,
  ) => void;
  readonly getCategoryTermCount: (id: LexiconCategoryId) => number;
}

export function useDesignLexicon({
  enabled,
  packs,
  text,
  cursor,
  scopeKey,
  suppressed = false,
  isComposing,
}: UseDesignLexiconOptions): UseDesignLexiconResult {
  const [compiledIndex, setCompiledIndex] = useState<CompiledLexiconIndex | null>(null);
  const [rawMatches, setRawMatches] = useState<readonly LexiconMatch[]>(EMPTY_MATCHES);
  const [openCategoryId, setOpenCategoryId] = useState<LexiconCategoryId | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<LexiconDismissedKey>>(() => new Set());
  const [muted, setMuted] = useState<boolean>(true);

  const isComposingRef = useRef(isComposing);
  isComposingRef.current = isComposing;

  const textRef = useRef(text);
  textRef.current = text;

  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;

  const deferredText = useDeferredValue(text);
  const deferredCursor = useDeferredValue(cursor);

  const packsKey = enabled && packs.length > 0 ? packs.join('\u0000') : '';
  const isTextBlank = text.trim() === '';

  // 1. 활성 팩 사전 Lazy 로드 (enabled === false 또는 packs.length === 0이면 절대 미호출)
  useEffect(() => {
    if (!enabled || packsKey === '') {
      setCompiledIndex(null);
      setRawMatches(EMPTY_MATCHES);
      setOpenCategoryId(null);
      return;
    }

    const activePackIds = packsKey.split('\u0000') as DesignLexiconPackId[];
    let cancelled = false;

    void loadActivePackCatalogs(activePackIds)
      .then((chunks) => {
        if (!cancelled) {
          setCompiledIndex(compileLexiconIndex(chunks));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCompiledIndex(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, packsKey]);

  // 2. 부서·세션(scopeKey) 변경 시 dismissed 초기화 및 피커 닫기
  useEffect(() => {
    setDismissed((prev) => (prev.size === 0 ? prev : new Set()));
    setOpenCategoryId(null);
    setRawMatches(EMPTY_MATCHES);
  }, [scopeKey]);

  // 3. 입력창이 비워지면 dismissed 초기화 및 피커 닫기
  useEffect(() => {
    if (!isTextBlank) return;
    setDismissed((prev) => (prev.size === 0 ? prev : new Set()));
    setOpenCategoryId(null);
    setRawMatches(EMPTY_MATCHES);
  }, [isTextBlank]);

  // 4. suppressed 상태 진입 시 즉시 피커 닫기 및 제안 숨김
  useEffect(() => {
    if (!suppressed) return;
    setOpenCategoryId(null);
    setRawMatches(EMPTY_MATCHES);
  }, [suppressed]);

  // 5. 180ms 디바운스 후 매처 실행. 감지는 입력값을 바꾸지 않으므로 IME 조합 중에도 실행한다
  // (Android 한글 키보드는 마지막 음절이 계속 조합 상태라 건너뛰면 도우미가 영영 뜨지 않는다).
  useEffect(() => {
    if (!enabled || suppressed || packsKey === '' || isTextBlank || compiledIndex === null) {
      setRawMatches(EMPTY_MATCHES);
      return;
    }

    if (dismissed.has(DISMISSED_ALL_SENTINEL)) {
      setRawMatches(EMPTY_MATCHES);
      return;
    }

    const timerId = globalThis.setTimeout(() => {
      const nextMatches = detectDesignLexiconMatches(deferredText, deferredCursor, compiledIndex, dismissed);
      setRawMatches(nextMatches);
    }, DETECT_DEBOUNCE_MS);

    return () => {
      globalThis.clearTimeout(timerId);
    };
  }, [enabled, suppressed, packsKey, isTextBlank, compiledIndex, deferredText, deferredCursor, dismissed]);

  // dismiss 즉시 반영 및 비활성/억제 시 빈 배열 보장
  const matches = useMemo<readonly LexiconMatch[]>(() => {
    if (!enabled || suppressed || packsKey === '' || isTextBlank) {
      return EMPTY_MATCHES;
    }
    if (dismissed.has(DISMISSED_ALL_SENTINEL)) {
      return EMPTY_MATCHES;
    }
    if (dismissed.size === 0) {
      return rawMatches;
    }
    const filtered = rawMatches.filter((m) => !dismissed.has(m.categoryId));
    return filtered.length === rawMatches.length ? rawMatches : filtered;
  }, [enabled, suppressed, packsKey, isTextBlank, dismissed, rawMatches]);

  const activeMatch = useMemo<LexiconMatch | null>(() => {
    if (openCategoryId === null) return null;
    return matches.find((m) => m.categoryId === openCategoryId) ?? null;
  }, [matches, openCategoryId]);

  const effectiveOpenCategoryId = activeMatch ? activeMatch.categoryId : null;

  useEffect(() => {
    if (openCategoryId !== null && activeMatch === null) {
      setOpenCategoryId(null);
    }
  }, [openCategoryId, activeMatch]);

  const activeTerms = useMemo<readonly LexiconTerm[]>(() => {
    if (!activeMatch || !compiledIndex) return EMPTY_TERMS;
    return compiledIndex.termsByCategory.get(activeMatch.categoryId) ?? EMPTY_TERMS;
  }, [activeMatch, compiledIndex]);

  const isAudioPackActive = activeMatch?.packId === 'audio-haptics';

  const openCategory = useCallback((id: LexiconCategoryId) => {
    setOpenCategoryId(id);
  }, []);

  const toggleCategory = useCallback((id: LexiconCategoryId) => {
    setOpenCategoryId((prev) => (prev === id ? null : id));
  }, []);

  const closePicker = useCallback(() => {
    setOpenCategoryId(null);
  }, []);

  const dismissCategory = useCallback((id: LexiconCategoryId) => {
    setDismissed((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setOpenCategoryId((prev) => (prev === id ? null : prev));
  }, []);

  const dismissAll = useCallback(() => {
    setDismissed((prev) => {
      if (prev.has(DISMISSED_ALL_SENTINEL)) return prev;
      const next = new Set(prev);
      next.add(DISMISSED_ALL_SENTINEL);
      return next;
    });
    setOpenCategoryId(null);
  }, []);

  const activeMatchRef = useRef(activeMatch);
  activeMatchRef.current = activeMatch;

  const matchesRef = useRef(matches);
  matchesRef.current = matches;

  const selectTerm = useCallback(
    (
      term: LexiconTerm,
      mode: LexiconInsertMode,
      onApply: (result: AppliedLexiconTerm, term: LexiconTerm) => void,
    ) => {
      const targetMatch =
        activeMatchRef.current ??
        matchesRef.current.find((m) => m.categoryId === term.categoryId) ??
        null;
      if (!targetMatch) return;

      const insert = () => {
        const result = applyLexiconTerm(
          textRef.current,
          targetMatch,
          term,
          mode,
          cursorRef.current,
        );
        onApply(result, term);

        setDismissed((prev) => {
          if (prev.has(targetMatch.categoryId)) return prev;
          const next = new Set(prev);
          next.add(targetMatch.categoryId);
          return next;
        });
        setOpenCategoryId(null);
      };
      // 조합 중 삽입은 뒤이은 IME 확정 입력에 덮일 수 있어 한 틱 뒤 최신 입력값에 적용한다.
      if (isComposingRef.current?.()) globalThis.setTimeout(insert, 0);
      else insert();
    },
    [],
  );

  const getCategoryTermCount = useCallback(
    (id: LexiconCategoryId): number => compiledIndex?.termsByCategory.get(id)?.length ?? 0,
    [compiledIndex],
  );

  return {
    matches,
    openCategoryId: effectiveOpenCategoryId,
    activeMatch,
    activeTerms,
    isAudioPackActive,
    muted,
    setMuted,
    openCategory,
    toggleCategory,
    closePicker,
    dismissCategory,
    dismissAll,
    selectTerm,
    getCategoryTermCount,
  };
}
