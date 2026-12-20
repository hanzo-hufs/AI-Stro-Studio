/**
 * TASK-155(DEC-227 · Q-83:1 · Q-124:2) · TASK-226(DEC-336): 인스펙터 `아이디어 메모` 저장·전달 로직(순수 함수).
 * - 저장은 앱 로컬 전용: 오직 window.localStorage(`ai-stro.idea-memo.v1`)에만 보관한다(프로젝트 파일 · Git · IPC 무관).
 * - TASK-226(DEC-336): 사용자가 `Head에게 보내기` 버튼을 누른 메모만 호출부가 넘긴 콜백으로 Head 세션에 전달한다.
 *   이 모듈은 저장소·네트워크 · 채팅 경로를 직접 호출하지 않고, 문구 조립 · 보내기 가능 판단 · 중복 방지 · 높이 계산만 한다.
 * - 프로젝트 ID별로 분리 보관한다(`{ [projectId]: IdeaMemo[] }`).
 */

export const IDEA_MEMO_STORAGE_KEY = 'ai-stro.idea-memo.v1';
export const IDEA_MEMO_MAX_ITEMS = 200;
/** TASK-226(DEC-336): 한 줄 입력 → 여러 줄 메모로 바뀌며 글자 상한을 500 → 2000으로 올렸다(저장 키·형식 호환 유지). */
export const IDEA_MEMO_MAX_TEXT = 2000;
/** TASK-226(DEC-336): Head에게 보낼 때 본문 앞에 붙이는 한 줄 머리말. */
export const IDEA_MEMO_HEAD_PREFIX = '[아이디어 메모]';
/** TASK-226(DEC-336): 같은 메모를 2초 안에 두 번 보내지 않는다. */
export const IDEA_MEMO_HEAD_DEDUPE_MS = 2000;
/** TASK-226(REQ-1): 입력칸 최소 높이(px) — CSS `.idea-memo-input` min-height와 같은 값. */
export const IDEA_MEMO_MIN_HEIGHT_PX = 34;
/** TASK-226(REQ-1): 입력칸 자동 확장 최대 높이 = 화면 높이의 약 40%. */
export const IDEA_MEMO_MAX_HEIGHT_RATIO = 0.4;

export interface IdeaMemo {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
  readonly createdAt: string;
  /** TASK-226(DEC-336): 마지막으로 Head에게 보낸 시각(ISO). 보낸 적이 없으면 생략(옛 저장 데이터와 호환). */
  readonly sentAt?: string;
}

export interface IdeaMemoStore {
  readonly [projectId: string]: readonly IdeaMemo[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** 입력 문자열을 정리한다(앞뒤 공백 제거, 줄바꿈 보존, 최대 2000자 절단). */
export function normalizeIdeaMemoText(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length <= IDEA_MEMO_MAX_TEXT) return trimmed;
  return trimmed.slice(0, IDEA_MEMO_MAX_TEXT).trimEnd();
}

function toIsoString(now: number | string | Date): string {
  if (now instanceof Date) return Number.isNaN(now.getTime()) ? '' : now.toISOString();
  if (typeof now === 'number') return Number.isFinite(now) ? new Date(now).toISOString() : '';
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString();
  }
  return '';
}

function sanitizeItem(raw: unknown, index: number): IdeaMemo | null {
  if (!isRecord(raw)) return null;
  const rawText = raw.text;
  if (typeof rawText !== 'string') return null;
  const text = normalizeIdeaMemoText(rawText);
  if (text === '') return null;
  const rawId = raw.id;
  const id = typeof rawId === 'string' && rawId.trim() !== '' ? rawId : `memo-restored-${index}`;
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  const rawSentAt = raw.sentAt;
  if (typeof rawSentAt === 'string' && rawSentAt.trim() !== '' && !Number.isNaN(Date.parse(rawSentAt))) {
    return { id, text, done: raw.done === true, createdAt, sentAt: rawSentAt };
  }
  return { id, text, done: raw.done === true, createdAt };
}

