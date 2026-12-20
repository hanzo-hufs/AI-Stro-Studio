import { describe, expect, it } from 'vitest';
import {
  FIXTURE_ACCOUNT,
  MESSAGE_2,
  SESSION_ID,
  hookStarted,
  rateLimitEvent,
  resultError,
  resultSuccess,
  textTurn,
  toolTurn,
} from '../../../fixtures/protocol/claude/wire-samples';
import { errno } from '../core/fake-child';
import { APP_SESSION, coreTypes, createHarness, emitAll, ofType, startAndSend, startDriver, userMessages } from './harness';

const TEXT_MESSAGE = 'msg_011ChzqSr8YLUzCtXwXWA658';

describe('sendTurn()', () => {
  it('시작 전에는 not-started로 거부하고 아무것도 쓰지 않는다', async () => {
    const h = createHarness();
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'not-started' });
    expect(h.events).toEqual([]);
  });

  it('입력을 실측한 모양 그대로 stdin에 한 줄로 쓰고 user.message와 turn.started를 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    const result = await h.driver.sendTurn([{ type: 'text', text: '안녕하세요' }, { type: 'text', text: '둘째 줄' }], 'kickoff');

    expect(result.accepted).toBe(true);
    const turnId = result.accepted ? result.turnId : '';
    expect(userMessages(h.child)).toEqual([
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: '안녕하세요' }, { type: 'text', text: '둘째 줄' }] },
        parent_tool_use_id: null,
      },
    ]);
    expect(h.child.stdin.writes.at(-1)?.endsWith('\n')).toBe(true);
    expect(h.events.slice(1)).toEqual([
      { type: 'commands.updated', sessionId: APP_SESSION, seq: 2, at: '2026-12-14T04:00:00.000Z', commands: [{ name: 'help', description: 'Show help' }] },
      { type: 'user.message', sessionId: APP_SESSION, seq: 3, at: '2026-12-14T04:00:00.000Z', turnId, text: '안녕하세요\n둘째 줄', origin: 'kickoff', attachments: [] },
      { type: 'turn.started', sessionId: APP_SESSION, seq: 4, at: '2026-12-14T04:00:00.000Z', turnId, origin: 'kickoff' },
    ]);
  });

  it.each([
    ['빈 배열', []],
    ['공백뿐인 글', [{ type: 'text' as const, text: '  \n\t ' }]],
  ])('내용이 없으면 empty-input으로 거부한다: %s', async (_label, parts) => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.sendTurn(parts, 'user')).resolves.toEqual({ accepted: false, reason: 'empty-input' });
    expect(userMessages(h.child)).toEqual([]);
  });

  it('턴이 진행 중이면 busy로 거부한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    await expect(h.driver.sendTurn([{ type: 'text', text: '또' }], 'chain')).resolves.toEqual({ accepted: false, reason: 'busy' });
    expect(userMessages(h.child)).toHaveLength(1);
  });

  it('승인 대기 중이면 awaiting-approval로 거부한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await expect(h.driver.sendTurn([{ type: 'text', text: '또' }], 'user')).resolves.toEqual({ accepted: false, reason: 'awaiting-approval' });
  });

  it('프로세스가 끝난 뒤에는 exited로 거부한다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.exit(0);
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
  });

  it('stdin이 닫혀 쓰지 못하면(EPIPE) 죽지 않고 exited로 거부하며 이벤트를 내지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.stdin.throwOnWrite = errno('EPIPE');
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
    expect(coreTypes(h.events)).toEqual(['session.bound']);
  });

  it('stdin 오류 이벤트(EAGAIN·EPIPE)가 와도 예외가 새지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    expect(() => h.child.stdin.emit('error', errno('EAGAIN'))).not.toThrow();
    expect(() => h.child.stdin.emit('error', errno('EPIPE'))).not.toThrow();
  });

  it('이미지 조각은 base64 블록으로 보내고 attachments에 경로를 남긴다', async () => {
    const h = createHarness({ readFile: async () => new Uint8Array([1, 2, 3]) });
    await startDriver(h);
    const result = await h.driver.sendTurn([{ type: 'text', text: '이 그림 봐줘' }, { type: 'image', path: 'C:\\work\\cwd\\shot.png' }], 'user');
    expect(result.accepted).toBe(true);
    const content = (userMessages(h.child)[0]?.['message'] as { content: unknown[] }).content;
    expect(content).toEqual([
      { type: 'text', text: '이 그림 봐줘' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } },
    ]);
    expect(ofType(h.events, 'user.message')[0]?.attachments).toEqual([{ kind: 'image', path: 'C:\\work\\cwd\\shot.png' }]);
  });

  it.each([
    ['상대 경로', 'shot.png'],
    ['지원하지 않는 확장자', 'C:\\work\\cwd\\notes.txt'],
  ])('보낼 수 없는 이미지는 INVALID_INPUT으로 거부하고 턴을 시작하지 않는다: %s', async (_label, path) => {
    const h = createHarness({ readFile: async () => new Uint8Array([1]) });
    await startDriver(h);
    await expect(h.driver.sendTurn([{ type: 'image', path }], 'user')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(coreTypes(h.events)).toEqual(['session.bound']);
    await expect(h.driver.sendTurn([{ type: 'text', text: '다시' }], 'user')).resolves.toMatchObject({ accepted: true });
  });
});

