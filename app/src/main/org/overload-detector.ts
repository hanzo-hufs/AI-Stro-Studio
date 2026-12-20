/**
 * TASK-259 REQ-1 (`DEC-425`): 단일 세션 반복 과부하 누적 감지기.
 * - 순수 판정(`evaluateOverload`·`shouldPropose`)과 영속 저장소(`createOverloadDetector`)를 분리한다.
 * - 3중 보수 조건(최근 7일 표본 ≥ 10 · 동일 Body 부서 서로 다른 시점 ≥ 3회 · 7일/거절 14일 쿨다운)을 모두 충족할 때만
 *   Head에게 전달할 한국어 브리프를 만든다. 조직 개편은 무거운 작업이라 일회성 몰림은 무시한다.
 * - 손상 파일은 빈 상태로 fail-safe 복구한다. 어떤 실패도 호출자에게 던지지 않는다.
 * - Head 부서는 대상에서 제외한다. `app-services.ts` 배선은 Wave 2(이 모듈은 관측·브리프만).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';
import { normalizeDeptName, type RosterRoleLike } from './activity-metrics';

export const OVERLOAD_DIR_NAME = 'org-overload';
export const OVERLOAD_SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const MIN_SAMPLE_TASKS = 10;
export const OVERLOAD_SHARE_PCT = 60;
export const OVERLOAD_BACKLOG = 3;
export const MIN_FAILOVER_SWAPS = 2;
export const MIN_REPEAT_OBSERVATIONS = 3;
export const MIN_OBSERVATION_GAP_MS = 30 * 60 * 1000;
export const SAMPLE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const PROPOSAL_COOLDOWN_MS = 7 * 24 * 60 * 60_000;
export const REJECTED_COOLDOWN_MS = 14 * 24 * 60 * 60_000;

export interface OverloadThresholds {
  readonly minSampleTasks: number;
  readonly overloadSharePct: number;
  readonly overloadBacklog: number;
  readonly minFailoverSwaps: number;
  readonly minRepeatObservations: number;
  readonly minObservationGapMs: number;
  readonly sampleWindowMs: number;
  readonly proposalCooldownMs: number;
  readonly rejectedCooldownMs: number;
}

export const DEFAULT_OVERLOAD_THRESHOLDS: OverloadThresholds = {
  minSampleTasks: MIN_SAMPLE_TASKS,
  overloadSharePct: OVERLOAD_SHARE_PCT,
  overloadBacklog: OVERLOAD_BACKLOG,
  minFailoverSwaps: MIN_FAILOVER_SWAPS,
  minRepeatObservations: MIN_REPEAT_OBSERVATIONS,
  minObservationGapMs: MIN_OBSERVATION_GAP_MS,
  sampleWindowMs: SAMPLE_WINDOW_MS,
  proposalCooldownMs: PROPOSAL_COOLDOWN_MS,
  rejectedCooldownMs: REJECTED_COOLDOWN_MS,
};

export type OverloadReason = 'share' | 'backlog' | 'failover';

export interface OverloadDeptMetrics {
  readonly dept: string;
  readonly tasksIssued: number;
  readonly sharePct: number | null;
  readonly backlog: number;
  readonly failoverSwaps: number;
}

export interface OverloadHit extends OverloadDeptMetrics {
  readonly reasons: readonly OverloadReason[];
  readonly sampleTasks: number;
}

export interface OverloadSnapshot {
  readonly at: number;
  readonly projectId: string;
  readonly sampleTasks: number;
  readonly depts: readonly OverloadDeptMetrics[];
}

export interface OverloadObservation {
  readonly at: number;
  readonly dept: string;
  readonly reasons: readonly OverloadReason[];
  readonly sharePct: number | null;
  readonly backlog: number;
  readonly failoverSwaps: number;
  readonly sampleTasks: number;
}

export interface OverloadState {
  readonly schemaVersion: number;
  readonly projectId: string;
  readonly observations: readonly OverloadObservation[];
  readonly lastProposalAt: number | null;
  readonly lastRejectedAt: number | null;
}

export type OverloadSkipReason = 'no-overload' | 'sample' | 'repeat' | 'gap' | 'cooldown' | 'rejected' | 'head';

export interface OverloadDecision {
  readonly triggered: boolean;
  readonly skipReason: OverloadSkipReason | null;
  readonly hit: OverloadHit | null;
  readonly observationCount: number;
  readonly prompt: string | null;
  readonly state: OverloadState;
}

export interface DiagnosticsWindowLike {
  readonly totals: { readonly tasksIssued: number };
  readonly depts: readonly { readonly dept: string | null; readonly tasksIssued: number }[];
  readonly waits: { readonly byRole: readonly { readonly dept: string | null; readonly stalls: number }[] };
  readonly quotaSwaps: { readonly groups: readonly { readonly cli: string; readonly rank: string; readonly count: number }[] };
}

export interface OverloadObservationInput {
  readonly at: number;
  readonly projectId: string;
  readonly roles: readonly RosterRoleLike[];
  readonly window7d: DiagnosticsWindowLike;
}

const sharePct = (part: number, total: number): number | null => (total > 0 ? Math.round((part / total) * 1000) / 10 : null);

/** 경로 탈출이 불가능한 파일 이름 조각(안전한 id는 그대로, 아니면 SHA-256 앞 32자). */
export function safeOverloadProjectId(projectId: string): string {
  return SAFE_ID.test(projectId) ? projectId : `h-${createHash('sha256').update(projectId, 'utf8').digest('hex').slice(0, 32)}`;
}

