import { describe, expect, it } from 'vitest';
import { CHAT_LIMITS, type ApprovalDecision } from '../../../../contracts/protocol-engine';
import {
  RUN_CALL_ID,
  RUN_CALL_ID_2,
  SESSION_A,
  SESSION_B,
  WRITE_CALL_ID,
  messageChunk,
  promptResult,
  requestPermission,
  runCommandCompleted,
  runCommandDenied,
  runCommandState,
  writeFileCall,
  writeFileCompleted,
} from '../../../fixtures/protocol/agy/wire-samples';
import {
  createAgyHarness,
  emitUpdates,
  finishPrompt,
  notifications,
  ofType,
  params,
  responses,
  sent,
  startAgy,
  startAndSend,
  types,
  waitFor,
} from './harness';

describe('agy-acp 도구(tool_call / tool_call_update, 전체 상태 교체)', () => {
  it('write_file → tool.started(edit)와 diff가 든 tool.completed', async () => {
    const h = createAgyHarness();
    const { turnId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [writeFileCall(), writeFileCompleted()]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({
      turnId,
      toolCallId: WRITE_CALL_ID,
      kind: 'edit',
      name: 'write_file',
      title: 'File ping.txt',
      paths: ['C:\\work\\cwd\\ping.txt'],
      parentToolCallId: null,
      subagentLabel: null,
    });
    expect(ofType(h.events, 'tool.started')[0]?.input).toContain('pong');
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({
      turnId,
      toolCallId: WRITE_CALL_ID,
      status: 'completed',
      exitCode: null,
      changes: [{ path: 'C:\\work\\cwd\\ping.txt', kind: 'add', diff: '--- /dev/null\n+++ C:\\work\\cwd\\ping.txt\n@@ -0,0 +1,1 @@\n+pong' }],
    });
    // agy는 조각을 주지 않는다. tool.delta를 만들지 않는다(C-07 `ToolDeltaEvent` 주석).
    expect(ofType(h.events, 'tool.delta')).toHaveLength(0);
  });

  it('oldText가 있으면 update diff이고, 긴 diff는 CHAT_LIMITS.diffChars에서 자른다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [writeFileCall(), writeFileCompleted('ping.txt', 'pong\n', 'ping\n')]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(ofType(h.events, 'tool.completed')[0]?.changes).toEqual([
      { path: 'C:\\work\\cwd\\ping.txt', kind: 'update', diff: '--- C:\\work\\cwd\\ping.txt\n+++ C:\\work\\cwd\\ping.txt\n@@ -1,1 +1,1 @@\n-ping\n+pong' },
    ]);

    const big = createAgyHarness();
    await startAndSend(big);
    emitUpdates(big.child, SESSION_A, [writeFileCall('big.txt'), writeFileCompleted('big.txt', 'x'.repeat(300_000))]);
    await waitFor(() => ofType(big.events, 'tool.completed').length === 1, 'tool.completed');
    const diff = ofType(big.events, 'tool.completed')[0]?.changes[0]?.diff ?? '';
    expect(diff.length).toBeLessThanOrEqual(CHAT_LIMITS.diffChars);
    expect(diff.endsWith('…')).toBe(true);
  });

  it('pending·in_progress는 끝이 아니고, 끝 상태는 한 번만 낸다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [
      runCommandState('tool_call', 'in_progress'),
      runCommandState('tool_call_update', 'pending'),
      runCommandState('tool_call_update', 'in_progress'),
      runCommandCompleted(),
      runCommandCompleted(),
    ]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ofType(h.events, 'tool.started')).toHaveLength(1);
    expect(ofType(h.events, 'tool.completed')).toHaveLength(1);
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({ kind: 'execute', title: 'Write-Output pong2', paths: [] });
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ status: 'completed', exitCode: 0, changes: [] });
    expect(ofType(h.events, 'tool.completed')[0]?.output).toContain('pong2');
  });

  it('tool_call 없이 온 tool_call_update도 tool.started를 먼저 낸다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [runCommandCompleted()]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(types(h.events).filter((type) => type.startsWith('tool.'))).toEqual(['tool.started', 'tool.completed']);
  });

  it('드라이버가 거부하지 않은 실패는 failed다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [runCommandState('tool_call', 'in_progress', 'Write-Output pong3', RUN_CALL_ID_2), runCommandDenied()]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: RUN_CALL_ID_2, status: 'failed' });
  });
});

