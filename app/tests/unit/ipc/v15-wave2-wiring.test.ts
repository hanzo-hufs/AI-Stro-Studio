/**
 * TASK-266 REQ-4: C-02 3.1.0 Wave 2 메인 배선 통합 시험.
 * 업데이터는 가짜 fetch/spawn만 쓰고 실제 네트워크·설치기 실행은 0건이다.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { IPC, IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type AppServicesOptions, type PushFn } from '../../../src/main/ipc/app-services';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';
import { INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';
import { overloadStatePath } from '../../../src/main/org/overload-detector';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';
import type { SpawnLike } from '../../../src/main/updater/types';
import { API_URL, ASSET_URL, fakeFetch, releaseJson, response, type Route } from '../updater/helpers';

const overloadSpies = vi.hoisted(() => ({
  observe: vi.fn(),
  recordRejection: vi.fn(),
}));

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
vi.mock('../../../src/main/org/overload-detector', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/main/org/overload-detector')>();
  return {
    ...actual,
    createOverloadDetector: (deps: Parameters<typeof actual.createOverloadDetector>[0]) => {
      const inner = actual.createOverloadDetector(deps);
      overloadSpies.observe.mockImplementation(input => inner.observe(input));
      overloadSpies.recordRejection.mockImplementation(id => inner.recordRejection(id));
      return { ...inner, observe: overloadSpies.observe, recordRejection: overloadSpies.recordRejection };
    },
  };
});

const CONTENT = [new Uint8Array(400).fill(7), new Uint8Array(400).fill(8), new Uint8Array(200).fill(9)];
const FILE = Buffer.concat(CONTENT);
const SHA = createHash('sha256').update(FILE).digest('hex');
const PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled',
};
const RICH = '팀 내부 사용자가 쓰는 웹 대시보드를 만들고 싶어. Next.js와 Supabase가 스택이고, 로그인과 푸시 알림이 핵심 기능이야.';

function denyNetwork(): never {
  throw new Error('이 시험은 실제 네트워크를 호출하지 않습니다.');
}

async function boot(extra: Partial<AppServicesOptions> = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-wave2-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => {
    throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.');
  });
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  const push = vi.fn<PushFn>();
  const hooks = { cleanupPreview: vi.fn(), quit: vi.fn() };
  const onInstallerLaunched = vi.fn();
  overloadSpies.observe.mockClear();
  overloadSpies.recordRejection.mockClear();
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push, showNotification: vi.fn(), shutdownHooks: hooks,
    getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    ...extra,
    updater: {
      currentVersion: '1.4.0',
      token: null,
      platform: 'win32',
      fetch: denyNetwork,
      spawn: () => { throw new Error('이 시험은 설치기를 실행하지 않습니다.'); },
      onInstallerLaunched,
      ...extra.updater,
    },
  });
  return {
    root, userDataDir, services, hooks, push, onInstallerLaunched, invoke: services.handlers.invoke,
    async close(disposeServices = true) {
      if (disposeServices) await services.dispose().catch(() => undefined);
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('C-02 3.26.0 187채널 허용 목록·Zod', () => {
  it('버전과 채널 수가 3.26.0 / 187이다', () => {
    expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
    expect(INVOKE_CHANNELS).toHaveLength(143);
    expect(SEND_CHANNELS).toHaveLength(7);
    expect(EVENT_CHANNELS).toHaveLength(37);
    expect(ALL_CHANNELS).toHaveLength(187);
  });

  it('신규 9채널 스키마가 계약과 같고 추가 키를 거부한다', () => {
    expect(INVOKE_SCHEMAS['app:update-state'].safeParse({}).success).toBe(true);
    expect(INVOKE_SCHEMAS['app:update-check'].safeParse({ extra: 1 }).success).toBe(false);
    expect(INVOKE_SCHEMAS['setup-session:recommend'].safeParse({}).success).toBe(true);
    expect(INVOKE_SCHEMAS['setup-session:state'].safeParse({ projectId: 'p1' }).success).toBe(true);
    const start = INVOKE_SCHEMAS['setup-session:action'].safeParse({ projectId: 'p1', action: { type: 'start', topic: '주제' } });
    expect(start.success).toBe(true);
    expect(INVOKE_SCHEMAS['setup-session:action'].safeParse({ projectId: 'p1', action: { type: 'apply', extra: true } }).success).toBe(false);
    expect(INVOKE_SCHEMAS['setup-session:action'].safeParse({ projectId: 'p1', action: { type: 'nope' } }).success).toBe(false);
    expect(INVOKE_SCHEMAS['project:create'].safeParse({ setupModel: { cli: 'claude', model: 'Sonnet', effort: 'high' } }).success).toBe(true);
  });
});

describe('app:update-* 배선', () => {
  it('기본 실행은 스케줄러를 켜지 않고 idle 상태만 돌려준다', async () => {
    const t = await boot();
    try {
      expect(await t.invoke['app:update-state']({})).toMatchObject({
        state: { status: 'idle', currentVersion: '1.4.0', checksumVerified: false },
      });
    } finally { await t.close(); }
  });

  it('enableBackground면 즉시 확인을 돌리고, 꺼져 있으면 fetch를 부르지 않는다', async () => {
    const idle = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${SHA}`, size: FILE.length })) });
    const background = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${SHA}`, size: FILE.length })) });
    const off = await boot({ updater: { fetch: idle.fetch } });
    try {
      expect(idle.calls).toHaveLength(0);
    } finally { await off.close(); }
    const on = await boot({ updater: { enableBackground: true, fetch: background.fetch } });
    try {
      await vi.waitFor(() => expect(background.calls.some(call => call.url === API_URL)).toBe(true));
    } finally { await on.close(); }
  });

  it('check→download→install 순서로 runSafeShutdown 뒤 onInstallerLaunched만 종료한다', async () => {
    const assetRoute: Route = () => response(200, CONTENT, { 'content-length': String(FILE.length) });
    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${SHA}`, size: FILE.length })),
      [ASSET_URL]: assetRoute,
    });
    const spawn = vi.fn<SpawnLike>(() => ({ unref: vi.fn() }));
    const t = await boot({ updater: { fetch, spawn } });
    try {
      const checked = await t.invoke['app:update-check']({});
      expect(checked.state).toMatchObject({ status: 'available', latestVersion: '1.5.0', checksumProvided: true });
      const downloaded = await t.invoke['app:update-download']({});
      expect(downloaded.state).toMatchObject({ status: 'downloaded', checksumVerified: true });
      const installed = await t.invoke['app:update-install']({});
      expect(installed.ok).toBe(true);
      expect(t.hooks.quit).not.toHaveBeenCalled();
      expect(t.hooks.cleanupPreview).toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(t.onInstallerLaunched).toHaveBeenCalledTimes(1);
      expect(t.hooks.cleanupPreview.mock.invocationCallOrder[0]).toBeLessThan(spawn.mock.invocationCallOrder[0]!);
      expect(spawn.mock.invocationCallOrder[0]).toBeLessThan(t.onInstallerLaunched.mock.invocationCallOrder[0]!);
      expect(t.push.mock.calls.some(([channel]) => channel === IPC.appUpdateChanged)).toBe(true);
    } finally { await t.close(false); }
  }, 20_000);
});

describe('hub:work-tree discussions · inspect/create setupPending', () => {
  it('등록된 프로젝트의 작업 트리에 discussions를 실어 돌려준다', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'tree-project');
      await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
      await writeFile(path.join(dirPath, '_ai_hub', '00_plan', 'STATUS.md'), [
        '| 작업 ID | 담당 AI | 제목 | 상태 |',
        '| --- | --- | --- | --- |',
        '| TASK-001 | copilot | 작업 트리 IPC | 발행됨 |',
      ].join('\n'));
      await writeFile(path.join(dirPath, '_ai_hub', '00_plan', 'DECISION_LOG.md'), [
        '| ID | 결정 항목 | 확정 내용 | 이유 |',
        '| :--- | :--- | :--- | :--- |',
        '| `DEC-410` | **`1.4.0` 슬롯 통합** | 구현 | 이유 |',
      ].join('\n'));
      const project = {
        id: 'tree-1', name: 'tree', initials: 'TR', dirPath, kitVersion: 'v1', orgPreset: 'A',
        plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
        roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'demo', effort: 'high' }],
        hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
      };
      await writeFile(path.join(t.userDataDir, 'projects.json'), JSON.stringify([project]));
      const tree = await t.invoke['hub:work-tree']({ projectId: 'tree-1' });
      expect(tree).toMatchObject({ ok: true, nodes: [{ id: 'TASK-001' }] });
      expect(tree.discussions?.groups.some(group => group.version === '1.4.0')).toBe(true);
    } finally { await t.close(); }
  });

  it('inspect-dir은 needsSetup을 주고, 빈 역할 open 생성은 setupPending이다', async () => {
    const t = await boot();
    try {
      const empty = path.join(t.root, 'empty-open');
      await mkdir(empty);
      const inspected = await t.invoke['project:inspect-dir']({ dirPath: empty });
      expect(inspected.needsSetup).toBe(true);
      const created = await t.invoke['project:create']({
        mode: 'open', name: '대기', dirPath: empty, kitVersion: '1.0.0', initGit: false,
        topic: '', orgPreset: 'A', plans: PLANS, roles: [],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      expect(created.project).toMatchObject({ setupPending: true, roles: [] });
    } finally { await t.close(); }
  });
});

describe('setup-session 왕복', () => {
  it('recommend·state·start→confirm-plan→ack-notice→apply 후 setupPending false와 greeting을 돌려준다', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'setup-open');
      await mkdir(dirPath);
      const created = await t.invoke['project:create']({
        mode: 'open', name: 'MySaaS', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '', orgPreset: 'A', plans: PLANS, roles: [],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const projectId = created.project!.id;
      const recommended = await t.invoke['setup-session:recommend']({ plans: PLANS });
      expect(recommended.primary === null || typeof recommended.primary.model === 'string').toBe(true);
      expect(Array.isArray(recommended.candidates)).toBe(true);

      const started = await t.invoke['setup-session:action']({ projectId, action: { type: 'start', topic: RICH } });
      expect(started.ok).toBe(true);
      let state = started.state;
      if (state?.phase === 'interviewing') {
        const answered = await t.invoke['setup-session:action']({ projectId, action: { type: 'answer', text: RICH } });
        expect(answered.ok).toBe(true);
        state = answered.state;
      }
      expect(state?.phase).toBe('plan-review');
      const confirmed = await t.invoke['setup-session:action']({ projectId, action: { type: 'confirm-plan' } });
      expect(confirmed.ok).toBe(true);
      expect(confirmed.state?.phase).toBe('org-design');
      const ack = await t.invoke['setup-session:action']({ projectId, action: { type: 'ack-notice' } });
      expect(ack.ok).toBe(true);
      const applied = await t.invoke['setup-session:action']({ projectId, action: { type: 'apply', transcript: '사용자: 대시보드' } });
      expect(applied.ok, applied.reason ?? '').toBe(true);
      expect(applied.greeting).toEqual(expect.any(String));
      expect(applied.greeting!.length).toBeGreaterThan(0);
      expect(applied.project?.setupPending).toBe(false);
      expect(applied.project?.roles.some(role => role.rank === 'Head')).toBe(true);
      expect((await t.invoke['setup-session:state']({ projectId })).state?.phase).toBe('completed');
      expect(t.push.mock.calls.some(([channel]) => channel === IPC.setupSessionChanged)).toBe(true);
    } finally { await t.close(); }
  }, 15_000);
});

describe('overload-detector 배선', () => {
  it('프로젝트를 열면 onSnapshot이 observe를 부르고, reject는 14일 쿨다운을 기록한다', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'overload-project');
      await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
      await writeFile(path.join(dirPath, '_ai_hub', '00_plan', 'STATUS.md'), '| 작업 ID |\n');
      const created = await t.invoke['project:create']({
        mode: 'open', name: '과부하', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '주제', orgPreset: 'A', plans: PLANS,
        roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      await vi.waitFor(() => expect(overloadSpies.observe).toHaveBeenCalled());
      expect(overloadSpies.observe.mock.calls[0]?.[0]).toMatchObject({ projectId: created.project!.id });

      await t.invoke['project:role-proposal-decide']({
        projectId: created.project!.id, proposalId: 'missing', decision: 'reject',
      });
      expect(overloadSpies.recordRejection).toHaveBeenCalledWith(created.project!.id);
      const saved = JSON.parse(await readFile(overloadStatePath(t.userDataDir, created.project!.id), 'utf8')) as { lastRejectedAt: number | null };
      expect(typeof saved.lastRejectedAt).toBe('number');
    } finally { await t.close(); }
  });
});