export function overloadStatePath(userDataDir: string, projectId: string): string {
  return path.join(userDataDir, OVERLOAD_DIR_NAME, `${safeOverloadProjectId(projectId)}.json`);
}

export function emptyOverloadState(projectId: string): OverloadState {
  return { schemaVersion: OVERLOAD_SCHEMA_VERSION, projectId, observations: [], lastProposalAt: null, lastRejectedAt: null };
}

function isBodyDept(dept: string, roles: readonly RosterRoleLike[]): boolean {
  const key = normalizeDeptName(dept);
  if (key === '') return false;
  if (roles.some((role) => role.rank === 'Head' && normalizeDeptName(role.dept) === key)) return false;
  return roles.some((role) => role.rank === 'Body' && normalizeDeptName(role.dept) === key);
}

function failoverSwapsForDept(
  dept: string,
  roles: readonly RosterRoleLike[],
  groups: DiagnosticsWindowLike['quotaSwaps']['groups'],
): number {
  const key = normalizeDeptName(dept);
  const clis = new Set(roles.filter((role) => role.rank === 'Body' && normalizeDeptName(role.dept) === key).map((role) => role.cli));
  let total = 0;
  for (const group of groups) {
    if (group.rank !== 'Body' || !clis.has(group.cli as RosterRoleLike['cli'])) continue;
    total += group.count;
  }
  return total;
}

function backlogForDept(dept: string, waits: DiagnosticsWindowLike['waits']['byRole']): number {
  const key = normalizeDeptName(dept);
  let stalls = 0;
  for (const row of waits) {
    if (row.dept !== null && normalizeDeptName(row.dept) === key) stalls += row.stalls;
  }
  return stalls;
}

