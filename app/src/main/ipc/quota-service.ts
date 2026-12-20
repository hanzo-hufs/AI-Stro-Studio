import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CliId, SubscriptionCliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, GlobalAppSettings, IpcInvokeMap, QuotaWindowPayload } from '../../../contracts/ipc-channels';
import type { FailoverQuotaSnapshots } from '../failover/candidate-ranker';
import type { AllCliQuotasResult, LiveQuotaUpdate } from '../protocol/quota-probe';
import { writeFileAtomically } from '../projects/atomic-file';
import type { PushFn } from './app-services';

type Result = IpcInvokeMap['quota:probe']['response'];
type Thresholds = Pick<GlobalAppSettings, 'quotaTiredMaxPct' | 'quotaOverheatedMaxPct'>;
/** 구독형 4종만(QUOTA_STATE.json·5시간/주간 막대). 딥시크(종량제)는 별도 `deepseek` 필드로만 보내고 프로젝트 파일에는 남기지 않는다(TASK-138 불변). */
const CLI_IDS = ['claude', 'codex', 'agy', 'copilot'] as const satisfies readonly SubscriptionCliId[];
const CACHE_MS = 60_000;
const WINDOW_KEYS = ['fiveHour', 'weekly'] as const;
type WindowKey = typeof WINDOW_KEYS[number];
const WINDOW_LABEL = { fiveHour: '5h', weekly: 'weekly' } as const;
const WINDOW_DURATION_MS = { fiveHour: 5 * 60 * 60_000, weekly: 7 * 24 * 60 * 60_000 } as const;

interface LiveQuotaWindow {
  readonly remainingPct: number | undefined;
  readonly resetsAt: string | null;
  readonly observedAt: number;
  readonly expiresAt: number;
}

function unknownSnapshot(cli: CliId, detectedAt: string): CliQuotaPayload {
  return {
    cli, detectedAt, installed: false, loggedIn: null, detectedPlan: null, rawPlanLabel: null,
    fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  };
}

function windowsKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

async function writeProjectQuota(root: string, result: Result): Promise<void> {
  const directory = path.join(root, '_ai_hub', '00_plan');
  const expected = path.join(await realpath(root), '_ai_hub', '00_plan');
  const resolved = await realpath(directory).catch(() => null);
  if (resolved === null || windowsKey(resolved) !== windowsKey(expected) || !(await stat(resolved)).isDirectory()) return;
  const window = (value: QuotaWindowPayload | null) =>
    value === null ? null : { remainingPct: value.remainingPct, resetsAt: value.resetsAt };
  const snapshots = Object.fromEntries(CLI_IDS.map(cli => {
    const entry = result.snapshots[cli];
    return [cli, { condition: entry.condition, fiveHour: window(entry.fiveHour), weekly: window(entry.weekly) }];
  }));
  await writeFileAtomically(path.join(resolved, 'QUOTA_STATE.json'), JSON.stringify({ updatedAt: result.probedAt, snapshots }, null, 2) + '\n');
}

/** DEC-55: 0토큰 백그라운드 한도 갱신 주기(초). */
export const QUOTA_POLL = { defaultSec: 180, minSec: 60, maxSec: 900 } as const;
/** DEC-55: 턴 종료·한도 오류 신호 후 재감지까지 기다리는 시간. */
export const QUOTA_SIGNAL_DEBOUNCE_MS = 15_000;
/** DEC-55: 방전 AI의 resetsAt 이후 정밀 재감지 여유 시간. */
export const QUOTA_RECOVERY_MARGIN_MS = 15_000;