describe('글 응답 턴(실측 §3-2)', () => {
  it('text_delta를 text.delta로, message_delta.usage를 usage.updated로, result를 turn.completed로 바꾼다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h, 'Reply with exactly one word: OK.');
    emitAll(h.child, textTurn('Reply with exactly one word: OK.'));

    expect(coreTypes(h.events)).toEqual(['session.bound', 'user.message', 'turn.started', 'text.delta', 'text.delta', 'usage.updated', 'turn.completed']);
    const deltas = ofType(h.events, 'text.delta');
    expect(deltas.map((e) => e.delta).join('')).toBe('OK');
    expect(new Set(deltas.map((e) => e.messageId))).toEqual(new Set([`${TEXT_MESSAGE}:0`]));
    expect(deltas.every((e) => e.turnId === turnId)).toBe(true);

    const usage = { inputTokens: 129, outputTokens: 5, cachedInputTokens: 20_000, thinkingTokens: 0, contextUsed: 20_129, contextSize: 200_000 };
    expect(ofType(h.events, 'usage.updated')[0]).toMatchObject({ turnId, usage });
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({ turnId, stopReason: 'end_turn', usage });
  });

  it('seq는 1부터 1씩 늘고 모든 이벤트가 같은 앱 세션 ID를 갖는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, textTurn('x'));
    expect(h.events.map((e) => e.seq)).toEqual(h.events.map((_, i) => i + 1));
    expect(new Set(h.events.map((e) => e.sessionId))).toEqual(new Set([APP_SESSION]));
  });

  it('턴이 끝나면 다음 입력을 받는다', async () => {
    const h = createHarness();
    const first = await startAndSend(h);
    emitAll(h.child, textTurn('x'));
    const second = await h.driver.sendTurn([{ type: 'text', text: '다음' }], 'user');
    expect(second).toMatchObject({ accepted: true });
    expect(second.accepted && second.turnId).not.toBe(first);
  });

  it('여러 조각으로 잘린 한글 응답도 깨지지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    const line = Buffer.from(
      `${JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '안녕하세요 🙂' } },
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        api_message_id: 'msg_kr',
      })}\n`,
      'utf8',
    );
    for (const byte of line) h.child.stdout.emit('data', Buffer.from([byte]));
    expect(ofType(h.events, 'text.delta').map((e) => e.delta)).toEqual(['안녕하세요 🙂']);
  });

  it('조각 없이 완성 메시지로만 온 글은 한 번 전하고, 조각으로 온 글은 다시 전하지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({
      type: 'assistant',
      message: { id: 'msg_synthetic', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 overloaded_error' }] },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    });
    expect(ofType(h.events, 'text.delta')).toHaveLength(1);
    expect(ofType(h.events, 'text.delta')[0]).toMatchObject({ messageId: 'msg_synthetic:full', delta: 'API Error: 529 overloaded_error' });

    emitAll(h.child, textTurn('x'));
    expect(ofType(h.events, 'text.delta').map((e) => e.delta)).toEqual(['API Error: 529 overloaded_error', 'O', 'K']);
  });

  it('깨진 줄과 모르는 메시지는 버리고 계속 처리한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitRaw('{"type":"stream_event","event":\n');
    h.child.emitLine({ type: 'brand_new_message', payload: 1 });
    h.child.emitLine({ type: 'system', subtype: 'brand_new_subtype' });
    h.child.emitLine(hookStarted());
    h.child.emitLine(['not', 'an', 'object']);
    emitAll(h.child, textTurn('x'));
    expect(ofType(h.events, 'turn.completed')).toHaveLength(1);
    expect(ofType(h.events, 'turn.error')).toEqual([]);
  });
});

