import { describe, expect, it } from 'vitest';
import type { ChatPermissionMode } from '../../../../contracts/protocol-engine';
import {
  AUTO_MODE_ERROR,
  IMAGE_CALL_ID,
  SESSION_A,
  SESSION_B,
  WRITE_CALL_ID,
  brainImagePath,
  imageLinkText,
  imageToolCall,
  messageChunk,
  promptResult,
  sessionConfig,
  thoughtChunk,
  userChunk,
  writeFileCall,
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
  sent,
  startAgy,
  startAndSend,
  startRequest,
  types,
  waitFor,
} from './harness';

describe('agy-acp 권한 모드(ask→default, accept-edits, plan / auto 금지)', () => {
  it.each([
    ['accept-edits', 'accept-edits'],
    ['plan', 'plan'],
    ['ask', 'default'],
  ] as const)('대화가 있으면 %s → set_mode(%s)', async (mode, wire) => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ permissionMode: mode === 'ask' ? 'plan' : 'ask' }));
    await sendTurn(h);
    const index = requests(h.child, 'session/set_mode').length;
    const changing = h.driver.setPermissionMode(mode);
    await answer(h.child, 'session/set_mode', {}, index);
    await expect(changing).resolves.toBe(true);
    expect(params(requests(h.child, 'session/set_mode')[index])).toEqual({ sessionId: SESSION_A, modeId: wire });
    expect(ofType(h.events, 'session.bound').at(-1)?.permissionMode).toBe(mode);
  });

  it("'auto'는 어떤 경로로도 보내지 않는다", async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    await expect(h.driver.setPermissionMode('auto' as unknown as ChatPermissionMode)).resolves.toBe(false);
    await expect(h.driver.setPermissionMode('bypassPermissions' as unknown as ChatPermissionMode)).resolves.toBe(false);
    expect(sent(h.child).some((frame) => JSON.stringify(frame).includes('"auto"'))).toBe(false);
    expect(sent(h.child).some((frame) => JSON.stringify(frame).includes('bypass'))).toBe(false);
  });

  it('set_mode 오류(-32602)면 false이고 모드는 그대로다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    const changing = h.driver.setPermissionMode('plan');
    await answerError(h.child, 'session/set_mode', AUTO_MODE_ERROR.code, AUTO_MODE_ERROR.message, 1);
    await expect(changing).resolves.toBe(false);
    expect(ofType(h.events, 'session.bound').at(-1)?.permissionMode).toBe('ask');
  });

  it('대화를 만들기 전 변경은 기억했다가 session/new 직후에 적용한다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    await expect(h.driver.setPermissionMode('plan')).resolves.toBe(true);
    expect(methodsSent(h.child)).toEqual(['initialize']);
    expect(ofType(h.events, 'session.bound').at(-1)).toMatchObject({ providerSessionId: null, permissionMode: 'plan' });
    await sendTurn(h);
    expect(params(requests(h.child, 'session/set_mode')[0])).toEqual({ sessionId: SESSION_A, modeId: 'plan' });
  });

  it('plan·accept-edits를 적용하지 못하면 입력을 보내지 않는다(기본 모드로 새지 않게)', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ permissionMode: 'plan' }));
    const result = h.driver.sendTurn([{ type: 'text', text: '읽기만 해' }], 'user');
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answerError(h.child, 'session/set_mode', -32603, 'Internal error');
    await expect(result).resolves.toEqual({ accepted: false, reason: 'not-started' });
    expect(requests(h.child, 'session/prompt')).toHaveLength(0);
    expect(ofType(h.events, 'turn.error')).toEqual([expect.objectContaining({ turnId: null, code: 'protocol' })]);
  });

  it('첫 모드 적용이 실패한 뒤 다시 보낼 때 모드를 맞추고 기억한 모델도 적용한다(리뷰 MEDIUM-1)', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ permissionMode: 'plan', selection: { model: 'gemini-4-hydrogen', effort: 'low' } }));
    const first = h.driver.sendTurn([{ type: 'text', text: '읽기만 해' }], 'user');
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answerError(h.child, 'session/set_mode', -32603, 'Internal error');
    await expect(first).resolves.toEqual({ accepted: false, reason: 'not-started' });
    expect(requests(h.child, 'session/set_model')).toHaveLength(0);

    const second = h.driver.sendTurn([{ type: 'text', text: '다시' }], 'user');
    await answer(h.child, 'session/set_mode', {}, 1);
    await answer(h.child, 'session/set_model', {});
    await expect(second).resolves.toMatchObject({ accepted: true });
    expect(methodsSent(h.child)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/set_mode', 'session/set_model', 'session/prompt']);
    expect(params(requests(h.child, 'session/set_model')[0])).toEqual({ sessionId: SESSION_A, modelId: 'gemini-4-hydrogen-low' });
  });

  it('공급자가 바꾼 모드(current_mode_update)는 앱 모드를 바꾸지 않고, 다음 입력 전에 앱 모드로 되돌린다(리뷰 MEDIUM-2)', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [{ sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' }]);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '턴 종료');
    expect(ofType(h.events, 'session.bound').at(-1)?.permissionMode).toBe('ask');
    expect(ofType(h.events, 'session.notice').at(-1)).toMatchObject({ level: 'warning' });

    const next = h.driver.sendTurn([{ type: 'text', text: '다음' }], 'user');
    await answer(h.child, 'session/set_mode', {}, 1);
    await expect(next).resolves.toMatchObject({ accepted: true });
    expect(params(requests(h.child, 'session/set_mode')[1])).toEqual({ sessionId: SESSION_A, modeId: 'default' });
  });

  it('ask 모드 안내는 세션에서 한 번만 낸다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ permissionMode: 'plan' }));
    expect(ofType(h.events, 'session.notice')).toHaveLength(0);
    await h.driver.setPermissionMode('ask');
    await h.driver.setPermissionMode('plan');
    await h.driver.setPermissionMode('ask');
    expect(ofType(h.events, 'session.notice')).toHaveLength(1);
    expect(ofType(h.events, 'session.notice')[0]?.level).toBe('info');
  });
});

