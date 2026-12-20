import { describe, expect, it } from 'vitest';
import { nextSessionState } from '../../../../contracts/protocol-engine';
import type { SessionState } from '../../../../contracts/hub-events';
import { resultSuccess } from '../../../fixtures/protocol/claude/wire-samples';
import { controlResponses, createHarness, ofType, startAndSend, startDriver } from './harness';

const toolRequest = {
  type: 'control_request', request_id: 'background-approval', parent_tool_use_id: 'review-agent',
  request: { subtype: 'can_use_tool', tool_name: 'Write', tool_use_id: 'background-write', input: { file_path: 'report.md', content: '검토 완료' } },
};

describe('Claude CLI 자율 턴', () => {
  it('사용자 턴이 끝난 뒤 출력과 하위 도구 승인을 받아 새 턴을 마친다', async () => {
    const h = createHarness();
    let state: SessionState = 'STARTING';
    h.driver.onEvent(event => { state = nextSessionState(state, event, event.type === 'approval.requested' ? 1 : 0); });
    const previous = await startAndSend(h);
    h.child.emitLine(resultSuccess('사용자 턴 완료', {}));
    expect(state).toBe('IDLE_PROMPT');

    h.child.emitLine({ type: 'assistant', message: { id: 'background', content: [{ type: 'text', text: '검토 결과를 반영합니다.' }] } });
    const autonomous = ofType(h.events, 'turn.started').at(-1);
    expect(autonomous).toMatchObject({ origin: 'chain' });
    expect(autonomous?.turnId).not.toBe(previous);
    expect(ofType(h.events, 'user.message')).toHaveLength(1);
    expect(ofType(h.events, 'text.delta').at(-1)).toMatchObject({ turnId: autonomous?.turnId, delta: '검토 결과를 반영합니다.' });
    expect(state).toBe('BUSY');
    await expect(h.driver.sendTurn([{ type: 'text', text: '추가 입력' }], 'user')).resolves.toEqual({ accepted: false, reason: 'busy' });

    h.child.emitLine(toolRequest);
    expect(ofType(h.events, 'tool.started').at(-1)).toMatchObject({ parentToolCallId: 'review-agent', toolCallId: 'background-write' });
    expect(ofType(h.events, 'approval.requested').at(-1)).toMatchObject({ turnId: autonomous?.turnId, approvalId: 'background-approval' });
    expect(state).toBe('AWAITING_USER_TUI');
    expect(controlResponses(h.child)).toHaveLength(0);
    await expect(h.driver.decideApproval('background-approval', 'allow-once', 'user-click')).resolves.toBe(true);
    expect(state).toBe('BUSY');
    h.child.emitLine(resultSuccess('자율 턴 완료', {}));
    expect(ofType(h.events, 'turn.completed').at(-1)).toMatchObject({ turnId: autonomous?.turnId, stopReason: 'end_turn' });
    expect(state).toBe('IDLE_PROMPT');
  });

  it('첫 메시지가 can_use_tool이어도 일반 승인으로 처리한다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine(toolRequest);
    expect(ofType(h.events, 'turn.started')).toHaveLength(1);
    expect(ofType(h.events, 'approval.requested')).toHaveLength(1);
    expect(controlResponses(h.child)).toHaveLength(0);
  });

  it('프로세스 종료 뒤 승인 요청은 새 턴이나 승인 카드를 만들지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.exit(0);
    h.child.emitLine(toolRequest);
    expect(ofType(h.events, 'turn.started')).toHaveLength(0);
    expect(ofType(h.events, 'approval.requested')).toHaveLength(0);
    await expect(h.driver.decideApproval('background-approval', 'allow-once', 'user-click')).resolves.toBe(false);
  });

  it('스트림 조각이 먼저 도착해도 턴을 한 번만 열고 결과에서 끝낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '자율 응답' } } });
    h.child.emitLine(resultSuccess('자율 턴 완료', {}));
    expect(ofType(h.events, 'turn.started')).toHaveLength(1);
    expect(ofType(h.events, 'text.delta')).toHaveLength(1);
    expect(ofType(h.events, 'turn.completed')).toHaveLength(1);
  });
});
