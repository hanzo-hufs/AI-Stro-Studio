/**
 * TASK-178 REQ-2(DEC-107 · DEC-260 · Q-25 · Q-32): 조직 개편 상태 머신 · 스냅샷 · 동결 엔진(`projects/restructure.ts`).
 * 상태 전이(idle → scheduled/running → completed/failed), 거부(불가역 확인 누락·Head 0명·중복 호출·부서명 중복·없는 제안), 취소, 예약 후 자동 실행,
 * 스냅샷 기록(최근 20건·경로 탈출 방지·역할 필드만), 동결 중 보류·해제 콜백, 종료 가드를 검증한다. 실제 파일(임시 폴더)과 모의 `execute`를 쓴다.
 */
import { deferred } from '../../fixtures/deferred';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRoleSpec, ProjectSummary, RestructureStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import {
  RESTRUCTURE_DRIFT_MESSAGE,
  RESTRUCTURE_HISTORY_MAX,
  createRestructureService,
  readRestructureHistory,
  restructureHistoryPath,
  rolesDrifted,
  safeHistoryId,
  shouldBlockQuit,
  type RestructureDeps,
  type RestructureJob,
} from '../../../src/main/projects/restructure';

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const eng: ProjectRoleSpec = { rank: 'Body', dept: '코어 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium', scope: '메인', group: '개발' };
const ui: ProjectRoleSpec = { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'claude-sonnet', effort: 'high' };
const api: ProjectRoleSpec = { rank: 'Body', dept: 'API 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const AFTER = [head, ui, api];
const SECRET = 'sk-abcdefghijklmnop1234';

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-restructure-engine-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

function project(roles: readonly ProjectRoleSpec[] = [head, eng], id = 'proj-1'): ProjectSummary {
  return {
    id, name: 'Example', initials: 'EX', dirPath: path.join(scratch, 'workspace'), kitVersion: '1.0.0', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles, hasHub: true, hasGit: false, lastOpenedAt: '2026-12-18T00:00:00.000Z',
  };
}

const proposal = (over: Partial<RoleProposalPayload> = {}): RoleProposalPayload => ({
  proposalId: 'p-split', proposedBy: 'head', reason: '분리', role: ui, status: 'pending', createdAt: '2026-12-18T00:00:00+09:00',
  kind: 'split', afterRoles: AFTER, ...over,
});

interface Harness {
  readonly service: ReturnType<typeof createRestructureService>;
  readonly pushed: RestructureStatePayload[];
  readonly executed: RestructureJob[];
  readonly execute: ReturnType<typeof vi.fn>;
  readonly thaw: ReturnType<typeof vi.fn>;
  readonly onError: ReturnType<typeof vi.fn>;
  readonly executionStarted: Promise<void>;
  state: { busy: boolean; current: ProjectSummary | null; proposals: readonly RoleProposalPayload[]; gate: Promise<void> | null };
}

function harness(over: Partial<RestructureDeps> = {}): Harness {
  const pushed: RestructureStatePayload[] = [];
  const executed: RestructureJob[] = [];
  const execution = deferred<void>();
  const state = { busy: false, current: project() as ProjectSummary | null, proposals: [proposal()] as readonly RoleProposalPayload[], gate: null as Promise<void> | null };
  const execute = vi.fn(async (job: RestructureJob) => {
    executed.push(job);
    execution.resolve();
    if (state.gate !== null) await state.gate;
    return { ok: true, project: project(job.roles), error: null };
  });
  const thaw = vi.fn();
  const onError = vi.fn();
  let tick = 0;
  const service = createRestructureService({
    userDataDir: path.join(scratch, 'userData'),
    findProject: async (id) => (state.current !== null && state.current.id === id ? state.current : null),
    readProposals: async () => state.proposals,
    hasBusySession: () => state.busy,
    execute,
    push: (payload) => { pushed.push(payload); },
    now: () => new Date(Date.UTC(2026, 11, 18, 0, 0, tick++)),
    onThaw: thaw,
    onError,
    ...over,
  });
  return { service, pushed, executed, execute, thaw, onError, executionStarted: execution.promise, state };
}

const phases = (h: Harness) => h.pushed.map((state) => state.phase);

async function waitForExecution(h: Harness, apply: ReturnType<Harness['service']['apply']>): Promise<void> {
  await Promise.race([h.executionStarted, apply.then(result => { throw new Error(result.error ?? '개편 적용 단계에 진입하지 않았습니다.'); })]);
}

describe('즉시 실행(apply-now): idle → running(동결) → completed', () => {
  it('실행 중에는 frozen: true, 끝나면 frozen: false로 completed를 푸시하고 역할을 바꾼 프로젝트를 돌려준다', async () => {
    const h = harness();
    let release: () => void = () => undefined;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    const running = h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    try {
      await waitForExecution(h, running);
      expect(h.service.isAnyFrozen()).toBe(true);
      expect(h.service.getState('proj-1')).toMatchObject({ phase: 'running', frozen: true, step: { current: 2, total: 3, label: '새 역할 구성 적용' } });
    } finally {
      release();
      await running;
    }
    const result = await running;
    expect(result.ok, result.error ?? '').toBe(true);
    expect(result.state).toMatchObject({ phase: 'completed', frozen: false, error: null });
    expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', 'API 개발팀']);
    expect(phases(h)).toEqual(['running', 'running', 'completed']);
    expect(h.pushed.filter((state) => state.phase === 'running').every((state) => state.frozen)).toBe(true);
    expect(h.pushed.at(-1)?.frozen).toBe(false);
    expect(h.service.isFrozen('proj-1')).toBe(false);
    expect(h.service.isAnyFrozen()).toBe(false);
    expect(h.thaw).toHaveBeenCalledWith('proj-1');
  });

  it('실행에는 검증을 통과한 개편 후 역할과 정리된 피드백을 넘긴다', async () => {
    const h = harness();
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true, feedback: '  의견\u0000  ' });
    expect(h.executed).toEqual([{ projectId: 'proj-1', roles: AFTER, feedback: '의견' }]);
  });

  it('제안 ID가 있으면 그 제안의 afterRoles로 실행하고 job에 제안 ID를 싣는다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true });
    expect(result.ok, result.error ?? '').toBe(true);
    expect(h.executed[0]).toMatchObject({ projectId: 'proj-1', proposalId: 'p-split', roles: AFTER });
    expect(result.state.proposalId).toBe('p-split');
  });

  it('제안과 roles가 함께 오면 roles(사용자 수정본)가 우선한다', async () => {
    const h = harness();
    const edited = [head, { ...ui, dept: '화면팀' }];
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', roles: edited, irreversibleAck: true });
    expect(h.executed[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '화면팀']);
  });

  it('실행 직전에 직전 역할 구성을 스냅샷으로 기록한다(실행보다 먼저)', async () => {
    const order: string[] = [];
    const h = harness({ execute: async (job) => { order.push(`execute:${(await readRestructureHistory(path.join(scratch, 'userData'), 'proj-1')).length}`); return { ok: true, project: project(job.roles), error: null }; } });
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(order).toEqual(['execute:1']); // 실행 시점에 이미 기록 1건
    const history = await readRestructureHistory(path.join(scratch, 'userData'), 'proj-1');
    expect(history).toHaveLength(1);
    expect(history[0]?.roles).toEqual([head, eng]);
    expect(history[0]?.proposalId).toBeNull();
  });
});

