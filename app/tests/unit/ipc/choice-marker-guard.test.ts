/**
 * TASK-117 REQ-2·REQ-3·REQ-4: 선택 카드 마커 누락 알림 로직·격리·감사.
 * 모든 시간·전달은 가짜(가짜 시계·가짜 보내기·가짜 저장소)로 시험한다. 입력은 문자열로만 넣는다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeAuditRecord, type AuditRecord } from '../../../src/main/ipc/audit-log';
import {
  CHOICE_REMINDER_MAX_WAIT_MS, CHOICE_REMINDER_TEXT, createChoiceMarkerGuard, type ChoiceGuardIdentity, type ChoiceMarkerGuardDeps,
} from '../../../src/main/ipc/choice-marker-guard';

const HEAD: ChoiceGuardIdentity = { projectId: 'p1', roleKey: 'role-0', rank: 'Head' };
const BODY: ChoiceGuardIdentity = { projectId: 'p1', roleKey: 'role-1', rank: 'Body' };
const MARKER = '<!-- USER-CHOICE: {"title":"Q-9 결정","options":[{"id":"A","label":"A안","value":"A안 Q-9"},{"id":"B","label":"B안","value":"B안 Q-9"}]} -->';
const UNMARKED = '논안: 무엇을 정할지\n1안: 가\n2안: 나';
const SESSION = 'session-secret-id-12345';

/** 이벤트 루프를 충분히 돌려 보류된 비동기 작업이 끝나게 한다. */
async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

interface Harness {
  readonly guard: ReturnType<typeof createChoiceMarkerGuard>;
  readonly sent: { sessionId: string; text: string }[];
  readonly audits: AuditRecord[];
  readonly waits: number[];
  readonly state: { clock: number; canSend: boolean; stopped: boolean; answers: Map<string, readonly string[] | null>; sendResult: 'accept' | 'reject' | 'throw'; nextTurn: number; readThrows: boolean; auditThrows: boolean };
}

function harness(overrides: Partial<ChoiceMarkerGuardDeps> = {}): Harness {
  const sent: Harness['sent'] = [];
  const audits: AuditRecord[] = [];
  const waits: number[] = [];
  const state: Harness['state'] = { clock: 1_800_000_000_000, canSend: true, stopped: false, answers: new Map(), sendResult: 'accept', nextTurn: 1, readThrows: false, auditThrows: false };
  const guard = createChoiceMarkerGuard({
    isStopped: () => state.stopped,
    canSend: () => state.canSend,
    readTurnAnswer: (_identity, turnId) => {
      if (state.readThrows) throw new Error('store down');
      return Promise.resolve(state.answers.has(turnId) ? state.answers.get(turnId) ?? null : null);
    },
    send: (sessionId, text) => {
      if (state.sendResult === 'throw') return Promise.reject(new Error('send failed'));
      if (state.sendResult === 'reject') return Promise.resolve(null);
      sent.push({ sessionId, text });
      const turnId = `reminder-${state.nextTurn}`;
      state.nextTurn += 1;
      return Promise.resolve(turnId);
    },
    audit: (record) => { if (state.auditThrows) throw new Error('audit down'); audits.push(record); },
    now: () => state.clock,
    // 대기는 한 틱씩 양보하며 가짜 시계를 흘려보낸다(시험이 대기 도중에 상태를 바꿀 수 있게).
    wait: (ms) => { waits.push(ms); return new Promise<void>((resolve) => { setImmediate(() => { state.clock += ms; resolve(); }); }); },
    ...overrides,
  });
  return { guard, sent, audits, waits, state };
}

const done = (turnId: string, stopReason = 'end_turn') => ({ sessionId: SESSION, turnId, stopReason });