/** 진단 7일 창 + 명단에서 과부하 스냅샷을 만든다(Head 부서 제외). */
export function toOverloadSnapshot(input: OverloadObservationInput): OverloadSnapshot {
  const sampleTasks = input.window7d.totals.tasksIssued;
  const seen = new Set<string>();
  const depts: OverloadDeptMetrics[] = [];
  const push = (dept: string, tasksIssued: number) => {
    const key = normalizeDeptName(dept);
    if (key === '' || seen.has(key) || !isBodyDept(dept, input.roles)) return;
    seen.add(key);
    depts.push({
      dept,
      tasksIssued,
      sharePct: sharePct(tasksIssued, sampleTasks),
      backlog: backlogForDept(dept, input.window7d.waits.byRole),
      failoverSwaps: failoverSwapsForDept(dept, input.roles, input.window7d.quotaSwaps.groups),
    });
  };
  for (const role of input.roles) {
    if (role.rank !== 'Body') continue;
    const issued = input.window7d.depts.find((row) => row.dept !== null && normalizeDeptName(row.dept) === normalizeDeptName(role.dept))?.tasksIssued ?? 0;
    push(role.dept, issued);
  }
  for (const row of input.window7d.depts) {
    if (row.dept !== null) push(row.dept, row.tasksIssued);
  }
  return { at: input.at, projectId: input.projectId, sampleTasks, depts };
}

function reasonsOf(metrics: OverloadDeptMetrics, thresholds: OverloadThresholds): OverloadReason[] {
  const reasons: OverloadReason[] = [];
  if (metrics.sharePct !== null && metrics.sharePct >= thresholds.overloadSharePct) reasons.push('share');
  if (metrics.backlog >= thresholds.overloadBacklog) reasons.push('backlog');
  if (metrics.failoverSwaps >= thresholds.minFailoverSwaps) reasons.push('failover');
  return reasons;
}

/** 현재 스냅샷에서 Body 과부하 부서를 고른다. 표본 부족이어도 신호는 계산한다(기록 여부는 호출 쪽이 정한다). */
export function evaluateOverload(snapshot: OverloadSnapshot, thresholds: OverloadThresholds = DEFAULT_OVERLOAD_THRESHOLDS): OverloadHit[] {
  const hits: OverloadHit[] = [];
  for (const dept of snapshot.depts) {
    const reasons = reasonsOf(dept, thresholds);
    if (reasons.length === 0) continue;
    hits.push({ ...dept, reasons, sampleTasks: snapshot.sampleTasks });
  }
  return hits;
}

export function pruneObservations(state: OverloadState, now: number, windowMs: number): OverloadState {
  const since = now - windowMs;
  return { ...state, observations: state.observations.filter((row) => row.at >= since) };
}

function countDeptObservations(state: OverloadState, dept: string): number {
  const key = normalizeDeptName(dept);
  return state.observations.filter((row) => normalizeDeptName(row.dept) === key).length;
}

function lastDeptObservationAt(state: OverloadState, dept: string): number | null {
  const key = normalizeDeptName(dept);
  let latest: number | null = null;
  for (const row of state.observations) {
    if (normalizeDeptName(row.dept) !== key) continue;
    if (latest === null || row.at > latest) latest = row.at;
  }
  return latest;
}

/** 같은 부서의 직전 관측과 최소 간격이 안 되면 중복으로 무시한다. */
export function shouldRecordObservation(state: OverloadState, dept: string, now: number, gapMs: number): boolean {
  const last = lastDeptObservationAt(state, dept);
  return last === null || now - last >= gapMs;
}

function inCooldown(state: OverloadState, now: number, thresholds: OverloadThresholds): OverloadSkipReason | null {
  if (state.lastRejectedAt !== null && now - state.lastRejectedAt < thresholds.rejectedCooldownMs) return 'rejected';
  if (state.lastProposalAt !== null && now - state.lastProposalAt < thresholds.proposalCooldownMs) return 'cooldown';
  return null;
}

export function shouldPropose(
  state: OverloadState,
  hit: OverloadHit,
  now: number,
  thresholds: OverloadThresholds = DEFAULT_OVERLOAD_THRESHOLDS,
): OverloadSkipReason | null {
  if (hit.sampleTasks < thresholds.minSampleTasks) return 'sample';
  const cooldown = inCooldown(state, now, thresholds);
  if (cooldown !== null) return cooldown;
  if (countDeptObservations(state, hit.dept) < thresholds.minRepeatObservations) return 'repeat';
  return null;
}