describe('거부 케이스: 아무것도 바뀌지 않는다', () => {
  it.each([
    ['irreversibleAck 누락', {}],
    ['irreversibleAck false', { irreversibleAck: false }],
  ])('%s → 거부(실행·스냅샷·푸시 없음)', async (_name, ack) => {
    const h = harness();
    for (const action of ['apply-now', 'schedule'] as const) {
      const result = await h.service.apply({ projectId: 'proj-1', action, roles: AFTER, ...ack });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('불가역');
      expect(result.state.phase).toBe('idle');
      expect(result.state.error).toBe(result.error);
    }
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.pushed).toEqual([]);
    expect(await readRestructureHistory(path.join(scratch, 'userData'), 'proj-1')).toEqual([]);
  });

  it('Head가 0명이거나 2명이면 거부한다', async () => {
    const h = harness();
    for (const roles of [[ui, api], [head, { ...head, dept: '지휘실2' }, ui]]) {
      const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles, irreversibleAck: true });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('Head');
    }
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('역할이 0개이거나 31개이면 거부한다', async () => {
    const h = harness();
    const many = [head, ...Array.from({ length: 30 }, (_, i) => ({ ...ui, dept: `팀${i}` }))];
    for (const roles of [[], many]) {
      expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles, irreversibleAck: true })).ok).toBe(false);
    }
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('부서명이 (대소문자·공백 무시) 겹치면 거부한다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: [head, ui, { ...api, dept: ' ui 개발팀 ' }], irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('중복');
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('딥시크·Grok Head처럼 스키마가 막는 구성도 거부한다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: [{ ...head, cli: 'grok' }, ui], irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('역할도 제안도 없으면 거부한다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('역할 구성');
  });

  it('없는 프로젝트·없거나 이미 처리된 제안·단건 신설 제안은 거부한다', async () => {
    const h = harness();
    expect((await h.service.apply({ projectId: 'ghost', action: 'apply-now', roles: AFTER, irreversibleAck: true })).error).toContain('프로젝트');
    h.state.proposals = [proposal({ status: 'accepted' })];
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true })).error).toContain('제안');
    h.state.proposals = [proposal({ kind: 'create', afterRoles: undefined })];
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true })).error).toContain('신설');
    h.state.proposals = [proposal({ afterRoles: undefined })];
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true })).ok).toBe(false);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('알 수 없는 동작은 거부한다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'explode' as never, irreversibleAck: true });
    expect(result.ok).toBe(false);
  });
});

