import { describe, expect, it } from 'vitest';
import {
  IMAGE_CALL_ID,
  SESSION_A,
  SESSION_B,
  SESSION_INFO_UPDATE,
  TOOL_TURN_USAGE,
  TURN_USAGE,
  brainImagePath,
  brainImageUri,
  imageLinkText,
  imageToolCall,
  messageChunk,
  promptResult,
  sessionConfig,
  thoughtChunk,
  usageUpdate,
} from '../../../fixtures/protocol/agy/wire-samples';
import {
  answer,
  answerError,
  createAgyHarness,
  emitUpdates,
  finishPrompt,
  methodsSent,
  ofType,
  params,
  requests,
  sendTurn,
  startAgy,
  startAndSend,
  startRequest,
  types,
  waitFor,
} from './harness';

describe('agy-acp 첫 입력에서 대화 만들기(DEC-38)', () => {
  it('session/new → session/set_mode → session/prompt 순서로 보낸다', async () => {
    const h = createAgyHarness();
    await startAndSend(h, '안녕');
    expect(methodsSent(h.child)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/prompt']);
    expect(params(requests(h.child, 'session/new')[0])).toEqual({ cwd: 'C:\\work\\cwd', mcpServers: [] });
    expect(params(requests(h.child, 'session/set_mode')[0])).toEqual({ sessionId: SESSION_A, modeId: 'default' });
    expect(params(requests(h.child, 'session/prompt')[0])).toEqual({ sessionId: SESSION_A, prompt: [{ type: 'text', text: '안녕' }] });
  });

  it('고른 모델이 있으면 set_mode 뒤 set_model(modelId = 모델-추론수준)을 보낸다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ selection: { model: 'gemini-4-hydrogen', effort: 'low' } }));
    await sendTurn(h, '안녕', { withModel: true });
    expect(methodsSent(h.child)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/set_model', 'session/prompt']);
    expect(params(requests(h.child, 'session/set_model')[0])).toEqual({ sessionId: SESSION_A, modelId: 'gemini-4-hydrogen-low' });
  });

  it('실제 ID를 담은 session.bound를 turn.started 앞에 한 번 더 낸다', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h, '안녕');
    expect(types(h.events)).toEqual(['session.bound', 'session.notice', 'session.bound', 'user.message', 'turn.started']);
    const bound = ofType(h.events, 'session.bound');
    expect(bound[0]?.providerSessionId).toBeNull();
    expect(bound[1]).toMatchObject({ providerSessionId: SESSION_A, resumed: false, model: 'gemini-4-hydrogen', effort: 'low' });
    expect(ofType(h.events, 'user.message')[0]).toMatchObject({ turnId, text: '안녕', origin: 'user', attachments: [] });
    expect(ofType(h.events, 'turn.started')[0]).toMatchObject({ turnId, origin: 'user' });
  });

  it('둘째 턴은 대화를 다시 만들지 않는다', async () => {
    const h = createAgyHarness();
    const first = await startAndSend(h);
    finishPrompt(h, first.promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '첫 턴 종료');
    await sendTurn(h, '다음');
    expect(requests(h.child, 'session/new')).toHaveLength(1);
    expect(requests(h.child, 'session/prompt')).toHaveLength(2);
  });

  it('session/new 실패는 입력을 받지 않고 turn.error(G-16 인증)로 알린다. 다시 보내면 다시 만든다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    const first = h.driver.sendTurn([{ type: 'text', text: '안녕' }], 'user');
    await answerError(h.child, 'session/new', -32000, 'Authentication required');
    await expect(first).resolves.toEqual({ accepted: false, reason: 'not-started' });
    expect(ofType(h.events, 'turn.error')).toEqual([expect.objectContaining({ turnId: null, code: 'auth', gateRule: 'G-16' })]);
    expect(requests(h.child, 'session/prompt')).toHaveLength(0);

    const second = h.driver.sendTurn([{ type: 'text', text: '안녕' }], 'user');
    await answer(h.child, 'session/new', sessionConfig(SESSION_A), 1);
    await answer(h.child, 'session/set_mode', {});
    await expect(second).resolves.toMatchObject({ accepted: true });
  });

  it('입력 거부 사유: 시작 전·빈 입력·진행 중·대화 만드는 중·종료 뒤', async () => {
    const h = createAgyHarness();
    await expect(h.driver.sendTurn([{ type: 'text', text: 'x' }], 'user')).resolves.toEqual({ accepted: false, reason: 'not-started' });
    await startAgy(h);
    await expect(h.driver.sendTurn([{ type: 'text', text: '  ' }], 'user')).resolves.toEqual({ accepted: false, reason: 'empty-input' });

    const pending = h.driver.sendTurn([{ type: 'text', text: '첫 입력' }], 'user');
    await waitFor(() => requests(h.child, 'session/new').length === 1, 'session/new');
    await expect(h.driver.sendTurn([{ type: 'text', text: '둘째' }], 'user')).resolves.toEqual({ accepted: false, reason: 'busy' });
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answer(h.child, 'session/set_mode', {});
    await pending;
    await expect(h.driver.sendTurn([{ type: 'text', text: '셋째' }], 'user')).resolves.toEqual({ accepted: false, reason: 'busy' });

    const closing = h.driver.close('user-closed');
    h.child.exit(0);
    await closing;
    await expect(h.driver.sendTurn([{ type: 'text', text: '넷째' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
  });

  it('이미지 입력은 ACP image 블록으로 보내고 user.message에 첨부를 적는다', async () => {
    const h = createAgyHarness({ readFile: async () => new Uint8Array([1, 2, 3]) });
    await startAgy(h);
    const result = h.driver.sendTurn([{ type: 'text', text: '이 그림' }, { type: 'image', path: 'C:\\work\\cwd\\a.png' }], 'user');
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answer(h.child, 'session/set_mode', {});
    await expect(result).resolves.toMatchObject({ accepted: true });
    await waitFor(() => requests(h.child, 'session/prompt').length === 1, 'prompt');
    expect(params(requests(h.child, 'session/prompt')[0])['prompt']).toEqual([
      { type: 'text', text: '이 그림' },
      { type: 'image', mimeType: 'image/png', data: 'AQID' },
    ]);
    expect(ofType(h.events, 'user.message')[0]?.attachments).toEqual([{ kind: 'image', path: 'C:\\work\\cwd\\a.png' }]);
  });
});

describe('agy-acp session/update 정규화', () => {
  it('agent_message_chunk → text.delta, agent_thought_chunk → thinking.delta', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [SESSION_INFO_UPDATE, thoughtChunk('Checking input', 'step-0'), messageChunk('O', 'step-1'), messageChunk('K', 'step-1')]);
    await waitFor(() => ofType(h.events, 'text.delta').length === 2, 'text.delta 2건');
    expect(ofType(h.events, 'thinking.delta')).toEqual([
      expect.objectContaining({ turnId, messageId: `${turnId}:step-0`, delta: 'Checking input', summarized: false, estimatedTokens: null }),
    ]);
    expect(ofType(h.events, 'text.delta').map((event) => [event.messageId, event.delta])).toEqual([
      [`${turnId}:step-1`, 'O'],
      [`${turnId}:step-1`, 'K'],
    ]);
  });

  it('usage_update → usage.updated(DEC-42 Q2=A)', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [usageUpdate(0), usageUpdate(36467, 1048576, TOOL_TURN_USAGE)]);
    await waitFor(() => ofType(h.events, 'usage.updated').length === 2, 'usage.updated 2건');
    expect(ofType(h.events, 'usage.updated').map((event) => [event.turnId, event.usage])).toEqual([
      [turnId, { inputTokens: null, outputTokens: null, cachedInputTokens: null, thinkingTokens: null, contextUsed: 0, contextSize: 1048576 }],
      [turnId, { inputTokens: 20480, outputTokens: 144, cachedInputTokens: 15843, thinkingTokens: 86, contextUsed: 36467, contextSize: 1048576 }],
    ]);
  });

  it('session/prompt 응답이 턴의 끝이다(stopReason·usage)', async () => {
    const h = createAgyHarness();
    const { turnId, promptId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [messageChunk('OK'), usageUpdate(20636, 1048576, TURN_USAGE)]);
    finishPrompt(h, promptId, promptResult('end_turn', TURN_USAGE));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({
      turnId,
      stopReason: 'end_turn',
      usage: { inputTokens: 20613, outputTokens: 23, cachedInputTokens: 0, thinkingTokens: 21, contextUsed: 20636, contextSize: 1048576 },
    });
  });

  it.each([
    ['max_tokens', 'max_tokens'],
    ['refusal', 'refusal'],
    ['max_turn_requests', 'other'],
    ['cancelled', 'interrupted'],
  ])('stopReason %s → %s', async (wire, normalized) => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    finishPrompt(h, promptId, promptResult(wire, null));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({ stopReason: normalized, usage: null });
  });

  it('다른 대화의 알림과 모르는 알림은 버린다', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    const before = h.events.length;
    emitUpdates(h.child, SESSION_B, [messageChunk('남의 대화')]);
    emitUpdates(h.child, SESSION_A, [{ sessionUpdate: 'available_commands_update', availableCommands: [] }, { sessionUpdate: 'plan', entries: [] }, { sessionUpdate: 'mystery' }]);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(types(h.events.slice(before))).toEqual(['turn.completed']);
  });
});

