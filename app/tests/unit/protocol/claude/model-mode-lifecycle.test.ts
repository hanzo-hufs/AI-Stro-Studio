import { describe, expect, it } from 'vitest';
import * as protocol from '../../../../src/main/protocol';
import { controlError, textTurn, toolTurn } from '../../../fixtures/protocol/claude/wire-samples';
import { answerControl, controlRequests, createHarness, emitAll, ofType, startAndSend, startDriver, startRequest, types, waitFor } from './harness';

describe('setModel()', () => {
  it('모델만 바꾸면 프로세스를 유지한 채 set_model을 보내고 session.bound를 다시 낸다', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'haiku', effort: 'high' } }));
    const switching = h.driver.setModel({ model: 'sonnet', effort: 'high' }, 'not-high-cost');
    await answerControl(h.child, 'set_model', { model: 'sonnet' });
    await expect(switching).resolves.toBe(true);

    expect(controlRequests(h.child, 'set_model')[0]?.request).toEqual({ subtype: 'set_model', model: 'sonnet' });
    const bound = ofType(h.events, 'session.bound');
    expect(bound).toHaveLength(2);
    expect(bound[1]).toMatchObject({ model: 'sonnet', effort: 'high', resumed: false, providerSessionId: bound[0]?.providerSessionId });
    expect(h.calls).toHaveLength(1);
  });

  it('effort를 비워 두면 지금 값을 유지한 모델 전환으로 본다', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'haiku', effort: 'medium' } }));
    const switching = h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost');
    await answerControl(h.child, 'set_model', { model: 'sonnet' });
    await expect(switching).resolves.toBe(true);
    expect(ofType(h.events, 'session.bound')[1]).toMatchObject({ model: 'sonnet', effort: 'medium' });
  });

  it('추론 수준이 바뀌면 false를 돌려주고 아무것도 보내지 않는다(liveEffortSwitch: false)', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'sonnet', effort: 'high' } }));
    await expect(h.driver.setModel({ model: 'sonnet', effort: 'medium' }, 'not-high-cost')).resolves.toBe(false);
    await expect(h.driver.setModel({ model: 'haiku', effort: 'low' }, 'not-high-cost')).resolves.toBe(false);
    expect(controlRequests(h.child, 'set_model')).toEqual([]);
    expect(ofType(h.events, 'session.bound')).toHaveLength(1);
  });

  it.each([
    ['Fable 모델로 승격', { model: 'haiku', effort: 'high' }, { model: 'claude-fable-5-2', effort: 'high' }],
    ['xhigh로 승격', { model: 'sonnet', effort: 'high' }, { model: 'sonnet', effort: 'xhigh' }],
    ['표기가 다른 Extra High', { model: 'sonnet', effort: 'high' }, { model: 'sonnet', effort: 'Extra High' }],
    ['초고비용 안에서 max로 승격', { model: 'sonnet', effort: 'xhigh' }, { model: 'sonnet', effort: 'max' }],
  ])('G-19: %s은 사용자 클릭 승인 없이는 거부한다', async (_label, from, to) => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: from }));
    await expect(h.driver.setModel(to, 'not-high-cost')).rejects.toMatchObject({
      name: 'ProtocolDriverError',
      code: 'HIGH_COST_APPROVAL_REQUIRED',
      gateRule: 'G-19',
    });
    expect(controlRequests(h.child, 'set_model')).toEqual([]);
    expect(ofType(h.events, 'session.bound')).toHaveLength(1);
  });

  it("G-19: 형을 속여 넘긴 승인 값도 'user-click'이 아니면 거부한다", async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'haiku', effort: 'high' } }));
    await expect(h.driver.setModel({ model: 'fable', effort: 'high' }, 'auto' as 'user-click')).rejects.toMatchObject({ gateRule: 'G-19' });
    expect(controlRequests(h.child, 'set_model')).toEqual([]);
  });

  it('G-19: 지금 선택을 모르면(시작 때 지정 없음) 초고비용 모델은 승격으로 본다', async () => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.setModel({ model: 'fable', effort: null }, 'not-high-cost')).rejects.toMatchObject({ gateRule: 'G-19' });
  });

  it('G-19: 사용자 클릭 승인이 있으면 초고비용 모델로 전환한다', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'haiku', effort: 'high' } }));
    const switching = h.driver.setModel({ model: 'claude-fable-5-2', effort: 'high' }, 'user-click');
    await answerControl(h.child, 'set_model', { model: 'claude-fable-5-2' });
    await expect(switching).resolves.toBe(true);
    expect(ofType(h.events, 'session.bound')[1]?.model).toBe('claude-fable-5-2');
  });

  it('초고비용에서 내려가는 전환은 승인 없이 된다', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ selection: { model: 'claude-fable-5-2', effort: 'high' } }));
    const switching = h.driver.setModel({ model: 'sonnet', effort: 'high' }, 'not-high-cost');
    await answerControl(h.child, 'set_model', { model: 'sonnet' });
    await expect(switching).resolves.toBe(true);
  });

  it.each([
    ['인자 주입 모델 이름', { model: '--dangerously-skip-permissions', effort: null }],
    ['모르는 추론 수준', { model: 'sonnet', effort: 'ludicrous' }],
  ])('잘못된 선택은 INVALID_INPUT으로 거부한다: %s', async (_label, selection) => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.setModel(selection, 'user-click')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(controlRequests(h.child, 'set_model')).toEqual([]);
  });

  it('턴이 진행 중이면 BUSY로 거부한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    await expect(h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost')).rejects.toMatchObject({ code: 'BUSY' });
    expect(controlRequests(h.child, 'set_model')).toEqual([]);
  });

  it('CLI가 오류로 답하거나 응답이 없으면 false를 돌려주고 선택을 바꾸지 않는다', async () => {
    const h = createHarness({ timeouts: { handshakeMs: 300, controlMs: 30, closeGraceMs: 20, killWaitMs: 20 } });
    await startDriver(h, startRequest({ selection: { model: 'haiku', effort: null } }));
    const failing = h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost');
    await waitFor(() => controlRequests(h.child, 'set_model').length === 1, 'set_model');
    h.child.emitLine(controlError(controlRequests(h.child, 'set_model')[0]?.request_id ?? '', 'unknown model'));
    await expect(failing).resolves.toBe(false);
    await expect(h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost')).resolves.toBe(false);
    expect(ofType(h.events, 'session.bound')).toHaveLength(1);
  });

  it('시작 전이거나 끝난 뒤에는 false다(호출자가 새 선택으로 다시 시작한다)', async () => {
    const h = createHarness();
    await expect(h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost')).resolves.toBe(false);
    await startDriver(h);
    h.child.exit(0);
    await expect(h.driver.setModel({ model: 'sonnet', effort: null }, 'not-high-cost')).resolves.toBe(false);
  });
});