describe('사고 과정과 누적 사용량(실측 §3-3)', () => {
  it('thinking_delta·system/thinking_tokens를 글자 없는 thinking.delta(추정 토큰)로 바꾸고 사용량을 턴 누적으로 알린다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    const flow = toolTurn('x');
    emitAll(h.child, flow.untilFirstApproval);
    await h.driver.decideApproval(ofType(h.events, 'approval.requested')[0]?.approvalId ?? '', 'allow-once', 'user-click');
    emitAll(h.child, flow.afterFirstAllow);
    await h.driver.decideApproval(ofType(h.events, 'approval.requested')[1]?.approvalId ?? '', 'deny', 'user-click');
    emitAll(h.child, flow.afterSecondDeny('denied'));

    const thinking = ofType(h.events, 'thinking.delta');
    expect(thinking.map((e) => e.estimatedTokens)).toEqual([50, 337]);
    expect(thinking.every((e) => e.delta === '' && e.summarized === false && e.messageId === `${MESSAGE_2}:0` && e.turnId === turnId)).toBe(true);

    const text = ofType(h.events, 'text.delta');
    expect(text.map((e) => e.delta).join('')).toBe('The first file, ping.txt, was created. The write of ping2.txt was denied, so I did not retry it.');
    expect(new Set(text.map((e) => e.messageId))).toEqual(new Set([`${MESSAGE_2}:1`]));

    expect(ofType(h.events, 'usage.updated').map((e) => e.usage)).toEqual([
      { inputTokens: 129, outputTokens: 112, cachedInputTokens: 20_000, thinkingTokens: 0, contextUsed: 20_129, contextSize: 200_000 },
      { inputTokens: 279, outputTokens: 519, cachedInputTokens: 40_000, thinkingTokens: 257, contextUsed: 20_150, contextSize: 200_000 },
    ]);
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({
      turnId,
      stopReason: 'end_turn',
      usage: { inputTokens: 279, outputTokens: 519, cachedInputTokens: 40_000, thinkingTokens: 257, contextUsed: 20_150, contextSize: 200_000 },
    });
    // 승인 거부는 턴 오류가 아니다.
    expect(ofType(h.events, 'turn.error')).toEqual([]);
  });

  it('글자가 오는 사고 과정은 그대로 전한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '먼저 파일을 본다', estimated_tokens: 12 } },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      api_message_id: 'msg_think',
    });
    expect(ofType(h.events, 'thinking.delta')[0]).toMatchObject({ delta: '먼저 파일을 본다', estimatedTokens: 12, messageId: 'msg_think:0', summarized: false });
  });

  it('서브에이전트의 글·사고 과정·사용량은 주 대화에 섞지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    const sub = { session_id: SESSION_ID, parent_tool_use_id: 'toolu_task_parent', api_message_id: 'msg_sub' };
    h.child.emitLine({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub note' } }, ...sub });
    h.child.emitLine({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'sub think', estimated_tokens: 3 } }, ...sub });
    h.child.emitLine({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 7 } }, ...sub });
    expect(coreTypes(h.events)).toEqual(['session.bound', 'user.message', 'turn.started']);
  });
});

