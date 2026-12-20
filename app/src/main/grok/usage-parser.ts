/**
 * TASK-144 REQ-3 (DEC-194): `grok usage --json` 출력의 방어적 파서(순수 함수, 예외를 던지지 않는다).
 *
 * TASK-115 실측: 미인증 환경에서 `grok usage --json`은 종료 코드 1 + stdout 0바이트였다. 정상 출력의 정확한 JSON 구조는 확인하지 못했고,
 * 관찰된 것은 중첩 객체 안의 `usedPercent`(숫자)·`resetsAt`(ISO 시각)·`partialFailure`(불리언) 필드 이름뿐이다. 그래서 구조를 가정하지 않고
 * 깊이·개수 상한을 둔 탐색으로 그 필드를 가진 객체를 "한도 창"으로 모은다. 창을 하나도 못 찾으면 `available: false`(사유 포함)다.
 *
 * 한계: `usedPercent`의 단위(0~100 퍼센트인지 0~1 비율인지)는 미확인이다. 0~100 안의 숫자만 퍼센트로 받고 범위 밖 값은 버린다
 * (0~1 비율로 오는 경우 실제보다 적게 쓴 것으로 보일 수 있다 — 보고서 §6, 라이브 확인 필요).
 */

/** 사용량 조회에 쓰는 인자(실제 실행은 이 파서를 부르는 쪽 몫이다. 이 모듈은 프로세스를 띄우지 않는다). */
export const GROK_USAGE_ARGS: readonly string[] = ['usage', '--json'];

export type GrokUsageUnavailableReason = 'not-authenticated' | 'empty-output' | 'nonzero-exit' | 'invalid-json' | 'unknown-structure';

export interface GrokUsageWindow {
  /** 창 이름(필드에서 찾은 값 또는 상위 키 이름). 모르면 null. */
  readonly label: string | null;
  readonly usedPercent: number;
  readonly remainingPct: number;
  /** 초기화 시각(ISO). 모르거나 읽을 수 없으면 null. */
  readonly resetsAt: string | null;
}

export interface GrokUsageSnapshot {
  readonly available: boolean;
  /** `available`이 false일 때만 사유. 사용자에게 보일 문장이 아니라 코드다(원문 출력은 담지 않는다). */
  readonly reason: GrokUsageUnavailableReason | null;
  readonly windows: readonly GrokUsageWindow[];
  /** 일부 창을 읽지 못했다는 표시(`partialFailure: true`)가 있었는가. */
  readonly partialFailure: boolean;
}

export interface GrokUsageInput {
  readonly stdout?: string | null;
  readonly stderr?: string | null;
  /** 프로세스 종료 코드. 신호로 끝났거나 모르면 null/undefined(= 실패로 본다). */
  readonly exitCode?: number | null;
}

const AUTH_PATTERN = /not authenticated|not logged in|log ?in required|login required|auth(?:entication)? required|sign ?in|invalid or expired|no credentials|unauthori[sz]ed/i;
const MAX_DEPTH = 8;
const MAX_NODES = 5_000;
const MAX_WINDOWS = 16;
const MAX_INPUT_CHARS = 2 * 1024 * 1024;
const LABEL_KEYS = ['window', 'name', 'label', 'period', 'id', 'type', 'kind'] as const;

function unavailable(reason: GrokUsageUnavailableReason): GrokUsageSnapshot {
  return { available: false, reason, windows: [], partialFailure: false };
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_INPUT_CHARS) : '';
}

function toIso(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : null; // 초·밀리초 epoch만 인정(그보다 작은 수는 시각이 아니다)
    return ms === null ? null : new Date(ms).toISOString();
  }
  return null;
}

function labelOf(entry: Record<string, unknown>, key: string | null): string | null {
  for (const name of LABEL_KEYS) {
    const value = entry[name];
    if (typeof value === 'string' && value.trim() !== '' && value.length <= 80) return value.trim();
  }
  return key !== null && key.length <= 80 && !/^\d+$/.test(key) ? key : null;
}

/** 중첩 JSON에서 한도 창을 모은다(구조를 가정하지 않는다). 순환·거대 입력에도 상한이 있다. */
function collect(root: unknown): { windows: GrokUsageWindow[]; partialFailure: boolean; authError: boolean } {
  const windows: GrokUsageWindow[] = [];
  let partialFailure = false;
  let authError = false;
  let nodes = 0;
  const walk = (value: unknown, key: string | null, depth: number) => {
    if (depth > MAX_DEPTH || nodes > MAX_NODES || value === null || typeof value !== 'object') return;
    nodes += 1;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, key, depth + 1);
      return;
    }
    const entry = value as Record<string, unknown>;
    if (entry['partialFailure'] === true) partialFailure = true;
    for (const errorKey of ['error', 'message']) {
      const text = entry[errorKey];
      if (typeof text === 'string' && AUTH_PATTERN.test(text.slice(0, 500))) authError = true;
    }
    const used = entry['usedPercent'];
    if (typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100 && windows.length < MAX_WINDOWS) {
      windows.push({ label: labelOf(entry, key), usedPercent: used, remainingPct: Math.max(0, Math.min(100, 100 - used)), resetsAt: toIso(entry['resetsAt']) });
    }
    for (const [childKey, child] of Object.entries(entry)) walk(child, childKey, depth + 1);
  };
  walk(root, null, 0);
  return { windows, partialFailure, authError };
}

/**
 * `grok usage --json` 결과(stdout·stderr·종료 코드)를 한도 스냅샷으로 바꾼다. 어떤 입력에도 던지지 않는다.
 * 종료 코드 비-0·빈 출력·미인증 문구·손상 JSON·알 수 없는 구조는 모두 `available: false` + 사유 코드.
 */
export function parseGrokUsageOutput(input: GrokUsageInput): GrokUsageSnapshot {
  try {
    const stdout = asText(input.stdout);
    const stderr = asText(input.stderr);
    const authLike = AUTH_PATTERN.test(`${stdout.slice(0, 2_000)}\n${stderr.slice(0, 2_000)}`);
    if (input.exitCode !== 0) return unavailable(authLike ? 'not-authenticated' : 'nonzero-exit');
    if (stdout.trim() === '') return unavailable(authLike ? 'not-authenticated' : 'empty-output');
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return unavailable(authLike ? 'not-authenticated' : 'invalid-json');
    }
    const { windows, partialFailure, authError } = collect(parsed);
    if (windows.length === 0) return unavailable(authError || authLike ? 'not-authenticated' : 'unknown-structure');
    return { available: true, reason: null, windows, partialFailure };
  } catch {
    return unavailable('unknown-structure');
  }
}