describe('setPermissionMode()', () => {
  it.each([
    ['plan', 'plan'],
    ['accept-edits', 'acceptEdits'],
    ['ask', 'default'],
  ] as const)('%s → set_permission_mode %s, session.bound를 다시 낸다', async (mode, wire) => {
    const h = createHarness();
    await startDriver(h, startRequest({ permissionMode: mode === 'ask' ? 'plan' : 'ask' }));
    const before = controlRequests(h.child, 'set_permission_mode').length;
    const setting = h.driver.setPermissionMode(mode);
    await answerControl(h.child, 'set_permission_mode', { mode: wire }, before);
    await expect(setting).resolves.toBe(true);
    expect(controlRequests(h.child, 'set_permission_mode')[before]?.request).toEqual({ subtype: 'set_permission_mode', mode: wire });
    expect(ofType(h.events, 'session.bound').at(-1)?.permissionMode).toBe(mode);
  });

  it('권한을 우회하는 모드 값은 보내지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.setPermissionMode('bypassPermissions' as 'plan')).resolves.toBe(false);
    expect(controlRequests(h.child, 'set_permission_mode')).toEqual([]);
  });

  it('실패하면 false를 돌려주고 모드를 바꾸지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    const setting = h.driver.setPermissionMode('plan');
    await waitFor(() => controlRequests(h.child, 'set_permission_mode').length === 1, 'set_permission_mode');
    h.child.emitLine(controlError(controlRequests(h.child, 'set_permission_mode')[0]?.request_id ?? '', 'nope'));
    await expect(setting).resolves.toBe(false);
    expect(ofType(h.events, 'session.bound')).toHaveLength(1);
    const h2 = createHarness();
    await expect(h2.driver.setPermissionMode('plan')).resolves.toBe(false);
  });
});

describe('loadHistory()', () => {
  it("historySource가 'none'이므로 빈 배열이다", async () => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.loadHistory()).resolves.toEqual([]);
  });
});

