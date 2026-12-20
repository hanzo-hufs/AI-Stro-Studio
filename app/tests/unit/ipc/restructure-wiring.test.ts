/**
 * TASK-178 REQ-2·3(DEC-107 · DEC-260): `app-services.ts`의 조직 개편 배선.
 * - 실제 `createAppServices`로 `project:restructure-apply` 핸들러를 호출해 실행·거부·상태 푸시·스냅샷 파일을 확인한다(CLI 프로세스·워처는 모의).
 * - 구조 규칙: 개편 진입점은 사용자 클릭 핸들러 하나뿐(C-02 보안 규칙 2), 동결 중 자동 배정 보류·해제 재시도, 종료 가드, `cachedInputTokens` 배선.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi, describe } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ProjectRoleSpec, ProjectSummary, RestructureStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';
import { readRestructureHistory } from '../../../src/main/projects/restructure';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const eng: ProjectRoleSpec = { rank: 'Body', dept: '코어 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const ui: ProjectRoleSpec = { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'claude-sonnet', effort: 'high', scope: '렌더러', group: '개발' };
const api: ProjectRoleSpec = { rank: 'Body', dept: 'API 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium', scope: '메인', group: '개발' };
const AFTER = [head, ui, api];

async function setup() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-restructure-wiring-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({ close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined }));
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => { throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.'); });
  const dirPath = path.join(root, 'project-1');
  await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
  const project: ProjectSummary = {
    id: 'project-1', name: 'project-1', initials: '1', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles: [head, eng], hasHub: true, hasGit: false, lastOpenedAt: '2026-12-18T00:00:00.000Z',
  };
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
  const push = vi.fn<PushFn>();
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push, showNotification: vi.fn(),
    getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  const states = () => push.mock.calls.flatMap(([channel, payload]) => channel === 'project:restructure-state' ? [payload as RestructureStatePayload] : []);
  return {
    root, dirPath, userDataDir, push, services, states, invoke: services.handlers.invoke,
    async close() { await services.dispose(); home.mockRestore(); await rm(root, { recursive: true, force: true }); },
  };
}

describe('project:restructure-apply 핸들러(실제 서비스 배선)', () => {
  it('apply-now: 역할이 바뀌고(scope·group 보존), 상태가 running(동결) → completed(해제)로 푸시되며, 직전 구성이 스냅샷으로 남는다', async () => {
    const t = await setup();
    try {
      const result = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'apply-now', roles: AFTER, irreversibleAck: true, feedback: '확인했습니다' });
      expect(result.ok, result.error ?? '').toBe(true);
      expect(result.state).toMatchObject({ phase: 'completed', frozen: false });
      expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', 'API 개발팀']);
      expect(result.project?.roles[1]).toMatchObject({ scope: '렌더러', group: '개발' });
      const stored = JSON.parse(await readFile(path.join(t.userDataDir, 'projects.json'), 'utf8')) as ProjectSummary[];
      expect(stored[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', 'API 개발팀']);
      const pushed = t.states();
      expect(pushed.map((state) => state.phase)).toEqual(['running', 'running', 'completed']);
      expect(pushed.filter((state) => state.phase === 'running').every((state) => state.frozen)).toBe(true);
      expect(pushed.at(-1)?.frozen).toBe(false);
      const history = await readRestructureHistory(t.userDataDir, 'project-1');
      expect(history).toHaveLength(1);
      expect(history[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀']);
      expect(t.services.isRestructureFrozen()).toBe(false);
    } finally { await t.close(); }
  });

  it('불가역 확인이 없으면 거부하고 역할·스냅샷·푸시가 모두 그대로다', async () => {
    const t = await setup();
    try {
      for (const action of ['apply-now', 'schedule'] as const) {
        const result = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action, roles: AFTER });
        expect(result.ok).toBe(false);
        expect(result.error).toContain('불가역');
      }
      const stored = JSON.parse(await readFile(path.join(t.userDataDir, 'projects.json'), 'utf8')) as ProjectSummary[];
      expect(stored[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀']);
      expect(t.states()).toEqual([]);
      expect(await readRestructureHistory(t.userDataDir, 'project-1')).toEqual([]);
    } finally { await t.close(); }
  });

  it('Head가 없는 구성·없는 프로젝트는 거부한다', async () => {
    const t = await setup();
    try {
      expect((await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'apply-now', roles: [ui, api], irreversibleAck: true })).ok).toBe(false);
      expect((await t.invoke['project:restructure-apply']({ projectId: 'ghost', action: 'apply-now', roles: AFTER, irreversibleAck: true })).ok).toBe(false);
      expect(t.states()).toEqual([]);
    } finally { await t.close(); }
  });

  it('개편 제안(proposalId)으로 실행하면 제안이 accepted로 기록되고 afterRoles가 적용된다', async () => {
    const t = await setup();
    try {
      const proposal: RoleProposalPayload = {
        proposalId: 'p-split', proposedBy: 'head', reason: '분리', role: ui, status: 'pending', createdAt: '2026-12-18T09:00:00+09:00',
        kind: 'split', title: '개발팀 분리', beforeRoles: [head, eng], afterRoles: AFTER,
      };
      const file = path.join(t.dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
      await writeFile(file, JSON.stringify([proposal], null, 2), 'utf8');
      const result = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'apply-now', proposalId: 'p-split', irreversibleAck: true, feedback: '진행해 주세요' });
      expect(result.ok, result.error ?? '').toBe(true);
      expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', 'API 개발팀']);
      const saved = JSON.parse(await readFile(file, 'utf8')) as RoleProposalPayload[];
      expect(saved[0]).toMatchObject({ status: 'accepted', feedback: '진행해 주세요' });
      expect((await readRestructureHistory(t.userDataDir, 'project-1')).map((entry) => entry.proposalId)).toEqual(['p-split']); // 스냅샷은 한 번만
    } finally { await t.close(); }
  });

  it('TASK-185 HIGH-1: 제안 이후 부서 구성이 바뀌었으면(beforeRoles ≠ 현재 roles) 덮어쓰지 않고 한국어 오류로 거부한다', async () => {
    const t = await setup();
    try {
      const proposal: RoleProposalPayload = {
        proposalId: 'p-stale', proposedBy: 'head', reason: '분리', role: ui, status: 'pending', createdAt: '2026-12-18T09:00:00+09:00',
        kind: 'split', beforeRoles: [head, { ...eng, dept: '옛 개발팀' }], afterRoles: AFTER,
      };
      const file = path.join(t.dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
      await writeFile(file, JSON.stringify([proposal], null, 2), 'utf8');
      const result = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'apply-now', proposalId: 'p-stale', irreversibleAck: true });
      expect(result.ok).toBe(false);
      expect(result.error).toBe('제안 이후 부서 구성이 변경되었습니다. 최신 조직도를 기준으로 개편안을 다시 생성해 주세요.');
      const stored = JSON.parse(await readFile(path.join(t.userDataDir, 'projects.json'), 'utf8')) as ProjectSummary[];
      expect(stored[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀']); // 역할은 그대로
      expect((JSON.parse(await readFile(file, 'utf8')) as RoleProposalPayload[])[0]?.status).toBe('pending'); // 제안도 pending 그대로
      expect(await readRestructureHistory(t.userDataDir, 'project-1')).toEqual([]);
      expect(t.states()).toEqual([]);
    } finally { await t.close(); }
  });

  it('TASK-185 HIGH-1: 제안 수락 경로(project:role-proposal-decide)로도 낡은 beforeRoles 개편 제안은 덮어쓰지 않고 거부한다(제안은 pending 그대로)', async () => {
    const t = await setup();
    try {
      const proposal: RoleProposalPayload = {
        proposalId: 'p-stale2', proposedBy: 'head', reason: '분리', role: ui, status: 'pending', createdAt: '2026-12-18T09:00:00+09:00',
        kind: 'split', beforeRoles: [head], afterRoles: AFTER,
      };
      const file = path.join(t.dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
      await writeFile(file, JSON.stringify([proposal], null, 2), 'utf8');
      const result = await t.invoke['project:role-proposal-decide']({ projectId: 'project-1', proposalId: 'p-stale2', decision: 'accept', irreversibleAck: true });
      expect(result.ok).toBe(false);
      expect(result.error).toBe('제안 이후 부서 구성이 변경되었습니다. 최신 조직도를 기준으로 개편안을 다시 생성해 주세요.');
      expect(result.proposals[0]).toMatchObject({ proposalId: 'p-stale2', status: 'pending' });
      const stored = JSON.parse(await readFile(path.join(t.userDataDir, 'projects.json'), 'utf8')) as ProjectSummary[];
      expect(stored[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀']);
      expect(await readRestructureHistory(t.userDataDir, 'project-1')).toEqual([]);
      // 같은 제안이라도 거절은 막지 않는다.
      const rejected = await t.invoke['project:role-proposal-decide']({ projectId: 'project-1', proposalId: 'p-stale2', decision: 'reject' });
      expect(rejected.ok, rejected.error ?? '').toBe(true);
    } finally { await t.close(); }
  });

  it('제안 수락 경로(project:role-proposal-decide)로 개편 제안을 받을 때도 불가역 확인을 요구하고, 수락하면 스냅샷을 남긴다', async () => {
    const t = await setup();
    try {
      const proposal: RoleProposalPayload = {
        proposalId: 'p-split', proposedBy: 'head', reason: '분리', role: ui, status: 'pending', createdAt: '2026-12-18T09:00:00+09:00', kind: 'split', afterRoles: AFTER,
      };
      await writeFile(path.join(t.dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json'), JSON.stringify([proposal]), 'utf8');
      const denied = await t.invoke['project:role-proposal-decide']({ projectId: 'project-1', proposalId: 'p-split', decision: 'accept' });
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('불가역');
      expect(await readRestructureHistory(t.userDataDir, 'project-1')).toEqual([]);
      const accepted = await t.invoke['project:role-proposal-decide']({ projectId: 'project-1', proposalId: 'p-split', decision: 'accept', irreversibleAck: true });
      expect(accepted.ok, accepted.error ?? '').toBe(true);
      expect(accepted.project?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', 'API 개발팀']);
      expect((await readRestructureHistory(t.userDataDir, 'project-1'))[0]?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀']);
    } finally { await t.close(); }
  });

  it('예약할 때 진행 중인 턴이 없으면 즉시 실행되고, cancel은 예약이 없어도 무해하다', async () => {
    const t = await setup();
    try {
      const cancel = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'cancel' });
      expect(cancel).toMatchObject({ ok: true, state: { phase: 'idle', frozen: false } });
      const scheduled = await t.invoke['project:restructure-apply']({ projectId: 'project-1', action: 'schedule', roles: AFTER, irreversibleAck: true });
      expect(scheduled.ok, scheduled.error ?? '').toBe(true);
      expect(scheduled.state.phase).toBe('completed');
    } finally { await t.close(); }
  });
});

describe('IPC 입력 검증(스키마)', () => {
  const schema = INVOKE_SCHEMAS['project:restructure-apply'];

  it('올바른 요청은 통과하고, 모르는 필드·잘못된 동작·Head 2명·제어 문자 피드백은 거부한다', () => {
    expect(schema.safeParse({ projectId: 'p', action: 'schedule', roles: AFTER, irreversibleAck: true, feedback: '의견' }).success).toBe(true);
    expect(schema.safeParse({ projectId: 'p', action: 'cancel' }).success).toBe(true);
    expect(schema.safeParse({ projectId: 'p', action: 'apply-now', extra: 1 }).success).toBe(false);
    expect(schema.safeParse({ projectId: 'p', action: 'run' }).success).toBe(false);
    expect(schema.safeParse({ projectId: 'p', action: 'apply-now', roles: [head, { ...head, dept: '지휘실2' }] }).success).toBe(false);
    expect(schema.safeParse({ projectId: 'p', action: 'apply-now', feedback: 'a\u0000b' }).success).toBe(false);
    expect(schema.safeParse({ projectId: 'p', action: 'apply-now', feedback: 'x'.repeat(1_001) }).success).toBe(false);
  });
});

// ── 구조 규칙 ──────────────────────────────────────────────────────────────
const MAIN = path.resolve(__dirname, '../../../src/main');
const services = readFileSync(path.join(MAIN, 'ipc', 'app-services.ts'), 'utf8');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('구조 규칙(C-02 보안 규칙 2 · Q-32 · cachedInputTokens)', () => {
  it('조직 개편 실행(`restructure.apply(`)은 `project:restructure-apply` 핸들러에서만 부른다 — 메인 내부 체이닝·자동 배정은 부르지 않는다', () => {
    const callers = sourceFiles(MAIN).filter((file) => /\brestructure\.apply\(/.test(readFileSync(file, 'utf8')));
    expect(callers.map((file) => path.relative(MAIN, file).replaceAll('\\', '/'))).toEqual(['ipc/app-services.ts']);
    const lines = services.split('\n').filter((line) => /\brestructure\.apply\(/.test(line));
    expect(lines).toHaveLength(1);
    expect(services).toMatch(/'project:restructure-apply':[\s\S]{0,1200}\brestructure\.apply\(request\)/);
    // 서비스 객체의 apply는 다른 모듈(chain-bridge·auto-dispatch·dispatch-queue)이 가져다 쓸 수 없다.
    for (const name of ['chain-bridge.ts', 'auto-dispatch.ts', 'dispatch-queue.ts']) {
      expect(readFileSync(path.join(MAIN, 'ipc', name), 'utf8')).not.toMatch(/restructure/i);
    }
  });

  it('유휴 시 자동 실행(`onProjectIdle`)은 예약이 있을 때만 걸리고 새 개편을 만들 인자가 없다', () => {
    expect(services).toMatch(/restructure\.hasScheduled\(row\.projectId\)\) runEffect\('restructure\.idle', restructure\.onProjectIdle\(row\.projectId\)\)/);
    expect(readFileSync(path.join(MAIN, 'projects', 'restructure.ts'), 'utf8')).toMatch(/async function onProjectIdle\(projectId: string\): Promise<void>/);
  });

  it('동결 중에는 신규 Body 자동 배정을 보류하고(autoDispatchTask), 동결이 풀리면 보류분을 다시 시도한다', () => {
    const start = services.indexOf('async function autoDispatchTask(');
    const freeze = services.indexOf('restructure.isFrozen(projectId)', start);
    const read = services.indexOf('await settings.read()', start);
    expect(freeze).toBeGreaterThan(start);
    expect(read).toBeGreaterThan(freeze); // 설정을 읽거나 배정하기 전에 보류
    expect(services).toContain('heldDispatches.set(projectId');
    expect(services).toMatch(/onThaw: projectId => \{[\s\S]*?autoDispatchTask\(runtime, event\)/);
    expect(services).toContain('heldDispatches.delete(projectId)'); // 프로젝트를 닫을 때 정리
  });

  it('종료 가드: AppServices가 isRestructureFrozen을 내놓고 dispose가 서비스를 정리한다', () => {
    expect(services).toContain('isRestructureFrozen: (): boolean => restructure.isAnyFrozen()');
    expect(services).toContain('restructure.dispose();');
  });

  it('handleChatActivity의 turn.completed 기록에 cachedInputTokens를 (값이 있을 때만) 함께 전달한다', () => {
    expect(services).toContain('...(event.usage?.cachedInputTokens === undefined || event.usage.cachedInputTokens === null ? {} : { cachedInputTokens: event.usage.cachedInputTokens })');
    const start = services.indexOf("kind: 'turn.completed', taskId: null");
    expect(start).toBeGreaterThan(0);
    expect(services.slice(start, start + 600)).toContain('cachedInputTokens');
  });

  it('편집 잠금 안에서 현재 역할을 다시 읽어, 스냅샷 뒤에 바뀐 구성이 있으면 그것도 기록하고 기록에 실패하면 적용하지 않는다', () => {
    const start = services.indexOf('execute: (job, before) => serializeProjectEdit');
    expect(start).toBeGreaterThan(0);
    const body = services.slice(start, start + 4_500);
    expect(body).toContain('const current = await projects.find(job.projectId);');
    expect(body).toContain('JSON.stringify(current.roles) !== JSON.stringify(before)');
    expect(body).toContain('restructure.recordSnapshot(job.projectId, current.roles');
    expect(body.indexOf('restructure.recordSnapshot')).toBeLessThan(body.indexOf('projects.updateRoles'));
    expect(body).toMatch(/ok: false, project: current, error:/);
  });

  it('개편 제안 수락 경로도 스냅샷 훅으로 연결돼 있다(지연 참조)', () => {
    expect(services).toContain('beforeRestructure: (id, roles, proposalId) => restructure.recordSnapshot(id, roles, proposalId)');
  });
});
