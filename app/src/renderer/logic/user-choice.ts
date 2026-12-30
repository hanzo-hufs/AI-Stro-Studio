import type { ChatView } from './chat-stream';
import { sanitizeDisplayText } from './readable';

export interface UserChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

export interface UserChoice {
  readonly title: string;
  readonly summary: string | null;
  readonly options: readonly UserChoiceOption[];
}

export interface ParsedUserChoice {
  readonly choice: UserChoice;
  readonly markdown: string;
}

const FIELD_CAP = 2000;

function cleanString(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return sanitizeDisplayText(value, limit).trim();
}

function parseBlock(text: string): UserChoice | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const title = cleanString(record.title, 160);
  if (!title || !Array.isArray(record.options) || record.options.length === 0 || record.options.length > 6) return null;
  const options: UserChoiceOption[] = [];
  const ids = new Set<string>();
  for (const raw of record.options) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const option = raw as Record<string, unknown>;
    const id = cleanString(option.id, 80);
    const label = cleanString(option.label, 120);
    const optionValue = cleanString(option.value, FIELD_CAP);
    if (!id || !label || !optionValue || ids.has(id)) return null;
    ids.add(id);
    options.push({ id, label, value: optionValue });
  }
  const summary = record.summary === undefined ? null : cleanString(record.summary, 500);
  if (record.summary !== undefined && summary === null) return null;
  return { title, summary, options };
}