function pickHit(hits: readonly OverloadHit[], state: OverloadState, thresholds: OverloadThresholds): OverloadHit | null {
  const ranked = [...hits].sort((a, b) =>
    countDeptObservations(state, b.dept) - countDeptObservations(state, a.dept)
    || (b.sharePct ?? 0) - (a.sharePct ?? 0)
    || b.backlog - a.backlog
    || b.failoverSwaps - a.failoverSwaps);
  for (const hit of ranked) {
    if (countDeptObservations(state, hit.dept) >= thresholds.minRepeatObservations) return hit;
  }
  return ranked[0] ?? null;
}

function reasonLabel(reason: OverloadReason): string {
  if (reason === 'share') return '작업 편중';
  if (reason === 'backlog') return '동시 적체';
  return '한도 대행 반복';
}

/** Head가 `ROLE_PROPOSALS.json` 개편 카드를 만들 때 쓰는 한국어 브리프. */
export function formatOverloadProposalPrompt(hit: OverloadHit, observationCount: number, thresholds: OverloadThresholds = DEFAULT_OVERLOAD_THRESHOLDS): string {
  const share = hit.sharePct === null ? '해당 없음' : `${hit.sharePct}%`;
  const reasons = hit.reasons.map(reasonLabel).join(' · ') || '없음';
  return [
    '[조직 개편 검토 브리프 — DEC-425 반복 과부하]',
    '',
    '이 안내는 자동 감지 결과입니다. 조직 개편은 세션 재구성과 인수인계가 따르는 무거운 작업이므로, 충분한 누적 데이터가 모였을 때만 검토를 요청합니다. 자주 할 작업이 아닙니다.',
    '',
    '관측 요약:',
    `- 대상 부서(Body): ${hit.dept}`,
    `- 최근 7일 표본 작업: ${hit.sampleTasks}건 (최소 ${thresholds.minSampleTasks}건)`,
    `- 동일 부서 과부하 반복 관측: ${observationCount}회 (서로 다른 시점, 최소 간격 ${Math.round(thresholds.minObservationGapMs / 60_000)}분)`,
    `- 편중률: ${share} (임계 ${thresholds.overloadSharePct}%)`,
    `- 동시 적체/대기: ${hit.backlog}건 (임계 ${thresholds.overloadBacklog}건)`,
    `- 한도 대행(failover): ${hit.failoverSwaps}회 (임계 ${thresholds.minFailoverSwaps}회)`,
    `- 과부하 신호: ${reasons}`,
    '',
    '검토 포인트 (병렬 vs 토큰 대가):',
    '- 장점: 부서를 나누면 같은 종류의 작업을 병렬로 진행할 수 있습니다.',
    '- 대가: 같은 AI를 여러 세션으로 나누면 문맥·토큰이 중복되어 비용이 늘 수 있습니다.',
    '',
    '제안 생성 지침:',
    '- 기존 `_ai_hub/00_plan/ROLE_PROPOSALS.json` 형식의 RoleProposalCard로 발행하십시오 (`proposedBy: head`, `kind`: split / add-same / merge / reassign).',
    '- 제안 본문에 조직 개편이 무거운 작업임을 명시하고, 병렬 이득과 토큰 대가를 함께 적으십시오.',
    '- 사용자가 거절하면 14일, 제안만 발행하면 7일 동안 같은 취지의 재제안을 하지 않습니다.',
  ].join('\n');
}

export function applyObservation(state: OverloadState, hit: OverloadHit, now: number): OverloadState {
  const observation: OverloadObservation = {
    at: now,
    dept: hit.dept,
    reasons: hit.reasons,
    sharePct: hit.sharePct,
    backlog: hit.backlog,
    failoverSwaps: hit.failoverSwaps,
    sampleTasks: hit.sampleTasks,
  };
  return { ...state, observations: [...state.observations, observation] };
}

export function markProposed(state: OverloadState, now: number): OverloadState {
  return { ...state, lastProposalAt: now };
}

