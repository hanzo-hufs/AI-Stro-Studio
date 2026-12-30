/**
 * 한글 IME 안전 작성창 (P0-0 · P1-6 · P1-7).
 * - compositionstart~end 사이 Enter는 전송하지 않으며, onBlur에서 guard.compositionEnd()로 조합 고착을 방지한다(logic/ime.ts).
 * - Shift+Enter는 줄바꿈.
 * - BUSY(사고 중)에도 입력을 허용하고 [예약 전송] · [강제 전송] 및 예약 칩 취소 제공.
 * - Ctrl+V 클립보드 이미지 붙여넣기 · 드래그&드롭 · [📎 이미지 첨부] + 썸네일 미리보기 칩 지원.
 */

import { createContext, lazy, Suspense, useContext, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useStableHandlers, type QueuedMessage, type StagedAttachment, type StageImageInput } from '../../data/useStudio';
import type { DesignLexiconPackId } from '../../../../contracts/ipc-channels';
import { ATTACHMENT_LIMITS, type AttachmentInspection, type ProtocolSlashCommand } from '../../../../contracts/protocol-engine';
import { droppedAttachmentPath, inspectAttachments, pickAttachments, useIpc, useIsRemoteIpc } from '../../data/bridge';
import { describeAttachment, inspectedMessage, partitionInspectedAttachments } from '../../logic/attachments';
import {
  applyMentionCandidate,
  detectActiveMention,
  parseUserDeptMention,
  type DeptMentionCandidate,
  type MentionRange,
} from '../../logic/dept-mention';
import type { AppliedLexiconTerm, LexiconTerm } from '../../logic/design-lexicon';
import { DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS } from '../../logic/settings';
import {
  applySlashCommand,
  detectActiveSlashCommand,
  filterSlashCommands,
  mergeSlashCommands,
  parseSubmittedSlashCommand,
  type SlashCommandEntry,
  type SlashRange,
} from '../../logic/slash-commands';
import { createImeGuard } from '../../logic/ime';
import { formatQuotedMessage, MAX_CHAT_QUOTES, MAX_QUOTE_COMMENT_CHARS, type ChatQuoteDraft } from '../../logic/chat-quotes';
import { COMPOSER_MIN_HEIGHT, composerHeightForLineCount } from '../../logic/composer-size';
import { ContextMenu, type ContextMenuAction } from '../common/ContextMenu';
import { useDesignLexicon } from '../design-lexicon/useDesignLexicon';
import { SlashCommandPopover } from './SlashCommandPopover';

/** TASK-731(GM16): 디자인 사전 UI는 실험 기능을 켠 화면에서만 내려받는다. */
const DesignLexiconChipBar = lazy(() => import('../design-lexicon/DesignLexiconChipBar').then((m) => ({ default: m.DesignLexiconChipBar })));
const DesignLexiconPopover = lazy(() => import('../design-lexicon/DesignLexiconPopover').then((m) => ({ default: m.DesignLexiconPopover })));

export type ComposerMode = 'idle' | 'busy' | 'not-started' | 'awaiting-approval' | 'exited';

/**
 * TASK-155(DEC-141): Studio가 각 세션 무대를 감쌀 때 직전 사용자 메시지를 전달하는 통로.
 * SessionStage를 거치지 않고도 Composer까지 값을 내려보내기 위해 Composer.tsx에 둔다.
 */
export const LastUserMessageContext = createContext<string | null>(null);

/** TASK-287(REQ-2 · Q-291:1): `@부서명` 자동완성 후보 1건(dept-mention 후보와 동일 형태). */
export type MentionDeptTarget = DeptMentionCandidate;

/**
 * TASK-287(REQ-2): Head 채팅 입력창에만 `@부서명` 자동완성·직접 라우팅 콜백을 내려보내는 통로.
 * SessionStage를 고치지 않고 Studio → Composer로 전달하기 위해 Composer.tsx에 둔다.
 */
export interface ComposerMentionContextValue {
  readonly mentionTargets: readonly MentionDeptTarget[];
  readonly onSendMention: (targetRoleKey: string, text: string, dept: string) => void;
}
export const ComposerMentionContext = createContext<ComposerMentionContextValue | null>(null);

/** TASK-321(REQ-1 · DEC-481): 앱이 직접 실행하는 공통 슬래시 명령어 3종. */
export type AppSlashCommandName = 'new' | 'stop' | 'compact';

const APP_SLASH_COMMAND_SET: ReadonlySet<string> = new Set<AppSlashCommandName>(['new', 'stop', 'compact']);

/**
 * 제출된 텍스트가 앱 공통 슬래시 명령어(`/new`·`/stop`·`/compact`)인지 판별한다.
 * `compactAvailable === false`이면 `/compact`는 앱 실행 대상으로 가로채지 않는다.
 */
export function resolveSubmittedAppSlashCommand(
  text: string,
  compactAvailable: boolean,
): { readonly name: AppSlashCommandName; readonly args: string } | null {
  const parsed = parseSubmittedSlashCommand(text);
  if (parsed === null || !APP_SLASH_COMMAND_SET.has(parsed.name)) return null;
  if (parsed.name === 'compact' && !compactAvailable) return null;
  return { name: parsed.name as AppSlashCommandName, args: parsed.args };
}

interface Props {
  readonly target: string;
  readonly editingScope?: string;
  readonly draftKey?: string;
  readonly autoListFormat?: boolean;
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  readonly reducedMotion?: boolean;
  readonly disabled: boolean;
  readonly mode?: ComposerMode;
  readonly queued?: readonly QueuedMessage[];
  /** 선택 카드 답변 대기로 예약 자동 송신이 보류 중일 때의 안내 한 줄(없으면 표시하지 않음). */
  readonly queueHoldNotice?: string | null;
  readonly restoredDraft?: { readonly nonce: number; readonly text: string } | null;
  readonly onDraftRestored?: () => void;
  readonly onSend: (text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onSteer?: (text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onCancelQueued?: (messageId: string) => void;
  readonly onReorderQueued?: (fromIndex: number, toIndex: number) => void;
  readonly onEditQueuedText?: (messageId: string, text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onSetEditingQueued?: (messageId: string | null) => void;
  /** 테스트·SSR용 초기 수정 대상 예약 메시지 ID(미지정 시 일반 닫힘 상태). */
  readonly initialEditingQueuedId?: string | null;
  readonly onSendQueuedNow?: (messageId: string) => boolean;
  readonly onStageImage?: (input: StageImageInput) => Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }>;
  /** 입력칸 하단 좌측 슬롯(Head 모델 전환). */
  readonly footerLeft?: ReactNode;
  /** TASK-155(DEC-141): 빈 입력창에서 ↑를 누르면 복원할 직전 사용자 메시지. */
  readonly lastUserMessage?: string | null;
  /** 테스트·SSR용 초기 첨부 목록(실제 화면은 파일 선택·붙여넣기·드롭으로 채운다). */
  readonly initialAttachments?: readonly StagedAttachment[];
  /** TASK-287(REQ-2 · Q-291:1): `@부서명` 자동완성 후보(선택). 비면 기존 동작 그대로. */
  readonly mentionTargets?: readonly MentionDeptTarget[];
  /** TASK-287(REQ-2): 사용자가 제출한 `@부서명 본문`을 Head 대신 해당 부서로 직접 전달한다(사용자 입력 전용). */
  readonly onSendMention?: (targetRoleKey: string, text: string, dept: string) => void;
  /** TASK-321(REQ-1 · DEC-481): 현재 세션의 CLI 동적 `/` 슬래시 명령어 목록. */
  readonly slashCommands?: readonly ProtocolSlashCommand[];
  /** TASK-321(REQ-1 · DEC-319): 세션 수동 문맥 압축(`/compact`) 지원 여부(미지정 시 true). */
  readonly compactAvailable?: boolean;
  /** TASK-321(REQ-1 · DEC-481): `/new`·`/stop`·`/compact` 앱 공통 명령어 실행 핸들러. */
  readonly onRunSlashCommand?: (name: AppSlashCommandName, args: string) => boolean | void | Promise<boolean | void>;
  /** TASK-331(DEC-491): 입력창 위에 표시할 복수 인용 초안 목록(최대 5건). */
  readonly quotes?: readonly ChatQuoteDraft[];
  /** TASK-331(DEC-491): 개별 인용 카드 제거 콜백. */
  readonly onRemoveQuote?: (id: string) => void;
  /** TASK-331(DEC-491): 개별 인용 카드 코멘트 수정 콜백. */
  readonly onUpdateQuoteComment?: (id: string, comment: string) => void;
  /** TASK-331(DEC-491): 전송 성공 또는 전체 비우기 시 인용 트레이 초기화 콜백. */
  readonly onClearQuotes?: () => void;
}

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_ATTACHMENTS = 5;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('이미지 읽기에 실패했습니다.')));
    reader.onerror = () => reject(new Error('이미지 읽기에 실패했습니다.'));
    reader.readAsDataURL(file);
  });
}