function sanitizeItems(raw: unknown): IdeaMemo[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaMemo[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= IDEA_MEMO_MAX_ITEMS) break;
    const item = sanitizeItem(entry, out.length);
    if (item === null || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/** 아이디어 메모 배열 JSON을 안전하게 복구한다. 손상 JSON·비배열은 빈 배열. */
export function loadIdeaMemos(raw: string | null | undefined): IdeaMemo[] {
  if (raw === null || raw === undefined || raw.trim() === '') return [];
  try {
    return sanitizeItems(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** 아이디어 메모 배열을 저장용 JSON 문자열로 직렬화한다. */
export function serializeIdeaMemos(items: readonly IdeaMemo[]): string {
  return JSON.stringify(sanitizeItems(items));
}

function nextMemoId(items: readonly IdeaMemo[], now: number | string | Date): string {
  const stampSource = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  const stamp = Number.isFinite(stampSource) ? Math.max(0, Math.floor(stampSource)).toString(36) : '0';
  const taken = new Set(items.map((item) => item.id));
  let seq = 0;
  let candidate = `memo-${stamp}`;
  while (taken.has(candidate)) {
    seq += 1;
    candidate = `memo-${stamp}-${seq}`;
  }
  return candidate;
}

/**
 * 새 메모를 맨 앞에 추가한 새 배열을 돌려준다.
 * - 빈 문자열/공백만 있는 입력은 거부한다(원본 배열 그대로 반환).
 * - 최대 2000자로 자른다.
 * - 이미 200건이면 추가하지 않는다(원본 배열 그대로 반환).
 */
export function addIdeaMemo(
  items: readonly IdeaMemo[],
  text: string,
  now: number | string | Date = Date.now(),
): readonly IdeaMemo[] {
  const clean = normalizeIdeaMemoText(text);
  if (clean === '') return items;
  if (items.length >= IDEA_MEMO_MAX_ITEMS) return items;
  const item: IdeaMemo = {
    id: nextMemoId(items, now),
    text: clean,
    done: false,
    createdAt: toIsoString(now),
  };
  return [item, ...items];
}

/** 지정한 메모의 완료 상태를 뒤집는다. 없는 ID면 원본 배열 그대로. */
export function toggleIdeaMemo(items: readonly IdeaMemo[], id: string): readonly IdeaMemo[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { ...item, done: !item.done };
  });
  return changed ? next : items;
}

/** 지정한 메모를 삭제한다. 없는 ID면 원본 배열 그대로. */
export function deleteIdeaMemo(items: readonly IdeaMemo[], id: string): readonly IdeaMemo[] {
  const next = items.filter((item) => item.id !== id);
  return next.length === items.length ? items : next;
}

/**
 * TASK-296: 지정한 메모의 본문만 교체한다.
 * - `normalizeIdeaMemoText` 적용(앞뒤 공백 제거 · 줄바꿈 보존 · 최대 2000자 절단).
 * - 정리 후 빈 문자열 · 없는 id · 기존 text와 완전히 같으면 원본 배열 그대로(불필요한 리렌더/쓰기 방지).
 * - `id`, `done`, `createdAt`, `sentAt` 등 기존 필드는 보존하고 `text`만 교체한다.
 */
export function editIdeaMemo(items: readonly IdeaMemo[], id: string, nextText: string): readonly IdeaMemo[] {
  const clean = normalizeIdeaMemoText(nextText);
  if (clean === '') return items;
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id || item.text === clean) return item;
    changed = true;
    return { ...item, text: clean };
  });
  return changed ? next : items;
}

/** TASK-226(DEC-336): 지정한 메모를 `Head에게 보냄(전달됨)`으로 표시한다. 없는 ID면 원본 배열 그대로. */
export function markIdeaMemoSent(items: readonly IdeaMemo[], id: string, now: number | string | Date = Date.now()): readonly IdeaMemo[] {
  const iso = toIsoString(now);
  if (iso === '') return items;
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { ...item, sentAt: iso };
  });
  return changed ? next : items;
}

