export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';
export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
export const DEPLOY_BASE_URL = 'https://api.deploy.com/api/v1';
export const DEPLOY_MODEL = 'deepseek-ai/deepseek-v4.1-flash-1214';
export const DEPLOY_ALTERNATIVE = 'zai-org/glm-5.3-flash';

export type ProviderKind = 'deepseek' | 'deploy';
export interface Provider {
  readonly kind: ProviderKind;
  readonly transport: 'anthropic' | 'bridge';
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export function resolveProvider(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly provider?: ProviderKind;
  readonly baseUrl?: string;
  readonly model?: string;
} = {}): Provider | null {
  const apiKey = (options.env ?? process.env).DEEPSEEK_API_KEY?.trim();
  if (!apiKey) return null;
  const kind = options.provider ?? (apiKey.startsWith('sk-') ? 'deepseek' : 'deploy');
  return {
    kind, apiKey,
    transport: kind === 'deepseek' ? 'anthropic' : 'bridge',
    baseUrl: options.baseUrl ?? (kind === 'deepseek' ? DEEPSEEK_BASE_URL : DEPLOY_BASE_URL),
    model: options.model ?? (kind === 'deepseek' ? 'deepseek-v4.1-flash' : DEPLOY_MODEL),
  };
}

export function secureEndpoint(value: string): URL {
  const url = new URL(value);
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.hash || url.search) {
    throw new Error('공급자 주소는 HTTPS 또는 로컬 루프백 HTTP여야 합니다.');
  }
  return url;
}

export function wireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('잘못된 API 객체입니다.');
  return value as Record<string, unknown>;
}

export function wireArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('잘못된 API 배열입니다.');
  return value;
}

export interface BalanceStatus {
  readonly condition: 'fresh' | 'tired' | 'exhausted' | 'unknown';
  readonly usd: number | null;
}

/** USD 1달러당 CNY가 아니라, CNY 1위안당 USD 환율을 받는다. */
export function classifyDeepSeekBalance(raw: unknown, cnyToUsd?: number): BalanceStatus {
  const data = wireObject(raw);
  if (data.is_available === false) return { condition: 'exhausted', usd: null };
  if (data.is_available !== true) return { condition: 'unknown', usd: null };
  const entries = wireArray(data.balance_infos);
  if (entries.length === 0) return { condition: 'unknown', usd: null };
  let usd = 0;
  for (const value of entries) {
    const entry = wireObject(value);
    const rate = entry.currency === 'USD' ? 1 : entry.currency === 'CNY' ? cnyToUsd : undefined;
    const balance = entry.total_balance;
    if (typeof balance !== 'string' || !/^\d+(?:\.\d+)?$/.test(balance)
      || rate === undefined || !Number.isFinite(rate) || rate <= 0) return { condition: 'unknown', usd: null };
    usd += Number(balance) * rate;
  }
  if (!Number.isFinite(usd)) return { condition: 'unknown', usd: null };
  return { condition: usd < 0.2 ? 'exhausted' : usd < 1 ? 'tired' : 'fresh', usd };
}

async function fetchJson(url: string, key: string, timeoutMs = 10_000): Promise<unknown> {
  const endpoint = secureEndpoint(url);
  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    return await response.json();
  } catch {
    throw new Error('공급자 상태 조회에 실패했습니다.');
  }
}

export async function getDeepSeekBalance(provider: Provider, options: {
  readonly balanceUrl?: string; readonly cnyToUsd?: number; readonly timeoutMs?: number;
} = {}): Promise<BalanceStatus> {
  if (provider.kind !== 'deepseek') throw new Error('DeepSeek 잔액 조회 전용입니다.');
  return classifyDeepSeekBalance(
    await fetchJson(options.balanceUrl ?? DEEPSEEK_BALANCE_URL, provider.apiKey, options.timeoutMs),
    options.cnyToUsd,
  );
}

export async function listProviderModels(provider: Provider, timeoutMs?: number): Promise<string[]> {
  if (provider.transport !== 'bridge') throw new Error('OpenAI 호환 모델 목록 조회 전용입니다.');
  const data = wireObject(await fetchJson(`${provider.baseUrl.replace(/\/+$/, '')}/models`, provider.apiKey, timeoutMs));
  const ids = wireArray(data.data).map(value => wireObject(value).id);
  if (!ids.every((id): id is string => typeof id === 'string' && id.length > 0)) throw new Error('잘못된 모델 목록입니다.');
  return [...new Set(ids)];
}