async function openApproval(id: string | number = '1', command = 'Write-Output pong2', options?: readonly Record<string, unknown>[]) {
  const h = createAgyHarness();
  const opened = await startAndSend(h);
  emitUpdates(h.child, SESSION_A, [runCommandState('tool_call', 'in_progress', command), runCommandState('tool_call_update', 'pending', command)]);
  h.child.emitLine(requestPermission(id, SESSION_A, command, RUN_CALL_ID, options));
  await waitFor(() => ofType(h.events, 'approval.requested').length === 1, 'approval.requested');
  return { h, ...opened };
}

describe('agy-acp 승인(session/request_permission, G-03)', () => {
  it('문자열 id "1"을 approvalId로 쓰고 tool.started 뒤에 approval.requested를 낸다', async () => {
    const { h, turnId } = await openApproval();
    const toolEvents = types(h.events).filter((type) => type === 'tool.started' || type === 'approval.requested');
    expect(toolEvents).toEqual(['tool.started', 'approval.requested']);
    expect(ofType(h.events, 'approval.requested')[0]).toMatchObject({
      turnId,
      approvalId: '1',
      toolCallId: RUN_CALL_ID,
      toolName: 'run_command',
      kind: 'command',
      title: 'Write-Output pong2',
      detail: 'Write-Output pong2',
      changes: [],
      allowed: ['allow-once', 'deny', 'cancel'],
      gateRules: ['G-03'],
    });
    // 사용자가 누르기 전에는 아무 응답도 보내지 않는다.
    expect(responses(h.child)).toHaveLength(0);
  });

  it("'allow-session'은 자동으로 넣지 않는다(allow_always가 와도)", async () => {
    const options = [
      { optionId: 'always', name: 'Always', kind: 'allow_always' },
      { optionId: 'once', name: 'Once', kind: 'allow_once' },
      { optionId: 'never', name: 'Never', kind: 'reject_always' },
      { optionId: 'no', name: 'No', kind: 'reject_once' },
    ];
    const { h } = await openApproval('1', 'Write-Output pong2', options);
    expect(ofType(h.events, 'approval.requested')[0]?.allowed).toEqual(['allow-once', 'deny', 'cancel']);

    const onlyAlways = await openApproval('1', 'Write-Output pong2', [{ optionId: 'always', name: 'Always', kind: 'allow_always' }]);
    expect(ofType(onlyAlways.h.events, 'approval.requested')[0]?.allowed).toEqual(['deny', 'cancel']);
    await expect(onlyAlways.h.driver.decideApproval('1', 'allow-once', 'user-click')).resolves.toBe(false);
    expect(responses(onlyAlways.h.child)).toHaveLength(0);
  });

  it.each([
    ['git push --force origin main', ['G-03', 'G-05', 'G-08']],
    ['npm install left-pad', ['G-03', 'G-09']],
  ])('고위험 명령 %s → %j', async (command, rules) => {
    const { h } = await openApproval('1', command);
    expect(ofType(h.events, 'approval.requested')[0]?.gateRules).toEqual(rules);
  });

  it("origin이 'user-click'이 아니면 거부하고 아무것도 보내지 않는다", async () => {
    const { h } = await openApproval();
    const fake = 'chain-engine' as unknown as 'user-click';
    await expect(h.driver.decideApproval('1', 'allow-once', fake)).resolves.toBe(false);
    expect(responses(h.child)).toHaveLength(0);
    expect(ofType(h.events, 'approval.resolved')).toHaveLength(0);
  });

  it('허용: 문자열 id를 자료형까지 그대로 돌려주고 allow_once 선택지를 고른다', async () => {
    const { h, turnId } = await openApproval();
    await expect(h.driver.decideApproval('1', 'allow-once', 'user-click')).resolves.toBe(true);
    expect(responses(h.child)).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);
    expect(ofType(h.events, 'approval.resolved')).toEqual([expect.objectContaining({ turnId, approvalId: '1', outcome: 'allow-once' })]);
    // 같은 요청에 두 번 답하지 않는다.
    await expect(h.driver.decideApproval('1', 'deny', 'user-click')).resolves.toBe(false);
    expect(responses(h.child)).toHaveLength(1);
    emitUpdates(h.child, SESSION_A, [runCommandCompleted()]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(ofType(h.events, 'tool.completed')[0]?.status).toBe('completed');
  });

  it('숫자 id도 숫자로 돌려준다', async () => {
    const { h } = await openApproval(7);
    expect(ofType(h.events, 'approval.requested')[0]?.approvalId).toBe('#7');
    await expect(h.driver.decideApproval('#7', 'allow-once', 'user-click')).resolves.toBe(true);
    expect(responses(h.child)[0]?.['id']).toBe(7);
  });

  it('거부: reject_once 선택지로 답하고, 그 도구의 실패는 declined다', async () => {
    const { h } = await openApproval();
    await expect(h.driver.decideApproval('1', 'deny', 'user-click')).resolves.toBe(true);
    expect(responses(h.child)).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'deny' } } }]);
    emitUpdates(h.child, SESSION_A, [runCommandState('tool_call_update', 'failed', 'Write-Output pong2', RUN_CALL_ID, { rawOutput: 'denied' })]);
    await waitFor(() => ofType(h.events, 'tool.completed').length === 1, 'tool.completed');
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: RUN_CALL_ID, status: 'declined' });
  });

  it('거부 선택지가 없으면 cancelled로 답한다', async () => {
    const { h } = await openApproval('1', 'Write-Output pong2', [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }]);
    expect(ofType(h.events, 'approval.requested')[0]?.allowed).toEqual(['allow-once', 'deny', 'cancel']);
    await expect(h.driver.decideApproval('1', 'deny', 'user-click')).resolves.toBe(true);
    expect(responses(h.child)).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'cancelled' } } }]);
  });

  it("'allow-session'·모르는 승인 ID는 false", async () => {
    const { h } = await openApproval();
    await expect(h.driver.decideApproval('1', 'allow-session' as ApprovalDecision, 'user-click')).resolves.toBe(false);
    await expect(h.driver.decideApproval('99', 'allow-once', 'user-click')).resolves.toBe(false);
    expect(responses(h.child)).toHaveLength(0);
  });

  it('승인 대기 중에는 새 입력을 받지 않는다', async () => {
    const { h } = await openApproval();
    await expect(h.driver.sendTurn([{ type: 'text', text: '다음' }], 'user')).resolves.toEqual({ accepted: false, reason: 'awaiting-approval' });
  });

  it('턴 밖·다른 대화의 승인 요청은 사용자 대신 허용하지 않고 cancelled로 답한다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    h.child.emitLine(requestPermission('1', SESSION_A));
    await waitFor(() => responses(h.child).length === 1, '응답');
    expect(responses(h.child)[0]).toEqual({ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'cancelled' } } });

    const other = await openApproval();
    other.h.child.emitLine(requestPermission('2', SESSION_B));
    await waitFor(() => responses(other.h.child).length === 1, '응답');
    expect(responses(other.h.child)[0]).toEqual({ jsonrpc: '2.0', id: '2', result: { outcome: { outcome: 'cancelled' } } });
    expect(ofType(other.h.events, 'approval.requested')).toHaveLength(1);
  });

  it('모르는 요청(fs/read_text_file 등)은 허용하지 않고 -32601로 답한다', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    h.child.emitLine({ jsonrpc: '2.0', id: 'fs-1', method: 'fs/read_text_file', params: { sessionId: SESSION_A, path: 'C:\\secret.txt' } });
    await waitFor(() => responses(h.child).length === 1, '응답');
    expect(responses(h.child)[0]).toMatchObject({ jsonrpc: '2.0', id: 'fs-1', error: { code: -32601 } });
  });
});

