/**
 * TASK-106 REQ-3: AI별 요금제 변경 이력(`userData/plan-history.json`).
 * 전역 설정(`fallbackPlans`·`planOverrides`)은 현재 값만 갖고 있어 이력이 없다. 이 모듈이 "직전 기록과 달라졌을 때만" 한 줄씩 더한다.
 * - 첫 관찰(이력 없음)은 `from: null`인 기준 기록 한 줄씩. 알 수 없음(null)은 기록하지 않는다(null→null, 라벨이 있다가 일시적으로 null이 되는 경우 포함).
 * - 최근 200건만 남기고, 손상된 파일은 `.bak`로 보존한 뒤 빈 이력으로 시작한다. 쓰기는 원자적이고 호출은 직렬화된다.
 * - 원문 라벨(CLI가 알려 주는 문자열)은 안전한 글자만 남기고 40자로 자른다(계정 식별자 같은 값을 싣지 않는다).
 */
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';

export type PlanCli = 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
export type PlanSource = 'override' | 'fallback' | 'detected';
export const PLAN_HISTORY_LIMIT = 200;
export const PLAN_CLIS: readonly PlanCli[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];
const SOURCES: readonly PlanSource[] = ['override', 'fallback', 'detected'];

export interface PlanObservation {
  readonly cli: PlanCli;
  /** 유효 요금제(수동 보정 > CLI 감지 > 폴백). 알 수 없으면 null. */
  readonly plan: string | null;
  readonly source: PlanSource;
  /** CLI가 알린 원문 라벨(`rawPlanLabel`). 없으면 null. */
  readonly rawLabel: string | null;
}

export interface PlanHistoryEntry {
  readonly at: string;
  readonly cli: PlanCli;
  readonly from: string | null;
  readonly to: string | null;
  readonly source: PlanSource;
  readonly rawLabel: string | null;
}

export interface PlanHistoryOptions {
  readonly file: string;
  readonly now?: () => number;
  readonly onError?: (scope: string, error: unknown) => void;
}

const SAFE_PLAN = /^[A-Za-z0-9_.-]{1,30}$/;

export function sanitizePlan(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : SAFE_PLAN.test(trimmed) ? trimmed : 'other';
}

/** 토큰·키·비밀번호처럼 보이는 값(알려진 접두·낱말, 20자 이상 이어진 영숫자). 요금제 라벨(`Claude Max`·`copilot_pro_plus`·`risk-pro`)에는 나오지 않는다. */
const SENSITIVE_LABEL = /(?:\bsk-|ghp_|gho_|ghs_|github_pat|xox[abp]-|bearer|token|secret|password|passwd|api[_-]?key|credential)|[A-Za-z0-9]{20,}/i;
/** 라벨에 허용하는 글자 밖의 모든 글자(제로폭·제어·방향 문자 포함). 지운 뒤에 이어 붙은 글자까지 민감 여부를 본다(`tok​en` → `token`). */
const OUTSIDE_LABEL_CHARS = /[^A-Za-z0-9 ._+()-]/g;
/** 경로·URL·이메일·드라이브 표기: 글자만 지워 조각을 남기지 않고 라벨을 통째로 싣지 않는다. */
const PATH_OR_ADDRESS = /[/\\:@]/;

/** 토큰·키·비밀번호처럼 보이는 문자열인가(진단 파일에 싣는 모든 외부 문자열 — 요금제 라벨·이유 코드 — 에 같은 기준을 쓴다). 허용 글자만 남긴 형태도 함께 본다. */
export const looksSensitive = (value: string): boolean => SENSITIVE_LABEL.test(value) || SENSITIVE_LABEL.test(value.normalize('NFC').replace(OUTSIDE_LABEL_CHARS, ''));

/**
 * 요금제 라벨에 나올 수 있는 낱말(소문자). 라벨은 이 낱말과 숫자(`5x`·`20`)로만 이루어져야 싣는다:
 * 조직·계정 이름(`Copilot Business (AcmeCorp)`)이나 구분자로 쪼갠 토큰·지시문이 파일로 새지 않게 한다. 목록에 없는 새 요금제 이름은 라벨만 null이 되고 `plan` 값은 그대로 남는다.
 */
const LABEL_WORDS: ReadonlySet<string> = new Set([
  'claude', 'anthropic', 'chatgpt', 'gpt', 'openai', 'codex', 'gemini', 'google', 'ai', 'copilot', 'github', 'one', 'workspace',
  'deepseek', 'grok', 'xai', 'supergrok', 'pay', 'as', 'you', 'go',
  'free', 'pro', 'plus', 'max', 'team', 'teams', 'business', 'enterprise', 'student', 'individual', 'personal', 'ultra', 'premium', 'standard', 'basic', 'edu', 'education', 'plan', 'subscription',
]);
const LABEL_NUMBER = /^\d{1,3}x?$/;

/** 유효 요금제: 수동 보정 > CLI 감지 > 폴백. `orgDiagnostics.plans`와 같은 식. */
export function resolveObservedPlan(
  override: string | undefined | null,
  detected: string | null,
  fallback: string | null,
): { readonly plan: string | null; readonly source: PlanSource } {
  const plan = override ?? detected ?? fallback ?? null;
  const source: PlanSource = override ? 'override' : detected ? 'detected' : 'fallback';
  return { plan, source };
}