describe('TASK-185 감사 HIGH-1: 제안 당시 구성(beforeRoles) 드리프트 거부', () => {
  const DRIFT = '제안 이후 부서 구성이 변경되었습니다. 최신 조직도를 기준으로 개편안을 다시 생성해 주세요.';
  const withBefore = (beforeRoles: readonly ProjectRoleSpec[]) => proposal({ beforeRoles });

  it('rolesDrifted: beforeRoles가 없거나 비어 있으면 비교하지 않고, rank·dept·cli·model·effort·scope·group 중 하나라도 다르면 true다', () => {
    expect(RESTRUCTURE_DRIFT_MESSAGE).toBe(DRIFT);
    expect(rolesDrifted(undefined, [head, eng])).toBe(false);
    expect(rolesDrifted([], [head, eng])).toBe(false);
    expect(rolesDrifted([head, eng], [head, eng])).toBe(false);
    expect(rolesDrifted([head, eng], [head, { ...eng, extra: 'x' } as ProjectRoleSpec])).toBe(false); // 역할 필드만 본다
    for (const changed of [{ rank: 'Head' }, { dept: '다른 팀' }, { cli: 'claude' }, { model: 'other' }, { effort: 'low' }, { scope: '바뀜' }, { group: '바뀜' }] as const) {
      expect(rolesDrifted([head, eng], [head, { ...eng, ...changed } as ProjectRoleSpec]), JSON.stringify(changed)).toBe(true);
    }
    expect(rolesDrifted([head, eng], [head])).toBe(true); // 개수가 다름
    expect(rolesDrifted([head, eng], [eng, head])).toBe(true); // 순서가 다름(role-N 슬롯)
    expect(rolesDrifted([head, { ...eng, scope: undefined }], [head, { ...eng, scope: undefined }])).toBe(false);
  });

  it('apply-now: 현재 구성이 제안의 beforeRoles와 다르면 한국어 오류로 거부하고 실행·스냅샷·푸시가 없다', async () => {
    const h = harness();
    h.state.proposals = [withBefore([head, { ...eng, dept: '옛 이름 팀' }])];
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.error).toBe(DRIFT);
    expect(result.state).toMatchObject({ phase: 'idle', frozen: false, error: DRIFT });
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.pushed).toEqual([]);
    expect(await readRestructureHistory(path.join(scratch, 'userData'), 'proj-1')).toEqual([]);
  });

  it('schedule도 같은 이유로 거부한다(예약이 생기지 않는다)', async () => {
    const h = harness();
    h.state.busy = true;
    h.state.proposals = [withBefore([head])];
    const result = await h.service.apply({ projectId: 'proj-1', action: 'schedule', proposalId: 'p-split', irreversibleAck: true });
    expect(result.error).toBe(DRIFT);
    expect(h.service.hasScheduled('proj-1')).toBe(false);
    expect(h.service.getState('proj-1').phase).toBe('idle');
  });

  it('구성이 같으면 정상 실행하고 job에 beforeRoles를 싣는다 / 비어 있는 beforeRoles는 싣지 않는다', async () => {
    const h = harness();
    h.state.proposals = [withBefore([head, eng])];
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true })).ok).toBe(true);
    expect(h.executed[0]?.beforeRoles).toEqual([head, eng]);
    const h2 = harness();
    h2.state.proposals = [withBefore([])];
    expect((await h2.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true })).ok).toBe(true);
    expect(h2.executed[0]).not.toHaveProperty('beforeRoles');
  });

  it('roles(사용자 수정본)와 함께 와도 제안의 beforeRoles 드리프트는 거부한다(수정본이 옛 구성을 덮어쓰는 것을 막는다)', async () => {
    const h = harness();
    h.state.proposals = [withBefore([head, { ...eng, model: 'old-model' }])];
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', roles: AFTER, irreversibleAck: true });
    expect(result.error).toBe(DRIFT);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('제안 없이 roles만 보내는 호출은 영향이 없다(기존 동작)', async () => {
    const h = harness();
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true })).ok).toBe(true);
  });

  it('예약해 두는 사이 구성이 바뀌면 예약 실행은 하지 않고 failed(한국어 오류)로 끝난다 — 역할은 그대로, 동결도 없다', async () => {
    const h = harness();
    h.state.busy = true;
    h.state.proposals = [withBefore([head, eng])];
    const scheduled = await h.service.apply({ projectId: 'proj-1', action: 'schedule', proposalId: 'p-split', irreversibleAck: true });
    expect(scheduled.state.phase).toBe('scheduled');
    h.state.current = project([head, eng, ui]); // 예약 중에 사용자가 부서를 추가
    h.state.busy = false;
    await h.service.onProjectIdle('proj-1');
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.service.getState('proj-1')).toMatchObject({ phase: 'failed', frozen: false, error: DRIFT });
    expect(h.service.isAnyFrozen()).toBe(false);
    expect(h.service.hasScheduled('proj-1')).toBe(false);
  });
});