describe('close()', () => {
  it('stdin을 닫아 끝내고 session.exited에 종료 사유를 담는다', async () => {
    const h = createHarness();
    await startDriver(h);
    const closing = h.driver.close('user-closed');
    expect(h.child.stdin.ended).toBe(true);
    h.child.exit(0);
    await closing;
    expect(h.killed).toEqual([]);
    expect(types(h.events)).toEqual(['session.bound', 'commands.updated', 'session.exited']);
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'user-closed', exitCode: 0, signal: null });
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
  });

  it('유예 시간 안에 끝나지 않으면 프로세스 트리를 끝낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    await h.driver.close('app-quit');
    expect(h.killed).toEqual([4242]);
    expect(ofType(h.events, 'session.exited')).toHaveLength(1);
    expect(ofType(h.events, 'session.exited')[0]?.reason).toBe('app-quit');
  });

  it('턴 도중에 닫으면 열린 승인을 expired로, 턴을 interrupted로 마무리한다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    const closing = h.driver.close('model-switch');
    h.child.exit(0);
    await closing;
    expect(types(h.events).slice(-3)).toEqual(['approval.resolved', 'turn.completed', 'session.exited']);
    expect(ofType(h.events, 'approval.resolved')[0]?.outcome).toBe('expired');
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({ turnId, stopReason: 'interrupted', usage: null });
    expect(ofType(h.events, 'session.exited')[0]?.reason).toBe('model-switch');
  });

  it('대기 중인 제어 요청은 닫을 때 정리돼 호출이 매달리지 않는다', async () => {
    const h = createHarness({ timeouts: { handshakeMs: 300, controlMs: 60_000, closeGraceMs: 20, killWaitMs: 20 } });
    await startDriver(h);
    const setting = h.driver.setPermissionMode('plan');
    await waitFor(() => controlRequests(h.child, 'set_permission_mode').length === 1, 'set_permission_mode');
    const closing = h.driver.close('user-closed');
    h.child.exit(0);
    await closing;
    await expect(setting).resolves.toBe(false);
  });

  it('여러 번 불러도, 시작 전에 불러도 안전하다', async () => {
    const idle = createHarness();
    await expect(idle.driver.close('user-closed')).resolves.toBeUndefined();
    expect(idle.events).toEqual([]);

    const h = createHarness();
    await startDriver(h);
    const first = h.driver.close('user-closed');
    const second = h.driver.close('app-quit');
    h.child.exit(0);
    await Promise.all([first, second]);
    await h.driver.close('user-closed');
    expect(ofType(h.events, 'session.exited')).toHaveLength(1);
    expect(ofType(h.events, 'session.exited')[0]?.reason).toBe('user-closed');
  });

  it('스스로 끝난 프로세스는 crash로 알린다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.exit(3, 'SIGTERM');
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'crash', exitCode: 3, signal: 'SIGTERM' });
  });
});

describe('onEvent()', () => {
  it('구독을 끊으면 더 받지 않고, 청취자의 예외가 드라이버를 멈추지 않는다', async () => {
    const h = createHarness();
    const extra: string[] = [];
    const off = h.driver.onEvent((event) => extra.push(event.type));
    h.driver.onEvent(() => {
      throw new Error('listener failed');
    });
    await startAndSend(h);
    off();
    emitAll(h.child, textTurn('x'));
    expect(extra).toEqual(['session.bound', 'commands.updated', 'user.message', 'turn.started']);
    expect(ofType(h.events, 'turn.completed')).toHaveLength(1);
  });
});

describe('protocol/index.ts', () => {
  it('공통 코어와 Claude 드라이버를 내보낸다', () => {
    expect(typeof protocol.createClaudeStreamJsonDriver).toBe('function');
    expect(typeof protocol.NdjsonFramer).toBe('function');
    expect(typeof protocol.JsonRpcClient).toBe('function');
    expect(typeof protocol.ProcessRunner).toBe('function');
    expect(typeof protocol.ChatEventBus).toBe('function');
    expect(typeof protocol.checkCliVersion).toBe('function');
    expect(typeof protocol.classifyToolRisk).toBe('function');
    expect(typeof protocol.truncateChars).toBe('function');
    expect(protocol.CLAUDE_SUPPORTED_VERSIONS).toBe('>=2.1.0 <3.0.0');
  });
});