/** CLI가 알린 원문 요금제 라벨을 싣기 전에 정화한다. 경로·이메일·토큰처럼 보이거나 알려진 요금제 낱말·숫자 밖의 조각이 있으면 null, 아니면 허용 글자만 남겨 40자로 자른다. */
export function sanitizeRawLabel(value: string | null): string | null {
  if (value === null || PATH_OR_ADDRESS.test(value) || looksSensitive(value)) return null;
  const label = value.normalize('NFC').replace(OUTSIDE_LABEL_CHARS, '').replace(/\s+/g, ' ').trim();
  const pieces = label.split(/[\s_.+()-]+/).filter((piece) => piece !== '');
  if (pieces.length === 0 || pieces.length > 12 || !pieces.every((piece) => LABEL_WORDS.has(piece.toLowerCase()) || LABEL_NUMBER.test(piece))) return null;
  return label.slice(0, 40).trim();
}

/** 파일에서 읽은 항목을 허용 필드로 다시 만든다(추가 키·긴 값·비밀 라벨을 걸러낸다). 모양이 틀리면 null. */
function reviveEntry(value: unknown): PlanHistoryEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Record<string, unknown>;
  const atMs = typeof entry['at'] === 'string' ? Date.parse(entry['at']) : Number.NaN;
  const { from, to, rawLabel } = entry;
  if (!Number.isFinite(atMs) || !PLAN_CLIS.includes(entry['cli'] as PlanCli) || !SOURCES.includes(entry['source'] as PlanSource)
    || (from !== null && typeof from !== 'string') || (to !== null && typeof to !== 'string') || (rawLabel !== null && typeof rawLabel !== 'string')) return null;
  return {
    at: new Date(atMs).toISOString(), cli: entry['cli'] as PlanCli, from: sanitizePlan(from), to: sanitizePlan(to),
    source: entry['source'] as PlanSource, rawLabel: sanitizeRawLabel(rawLabel),
  };
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function createPlanHistory(options: PlanHistoryOptions) {
  const now = options.now ?? Date.now;
  let queue: Promise<unknown> = Promise.resolve();
  let cache: PlanHistoryEntry[] | null = null;

  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.catch(() => undefined).then(run);
    queue = next;
    return next;
  }

  async function load(): Promise<PlanHistoryEntry[]> {
    if (cache !== null) return cache;
    let raw: string;
    try {
      // 크기를 먼저 본다(조작된 거대한 파일을 통째로 읽지 않는다). 상한 초과는 손상으로 취급한다.
      const size = (await stat(options.file)).size;
      if (size > MAX_FILE_BYTES) throw Object.assign(new Error('요금제 이력 파일이 너무 큽니다.'), { code: 'TOO_LARGE' });
      raw = await readFile(options.file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') { cache = []; return cache; }
      // 일시적인 읽기 오류(백신 잠금·EBUSY 등)로 이력을 비우지 않는다: 캐시하지 않고 던져, 읽을 수 있게 되면 이어서 쓴다.
      if (code !== 'TOO_LARGE') throw error;
      options.onError?.('org.plan-history.corrupt', error);
      await rename(options.file, `${options.file}.bak`).catch(() => undefined);
      cache = [];
      return cache;
    }
    try {
      const parsed = JSON.parse(raw) as { schemaVersion?: unknown; entries?: unknown };
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) throw new Error('알 수 없는 요금제 이력 모양');
      // 모양이 틀린 항목만 건너뛴다(파일 전체를 버리지 않는다).
      cache = parsed.entries.flatMap((value) => { const entry = reviveEntry(value); return entry === null ? [] : [entry]; }).slice(-PLAN_HISTORY_LIMIT);
    } catch (error) {
      // 손상: 원본은 `.bak`로 보존하고 빈 이력으로 다시 시작한다.
      options.onError?.('org.plan-history.corrupt', error);
      await rename(options.file, `${options.file}.bak`).catch(() => undefined);
      cache = [];
    }
    return cache;
  }

  async function save(entries: readonly PlanHistoryEntry[]): Promise<void> {
    await mkdir(path.dirname(options.file), { recursive: true });
    await writeFileAtomically(options.file, `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`);
  }

  return {
    /** 관찰한 요금제를 직전 기록과 비교해 달라진 AI마다 한 줄 더한다. 하나라도 더했으면 true. */
    observe(observations: readonly PlanObservation[]): Promise<boolean> {
      return serialized(async () => {
        const entries = await load();
        const last = new Map<PlanCli, { plan: string | null; label: string | null }>();
        for (const entry of entries) {
          const prior = last.get(entry.cli);
          last.set(entry.cli, { plan: entry.to, label: entry.rawLabel ?? prior?.label ?? null });
        }
        const added: PlanHistoryEntry[] = [];
        const at = new Date(now()).toISOString();
        for (const observation of observations) {
          if (!PLAN_CLIS.includes(observation.cli)) continue;
          const plan = sanitizePlan(observation.plan);
          const label = sanitizeRawLabel(observation.rawLabel);
          const prior = last.get(observation.cli);
          if (prior === undefined) {
            if (plan === null && label === null) continue;
            added.push({ at, cli: observation.cli, from: null, to: plan, source: observation.source, rawLabel: label });
            continue;
          }
          // 알 수 없음(null)은 변화가 아니다: 요금제 null·라벨 null은 직전 값을 그대로 둔다.
          const planChanged = plan !== null && plan !== prior.plan;
          const labelChanged = label !== null && label !== prior.label;
          if (!planChanged && !labelChanged) continue;
          added.push({ at, cli: observation.cli, from: prior.plan, to: plan ?? prior.plan, source: observation.source, rawLabel: label ?? prior.label });
        }
        if (added.length === 0) return false;
        const next = [...entries, ...added].slice(-PLAN_HISTORY_LIMIT);
        await save(next);
        cache = next;
        return true;
      });
    },

    /** 최근 `count`건(오래된 것부터). */
    recent(count: number): Promise<PlanHistoryEntry[]> {
      return serialized(async () => (count <= 0 ? [] : (await load()).slice(-count)));
    },
  };
}