describe('agy-acp 모델 변경(G-19)', () => {
  it('초고비용 승격은 user-click 없이 거부하고 아무것도 보내지 않는다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ selection: { model: 'gemini-4-hydrogen', effort: 'low' } }));
    await sendTurn(h, '안녕', { withModel: true });
    const before = sent(h.child).length;
    await expect(h.driver.setModel({ model: 'gemini-4-hydrogen', effort: 'xhigh' }, 'not-high-cost')).rejects.toMatchObject({
      code: 'HIGH_COST_APPROVAL_REQUIRED',
      gateRule: 'G-19',
    });
    expect(sent(h.child)).toHaveLength(before);
  });

  it('user-click이면 set_model(modelId)을 보낸다', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '턴 종료');
    const changing = h.driver.setModel({ model: 'gemini-4-hydrogen', effort: 'xhigh' }, 'user-click');
    await answer(h.child, 'session/set_model', {});
    await expect(changing).resolves.toBe(true);
    expect(params(requests(h.child, 'session/set_model')[0])).toEqual({ sessionId: SESSION_A, modelId: 'gemini-4-hydrogen-xhigh' });
    expect(ofType(h.events, 'session.bound').at(-1)).toMatchObject({ model: 'gemini-4-hydrogen', effort: 'xhigh' });
  });

  it('대화를 만들기 전이면 기억만 하고, session/new 직후 적용한다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    await expect(h.driver.setModel({ model: 'gemini-4-hydrogen', effort: null }, 'not-high-cost')).resolves.toBe(true);
    expect(methodsSent(h.child)).toEqual(['initialize']);
    await sendTurn(h, '안녕', { withModel: true });
    expect(params(requests(h.child, 'session/set_model')[0])).toEqual({ sessionId: SESSION_A, modelId: 'gemini-4-hydrogen' });
  });

  it('첫 입력 때 set_model이 실패해도 입력은 보내고, 경고와 실제 모델을 알린다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ selection: { model: 'gemini-9-unknown', effort: null } }));
    const result = h.driver.sendTurn([{ type: 'text', text: '안녕' }], 'user');
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answer(h.child, 'session/set_mode', {});
    await answerError(h.child, 'session/set_model', -32602, 'Unknown model');
    await expect(result).resolves.toMatchObject({ accepted: true });
    expect(ofType(h.events, 'session.notice').at(-1)).toMatchObject({ level: 'warning' });
    expect(ofType(h.events, 'session.bound').at(-1)?.model).toBe('gemini-4-hydrogen-low');
  });

  it('모델 변경 응답을 기다리는 동안의 입력은 busy다(리뷰 LOW-3)', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '턴 종료');
    const changing = h.driver.setModel({ model: 'gemini-4-hydrogen', effort: 'low' }, 'not-high-cost');
    await expect(h.driver.sendTurn([{ type: 'text', text: '끼어들기' }], 'user')).resolves.toEqual({ accepted: false, reason: 'busy' });
    await answer(h.child, 'session/set_model', {});
    await expect(changing).resolves.toBe(true);
  });

  it('진행 중 변경은 BUSY, 잘못된 모델 이름은 INVALID_INPUT, set_model 오류는 false', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    await expect(h.driver.setModel({ model: 'gemini-4-hydrogen', effort: 'low' }, 'not-high-cost')).rejects.toMatchObject({ code: 'BUSY' });
    await expect(h.driver.setModel({ model: 'bad model', effort: null }, 'not-high-cost')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '턴 종료');
    const changing = h.driver.setModel({ model: 'gemini-4-hydrogen', effort: 'low' }, 'not-high-cost');
    await answerError(h.child, 'session/set_model', -32602, 'Unknown model');
    await expect(changing).resolves.toBe(false);
  });
});

const HISTORY = [
  userChunk('approval', 'step-u1'),
  thoughtChunk('Planning', 'step-t1'),
  // 재생의 tool_call은 끝난 상태로 온다(실측 §2-1).
  { ...writeFileCall(), status: 'completed' },
  messageChunk('Done ', 'step-m1'),
  messageChunk('writing.', 'step-m1'),
  imageToolCall('completed'),
  messageChunk(imageLinkText(SESSION_B), 'step-m2'),
];