const THUMBNAIL_PX = 84;

/**
 * 첨부 칩에 쓸 작은 썸네일(가운데 정사각형)을 만든다. 예약 메시지가 원본 전체를 들고 있지 않게 한다.
 * `blob:` 주소는 화면 CSP(`img-src 'self' data:`)가 막으므로 data URL로 돌려준다. 만들 수 없으면 원본을 쓴다.
 */
async function createThumbnail(file: File, original: string): Promise<string> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return original;
  try {
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = THUMBNAIL_PX;
    const context = canvas.getContext('2d');
    context?.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, THUMBNAIL_PX, THUMBNAIL_PX);
    bitmap.close();
    const thumbnail = context ? canvas.toDataURL('image/webp') : original;
    return thumbnail.length < original.length ? thumbnail : original;
  } catch {
    return original;
  }
}

function normalizeMime(type: string): StageImageInput['mime'] | null {
  const lower = type.toLowerCase();
  if (ALLOWED_MIMES.has(lower)) return lower as StageImageInput['mime'];
  return null;
}

function previewSnippet(m: QueuedMessage): string {
  const imageOnly = m.attachments.every(item => item.kind === undefined || item.kind === 'image');
  const imgPrefix = m.attachments.length > 0 ? `[${imageOnly ? '이미지' : '첨부'} ${m.attachments.length}] ` : '';
  const body = m.text.trim();
  const full = `${imgPrefix}${body}`.trim();
  return full.length > 44 ? `${full.slice(0, 44)}…` : full;
}

/** TASK-255(DEC-433): BUSY 중 Ctrl+Enter(Cmd+Enter) = 강제 전송. IME 조합·승인 대기·Shift/Alt 조합에서는 쓰지 않는다. */
export const STEER_SHORTCUT_HINT = 'Ctrl+Enter';
/** TASK-345(REQ-3) · TASK-717(UX-G09): 예약 칩 메인 버튼 툴팁(좌클릭=내용 확인 및 수정). */
export const QUEUE_CHIP_MAIN_TITLE = '클릭: 예약 내용 확인 및 수정 · 우클릭: 메뉴';
export function shouldSteerOnKey(
  event: { readonly key: string; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean; readonly altKey: boolean; readonly isComposing?: boolean; readonly keyCode?: number },
  state: { readonly mode: string; readonly hasSteer: boolean; readonly composing: boolean },
): boolean {
  if (state.mode !== 'busy' || !state.hasSteer) return false;
  if (state.composing || event.isComposing === true || event.keyCode === 229) return false;
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
}

const COMPOSER_DRAFT_STORAGE_KEY = 'aistro:composer-drafts:v1';
const MAX_COMPOSER_DRAFT_LENGTH = 50_000;
const MAX_COMPOSER_DRAFTS = 64;
const COMPOSER_DRAFT_SAVE_DELAY_MS = 400;
let composerDrafts: Map<string, string> | undefined;
/** 비밀값이 들어 있어 디스크에 쓰지 않는 초안의 키. */
const secretDraftKeys = new Set<string>();
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
let draftPageHideBound = false;

/** 초안 1건을 메모리에 넣고, 방금 바뀐 그 값만 비밀값 검사를 한다. */
function setDraft(drafts: Map<string, string>, key: string, text: string): void {
  const value = text.slice(0, MAX_COMPOSER_DRAFT_LENGTH);
  drafts.delete(key);
  drafts.set(key, value);
  if (COMPOSER_DRAFT_SECRET_RE.test(value)) secretDraftKeys.add(key);
  else secretDraftKeys.delete(key);
}

function getComposerDrafts(): Map<string, string> {
  if (composerDrafts) return composerDrafts;
  composerDrafts = new Map();
  try {
    const stored: unknown = JSON.parse(globalThis.window?.localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) ?? '[]');
    if (Array.isArray(stored)) {
      for (const entry of stored.slice(-MAX_COMPOSER_DRAFTS)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
          setDraft(composerDrafts, entry[0], entry[1]);
        }
      }
    }
  } catch {
    // 저장소를 사용할 수 없어도 렌더러가 실행되는 동안 초안을 유지한다.
  }
  return composerDrafts;
}

const COMPOSER_DRAFT_SECRET_RE = /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|xai-[A-Za-z0-9]{20,}|GOCSPX-[A-Za-z0-9_-]{20,})\b|-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/;

function persistComposerDrafts(drafts: ReadonlyMap<string, string>): void {
  if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  try {
    const safeEntries = [...drafts].filter(([key]) => !secretDraftKeys.has(key));
    globalThis.window?.localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(safeEntries));
  } catch {
    // 메모리 복사본은 그대로 유지한다.
  }
}

/** 미뤄 둔 초안 저장을 지금 끝낸다(작성창이 닫히거나 화면을 떠날 때). */
export function flushComposerDrafts(): void {
  if (draftSaveTimer !== null) persistComposerDrafts(getComposerDrafts());
}

function scheduleComposerDraftSave(): void {
  if (!draftPageHideBound && typeof globalThis.window?.addEventListener === 'function') {
    window.addEventListener('pagehide', flushComposerDrafts);
    draftPageHideBound = true;
  }
  if (draftSaveTimer !== null) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(flushComposerDrafts, COMPOSER_DRAFT_SAVE_DELAY_MS);
}

export function loadComposerDraft(key: string): string {
  const drafts = getComposerDrafts();
  const text = drafts.get(key);
  if (text === undefined) return '';
  drafts.delete(key);
  drafts.set(key, text);
  persistComposerDrafts(drafts);
  return text;
}

export function saveComposerDraft(key: string, text: string): void {
  if (text === '') {
    clearComposerDraft(key);
    return;
  }
  const drafts = getComposerDrafts();
  const wasSecret = secretDraftKeys.has(key);
  setDraft(drafts, key, text);
  if (drafts.size > MAX_COMPOSER_DRAFTS) {
    const oldest = drafts.keys().next();
    if (!oldest.done) {
      drafts.delete(oldest.value);
      secretDraftKeys.delete(oldest.value);
    }
  }
  // 비밀값이 완성된 순간에는 기다리지 않고, 앞서 저장된 앞부분을 디스크에서 바로 지운다.
  if (!wasSecret && secretDraftKeys.has(key)) persistComposerDrafts(drafts);
  else scheduleComposerDraftSave();
}

export function clearComposerDraft(key: string): void {
  const drafts = getComposerDrafts();
  secretDraftKeys.delete(key);
  if (drafts.delete(key)) persistComposerDrafts(drafts);
}