describe('동결 중 중복 호출', () => {
  it('실행 중에 apply-now·schedule·cancel이 다시 오면 모두 거부하고 실행은 한 번뿐이다', async () => {
    const h = harness();
    let release: () => void = () => undefined;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    const first = h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    await waitForExecution(h, first);
    expect(h.service.isFrozen('proj-1')).toBe(true);
    for (const action of ['apply-now', 'schedule'] as const) {
      const again = await h.service.apply({ projectId: 'proj-1', action, roles: AFTER, irreversibleAck: true });
      expect(again.ok).toBe(false);
      expect(again.error).toContain('진행 중');
      expect(again.state.phase).toBe('running');
      expect(again.state.frozen).toBe(true);
    }
    const cancel = await h.service.apply({ projectId: 'proj-1', action: 'cancel' });
    expect(cancel.ok).toBe(false);
    expect(cancel.error).toContain('취소할 수 없습니다');
    release();
    expect((await first).ok).toBe(true);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('거의 동시에 들어온 두 호출 중 하나만 실행된다(검사 중 틈 방지)', async () => {
    const h = harness();
    const [a, b] = await Promise.all([
      h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true }),
      h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('다른 프로젝트의 개편은 서로 막지 않는다', async () => {
    const h = harness();
    let release: () => void = () => undefined;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    const first = h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    await waitForExecution(h, first);
    expect(h.service.isFrozen('proj-1')).toBe(true);
    expect(h.service.isFrozen('proj-2')).toBe(false);
    release();
    await first;
  });
});

describe('실패 복구', () => {
  it('execute가 { ok: false }를 돌려주면 failed(frozen 해제)와 오류 문구를 푸시하고 해제 콜백을 부른다', async () => {
    const h = harness({ execute: async () => ({ ok: false, project: null, error: '부서명은 중복될 수 없습니다.' }) });
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.state).toMatchObject({ phase: 'failed', frozen: false, error: '부서명은 중복될 수 없습니다.' });
    expect(result.project?.roles).toEqual([head, eng]); // 바뀌지 않은 원래 프로젝트
    expect(h.service.isAnyFrozen()).toBe(false);
    expect(h.thaw).toHaveBeenCalledWith('proj-1');
    expect(phases(h).at(-1)).toBe('failed');
    // 실패 뒤에는 다시 시도할 수 있다.
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true })).ok).toBe(false);
  });

  it('execute가 던져도 failed로 복구하고 동결을 푼다(원문 오류는 사용자에게 내지 않는다)', async () => {
    const h = harness({ execute: async () => { throw new Error(`내부 오류 ${SECRET}`); } });
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.state).toMatchObject({ phase: 'failed', frozen: false });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(h.onError).toHaveBeenCalled();
    expect(h.service.isAnyFrozen()).toBe(false);
    expect(h.thaw).toHaveBeenCalled();
  });

  it('스냅샷을 쓰지 못하면 역할을 바꾸지 않고 failed로 끝낸다', async () => {
    const blocker = path.join(scratch, 'userData-is-a-file');
    await writeFile(blocker, 'x', 'utf8');
    const h = harness({ userDataDir: blocker });
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('기록하지 못해');
    expect(result.state).toMatchObject({ phase: 'failed', frozen: false });
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.thaw).toHaveBeenCalled();
  });

  it('상태 푸시가 던져도 개편은 끝까지 간다', async () => {
    const h = harness({ push: () => { throw new Error('창이 닫힘'); } });
    const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(result.ok).toBe(true);
    expect(h.onError).toHaveBeenCalled();
  });
});