describe('REQ-2 알림 로직', () => {
  it('마커 없는 결정 질문(Head)에는 고정 문구를 같은 세션에 한 번만 보내고 감사를 남긴다', async () => {
    const h = harness();
    h.state.answers.set('t1', ['앞 문장', UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(h.sent).toEqual([{ sessionId: SESSION, text: CHOICE_REMINDER_TEXT }]);
    expect(CHOICE_REMINDER_TEXT).toBe('직전 질문에 선택 카드 마커가 없습니다. 같은 질문을 HEAD_PLAYBOOK P5 형식의 USER-CHOICE 마커 한 개(질문 번호 Q-n을 제목과 value에 포함)와 함께 다시 올려 주세요. 내용은 바꾸지 말고 한 문장 사과도 생략합니다.');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ kind: 'chat', action: 'choice-marker-missing', reminded: true, reason: 'sent' });
  });

  it('유효한 마커가 있는 답변·결정 질문이 아닌 답변·다른 낱말만 있는 답변에는 아무 일도 하지 않는다', async () => {
    const h = harness();
    h.state.answers.set('ok', [`${UNMARKED}\n${MARKER}`]);
    h.state.answers.set('plain', ['안녕하세요']);
    h.state.answers.set('confirm', ['`Q-42` 1안으로 확정했습니다']);
    for (const id of ['ok', 'plain', 'confirm']) h.guard.onTurnCompleted(HEAD, done(id));
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it('Head가 아닌 세션·턴 ID 없음·끝나지 않은 턴(중단 등)·세션 종료는 검사하지 않는다', async () => {
    const h = harness();
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(BODY, done('t1'));
    h.guard.onTurnCompleted(HEAD, { sessionId: SESSION, turnId: null, stopReason: 'end_turn' });
    h.guard.onTurnCompleted(HEAD, done('t1', 'interrupted'));
    h.guard.onTurnCompleted(HEAD, done('t1', 'max_tokens'));
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it('같은 답변의 완료 이벤트가 두 번 와도 알림은 한 번', async () => {
    const h = harness();
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(h.sent).toHaveLength(1);
  });

  it('알림 직후 답변도 마커가 없으면 다시 알리지 않고 감사만 남긴다(already-reminded)', async () => {
    const h = harness();
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(h.sent).toHaveLength(1);
    // 알림이 만든 턴(reminder-1)의 답변이 또 마커 없이 올라온다.
    h.state.answers.set('reminder-1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('reminder-1'));
    await flush();
    expect(h.sent).toHaveLength(1);
    expect(h.audits.at(-1)).toMatchObject({ reminded: false, reason: 'already-reminded' });
  });

  it('알림 직후 답변이 마커를 달면 아무 기록도 더하지 않는다', async () => {
    const h = harness();
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    h.state.answers.set('reminder-1', [`${UNMARKED}\n${MARKER}`]);
    h.guard.onTurnCompleted(HEAD, done('reminder-1'));
    await flush();
    expect(h.sent).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
  });

  it('알림 턴의 완료가 전달 기록보다 먼저 와도(경쟁) 같은 알림을 다시 만들지 않는다', async () => {
    let release: (turnId: string) => void = () => undefined;
    const h = harness({ send: () => new Promise<string | null>((resolve) => { release = resolve; }) });
    h.state.answers.set('t1', [UNMARKED]);
    h.state.answers.set('reminder-x', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    h.guard.onTurnCompleted(HEAD, done('reminder-x')); // 아직 전달이 끝나지 않은 상태에서 알림 턴이 끝났다는 이벤트
    release('reminder-x');
    await flush();
    expect(h.audits.map((a) => a['reason'])).toEqual(['sent', 'already-reminded']);
  });

  it('서로 다른 두 원본 답변은 각각 한 번씩 알린다(알림은 원본 답변당 1회)', async () => {
    const h = harness();
    h.state.answers.set('t1', [UNMARKED]);
    h.state.answers.set('t2', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    h.guard.onTurnCompleted(HEAD, done('t2'));
    await flush();
    expect(h.sent).toHaveLength(2);
  });

  it('답변이 아직 저장 전이면 기다렸다가(최대 8번) 읽고, 끝내 못 읽으면 조용히 포기한다', async () => {
    const h = harness();
    let reads = 0;
    const slow = harness({ readTurnAnswer: () => { reads += 1; return Promise.resolve(reads < 4 ? null : [UNMARKED]); } });
    slow.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(reads).toBe(4);
    expect(slow.sent).toHaveLength(1);
    h.state.answers.set('never', null);
    h.guard.onTurnCompleted(HEAD, done('never'));
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.waits.length).toBe(7); // 8번 읽고 읽기 사이에만 기다린다
  });

  it('응답 중·승인 대기(보낼 수 없는 상태)면 `IDLE_PROMPT`가 될 때까지 기다렸다가 보낸다', async () => {
    let polls = 0;
    const gated = harness({ canSend: () => { polls += 1; return polls > 3; } });
    gated.state.answers.set('t1', [UNMARKED]);
    gated.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(gated.sent).toHaveLength(1);
    expect(polls).toBe(4);
    expect(gated.audits[0]).toMatchObject({ reminded: true, reason: 'sent' });
  });

  it('60초 안에 보낼 수 있는 상태가 되지 않으면 포기하고 감사에 dropped를 남긴다(보내지 않는다)', async () => {
    const h = harness();
    h.state.canSend = false;
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(200);
    expect(h.sent).toEqual([]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ reminded: false, reason: 'dropped' });
    expect(h.state.clock - 1_800_000_000_000).toBeGreaterThanOrEqual(CHOICE_REMINDER_MAX_WAIT_MS);
    expect(h.state.clock - 1_800_000_000_000).toBeLessThanOrEqual(CHOICE_REMINDER_MAX_WAIT_MS + 10_000);
  });

  it('앱 중지·쿼터 소진(canSend 거짓)이면 보내지 않고 dropped, 대기 중 풀리면 보낸다', async () => {
    const stopped = harness();
    stopped.state.stopped = true;
    stopped.state.answers.set('t1', [UNMARKED]);
    stopped.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(200);
    expect(stopped.sent).toEqual([]);
    expect(stopped.audits[0]).toMatchObject({ reminded: false, reason: 'dropped' });

    const resumed = harness();
    resumed.state.stopped = true;
    resumed.state.answers.set('t1', [UNMARKED]);
    resumed.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(5);
    resumed.state.stopped = false;
    await flush(50);
    expect(resumed.sent).toHaveLength(1);
  });

  it('이 답변 뒤에 새 입력(사용자 말·앱이 시킨 턴)이 들어오면 낡은 질문의 알림은 버린다(대기 중·답변 읽는 중 모두)', async () => {
    for (const label of ['user', 'chain']) {
      const waiting = harness();
      waiting.state.canSend = false;
      waiting.state.answers.set('t1', [UNMARKED]);
      waiting.guard.onTurnCompleted(HEAD, done('t1'));
      await flush(5);
      waiting.guard.onInput(SESSION); // 대기 중 입력(${label})
      waiting.state.canSend = true;
      await flush(50);
      expect(waiting.sent, `대기 중 ${label}`).toEqual([]);
      expect(waiting.audits[0], `대기 중 ${label}`).toMatchObject({ reminded: false, reason: 'dropped' });
    }
    // 답변이 아직 저장 전이라 읽는 동안 사용자가 이미 다음 말을 했다(예약 메시지가 곧바로 나간 경우).
    let reads = 0;
    const reading = harness({ readTurnAnswer: () => { reads += 1; return Promise.resolve(reads < 3 ? null : [UNMARKED]); } });
    reading.guard.onTurnCompleted(HEAD, done('t1'));
    reading.guard.onInput(SESSION);
    await flush(50);
    expect(reading.sent).toEqual([]);
    expect(reading.audits[0]).toMatchObject({ reminded: false, reason: 'dropped' });
  });

  it('답변이 끝나기 전의 입력과 알림 자신이 만든 입력은 알림을 막지 않는다', async () => {
    const h = harness();
    h.guard.onInput(SESSION); // 이 답변을 만든 사용자 질문(답변보다 먼저 왔다)
    h.state.answers.set('t1', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(h.sent).toHaveLength(1);
    h.guard.onInput(SESSION); // 알림이 만든 입력 이벤트(보낸 뒤에 온다)
    await flush();
    expect(h.audits).toHaveLength(1);
  });

  it('세션이 끝나면 대기 중 알림을 버린다(dropped)', async () => {
    const exited = harness();
    exited.state.canSend = false;
    exited.state.answers.set('t1', [UNMARKED]);
    exited.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(5);
    exited.guard.onState(SESSION, 'IDLE_PROMPT');
    exited.guard.onState(SESSION, 'EXITED');
    exited.state.canSend = true;
    await flush(50);
    expect(exited.sent).toEqual([]);
    expect(exited.audits[0]).toMatchObject({ reason: 'dropped' });
  });

  it('보내기가 거절되면(바쁨 등) 60초 안에서 다시 시도하고, 예외면 send-failed로 기록한다', async () => {
    const rejecting = harness();
    rejecting.state.sendResult = 'reject';
    rejecting.state.answers.set('t1', [UNMARKED]);
    rejecting.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(200);
    expect(rejecting.audits[0]).toMatchObject({ reminded: false, reason: 'dropped' });

    const throwing = harness();
    throwing.state.sendResult = 'throw';
    throwing.state.answers.set('t1', [UNMARKED]);
    throwing.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    expect(throwing.audits).toHaveLength(1);
    expect(throwing.audits[0]).toMatchObject({ reminded: false, reason: 'send-failed' });
  });

  it('새 원본 답변이 오면 같은 세션의 이전 대기는 대체된다(dropped 한 번, 새 답변이 전송)', async () => {
    const h = harness();
    h.state.canSend = false;
    h.state.answers.set('t1', [UNMARKED]);
    h.state.answers.set('t2', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(5);
    h.guard.onTurnCompleted(HEAD, done('t2'));
    await flush(5);
    h.state.canSend = true;
    await flush(50);
    expect(h.sent).toHaveLength(1);
    expect(h.audits.map((a) => a['reason']).sort()).toEqual(['dropped', 'sent']);
  });
});

describe('REQ-3 격리: 가드의 어떤 실패도 채팅 흐름을 막지 않는다', () => {
  it('저장소 읽기가 동기로 던져도 onTurnCompleted·onState·onInput은 던지지 않는다', async () => {
    const h = harness();
    h.state.readThrows = true;
    expect(() => h.guard.onTurnCompleted(HEAD, done('t1'))).not.toThrow();
    expect(() => h.guard.onState(SESSION, 'EXITED')).not.toThrow();
    expect(() => h.guard.onInput(SESSION)).not.toThrow();
    await flush();
    expect(h.sent).toEqual([]);
  });

  it('감사 기록이 던져도 알림은 정상 전송되고 처리되지 않은 거부가 생기지 않는다', async () => {
    const rejections: unknown[] = [];
    const listener = (reason: unknown) => { rejections.push(reason); };
    process.on('unhandledRejection', listener);
    try {
      const h = harness();
      h.state.auditThrows = true;
      h.state.answers.set('t1', [UNMARKED]);
      h.guard.onTurnCompleted(HEAD, done('t1'));
      await flush();
      expect(h.sent).toHaveLength(1);
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('dispose 뒤에는 어떤 이벤트도 처리하지 않고 대기 중인 알림은 버린다', async () => {
    const h = harness();
    h.state.canSend = false;
    h.state.answers.set('t1', [UNMARKED]);
    h.state.answers.set('t2', [UNMARKED]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush(5);
    h.guard.dispose();
    h.state.canSend = true;
    h.guard.onTurnCompleted(HEAD, done('t2'));
    await flush(50);
    expect(h.sent).toEqual([]);
  });

  it('제거 안내대로 지우면 흔적이 남지 않는다: 머리 주석의 (가)·(나)·(다) 줄을 지운 뒤 app-services.ts에 가드를 가리키는 글자가 없다', () => {
    const lines = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8').split('\n');
    const importAt = lines.findIndex((line) => /^import \{ createChoiceMarkerGuard(?:,\s*type ChoiceGuardIdentity)? \} from '\.\/choice-marker-guard';.*TASK-117/.test(line));
    const blockStart = lines.findIndex((line) => /^\s*\/\/ TASK-117\(DEC-135\) 임시 장치 — 제거 후보/.test(line));
    const blockEnd = lines.findIndex((line, index) => index > blockStart && /^\s*\}\);\s*$/.test(line));
    expect(importAt).toBeGreaterThanOrEqual(0);
    expect(blockStart).toBeGreaterThan(importAt);
    expect(blockEnd).toBeGreaterThan(blockStart);
    expect(lines[blockStart + 1]).toMatch(/^\s*const choiceGuard = createChoiceMarkerGuard\(\{/);
    const calls = lines.map((line, index) => ({ line, index })).filter(({ line, index }) => (index < blockStart || index > blockEnd) && /choiceGuard\./.test(line));
    // 호출 줄은 정확히 4개(onState·onInput·onTurnCompleted·dispose)이고 모두 TASK-117 표시가 있다.
    expect(calls.map(({ line }) => /choiceGuard\.(\w+)/.exec(line)?.[1]).sort()).toEqual(['dispose', 'onInput', 'onState', 'onTurnCompleted']);
    for (const { line } of calls) expect(line).toContain('TASK-117');
    const remaining = lines.filter((_, index) => index !== importAt && !(index >= blockStart && index <= blockEnd) && !calls.some((call) => call.index === index));
    expect(remaining.filter((line) => /choiceGuard|createChoiceMarkerGuard|choice-marker-guard/.test(line))).toEqual([]);
    // 지운 줄들은 모두 한 문장(`;`로 끝나는 호출 한 줄)이라 지워도 구문이 깨지지 않는다.
    for (const { line } of calls) expect(line.trim()).toMatch(/^if \(.+\) choiceGuard\.\w+\(.*\);|^choiceGuard\.dispose\(\);/);
  });

  it('가드를 가리키는 입력·상태 연결 줄은 Head 역할에만 연결된다(Body 흐름은 건드리지 않는다)', () => {
    const lines = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8').split('\n');
    for (const line of lines.filter((l) => /choiceGuard\.(onState|onInput|onTurnCompleted)/.test(l))) expect(line).toContain("rank === 'Head'");
  });
});

describe('REQ-4 감사', () => {
  it('감사 줄은 세션 ID 해시·reminded·reason만 담고 본문·질문 내용·문구를 담지 않는다', async () => {
    const h = harness();
    h.state.answers.set('t1', [`${UNMARKED}\n비밀 sk-abcdefghijklmnop 와 dev@example.com`]);
    h.guard.onTurnCompleted(HEAD, done('t1'));
    await flush();
    const record = h.audits[0]!;
    expect(Object.keys(record).sort()).toEqual(['action', 'at', 'kind', 'reason', 'reminded', 'sessionId']);
    expect(String(record['sessionId'])).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(JSON.stringify(record)).not.toContain(SESSION);
    expect(JSON.stringify(record)).not.toContain('sk-abc');
    expect(JSON.stringify(record)).not.toContain('example.com');
    expect(JSON.stringify(record)).not.toContain('논안');
  });

  it('기존 감사 정화를 통과해도 reminded·reason이 남고 허용되지 않은 키는 버려진다', () => {
    const cleaned = sanitizeAuditRecord({ kind: 'chat', action: 'choice-marker-missing', at: '2026-12-16T00:00:00.000Z', sessionId: 'sha256:0123456789abcdef', reminded: true, reason: 'sent', text: '본문이 새면 안 된다', question: '질문' });
    expect(cleaned).toMatchObject({ kind: 'chat', action: 'choice-marker-missing', reminded: true, reason: 'sent', sessionId: 'sha256:0123456789abcdef' });
    expect(cleaned).not.toHaveProperty('text');
    expect(cleaned).not.toHaveProperty('question');
  });

  it('네 가지 사유 모두 감사 정화를 통과한다', () => {
    for (const reason of ['sent', 'already-reminded', 'dropped', 'send-failed']) {
      expect(sanitizeAuditRecord({ kind: 'chat', action: 'choice-marker-missing', reminded: reason === 'sent', reason })).toMatchObject({ reason });
    }
  });
});