/** 프로젝트 ID별 저장소 JSON을 안전하게 복구한다. 손상 JSON은 빈 저장소. */
export function loadIdeaMemoStore(raw: string | null | undefined): IdeaMemoStore {
  if (raw === null || raw === undefined || raw.trim() === '') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return {};
    const store: Record<string, readonly IdeaMemo[]> = {};
    for (const [projectId, value] of Object.entries(parsed)) {
      if (projectId.trim() === '') continue;
      const items = sanitizeItems(value);
      if (items.length > 0) store[projectId] = items;
    }
    return store;
  } catch {
    return {};
  }
}

export function serializeIdeaMemoStore(store: IdeaMemoStore): string {
  const out: Record<string, readonly IdeaMemo[]> = {};
  for (const [projectId, value] of Object.entries(store)) {
    if (projectId.trim() === '') continue;
    const items = sanitizeItems(value);
    if (items.length > 0) out[projectId] = items;
  }
  return JSON.stringify(out);
}

/** 프로젝트 ID에 해당하는 메모 목록(없으면 빈 배열). */
export function memosForProject(store: IdeaMemoStore, projectId: string): readonly IdeaMemo[] {
  return store[projectId] ?? [];
}

/** 프로젝트 ID의 메모 목록만 교체한 새 저장소를 만든다(빈 목록이면 항목 제거). */
export function updateProjectMemos(store: IdeaMemoStore, projectId: string, items: readonly IdeaMemo[]): IdeaMemoStore {
  if (projectId.trim() === '') return store;
  if (items.length === 0) {
    if (!(projectId in store)) return store;
    const next = { ...store };
    delete next[projectId];
    return next;
  }
  return { ...store, [projectId]: items };
}

/* ---------------------------------------------------------------------------
 * TASK-226(DEC-336): 자동 확장 입력칸 높이 계산(순수 함수)
 * ------------------------------------------------------------------------- */

/** 화면 높이에 대한 입력칸 최대 높이(px). 화면 높이를 모르면(SSR 등) 최소 높이로 둔다. */
export function ideaMemoMaxHeight(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return IDEA_MEMO_MIN_HEIGHT_PX;
  return Math.max(IDEA_MEMO_MIN_HEIGHT_PX, Math.round(viewportHeight * IDEA_MEMO_MAX_HEIGHT_RATIO));
}

export interface IdeaMemoHeightInput {
  /** 내용 전체 높이(px, 스크롤 높이 + 테두리). */
  readonly contentHeight: number;
  /** 사용자가 모서리를 끌어 정한 높이(px). 없으면 null. */
  readonly userHeight?: number | null;
  /** 최소 높이(px). 생략하면 IDEA_MEMO_MIN_HEIGHT_PX. */
  readonly minHeight?: number;
  /** 최대 높이(px). 이보다 커지면 칸 안에서 스크롤된다. */
  readonly maxHeight: number;
}

/**
 * 자동 확장 높이: `max(최소 높이, 사용자가 정한 높이, 내용 높이)`를 최대 높이에서 멈춘다.
 * - 사용자가 정한 높이(userHeight)가 내용보다 크면 그 높이를 유지한다(자동 축소가 덮어쓰지 않는다).
 * - 내용이 사용자가 정한 높이보다 커지면 그만큼 키운다.
 * - 글을 지우면 userHeight가 없는 한 최소 높이까지 다시 줄어든다.
 */
export function computeIdeaMemoHeight(input: IdeaMemoHeightInput): number {
  const min = Math.max(1, input.minHeight ?? IDEA_MEMO_MIN_HEIGHT_PX);
  const max = Math.max(min, Math.round(input.maxHeight));
  const user = input.userHeight === null || input.userHeight === undefined || !Number.isFinite(input.userHeight)
    ? 0
    : input.userHeight;
  const content = Number.isFinite(input.contentHeight) ? input.contentHeight : min;
  const desired = Math.max(min, user, content);
  return Math.min(Math.round(desired), max);
}