export function markRejected(state: OverloadState, now: number): OverloadState {
  return { ...state, lastRejectedAt: now };
}

function asFiniteMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function reviveObservation(value: unknown): OverloadObservation | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const at = asFiniteMs(row['at']);
  const dept = typeof row['dept'] === 'string' ? row['dept'].trim() : '';
  if (at === null || dept === '' || dept.length > 60) return null;
  const reasons = Array.isArray(row['reasons'])
    ? row['reasons'].filter((item): item is OverloadReason => item === 'share' || item === 'backlog' || item === 'failover')
    : [];
  const share = row['sharePct'];
  const sharePctValue = share === null ? null : (typeof share === 'number' && Number.isFinite(share) ? share : null);
  const backlog = typeof row['backlog'] === 'number' && Number.isFinite(row['backlog']) && row['backlog'] >= 0 ? row['backlog'] : 0;
  const failoverSwaps = typeof row['failoverSwaps'] === 'number' && Number.isFinite(row['failoverSwaps']) && row['failoverSwaps'] >= 0 ? row['failoverSwaps'] : 0;
  const sampleTasks = typeof row['sampleTasks'] === 'number' && Number.isSafeInteger(row['sampleTasks']) && row['sampleTasks'] >= 0 ? row['sampleTasks'] : 0;
  return { at, dept, reasons, sharePct: sharePctValue, backlog, failoverSwaps, sampleTasks };
}

export function reviveOverloadState(value: unknown, projectId: string): OverloadState | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row['schemaVersion'] !== OVERLOAD_SCHEMA_VERSION) return null;
  if (!Array.isArray(row['observations'])) return null;
  const observations = row['observations'].flatMap((item) => {
    const revived = reviveObservation(item);
    return revived === null ? [] : [revived];
  });
  return {
    schemaVersion: OVERLOAD_SCHEMA_VERSION,
    projectId,
    observations,
    lastProposalAt: asFiniteMs(row['lastProposalAt']),
    lastRejectedAt: asFiniteMs(row['lastRejectedAt']),
  };
}

export function decideOverload(
  state: OverloadState,
  snapshot: OverloadSnapshot,
  thresholds: OverloadThresholds = DEFAULT_OVERLOAD_THRESHOLDS,
): OverloadDecision {
  const now = snapshot.at;
  let next = pruneObservations({ ...state, projectId: snapshot.projectId }, now, thresholds.sampleWindowMs);
  const hits = evaluateOverload(snapshot, thresholds);
  if (hits.length === 0) {
    return { triggered: false, skipReason: 'no-overload', hit: null, observationCount: 0, prompt: null, state: next };
  }

  let recorded = false;
  if (snapshot.sampleTasks >= thresholds.minSampleTasks) {
    for (const hit of hits) {
      if (!shouldRecordObservation(next, hit.dept, now, thresholds.minObservationGapMs)) continue;
      next = applyObservation(next, hit, now);
      recorded = true;
    }
  }

  const candidate = pickHit(hits, next, thresholds);
  if (candidate === null) {
    return { triggered: false, skipReason: 'no-overload', hit: null, observationCount: 0, prompt: null, state: next };
  }
  if (snapshot.sampleTasks < thresholds.minSampleTasks) {
    return { triggered: false, skipReason: 'sample', hit: candidate, observationCount: countDeptObservations(next, candidate.dept), prompt: null, state: next };
  }
  if (!recorded && countDeptObservations(next, candidate.dept) < thresholds.minRepeatObservations) {
    const skip = shouldRecordObservation(next, candidate.dept, now, thresholds.minObservationGapMs) ? 'repeat' : 'gap';
    return { triggered: false, skipReason: skip, hit: candidate, observationCount: countDeptObservations(next, candidate.dept), prompt: null, state: next };
  }
  const skip = shouldPropose(next, candidate, now, thresholds);
  if (skip !== null) {
    return { triggered: false, skipReason: skip, hit: candidate, observationCount: countDeptObservations(next, candidate.dept), prompt: null, state: next };
  }
  const observationCount = countDeptObservations(next, candidate.dept);
  next = markProposed(next, now);
  return {
    triggered: true,
    skipReason: null,
    hit: candidate,
    observationCount,
    prompt: formatOverloadProposalPrompt(candidate, observationCount, thresholds),
    state: next,
  };
}

