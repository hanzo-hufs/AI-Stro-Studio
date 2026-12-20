/**
 * TASK-299 REQ-3: C-02 3.4.0 코드 블록 IPC + Set-UP 1~5단계 효율 엔진 통합 시험.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type AppServicesOptions, type PushFn } from '../../../src/main/ipc/app-services';
import {
  buildOrgForEfficiencyStage, recommendEfficiencyStage, validateCustomRoles,
} from '../../../src/main/setup-session';
import type { SetupPlanSummary } from '../../../src/main/setup-session';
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

const PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro',
};
const RICH = '팀 내부 사용자가 쓰는 웹 대시보드를 만들고 싶어. Next.js와 Supabase가 스택이고, 로그인과 푸시 알림이 핵심 기능이야.';

const abundant: PersonalPlansConfig = {
  claude: 'max',
  codex: 'pro_200',
  gemini: 'ultra_20x',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};
const tightAll: PersonalPlansConfig = {
  claude: 'pro',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'free',
  deepseek: 'disabled',
  grok: 'disabled',
};
const medium: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'disabled',
  grok: 'disabled',
};
const mixedProtect: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'disabled',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

const largeDraft: SetupPlanSummary = {
  topic: '엔터프라이즈 협업 플랫폼',
  goal: '전사 워크플로와 권한·감사·실시간 협업을 한 제품으로 묶는다',
  audience: '대기업 운영팀',
  mvpFeatures: ['SSO', '권한', '감사로그', '실시간 협업', '대시보드', '알림', '검색', '리포트'],
  stackAndConstraints: 'Next.js TypeScript React Electron Postgres AWS Android iOS',
  outOfScope: '',
};
const smallDraft: SetupPlanSummary = {
  topic: '메모',
  goal: '개인 메모',
  audience: '나',
  mvpFeatures: ['메모'],
  stackAndConstraints: '',
  outOfScope: '',
};
const midDraft: SetupPlanSummary = {
  topic: '팀 대시보드',
  goal: '팀 내부 웹 대시보드',
  audience: '팀 내부',
  mvpFeatures: ['로그인', '대시보드'],
  stackAndConstraints: 'Next.js',
  outOfScope: '',
};

function sessionsOf(roles: readonly ProjectRoleSpec[], cli: ProjectRoleSpec['cli']): number {
  return roles.filter((role) => role.cli === cli).length;
}

async function boot(extra: Partial<AppServicesOptions> = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-v16w3-')));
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
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push, showNotification: vi.fn(),
    getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    updater: { disabled: true },
    ...extra,
  });
  return {
    root, userDataDir, services, push, invoke: services.handlers.invoke, send: services.handlers.send,
    async close() {
      await services.dispose().catch(() => undefined);
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('shell:run-code-block · shell:abort-code-block', () => {
  it('정상 읽기 실행 · 하드 치명 requiresConfirm · E-STOP 거절 · 미등록 프로젝트 거절 · abort', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'code-project');
      await mkdir(dirPath);
      const created = await t.invoke['project:create']({
        mode: 'open', name: 'Code', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '주제', orgPreset: 'A', plans: PLANS,
        roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const projectId = created.project!.id;

      const ran = await t.invoke['shell:run-code-block']({
        projectId, runId: 'hello-1', language: 'powershell', code: 'Write-Output "hello-aistro"',
      });
      expect(ran).toMatchObject({ ok: true, runId: 'hello-1', exitCode: 0, aborted: false });
      if ('stdout' in ran) expect(ran.stdout).toContain('hello-aistro');

      const confirm = await t.invoke['shell:run-code-block']({
        projectId, runId: 'push-1', language: 'powershell', code: 'git push --force origin main',
      });
      expect(confirm).toMatchObject({ ok: false, runId: 'push-1', requiresConfirm: true });
      if ('hardBlockedReasons' in confirm) expect(confirm.hardBlockedReasons.length).toBeGreaterThan(0);

      t.send['chain:estop']({ active: true });
      const stopped = await t.invoke['shell:run-code-block']({
        projectId, runId: 'estop-1', language: 'powershell', code: 'Write-Output "nope"',
      });
      expect(stopped).toEqual({ ok: false, runId: 'estop-1', blocked: true, reason: 'estop-active' });
      t.send['chain:estop']({ active: false });

      const missing = await t.invoke['shell:run-code-block']({
        projectId: 'no-such-project', runId: 'miss-1', language: 'powershell', code: 'Write-Output "x"',
      });
      expect(missing).toEqual({
        ok: false, runId: 'miss-1', blocked: true, reason: 'project-not-found', error: '프로젝트를 찾을 수 없습니다.',
      });

      const running = t.invoke['shell:run-code-block']({
        projectId, runId: 'sleep-1', language: 'powershell', code: 'Start-Sleep -Seconds 20',
      });
      await new Promise((resolve) => { setTimeout(resolve, 250); });
      await expect(t.invoke['shell:abort-code-block']({ runId: 'sleep-1' })).resolves.toEqual({ ok: true });
      const aborted = await running;
      expect(aborted).toMatchObject({ runId: 'sleep-1', aborted: true });
    } finally {
      await t.close();
    }
  }, 20_000);
});

describe('recommendEfficiencyStage', () => {
  it('대규모+여유 → 2, 소규모/전원 타이트 → 4~5, 중형 → 3', () => {
    expect(recommendEfficiencyStage(abundant, largeDraft).stage).toBe(2);
    const tight = recommendEfficiencyStage(tightAll, smallDraft).stage;
    expect(tight).toBeGreaterThanOrEqual(4);
    expect(tight).toBeLessThanOrEqual(5);
    expect(recommendEfficiencyStage(medium, midDraft).stage).toBe(3);
  });
});

describe('buildOrgForEfficiencyStage(plans, 1)', () => {
  it('Codex Plus·Claude Pro는 1세션 보호, DeepSeek·Claude Max·Grok Pro만 2+세션이며 validateCustomRoles가 통과한다', () => {
    const { roles } = buildOrgForEfficiencyStage(mixedProtect, 1, largeDraft);
    expect(validateCustomRoles(roles, mixedProtect)).toBeNull();
    expect(sessionsOf(roles, 'codex')).toBeLessThanOrEqual(1);
    expect(sessionsOf(roles, 'claude')).toBeGreaterThanOrEqual(2);
    expect(sessionsOf(roles, 'deepseek')).toBeGreaterThanOrEqual(2);
    expect(sessionsOf(roles, 'grok')).toBeGreaterThanOrEqual(2);

    const proOnly: PersonalPlansConfig = {
      claude: 'pro', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
    };
    expect(sessionsOf(buildOrgForEfficiencyStage(proOnly, 1).roles, 'claude')).toBe(1);
  });
});

describe('setup-session:action set-efficiency-stage', () => {
  it('1~5단계 액션이 상태 전이와 역할을 갱신한다', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'setup-eff');
      await mkdir(dirPath);
      const created = await t.invoke['project:create']({
        mode: 'open', name: 'MySaaS', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '', orgPreset: 'A', plans: mixedProtect, roles: [],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const projectId = created.project!.id;
      const started = await t.invoke['setup-session:action']({ projectId, action: { type: 'start', topic: RICH } });
      expect(started.ok).toBe(true);
      if (started.state?.phase === 'interviewing') {
        await t.invoke['setup-session:action']({ projectId, action: { type: 'answer', text: RICH } });
      }
      const confirmed = await t.invoke['setup-session:action']({ projectId, action: { type: 'confirm-plan' } });
      expect(confirmed.ok).toBe(true);
      expect(confirmed.state?.phase).toBe('org-design');
      expect(confirmed.state?.org.recommendedEfficiencyStage).toBeGreaterThanOrEqual(1);
      expect(confirmed.state?.org.recommendedEfficiencyReason?.length).toBeGreaterThan(0);

      for (const stage of [1, 2, 3, 4, 5] as const) {
        const next = await t.invoke['setup-session:action']({
          projectId, action: { type: 'set-efficiency-stage', stage },
        });
        expect(next.ok, next.reason ?? '').toBe(true);
        expect(next.state?.org.efficiencyStage).toBe(stage);
        expect(next.state?.phase).toBe('org-design');
        expect(next.state?.org.noticeAcknowledged).toBe(false);
        expect(validateCustomRoles(next.state?.org.roles ?? [], next.state?.plans ?? mixedProtect)).toBeNull();
      }
    } finally {
      await t.close();
    }
  });
});