describe('예약(schedule) · 취소(cancel) · 유휴 시 자동 실행', () => {
  it('진행 중인 턴이 없으면 schedule도 즉시 실행한다', async () => {
    const h = harness();
    const result = await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    expect(result.state.phase).toBe('completed');
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('진행 중인 턴이 있으면 scheduled(동결 아님)로 기다리고 실행하지 않는다', async () => {
    const h = harness();
    h.state.busy = true;
    const result = await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    expect(result.ok).toBe(true);
    expect(result.state).toMatchObject({ phase: 'scheduled', frozen: false });
    expect(h.service.hasScheduled('proj-1')).toBe(true);
    expect(h.service.isFrozen('proj-1')).toBe(false);
    expect(h.execute).not.toHaveBeenCalled();
    expect(phases(h)).toEqual(['scheduled']);
  });

  it('턴이 끝나(onProjectIdle) 더 이상 바쁘지 않으면 자동 실행하고, 아직 바쁘면 계속 기다린다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    await h.service.onProjectIdle('proj-1');
    expect(h.execute).not.toHaveBeenCalled(); // 아직 BUSY
    h.state.busy = false;
    await h.service.onProjectIdle('proj-1');
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.service.getState('proj-1')).toMatchObject({ phase: 'completed', frozen: false });
    expect(h.service.hasScheduled('proj-1')).toBe(false);
    expect(phases(h)).toEqual(['scheduled', 'running', 'running', 'completed']);
    await h.service.onProjectIdle('proj-1'); // 다시 불러도 두 번 실행하지 않는다
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('예약된 개편이 없으면 onProjectIdle은 아무것도 하지 않는다(내부 호출로 새 개편을 만들 수 없다)', async () => {
    const h = harness();
    await h.service.onProjectIdle('proj-1');
    await h.service.onProjectIdle('nobody');
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.pushed).toEqual([]);
  });

  it('예약이 있는 채 다시 schedule하면 거부하고, apply-now는 예약을 대체해 바로 실행한다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    const dup = await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    expect(dup.ok).toBe(false);
    expect(dup.error).toContain('이미 예약');
    expect(dup.state.phase).toBe('scheduled');
    const now = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(now.state.phase).toBe('completed');
    expect(h.service.hasScheduled('proj-1')).toBe(false);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('cancel은 예약을 취소해 idle로 돌리고, 이후 턴이 끝나도 실행하지 않는다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    const cancel = await h.service.apply({ projectId: 'proj-1', action: 'cancel' });
    expect(cancel.ok).toBe(true);
    expect(cancel.state).toMatchObject({ phase: 'idle', frozen: false });
    expect(h.service.hasScheduled('proj-1')).toBe(false);
    h.state.busy = false;
    await h.service.onProjectIdle('proj-1');
    expect(h.execute).not.toHaveBeenCalled();
    expect(phases(h)).toEqual(['scheduled', 'idle']);
  });

  it('예약이 막 실행에 들어가는 사이(프로젝트를 읽는 중)에 온 cancel은 거부하고 개편은 한 번만 실행된다', async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let slowFind = false;
    const h = harness({ findProject: async (id) => { if (slowFind) await slow; return id === 'proj-1' ? project() : null; } });
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    expect(h.service.getState('proj-1').phase).toBe('scheduled');
    h.state.busy = false;
    slowFind = true;
    const idle = h.service.onProjectIdle('proj-1');
    const cancel = await h.service.apply({ projectId: 'proj-1', action: 'cancel' });
    expect(cancel.ok).toBe(false);
    expect(cancel.error).toContain('이미 시작');
    release();
    await idle;
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.service.getState('proj-1')).toMatchObject({ phase: 'completed', frozen: false }); // 취소를 거부했으니 예약은 그대로 실행된다(거짓 성공 응답 없음)
  });

  it('실행에는 스냅샷에 쓴 역할 구성(before)을 두 번째 인자로 넘긴다', async () => {
    const h = harness();
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    expect(h.execute.mock.calls[0]?.[1]).toEqual([head, eng]);
  });

  it('예약이 없을 때 cancel은 무해하다(idle, 푸시 없음)', async () => {
    const h = harness();
    const cancel = await h.service.apply({ projectId: 'proj-1', action: 'cancel' });
    expect(cancel).toMatchObject({ ok: true, state: { phase: 'idle', frozen: false } });
    expect(h.pushed).toEqual([]);
  });

  it('예약 실행 중 프로젝트가 사라졌으면 failed로 끝낸다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    h.state.busy = false;
    h.state.current = null;
    await h.service.onProjectIdle('proj-1');
    expect(h.service.getState('proj-1')).toMatchObject({ phase: 'failed', frozen: false });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('dispose는 예약과 상태를 비운다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    h.service.dispose();
    expect(h.service.hasScheduled('proj-1')).toBe(false);
    expect(h.service.getState('proj-1').phase).toBe('idle');
  });
});