export function applyAutoListContinuation(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): { readonly nextText: string; readonly nextCursor: number } | null {
  if (selectionStart !== selectionEnd || selectionStart === 0) return null;
  const lineStart = text.lastIndexOf('\n', selectionStart - 1) + 1;
  const beforeCursor = text.slice(lineStart, selectionStart);
  const match = /^(\s*)(?:(\d+)\.|([-*]))\s+/.exec(beforeCursor);
  if (!match) return null;
  const lineBreak = text.indexOf('\n', selectionStart);
  const lineEnd = lineBreak === -1 ? text.length : lineBreak;
  const [, indent, number, bullet] = match;
  const body = text.slice(lineStart + match[0].length, lineEnd);
  if (body.trim() === '') {
    return { nextText: text.slice(0, lineStart) + text.slice(lineEnd), nextCursor: lineStart };
  }
  const marker = number === undefined ? bullet : `${Number(number) + 1}.`;
  const prefix = `\n${indent}${marker} `;
  return {
    nextText: text.slice(0, selectionStart) + prefix + text.slice(selectionStart),
    nextCursor: selectionStart + prefix.length,
  };
}

/**
 * TASK-731(GM16): 값이 그대로면 이전 요소를 돌려줘 `React.memo`와 똑같이 다시 그리기를 건너뛴다.
 * (부모는 인라인 콜백을 넘기므로 콜백은 `useStableHandlers`로 고정한다.)
 */
export function Composer(props: Props) {
  const stable = useStableHandlers(props);
  return useMemo(() => <ComposerInput key={stable.draftKey} {...stable} />, [stable]);
}

/** 이 글자 수까지의 한 줄 입력은 줄바꿈이 생기지 않으므로 높이를 다시 재지 않는다. */
const SHORT_LINE_CHARS = 16;

