/**
 * 임시 장치(`DEC-135`) — 제거 후보. 재시작·최적화 때 지운다.
 *
 * 배경(`DEC-123`·`DEC-134`): Head가 결정을 묻는 질문(`논안` + `1안` + `2안`)을 글로만 올리고 `USER-CHOICE` 선택 카드 마커를 빼먹는 일이 반복됐다.
 * 이 모듈은 Head 세션의 완결된 어시스턴트 답변에서 그 누락을 잡아 **같은 세션에 한 번만** 고정 문구로 알려 다시 올리게 한다.
 * 마커를 앱이 대신 만들어 주지는 않는다(글에서 선택지를 뽑으면 오탐 위험). 알림을 덜 보내는 쪽이 기본 방향이다.
 *
 * 제거 방법(이 파일이 앱의 다른 곳에 남기는 흔적은 아래뿐이다. 흔적 줄에는 모두 `TASK-117` 표시가 있다):
 *  ① 이 파일(`app/src/main/ipc/choice-marker-guard.ts`)과 시험 `app/tests/unit/ipc/choice-marker-*.test.ts`를 지운다.
 *  ② `app/src/main/ipc/app-services.ts`에서 (가) `import { createChoiceMarkerGuard } …` 한 줄, (나) `// TASK-117(DEC-135) 임시 장치 — 제거 후보` 주석 줄부터 `const choiceGuard = createChoiceMarkerGuard({ … });` 블록 끝까지,
 *     (다) `choiceGuard.`가 든 줄 4개(`onChatState`·`onChatInput`·`handleChatActivity`의 `onState`·`onInput`·`onTurnCompleted`와 `dispose`의 `dispose`)를 지운다.
 *  ③ `app/src/main/ipc/audit-log.ts`의 `chat` 허용 키 목록에서 `// TASK-117` 주석 줄과 `'reminded'` 항목을 지운다(남겨도 해가 없다).
 *
 * 렌더러 `logic/user-choice.ts`의 `parseUserChoice` 규칙과 같게 자체 구현한다(렌더러 코드를 import하지 않는다). 어긋나면 시험(`choice-marker-detect.test.ts`)이 실패한다.
 */
import { createHash } from 'node:crypto';
import type { SessionState } from '../../../contracts/hub-events';
import type { AuditRecord } from './audit-log';

// ── 감지 규칙 ────────────────────────────────────────────────────────────────────────

const MARKER_START = '<!-- USER-CHOICE:';
const FIELD_CAP = 2_000;
// 렌더러 `sanitizeDisplayText`와 같은 정화(BiDi·제어 문자를 U+FFFD로, 길이 제한). 정화 뒤 같아지는 id를 중복으로 보는 판정까지 맞추려고 복제한다.
// 소스에 눈에 보이지 않는 BiDi 문자가 그대로 들어가지 않게 코드 값으로 만든다(렌더러 `readable.ts`의 `\u` 표기와 같은 집합: C0·C1 제어 문자, U+061C, U+200E·200F, U+202A~202E, U+2066~2069).
const unit = (code: number): string => String.fromCharCode(code);
const range = (from: number, to: number): string => `${unit(from)}-${unit(to)}`;
const UNSAFE_DISPLAY_CHARS = new RegExp(`[${range(0x00, 0x08)}${range(0x0b, 0x1f)}${range(0x7f, 0x9f)}${unit(0x061c)}${unit(0x200e)}${unit(0x200f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}]`, 'g');