describe('스냅샷 기록 (userData/restructure/<안전한 id>-history.json)', () => {
  const dataDir = () => path.join(scratch, 'userData');

  it('기록은 역할 필드만 담고(비밀·대화 원문 0바이트), 원자 쓰기로 임시 파일을 남기지 않는다', async () => {
    const h = harness();
    // 역할 객체에 잘못 섞여 들어온 추가 값도 기록에는 들어가지 않는다.
    h.state.current = project([head, { ...eng, secret: SECRET, transcript: '대화 원문' } as ProjectRoleSpec]);
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    const file = restructureHistoryPath(dataDir(), 'proj-1');
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('대화 원문');
    expect(raw).toContain('코어 개발팀');
    expect((await readdir(path.dirname(file))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const [entry] = await readRestructureHistory(dataDir(), 'proj-1');
    expect(Object.keys(entry!).sort()).toEqual(['at', 'proposalId', 'roles']);
    expect(Object.keys(entry!.roles[1]!).sort()).toEqual(['cli', 'dept', 'effort', 'group', 'model', 'rank', 'scope']);
  });

  it(`최근 ${RESTRUCTURE_HISTORY_MAX}건만 남기고 오래된 것부터 버린다`, async () => {
    const h = harness();
    for (let i = 0; i < RESTRUCTURE_HISTORY_MAX + 5; i += 1) {
      h.state.current = project([head, { ...eng, dept: `이전팀${i}` }]);
      const result = await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: [head, { ...ui, dept: `새팀${i}` }], irreversibleAck: true });
      expect(result.ok, result.error ?? '').toBe(true);
    }
    const history = await readRestructureHistory(dataDir(), 'proj-1');
    expect(history).toHaveLength(RESTRUCTURE_HISTORY_MAX);
    expect(history[0]?.roles[1]?.dept).toBe('이전팀5');
    expect(history.at(-1)?.roles[1]?.dept).toBe(`이전팀${RESTRUCTURE_HISTORY_MAX + 4}`);
  });

  it('제안으로 실행하면 기록에 제안 ID가 남는다', async () => {
    const h = harness();
    await h.service.apply({ projectId: 'proj-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true });
    expect((await readRestructureHistory(dataDir(), 'proj-1'))[0]?.proposalId).toBe('p-split');
  });

  it('recordSnapshot(제안 수락 경로용)도 같은 파일·형식으로 쌓는다', async () => {
    const h = harness();
    await h.service.recordSnapshot('proj-1', [head, eng], 'p-x');
    await h.service.recordSnapshot('proj-1', [head], null);
    const history = await readRestructureHistory(dataDir(), 'proj-1');
    expect(history.map((entry) => entry.proposalId)).toEqual(['p-x', null]);
  });

  it('위험한 projectId는 해시 파일명이 되어 폴더 밖에 쓰이지 않는다', async () => {
    const h = harness();
    const id = '../../evil';
    h.state.current = project([head, eng], id);
    await h.service.apply({ projectId: id, action: 'apply-now', roles: AFTER, irreversibleAck: true });
    const dir = path.join(dataDir(), 'restructure');
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^h-[0-9a-f]{32}-history\.json$/);
    expect(safeHistoryId('proj-1')).toBe('proj-1');
    expect(safeHistoryId(id)).toMatch(/^h-[0-9a-f]{32}$/);
    expect((await readdir(scratch)).sort()).toEqual(['userData']); // 부모 폴더에 아무것도 생기지 않았다
  });

  it('손상된 기록 파일은 빈 기록으로 보고 다음 개편이 새로 쓴다(개편은 막히지 않는다)', async () => {
    const file = restructureHistoryPath(dataDir(), 'proj-1');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{깨진 JSON', 'utf8');
    expect(await readRestructureHistory(dataDir(), 'proj-1')).toEqual([]);
    const h = harness();
    expect((await h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true })).ok).toBe(true);
    expect(await readRestructureHistory(dataDir(), 'proj-1')).toHaveLength(1);
  });
});