describe('턴 종료와 오류', () => {
  it.each([
    ['max_tokens', 'max_tokens'],
    ['refusal', 'refusal'],
    ['stop_sequence', 'other'],
  ])('stop_reason %s → stopReason %s', async (wire, expected) => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({ ...resultSuccess('x', {}), stop_reason: wire });
    expect(ofType(h.events, 'turn.completed')[0]?.stopReason).toBe(expected);
  });

  it.each([
    ["You've hit your usage limit. Resets at 3pm.", 'quota', 'G-16', false],
    ['Invalid API key · Please run /login', 'auth', 'G-16', false],
    ['The model claude-x is not available on your plan', 'model-unavailable', null, false],
    ['Prompt is too long', 'context-overflow', null, false],
    ['API Error: 529 overloaded_error', 'provider', null, true],
    ['something odd happened', 'unknown', null, false],
  ])('오류 결과 "%s" → turn.error(%s)', async (text, code, gateRule, retryable) => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.emitLine(resultError(text));
    expect(ofType(h.events, 'turn.completed')).toEqual([]);
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ turnId, code, gateRule, retryable });
    // 오류 뒤에는 다시 입력을 받는다.
    await expect(h.driver.sendTurn([{ type: 'text', text: '다시' }], 'user')).resolves.toMatchObject({ accepted: true });
  });

  it('오류 문구의 이메일은 가린다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(resultError(`Account ${FIXTURE_ACCOUNT.email} is not authorized. Please run /login`));
    const error = ofType(h.events, 'turn.error')[0];
    expect(error?.code).toBe('auth');
    expect(error?.message).not.toContain(FIXTURE_ACCOUNT.email);
    expect(error?.message).not.toContain('@');
  });

  it('턴이 없는데 온 result는 무시한다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine(resultSuccess('stray', {}));
    expect(coreTypes(h.events)).toEqual(['session.bound']);
  });

  it('응답 도중 프로세스가 죽으면 turn.error 뒤에 session.exited(crash)를 낸다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.exit(1);
    expect(coreTypes(h.events).slice(3)).toEqual(['turn.error', 'session.exited']);
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ turnId, retryable: false });
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'crash', exitCode: 1, signal: null });
  });
});

describe('사용량 한도 알림', () => {
  it('상태가 바뀔 때만 session.notice를 내고, 한도에 닿으면 G-16을 붙인다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(rateLimitEvent('allowed'));
    expect(ofType(h.events, 'session.notice')).toEqual([]);

    h.child.emitLine(rateLimitEvent('allowed_warning'));
    h.child.emitLine(rateLimitEvent('allowed_warning'));
    expect(ofType(h.events, 'session.notice')).toHaveLength(1);
    expect(ofType(h.events, 'session.notice')[0]).toMatchObject({ level: 'warning', code: 'rate-limit', gateRule: null });

    h.child.emitLine(rateLimitEvent('rejected'));
    expect(ofType(h.events, 'session.notice')).toHaveLength(2);
    expect(ofType(h.events, 'session.notice')[1]).toMatchObject({ level: 'error', code: 'rate-limit', gateRule: 'G-16' });
  });
});

describe('계정 정보 비노출', () => {
  it('전체 흐름의 어떤 이벤트에도 계정 이메일·조직이 없다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({ type: 'system', subtype: 'init', session_id: SESSION_ID, account: { email: FIXTURE_ACCOUNT.email }, apiKeySource: 'none' });
    emitAll(h.child, textTurn('x'));
    h.child.emitLine({ ...rateLimitEvent('rejected'), account_email: FIXTURE_ACCOUNT.email });
    const all = JSON.stringify(h.events);
    expect(all).not.toContain(FIXTURE_ACCOUNT.email);
    expect(all).not.toContain(FIXTURE_ACCOUNT.organization);
    expect(all).not.toContain(FIXTURE_ACCOUNT.organizationUuid);
  });
});