/**
 * ResizeObserver가 보고한 높이가 "우리가 적용한 높이"와 다르면 사용자가 모서리를 끌어 정한 높이로 본다.
 * 차이 허용 오차(px) 안이면 이전 userHeight를 유지한다. 적용 기록이 없으면(최초 관찰) 사용자 조절로 보지 않는다.
 */
export function nextIdeaMemoUserHeight(
  observedHeight: number,
  appliedHeight: number | null,
  currentUserHeight: number | null,
  tolerance = 1,
): number | null {
  if (appliedHeight === null || !Number.isFinite(observedHeight)) return currentUserHeight;
  if (Math.abs(observedHeight - appliedHeight) <= tolerance) return currentUserHeight;
  return Math.round(observedHeight);
}

/* ---------------------------------------------------------------------------
 * TASK-226(DEC-336): Head에게 보내기 — 문구 조립 · 보내기 가능 판단 · 중복 전송 방지(순수 함수)
 * ------------------------------------------------------------------------- */

/** 메모 본문을 Head 사용자 메시지로 조립한다. 첫 줄에 `[아이디어 메모]` 머리말을 붙이고 줄바꿈은 그대로 둔다. */
export function formatIdeaMemoHeadMessage(text: string): string {
  const clean = normalizeIdeaMemoText(text);
  if (clean === '') return '';
  return `${IDEA_MEMO_HEAD_PREFIX}\n${clean}`;
}

/** 같은 메모를 2초 안에 다시 보내지 않도록 판단한다. 마지막 전송 시각이 없으면 보낼 수 있다. */
export function canSendIdeaMemo(lastSentAt: number | null | undefined, now: number, windowMs: number = IDEA_MEMO_HEAD_DEDUPE_MS): boolean {
  if (lastSentAt === null || lastSentAt === undefined || !Number.isFinite(lastSentAt)) return true;
  if (!Number.isFinite(now)) return false;
  return now - lastSentAt >= windowMs;
}

export type IdeaMemoHeadBlockReason = 'no-head' | 'start-error' | 'exited' | 'not-started';

export interface IdeaMemoHeadTargetState {
  /** 활성 Head 세션(권한대행 중이면 대행 Head)이 있는가. */
  readonly hasHead: boolean;
  /** Head 세션이 시작되었는가(세션 ID가 묶였는가). */
  readonly started: boolean;
  /** Head 세션이 종료되었는가. */
  readonly exited: boolean;
  /** Head 세션 시작 실패 사유(없으면 null). */
  readonly startError: string | null;
}

export interface IdeaMemoHeadAvailability {
  readonly canSend: boolean;
  /** 보낼 수 없을 때 한 줄 이유(보낼 수 있으면 빈 문자열). */
  readonly reason: string;
  readonly blockReason: IdeaMemoHeadBlockReason | null;
}

const IDEA_MEMO_HEAD_REASON: Readonly<Record<IdeaMemoHeadBlockReason, string>> = {
  'no-head': '활성 Head 세션이 없어 보낼 수 없습니다.',
  'start-error': 'Head 세션 시작에 실패해 보낼 수 없습니다.',
  exited: 'Head 세션이 종료되어 보낼 수 없습니다.',
  'not-started': 'Head 세션이 아직 시작되지 않아 보낼 수 없습니다.',
};

/** Head에게 보낼 수 있는 상태인지 판단한다. 우선순위: Head 없음 → 시작 오류 → 종료 → 미시작. */
export function evaluateIdeaMemoHeadTarget(state: IdeaMemoHeadTargetState): IdeaMemoHeadAvailability {
  let blockReason: IdeaMemoHeadBlockReason | null = null;
  if (!state.hasHead) blockReason = 'no-head';
  else if (state.startError !== null && state.startError.trim() !== '') blockReason = 'start-error';
  else if (state.exited) blockReason = 'exited';
  else if (!state.started) blockReason = 'not-started';
  if (blockReason === null) return { canSend: true, reason: '', blockReason: null };
  return { canSend: false, reason: IDEA_MEMO_HEAD_REASON[blockReason], blockReason };
}

