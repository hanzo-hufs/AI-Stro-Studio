import { describe, expect, it } from 'vitest';
import { answerError, createAgyHarness, ofType, requests, startAgy } from './agy/harness';

const parts = [{ type: 'text', text: '테스트' }] as const;

describe('AGY session/new 네트워크 오류', () => {
  it('시작 전 오프라인이면 session/new 요청 없이 네트워크 오류를 한 번 발행한다', async () => {
    const h = createAgyHarness({ isNetworkOnline: () => false });
    await startAgy(h);
    expect(await h.driver.sendTurn(parts, 'user')).toEqual({ accepted: false, reason: 'not-started' });
    expect(requests(h.child, 'session/new')).toEqual([]);
    expect(ofType(h.events, 'turn.error')).toMatchObject([{ code: 'network', retryable: true, gateRule: null }]);
  });

  it.each([
    [false, 'Authentication required', 'network', null],
    [true, 'Authentication required: ECONNRESET', 'network', null],
    [true, 'Authentication required', 'auth', 'G-16'],
  ])('실패 시 연결 %s, 응답 "%s"를 %s로 분류한다', async (after, message, code, gateRule) => {
    let online = true;
    const h = createAgyHarness({ isNetworkOnline: () => online });
    await startAgy(h);
    const sent = h.driver.sendTurn(parts, 'user');
    online = after;
    await answerError(h.child, 'session/new', -32000, message);
    expect(await sent).toEqual({ accepted: false, reason: 'not-started' });
    expect(ofType(h.events, 'turn.error')).toMatchObject([{ code, gateRule }]);
  });
});
