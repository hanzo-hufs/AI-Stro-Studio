/**
 * AI-Stro Beta 2.0.0 모바일 부서 대화창 열람 & 직접 개입 시트 (`DEC-564` · `DEC-33` 0위반)
 * 근거: docs/design/v2.0/mobile-office-view-draft.html
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { DesignLexiconPackId, RemoteQueuedChatItem } from '../../../../contracts/ipc-channels';
import type { TurnOrigin } from '../../../../contracts/protocol-engine';
import { resolveMobileDeskBadge, type MobileOfficeDeskStatus } from './MobileOfficeView';
import type { MobileDeviceTrustTier } from './MobileSettingsTab';
import { stripInjectedPluginContext, stripInternalBackendMarkers } from '../../logic/backend-markers';
import { registerAndroidBackHandler } from '../../remote/android-back';
import { loadVoiceBrainstormPrefs, subscribeVoiceBrainstormPrefs } from '../voice/voice-brainstorm-prefs';
import { formatPcChatTime } from '../../remote/pc-clock';
import {
  HANDOVER_BRIEF_LIMIT_LABEL,
  shouldFoldAppTurn,
  summarizeAppTurn,
  summarizeHandover,
} from '../../logic/chat-stream';
import { extractResearchCitations } from '../../logic/deep-research-viewer';
import { parsePreviewLinks, type PreviewLink } from '../../logic/preview-links';
import { createImeGuard, type ImeGuard } from '../../logic/ime';
import {
  DIRECT_INPUT_MAX,
  choiceDraftKey,
  clearChoiceDraft,
  formatDirectChoiceReply,
  getChoiceDraft,
  normalizeDirectInput,
  parseUserChoice,
  resolveChoiceSendValue,
  setChoiceDraft,
  type UserChoice,
  type UserChoiceOption,
} from '../../logic/user-choice';
import type { PreviewKind } from '../../../../contracts/preview-viewer';
import { MarkdownView } from '../common/MarkdownView';
import {
  MOBILE_IMAGE_MAX_COUNT,
  prepareMobileImageFile,
  type PreparedMobileImage,
} from '../../mobile/mobile-image-upload';
import { DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS } from '../../logic/settings';
import type { AppliedLexiconTerm, LexiconInsertMode, LexiconTerm } from '../../logic/design-lexicon';
import { DesignLexiconBottomSheet } from '../design-lexicon/DesignLexiconBottomSheet';
import { DesignLexiconChipBar } from '../design-lexicon/DesignLexiconChipBar';
import { useDesignLexicon } from '../design-lexicon/useDesignLexicon';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** 바닥에서 이 거리(px) 이상 위로 스크롤하면 자동 하단 추적을 멈추고 ↓ 맨 아래로 버튼을 표시한다. */
export const MOBILE_CHAT_BOTTOM_THRESHOLD_PX = 48;

export function isScrolledAwayFromBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  thresholdPx: number = MOBILE_CHAT_BOTTOM_THRESHOLD_PX,
): boolean {
  return scrollHeight - scrollTop - clientHeight > thresholdPx;
}

/** 자동 하단 고정을 다시 켜는 바닥 거리(px). */
export const CHAT_FOLLOW_RESUME_PX = 16;
/** 이보다 작은 상향 이동은 손 떨림·반올림으로 본다. */
const CHAT_SCROLL_UP_TOLERANCE_PX = 2;

