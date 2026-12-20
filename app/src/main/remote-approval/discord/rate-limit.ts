/**
 * TASK-119 REQ-4(⑤): 전송 계층 속도 제한(DEC-149 ④). 탈취된 허용 계정이 PC 화면에 코드 팝업을 끝없이 띄우거나 감사가 부풀지 못하게 한다.
 * 시계는 주입한다. 거부된 시도는 기록하지 않아 창을 늘리지 않는다.
 */

export interface SlidingWindow {
  /** 허용되면 기록하고 true, 한도를 넘으면 기록 없이 false. */
  hit(key: string): boolean;
  size(): number;
}

export interface SlidingWindowOptions {
  readonly now: () => number;
  readonly max: number;
  readonly windowMs: number;
  /** 동시에 기억하는 키 수 상한(넘으면 가장 오래된 키부터 버린다). */
  readonly maxKeys?: number;
}

const DEFAULT_MAX_KEYS = 512;

export function createSlidingWindow(options: SlidingWindowOptions): SlidingWindow {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const now = options.now();
      const recent = (hits.get(key) ?? []).filter((at) => now - at < options.windowMs);
      if (recent.length >= options.max) { hits.delete(key); hits.set(key, recent); return false; }
      recent.push(now);
      hits.delete(key);
      hits.set(key, recent);
      while (hits.size > maxKeys) {
        const oldest = hits.keys().next();
        if (oldest.done === true) break;
        hits.delete(oldest.value);
      }
      return true;
    },
    size() { return hits.size; },
  };
}

/** 상호작용 전체: 분당 30회. */
export const INTERACTIONS_PER_MINUTE = 30;
/** 사용자당 코드 요청: 분당 3회. */
export const CODE_REQUESTS_PER_USER_PER_MINUTE = 3;
/** 같은 카드의 코드 요청 최소 간격. */
export const CODE_REQUEST_MIN_GAP_MS = 5_000;
/** 같은 사유의 감사 줄: 분당 5줄. */
export const AUDIT_LINES_PER_REASON_PER_MINUTE = 5;

export interface TransportLimits {
  /** 받은 상호작용 한 건(허용 사용자만 센다). */
  interaction(): boolean;
  /** 코드 요청 한 건: 카드 간격 5초와 사용자당 분당 3회를 모두 통과해야 하고, 하나라도 막히면 아무 횟수도 쓰지 않는다. */
  codeRequest(userId: string, approvalId: string): boolean;
  /** 같은 사유의 감사 줄을 더 남겨도 되는가. */
  auditNoise(reason: string): boolean;
}

export function createTransportLimits(now: () => number): TransportLimits {
  const interactions = createSlidingWindow({ now, max: INTERACTIONS_PER_MINUTE, windowMs: 60_000 });
  const perUser = createSlidingWindow({ now, max: CODE_REQUESTS_PER_USER_PER_MINUTE, windowMs: 60_000 });
  const noise = createSlidingWindow({ now, max: AUDIT_LINES_PER_REASON_PER_MINUTE, windowMs: 60_000, maxKeys: 32 });
  const lastRequest = new Map<string, number>();
  return {
    interaction: () => interactions.hit('*'),
    codeRequest(userId, approvalId) {
      const at = now();
      const last = lastRequest.get(approvalId);
      if (last !== undefined && at - last < CODE_REQUEST_MIN_GAP_MS) return false;
      if (!perUser.hit(userId)) return false;
      lastRequest.delete(approvalId);
      lastRequest.set(approvalId, at);
      while (lastRequest.size > DEFAULT_MAX_KEYS) {
        const oldest = lastRequest.keys().next();
        if (oldest.done === true) break;
        lastRequest.delete(oldest.value);
      }
      return true;
    },
    auditNoise: (reason) => noise.hit(reason),
  };
}
