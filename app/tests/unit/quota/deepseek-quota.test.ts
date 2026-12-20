/**
 * TASK-138 REQ-3: 딥시크 한도·가용 프로브(`probeDeepSeekQuota`)와 `QuotaService`의 `deepseek` 선택 필드 전달.
 * 외부 API는 부르지 않는다 — 루프백(127.0.0.1) 가짜 서버만 쓰고, 키는 가짜 문자열이다. 모든 경우에 반환 객체에 키가 없어야 한다.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliQuotaPayload, DeepSeekQuotaPayload } from '../../../contracts/ipc-channels';
import { createQuotaService } from '../../../src/main/ipc/quota-service';
import type { AllCliQuotasResult, CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';
import { probeDeepSeekQuota } from '../../../src/main/quota/deepseek-quota';

const OFFICIAL_KEY = 'sk-test-official-0123456789abcdef';
const DEPLOY_KEY = 'dp_test_deploy_key_0123456789';
const NOW = new Date('2026-12-17T00:00:00.000Z');

interface Fake { readonly url: string; readonly seen: IncomingMessage['headers'][] }
const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }))); });

async function fake(status: number, body: unknown): Promise<Fake> {
  const seen: IncomingMessage['headers'][] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => { server.once('listening', () => resolve()); });
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const balance = (...entries: [string, string][]) => ({ is_available: true, balance_infos: entries.map(([currency, total]) => ({ currency, total_balance: total, granted_balance: '0.00', topped_up_balance: total })) });
const common = { claudeInstalled: true, now: () => NOW };
const noKeyInPayload = (payload: unknown, key: string) => expect(JSON.stringify(payload)).not.toContain(key);

describe('키 없음', () => {
  it('installed는 claude 유무, loggedIn false, 방전(exhausted), 네트워크 호출 없음', async () => {
    const result = await probeDeepSeekQuota({ ...common, env: {} });
    expect(result).toMatchObject({ cli: 'deepseek', installed: true, loggedIn: false, condition: 'exhausted', source: 'unavailable', detectedPlan: null, fiveHour: null, weekly: null, error: expect.stringContaining('DEEPSEEK_API_KEY') });
    expect(result.detectedAt).toBe(NOW.toISOString());
    expect((await probeDeepSeekQuota({ ...common, claudeInstalled: false, env: { DEEPSEEK_API_KEY: '  ' } })).installed).toBe(false);
  });
});

describe('공식 DeepSeek 잔액(sk-…)', () => {
  it.each([
    ['$5.00 → 쌩쌩', '5.00', 'fresh', 17],
    ['$1.00 정확히 → 쌩쌩(1달러 미만이 피곤)', '1.00', 'fresh', 3],
    ['$0.99 → 피곤', '0.99', 'tired', 3],
    ['$0.20 정확히 → 피곤(0.2달러 미만이 방전)', '0.20', 'tired', 1],
    ['$0.19 → 방전', '0.19', 'exhausted', 1],
    ['$0.00 → 방전, 0%', '0.00', 'exhausted', 0],
    ['$15.00 → 쌩쌩, 50%($30 충전 기준)', '15.00', 'fresh', 50],
    ['$30.00 → 쌩쌩, 100%', '30.00', 'fresh', 100],
    ['$45.00 → 쌩쌩, 100% 상한 클램프', '45.00', 'fresh', 100],
  ])('%s', async (_label, usd, condition, pct) => {
    const server = await fake(200, balance(['USD', usd]));
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: `${server.url}/user/balance` });
    expect(result).toMatchObject({ cli: 'deepseek', installed: true, loggedIn: true, condition, source: 'cli-live', detectedPlan: 'pay-as-you-go', rawPlanLabel: `잔액 약 $${Number(usd).toFixed(2)} (${pct}%)` });
    expect(server.seen[0]?.authorization).toBe(`Bearer ${OFFICIAL_KEY}`); // 키는 공급자에게만 간다
    noKeyInPayload(result, OFFICIAL_KEY);
  });

  it('is_available:false(잔액 소진·정지)는 방전이지만 키는 유효하므로 loggedIn true', async () => {
    const server = await fake(200, { is_available: false, balance_infos: [] });
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: `${server.url}/user/balance` });
    expect(result).toMatchObject({ loggedIn: true, condition: 'exhausted', rawPlanLabel: '잔액 없음' });
  });

  it('위안(CNY) 잔액은 환율이 있으면 환산하고, 없으면 막지 않고 "확인 불가"로 알린다', async () => {
    const server = await fake(200, balance(['CNY', '10.00']));
    const url = `${server.url}/user/balance`;
    expect(await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: url, cnyToUsd: 0.14 })).toMatchObject({ condition: 'fresh', rawPlanLabel: '잔액 약 $1.40 (5%)' });
    expect(await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: url, cnyToUsd: 0.07 })).toMatchObject({ condition: 'tired', rawPlanLabel: '잔액 약 $0.70 (2%)' });
    expect(await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: url, cnyToUsd: 0.014 })).toMatchObject({ condition: 'exhausted' });
    expect(await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: url })).toMatchObject({ loggedIn: true, condition: 'fresh', source: 'cli-plan-only', rawPlanLabel: '잔액 확인 불가(통화 환산 없음)' });
  });

  it('여러 통화 합산(USD + CNY)', async () => {
    const server = await fake(200, balance(['USD', '0.50'], ['CNY', '5.00']));
    expect(await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: `${server.url}/user/balance`, cnyToUsd: 0.14 })).toMatchObject({ condition: 'fresh', rawPlanLabel: '잔액 약 $1.20 (4%)' });
  });

  it.each([
    ['401(잘못된 키)', 401, { error: 'invalid key sk-test-official-0123456789abcdef' }],
    ['500', 500, 'boom sk-test-official-0123456789abcdef'],
    ['깨진 JSON', 200, '<<<not json>>>'],
  ])('실패 %s: 던지지 않고 고정 문장만 담는다(공급자 응답·키 비노출), 방전으로 단정하지 않는다', async (_label, status, body) => {
    const server = await fake(status, body);
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: `${server.url}/user/balance` });
    expect(result).toMatchObject({ loggedIn: null, condition: 'fresh', source: 'unavailable', error: '딥시크 공급자 상태를 확인하지 못했습니다.' });
    noKeyInPayload(result, OFFICIAL_KEY);
    noKeyInPayload(result, 'boom');
  });

  it('연결 자체가 안 되면(서버 없음) 같은 고정 문장', async () => {
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, balanceUrl: 'http://127.0.0.1:1/user/balance', timeoutMs: 1_500 });
    expect(result).toMatchObject({ loggedIn: null, source: 'unavailable', error: '딥시크 공급자 상태를 확인하지 못했습니다.' });
  });
});

describe('Deploy.com(/models)', () => {
  it('200이면 loggedIn true·쌩쌩이고 키는 Bearer로만 간다', async () => {
    const server = await fake(200, { data: [{ id: 'deepseek-ai/deepseek-v4.1-flash-1214' }, { id: 'zai-org/glm-5.3-flash' }] });
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: DEPLOY_KEY }, baseUrl: server.url });
    expect(result).toMatchObject({ cli: 'deepseek', installed: true, loggedIn: true, condition: 'fresh', source: 'cli-live', detectedPlan: 'pay-as-you-go', rawPlanLabel: 'Deploy.com 연결됨' });
    expect(server.seen[0]?.authorization).toBe(`Bearer ${DEPLOY_KEY}`);
    noKeyInPayload(result, DEPLOY_KEY);
  });

  it.each([
    ['401', 401, { error: 'bad key dp_test_deploy_key_0123456789' }],
    ['모델 목록 모양 오류', 200, { data: 'nope' }],
    ['깨진 응답', 200, 'garbage'],
  ])('실패 %s: 던지지 않고 고정 문장만(방전으로 단정하지 않음)', async (_label, status, body) => {
    const server = await fake(status, body);
    const result = await probeDeepSeekQuota({ ...common, env: { DEEPSEEK_API_KEY: DEPLOY_KEY }, baseUrl: server.url });
    expect(result).toMatchObject({ loggedIn: null, condition: 'fresh', source: 'unavailable', error: '딥시크 공급자 상태를 확인하지 못했습니다.' });
    noKeyInPayload(result, DEPLOY_KEY);
  });
});

describe('QuotaService 전달', () => {
  const snapshot = (cli: CliQuotaSnapshot['cli']): CliQuotaSnapshot => ({
    cli, detectedAt: NOW.toISOString(), installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  const base: AllCliQuotasResult = { claude: snapshot('claude'), codex: snapshot('codex'), agy: snapshot('agy'), copilot: snapshot('copilot') };
  const deepseek: DeepSeekQuotaPayload = { cli: 'deepseek', detectedAt: NOW.toISOString(), installed: true, loggedIn: true, detectedPlan: 'pay-as-you-go', rawPlanLabel: '잔액 약 $3.00', fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null };

  async function run(result: AllCliQuotasResult) {
    const pushed: { channel: string; payload: unknown }[] = [];
    const updated = vi.fn();
    const service = createQuotaService({
      probe: async () => result, settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }), now: () => NOW.getTime(),
      push: (channel, payload) => { pushed.push({ channel, payload }); }, onWriteError: () => undefined, onUpdated: updated,
    });
    const response = await service.read(true, undefined);
    service.dispose();
    return { response, pushed, updated };
  }

  it('딥시크 스냅샷은 quota:probe 응답과 quota:state 이벤트의 선택 필드로만 가고, 4종 snapshots에는 키가 더해지지 않는다', async () => {
    const { response, pushed, updated } = await run({ ...base, deepseek });
    expect(response.deepseek).toEqual(deepseek);
    expect(Object.keys(response.snapshots).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
    const state = pushed.find((entry) => entry.channel === 'quota:state')!.payload as { snapshots: Record<string, CliQuotaPayload>; deepseek?: DeepSeekQuotaPayload };
    expect(state.deepseek).toEqual(deepseek);
    expect(Object.keys(state.snapshots)).not.toContain('deepseek');
    // TASK-139: 한도 변화 콜백(권한대행 판단)은 4종 + 딥시크(후보·소진 판단용)를 한 객체로 받는다(와이어 `snapshots`와 달리 메인 안 합본).
    expect(Object.keys(updated.mock.calls[0]![0] as object).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek']);
  });

  it('딥시크 결과가 없으면 키 자체가 없다(기존 응답 모양 그대로)', async () => {
    const { response, pushed, updated } = await run(base);
    expect(Object.keys(response)).not.toContain('deepseek');
    const state = pushed.find((entry) => entry.channel === 'quota:state')!.payload as object;
    expect(Object.keys(state)).not.toContain('deepseek');
    expect(Object.keys(updated.mock.calls[0]![0] as object).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']); // 딥시크 결과가 없으면 콜백에도 키가 없다
  });
});