export interface OverloadDetectorDeps {
  readonly userDataDir: string;
  readonly now?: () => number;
  readonly thresholds?: Partial<OverloadThresholds>;
  readonly onError?: (scope: string, error: unknown) => void;
}

export interface OverloadDetector {
  observe(input: OverloadObservationInput | OverloadSnapshot): Promise<OverloadDecision>;
  recordRejection(projectId: string): Promise<OverloadState>;
  readState(projectId: string): Promise<OverloadState>;
}

function isSnapshot(value: OverloadObservationInput | OverloadSnapshot): value is OverloadSnapshot {
  return !('window7d' in value) && 'sampleTasks' in value && 'depts' in value;
}

export function createOverloadDetector(deps: OverloadDetectorDeps): OverloadDetector {
  const now = deps.now ?? Date.now;
  const thresholds: OverloadThresholds = { ...DEFAULT_OVERLOAD_THRESHOLDS, ...deps.thresholds };
  const onError = (scope: string, error: unknown) => { try { deps.onError?.(scope, error); } catch { /* 오류 보고가 앱 흐름을 막지 않는다 */ } };
  const queues = new Map<string, Promise<unknown>>();

  function serialized<T>(projectId: string, run: () => Promise<T>): Promise<T> {
    const previous = queues.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    queues.set(projectId, next);
    return next;
  }

  const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

  async function load(projectId: string): Promise<OverloadState> {
    const file = overloadStatePath(deps.userDataDir, projectId);
    let raw: string;
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) throw Object.assign(new Error('과부하 관측 파일이 손상되었거나 너무 큽니다.'), { code: 'TOO_LARGE' });
      raw = await readFile(file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return emptyOverloadState(projectId);
      if (typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code)) {
        onError('org.overload.locked', error);
        throw error;
      }
      onError('org.overload.corrupt', error);
      await rename(file, `${file}.bak`).catch(() => undefined);
      return emptyOverloadState(projectId);
    }
    try {
      const revived = reviveOverloadState(JSON.parse(raw), projectId);
      if (revived === null) throw new Error('알 수 없는 과부하 관측 모양');
      return revived;
    } catch (error) {
      onError('org.overload.corrupt', error);
      await rename(file, `${file}.bak`).catch(() => undefined);
      return emptyOverloadState(projectId);
    }
  }

  async function save(state: OverloadState): Promise<void> {
    const file = overloadStatePath(deps.userDataDir, state.projectId);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomically(file, `${JSON.stringify(state, null, 2)}\n`);
  }

  return {
    observe(input) {
      const snapshot = isSnapshot(input) ? input : toOverloadSnapshot(input);
      return serialized(snapshot.projectId, async () => {
        try {
          const current = await load(snapshot.projectId);
          const decision = decideOverload(current, snapshot, thresholds);
          if (JSON.stringify(decision.state) !== JSON.stringify(current)) {
            try { await save(decision.state); } catch (error) { onError('org.overload.save', error); }
          }
          return decision;
        } catch (error) {
          onError('org.overload.observe', error);
          return {
            triggered: false, skipReason: 'no-overload', hit: null, observationCount: 0, prompt: null,
            state: emptyOverloadState(snapshot.projectId),
          };
        }
      });
    },

    recordRejection(projectId) {
      return serialized(projectId, async () => {
        const current = await load(projectId);
        const next = markRejected(current, now());
        try { await save(next); } catch (error) { onError('org.overload.save', error); }
        return next;
      });
    },

    readState(projectId) {
      return serialized(projectId, () => load(projectId));
    },
  };
}
