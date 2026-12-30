import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEPLOY_MODEL, ensureIsolatedClaudeProfile, getDeepSeekBalance, listProviderModels, resolveProvider } from '../../../src/main/deepseek';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function local(listener: RequestListener) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test bind failed');
  return `http://127.0.0.1:${address.port}`;
}
const provider = (key: string) => resolveProvider({ env: { DEEPSEEK_API_KEY: key } })!;

describe('공급자 조회 및 격리 프로필', () => {
  it('공식/Deploy 공급자를 판별하고 명시적인 공급자 지정이 우선한다', () => {
    expect(provider('sk-test')).toMatchObject({ kind: 'deepseek', transport: 'anthropic', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/anthropic' });
    expect(provider('test')).toMatchObject({ kind: 'deploy', transport: 'bridge', model: DEPLOY_MODEL });
    expect(resolveProvider({ env: { DEEPSEEK_API_KEY: 'sk-test' }, provider: 'deploy' })?.kind).toBe('deploy');
    expect(resolveProvider({ env: {} })).toBeNull();
  });

  it.each([['0.19', 'exhausted'], ['0.20', 'tired'], ['0.99', 'tired'], ['1.00', 'fresh']])('USD %s는 %s다', async (total_balance, condition) => {
    const url = await local((req, res) => {
      expect(req.url).toBe('/user/balance');
      res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance }] }));
    });
    expect(await getDeepSeekBalance(provider('sk-test'), { balanceUrl: url + '/user/balance' })).toEqual({ usd: Number(total_balance), condition });
  });

  it('사용 불가 상태를 방전으로 처리하고 CNY 환율을 명시적으로 받는다', async () => {
    let is_available = true;
    const url = await local((_req, res) => res.end(JSON.stringify({ is_available, balance_infos: [{ currency: 'CNY', total_balance: '5.00' }] })));
    expect(await getDeepSeekBalance(provider('sk-test'), { balanceUrl: url })).toEqual({ usd: null, condition: 'unknown' });
    expect(await getDeepSeekBalance(provider('sk-test'), { balanceUrl: url, cnyToUsd: 0.14 })).toMatchObject({ condition: 'tired' });
    is_available = false;
    expect(await getDeepSeekBalance(provider('sk-test'), { balanceUrl: url })).toEqual({ usd: null, condition: 'exhausted' });
  });

  it('OpenAI 호환 기본 경로에서 모델을 조회한다', async () => {
    const url = await local((req, res) => {
      expect(req.url).toBe('/api/v1/models');
      res.end(JSON.stringify({ data: [{ id: DEPLOY_MODEL }, { id: 'zai-org/glm-5.3-flash' }, { id: DEPLOY_MODEL }] }));
    });
    expect(await listProviderModels({ ...provider('test'), baseUrl: url + '/api/v1/' })).toEqual([DEPLOY_MODEL, 'zai-org/glm-5.3-flash']);
  });

  it('동시 초기화는 온보딩 설정만 저장하고 인증은 환경 객체로 건넨다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aistro-deepseek-'));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const dir = path.join(root, 'isolated');
    const config = { baseUrl: 'http://127.0.0.1:1234', authToken: 'temporary-token', model: DEPLOY_MODEL };
    const [a, b] = await Promise.all([ensureIsolatedClaudeProfile(dir, config), ensureIsolatedClaudeProfile(dir, config)]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ ANTHROPIC_BASE_URL: config.baseUrl, ANTHROPIC_AUTH_TOKEN: config.authToken, ANTHROPIC_MODEL: DEPLOY_MODEL });
    expect(JSON.parse(await readFile(path.join(dir, '.claude.json'), 'utf8'))).toEqual({ hasCompletedOnboarding: true });
    await expect(ensureIsolatedClaudeProfile(path.join(homedir(), '.claude'), config)).rejects.toThrow('격리');
    await expect(ensureIsolatedClaudeProfile(homedir(), config)).rejects.toThrow('격리');
  });
});