export type IdeaMemoSendDecision =
  | { readonly action: 'send'; readonly message: string }
  | { readonly action: 'duplicate'; readonly reason: string }
  | { readonly action: 'blocked'; readonly reason: string };

/**
 * TASK-226(REQ-4·REQ-5): `Head에게 보내기` 눌렀을 때 할 일을 판단한다.
 * - 빈 메모 → blocked · 보낼 수 없는 Head 상태 → blocked(이유 한 줄) · 2초 안 같은 메모 → duplicate · 그 밖 → send(머리말 붙인 본문).
 */
export function decideIdeaMemoSend(input: {
  readonly text: string;
  readonly target: IdeaMemoHeadTargetState;
  readonly lastSentAt?: number | null;
  readonly now: number;
}): IdeaMemoSendDecision {
  const message = formatIdeaMemoHeadMessage(input.text);
  if (message === '') return { action: 'blocked', reason: '보낼 메모 내용이 없습니다.' };
  const availability = evaluateIdeaMemoHeadTarget(input.target);
  if (!availability.canSend) return { action: 'blocked', reason: availability.reason };
  if (!canSendIdeaMemo(input.lastSentAt, input.now)) {
    return { action: 'duplicate', reason: '방금 전송한 메모입니다. 잠시 후 다시 보낼 수 있습니다.' };
  }
  return { action: 'send', message };
}

export type IdeaMemoSendOutcome =
  | { readonly status: 'sent'; readonly notice: string; readonly sentAt: number }
  | { readonly status: 'duplicate' | 'blocked' | 'rejected'; readonly notice: string; readonly sentAt: null };

export const IDEA_MEMO_SENT_NOTICE = 'Head에게 전달했습니다.';
export const IDEA_MEMO_DUPLICATE_NOTICE = '방금 전송한 메모입니다. 잠시 후 다시 보낼 수 있습니다.';
export const IDEA_MEMO_REJECTED_NOTICE = 'Head에게 보내지 못했습니다. 세션 상태를 확인해 주세요.';

/**
 * TASK-226(REQ-4·REQ-5): `Head에게 보내기` 동작 전체를 한 함수로 수행한다.
 * - 보낼 수 없는 상태(blocked) · 2초 안 같은 메모(duplicate)면 send를 부르지 않는다.
 * - send(머리말 붙인 본문)가 true를 돌려주면 sent(전달됨 표시용 sentAt 포함), false면 rejected(메모를 지우지 않고 실패 안내).
 */
export function performIdeaMemoSend(input: {
  readonly text: string;
  readonly target: IdeaMemoHeadTargetState;
  readonly lastSentAt?: number | null;
  readonly now: number;
  readonly send: (message: string) => boolean;
}): IdeaMemoSendOutcome {
  const decision = decideIdeaMemoSend({ text: input.text, target: input.target, lastSentAt: input.lastSentAt, now: input.now });
  if (decision.action === 'blocked') return { status: 'blocked', notice: decision.reason, sentAt: null };
  if (decision.action === 'duplicate') return { status: 'duplicate', notice: IDEA_MEMO_DUPLICATE_NOTICE, sentAt: null };
  let accepted = false;
  try {
    accepted = input.send(decision.message) === true;
  } catch {
    accepted = false;
  }
  if (!accepted) return { status: 'rejected', notice: IDEA_MEMO_REJECTED_NOTICE, sentAt: null };
  return { status: 'sent', notice: IDEA_MEMO_SENT_NOTICE, sentAt: input.now };
}

/** 목록·버튼의 접근성 라벨에 쓸 한 줄 요약(줄바꿈을 공백으로 접고 길면 말줄임). */
export function ideaMemoSummary(text: string, maxLength = 24): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLength) return single;
  return `${single.slice(0, Math.max(1, maxLength - 1))}…`;
}