function ComposerInput({
  target,
  editingScope,
  draftKey,
  autoListFormat = true,
  designLexiconEnabled = false,
  designLexiconPacks = DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  reducedMotion = false,
  disabled,
  mode = 'idle',
  queued = [],
  queueHoldNotice = null,
  restoredDraft = null,
  onDraftRestored,
  onSend,
  onSteer,
  onCancelQueued,
  onReorderQueued,
  onEditQueuedText,
  onSetEditingQueued,
  initialEditingQueuedId = null,
  onSendQueuedNow,
  onStageImage,
  footerLeft,
  lastUserMessage,
  initialAttachments,
  mentionTargets: mentionTargetsProp,
  onSendMention: onSendMentionProp,
  slashCommands,
  compactAvailable,
  onRunSlashCommand,
  quotes = [],
  onRemoveQuote,
  onUpdateQuoteComment,
  onClearQuotes,
}: Props) {
  const contextLastUserMessage = useContext(LastUserMessageContext);
  const mentionContext = useContext(ComposerMentionContext);
  const mentionTargets = mentionTargetsProp ?? mentionContext?.mentionTargets ?? [];
  const onSendMention = onSendMentionProp ?? mentionContext?.onSendMention;
  const restoreMessage = lastUserMessage !== undefined ? lastUserMessage : contextLastUserMessage;
  const inputId = useId();
  const slashListboxId = useId();
  const mentionListboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachSeqRef = useRef(0);
  const stagingRef = useRef(false);
  const pendingCaretRef = useRef<number | null>(null);
  const attachmentScope = useRef({ key: editingScope });
  if (attachmentScope.current.key !== editingScope) attachmentScope.current = { key: editingScope };
  const [text, setTextState] = useState(() => draftKey === undefined ? '' : loadComposerDraft(draftKey));
  const setText = (value: string) => {
    setTextState(value);
    if (draftKey !== undefined) saveComposerDraft(draftKey, value);
  };
  // TASK-287(REQ-2): 커서 앞 `@검색어` 자동완성 팝업 상태(후보·치환 범위·선택 인덱스).
  const [mention, setMention] = useState<{ readonly range: MentionRange; readonly candidates: readonly MentionDeptTarget[]; readonly index: number } | null>(null);
  // TASK-321(REQ-1 · DEC-481): 줄 시작 `/` 슬래시 자동완성 팝업 상태(`@부서명` 팝업과 상호 배타).
  const [slash, setSlash] = useState<{ readonly range: SlashRange; readonly commands: readonly SlashCommandEntry[]; readonly index: number } | null>(null);
  const isCompactAvailable = compactAvailable !== false;
  const mergedSlashCommands = useMemo<readonly SlashCommandEntry[]>(() => {
    const cliEntries: SlashCommandEntry[] = (slashCommands ?? []).map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
      source: 'cli' as const,
      ...(cmd.argHint ? { argHint: cmd.argHint } : {}),
    }));
    return mergeSlashCommands(cliEntries, {
      includeAppBuiltins: true,
      compactAvailable: isCompactAvailable,
    });
  }, [slashCommands, isCompactAvailable]);
  const [attachments, setAttachments] = useState<readonly StagedAttachment[]>(() => initialAttachments ?? []);
  const [draggedQueuedId, setDraggedQueuedId] = useState<string | null>(null);
  const [dragOverQueuedId, setDragOverQueuedId] = useState<string | null>(null);
  const [queueContextMenu, setQueueContextMenu] = useState<{ readonly id: string; readonly x: number; readonly y: number } | null>(null);
  const initialEditingItem = initialEditingQueuedId !== null ? queued.find((item) => item.id === initialEditingQueuedId) ?? null : null;
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(() => initialEditingItem?.id ?? null);
  const [editingText, setEditingText] = useState(() => initialEditingItem?.text ?? '');
  const [editingAttachments, setEditingAttachments] = useState<readonly StagedAttachment[]>(() => initialEditingItem ? [...initialEditingItem.attachments] : []);
  const [editingStaging, setEditingStaging] = useState(false);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);
  const editStagingRef = useRef(false);
  const [queueEditError, setQueueEditError] = useState<string | null>(null);
  const [queueEditNotice, setQueueEditNotice] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<readonly AttachmentInspection[]>([]);
  const [staging, setStaging] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lexiconCursor, setLexiconCursor] = useState<number>(() => text.length);
  const [lexiconAnnouncement, setLexiconAnnouncement] = useState<string>('');
  const guard = useMemo(() => createImeGuard(), []);
  const lexicon = useDesignLexicon({
    enabled: designLexiconEnabled === true && !disabled,
    packs: designLexiconPacks ?? DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
    text,
    cursor: lexiconCursor,
    scopeKey: editingScope ?? target,
    suppressed: slash !== null || mention !== null || disabled,
    isComposing: () => guard.isComposing(),
  });

  const resizeTextarea = (value: string) => {
    const element = textareaRef.current;
    if (!element) return;
    const minHeight = `${COMPOSER_MIN_HEIGHT}px`;
    if (value.length <= SHORT_LINE_CHARS && !value.includes('\n') && element.style.height === minHeight) return;
    element.style.height = minHeight;
    const lineCount = value === '' ? 1 : value.split('\n').length;
    const measured = Math.max(
      composerHeightForLineCount(lineCount),
      element.scrollHeight,
    );
    element.style.height = `${Math.min(measured, 160)}px`;
  };

  useEffect(() => flushComposerDrafts, []);

  useEffect(() => {
    if (restoredDraft === null) return;
    setTextState(restoredDraft.text);
    setLexiconCursor(restoredDraft.text.length);
    if (draftKey !== undefined) saveComposerDraft(draftKey, restoredDraft.text);
    onDraftRestored?.();
  }, [draftKey, onDraftRestored, restoredDraft]);

  useEffect(() => {
    resizeTextarea(text);
  }, [text]);

  // TASK-287(REQ-2): 자동완성으로 치환한 뒤 캐럿을 방금 넣은 `@부서명 ` 끝으로 옮긴다.
  useEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;
    pendingCaretRef.current = null;
    const element = textareaRef.current;
    if (!element) return;
    try {
      element.setSelectionRange(caret, caret);
    } catch {
      // SSR·비제어 입력에서는 무시한다.
    }
  }, [text]);

  useEffect(() => {
    setAttachments([]);
    setWarnings([]);
    setAttachError(null);
    setSlash(null);
    setMention(null);
    setEditingQueuedId(null);
    setEditingText('');
    setEditingAttachments([]);
    setEditingStaging(false);
    editStagingRef.current = false;
    setQueueEditError(null);
    setQueueEditNotice(null);
    setLexiconAnnouncement('');
  }, [editingScope]);

  useEffect(() => {
    if (editingQueuedId === null) return;
    if (queued.some((item) => item.id === editingQueuedId)) return;
    setEditingQueuedId(null);
    setEditingText('');
    setEditingAttachments([]);
    setEditingStaging(false);
    editStagingRef.current = false;
    setQueueEditError(null);
    setQueueEditNotice('이미 전송되었거나 취소된 예약입니다');
    onSetEditingQueued?.(null);
  }, [editingQueuedId, queued, onSetEditingQueued]);

  useEffect(() => {
    if (!editingScope || !onSetEditingQueued) return;
    const clearEditing = onSetEditingQueued;
    return () => clearEditing(null);
  }, [editingScope]);

  const hasQuoteComment = quotes.some((quote) => quote.comment.trim() !== '');
  const hasContent = text.trim() !== '' || attachments.length > 0 || hasQuoteComment;
  const canSubmit = !disabled && !staging && warnings.length === 0 && hasContent;
  const isBusy = mode === 'busy';
  // TASK-679: 파일·폴더 선택과 경로 검사는 이 PC의 경로를 쓰므로 원격 화면에서는 끄고 이미지 붙여넣기·끌어놓기만 받는다.
  const isRemote = useIsRemoteIpc();
  const pathPickerAvailable = useIpc() !== null && !isRemote;

  const stageFiles = async (files: readonly File[]) => {
    if (!onStageImage || files.length === 0 || stagingRef.current || warnings.length > 0) return;
    const scope = attachmentScope.current;
    setAttachError(null);
    const remaining = Math.min(
      MAX_ATTACHMENTS - attachments.filter(attachment => attachment.kind === undefined || attachment.kind === 'image').length,
      ATTACHMENT_LIMITS.maxPaths - attachments.length,
    );
    if (remaining <= 0) {
      setAttachError(`이미지는 한 번에 최대 ${MAX_ATTACHMENTS}장까지 첨부할 수 있습니다.`);
      return;
    }
    stagingRef.current = true;
    setStaging(true);
    try {
      const added: StagedAttachment[] = [];
      for (const file of files.slice(0, remaining)) {
        const mime = normalizeMime(file.type);
        if (!mime) {
          if (attachmentScope.current === scope) setAttachError('PNG · JPG · WEBP · GIF 이미지만 첨부할 수 있습니다.');
          continue;
        }
        const dataUrl = await readFileAsDataUrl(file);
        const comma = dataUrl.indexOf(',');
        const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
        const [res, previewUrl] = await Promise.all([
          onStageImage({ mime, dataBase64, name: file.name || 'clipboard.png' }),
          createThumbnail(file, dataUrl),
        ]);
        if (attachmentScope.current !== scope) return;
        if (!res.ok || !res.path) {
          setAttachError(res.error ?? '이미지를 첨부하지 못했습니다.');
          continue;
        }
        added.push({
          id: `att-${Date.now().toString(36)}-${(attachSeqRef.current += 1)}`,
          name: file.name || `이미지 ${attachments.length + added.length + 1}`,
          path: res.path,
          previewUrl,
        });
      }
      if (added.length > 0 && attachmentScope.current === scope) setAttachments((prev) => [...prev, ...added]);
    } catch (e) {
      if (attachmentScope.current === scope) setAttachError(e instanceof Error ? e.message : '이미지 첨부에 실패했습니다.');
    } finally {
      stagingRef.current = false;
      setStaging(false);
    }
  };

  const addInspected = (items: readonly AttachmentInspection[]) => {
    const added = items.map(item => ({
      id: `att-${Date.now().toString(36)}-${++attachSeqRef.current}`,
      path: item.path,
      name: item.name,
      kind: item.kind,
      ...(item.ext === undefined ? {} : { ext: item.ext }),
      ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
    }));
    setAttachments(prev => {
      const seen = new Set(prev.map(item => item.path));
      return [...prev, ...added.filter(item => {
        if (seen.has(item.path)) return false;
        seen.add(item.path);
        return true;
      })];
    });
  };

  const loadPaths = async (read: () => Promise<readonly AttachmentInspection[]>) => {
    if (disabled || stagingRef.current || warnings.length > 0) return;
    const scope = attachmentScope.current;
    stagingRef.current = true;
    setStaging(true);
    setAttachError(null);
    try {
      const items = await read();
      if (attachmentScope.current !== scope) return;
      const { accepted, warnings: pending, errors } = partitionInspectedAttachments(items);
      const seen = new Set(attachments.map(item => item.path));
      const available = [...accepted, ...pending].filter(item => {
        if (seen.has(item.path)) return false;
        seen.add(item.path);
        return true;
      });
      const remaining = Math.max(0, ATTACHMENT_LIMITS.maxPaths - attachments.length);
      const bounded = available.slice(0, remaining);
      if (available.length > bounded.length) errors.push(`한 번에 ${ATTACHMENT_LIMITS.maxPaths}개까지 첨부할 수 있습니다.`);
      if (errors.length > 0) setAttachError(errors.join(' '));
      addInspected(bounded.filter(item => !item.secretWarning));
      setWarnings(bounded.filter(item => item.secretWarning));
    } catch {
      if (attachmentScope.current === scope) setAttachError('첨부를 검사하지 못했습니다. 다시 선택해 주세요.');
    } finally {
      stagingRef.current = false;
      setStaging(false);
    }
  };

  const pickPaths = (kind: 'file' | 'folder') => void loadPaths(async () => {
    const result = await pickAttachments(kind);
    if (!result.ok) throw new Error('첨부 선택 실패');
    return result.canceled ? [] : result.items;
  });

  const clearComposer = () => {
    setTextState('');
    setLexiconCursor(0);
    if (draftKey !== undefined) clearComposerDraft(draftKey);
    setSlash(null);
    setMention(null);
    setAttachments([]);
    setAttachError(null);
  };

  const composeOutboundText = (rawBody: string): string => (
    quotes.length > 0 ? formatQuotedMessage(quotes, rawBody) : rawBody
  );

  /**
   * TASK-321(REQ-1 · DEC-481): `/new`·`/stop`·`/compact [인자]` 제출 시 앱 공통 액션을 직접 실행한다.
   * 그 외 CLI 슬래시 명령어는 false를 돌려줘 일반 턴 전송(`onSend`)으로 CLI에 전달한다.
   */
  const runAppSlashCommand = (): boolean => {
    if (!onRunSlashCommand || attachments.length > 0 || quotes.length > 0) return false;
    const resolved = resolveSubmittedAppSlashCommand(text, isCompactAvailable);
    if (resolved === null) return false;
    const result = onRunSlashCommand(resolved.name, resolved.args);
    if (result !== false) clearComposer();
    return true;
  };

  /**
   * TASK-287(REQ-2 · Q-291:1): 사용자가 입력창에서 직접 제출한 글의 선두 `@부서명 본문`을 해당 부서로 직접 라우팅한다.
   * 오직 `origin === 'user'` 경로(이 작성창의 제출)일 때만 호출하며 AI 출력 텍스트에는 절대 쓰지 않는다.
   * 첨부가 없고 후보가 비어 있지 않을 때만 적용한다.
   */
  const routeDepartmentMention = (): boolean => {
    if (!onSendMention || mentionTargets.length === 0 || attachments.length > 0) return false;
    const parsed = parseUserDeptMention(text, mentionTargets);
    if (parsed === null) return false;
    onSendMention(parsed.candidate.roleKey, composeOutboundText(parsed.body), parsed.candidate.dept);
    clearComposer();
    if (quotes.length > 0) onClearQuotes?.();
    return true;
  };

  const submit = () => {
    if (!canSubmit || stagingRef.current) return;
    if (runAppSlashCommand()) return;
    if (routeDepartmentMention()) return;
    const outbound = composeOutboundText(text);
    const sent = attachments.length > 0 ? onSend(outbound, attachments) : onSend(outbound);
    if (sent) {
      clearComposer();
      if (quotes.length > 0) onClearQuotes?.();
    }
  };

  const steer = () => {
    if (!canSubmit || stagingRef.current || !onSteer) return;
    const outbound = composeOutboundText(text);
    const sent = attachments.length > 0 ? onSteer(outbound, attachments) : onSteer(outbound);
    if (sent) {
      clearComposer();
      if (quotes.length > 0) onClearQuotes?.();
    }
  };

  /** `/` 슬래시 팝업과 `@부서명` 팝업을 상호 배타적으로 동기화한다. */
  const syncAutocompletePopups = (value: string, caret: number) => {
    const slashRange = detectActiveSlashCommand(value, caret);
    if (slashRange !== null) {
      const matched = filterSlashCommands(mergedSlashCommands, slashRange.query);
      if (matched.length > 0) {
        setSlash({ range: slashRange, commands: matched, index: 0 });
        if (mention !== null) setMention(null);
        return;
      }
    }
    if (slash !== null) setSlash(null);

    if (mentionTargets.length === 0) {
      if (mention !== null) setMention(null);
      return;
    }
    const active = detectActiveMention(value, caret, mentionTargets);
    if (active === null) {
      if (mention !== null) setMention(null);
      return;
    }
    setMention({ range: active.range, candidates: active.candidates, index: 0 });
  };

  const acceptSlashCommand = (cmd: SlashCommandEntry) => {
    if (slash === null) return;
    const applied = applySlashCommand(text, slash.range, cmd);
    pendingCaretRef.current = applied.cursor;
    setText(applied.text);
    setLexiconCursor(applied.cursor);
    setSlash(null);
    setMention(null);
  };

  const acceptMention = (candidate: MentionDeptTarget) => {
    if (mention === null) return;
    const applied = applyMentionCandidate(text, mention.range, candidate);
    pendingCaretRef.current = applied.cursor;
    setText(applied.text);
    setLexiconCursor(applied.cursor);
    setSlash(null);
    setMention(null);
  };

  const handleApplyLexiconTerm = (result: AppliedLexiconTerm, term: LexiconTerm) => {
    pendingCaretRef.current = result.cursor;
    setText(result.text);
    setLexiconCursor(result.cursor);
    setLexiconAnnouncement(`${term.labelKo}을(를) 입력창에 넣었습니다.`);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (lexicon.openCategoryId !== null) {
      if (
        e.key === 'Enter' ||
        e.key === 'Escape' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        return;
      }
    }
    const isUnmodified = !guard.isComposing() && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.altKey && !e.ctrlKey && !e.metaKey;
    const isPlainKey = isUnmodified && !e.shiftKey;
    if (autoListFormat && isUnmodified && e.key === 'Enter' && e.shiftKey) {
      const field = e.currentTarget;
      const continuation = applyAutoListContinuation(field.value, field.selectionStart, field.selectionEnd);
      if (continuation) {
        e.preventDefault();
        const { nextText, nextCursor } = continuation;
        setText(nextText);
        setLexiconCursor(nextCursor);
        syncAutocompletePopups(nextText, nextCursor);
        requestAnimationFrame(() => {
          if (textareaRef.current === field && field.value === nextText) field.setSelectionRange(nextCursor, nextCursor);
        });
        return;
      }
    }
    // TASK-321(REQ-1 · DEC-481): `/` 슬래시 자동완성 팝업 키보드 제어(↑/↓ 이동 · Tab/Enter 삽입 · Esc 닫기 · IME 안전).
    if (slash !== null && isPlainKey) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setSlash((current) => current === null ? current : { ...current, index: (current.index + delta + current.commands.length) % current.commands.length });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const chosen = slash.commands[slash.index] ?? slash.commands[0];
        if (chosen !== undefined) {
          e.preventDefault();
          acceptSlashCommand(chosen);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlash(null);
        return;
      }
    }
    // TASK-287(REQ-2 · Q-291:1): 자동완성 팝업이 떠 있으면 ↑/↓ 이동 · Enter/Tab 완성 · Esc 닫기(IME 조합·Shift/Alt 조합 제외).
    if (mention !== null && isPlainKey) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setMention((current) => current === null ? current : { ...current, index: (current.index + delta + current.candidates.length) % current.candidates.length });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const chosen = mention.candidates[mention.index] ?? mention.candidates[0];
        if (chosen !== undefined) {
          e.preventDefault();
          acceptMention(chosen);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    // DEC-433: BUSY 중 Ctrl/Cmd+Enter는 예약이 아니라 강제 전송(승인 대기 모드는 제외).
    if (shouldSteerOnKey(
      { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode },
      { mode, hasSteer: Boolean(onSteer), composing: guard.isComposing() },
    )) {
      e.preventDefault();
      steer();
      return;
    }
    if (guard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
      e.preventDefault();
      submit();
      return;
    }
    // TASK-155(DEC-141): 빈 입력창 · 커서 맨 앞 · IME 조합 중 아님 → ↑로 직전 사용자 메시지 복원.
    if (
      e.key === 'ArrowUp' &&
      !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
      text === '' &&
      (e.currentTarget.selectionStart ?? 0) === 0 &&
      typeof restoreMessage === 'string' && restoreMessage !== '' &&
      !guard.isComposing() && !e.nativeEvent.isComposing && e.keyCode !== 229
    ) {
      e.preventDefault();
      setText(restoreMessage);
      setLexiconCursor(restoreMessage.length);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onStageImage || disabled) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) images.push(f);
      }
    }
    if (images.length > 0) {
      e.preventDefault();
      void stageFiles(images);
    }
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      setDragOver(!disabled && !stagingRef.current && warnings.length === 0);
    }
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    if (disabled || stagingRef.current || warnings.length > 0) return;
    if (files.length > ATTACHMENT_LIMITS.maxPaths) {
      setAttachError(`한 번에 ${ATTACHMENT_LIMITS.maxPaths}개까지 첨부할 수 있습니다.`);
      return;
    }
    let paths: (string | null)[];
    try {
      paths = files.map(droppedAttachmentPath);
    } catch {
      paths = [];
    }
    const inspectable = isRemote ? [] : paths.filter((item): item is string => item !== null);
    if (pathPickerAvailable && inspectable.length === files.length) {
      void loadPaths(async () => (await inspectAttachments(inspectable)).items);
    } else if (inspectable.length === 0 && onStageImage && files.every(file => normalizeMime(file.type) !== null)) {
      void stageFiles(files);
    } else {
      setAttachError(isRemote
        ? '원격 화면에서는 이미지만 끌어다 놓거나 붙여넣을 수 있습니다.'
        : '드롭한 원본 경로를 확인할 수 없습니다. 파일 첨부 또는 폴더 첨부 버튼으로 선택해 주세요.');
    }
  };

  const stageEditImages = async (files: readonly File[]) => {
    if (!onStageImage || files.length === 0 || editStagingRef.current) return;
    const scope = attachmentScope.current;
    setQueueEditError(null);
    const currentImageCount = editingAttachments.filter((att) => att.kind === undefined || att.kind === 'image').length;
    const remaining = Math.min(
      MAX_ATTACHMENTS - currentImageCount,
      ATTACHMENT_LIMITS.maxPaths - editingAttachments.length,
    );
    if (remaining <= 0) {
      setQueueEditError(`이미지는 한 번에 최대 ${MAX_ATTACHMENTS}장까지 첨부할 수 있습니다.`);
      return;
    }
    editStagingRef.current = true;
    setEditingStaging(true);
    try {
      const added: StagedAttachment[] = [];
      for (const file of files.slice(0, remaining)) {
        const mime = normalizeMime(file.type);
        if (!mime) {
          if (attachmentScope.current === scope) setQueueEditError('PNG · JPG · WEBP · GIF 이미지만 첨부할 수 있습니다.');
          continue;
        }
        const dataUrl = await readFileAsDataUrl(file);
        const comma = dataUrl.indexOf(',');
        const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
        const [res, previewUrl] = await Promise.all([
          onStageImage({ mime, dataBase64, name: file.name || 'clipboard.png' }),
          createThumbnail(file, dataUrl),
        ]);
        if (attachmentScope.current !== scope) return;
        if (!res.ok || !res.path) {
          setQueueEditError(res.error ?? '이미지를 첨부하지 못했습니다.');
          continue;
        }
        added.push({
          id: `att-${Date.now().toString(36)}-${(attachSeqRef.current += 1)}`,
          name: file.name || `이미지 ${editingAttachments.length + added.length + 1}`,
          path: res.path,
          previewUrl,
        });
      }
      if (added.length > 0 && attachmentScope.current === scope) {
        setEditingAttachments((prev) => [...prev, ...added]);
      }
    } catch (e) {
      if (attachmentScope.current === scope) setQueueEditError(e instanceof Error ? e.message : '이미지 첨부에 실패했습니다.');
    } finally {
      editStagingRef.current = false;
      setEditingStaging(false);
    }
  };

  const onEditPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onStageImage || disabled) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) images.push(f);
      }
    }
    if (images.length > 0) {
      e.preventDefault();
      void stageEditImages(images);
    }
  };

  const openQueueEdit = (id: string) => {
    if (!onEditQueuedText) return;
    const message = queued.find((item) => item.id === id);
    if (!message) return;
    setEditingQueuedId(id);
    setEditingText(message.text);
    setEditingAttachments([...message.attachments]);
    setEditingStaging(false);
    editStagingRef.current = false;
    setQueueEditError(null);
    onSetEditingQueued?.(id);
  };

  const cancelQueueEdit = () => {
    setEditingQueuedId(null);
    setEditingText('');
    setEditingAttachments([]);
    setEditingStaging(false);
    editStagingRef.current = false;
    setQueueEditError(null);
    onSetEditingQueued?.(null);
  };

  const saveQueueEdit = () => {
    if (!editingQueuedId || !onEditQueuedText || editStagingRef.current) return;
    const message = queued.find((item) => item.id === editingQueuedId);
    if (!message) {
      cancelQueueEdit();
      return;
    }
    if (!editingText.trim() && editingAttachments.length === 0) {
      setQueueEditError('내용이 비어 있습니다');
      return;
    }
    if (onEditQueuedText(editingQueuedId, editingText, editingAttachments)) cancelQueueEdit();
  };

  // Head 창(부서 후보가 있을 때)만 `@부서명 직접 전달` 힌트를 보인다.
  const mentionHint = mentionTargets.length > 0 && onSendMention ? ' · @부서명 직접 전달' : '';
  const directMentionDept = useMemo(() => {
    if (!onSendMention || mentionTargets.length === 0 || attachments.length > 0) return null;
    const parsed = parseUserDeptMention(text, mentionTargets);
    if (parsed !== null) return parsed.candidate.dept;
    const prefix = /^\s*@(\S+)/.exec(text);
    if (!prefix) return null;
    const token = prefix[1]!.toLowerCase();
    const matched = mentionTargets.find(
      (candidate) =>
        candidate.dept.toLowerCase() === token
        || candidate.aliases.some((alias) => alias.toLowerCase() === token),
    );
    return matched?.dept ?? null;
  }, [onSendMention, mentionTargets, attachments.length, text]);
  const activeListboxId = slash !== null ? slashListboxId : mention !== null ? mentionListboxId : undefined;
  const activeOptionId =
    slash !== null
      ? `${slashListboxId}-opt-${slash.index}`
      : mention !== null
        ? `${mentionListboxId}-opt-${mention.index}`
        : undefined;
  const placeholder =
    mode === 'busy'
      ? `${target} 응답 중 · Enter 예약 전송 · ${STEER_SHORTCUT_HINT} 강제 전송 · Ctrl+V 이미지 첨부`
      : mode === 'not-started'
        ? `${target} 메시지 입력 · 전송 시 세션을 자동 시작합니다${mentionHint} · Ctrl+V 이미지 첨부`
        : mode === 'awaiting-approval'
          ? `${target} 승인 대기 중 · 메시지는 미리 입력해 예약할 수 있습니다`
          : mode === 'exited'
            ? `${target} 세션이 종료되었습니다. 위 배너에서 다시 시작해 주세요.`
            : `${target} 세션에 메시지 입력 · Enter 전송 · Shift+Enter 줄바꿈${mentionHint} · Ctrl+V 이미지`;

  const submitLabel =
    mode === 'busy' || mode === 'awaiting-approval' ? '예약 전송' : mode === 'not-started' ? '시작 후 전송' : '전송';

  return (
    <div
      className={`composer-wrap${dragOver ? ' drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onBlur={(e) => {
        // TASK-287 · TASK-321: 작성창 밖으로 포커스가 빠지면 `@부서명`·`/` 자동완성 팝업과 용어 도우미 팝오버를 닫는다.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setMention(null);
          setSlash(null);
          lexicon.closePicker();
        }
      }}
    >
      {queued.length > 0 && queueHoldNotice !== null && (
        <div className="queue-hold-notice small secondary" role="status">
          {queueHoldNotice}
        </div>
      )}
      {queueEditNotice !== null && (
        <div className="queue-edit-notice small secondary" role="status">
          {queueEditNotice}
        </div>
      )}
      {queued.length > 0 && (
        <div className="queue-chips" aria-label="예약된 메시지">
          <span className="muted small">⏱ 예약됨 ({queued.length}):</span>
          {queued.map((m, index) => (
            <span
              className={`queue-chip${dragOverQueuedId === m.id ? ' queue-reorder-target' : ''}`}
              key={m.id}
              tabIndex={disabled ? -1 : 0}
              role="group"
              aria-label={`예약 메시지 ${index + 1}: ${previewSnippet(m)}`}
              draggable={!disabled && queued.length > 1}
              onContextMenu={(event) => {
                if (disabled || !onEditQueuedText) return;
                event.preventDefault();
                event.stopPropagation();
                setQueueContextMenu({ id: m.id, x: event.clientX, y: event.clientY });
              }}
              onKeyDown={(event) => {
                if (disabled || !onEditQueuedText) return;
                if (event.key === 'F2' || event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setQueueContextMenu({ id: m.id, x: rect.left, y: rect.bottom });
                }
              }}
              onDragStart={(event) => {
                setDraggedQueuedId(m.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', m.id);
              }}
              onDragOver={(event) => {
                if (!draggedQueuedId || draggedQueuedId === m.id || event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDragOverQueuedId(m.id);
              }}
              onDragLeave={() => setDragOverQueuedId((current) => current === m.id ? null : current)}
              onDrop={(event) => {
                if (event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                event.stopPropagation();
                const fromId = draggedQueuedId ?? event.dataTransfer.getData('text/plain');
                const fromIndex = queued.findIndex((item) => item.id === fromId);
                if (fromIndex >= 0 && fromIndex !== index) onReorderQueued?.(fromIndex, index);
                setDraggedQueuedId(null);
                setDragOverQueuedId(null);
              }}
              onDragEnd={() => {
                setDraggedQueuedId(null);
                setDragOverQueuedId(null);
              }}
            >
              {editingQueuedId === m.id ? (
                <div className="queue-edit" role="group" aria-label={`예약 ${index + 1} 내용 수정`}>
                  {editingAttachments.length > 0 && (
                    <div className="queue-edit-attachments" aria-label="수정 중인 첨부 목록">
                      {editingAttachments.map((att) => {
                        const { icon, label, name } = describeAttachment({ ...att, kind: att.kind ?? 'image' });
                        return (
                          <span className="queue-edit-attach-chip" key={att.id}>
                            {att.previewUrl ? (
                              <img src={att.previewUrl} alt={name} className="attach-thumb" />
                            ) : <span role="img" aria-label={label}>{icon}</span>}
                            <span className="attach-name small" title={name}>{name}</span>
                            <button
                              type="button"
                              className="chip-x"
                              aria-label={`${name} 첨부 제거`}
                              disabled={disabled || editingStaging}
                              onClick={() => {
                                setEditingAttachments((prev) => prev.filter((x) => x.id !== att.id));
                                setQueueEditError(null);
                              }}
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <textarea
                    className="textarea queue-edit-textarea"
                    rows={3}
                    aria-label={`예약 ${index + 1} 내용 수정`}
                    value={editingText}
                    autoFocus
                    onFocus={(event) => event.currentTarget.setSelectionRange(editingText.length, editingText.length)}
                    onChange={(event) => setEditingText(event.target.value)}
                    onPaste={onEditPaste}
                    onCompositionStart={() => guard.compositionStart()}
                    onCompositionEnd={() => guard.compositionEnd()}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelQueueEdit();
                        return;
                      }
                      if (guard.shouldSubmit({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode })) {
                        event.preventDefault();
                        saveQueueEdit();
                      }
                    }}
                  />
                  <div className="queue-edit-actions queue-edit-actions-row">
                    {onStageImage && (
                      <>
                        <input
                          ref={editFileInputRef}
                          type="file"
                          accept="image/*"
                          multiple
                          className="sr-only"
                          aria-label="수정 메시지에 이미지 추가"
                          onChange={(event) => {
                            const files = Array.from(event.currentTarget.files ?? []);
                            event.currentTarget.value = '';
                            if (files.length > 0) void stageEditImages(files);
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-sm queue-edit-add-image"
                          disabled={disabled || editingStaging || editingAttachments.filter((att) => att.kind === undefined || att.kind === 'image').length >= MAX_ATTACHMENTS}
                          onClick={() => editFileInputRef.current?.click()}
                        >
                          🖼️ 이미지 추가
                        </button>
                      </>
                    )}
                    <div className="queue-edit-actions-right">
                      <button type="button" className="btn btn-sm" onClick={cancelQueueEdit}>취소</button>
                      <button type="button" className="btn btn-sm btn-accent" disabled={editingStaging} onClick={saveQueueEdit}>저장</button>
                    </div>
                  </div>
                  {queueEditError && <span className="dispatch-error small" role="alert">{queueEditError}</span>}
                </div>
              ) : (
              <>
                <button
                  type="button"
                  className="queue-chip-main"
                  title={QUEUE_CHIP_MAIN_TITLE}
                  disabled={disabled || !onEditQueuedText}
                  onClick={() => openQueueEdit(m.id)}
                >
                  <span className="queue-chip-text">{previewSnippet(m)}</span>
                </button>
                {onSendQueuedNow && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost queue-chip-send-now"
                    title="현재 응답을 중단하고 이 예약 메시지를 지금 바로 전송합니다"
                    aria-label={`예약 ${index + 1} 지금 전송`}
                    disabled={disabled || mode === 'not-started'}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSendQueuedNow(m.id);
                    }}
                  >
                    ⚡ 지금 전송
                  </button>
                )}
              </>
              )}
              {editingQueuedId !== m.id && queued.length > 1 && onReorderQueued && (
                <span className="queue-reorder-buttons" aria-label={`${previewSnippet(m)} 순서 이동`}>
                  <button
                    type="button"
                    className="queue-reorder-button"
                    aria-label={`예약 ${index + 1}번째를 위로 이동: ${previewSnippet(m)}`}
                    disabled={disabled || index === 0}
                    onClick={(event) => {
                      event.stopPropagation();
                      onReorderQueued(index, index - 1);
                    }}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    className="queue-reorder-button"
                    aria-label={`예약 ${index + 1}번째를 아래로 이동: ${previewSnippet(m)}`}
                    disabled={disabled || index === queued.length - 1}
                    onClick={(event) => {
                      event.stopPropagation();
                      onReorderQueued(index, index + 1);
                    }}
                  >
                    ▼
                  </button>
                </span>
              )}
              {editingQueuedId !== m.id && onCancelQueued && (
                <button
                  type="button"
                  className="chip-x"
                  aria-label="예약 취소"
                  disabled={disabled}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelQueued(m.id);
                  }}
                >
                  ✕
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {queueContextMenu && (
        <ContextMenu
          x={queueContextMenu.x}
          y={queueContextMenu.y}
          label="예약 메시지 메뉴"
          actions={[{
            id: 'edit',
            label: '내용 수정',
            onSelect: () => openQueueEdit(queueContextMenu.id),
          } satisfies ContextMenuAction]}
          onClose={() => setQueueContextMenu(null)}
        />
      )}

      {(attachments.length > 0 || attachError) && (
        <div className="attach-chips" aria-label="첨부된 항목">
          {attachments.map((att, index) => {
            const { icon, label, name, size } = describeAttachment({ ...att, kind: att.kind ?? 'image' });
            const imageIndex = attachments.slice(0, index + 1).filter((item) => item.previewUrl !== undefined).length;
            return (
              <span className="attach-chip" key={att.id}>
                {att.previewUrl ? (
                  <span className="composer-thumb-wrap">
                    <img src={att.previewUrl} alt={name} className="attach-thumb" />
                    {/* TASK-175(TASK-087 후속): 첨부 이미지 썸네일 순번 배지 #1, #2, … */}
                    <span className="composer-thumb-index" aria-label={`이미지 ${imageIndex}번`}>#{imageIndex}</span>
                  </span>
                ) : <span role="img" aria-label={label}>{icon}</span>}
                <span className="attach-name small" title={name}>{name}</span>
                {size && <span className="small muted">{size}</span>}
                <button
                  type="button"
                  className="chip-x"
                  aria-label={`${name} 첨부 제거`}
                  disabled={disabled}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                >
                  ✕
                </button>
              </span>
            );
          })}
          {attachError && (
            <span className="dispatch-error small" role="alert">
              {attachError}
            </span>
          )}
        </div>
      )}

      {warnings.length > 0 && (
        <section className="attachment-warning" aria-label="비밀 파일 첨부 확인">
          <strong>비밀 정보가 포함될 수 있는 파일입니다</strong>
          {warnings.map((item, index) => <p key={index}>{describeAttachment(item).name} · {inspectedMessage(item, item.secretWarning ?? '')}</p>)}
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => setWarnings([])}>첨부하지 않기</button>
            <button type="button" className="btn btn-sm btn-accent" disabled={disabled} onClick={() => {
              addInspected(warnings);
              setWarnings([]);
            }}>확인 후 첨부</button>
          </div>
        </section>
      )}
      {quotes.length > 0 && (
        <section className="composer-quotes" aria-label="인용 답글 트레이">
          <div className="composer-quotes-head">
            <span className="composer-quotes-title">
              💬 인용 답글 ({quotes.length}/{MAX_CHAT_QUOTES})
            </span>
            {quotes.length > 1 && onClearQuotes && (
              <button
                type="button"
                className="link-btn composer-quotes-clear"
                disabled={disabled}
                onClick={onClearQuotes}
              >
                모두 비우기
              </button>
            )}
          </div>
          <div className="composer-quotes-list">
            {quotes.map((quote) => {
              const roleLabel = quote.sourceRole === 'ai' ? 'AI 답변' : '내 메시지';
              return (
                <div className={`composer-quote-card is-${quote.sourceRole}`} key={quote.id}>
                  <div className="composer-quote-top">
                    <span className={`composer-quote-role is-${quote.sourceRole}`}>{roleLabel}</span>
                    <span className="composer-quote-excerpt" title={quote.excerpt}>{quote.excerpt}</span>
                    <button
                      type="button"
                      className="chip-x composer-quote-remove"
                      aria-label={`${roleLabel} 인용 제거`}
                      disabled={disabled}
                      onClick={() => onRemoveQuote?.(quote.id)}
                    >
                      ×
                    </button>
                  </div>
                  <textarea
                    className="composer-quote-comment-input"
                    value={quote.comment}
                    maxLength={MAX_QUOTE_COMMENT_CHARS}
                    disabled={disabled}
                    placeholder="이 부분에 덧붙일 코멘트 (선택)"
                    aria-label={`${roleLabel} 인용 코멘트`}
                    onChange={(e) => onUpdateQuoteComment?.(quote.id, e.target.value)}
                    onBlur={() => guard.compositionEnd()}
                    onCompositionStart={() => guard.compositionStart()}
                    onCompositionEnd={() => guard.compositionEnd()}
                    onKeyDown={(e) => {
                      if (shouldSteerOnKey(
                        { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode },
                        { mode, hasSteer: Boolean(onSteer), composing: guard.isComposing() },
                      )) {
                        e.preventDefault();
                        steer();
                        return;
                      }
                      if (guard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
                        e.preventDefault();
                        submit();
                      }
                    }}
                  />
                </div>
              );
            })}
          </div>
          {quotes.length >= MAX_CHAT_QUOTES && (
            <div className="composer-quotes-limit" role="status">
              인용은 최대 {MAX_CHAT_QUOTES}건까지 담을 수 있습니다.
            </div>
          )}
        </section>
      )}
      {pathPickerAvailable && (
        <div className="composer-actions">
          <button type="button" className="btn btn-sm attach-trigger" disabled={disabled || staging || warnings.length > 0} onClick={() => pickPaths('folder')}>📁 폴더 첨부</button>
          <button type="button" className="btn btn-sm attach-trigger" disabled={disabled || staging || warnings.length > 0} onClick={() => pickPaths('file')}>📎 파일 첨부</button>
        </div>
      )}
      {isRemote && (
        <p className="small muted composer-remote-note">원격 연결 중에는 파일·폴더 첨부를 쓸 수 없습니다. 이미지는 붙여넣을 수 있습니다.</p>
      )}
      {directMentionDept !== null && (
        <div className="row" role="status" data-testid="composer-direct-mention-chip">
          <span className="pill tone-accent">↪ Head 거치지 않고 [{directMentionDept}]로 직접 전달</span>
        </div>
      )}
      <div className="dlx-anchor-wrap">
        {designLexiconEnabled === true && (
          <Suspense fallback={null}>
            <DesignLexiconPopover
              open={lexicon.openCategoryId !== null}
              matches={lexicon.matches}
              activeMatch={lexicon.activeMatch}
              terms={lexicon.activeTerms}
              reducedMotion={reducedMotion}
              audioMuted={lexicon.muted}
              onToggleAudioMute={() => lexicon.setMuted((m) => !m)}
              onSwitchCategory={lexicon.openCategory}
              onSelect={(term, insertMode) => lexicon.selectTerm(term, insertMode, handleApplyLexiconTerm)}
              onClose={lexicon.closePicker}
            />
            <DesignLexiconChipBar
              matches={lexicon.matches}
              activeCategoryId={lexicon.openCategoryId}
              getTermCount={lexicon.getCategoryTermCount}
              onToggleCategory={lexicon.toggleCategory}
              onDismissCategory={lexicon.dismissCategory}
              onDismissAll={lexicon.dismissAll}
            />
          </Suspense>
        )}
        <span className="dlx-sr-only" aria-live="polite">
          {lexiconAnnouncement}
        </span>
        <div className="composer-bar">
          {slash !== null && slash.commands.length > 0 && (
            <SlashCommandPopover
              commands={slash.commands}
              activeIndex={slash.index}
              query={slash.range.query}
              listboxId={slashListboxId}
              onSelect={acceptSlashCommand}
              onHoverIndex={(index) => setSlash((current) => (current === null ? current : { ...current, index }))}
            />
          )}
          {slash === null && mention !== null && mention.candidates.length > 0 && (
            <div id={mentionListboxId} className="v16-mention-popup" role="listbox" aria-label="부서 멘션 자동완성">
              {mention.candidates.map((candidate, index) => (
                <button
                  key={candidate.roleKey}
                  id={`${mentionListboxId}-opt-${index}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === mention.index}
                  className={`v16-mention-item${index === mention.index ? ' is-active' : ''}`}
                  // onMouseDown: 입력창 blur로 팝업이 닫히기 전에 완성하도록 클릭 대신 누름 시점에 처리한다.
                  onMouseDown={(event) => {
                    event.preventDefault();
                    acceptMention(candidate);
                  }}
                >
                  <span className="v16-mention-dept">@{candidate.dept}</span>
                  <span className="v16-mention-alias">{candidate.aliases.slice(0, 3).join(' · ')}</span>
                  <span className="v16-mention-rank">{candidate.rank}</span>
                </button>
              ))}
            </div>
          )}
          <label className="sr-only" htmlFor={inputId}>
            {target} 세션에 보낼 메시지
          </label>
          <textarea
            ref={textareaRef}
            id={inputId}
            data-composer-input="true"
            className="textarea"
            rows={1}
            value={text}
            disabled={disabled}
            placeholder={placeholder}
            aria-autocomplete={activeListboxId !== undefined ? 'list' : undefined}
            aria-controls={activeListboxId}
            aria-activedescendant={activeOptionId}
            onChange={(e) => {
              const nextCaret = e.target.selectionStart ?? e.target.value.length;
              setText(e.target.value);
              setLexiconCursor(nextCaret);
              syncAutocompletePopups(e.target.value, nextCaret);
            }}
            onSelect={(e) => {
              const nextCaret = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
              setLexiconCursor(nextCaret);
              syncAutocompletePopups(e.currentTarget.value, nextCaret);
            }}
            onClick={(e) => setLexiconCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onKeyUp={(e) => setLexiconCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onBlur={() => guard.compositionEnd()}
            onCompositionStart={() => guard.compositionStart()}
            onCompositionEnd={() => guard.compositionEnd()}
            onPaste={onPaste}
            onKeyDown={onKeyDown}
          />
          {isBusy && onSteer && (
            <button className="btn btn-sm" type="button" disabled={!canSubmit} title={`현재 응답을 중단하고 이 메시지를 즉시 전송합니다 (${STEER_SHORTCUT_HINT})`} onClick={steer}>
              강제 전송
            </button>
          )}
          <button className="btn btn-accent" type="button" disabled={!canSubmit} onClick={submit}>
            {submitLabel}
          </button>
        </div>
      </div>
      {footerLeft ? <div className="composer-foot">{footerLeft}</div> : null}
    </div>
  );
}
