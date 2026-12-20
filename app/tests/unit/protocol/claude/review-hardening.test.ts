/**
 * 코드 리뷰(ECC code-reviewer) 지적을 드라이버 회귀 테스트로 고정한다.
 */

import { describe, expect, it } from 'vitest';
import { APPROVAL_1, controlSuccess, rateLimitEvent, toolTurn } from '../../../fixtures/protocol/claude/wire-samples';
import { errno } from '../core/fake-child';
import { controlRequests, createHarness, emitAll, ofType, startAndSend, startDriver, startRequest, types, waitFor } from './harness';

describe('시작 뒤 버전 재확인 (G-17)', () => {
  it('initialize가 지원 범위 밖 버전을 보고하면 시작을 실패로 끝내고 프로세스를 닫는다', async () => {
    const h = createHarness();
    const started = h.driver.start(startRequest());
    const assertion = expect(started).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });
    await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize 제어 요청');
    const init = controlRequests(h.child, 'initialize')[0];
    h.child.emitLine(controlSuccess(init?.request_id ?? '', { claude_code_version: '3.0.0' }));
    await assertion;

    expect(ofType(h.events, 'session.bound')).toEqual([]);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ turnId: null, code: 'protocol', gateRule: 'G-17', retryable: false });
    expect(h.child.stdin.ended).toBe(true);
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(types(h.events)).toEqual(['turn.error', 'session.exited']);
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
  });

  it('initialize가 범위 안의 버전을 보고하면 그 버전을 session.bound에 쓴다', async () => {
    const h = createHarness({ probeVersion: async () => '2.1.300' });
    const started = h.driver.start(startRequest());
    await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize 제어 요청');
    const init = controlRequests(h.child, 'initialize')[0];
    h.child.emitLine(controlSuccess(init?.request_id ?? '', { claude_code_version: '2.1.332' }));
    await started;
    expect(ofType(h.events, 'session.bound')[0]?.cliVersion).toBe('2.1.332');
  });
});

describe('시작 요청 검증', () => {
  it('계약에 없는 권한 모드는 띄우기 전에 거부한다', async () => {
    const h = createHarness();
    const request = startRequest({ permissionMode: 'bypassPermissions' as never });
    expect(() => h.driver.launchSpec(request)).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
    await expect(h.driver.start(request)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(h.calls).toEqual([]);
  });
});

describe('stdin이 끊겼는데 프로세스가 살아 있는 경우', () => {
  it('입력을 쓰다 EPIPE가 나면 거부하고 세션을 crash로 정리한다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.stdin.callbackError = errno('EPIPE');
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(h.killed).toEqual([4242]);
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'crash' });
    expect(ofType(h.events, 'turn.started')).toEqual([]);
  });

  it('턴 도중 EPIPE가 나면 턴을 오류로 끝내고(중단 완료가 아니다) 세션을 crash로 정리한다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.stdin.callbackError = errno('EPIPE');
    await h.driver.interrupt();
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(ofType(h.events, 'turn.completed')).toEqual([]);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ turnId });
    expect(ofType(h.events, 'session.exited')[0]).toMatchObject({ reason: 'crash' });
  });
});

describe('승인 취소', () => {
  it("'cancel' 결정은 interrupt 응답을 기다리지 않고 끝난다", async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    const decided = h.driver.decideApproval(APPROVAL_1, 'cancel', 'user-click');
    const winner = await Promise.race([decided.then(() => 'decided'), new Promise((resolve) => setTimeout(() => resolve('timer'), 100))]);
    expect(winner).toBe('decided');
    await expect(decided).resolves.toBe(true);
    expect(controlRequests(h.child, 'interrupt')).toHaveLength(1);
    expect(ofType(h.events, 'approval.resolved')[0]).toMatchObject({ approvalId: APPROVAL_1, outcome: 'cancel' });
  });
});

describe('사용량 알림', () => {
  it('재설정 시각이 날짜 범위를 벗어나도 알림은 낸다(시각만 뺀다)', async () => {
    const h = createHarness();
    await startAndSend(h);
    const event = rateLimitEvent('rejected') as { rate_limit_info: Record<string, unknown> };
    h.child.emitLine({ ...event, rate_limit_info: { ...event.rate_limit_info, resetsAt: 1e30 } });
    const notices = ofType(h.events, 'session.notice');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ code: 'rate-limit', level: 'error', gateRule: 'G-16' });
    expect(notices[0]?.text).not.toContain('재설정 시각');
  });
});