/** Parses one strict USER-CHOICE marker (single-line or multi-line outside code fences); malformed or fenced examples remain ordinary markdown. */
export function parseUserChoice(markdown: string): ParsedUserChoice | null {
  const lines = markdown.split('\n');
  let fenced = false;
  let markerStart = -1;
  let markerEnd = -1;
  let json = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || markerStart >= 0) continue;
    const start = line.indexOf('<!-- USER-CHOICE:');
    if (start < 0 || line.slice(0, start).trim() !== '') continue;
    const endSameLine = line.indexOf('-->', start);
    if (endSameLine >= 0) {
      if (line.slice(endSameLine + 3).trim() !== '') continue;
      markerStart = i;
      markerEnd = i;
      json = line.slice(start + '<!-- USER-CHOICE:'.length, endSameLine).trim();
      continue;
    }
    // 여러 줄에 걸친 <!-- USER-CHOICE: { ... } --> 탐색(코드펜스 진입 전까지).
    const parts = [line.slice(start + '<!-- USER-CHOICE:'.length)];
    let closeLine = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const nextLine = lines[j] ?? '';
      if (/^\s*(```|~~~)/.test(nextLine)) break;
      const endIdx = nextLine.indexOf('-->');
      if (endIdx >= 0) {
        if (nextLine.slice(endIdx + 3).trim() === '') {
          parts.push(nextLine.slice(0, endIdx));
          closeLine = j;
        }
        break;
      }
      parts.push(nextLine);
    }
    if (closeLine >= 0) {
      markerStart = i;
      markerEnd = closeLine;
      json = parts.join('\n').trim();
    }
  }
  if (markerStart < 0) return null;
  const choice = parseBlock(json);
  if (!choice) return null;
  lines.splice(markerStart, markerEnd - markerStart + 1);
  return { choice, markdown: lines.join('\n').trim() };
}

/**
 * Choice cards awaiting a user reply, grouped by assistant turn to avoid duplicate stream chunks.
 * TASK-092: 답변은 카드 뒤에 오는 첫 사용자(`origin === 'user'`) 메시지다. 그 사이에 앱이 시작시킨 어시스턴트 턴(자동 알림·체인 배정 등)이 끼어도 계속 찾는다.
 * `chain`·`handover`·`kickoff`·`system` 등 사용자가 직접 보내지 않은 턴은 답으로 치지 않는다.
 */
export function pendingUserChoices(view?: ChatView): readonly { readonly turnId: string; readonly choice: UserChoice }[] {
  if (!view) return [];
  const seen = new Set<string>();
  const cards: { index: number; turnId: string; choice: UserChoice; tag: string | null; at: string }[] = [];
  // 카드 뒤에 사용자 메시지가 하나라도 있으면 답변됨 ⇔ 마지막 사용자 메시지 위치가 카드보다 뒤. 한 번만 구해 전체를 한 번 훑는다(렌더마다 불리므로).
  let lastUserIndex = -1;
  for (let i = view.items.length - 1; i >= 0; i -= 1) {
    const item = view.items[i];
    if (item?.kind === 'user' && item.origin === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  for (let i = 0; i < view.items.length; i += 1) {
    const item = view.items[i];
    if (!item || item.kind !== 'assistant' || seen.has(item.turnId) || !item.markdown.includes('USER-CHOICE:')) continue;
    const parsed = parseUserChoice(item.markdown);
    if (!parsed) continue;
    seen.add(item.turnId);
    cards.push({ index: i, turnId: item.turnId, choice: parsed.choice, tag: extractQuestionTag(parsed.choice), at: item.at });
  }
  // TASK-227: 같은 질문 번호 카드가 여러 개면 가장 최근 것만 미답변 후보로 한다(번호 없는 카드는 모두 후보).
  const latestByTag = new Map<string, number>();
  for (const card of cards) if (card.tag !== null) latestByTag.set(card.tag, card.index);
  const pending: { turnId: string; choice: UserChoice }[] = [];
  for (const card of cards) {
    if (card.tag !== null && latestByTag.get(card.tag) !== card.index) continue;
    if (lastUserIndex > card.index) continue;
    if (card.tag !== null && repliedByPeer(view.peerReplies, card.tag, card.at)) continue;
    pending.push({ turnId: card.turnId, choice: card.choice });
  }
  return pending;
}

/** 다른 Head 뷰에서 같은 질문 번호에 대한 사용자 답이 카드 시각 이후에 도착했는가. 시각을 읽을 수 없으면 답으로 치지 않는다(카드가 남는 쪽이 안전). */
function repliedByPeer(replies: ChatView['peerReplies'], tag: string, cardAt: string): boolean {
  if (!replies || replies.length === 0) return false;
  const cardMs = Date.parse(cardAt);
  if (!Number.isFinite(cardMs)) return false;
  return replies.some((reply) => {
    const replyMs = reply.tag === tag ? Date.parse(reply.at) : Number.NaN;
    return Number.isFinite(replyMs) && replyMs >= cardMs;
  });
}

/** 메시지 안의 질문 번호(`Q-103`·`Q103`)를 `Q-n` 표기로 모은다(중복 제거). */
export function questionTagsIn(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(/\bQ-?(\d+)\b/gi)) tags.add(`Q-${match[1]}`);
  return [...tags];
}

/**
 * TASK-227(DEC-337): 같은 프로젝트의 Head 뷰들(원래 Head 슬롯·권한대행 슬롯) 사이에서 사용자 답을 공유한다.
 * 답은 한 슬롯에만 기록되므로, 다른 Head 뷰는 같은 질문 번호(`Q-n`) 카드를 미답변으로 보고 승인 센터·채팅·예약 보류에 계속 남겼다.
 * 각 Head 뷰에 "다른 Head 뷰에서 사용자(`origin: 'user'`)가 보낸 질문 번호 답"을 파생 필드(`peerReplies`)로 붙인다.
 * Body 뷰와 바뀔 것이 없는 뷰는 같은 객체를 그대로 돌려준다. 앱이 시작시킨 턴(chain·handover·kickoff·system)은 답이 아니다.
 */
export function withPeerReplies<V extends Readonly<Record<string, ChatView>>>(chats: V, headKeys: readonly string[]): V {
  const keys = headKeys.filter((key) => chats[key] !== undefined);
  if (keys.length < 2) return chats;
  const later = (a: string, b: string | undefined): boolean => b === undefined || !(Date.parse(b) >= Date.parse(a));
  const own = new Map<string, Map<string, string>>();
  for (const key of keys) {
    const latest = new Map<string, string>();
    for (const item of chats[key]!.items) {
      if (item.kind !== 'user' || item.origin !== 'user' || !Number.isFinite(Date.parse(item.at))) continue;
      for (const tag of questionTagsIn(item.text)) if (later(item.at, latest.get(tag))) latest.set(tag, item.at);
    }
    own.set(key, latest);
  }
  let changed = false;
  const next: Record<string, ChatView> = { ...chats };
  for (const key of keys) {
    const merged = new Map<string, string>();
    for (const other of keys) {
      if (other === key) continue;
      for (const [tag, at] of own.get(other) ?? []) if (later(at, merged.get(tag))) merged.set(tag, at);
    }
    const view = chats[key]!;
    const peerReplies = [...merged].map(([tag, at]) => ({ tag, at }));
    if (peerReplies.length === 0 && view.peerReplies === undefined) continue;
    changed = true;
    if (peerReplies.length === 0) {
      const { peerReplies: _dropped, ...rest } = view;
      next[key] = rest;
    } else {
      next[key] = { ...view, peerReplies };
    }
  }
  return changed ? (next as unknown as V) : chats;
}

/**
 * 예약 메시지를 자동으로 보내도 되는가(TASK-076, DEC-88).
 * 답하지 않은 선택 카드가 있으면 보내지 않는다 — 예약 문구가 먼저 나가면 카드가 "답변됨"으로 처리돼 사용자가 고르기 전에 선택이 사라진다.
 * 대기열은 지우지 않고 그대로 두며, 선택이 끝나면 같은 효과가 맨 앞 1건부터 다시 보낸다. 강제 송신·바로 끼어들기는 이 판정을 쓰지 않는다.
 */
export function canAutoSendQueued(view?: ChatView): boolean {
  // TASK-092: 미답변 카드가 하나라도 있으면 보류한다(카드 뒤에 앱이 시작시킨 턴이 이어져도 풀리지 않는다).
  // 오래된 카드가 대기열을 영구히 막지 않는 이유: 사용자가 말만 걸어도 답으로 인정돼 풀리고, 강제 송신·바로 끼어들기는 항상 가능하다.
  return pendingUserChoices(view).length === 0;
}

/**
 * 예약 칩 영역에 보일 보류 안내(TASK-092). 보류 중이고 곧 나가지 않는 예약이 있을 때만 문구를 돌려주고, 아니면 null.
 * 보류를 통과하는 문구(선택 답·바로 끼어들기)는 곧 나가므로 건수에서 뺀다.
 */
export function queueHoldNotice(view: ChatView | undefined, queue: readonly { readonly text: string }[]): string | null {
  if (queue.length === 0 || canAutoSendQueued(view)) return null;
  const waiting = queue.filter((message) => !holdBypass.has(message.text.trim())).length;
  if (waiting === 0) return null;
  return `선택 카드에 답하면 예약 ${waiting}건이 이어서 나갑니다 (지금 보내려면 칩을 눌러 강제 송신)`;
}

/** 직접 입력(제3안) 최대 길이. 선택지 값 상한과 같다. */
export const DIRECT_INPUT_MAX = FIELD_CAP;

/** 직접 입력 값: 앞뒤 공백을 지우고, 비었거나 너무 길면 null(전송 불가). 안쪽 줄바꿈은 보존한다. */
export function normalizeDirectInput(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed.length > DIRECT_INPUT_MAX) return null;
  return trimmed;
}

/** 전송 함수가 `false`를 돌려주면(해체 잠금·세션 종료 등으로 실제로 못 보냄) 전송하지 않은 것으로 되돌려 다시 시도할 수 있게 한다. */
export type ChoiceSender = (value: string) => boolean | void;

export interface ChoiceSubmission {
  /** 버튼 선택 전송. 이미 전송했으면 false. */
  sendOption(option: UserChoiceOption): boolean;
  /** 직접 입력 전송. 이미 전송했거나 값이 비어 있으면 false(빈 값은 잠그지 않는다). */
  sendDirect(text: string): boolean;
  /** `option:<id>` | `direct` | 아직 전송 전이면 null. */
  sent(): string | null;
}

/** 선택 카드의 제목이나 선택지 값에서 질문 번호(`Q-103` 등)를 추출한다. 없으면 null. */
export function extractQuestionTag(choice: Pick<UserChoice, 'title' | 'options'>): string | null {
  const matchFrom = (text: string): string | null => {
    const m = /\bQ-?(\d+)\b/i.exec(text);
    return m ? `Q-${m[1]}` : null;
  };
  const fromTitle = matchFrom(choice.title);
  if (fromTitle !== null) return fromTitle;
  for (const option of choice.options) {
    const found = matchFrom(option.value) ?? matchFrom(option.label);
    if (found !== null) return found;
  }
  return null;
}

/**
 * 기타(직접 입력) 전송 문구에 질문 번호 접두(`Q-103: 내용`)를 자동으로 붙인다(DEC-233).
 * - 카드에 질문 번호가 없거나 사용자가 이미 같은 번호로 시작했으면 중복 없이 원문을 유지한다.
 */
export function formatDirectChoiceReply(choice: Pick<UserChoice, 'title' | 'options'>, text: string): string | null {
  const value = normalizeDirectInput(text);
  if (value === null) return null;
  const tag = extractQuestionTag(choice);
  if (tag === null) return value;
  const num = tag.slice(2);
  if (new RegExp(`^Q-?${num}(?:\\b|\\s|:|번)`, 'i').test(value)) return value;
  return `${tag}: ${value}`.slice(0, DIRECT_INPUT_MAX);
}

/** 숨김 value를 긴 지시문으로 볼 최소 길이. 짧은 라벨/값 불일치는 기존 카드 동작을 유지한다. */
const HIDDEN_PAYLOAD_MIN = 160;

function compactChoiceText(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase();
}

function stripQnPrefix(text: string): string {
  return text.replace(/^\s*Q-?\d+\s*[:：]?\s*/i, '');
}

function isRelatedChoiceValue(label: string, value: string): boolean {
  const compactLabel = compactChoiceText(label);
  const compactRest = compactChoiceText(stripQnPrefix(value));
  if (compactLabel.length === 0 || compactRest.length === 0) return false;
  if (compactRest.includes(compactLabel) || compactLabel.includes(compactRest)) return true;
  const plan = /\d+안/.exec(compactLabel) ?? /\d+안/.exec(compactRest);
  return plan !== null && compactLabel.includes(plan[0]) && compactRest.includes(plan[0]);
}

/**
 * TASK-379 (SEC-104): 카드에 보이는 `label`과 전송 `value`가 완전히 다른 임의 긴 지시문이면
 * 숨김 페이로드 대신 `label`(질문 번호가 있으면 `Q-n: label`)만 보낸다.
 * `Q-NNN: 1안 (...)` 정형 값과 짧은 라벨/값 차이는 그대로 전송한다.
 */
export function resolveChoiceSendValue(option: UserChoiceOption): string {
  const label = option.label.trim();
  const value = option.value.trim();
  const longOrMultiline = value.length >= HIDDEN_PAYLOAD_MIN || value.includes('\n');
  if (!longOrMultiline || isRelatedChoiceValue(label, value)) return value;
  const tagMatch = /\bQ-?(\d+)\b/i.exec(`${label}\n${value}`);
  if (tagMatch) return `Q-${tagMatch[1]}: ${label}`.slice(0, DIRECT_INPUT_MAX);
  return label;
}

/** 버튼·직접 입력 중 정확히 한 번만 전송하고 나머지를 잠그는 보호막(연타·동시 클릭 포함). */
export function createChoiceSubmission(onSend: ChoiceSender, getChoice?: () => Pick<UserChoice, 'title' | 'options'>): ChoiceSubmission {
  let sent: string | null = null;
  return {
    sendOption(option) {
      if (sent !== null) return false;
      const payload = resolveChoiceSendValue(option);
      const previous = sent;
      sent = `option:${option.id}`;
      registerHoldBypass(payload);
      if (onSend(payload) === false) {
        sent = previous;
        consumeHoldBypass(payload);
        return false;
      }
      return true;
    },
    sendDirect(text) {
      const choice = getChoice?.();
      const value = choice ? formatDirectChoiceReply(choice, text) : normalizeDirectInput(text);
      if (sent !== null || value === null) return false;
      const previous = sent;
      sent = 'direct';
      registerHoldBypass(value);
      if (onSend(value) === false) {
        sent = previous;
        consumeHoldBypass(value);
        return false;
      }
      return true;
    },
    sent: () => sent,
  };
}

const DRAFT_LIMIT = 50;
const choiceDrafts = new Map<string, string>();

/** 같은 선택 카드를 다른 화면(대화·컨펌함)에서 그려도 같은 초안을 쓰도록 선택지 내용으로 만든 키. */
export function choiceDraftKey(choice: UserChoice): string {
  return JSON.stringify([choice.title, choice.summary, choice.options.map((option) => [option.id, option.value])]);
}

export function getChoiceDraft(key: string): string {
  return choiceDrafts.get(key) ?? '';
}

/** 직접 입력 초안 저장(화면 전환·재마운트 대비). 빈 값은 삭제하고, 오래된 초안부터 버려 `DRAFT_LIMIT`개를 넘기지 않는다. */
export function setChoiceDraft(key: string, text: string): void {
  choiceDrafts.delete(key);
  if (text.trim() === '') return;
  choiceDrafts.set(key, text.slice(0, DIRECT_INPUT_MAX));
  while (choiceDrafts.size > DRAFT_LIMIT) {
    const oldest = choiceDrafts.keys().next().value;
    if (oldest === undefined) break;
    choiceDrafts.delete(oldest);
  }
}

export function clearChoiceDraft(key: string): void {
  choiceDrafts.delete(key);
}

const ANSWER_LIMIT = 20;
const holdBypass = new Set<string>();

/**
 * "선택 대기 중 보류"를 통과시킬 문구를 기억한다: ① 선택 카드로 보낸 답(버튼 값·직접 입력) ② 사용자가 바로 끼어들기로 보낸 문구.
 * 세션이 바쁠 때 이런 문구가 예약 대기열에 들어가면 보류가 그것까지 막아 서로 기다리는 교착이 생기기 때문이다.
 * 실제로 전송이 끝나면(`consumeHoldBypass`) 지운다.
 */
export function registerHoldBypass(text: string): void {
  const value = text.trim();
  if (value === '') return;
  holdBypass.delete(value);
  holdBypass.add(value);
  while (holdBypass.size > ANSWER_LIMIT) {
    const oldest = holdBypass.values().next().value;
    if (oldest === undefined) break;
    holdBypass.delete(oldest);
  }
}

/** 기억에서 지운다. 기억돼 있었으면 true. */
export function consumeHoldBypass(text: string): boolean {
  return holdBypass.delete(text.trim());
}

/**
 * 예약 대기열에서 자동으로 보낼 항목의 위치(없으면 -1).
 * - 답하지 않은 선택 카드가 없으면 맨 앞(원래 순서).
 * - 있으면 보류 통과로 등록된 문구(선택 답·바로 끼어들기)만 앞에서부터 찾고, 없으면 -1로 대기열을 그대로 둔다.
 */
export function nextAutoSendIndex(view: ChatView | undefined, queue: readonly { readonly text: string }[]): number {
  if (queue.length === 0) return -1;
  if (canAutoSendQueued(view)) return 0;
  return queue.findIndex((message) => holdBypass.has(message.text.trim()));
}

/** 테스트용 초기화. */
export function resetChoiceDrafts(): void {
  choiceDrafts.clear();
  holdBypass.clear();
}