function displayClean(text: string, maxChars: number): string {
  const cleaned = text.replace(UNSAFE_DISPLAY_CHARS, '�');
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}… (${(cleaned.length - maxChars).toLocaleString('ko-KR')}자 생략)`;
}

function cleanField(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return displayClean(value, limit).trim();
}

/** 렌더러 `parseBlock`과 같은 판정: 제목·선택지(1~6개, id 중복 없음, id·label·value 비어 있지 않음)·선택적 요약. */
function isValidChoiceBlock(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const title = cleanField(record['title'], 160);
  const options = record['options'];
  if (!title || !Array.isArray(options) || options.length === 0 || options.length > 6) return false;
  const ids = new Set<string>();
  for (const raw of options) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const option = raw as Record<string, unknown>;
    const id = cleanField(option['id'], 80);
    const label = cleanField(option['label'], 120);
    const optionValue = cleanField(option['value'], FIELD_CAP);
    if (!id || !label || !optionValue || ids.has(id)) return false;
    ids.add(id);
  }
  return record['summary'] === undefined || cleanField(record['summary'], 500) !== null;
}

/** 렌더러 `parseUserChoice`가 이 마크다운에서 카드를 만드는가: 코드 펜스 밖, 한 줄에 단독인 첫 마커의 JSON이 유효. */
function hasValidMarker(markdown: string): boolean {
  let fenced = false;
  let json: string | null = null;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || json !== null) continue;
    const start = line.indexOf(MARKER_START);
    const end = line.indexOf('-->', start);
    if (start < 0 || end < 0 || line.slice(0, start).trim() !== '' || line.slice(end + 3).trim() !== '') continue;
    json = line.slice(start + MARKER_START.length, end).trim();
  }
  return json !== null && isValidChoiceBlock(json);
}

const DECISION_WORDS = ['논안', '1안', '2안'] as const;

/** 한 답변: `논안`·`1안`·`2안`이 모두 있는데 유효한 선택 카드 마커가 없으면 true. */
export function needsChoiceMarker(text: string): boolean {
  return needsChoiceMarkerForTurn([text]);
}

/** 한 턴의 어시스턴트 항목들: 낱말은 합쳐서 보고, 항목 중 하나라도 유효 마커가 있으면(렌더러가 카드를 그린다) false. */
export function needsChoiceMarkerForTurn(texts: readonly string[]): boolean {
  if (texts.length === 0) return false;
  const joined = texts.length === 1 ? texts[0]! : texts.join('\n');
  if (!DECISION_WORDS.every((word) => joined.includes(word))) return false;
  return !texts.some((text) => text.includes('USER-CHOICE:') && hasValidMarker(text));
}

// ── 알림 로직 ────────────────────────────────────────────────────────────────────────

/** 알림 문구(고정). 비밀·본문 인용을 넣지 않는다. */
export const CHOICE_REMINDER_TEXT = '직전 질문에 선택 카드 마커가 없습니다. 같은 질문을 HEAD_PLAYBOOK P5 형식의 USER-CHOICE 마커 한 개(질문 번호 Q-n을 제목과 value에 포함)와 함께 다시 올려 주세요. 내용은 바꾸지 말고 한 문장 사과도 생략합니다.';

export const CHOICE_REMINDER_MAX_WAIT_MS = 60_000;
const POLL_MS = 1_000;
const READ_TRIES = 8;
const READ_GAP_MS = 250;
const MAX_TRACKED = 200;

export type ChoiceReminderReason = 'sent' | 'already-reminded' | 'dropped' | 'send-failed';

export interface ChoiceGuardIdentity {
  readonly projectId: string;
  readonly roleKey: string;
  readonly rank: string;
}

export interface ChoiceGuardTurnEvent {
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly stopReason: string;
}

export interface ChoiceMarkerGuardDeps {
  readonly isStopped: () => boolean;
  /** 지금 알림을 보내도 되는가: `IDLE_PROMPT`이고 승인 대기·쿼터 소진이 없고 보내는 중이 아님. */
  readonly canSend: (sessionId: string) => boolean;
  /** 그 턴의 완결된 어시스턴트 답변(항목별 본문). 아직 저장 전이면 null. */
  readonly readTurnAnswer: (identity: ChoiceGuardIdentity, turnId: string) => Promise<readonly string[] | null>;
  /** 기존 보내기 경로로 보낸다. 받아들여지면 그 턴 ID, 거절되면 null(예: 바쁨). */
  readonly send: (sessionId: string, text: string) => Promise<string | null>;
  readonly audit: (record: AuditRecord) => void;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
}

function hashSessionId(sessionId: string): string {
  return `sha256:${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}`;
}

/** 오래된 것부터 버리며 개수를 제한하는 집합 추가. */
function remember(set: Set<string>, key: string): void {
  set.delete(key);
  set.add(key);
  while (set.size > MAX_TRACKED) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

export function createChoiceMarkerGuard(deps: ChoiceMarkerGuardDeps) {
  const now = deps.now ?? (() => Date.now());
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); }));
  /** 이미 검사한 답변(세션 ID + 턴 ID). */
  const handled = new Set<string>();
  /** 알림이 만든 턴(그 턴의 답변은 다시 알리지 않는다). */
  const reminderTurns = new Set<string>();
  const pending = new Map<string, { cancelled: boolean }>();
  /** 세션마다 받은 입력 수(답변이 끝난 시점과 비교해 그 뒤 입력이 있었는지 본다). */
  const inputCount = new Map<string, number>();
  /** 세션마다 진행 중인 알림 전달(알림 턴의 완료 이벤트가 전달 기록보다 먼저 처리되지 않게 기다린다). */
  const sending = new Map<string, Promise<unknown>>();
  let disposed = false;

  function record(sessionId: string, reminded: boolean, reason: ChoiceReminderReason): void {
    try {
      deps.audit({ kind: 'chat', action: 'choice-marker-missing', at: new Date(now()).toISOString(), sessionId: hashSessionId(sessionId), reminded, reason });
    } catch {
      // 감사 실패가 채팅 흐름을 막지 않는다.
    }
  }

  async function readAnswer(identity: ChoiceGuardIdentity, turnId: string): Promise<readonly string[] | null> {
    for (let attempt = 0; attempt < READ_TRIES; attempt += 1) {
      if (disposed) return null;
      const texts = await deps.readTurnAnswer(identity, turnId);
      if (texts !== null) return texts;
      if (attempt < READ_TRIES - 1) await wait(READ_GAP_MS);
    }
    return null;
  }

  /** 알림을 한 번 보낸다. 'sent' | 'rejected'(받아들여지지 않음, 다시 시도) | 'failed'(예외). */
  function attemptSend(sessionId: string): Promise<'sent' | 'rejected' | 'failed'> {
    const task = (async (): Promise<'sent' | 'rejected' | 'failed'> => {
      try {
        const turnId = await deps.send(sessionId, CHOICE_REMINDER_TEXT);
        if (turnId === null) return 'rejected';
        remember(reminderTurns, `${sessionId}:${turnId}`);
        return 'sent';
      } catch {
        return 'failed';
      }
    })();
    sending.set(sessionId, task);
    return task;
  }

  /** 보내도 되는 상태가 될 때까지 최대 60초 기다린 뒤 한 번 보낸다. 못 보내면 포기(`dropped`). */
  async function deliver(sessionId: string, stamp: number): Promise<void> {
    const previous = pending.get(sessionId);
    if (previous !== undefined) previous.cancelled = true; // 같은 세션의 이전 대기는 이 답변으로 대체된다
    const state = { cancelled: false };
    pending.set(sessionId, state);
    const deadline = now() + CHOICE_REMINDER_MAX_WAIT_MS;
    try {
      for (;;) {
        // 이 답변 뒤에 새 입력(사용자·앱이 시킨 턴)이 있었다면 낡은 질문에 대한 알림이므로 버린다.
        if (disposed || state.cancelled || (inputCount.get(sessionId) ?? 0) !== stamp) return record(sessionId, false, 'dropped');
        if (!deps.isStopped() && deps.canSend(sessionId)) {
          const result = await attemptSend(sessionId);
          if (result === 'sent') return record(sessionId, true, 'sent');
          if (result === 'failed') return record(sessionId, false, 'send-failed');
        }
        if (now() >= deadline) return record(sessionId, false, 'dropped');
        await wait(POLL_MS);
      }
    } finally {
      if (pending.get(sessionId) === state) pending.delete(sessionId);
    }
  }

  async function run(identity: ChoiceGuardIdentity, sessionId: string, turnId: string, stamp: number): Promise<void> {
    await sending.get(sessionId)?.catch(() => undefined);
    const texts = await readAnswer(identity, turnId);
    if (texts === null || !needsChoiceMarkerForTurn(texts)) return;
    // 알림에 대한 답변도 마커가 없으면 다시 알리지 않는다(무한 루프 방지, 감사만).
    if (reminderTurns.has(`${sessionId}:${turnId}`)) return record(sessionId, false, 'already-reminded');
    await deliver(sessionId, stamp);
  }

  return {
    /** Head 세션의 턴이 끝났다. 던지지 않는다. */
    onTurnCompleted(identity: ChoiceGuardIdentity, event: ChoiceGuardTurnEvent): void {
      try {
        if (disposed || identity.rank !== 'Head' || event.turnId === null || event.stopReason !== 'end_turn') return;
        const key = `${event.sessionId}:${event.turnId}`;
        if (handled.has(key)) return;
        remember(handled, key);
        run(identity, event.sessionId, event.turnId, inputCount.get(event.sessionId) ?? 0).catch(() => undefined);
      } catch {
        // 어떤 실패도 채팅 흐름을 막지 않는다.
      }
    },
    onState(sessionId: string, state: SessionState): void {
      if (state !== 'EXITED') return;
      const work = pending.get(sessionId);
      if (work !== undefined) work.cancelled = true;
    },
    /**
     * 이 세션에 새 입력(사용자 말·앱이 시킨 턴)이 들어왔다: 그 전 답변에 대한 알림은 낡았으므로 아직 보내지 않았다면 버린다.
     * 답변을 읽는 중이거나 보낼 수 있는 상태를 기다리는 중이어도 같다. 알림 자신의 입력은 보낸 뒤에 오므로 영향이 없다.
     */
    onInput(sessionId: string): void {
      inputCount.set(sessionId, (inputCount.get(sessionId) ?? 0) + 1);
      if (inputCount.size > MAX_TRACKED) {
        const oldest = inputCount.keys().next().value;
        if (oldest !== undefined) inputCount.delete(oldest);
      }
    },
    dispose(): void {
      disposed = true;
      for (const work of pending.values()) work.cancelled = true;
      handled.clear();
      reminderTurns.clear();
      sending.clear();
      inputCount.clear();
    },
  };
}
