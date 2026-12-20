import { describe, expect, it } from 'vitest';
import { checkCliVersion, encodeVersionProbeFailure, versionGateEvent, versionGateMessage } from '../../../../src/main/protocol/core/version-guard';
import { ProtocolDriverError, classifyTurnError } from '../../../../src/main/protocol/core/errors';

describe('CLI 버전 가드', () => {
  const range = '>=2.1.0 <3.0.0';

  it('범위 안의 버전은 통과한다', () => {
    expect(checkCliVersion('2.1.332 (Claude Code)', range)).toEqual({ ok: true, version: '2.1.332' });
    expect(checkCliVersion('2.1.0', range)).toEqual({ ok: true, version: '2.1.0' });
  });

  it('범위 밖의 버전은 out-of-range로 막는다', () => {
    const low = checkCliVersion('2.0.99', range);
    const high = checkCliVersion('3.0.0', range);
    expect(low).toMatchObject({ ok: false, reason: 'out-of-range', version: '2.0.99' });
    expect(high).toMatchObject({ ok: false, reason: 'out-of-range', version: '3.0.0' });
  });

  it('버전을 알 수 없으면 unknown-version으로 막는다', () => {
    expect(checkCliVersion(null, range)).toMatchObject({ ok: false, reason: 'unknown-version', version: null });
    expect(checkCliVersion('not a version', range)).toMatchObject({ ok: false, reason: 'unknown-version', version: null });
  });

  it('해석할 수 없는 범위는 통과시키지 않는다', () => {
    expect(checkCliVersion('2.1.332', '^2.1')).toMatchObject({ ok: false, reason: 'out-of-range' });
  });

  it('막힌 결과를 turn.error(code: protocol, G-17)로 바꾼다', () => {
    const check = checkCliVersion('3.0.0', range);
    if (check.ok) throw new Error('expected a failed check');
    const event = versionGateEvent(check, 'claude', range);
    expect(event).toMatchObject({ type: 'turn.error', turnId: null, code: 'protocol', retryable: false, gateRule: 'G-17' });
    expect(event.message).toContain('3.0.0');
    expect(event.message).toContain(range);
  });

  it('조회 실패 원인을 G-17 문구에 한 구절만 덧붙인다', () => {
    const timeout = checkCliVersion(encodeVersionProbeFailure({ type: 'timeout', seconds: 20 }), range);
    if (timeout.ok) throw new Error('expected failure');
    expect(versionGateMessage(timeout, 'Copilot', '>=1.0.0 <2.0.0')).toBe(
      'Copilot 버전을 확인하지 못해 실행하지 않았습니다. 지원 범위: >=1.0.0 <2.0.0 — 제한 시간 20초 안에 응답 없음',
    );
    const missing = checkCliVersion(encodeVersionProbeFailure({ type: 'not-found' }), range);
    if (missing.ok) throw new Error('expected failure');
    expect(versionGateMessage(missing, 'Copilot', '>=1.0.0 <2.0.0')).toContain('실행 파일을 PATH에서 못 찾음');
    const exit = checkCliVersion(encodeVersionProbeFailure({ type: 'exit', code: 1 }), range);
    if (exit.ok) throw new Error('expected failure');
    expect(versionGateMessage(exit, 'Claude', range)).toContain('종료 코드 1으로 비정상 종료');
    const noVersion = checkCliVersion(encodeVersionProbeFailure({ type: 'no-version', output: 'hello\u0000world' }), range);
    if (noVersion.ok) throw new Error('expected failure');
    expect(versionGateMessage(noVersion, 'Codex', range)).toContain('출력에서 버전 숫자를 찾지 못함(helloworld)');
    expect(versionGateMessage(noVersion, 'Codex', range)).not.toContain('\u0000');
  });

  it('범위 밖은 원인 구절 없이 기존 out-of-range 문구만 쓴다', () => {
    const check = checkCliVersion('9.9.9', '>=1.0.0 <2.0.0');
    if (check.ok) throw new Error('expected failure');
    expect(check.cause).toBeUndefined();
    expect(versionGateMessage(check, 'Copilot', '>=1.0.0 <2.0.0')).toBe(
      'Copilot 9.9.9 버전은 지원 범위(>=1.0.0 <2.0.0) 밖이라 실행하지 않았습니다.',
    );
  });
});

describe('드라이버 오류', () => {
  it('code와 게이트 규칙을 담는다', () => {
    const error = new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', '승인이 필요합니다', 'G-19');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ProtocolDriverError');
    expect(error.code).toBe('HIGH_COST_APPROVAL_REQUIRED');
    expect(error.gateRule).toBe('G-19');
    expect(new ProtocolDriverError('NOT_STARTED', 'x').gateRule).toBeNull();
  });
});

describe('턴 오류 분류', () => {
  it.each([
    ['Claude usage limit reached. Your limit will reset at 3pm.', 'quota', 'G-16'],
    ['API Error: 429 rate_limit_error', 'quota', 'G-16'],
    ['Credit balance is too low', 'quota', 'G-16'],
    ['Invalid API key · Please run /login', 'auth', 'G-16'],
    ['OAuth token has expired. Please log in again.', 'auth', 'G-16'],
    ['API Error: 401 authentication_error', 'auth', 'G-16'],
  ])('%s → %s', (text, code, gateRule) => {
    expect(classifyTurnError(text)).toMatchObject({ code, gateRule });
  });

  it.each([
    ['The model claude-x-9 is not available on your plan', 'model-unavailable'],
    ['Prompt is too long: 250000 tokens > 200000 maximum', 'context-overflow'],
    ['fetch failed: ECONNRESET', 'network'],
    ['API Error: 529 overloaded_error', 'provider'],
    ['API Error: 500 internal server error', 'provider'],
    ['something odd happened', 'unknown'],
    ['', 'unknown'],
  ])('%s → %s (게이트 없음)', (text, code) => {
    expect(classifyTurnError(text)).toMatchObject({ code, gateRule: null });
  });

  it('한도·인증은 다시 시도해도 소용없고 네트워크·공급자 오류는 다시 시도할 수 있다', () => {
    expect(classifyTurnError('usage limit reached').retryable).toBe(false);
    expect(classifyTurnError('please log in').retryable).toBe(false);
    expect(classifyTurnError('ETIMEDOUT').retryable).toBe(true);
    expect(classifyTurnError('529 overloaded').retryable).toBe(true);
  });
});