export interface ChatScrollElement {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface ChatFollowController {
  readonly isFollowing: () => boolean;
  /** 진입·전환: 따라가는 중이면 즉시 + 2프레임 바닥 안정화(콜백 안에서 다시 검사한다). */
  readonly settle: (el: ChatScrollElement) => void;
  /** 스트리밍 갱신: 따라가는 중이고 손을 대지 않을 때만 단발 스크롤. */
  readonly follow: (el: ChatScrollElement) => void;
  /** `↓ 맨 아래로`·새 메시지 전송·화면 진입: 자동 고정을 다시 켠다. */
  readonly resume: (el: ChatScrollElement | null) => void;
  /** 이전 대화 추가처럼 코드가 위치를 옮긴 뒤 현재 위치를 기준으로 다시 맞춘다. */
  readonly sync: (el: ChatScrollElement) => void;
  readonly gestureStart: (el: ChatScrollElement) => void;
  readonly gestureEnd: (el: ChatScrollElement) => void;
  readonly wheel: (el: ChatScrollElement, deltaY: number) => void;
  readonly scrolled: (el: ChatScrollElement) => void;
  readonly cancel: () => void;
}

/**
 * 모바일·태블릿 공용 채팅 자동 하단 고정 제어(TASK-642).
 * 사용자의 터치·휠·상향 스크롤이 스트리밍 자동 스크롤보다 항상 우선한다.
 */
export function createChatFollowController(
  onFollowingChange: (following: boolean) => void,
  initialFollowing = true,
): ChatFollowController {
  let following = initialFollowing;
  let gestureTop: number | null = null;
  let gestureFromBottom = false;
  let lastTop = 0;
  let frame: number | null = null;

  const distance = (el: ChatScrollElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
  const cancel = () => {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = null;
  };
  const setFollowing = (next: boolean) => {
    following = next;
    onFollowingChange(next);
  };
  const release = () => {
    cancel();
    setFollowing(false);
  };
  const toBottom = (el: ChatScrollElement) => {
    el.scrollTop = el.scrollHeight;
    lastTop = el.scrollTop;
  };
  const follow = (el: ChatScrollElement) => {
    if (following && gestureTop === null) toBottom(el);
  };
  const settle = (el: ChatScrollElement) => {
    cancel();
    follow(el);
    if (typeof requestAnimationFrame !== 'function') return;
    frame = requestAnimationFrame(() => {
      follow(el);
      frame = requestAnimationFrame(() => {
        follow(el);
        frame = null;
      });
    });
  };

  return {
    isFollowing: () => following,
    settle,
    follow,
    cancel,
    resume(el) {
      gestureTop = null;
      setFollowing(true);
      if (el) settle(el);
    },
    sync(el) {
      lastTop = el.scrollTop;
      setFollowing(distance(el) <= CHAT_FOLLOW_RESUME_PX);
    },
    gestureStart(el) {
      cancel();
      gestureTop = el.scrollTop;
      gestureFromBottom = distance(el) <= CHAT_FOLLOW_RESUME_PX;
      lastTop = el.scrollTop;
    },
    gestureEnd(el) {
      if (gestureTop === null) return;
      const movedUp = el.scrollTop < gestureTop - CHAT_SCROLL_UP_TOLERANCE_PX && distance(el) > 1;
      gestureTop = null;
      if (movedUp) release();
      else if (gestureFromBottom) follow(el); // 바닥에서 누르고만 있던 동안 늘어난 본문을 따라간다.
    },
    wheel(el, deltaY) {
      if (deltaY < 0 && el.scrollHeight > el.clientHeight) release();
    },
    scrolled(el) {
      const delta = el.scrollTop - lastTop;
      lastTop = el.scrollTop;
      // 본문이 줄어 브라우저가 위치를 당긴 경우(바닥 거리 0)는 사용자의 상향 스크롤이 아니다.
      if (delta < -CHAT_SCROLL_UP_TOLERANCE_PX && distance(el) > 1) release();
      else if (delta > 0 && distance(el) <= CHAT_FOLLOW_RESUME_PX) setFollowing(true);
    },
  };
}

/** 스크롤 컨테이너에 그대로 펼쳐 붙이는 사용자 조작 핸들러. 터치 포인터는 touch 이벤트가 맡는다. */
export function chatGestureProps(
  controller: ChatFollowController,
): {
  readonly onTouchStart: (event: { readonly currentTarget: HTMLDivElement }) => void;
  readonly onTouchEnd: (event: { readonly currentTarget: HTMLDivElement }) => void;
  readonly onTouchCancel: (event: { readonly currentTarget: HTMLDivElement }) => void;
  readonly onPointerDown: (event: { readonly currentTarget: HTMLDivElement; readonly pointerType: string }) => void;
  readonly onPointerUp: (event: { readonly currentTarget: HTMLDivElement; readonly pointerType: string }) => void;
  readonly onPointerLeave: (event: { readonly currentTarget: HTMLDivElement; readonly pointerType: string }) => void;
  readonly onWheel: (event: { readonly currentTarget: HTMLDivElement; readonly deltaY: number }) => void;
} {
  const start = (event: { readonly currentTarget: HTMLDivElement }) => controller.gestureStart(event.currentTarget);
  const end = (event: { readonly currentTarget: HTMLDivElement }) => controller.gestureEnd(event.currentTarget);
  const endPointer = (event: { readonly currentTarget: HTMLDivElement; readonly pointerType: string }) => {
    if (event.pointerType !== 'touch') end(event);
  };
  return {
    onTouchStart: start,
    onTouchEnd: end,
    onTouchCancel: end,
    onPointerDown: (event) => {
      if (event.pointerType !== 'touch') start(event);
    },
    onPointerUp: endPointer,
    onPointerLeave: endPointer,
    onWheel: (event) => controller.wheel(event.currentTarget, event.deltaY),
  };
}

export function computePreservedScrollTop(
  prevScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
): number {
  return Math.max(0, prevScrollTop + (nextScrollHeight - prevScrollHeight));
}

export interface UseMobileChatScrollOptions {
  readonly scrollKey: string;
  readonly messages: readonly MobileDeptChatMessage[];
  readonly loading?: boolean;
  readonly autoScroll?: boolean;
  readonly active?: boolean;
  readonly onLoadMore?: () => void | Promise<void>;
  readonly initialShowJumpBottom?: boolean;
}

export interface UseMobileChatScrollResult {
  readonly logRef: RefObject<HTMLDivElement | null>;
  readonly showJumpBottom: boolean;
  readonly loadingMore: boolean;
  readonly handleScroll: () => void;
  readonly gestureProps: ReturnType<typeof chatGestureProps>;
  readonly jumpToBottom: () => void;
  readonly handleLoadMore: () => Promise<void>;
}

/**
 * Head 지휘 채팅 · 부서 대화 시트 공용 스크롤 제어 훅:
 * - 진입/전환/초기 이력 도착 시 즉시 + 2프레임 rAF 바닥 안정화
 * - 터치·상향 휠·상향 스크롤 즉시 자동 추적 중단 및 ↓ 맨 아래로 버튼 노출, 바닥 16px 이내로 내려오면 재개
 * - 스트리밍 갱신은 따라가는 중일 때만 단발 스크롤
 * - [이전 대화 더 보기] 호출 시 상단 추가분만큼 scrollTop 보정
 */
export function useMobileChatScroll({
  scrollKey,
  messages,
  loading = false,
  autoScroll = true,
  active = true,
  onLoadMore,
  initialShowJumpBottom = false,
}: UseMobileChatScrollOptions): UseMobileChatScrollResult {
  const logRef = useRef<HTMLDivElement | null>(null);
  const [showJumpBottom, setShowJumpBottom] = useState(initialShowJumpBottom);
  const [loadingMore, setLoadingMore] = useState(false);

  const followRef = useRef<ChatFollowController | null>(null);
  followRef.current ??= createChatFollowController(
    (following) => setShowJumpBottom(!following),
    !initialShowJumpBottom,
  );
  const follow = followRef.current;
  const prevKeyRef = useRef<string | null>(null);
  const prevLenRef = useRef(0);
  const prevActiveRef = useRef(false);
  const prependAnchorRef = useRef<{
    readonly firstId: string | undefined;
    readonly scrollTop: number;
    readonly scrollHeight: number;
  } | null>(null);

  useEffect(() => follow.cancel, [follow]);

  useIsomorphicLayoutEffect(() => {
    const el = logRef.current;
    const prevKey = prevKeyRef.current;
    const prevLen = prevLenRef.current;
    const wasActive = prevActiveRef.current;

    prevKeyRef.current = scrollKey;
    prevLenRef.current = messages.length;
    prevActiveRef.current = active;

    if (!active) return;

    const anchor = prependAnchorRef.current;
    if (el && anchor) {
      const firstId = messages[0]?.id;
      if (firstId !== anchor.firstId && anchor.firstId && messages.some((m) => m.id === anchor.firstId)) {
        el.scrollTop = computePreservedScrollTop(anchor.scrollTop, anchor.scrollHeight, el.scrollHeight);
        follow.sync(el);
        prependAnchorRef.current = null;
        return;
      }
      if (!loadingMore) {
        prependAnchorRef.current = null;
      }
    }

    const isSwitchOrEnter = prevKey !== scrollKey || !wasActive;
    const isInitialArrival = prevLen === 0 && messages.length > 0;
    if (isSwitchOrEnter || isInitialArrival) {
      follow.resume(el);
      return;
    }

    if (el && autoScroll !== false) follow.follow(el);
  }, [scrollKey, messages, loading, autoScroll, active, loadingMore, follow]);

  const handleScroll = useCallback(() => {
    if (logRef.current) follow.scrolled(logRef.current);
  }, [follow]);

  const jumpToBottom = useCallback(() => follow.resume(logRef.current), [follow]);

  const handleLoadMore = useCallback(async () => {
    if (!onLoadMore || loadingMore) return;
    const el = logRef.current;
    prependAnchorRef.current = el
      ? { firstId: messages[0]?.id, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight }
      : null;
    setLoadingMore(true);
    try {
      await onLoadMore();
    } finally {
      setLoadingMore(false);
    }
  }, [onLoadMore, loadingMore, messages]);

  return {
    logRef,
    showJumpBottom,
    loadingMore,
    handleScroll,
    gestureProps: chatGestureProps(follow),
    jumpToBottom,
    handleLoadMore,
  };
}

export interface MobileFoldedStep {
  readonly id?: string;
  readonly kind: 'thinking' | 'tool';
  readonly title: string;
  readonly detail?: string;
  readonly status?: string;
}

export interface MobileDeptChatMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  /** 마커 제거 전 원문 — USER-CHOICE·PREVIEW 파싱용(태블릿·모바일 공용). */
  readonly rawText?: string;
  /** 사용자 턴 출처('user' | 'handover' | 'chain' | 'kickoff' | 'approval-review' 등). */
  readonly origin?: string;
  readonly ts?: string;
  /** 단독 접힘 과정 항목인 경우('thinking' | 'tool'). 일반 응답에 과정이 함께 붙은 경우는 생략한다. */
  readonly foldedKind?: 'thinking' | 'tool';
  /** 이 응답(또는 단독 항목)에 연결된 생각 과정 원문(기본 접힘 `<details>`로 렌더). */
  readonly thinkingText?: string;
  /** 이 응답(또는 단독 항목)에 연결된 도구/작업 과정 단계 목록(기본 접힘 `<details>`로 렌더). */
  readonly foldedSteps?: readonly MobileFoldedStep[];
}

const CODE_FENCE_LINE_RE = /^\s*(`{3,}|~{3,})/;
const INLINE_THINKING_TAG_RE = /<(thinking|thought)>([\s\S]*?)<\/\1>/gi;

/**
 * 코드펜스 바깥의 `<thinking>...</thinking>` · `<thought>...</thought>` 블록을 분리한다.
 * 본문 텍스트와 추출된 생각 과정 텍스트를 각각 반환한다.
 */
export function extractInlineThinkingBlocks(text: string): {
  readonly visibleText: string;
  readonly thinkingText: string;
} {
  if (!text || (!text.includes('<thinking') && !text.includes('<thought') && !text.includes('<THINKING') && !text.includes('<THOUGHT'))) {
    return { visibleText: text, thinkingText: '' };
  }
  const lines = text.split(/\r?\n/);
  const segments: { fenced: boolean; lines: string[] }[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const match = CODE_FENCE_LINE_RE.exec(line);
    if (match) {
      const marker = match[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        segments.push({ fenced: true, lines: [line] });
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        segments[segments.length - 1]!.lines.push(line);
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    const last = segments[segments.length - 1];
    if (last && last.fenced === inFence) {
      last.lines.push(line);
    } else {
      segments.push({ fenced: inFence, lines: [line] });
    }
  }

  const thinkingParts: string[] = [];
  let extractedAny = false;
  const rebuilt = segments.map((seg) => {
    const raw = seg.lines.join('\n');
    if (seg.fenced) return raw;
    return raw.replace(INLINE_THINKING_TAG_RE, (_full, _tag: string, inner: string) => {
      extractedAny = true;
      const trimmed = inner.trim();
      if (trimmed) thinkingParts.push(trimmed);
      return '';
    });
  });

  if (!extractedAny) return { visibleText: text, thinkingText: '' };
  const visibleText = rebuilt
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    visibleText,
    thinkingText: thinkingParts.join('\n\n'),
  };
}

interface FoldedAppTurnMeta {
  readonly origin: string;
  readonly summaryLabel: string;
  readonly lines: number;
  readonly truncated: boolean;
  readonly body: string;
}

interface RenderableChatEntry {
  readonly id: string;
  readonly role: MobileDeptChatMessage['role'];
  readonly ts?: string;
  readonly visibleText: string;
  readonly thinkingText: string;
  readonly toolSteps: readonly MobileFoldedStep[];
  readonly previewLinks: readonly PreviewLink[];
  readonly userChoice?: UserChoice;
  readonly foldedAppTurn?: FoldedAppTurnMeta;
  readonly foldedOnly: boolean;
}

function normalizeRenderableMessages(messages: readonly MobileDeptChatMessage[]): readonly RenderableChatEntry[] {
  const entries: RenderableChatEntry[] = [];

  for (const msg of messages) {
    const rawSource = msg.rawText ?? msg.text;

    if (msg.role === 'user') {
      const cleanedUserText = stripInjectedPluginContext(rawSource);
      if (msg.origin === 'handover') {
        const summary = summarizeHandover(rawSource);
        entries.push({
          id: msg.id,
          role: 'user',
          ...(msg.ts ? { ts: msg.ts } : {}),
          visibleText: '',
          thinkingText: '',
          toolSteps: [],
          previewLinks: [],
          foldedAppTurn: {
            origin: 'handover',
            summaryLabel: summary.title ?? '인계 브리핑',
            lines: summary.lines,
            truncated: summary.truncated,
            body: cleanedUserText,
          },
          foldedOnly: false,
        });
        continue;
      }

      if (shouldFoldAppTurn(msg.origin, rawSource)) {
        const originForSummary = (msg.origin ?? 'chain') as TurnOrigin;
        const appSummary = summarizeAppTurn(originForSummary, rawSource);
        entries.push({
          id: msg.id,
          role: 'user',
          ...(msg.ts ? { ts: msg.ts } : {}),
          visibleText: '',
          thinkingText: '',
          toolSteps: [],
          previewLinks: [],
          foldedAppTurn: {
            origin: msg.origin ?? 'app',
            summaryLabel: appSummary.kindLabel,
            lines: appSummary.lines,
            truncated: false,
            body: cleanedUserText,
          },
          foldedOnly: false,
        });
        continue;
      }

      const visibleUserText = stripInternalBackendMarkers(cleanedUserText);
      entries.push({
        id: msg.id,
        role: 'user',
        ...(msg.ts ? { ts: msg.ts } : {}),
        visibleText: visibleUserText,
        thinkingText: '',
        toolSteps: [],
        previewLinks: [],
        foldedOnly: false,
      });
      continue;
    }

    const parsedChoice = msg.role === 'assistant' ? parseUserChoice(rawSource) : null;
    const markdownAfterChoice = parsedChoice ? parsedChoice.markdown : rawSource;
    const parsedPreview = msg.role === 'assistant'
      ? parsePreviewLinks(markdownAfterChoice)
      : { links: [] as readonly PreviewLink[], markdown: markdownAfterChoice };
    const previewLinks = parsedPreview.links.filter((link) => link.automatic || link.featured === true);
    const stripped = stripInternalBackendMarkers(msg.role === 'assistant' ? parsedPreview.markdown : msg.text);
    const extracted = msg.role === 'assistant'
      ? extractInlineThinkingBlocks(stripped)
      : { visibleText: stripped, thinkingText: '' };

    const thinkingParts: string[] = [];
    if (msg.thinkingText?.trim()) thinkingParts.push(msg.thinkingText.trim());
    if (extracted.thinkingText) thinkingParts.push(extracted.thinkingText);
    const thinkingText = thinkingParts.join('\n\n');
    const toolSteps = (msg.foldedSteps ?? []).filter((step) => step.kind === 'tool');
    const visibleText = extracted.visibleText;
    const foldedOnly = !visibleText.trim()
      && previewLinks.length === 0
      && !parsedChoice
      && (Boolean(thinkingText) || toolSteps.length > 0 || msg.foldedKind !== undefined);

    if (foldedOnly && !thinkingText && toolSteps.length === 0) continue;

    // 연속된 단독 작업 과정 항목은 PC와 동일하게 하나의 접힘 카드로 묶는다.
    const prev = entries[entries.length - 1];
    if (
      foldedOnly &&
      !thinkingText &&
      toolSteps.length > 0 &&
      prev &&
      prev.foldedOnly &&
      !prev.thinkingText &&
      prev.toolSteps.length > 0
    ) {
      entries[entries.length - 1] = {
        ...prev,
        toolSteps: [...prev.toolSteps, ...toolSteps],
        ...(msg.ts ? { ts: msg.ts } : {}),
      };
      continue;
    }

    entries.push({
      id: msg.id,
      role: msg.role,
      ...(msg.ts ? { ts: msg.ts } : {}),
      visibleText,
      thinkingText,
      toolSteps,
      previewLinks,
      ...(parsedChoice ? { userChoice: parsedChoice.choice } : {}),
      foldedOnly,
    });
  }

  return entries;
}

function MobileUserChoiceCard({
  choice,
  readOnly,
  onSendChoice,
}: {
  readonly choice: UserChoice;
  readonly readOnly: boolean;
  readonly onSendChoice?: (value: string) => void | Promise<void>;
}) {
  const inputId = useId();
  const draftKey = choiceDraftKey(choice);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState(() => getChoiceDraft(draftKey));
  const [failed, setFailed] = useState(false);
  /** 버튼과 직접 입력을 합쳐 한 번만 보낸다(렌더 전 연타 포함). */
  const sentRef = useRef(false);
  const imeRef = useRef<ImeGuard | null>(null);
  if (imeRef.current === null) imeRef.current = createImeGuard();
  const locked = readOnly || submitting || selectedId !== null || !onSendChoice;

  const send = async (value: string, id: string) => {
    if (locked || sentRef.current || !onSendChoice) return;
    sentRef.current = true;
    setSubmitting(true);
    setFailed(false);
    try {
      await onSendChoice(value);
      setSelectedId(id);
      clearChoiceDraft(draftKey);
      setDraft('');
    } catch {
      sentRef.current = false;
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  const sendDirect = () => {
    const value = formatDirectChoiceReply(choice, draft);
    if (value !== null) void send(value, 'direct');
  };

  return (
    <div className="mobile-choice-card" role="group" aria-label={choice.title}>
      <div className="mobile-choice-title">{choice.title}</div>
      {choice.summary && <p className="mobile-choice-summary">{choice.summary}</p>}
      <div className="mobile-choice-options">
        {choice.options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={selectedId === opt.id ? 'mobile-choice-option is-selected' : 'mobile-choice-option'}
            disabled={locked}
            onClick={() => void send(resolveChoiceSendValue(opt), opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <div className="mobile-choice-direct">
        <label className="mobile-choice-direct-label" htmlFor={inputId}>기타 (직접 입력)</label>
        <textarea
          id={inputId}
          className="mobile-choice-direct-input"
          rows={2}
          maxLength={DIRECT_INPUT_MAX}
          value={draft}
          disabled={locked}
          onChange={(event) => {
            setDraft(event.target.value);
            setChoiceDraft(draftKey, event.target.value);
          }}
          onCompositionStart={() => imeRef.current?.compositionStart()}
          onCompositionEnd={() => imeRef.current?.compositionEnd()}
          onKeyDown={(event) => {
            const { key, shiftKey, keyCode, nativeEvent } = event;
            if (!imeRef.current?.shouldSubmit({ key, shiftKey, keyCode, isComposing: nativeEvent.isComposing })) return;
            event.preventDefault();
            sendDirect();
          }}
        />
        <button
          type="button"
          className="mobile-choice-direct-send"
          disabled={locked || normalizeDirectInput(draft) === null}
          onClick={sendDirect}
        >
          보내기
        </button>
      </div>
      {failed && <span className="mobile-choice-error-note" role="alert">보내지 못했습니다. 다시 시도해 주세요.</span>}
      {selectedId !== null && <span className="mobile-choice-sent-note">선택이 전송되었습니다.</span>}
    </div>
  );
}

export interface MobileChatMessageListProps {
  readonly messages: readonly MobileDeptChatMessage[];
  readonly roleLabels?: Readonly<Record<MobileDeptChatMessage['role'], string>>;
  readonly onOpenPreviewPath?: (path: string, kind: PreviewKind) => void;
  readonly onSendChoice?: (value: string) => void | Promise<void>;
  readonly readOnly?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
}

const DEFAULT_ROLE_LABEL: Readonly<Record<MobileDeptChatMessage['role'], string>> = {
  user: '직접 개입',
  assistant: '부서 응답',
  system: '시스템',
};

interface MobileChatMessageCardProps {
  readonly entry: RenderableChatEntry;
  readonly roleLabel: string;
  readonly readOnly: boolean;
  readonly onOpenPreviewPath?: (path: string, kind: PreviewKind) => void;
  readonly onSendChoice?: (value: string) => void | Promise<void>;
  readonly children?: ReactNode;
}

const MobileChatMessageCard = memo(function MobileChatMessageCard({
  entry,
  roleLabel,
  onOpenPreviewPath,
  children,
}: MobileChatMessageCardProps) {
  const citations = entry.role === 'assistant' && entry.visibleText
    ? extractResearchCitations(entry.visibleText)
    : [];
  const hasResearchCitations = citations.length >= 2;
  return (
          <article
            className={`mobile-dept-chat-msg is-${entry.role}${entry.foldedOnly ? ' is-folded-only' : ''}`}
          >
            <div className="mobile-dept-chat-msg-head">
              <span className="mobile-dept-chat-msg-role">{roleLabel}</span>
              {entry.ts && (
                <time className="mobile-dept-chat-msg-ts" dateTime={entry.ts}>
                  {formatPcChatTime(entry.ts)}
                </time>
              )}
            </div>

            {entry.foldedAppTurn && (
              <details className="mobile-folded-app-turn" data-origin={entry.foldedAppTurn.origin}>
                <summary>
                  {entry.foldedAppTurn.summaryLabel} · 약 {entry.foldedAppTurn.lines}줄
                  {entry.foldedAppTurn.truncated ? ` · ${HANDOVER_BRIEF_LIMIT_LABEL} 상한 절삭` : ''} · 눌러서 펼치기
                </summary>
                <pre className="mobile-folded-app-turn-body">{entry.foldedAppTurn.body}</pre>
              </details>
            )}

            {entry.thinkingText && (
              <details className="mobile-folded-process" data-kind="thinking">
                <summary>💭 생각 과정</summary>
                <div className="mobile-folded-body">{entry.thinkingText}</div>
              </details>
            )}

            {entry.toolSteps.length > 0 && (
              <details className="mobile-folded-process" data-kind="tool">
                <summary>⚙ 작업 과정 ({entry.toolSteps.length}건)</summary>
                <div className="mobile-folded-body">
                  <ul className="mobile-folded-step-list">
                    {entry.toolSteps.map((step, index) => (
                      <li key={step.id ?? `${entry.id}-step-${index}`} className="mobile-folded-step-item">
                        <div className="mobile-folded-step-head">
                          <span className="mobile-folded-step-title">{step.title}</span>
                          {step.status && <span className="mobile-folded-step-status">{step.status}</span>}
                        </div>
                        {step.detail && <pre className="mobile-folded-step-detail">{step.detail}</pre>}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}

            {entry.visibleText.trim() !== '' && (
              entry.role === 'assistant' ? (
                <MarkdownView source={entry.visibleText} className="md md-inline mobile-chat-md" />
              ) : (
                <p className="mobile-dept-chat-msg-text">{entry.visibleText}</p>
              )
            )}

            {children}

            {entry.previewLinks.length > 0 && (
              <div className="mobile-preview-links">
                {entry.previewLinks.map((link) => (
                  <button
                    key={link.path}
                    type="button"
                    className="mobile-preview-link-btn"
                    onClick={() => onOpenPreviewPath?.(link.path, link.kind)}
                  >
                    👁 프리뷰로 열기: {link.path.split(/[\\/]/).at(-1) ?? link.path}
                  </button>
                ))}
              </div>
            )}

            {hasResearchCitations && (
              <details className="mobile-folded-process" data-kind="research">
                <summary>🔍 딥리서치 출처 ({citations.length}건)</summary>
                <div className="mobile-folded-body">
                  <ul className="mobile-folded-citation-list">
                    {citations.map((citation) => (
                      <li key={citation.index} className="mobile-folded-citation-item">
                        <span className="mobile-folded-citation-idx">[{citation.index}]</span>{' '}
                        <span className="mobile-folded-citation-label">{citation.label}</span>
                        {citation.target !== citation.label && (
                          <span className="mobile-folded-citation-target">{citation.target}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}
          </article>
  );
}, (prev, next) => prev.entry === next.entry && prev.roleLabel === next.roleLabel && prev.readOnly === next.readOnly
  && prev.onOpenPreviewPath === next.onOpenPreviewPath && prev.onSendChoice === next.onSendChoice);

/** 모바일 Head 지휘실 · 부서 대화창 공용 메시지 렌더러(생각·작업 과정·자동 턴·딥리서치 출처 기본 접힘 · USER-CHOICE · 마크다운 · 응답 로딩). */
export function MobileChatMessageList({
  messages,
  roleLabels = DEFAULT_ROLE_LABEL,
  onOpenPreviewPath,
  onSendChoice,
  readOnly = false,
  loading = false,
  loadingLabel = '응답 준비 중',
}: MobileChatMessageListProps) {
  const entries = useMemo(() => normalizeRenderableMessages(messages), [messages]);
  const handlers = useRef({ onOpenPreviewPath, onSendChoice });
  handlers.current = { onOpenPreviewPath, onSendChoice };
  const openPreview = useCallback((path: string, kind: PreviewKind) => {
    handlers.current.onOpenPreviewPath?.(path, kind);
  }, []);
  const sendChoice = useCallback((value: string) => handlers.current.onSendChoice?.(value), []);

  return (
    <>
      {entries.map((entry) => (
        <MobileChatMessageCard
          key={entry.id}
          entry={entry}
          roleLabel={roleLabels[entry.role]}
          readOnly={readOnly}
          onOpenPreviewPath={openPreview}
          onSendChoice={sendChoice}
        >
          {entry.userChoice ? (
            <MobileUserChoiceCard
              choice={entry.userChoice}
              readOnly={readOnly}
              onSendChoice={sendChoice}
            />
          ) : null}
        </MobileChatMessageCard>
      ))}

      {loading && (
        <div className="mobile-chat-loading-card" role="status" aria-live="polite">
          <span className="mobile-chat-loading-dots" aria-hidden="true">
            <span className="mobile-chat-loading-dot" />
            <span className="mobile-chat-loading-dot" />
            <span className="mobile-chat-loading-dot" />
          </span>
          <span className="mobile-chat-loading-label">{loadingLabel}</span>
        </div>
      )}
    </>
  );
}

export const QUEUE_LONG_PRESS_MS = 450;
export const QUEUE_LONG_PRESS_MOVE_PX = 10;

/** 예약 문구를 한 줄로 정리하고 길면 `…`로 축약한다. */
export function formatCompactQueuedText(text: string, maxChars = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

/** 첨부가 있는 예약 항목은 `🖼️ N`을 앞에 붙인다(말줄임에 잘리지 않게). 본문이 없으면 `🖼️ 사진 N장`. */
function formatQueuedLabel(item: RemoteQueuedChatItem, text: string): string {
  const count = item.attachmentCount ?? 0;
  if (count <= 0) return text;
  return text.trim() ? `🖼️ ${count} ${text}` : `🖼️ 사진 ${count}장`;
}

export interface MobileQueuedMessageListProps {
  readonly items: readonly RemoteQueuedChatItem[];
  readonly readOnly?: boolean;
  readonly busy?: boolean;
  readonly onSendNow?: (itemId: string) => void | Promise<void>;
  readonly onEdit?: (itemId: string, text: string) => void | Promise<void>;
  readonly onRemove?: (itemId: string) => void | Promise<void>;
  /** 테스트 검증용: 처음부터 팝업을 연 항목 ID. */
  readonly initialMenuItemId?: string | null;
  /** 테스트 검증용: 팝업을 편집 화면으로 시작. */
  readonly initialEditing?: boolean;
}

/** 모바일·태블릿 공용 예약 메시지 목록 (`⏱ 예약됨 (N)`): 탭=지금 보내기, 롱프레스=메뉴. */
export function MobileQueuedMessageList({
  items,
  readOnly = false,
  busy = false,
  onSendNow,
  onEdit,
  onRemove,
  initialMenuItemId = null,
  initialEditing = false,
}: MobileQueuedMessageListProps) {
  const [menuItemId, setMenuItemId] = useState<string | null>(initialMenuItemId);
  const [editing, setEditing] = useState(initialEditing && initialMenuItemId !== null);
  const [editText, setEditText] = useState(() =>
    initialEditing ? (items.find((item) => item.id === initialMenuItemId)?.text ?? '') : '',
  );
  const [mutating, setMutating] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => clearTimer, []);

  useEffect(() => {
    if (menuItemId && !items.some((item) => item.id === menuItemId)) {
      setMenuItemId(null);
      setEditing(false);
      setEditText('');
    }
  }, [menuItemId, items]);

  const closeMenu = () => {
    setMenuItemId(null);
    setEditing(false);
    setEditText('');
  };

  useEffect(() => {
    if (!menuItemId) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    window.addEventListener('keydown', onKey);
    const unregisterBack = registerAndroidBackHandler(() => {
      closeMenu();
      return true;
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      unregisterBack();
    };
  }, [menuItemId]);

  if (items.length === 0) return null;

  const controlsLocked = readOnly || busy || mutating;
  const menuItem = !readOnly && menuItemId ? items.find((item) => item.id === menuItemId) : undefined;

  const runMutation = async (fn: () => void | Promise<void>) => {
    if (controlsLocked) return;
    setMutating(true);
    try {
      await fn();
    } finally {
      setMutating(false);
    }
  };

  const openMenu = (id: string) => {
    if (readOnly) return;
    setMenuItemId(id);
    setEditing(false);
  };

  return (
    <div className="mobile-queue-list" aria-label="예약된 메시지 목록">
      <span className="mobile-queue-heading">⏱ 예약됨 ({items.length})</span>
      <div className="mobile-queue-items">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="mobile-queue-chip"
          disabled={readOnly}
          onPointerDown={(event) => {
            if (readOnly) return;
            longPressFiredRef.current = false;
            startRef.current = { x: event.clientX, y: event.clientY };
            clearTimer();
            timerRef.current = setTimeout(() => {
              timerRef.current = null;
              longPressFiredRef.current = true;
              openMenu(item.id);
            }, QUEUE_LONG_PRESS_MS);
          }}
          onPointerMove={(event) => {
            const start = startRef.current;
            if (!start || timerRef.current === null) return;
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > QUEUE_LONG_PRESS_MOVE_PX) {
              clearTimer();
            }
          }}
          onPointerUp={clearTimer}
          onPointerCancel={clearTimer}
          onPointerLeave={clearTimer}
          onContextMenu={(event) => {
            event.preventDefault();
            clearTimer();
            longPressFiredRef.current = true;
            openMenu(item.id);
          }}
          onClick={() => {
            if (longPressFiredRef.current) {
              longPressFiredRef.current = false;
              return;
            }
            openMenu(item.id);
          }}
        >
          {formatQueuedLabel(item, formatCompactQueuedText(item.text))}
        </button>
      ))}
      </div>
      {menuItem && (
        <div className="mobile-queue-dialog-backdrop" onClick={closeMenu}>
          <div
            className="mobile-queue-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="예약 메시지 메뉴"
            onClick={(event) => event.stopPropagation()}
          >
            {editing ? (
              <>
                <textarea
                  className="mobile-queue-edit"
                  aria-label="예약 메시지 수정"
                  rows={4}
                  value={editText}
                  disabled={controlsLocked}
                  onChange={(event) => setEditText(event.target.value)}
                />
                <div className="mobile-queue-actions">
                  <button
                    type="button"
                    className="mobile-queue-btn is-primary"
                    disabled={controlsLocked || !editText.trim() || !onEdit}
                    onClick={() => {
                      const trimmed = editText.trim();
                      if (!trimmed || !onEdit) return;
                      void runMutation(async () => {
                        await onEdit(menuItem.id, trimmed);
                        closeMenu();
                      });
                    }}
                  >
                    저장
                  </button>
                  <button
                    type="button"
                    className="mobile-queue-btn"
                    disabled={controlsLocked}
                    onClick={() => setEditing(false)}
                  >
                    취소
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="mobile-queue-dialog-text">{formatQueuedLabel(menuItem, menuItem.text)}</div>
                <div className="mobile-queue-actions mobile-queue-menu-actions">
                  <button
                    type="button"
                    className="mobile-queue-btn is-primary"
                    disabled={controlsLocked || !onSendNow}
                    onClick={() => {
                      if (!onSendNow) return;
                      void runMutation(async () => {
                        await onSendNow(menuItem.id);
                        closeMenu();
                      });
                    }}
                  >
                    지금 보내기
                  </button>
                  <button
                    type="button"
                    className="mobile-queue-btn"
                    disabled={controlsLocked || !onEdit}
                    onClick={() => {
                      setEditText(menuItem.text);
                      setEditing(true);
                    }}
                  >
                    수정
                  </button>
                  <button
                    type="button"
                    className="mobile-queue-btn is-danger"
                    disabled={controlsLocked || !onRemove}
                    onClick={() => {
                      if (!onRemove) return;
                      void runMutation(async () => {
                        await onRemove(menuItem.id);
                        closeMenu();
                      });
                    }}
                  >
                    예약 취소
                  </button>
                  <button type="button" className="mobile-queue-btn" onClick={closeMenu}>
                    닫기
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface PendingMobileImage {
  readonly id: string;
  readonly previewUrl: string;
  readonly prepared: PreparedMobileImage;
}

export interface MobileChatComposerProps {
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly inputAriaLabel: string;
  readonly onSubmit: (text: string, images: readonly PreparedMobileImage[]) => void | Promise<void>;
  /** 대상 세션이 running 또는 waiting 상태일 때 예약 전송 모드로 전환한다. */
  readonly queueable?: boolean;
  /** 대상 세션이 running 상태일 때 강제 전송을 활성화한다. */
  readonly forceSendable?: boolean;
  /** queueable 상태에서 제출할 때 호출된다(텍스트·첨부 이미지). */
  readonly onQueueAdd?: (text: string, images?: readonly PreparedMobileImage[]) => void | Promise<void>;
  /** forceSendable 상태에서 강제 전송 버튼 또는 Ctrl+Enter로 호출된다. */
  readonly onForceSend?: (text: string) => void | Promise<void>;
  /** 실험실 디자인·전문 용어 실시간 도우미 활성화 여부. */
  readonly designLexiconEnabled?: boolean;
  /** 실험실 디자인·전문 용어 실시간 도우미 활성 팩 목록. */
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  /** 부서·세션 전환 시 dismissed 초기화 기준 키. */
  readonly lexiconScopeKey?: string;
  /** 전문 용어 도우미를 끄는 조건(읽기 전용 기기). 생략하면 `disabled`를 따른다. */
  readonly lexiconLocked?: boolean;
  /** Head 지휘 채팅 전용. 실험실 아이디어 노트가 ON일 때만 🎙️ 버튼을 그린다. */
  readonly onOpenVoice?: () => void;
}

/** 모바일 채팅 입력창 최소·최대 자동 확장 높이(px). */
export const MOBILE_COMPOSER_MIN_HEIGHT = 48;
export const MOBILE_COMPOSER_MAX_HEIGHT = 180;

/** scrollHeight를 모바일 입력창 허용 범위(48px~180px)로 클램프한다. */
export function computeMobileTextareaHeight(scrollHeight: number): number {
  if (!Number.isFinite(scrollHeight) || scrollHeight <= 0) return MOBILE_COMPOSER_MIN_HEIGHT;
  return Math.max(MOBILE_COMPOSER_MIN_HEIGHT, Math.min(MOBILE_COMPOSER_MAX_HEIGHT, Math.ceil(scrollHeight)));
}

/** 모바일 Head 지휘 채팅 · 부서 대화 시트 공용 입력 바(자동 높이 확장 · 최대 4장 이미지 첨부 · 예약/강제 전송). */
export function MobileChatComposer({
  draft,
  onDraftChange,
  disabled,
  placeholder,
  inputAriaLabel,
  onSubmit,
  queueable = false,
  forceSendable = false,
  onQueueAdd,
  onForceSend,
  designLexiconEnabled,
  designLexiconPacks,
  lexiconScopeKey,
  lexiconLocked = disabled,
  onOpenVoice,
}: MobileChatComposerProps) {
  const [voiceEnabled, setVoiceEnabled] = useState(() => loadVoiceBrainstormPrefs().enabled);
  useEffect(() => subscribeVoiceBrainstormPrefs((prefs) => setVoiceEnabled(prefs.enabled)), []);
  const [attachments, setAttachments] = useState<readonly PendingMobileImage[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [draftCursor, setDraftCursor] = useState<number>(draft.length);
  const [lexiconAnnouncement, setLexiconAnnouncement] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef<boolean>(false);
  const attachmentsRef = useRef<readonly PendingMobileImage[]>([]);
  attachmentsRef.current = attachments;

  useEffect(() => {
    if (draft.length === 0) {
      setDraftCursor(0);
      setLexiconAnnouncement('');
    } else if (draftCursor > draft.length) {
      setDraftCursor(draft.length);
    }
  }, [draft, draftCursor]);

  const designLexicon = useDesignLexicon({
    enabled: designLexiconEnabled === true && !lexiconLocked,
    packs: designLexiconPacks ?? DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
    text: draft,
    cursor: Math.min(draftCursor, draft.length),
    scopeKey: lexiconScopeKey ?? inputAriaLabel,
    suppressed: lexiconLocked,
    isComposing: () => isComposingRef.current,
  });

  const handleSelectLexiconTerm = (term: LexiconTerm, mode: LexiconInsertMode) => {
    // 전송 중(입력창 잠금)에 넣은 글은 전송 완료 때 지워지므로 삽입하지 않는다.
    if (disabled) return;
    designLexicon.selectTerm(term, mode, (result: AppliedLexiconTerm, appliedTerm: LexiconTerm) => {
      onDraftChange(result.text);
      setDraftCursor(result.cursor);
      setLexiconAnnouncement(
        mode === 'append'
          ? `${appliedTerm.labelKo} 용어를 추가했습니다.`
          : `${appliedTerm.labelKo} 용어를 적용했습니다.`,
      );
      const restoreCaret = () => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(result.cursor, result.cursor);
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(restoreCaret);
      } else {
        restoreCaret();
      }
    });
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = computeMobileTextareaHeight(el.scrollHeight);
    el.style.height = `${nextHeight}px`;
    el.dataset.overflow = el.scrollHeight > MOBILE_COMPOSER_MAX_HEIGHT ? 'true' : 'false';
  }, [draft]);

  useEffect(() => {
    return () => {
      if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
      for (const item of attachmentsRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const revokeUrl = (url: string) => {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (selectedFiles.length === 0 || disabled) return;

    const remaining = MOBILE_IMAGE_MAX_COUNT - attachments.length;
    if (remaining <= 0) {
      setErrorMessage(`한 번에 최대 ${MOBILE_IMAGE_MAX_COUNT}장까지 이미지를 첨부할 수 있습니다.`);
      return;
    }

    const filesToProcess = selectedFiles.slice(0, remaining);
    const overflowNotice = selectedFiles.length > remaining
      ? `한 번에 최대 ${MOBILE_IMAGE_MAX_COUNT}장까지 첨부할 수 있어 앞의 ${remaining}장만 추가했습니다.`
      : null;

    setPreparing(true);
    setErrorMessage(overflowNotice);

    const added: PendingMobileImage[] = [];
    const errors: string[] = [];

    for (let index = 0; index < filesToProcess.length; index += 1) {
      const file = filesToProcess[index]!;
      try {
        const prepared = await prepareMobileImageFile(file);
        const previewUrl =
          typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : '';
        added.push({
          id: `mob-img-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
          previewUrl,
          prepared,
        });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : '이미지를 준비하지 못했습니다.');
      }
    }

    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
    if (errors.length > 0) {
      setErrorMessage(errors[0]!);
    }
    setPreparing(false);
  };

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) revokeUrl(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (disabled || preparing || (!trimmed && attachments.length === 0)) return;
    setErrorMessage(null);
    const snapshot = attachments;
    try {
      const images = snapshot.map((item) => item.prepared);
      if (queueable && onQueueAdd) {
        await onQueueAdd(trimmed, images);
        onDraftChange('');
      } else {
        await onSubmit(trimmed, images);
      }
      for (const item of snapshot) revokeUrl(item.previewUrl);
      setAttachments([]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '메시지를 전송하지 못했습니다.');
    }
  };

  const handleForceSend = async () => {
    const trimmed = draft.trim();
    if (disabled || preparing || !queueable || !forceSendable || !trimmed || !onForceSend) return;
    setErrorMessage(null);
    try {
      await onForceSend(trimmed);
      onDraftChange('');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '강제 전송에 실패했습니다.');
    }
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (
      event.ctrlKey &&
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.altKey &&
      queueable &&
      forceSendable &&
      !disabled &&
      !preparing &&
      draft.trim() &&
      onForceSend
    ) {
      event.preventDefault();
      void handleForceSend();
    }
  };

  const attachDisabled = disabled || preparing || attachments.length >= MOBILE_IMAGE_MAX_COUNT;
  const submitDisabled = disabled || preparing || (!draft.trim() && attachments.length === 0);
  const forceSendDisabled = disabled || preparing || !forceSendable || !draft.trim() || !onForceSend;

  return (
    <div className="mobile-chat-composer">
      {errorMessage && (
        <div className="mobile-chat-attach-error" role="alert">
          {errorMessage}
        </div>
      )}

      {attachments.length > 0 && (
        <div className="mobile-chat-attach-preview-list" role="list" aria-label="첨부된 이미지 미리보기">
          {attachments.map((item) => (
            <div key={item.id} className="mobile-chat-attach-thumb" role="listitem">
              {item.previewUrl ? (
                <img
                  src={item.previewUrl}
                  alt={item.prepared.name}
                  className="mobile-chat-attach-thumb-img"
                />
              ) : (
                <span className="mobile-chat-attach-thumb-fallback">{item.prepared.name}</span>
              )}
              <button
                type="button"
                className="mobile-chat-attach-remove-btn"
                aria-label={`${item.prepared.name} 첨부 삭제`}
                onClick={() => handleRemoveAttachment(item.id)}
                disabled={disabled || preparing}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <DesignLexiconChipBar
        matches={designLexicon.matches}
        activeCategoryId={designLexicon.openCategoryId}
        touchMode
        getTermCount={designLexicon.getCategoryTermCount}
        onToggleCategory={designLexicon.toggleCategory}
        onDismissCategory={designLexicon.dismissCategory}
        onDismissAll={designLexicon.dismissAll}
      />

      <span className="dlx-sr-only" aria-live="polite" aria-atomic="true">
        {lexiconAnnouncement}
      </span>

      <form className="mobile-dept-chat-form" onSubmit={handleFormSubmit} onKeyDown={handleFormKeyDown}>
        <textarea
          ref={textareaRef}
          rows={1}
          className="mobile-dept-chat-input"
          value={draft}
          onChange={(event) => {
            setDraftCursor(event.target.selectionStart ?? event.target.value.length);
            onDraftChange(event.target.value);
          }}
          onSelect={(event) => setDraftCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onKeyUp={(event) => setDraftCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onClick={(event) => setDraftCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={(event) => {
            isComposingRef.current = false;
            setDraftCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          }}
          placeholder={placeholder}
          aria-label={inputAriaLabel}
          disabled={disabled}
        />
        <div className="mobile-dept-chat-form-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="mobile-chat-attach-input"
            aria-label="이미지 파일 첨부"
            disabled={attachDisabled}
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="mobile-chat-attach-btn"
            aria-label="이미지 첨부"
            title={`이미지 첨부 (최대 ${MOBILE_IMAGE_MAX_COUNT}장)`}
            disabled={attachDisabled}
            onClick={() => fileInputRef.current?.click()}
          >
            🖼️
            {attachments.length > 0 && (
              <span className="mobile-chat-attach-count">{attachments.length}</span>
            )}
          </button>
          {onOpenVoice && voiceEnabled && (
            <button
              type="button"
              className="mobile-voice-btn"
              aria-label="아이디어 노트 열기"
              title="아이디어 노트"
              onClick={onOpenVoice}
            >
              🎙️
            </button>
          )}
          <div className="mobile-dept-chat-send-group">
            <button
              type="submit"
              className="mobile-dept-chat-send-btn"
              disabled={submitDisabled}
            >
              {queueable ? '예약 전송' : '전송'}
            </button>
            {queueable && (
              <button
                type="button"
                className="mobile-force-btn"
                disabled={forceSendDisabled}
                title="Ctrl+Enter"
                onClick={() => void handleForceSend()}
              >
                강제 전송
              </button>
            )}
          </div>
        </div>
      </form>

      <DesignLexiconBottomSheet
        open={designLexicon.openCategoryId !== null}
        matches={designLexicon.matches}
        activeMatch={designLexicon.activeMatch}
        terms={designLexicon.activeTerms}
        audioMuted={designLexicon.muted}
        onToggleAudioMute={() => designLexicon.setMuted((prev) => !prev)}
        onSwitchCategory={designLexicon.openCategory}
        onSelect={handleSelectLexiconTerm}
        onClose={designLexicon.closePicker}
      />
    </div>
  );
}

export interface MobileDeptChatDepartment {
  readonly id: string;
  readonly name: string;
  readonly department: string;
  readonly status: MobileOfficeDeskStatus;
  readonly taskId?: string | null;
  readonly cli?: CliId;
}

export interface MobileDeptChatSheetProps {
  readonly department: MobileDeptChatDepartment;
  readonly messages: readonly MobileDeptChatMessage[];
  readonly trustTier?: MobileDeviceTrustTier;
  readonly busy?: boolean;
  readonly autoScroll?: boolean;
  readonly hasMore?: boolean;
  readonly onLoadMore?: (deptId: string) => void | Promise<void>;
  readonly initialShowJumpBottom?: boolean;
  readonly onClose: () => void;
  readonly onSendDirect?: (
    deptId: string,
    text: string,
    images?: readonly PreparedMobileImage[],
  ) => void | Promise<void>;
  readonly onInterruptTurn?: (deptId: string) => void | Promise<void>;
  readonly onOpenPreviewPath?: (path: string, kind: PreviewKind) => void;
  readonly queuedMessages?: readonly RemoteQueuedChatItem[];
  readonly onQueueAdd?: (
    deptId: string,
    text: string,
    images?: readonly PreparedMobileImage[],
  ) => void | Promise<void>;
  readonly onQueueEdit?: (deptId: string, itemId: string, text: string) => void | Promise<void>;
  readonly onQueueRemove?: (deptId: string, itemId: string) => void | Promise<void>;
  readonly onQueueSendNow?: (deptId: string, itemId: string) => void | Promise<void>;
  readonly onForceSend?: (deptId: string, text: string) => void | Promise<void>;
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  readonly lexiconScopeKey?: string;
}

const ROLE_LABEL: Readonly<Record<MobileDeptChatMessage['role'], string>> = {
  user: '직접 개입',
  assistant: '부서 응답',
  system: '시스템',
};

export function MobileDeptChatSheet({
  department,
  messages,
  trustTier = 'standard',
  busy = false,
  autoScroll = true,
  hasMore = false,
  onLoadMore,
  initialShowJumpBottom = false,
  onClose,
  onSendDirect,
  onInterruptTurn,
  onOpenPreviewPath,
  queuedMessages = [],
  onQueueAdd,
  onQueueEdit,
  onQueueRemove,
  onQueueSendNow,
  onForceSend,
  designLexiconEnabled,
  designLexiconPacks,
  lexiconScopeKey,
}: MobileDeptChatSheetProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [interrupting, setInterrupting] = useState(false);

  const isReadonly = trustTier === 'readonly';
  const controlsDisabled = isReadonly || busy || sending;
  const interruptDisabled = isReadonly || busy || interrupting;
  const isResponding = department.status === 'running' || sending;
  const isQueueable = department.status === 'running' || department.status === 'waiting';
  const isForceSendable = department.status === 'running';

  const handleLoadMoreForDept = useCallback(async () => {
    if (!onLoadMore) return;
    await onLoadMore(department.id);
  }, [onLoadMore, department.id]);

  const {
    logRef,
    showJumpBottom,
    loadingMore,
    handleScroll,
    gestureProps,
    jumpToBottom,
    handleLoadMore,
  } = useMobileChatScroll({
    scrollKey: department.id,
    messages,
    loading: isResponding,
    autoScroll,
    active: true,
    onLoadMore: onLoadMore ? handleLoadMoreForDept : undefined,
    initialShowJumpBottom,
  });

  const handleSubmit = async (trimmed: string, images: readonly PreparedMobileImage[]) => {
    if (controlsDisabled || (!trimmed && images.length === 0)) return;
    setSending(true);
    jumpToBottom();
    try {
      await onSendDirect?.(department.id, trimmed, images.length > 0 ? images : undefined);
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handleQueueAdd = async (trimmed: string, images: readonly PreparedMobileImage[] = []) => {
    if (controlsDisabled || (!trimmed && images.length === 0) || !onQueueAdd) return;
    setSending(true);
    jumpToBottom();
    try {
      await onQueueAdd(department.id, trimmed, images.length > 0 ? images : undefined);
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handleForceSend = async (trimmed: string) => {
    if (controlsDisabled || !isForceSendable || !trimmed || !onForceSend) return;
    setSending(true);
    jumpToBottom();
    try {
      await onForceSend(department.id, trimmed);
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handleInterrupt = async () => {
    if (interruptDisabled) return;
    setInterrupting(true);
    try {
      await onInterruptTurn?.(department.id);
    } finally {
      setInterrupting(false);
    }
  };

  return (
    <section
      className="mobile-dept-chat-sheet"
      role="dialog"
      aria-modal="true"
      aria-label={`${department.name} 부서 대화창`}
    >
      <header className="mobile-dept-chat-header">
        <button
          type="button"
          className="mobile-dept-chat-back-btn"
          onClick={onClose}
        >
          ← 오피스로
        </button>

        <div className="mobile-dept-chat-title-group">
          <h2 className="mobile-dept-chat-title">{department.name}</h2>
          <div className="mobile-dept-chat-meta">
            <span className="mobile-dept-chat-dept">{department.department}</span>
            {department.taskId && <span className="mobile-office-task-id">{department.taskId}</span>}
            <span
              className={`mobile-office-status-pill is-${resolveMobileDeskBadge(department).status}`}
              data-tone={resolveMobileDeskBadge(department).tone}
            >
              {resolveMobileDeskBadge(department).label}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="mobile-dept-chat-stop-btn"
          onClick={handleInterrupt}
          disabled={interruptDisabled}
        >
          ⏹ 응답 중단
        </button>
      </header>

      <div className="mobile-chat-log-wrap">
        <div
          ref={logRef}
          className="mobile-dept-chat-log"
          role="log"
          aria-live="polite"
          aria-label="부서 실시간 대화 로그"
          onScroll={handleScroll}
          {...gestureProps}
        >
          {hasMore && onLoadMore && (
            <button
              type="button"
              className="mobile-load-more"
              disabled={loadingMore}
              onClick={() => void handleLoadMore()}
            >
              {loadingMore ? '이전 대화 불러오는 중…' : '이전 대화 더 보기'}
            </button>
          )}
          {messages.length === 0 && !isResponding ? (
            <div className="mobile-dept-chat-empty">아직 기록된 부서 대화가 없습니다.</div>
          ) : (
            <MobileChatMessageList
              messages={messages}
              roleLabels={ROLE_LABEL}
              loading={isResponding}
              loadingLabel={`${department.name} 응답 준비 중`}
              onOpenPreviewPath={onOpenPreviewPath}
              readOnly={isReadonly}
              onSendChoice={onSendDirect ? (value) => {
                jumpToBottom();
                return onSendDirect(department.id, value);
              } : undefined}
            />
          )}
        </div>
        {showJumpBottom && (
          <button
            type="button"
            className="mobile-chat-jump-bottom"
            aria-label="대화 맨 아래로 이동"
            onClick={jumpToBottom}
          >
            ↓ 맨 아래로
          </button>
        )}
      </div>

      <footer className="mobile-dept-chat-footer">
        {isReadonly && (
          <div className="mobile-dept-chat-readonly-banner" role="status">
            관제 전용 기기입니다 (열람만 가능)
          </div>
        )}
        <MobileQueuedMessageList
          items={queuedMessages}
          readOnly={isReadonly}
          busy={busy || sending}
          onSendNow={onQueueSendNow ? (itemId) => onQueueSendNow(department.id, itemId) : undefined}
          onEdit={onQueueEdit ? (itemId, text) => onQueueEdit(department.id, itemId, text) : undefined}
          onRemove={onQueueRemove ? (itemId) => onQueueRemove(department.id, itemId) : undefined}
        />
        <MobileChatComposer
          draft={draft}
          onDraftChange={setDraft}
          disabled={controlsDisabled}
          placeholder="이 부서에 직접 개입 지시 보내기…"
          inputAriaLabel="부서 직접 개입 메시지"
          onSubmit={handleSubmit}
          queueable={isQueueable}
          forceSendable={isForceSendable}
          onQueueAdd={onQueueAdd ? handleQueueAdd : undefined}
          onForceSend={onForceSend ? handleForceSend : undefined}
          designLexiconEnabled={designLexiconEnabled}
          designLexiconPacks={designLexiconPacks}
          lexiconScopeKey={lexiconScopeKey ?? department.id}
          lexiconLocked={isReadonly}
        />
      </footer>
    </section>
  );
}