describe('종료 가드(before-quit)', () => {
  it('실행 중(동결)인 프로젝트가 하나라도 있으면 종료를 막고, 끝나면 풀린다', async () => {
    const h = harness();
    expect(shouldBlockQuit(h.service)).toBe(false);
    let release: () => void = () => undefined;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    const running = h.service.apply({ projectId: 'proj-1', action: 'apply-now', roles: AFTER, irreversibleAck: true });
    await waitForExecution(h, running);
    expect(shouldBlockQuit(h.service)).toBe(true);
    release();
    await running;
    expect(shouldBlockQuit(h.service)).toBe(false);
  });

  it('예약만 되어 있고 실행 중이 아니면 종료를 막지 않는다', async () => {
    const h = harness();
    h.state.busy = true;
    await h.service.apply({ projectId: 'proj-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
    expect(shouldBlockQuit(h.service)).toBe(false);
  });

  it('서비스가 없으면(null·undefined) 막지 않는다', () => {
    expect(shouldBlockQuit(null)).toBe(false);
    expect(shouldBlockQuit(undefined)).toBe(false);
  });

  it('index.ts의 before-quit가 가드를 쓰고, 막을 때는 정리 흐름(quitCleanupDone) 앞에서 반환한다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/index.ts'), 'utf8');
    const handler = source.slice(source.indexOf("app.on('before-quit'"), source.indexOf("app.on('window-all-closed'"));
    expect(handler).toContain('shouldBlockQuit(');
    expect(handler).toContain('isRestructureFrozen()');
    const guard = handler.indexOf('shouldBlockQuit(');
    const cleanup = handler.indexOf('quitCleanupDone = true');
    expect(guard).toBeGreaterThan(0);
    expect(cleanup).toBeGreaterThan(guard); // 가드가 정리 시작보다 먼저
    expect(handler.slice(guard, cleanup)).toMatch(/event\.preventDefault\(\);[\s\S]*return;/);
  });

  it('막힌 종료는 개편이 끝나면 자동으로 이어진다(창을 닫아도 창 없는 프로세스가 남지 않는다) — 감시는 한 번만 걸고 끝나면 정리한다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/index.ts'), 'utf8');
    const handler = source.slice(source.indexOf("app.on('before-quit'"), source.indexOf("app.on('window-all-closed'"));
    expect(source).toContain('let restructureQuitWatch');
    expect(handler).toContain('if (restructureQuitWatch === null)');
    expect(handler).toMatch(/setInterval\(\(\) => \{[\s\S]*?isRestructureFrozen\(\) === true\) return;[\s\S]*?clearInterval\(watch\);[\s\S]*?restructureQuitWatch = null;[\s\S]*?app\.quit\(\);/);
  });
});