describe('agy-acp 중단(session/cancel)', () => {
  it('session/cancel을 먼저 보내고 열린 승인마다 cancelled로 답한다(실측 순서). 턴은 interrupted로 끝난다', async () => {
    const { h, turnId, promptId } = await openApproval('2', 'Write-Output pong3');
    await h.driver.interrupt();
    const frames = sent(h.child);
    const cancelAt = frames.findIndex((frame) => frame['method'] === 'session/cancel');
    const answerAt = frames.findIndex((frame) => frame['id'] === '2' && frame['method'] === undefined);
    expect(cancelAt).toBeGreaterThan(-1);
    expect(answerAt).toBeGreaterThan(cancelAt);
    expect(params(notifications(h.child, 'session/cancel')[0])).toEqual({ sessionId: SESSION_A });
    expect(frames[answerAt]).toEqual({ jsonrpc: '2.0', id: '2', result: { outcome: { outcome: 'cancelled' } } });
    expect(ofType(h.events, 'approval.resolved')).toEqual([expect.objectContaining({ approvalId: '2', outcome: 'cancel' })]);

    emitUpdates(h.child, SESSION_A, [runCommandState('tool_call_update', 'failed', 'Write-Output pong3', RUN_CALL_ID, { rawOutput: 'denied' })]);
    finishPrompt(h, promptId, promptResult('cancelled'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(h.events, 'tool.completed')[0]?.status).toBe('declined');
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({ turnId, stopReason: 'interrupted' });
  });

  it('승인이 없으면 session/cancel만 보낸다. 공급자가 end_turn으로 끝내도 interrupted다', async () => {
    const h = createAgyHarness();
    const { promptId } = await startAndSend(h);
    emitUpdates(h.child, SESSION_A, [messageChunk('작업 중')]);
    await h.driver.interrupt();
    expect(notifications(h.child, 'session/cancel')).toHaveLength(1);
    expect(responses(h.child)).toHaveLength(0);
    finishPrompt(h, promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(h.events, 'turn.completed')[0]?.stopReason).toBe('interrupted');
  });

  it('중단 뒤에 도착한 승인 요청은 카드로 띄우지 않고 cancelled로 답한다(리뷰 LOW-1)', async () => {
    const h = createAgyHarness();
    await startAndSend(h);
    await h.driver.interrupt();
    h.child.emitLine(requestPermission('3', SESSION_A));
    await waitFor(() => responses(h.child).length === 1, '응답');
    expect(responses(h.child)[0]).toEqual({ jsonrpc: '2.0', id: '3', result: { outcome: { outcome: 'cancelled' } } });
    expect(ofType(h.events, 'approval.requested')).toHaveLength(0);
  });

  it('턴이 없으면 아무것도 보내지 않는다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    await h.driver.interrupt();
    expect(notifications(h.child, 'session/cancel')).toHaveLength(0);
  });

  it("decideApproval('cancel')은 턴을 멈춘다", async () => {
    const { h } = await openApproval();
    await expect(h.driver.decideApproval('1', 'cancel', 'user-click')).resolves.toBe(true);
    expect(notifications(h.child, 'session/cancel')).toHaveLength(1);
    expect(responses(h.child)).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'cancelled' } } }]);
    expect(ofType(h.events, 'approval.resolved')).toEqual([expect.objectContaining({ approvalId: '1', outcome: 'cancel' })]);
  });

  it('프로세스가 끝나면 열린 승인은 expired로 닫힌다', async () => {
    const { h } = await openApproval();
    h.child.exit(1);
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(ofType(h.events, 'approval.resolved')).toEqual([expect.objectContaining({ approvalId: '1', outcome: 'expired' })]);
  });
});