/** 백그라운드 타이머가 앱 종료·테스트 종료를 붙잡지 않게 한다. */
function unrefTimer(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

export function clampPollIntervalSec(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return QUOTA_POLL.defaultSec;
  return Math.min(QUOTA_POLL.maxSec, Math.max(QUOTA_POLL.minSec, Math.round(value)));
}

/** 방전 AI 중 가장 먼저 복구될 시각(ms). 소진된 창이 여러 개면 모두 풀려야 하므로 그중 늦은 쪽을 쓴다. */
export function earliestRecoveryAt(snapshots: Readonly<Record<SubscriptionCliId, CliQuotaPayload>>, at: number): number | null {
  let earliest: number | null = null;
  for (const cli of CLI_IDS) {
    const entry = snapshots[cli];
    if (entry.condition !== 'exhausted') continue;
    let latest: number | null = null;
    for (const key of WINDOW_KEYS) {
      const window = entry[key];
      if (window === null || window.remainingPct > 0) continue;
      const reset = Date.parse(window.resetsAt ?? '');
      if (!Number.isFinite(reset)) { latest = null; break; }
      latest = Math.max(latest ?? reset, reset);
    }
    if (latest === null || latest <= at) continue;
    earliest = Math.min(earliest ?? latest, latest);
  }
  return earliest;
}

export function createQuotaService(deps: {
  probe: () => Promise<AllCliQuotasResult>;
  settings: () => Promise<Thresholds>;
  push: PushFn;
  onWriteError: (error: unknown) => void;
  now?: () => number;
  /** DEC-55: 주기(초). 매 주기마다 다시 읽어 설정 변경을 반영한다. */
  pollIntervalSec?: () => Promise<number | undefined>;
  /** DEC-55: QUOTA_STATE.json을 함께 갱신할 열린 프로젝트 루트(활성 + 백그라운드 감시 중). */
  projectRoots?: () => readonly string[];
  /** DEC-55 · DEC-56: 스냅샷이 갱신될 때마다(복구 감지 → 자동 원대복귀 트리거). */
  onUpdated?: (snapshots: FailoverQuotaSnapshots) => void;
  onProbeError?: (error: unknown) => void;
}) {
  const now = deps.now ?? Date.now;
  let cache: { result: AllCliQuotasResult; at: number } | undefined;
  let pending: Promise<NonNullable<typeof cache>> | undefined;
  const live: Record<SubscriptionCliId, Partial<Record<WindowKey, LiveQuotaWindow>>> = { claude: {}, codex: {}, agy: {}, copilot: {} };
  let writes: Promise<void> = Promise.resolve();
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let signalTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryAt: number | undefined;
  let started = false;
  let disposed = false;

  function liveWindow(cli: SubscriptionCliId, key: WindowKey, at: number): LiveQuotaWindow | undefined {
    const window = live[cli][key];
    if (window && window.expiresAt <= at) {
      delete live[cli][key];
      return undefined;
    }
    return window;
  }

  async function publish(at: number, projectRoot: string | undefined): Promise<Result> {
    const { quotaTiredMaxPct, quotaOverheatedMaxPct } = await deps.settings();
    const current = now();
    const detectedAt = new Date(at).toISOString();
    let updatedAt = Math.max(at, cache?.at ?? at);
    const snapshots: Record<SubscriptionCliId, CliQuotaPayload> = {
      claude: cache?.result.claude ?? unknownSnapshot('claude', detectedAt),
      codex: cache?.result.codex ?? unknownSnapshot('codex', detectedAt),
      agy: cache?.result.agy ?? unknownSnapshot('agy', detectedAt),
      copilot: cache?.result.copilot ?? unknownSnapshot('copilot', detectedAt),
    };
    for (const cli of CLI_IDS) {
      const entry = snapshots[cli];
      let liveAt: number | undefined;
      const windows = { fiveHour: entry.fiveHour, weekly: entry.weekly };
      for (const key of WINDOW_KEYS) {
        const observed = liveWindow(cli, key, current);
        if (observed?.remainingPct === undefined) continue;
        liveAt = Math.max(liveAt ?? observed.observedAt, observed.observedAt);
        windows[key] = {
          windowLabel: entry[key]?.windowLabel ?? WINDOW_LABEL[key], remainingPct: observed.remainingPct,
          usedPct: 100 - observed.remainingPct, resetsAt: observed.resetsAt,
        };
      }
      if (liveAt !== undefined) updatedAt = Math.max(updatedAt, liveAt);
      const pct = Math.min(windows.fiveHour?.remainingPct ?? 101, windows.weekly?.remainingPct ?? 101);
      const condition = pct <= 0 ? 'exhausted'
        : pct <= quotaOverheatedMaxPct ? 'overheated'
        : pct <= quotaTiredMaxPct ? 'tired' : windows.fiveHour || windows.weekly ? 'fresh' : entry.condition;
      // 공급자 오류 문자열은 계정 식별자를 포함할 수 있으므로 성공/실패 상태만 전달한다.
      snapshots[cli] = {
        ...entry,
        ...windows,
        condition,
        detectedAt: liveAt === undefined ? entry.detectedAt : new Date(liveAt).toISOString(),
        installed: entry.installed || liveAt !== undefined,
        source: liveAt === undefined ? entry.source : 'cli-live',
        rawPlanLabel: entry.detectedPlan,
        error: entry.error === null ? null : 'CLI 한도를 감지하지 못했습니다.',
      };
    }
    // TASK-138: 5번째 AI 딥시크는 4종 `snapshots`에 키를 더하지 않고 선택 필드로만 싣는다(공급자 오류 문장은 이미 고정 문장이라 그대로).
    const deepseek = cache?.result.deepseek;
    // TASK-156: 6번째 AI Grok도 4종 `snapshots`에 키를 더하지 않고 선택 필드 `grok?`로만 싣는다(`QUOTA_STATE.json`은 4종 그대로).
    const grok = cache?.result.grok;
    const result = { snapshots, probedAt: new Date(updatedAt).toISOString(), ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) };
    deps.push('quota:state', { snapshots, updatedAt: result.probedAt, ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) });
    // 활성 프로젝트와 백그라운드 감시 중인 프로젝트의 QUOTA_STATE.json을 모두 맞춘다(같은 폴더는 한 번만).
    const roots = new Map<string, string>();
    for (const root of [...(projectRoot === undefined ? [] : [projectRoot]), ...(deps.projectRoots?.() ?? [])]) roots.set(windowsKey(path.resolve(root)), root);
    for (const root of roots.values()) {
      writes = writes.then(() => writeProjectQuota(root, result)).catch(deps.onWriteError);
    }
    if (roots.size > 0) await writes;
    scheduleRecovery(snapshots, current);
    try {
      deps.onUpdated?.({ ...snapshots, ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) });
    } catch (error) {
      deps.onProbeError?.(error);
    }
    return result;
  }

  /** 방전 AI가 있으면 가장 이른 resetsAt + 15초에 1회 정밀 재감지를 예약한다(같은 시각이면 다시 걸지 않음). */
  function scheduleRecovery(snapshots: Readonly<Record<SubscriptionCliId, CliQuotaPayload>>, at: number): void {
    if (disposed) return;
    const reset = earliestRecoveryAt(snapshots, at);
    if (reset === null) return;
    const target = reset + QUOTA_RECOVERY_MARGIN_MS;
    if (recoveryTimer !== undefined && recoveryAt !== undefined && recoveryAt <= target) return;
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
    recoveryAt = target;
    recoveryTimer = unrefTimer(setTimeout(() => {
      recoveryTimer = undefined;
      recoveryAt = undefined;
      void refresh();
    }, Math.max(0, target - now())));
  }

  /** 강제 재감지(single-flight: 이미 감지 중이면 그 결과에 합류). 실패는 알리기만 하고 던지지 않는다. */
  async function refresh(): Promise<void> {
    if (disposed) return;
    try {
      await read(true, undefined);
    } catch (error) {
      deps.onProbeError?.(error);
    }
  }

  function schedulePoll(): void {
    if (disposed) return;
    void (deps.pollIntervalSec?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((sec) => {
      if (disposed) return;
      pollTimer = unrefTimer(setTimeout(() => {
        pollTimer = undefined;
        void refresh().finally(schedulePoll);
      }, clampPollIntervalSec(sec) * 1000));
    });
  }

  /** DEC-55 ①: 주기적 0토큰 백그라운드 감지를 시작한다(중복 시작은 무시). */
  function start(): void {
    if (started || disposed) return;
    started = true;
    schedulePoll();
  }

  /** DEC-55 ②: turn.completed · turn.error(quota) 신호 — 15초 디바운스 후 1회 재감지. */
  function signal(): void {
    if (disposed) return;
    if (signalTimer !== undefined) clearTimeout(signalTimer);
    signalTimer = unrefTimer(setTimeout(() => {
      signalTimer = undefined;
      void refresh();
    }, QUOTA_SIGNAL_DEBOUNCE_MS));
  }

  /** 모든 타이머를 해제한다(앱 종료). 이후 요청은 무시한다. */
  function dispose(): void {
    disposed = true;
    for (const timer of [pollTimer, signalTimer, recoveryTimer]) if (timer !== undefined) clearTimeout(timer);
    pollTimer = signalTimer = recoveryTimer = undefined;
    recoveryAt = undefined;
  }

  async function read(force: boolean, projectRoot: string | undefined): Promise<Result> {
    if (!pending && (force || !cache || now() - cache.at >= CACHE_MS)) {
      pending = deps.probe().then(result => cache = { result, at: now() }).finally(() => { pending = undefined; });
    }
    const detected = await (pending ?? cache);
    if (!detected) throw new Error('한도 감지 결과가 없습니다.');
    return publish(detected.at, projectRoot);
  }

  async function recordLiveQuota(cli: CliId, update: LiveQuotaUpdate, projectRoot?: string): Promise<void> {
    if (cli === 'deepseek') return; // 딥시크 응답에는 구독 한도 정보가 없다(잔액은 `probeDeepSeekQuota`가 따로 본다).
    if (cli === 'grok') return; // Grok 한도는 `grok usage --json` 프로브(`probeGrokQuota`)가 따로 본다(TASK-156).
    const at = now();
    let changed = false;
    for (const key of WINDOW_KEYS) {
      const patch = update[key];
      if (patch === undefined) continue;
      const previous = liveWindow(cli, key, at);
      const resetMs = Date.parse(patch.resetsAt ?? '');
      if (Number.isFinite(resetMs) && resetMs <= at) continue;
      const hasReset = Number.isFinite(resetMs);
      const pct = patch.remainingPct;
      const hasPct = pct !== undefined && Number.isFinite(pct) && pct >= 0 && pct <= 100;
      if (!hasPct && !hasReset) continue;
      const remainingPct = hasPct ? pct : previous?.remainingPct;
      const resetsAt = hasReset ? new Date(resetMs).toISOString() : previous?.resetsAt ?? null;
      // Supply a lifetime when the CLI reports utilization without a reset timestamp.
      live[cli][key] = {
        remainingPct, resetsAt, observedAt: at,
        expiresAt: resetsAt === null ? at + WINDOW_DURATION_MS[key] : Date.parse(resetsAt),
      };
      changed = true;
    }
    if (changed) await publish(at, projectRoot);
  }

  return { read, recordLiveQuota, start, signal, refresh, dispose };
}
