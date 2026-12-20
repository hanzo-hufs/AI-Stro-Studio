/**
 * TASK-138 REQ-3 (DEC-194 `Q-105` 1안): 딥시크(5번째 AI)의 잔액·가용 상태를 0토큰으로 감지한다.
 *  - `DEEPSEEK_API_KEY` 없음 → `installed: <claude 유무>, loggedIn: false, condition: 'exhausted'`(쓸 수 없음).
 *  - 공식 DeepSeek(`sk-…`) → `GET /user/balance`: 잔액 $1.00 미만 `tired`, $0.20 미만 `exhausted`, 그 밖 `fresh`.
 *  - Deploy.com → `GET /models`가 200이면 `loggedIn: true, condition: 'fresh'`.
 * 키 값은 반환 객체·오류 문장·로그 어디에도 담지 않는다(공급자 응답 본문도 담지 않는다). 던지지 않는다. 실제 외부 호출은 시험에서 가짜 로컬 서버(루프백)로만 한다.
 */
import { createHash } from 'node:crypto';
import type { DeepSeekQuotaPayload } from '../../../contracts/ipc-channels';
import { getDeepSeekBalance, listProviderModels, resolveProvider, type Provider } from '../deepseek';

export interface DeepSeekQuotaDeps {
  /** 키를 읽는 환경(보통 앱 프로세스 환경). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** claude 실행 파일이 있는가(딥시크는 claude로 구동되므로 설치 여부로 쓴다). */
  readonly claudeInstalled: boolean;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
  /** 위안(CNY) 잔액을 달러로 바꾸는 환율(CNY 1위안당 USD). 없으면 위안 잔액은 환산하지 못해 상태를 `fresh`로 두고 "환산 불가"로 알린다. */
  readonly cnyToUsd?: number;
  /** 시험용: 공급자 주소 덮어쓰기(루프백 가짜 서버). */
  readonly balanceUrl?: string;
  readonly baseUrl?: string;
}

const PLAN = 'pay-as-you-go';

function snapshot(deps: DeepSeekQuotaDeps, patch: Partial<DeepSeekQuotaPayload>): DeepSeekQuotaPayload {
  return {
    cli: 'deepseek', detectedAt: (deps.now ?? (() => new Date()))().toISOString(), installed: deps.claudeInstalled, loggedIn: null, detectedPlan: PLAN, rawPlanLabel: null,
    fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null, ...patch,
  };
}

/** TASK-145(DEC-219): 사용자가 DeepSeek를 `$30` 단위로 충전한다 — 잔액을 이 금액 대비 0~100%로 보여 준다(렌더러 `logic/quota.ts`의 같은 이름 상수와 일치해야 한다). */
export const DEEPSEEK_TOPUP_USD = 30;

/** 달러 금액을 센트 단위까지만 보여 준다(정밀한 계정 정보가 아니라 사용자 표시용 잔액 한 줄) + `$30` 충전 대비 퍼센트. */
function usdLabel(usd: number): string {
  const pct = Math.min(100, Math.max(0, Math.round((usd / DEEPSEEK_TOPUP_USD) * 100)));
  return `잔액 약 $${usd.toFixed(2)} (${pct}%)`;
}

/**
 * 같은 공급자·같은 주소에 대한 동시 probe는 하나의 요청으로 병합한다(중복 외부 호출 방지).
 * 응답을 기다리는 동안만 보관하고 끝나면 즉시 지운다(오래된 잔액 캐시 금지).
 */
const inFlightProbes = new Map<string, Promise<DeepSeekQuotaPayload>>();

function probeKey(provider: Provider, deps: DeepSeekQuotaDeps, timeoutMs: number): string {
  const material = [provider.kind, provider.baseUrl, provider.apiKey, deps.balanceUrl ?? '', deps.claudeInstalled ? '1' : '0',
    String(deps.timeoutMs ?? ''), String(deps.cnyToUsd ?? ''), String(timeoutMs)].join('\u0000');
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

export async function probeDeepSeekQuota(deps: DeepSeekQuotaDeps): Promise<DeepSeekQuotaPayload> {
  let provider: Provider | null;
  try {
    provider = resolveProvider({ env: deps.env, ...(deps.baseUrl === undefined ? {} : { baseUrl: deps.baseUrl }) });
  } catch {
    // 환경 값이 비정상이어도 던지지 않고 고정 문장만 담는다.
    return snapshot(deps, { loggedIn: null, condition: 'fresh', source: 'unavailable', error: '딥시크 공급자 상태를 확인하지 못했습니다.' });
  }
  if (provider === null) {
    return snapshot(deps, { loggedIn: false, condition: 'exhausted', detectedPlan: null, error: 'DEEPSEEK_API_KEY가 설정되지 않았습니다.' });
  }
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const key = probeKey(provider, deps, timeoutMs);
  const existing = inFlightProbes.get(key);
  if (existing !== undefined) return existing;
  const run = (async (): Promise<DeepSeekQuotaPayload> => {
    try {
      if (provider.kind === 'deepseek') {
        const balance = await getDeepSeekBalance(provider, {
          timeoutMs, ...(deps.balanceUrl === undefined ? {} : { balanceUrl: deps.balanceUrl }), ...(deps.cnyToUsd === undefined ? {} : { cnyToUsd: deps.cnyToUsd }),
        });
        if (balance.condition === 'unknown') {
          // 키는 통했으나 잔액을 읽지 못했다(위안 환산 불가·알 수 없는 응답 모양): 막지 않고 알린다.
          return snapshot(deps, { loggedIn: true, condition: 'fresh', source: 'cli-plan-only', rawPlanLabel: '잔액 확인 불가(통화 환산 없음)' });
        }
        return snapshot(deps, {
          loggedIn: true, condition: balance.condition, source: 'cli-live', // 응답을 받았으니 키는 유효하다(잔액 소진이어도 로그인 상태)
          rawPlanLabel: balance.usd === null ? '잔액 없음' : usdLabel(balance.usd),
        });
      }
      await listProviderModels(provider, timeoutMs);
      return snapshot(deps, { loggedIn: true, condition: 'fresh', source: 'cli-live', rawPlanLabel: 'Deploy.com 연결됨' });
    } catch {
      // 공급자 응답·네트워크 오류 문장은 키·계정 정보가 섞일 수 있어 싣지 않는다(고정 문장만).
      return snapshot(deps, { loggedIn: null, condition: 'fresh', source: 'unavailable', error: '딥시크 공급자 상태를 확인하지 못했습니다.' });
    } finally {
      inFlightProbes.delete(key);
    }
  })();
  inFlightProbes.set(key, run);
  return run;
}