describe('agy-acp 턴 오류(G-16)', () => {
  it.each([
    ['Usage limit reached', 'quota'],
    ['Authentication required', 'auth'],
  ])('-32000 "%s" → turn.error(%s, G-16)', async (message, code) => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    await answerError(h.child, 'session/prompt', -32000, message);
    await waitFor(() => ofType(h.events, 'turn.error').length === 1, 'turn.error');
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ turnId, code, gateRule: 'G-16', retryable: false });
    // 턴이 끝났으므로 다음 입력을 받는다.
    await expect(sendTurn(h, '다시')).resolves.toMatchObject({ turnId: expect.any(String) });
  });

  it('분류할 수 없는 오류는 unknown이다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    await answerError(h.child, 'session/prompt', -32603, 'Internal error');
    await waitFor(() => ofType(h.events, 'turn.error').length === 1, 'turn.error');
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ code: 'unknown', gateRule: null });
  });

  it('응답 도중 프로세스가 끝나면 turn.error와 session.exited(crash)', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    h.child.exit(3);
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(ofType(h.events, 'turn.error')).toEqual([expect.objectContaining({ turnId })]);
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'crash', exitCode: 3 });
    expect(ofType(h.events, 'turn.completed')).toHaveLength(0);
  });

  it('사용자가 닫으면 진행 중 턴은 interrupted로 끝난다', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    const closing = h.driver.close('user-closed');
    await waitFor(() => h.child.stdin.ended, 'stdin 닫힘');
    h.child.exit(0);
    await closing;
    expect(ofType(h.events, 'turn.completed')).toEqual([expect.objectContaining({ turnId, stopReason: 'interrupted' })]);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'user-closed' });
  });
});