describe('agy-acp 이어받기(session/load)와 loadHistory', () => {
  it('session/load로 붙고, 재생 기록은 실시간 이벤트로 내지 않는다', async () => {
    const h = createAgyHarness();
    const result = await startAgy(h, startRequest({ resume: SESSION_B }), { history: HISTORY });
    expect(result).toEqual({ providerSessionId: SESSION_B, resumed: true, model: 'gemini-4-hydrogen-low', effort: null });
    expect(methodsSent(h.child)).toEqual(['initialize', 'session/load', 'session/set_mode']);
    expect(params(requests(h.child, 'session/load')[0])).toEqual({ sessionId: SESSION_B, cwd: 'C:\\work\\cwd', mcpServers: [] });
    expect(types(h.events)).toEqual(['session.bound', 'session.notice']);
    expect(ofType(h.events, 'session.bound')[0]).toMatchObject({ providerSessionId: SESSION_B, resumed: true });
  });

  it('이어받은 대화의 첫 입력은 session/new 없이 바로 보낸다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ resume: SESSION_B }), { history: HISTORY });
    const accepted = await h.driver.sendTurn([{ type: 'text', text: '이어서' }], 'user');
    expect(accepted.accepted).toBe(true);
    await waitFor(() => requests(h.child, 'session/prompt').length === 1, 'prompt');
    expect(requests(h.child, 'session/new')).toHaveLength(0);
    expect(params(requests(h.child, 'session/prompt')[0])['sessionId']).toBe(SESSION_B);
  });

  it('loadHistory는 재생 기록을 정규화 이벤트로 돌려준다(별도 seq)', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ resume: SESSION_B }), { history: HISTORY });
    const history = await h.driver.loadHistory();
    expect(types(history)).toEqual(['user.message', 'thinking.delta', 'tool.started', 'tool.completed', 'text.delta', 'tool.started', 'tool.completed', 'text.delta', 'media.generated']);
    expect(history.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(history.every((event) => event.sessionId === 'app-session-agy')).toBe(true);
    expect(ofType(history, 'user.message')[0]).toMatchObject({ text: 'approval', origin: 'user' });
    expect(ofType(history, 'text.delta')[0]?.delta).toBe('Done writing.');
    expect(ofType(history, 'tool.started')[0]).toMatchObject({ toolCallId: WRITE_CALL_ID, kind: 'edit' });
    expect(ofType(history, 'media.generated')[0]).toMatchObject({ path: brainImagePath(SESSION_B), toolCallId: IMAGE_CALL_ID, origin: 'text-link' });
    // 실시간 seq는 건드리지 않는다.
    expect(h.events.at(-1)?.seq).toBe(2);
  });

  it('loadHistoryTranscript는 같은 기록을 ChatTranscriptItem[]로 돌려준다', async () => {
    const h = createAgyHarness();
    await startAgy(h, startRequest({ resume: SESSION_B }), { history: HISTORY });
    const items = await h.driver.loadHistoryTranscript();
    expect(items.map((item) => item.kind)).toEqual(['user', 'thinking', 'tool', 'assistant', 'tool', 'assistant', 'media']);
    expect(items[0]).toMatchObject({ kind: 'user', text: 'approval', origin: 'user' });
    expect(items[2]).toMatchObject({ kind: 'tool', toolKind: 'edit', name: 'write_file', status: 'completed' });
    expect(items[3]).toMatchObject({ kind: 'assistant', markdown: 'Done writing.' });
    expect(items[6]).toMatchObject({ kind: 'media', path: brainImagePath(SESSION_B), mime: 'image/jpeg' });
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  });

  it('새 대화의 기록은 비어 있다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    await expect(h.driver.loadHistory()).resolves.toEqual([]);
    await expect(h.driver.loadHistoryTranscript()).resolves.toEqual([]);
  });

  it('이어받을 때 고른 모델이 있으면 session/load 뒤 set_mode·set_model을 보낸다', async () => {
    const h = createAgyHarness();
    const result = await startAgy(h, startRequest({ resume: SESSION_B, selection: { model: 'gemini-4-hydrogen', effort: 'high' }, permissionMode: 'accept-edits' }));
    expect(methodsSent(h.child)).toEqual(['initialize', 'session/load', 'session/set_mode', 'session/set_model']);
    expect(params(requests(h.child, 'session/set_mode')[0])).toEqual({ sessionId: SESSION_B, modeId: 'accept-edits' });
    expect(params(requests(h.child, 'session/set_model')[0])).toEqual({ sessionId: SESSION_B, modelId: 'gemini-4-hydrogen-high' });
    expect(result).toMatchObject({ model: 'gemini-4-hydrogen', effort: 'high' });
    expect(ofType(h.events, 'session.bound')[0]).toMatchObject({ permissionMode: 'accept-edits' });
  });

  it('재생 중이 아닌 user_message_chunk(실시간)는 화면 이벤트로 내지 않는다', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    const before = h.events.length;
    emitUpdates(h.child, SESSION_A, [userChunk('되울림')]);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(types(h.events.slice(before))).toEqual(['turn.completed']);
  });
});