describe('agy-acp NanoBanana 이미지 → media.generated(REQ-2)', () => {
  it('이미지 도구 뒤 본문의 brain 링크에서 media.generated를 만든다', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [imageToolCall('in_progress'), { ...imageToolCall('completed'), sessionUpdate: 'tool_call_update', rawOutput: {} }, messageChunk(imageLinkText(SESSION_A), 'step-2')]);
    await waitFor(() => ofType(h.events, 'media.generated').length === 1, 'media.generated');
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({ toolCallId: IMAGE_CALL_ID, kind: 'image', subagentLabel: 'Image Generator' });
    expect(ofType(h.events, 'media.generated')[0]).toMatchObject({
      turnId,
      kind: 'image',
      path: brainImagePath(SESSION_A),
      mime: 'image/jpeg',
      toolCallId: IMAGE_CALL_ID,
      origin: 'text-link',
      mediaId: expect.any(String),
    });
  });

  it('조각으로 나뉜 링크도 한 번만 내고, 같은 경로는 다시 내지 않으며, 다른 대화의 경로는 무시한다', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    const link = `[d.png](${brainImageUri(SESSION_A, 'd.png')})`;
    const cut = Math.floor(link.length / 2);
    emitUpdates(h.child, SESSION_A, [
      messageChunk(`결과: ${link.slice(0, cut)}`, 'step-3'),
      messageChunk(`${link.slice(cut)} 다시 ${link}`, 'step-3'),
      messageChunk(`[x.png](${brainImageUri(SESSION_B, 'x.png')})`, 'step-3'),
      messageChunk(link, 'step-4'),
    ]);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(h.events, 'media.generated').map((event) => event.path)).toEqual([brainImagePath(SESSION_A, 'd.png')]);
    expect(ofType(h.events, 'media.generated')[0]?.toolCallId).toBeNull();
  });
});
