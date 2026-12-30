/**
 * TASK-272: TASK-271 교차 감사 AUD-1~6 적대적 회귀.
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import { createSetupSessionHost } from '../../../src/main/ipc/setup-session-host';
import { createProjectService } from '../../../src/main/projects/registry';
import {
  assertInsideWorkspace,
  assertRealpathInsideWorkspace,
  setupPathExists,
} from '../../../src/main/setup-session/apply';
import { createSetupSession, validateCustomRoles } from '../../../src/main/setup-session';

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), prefix));
  scratch.push(dir);
  return dir;
}

const plans: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro',
};

const RICH = '팀 사용자가 쓰는 웹 대시보드. Next.js + Supabase, 로그인과 푸시 알림이 핵심 기능. 네이티브 앱은 제외.';

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' };
const body: ProjectRoleSpec = { rank: 'Body', dept: '코어 구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' };

async function readySession() {
  const session = createSetupSession({ projectName: 'MySaaS', plans, topic: RICH });
  expect(session.confirmPlan().ok).toBe(true);
  expect(session.acknowledgeNotice().ok).toBe(true);
  return session;
}

async function tryLink(target: string, linkPath: string, type: 'junction' | 'dir' | 'file'): Promise<boolean> {
  try {
    await symlink(target, linkPath, type);
    return true;
  } catch {
    return false;
  }
}

function summary(dirPath: string, id = 'proj-1'): ProjectSummary & { readonly dirPath: string } {
  return {
    id, name: 'MySaaS', initials: 'MY', dirPath, kitVersion: '1.5.0', orgPreset: 'D',
    plans, roles: [], hasHub: false, hasGit: false, lastOpenedAt: '2026-12-19T00:00:00.000Z',
    setupPending: true,
  };
}

describe('AUD-1 워크스페이스 탈출·lstat', () => {
  it('렉시컬 .. 탈출을 거부하고, 정션/심볼릭 링크가 밖을 가리키면 realpath 단계에서 차단한다', async () => {
    const root = await tempDir('aud1-root-');
    const outside = await tempDir('aud1-out-');
    expect(() => assertInsideWorkspace(root, path.join(root, '..', 'escape.txt'))).toThrow(/워크스페이스 밖/);
    expect(() => assertInsideWorkspace(root, path.join(root, 'ok', 'file.md'))).not.toThrow();

    const link = path.join(root, 'escape');
    const linked = await tryLink(outside, link, 'junction') || await tryLink(outside, link, 'dir');
    if (linked) {
      await expect(assertRealpathInsideWorkspace(root, path.join(link, 'secret.md'))).rejects.toThrow(/워크스페이스 밖/);
      const session = await readySession();
      const hubLink = path.join(root, '_ai_hub');
      const hubLinked = await tryLink(outside, hubLink, 'junction') || await tryLink(outside, hubLink, 'dir');
      if (hubLinked) {
        const result = await session.runApply({
          dirPath: root,
          isStopped: () => false,
          createSessions: () => { throw new Error('탈출 경로에서 bind 하면 안 됩니다'); },
          transcript: '',
        });
        expect(result.state.phase).not.toBe('completed');
        expect(result.state.retired).not.toBe(true);
      }
    } else {
      await expect(assertRealpathInsideWorkspace(root, path.join(root, 'nested', 'file.md'))).resolves.toBe(
        path.resolve(root, 'nested', 'file.md'),
      );
    }
  });

  it('setupPathExists는 lstat 기준이며 ENOENT만 false를 반환한다', async () => {
    const root = await tempDir('aud1-lstat-');
    const missing = path.join(root, 'nope.md');
    expect(await setupPathExists(missing)).toBe(false);
    const file = path.join(root, 'here.md');
    await writeFile(file, 'ok\n', 'utf8');
    expect(await setupPathExists(file)).toBe(true);

    const dangling = path.join(root, 'broken-link');
    const linked = await tryLink(path.join(root, 'does-not-exist'), dangling, 'file');
    if (linked) {
      expect(await setupPathExists(dangling)).toBe(true);
    }
  });
});

describe('AUD-2 재진입 차단', () => {
  it('Promise.all([runApply, runApply]) 에서 두 번째는 즉시 거절되고 createSessions는 1회만 호출된다', async () => {
    const dir = await tempDir('aud2-session-');
    const session = await readySession();
    const binds: number[] = [];
    const apply = () => session.runApply({
      dirPath: dir,
      isStopped: () => false,
      createSessions: async () => {
        binds.push(1);
        await new Promise((resolve) => { setTimeout(resolve, 30); });
      },
      transcript: '',
    });
    const [first, second] = await Promise.all([apply(), apply()]);
    const rejected = [first, second].filter((item) => item.state.lastError === '자동 셋업이 이미 진행 중입니다.');
    const completed = [first, second].filter((item) => item.state.phase === 'completed');
    expect(rejected).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(binds).toHaveLength(1);
  });

  it('호스트 동시 apply는 두 번째를 거절하고 bindRoles는 1회만 호출한다', async () => {
    const dir = await tempDir('aud2-host-');
    const project = summary(dir);
    const bindRoles = vi.fn(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 30); });
      return { ok: true, project, error: null };
    });
    const host = createSetupSessionHost({
      findProject: async () => project,
      globalPlans: async () => plans,
      diagnose: async () => undefined,
      pushChanged: () => undefined,
      isStopped: () => false,
      bindRoles,
    });
    expect((await host.action({ projectId: project.id, action: { type: 'start', topic: RICH } })).ok).toBe(true);
    expect((await host.action({ projectId: project.id, action: { type: 'confirm-plan' } })).ok).toBe(true);
    expect((await host.action({ projectId: project.id, action: { type: 'ack-notice' } })).ok).toBe(true);
    const [a, b] = await Promise.all([
      host.action({ projectId: project.id, action: { type: 'apply', transcript: '' } }),
      host.action({ projectId: project.id, action: { type: 'apply', transcript: '' } }),
    ]);
    const rejected = [a, b].filter((item) => item.ok === false && /이미 진행/.test(item.reason ?? ''));
    const completed = [a, b].filter((item) => item.ok === true);
    expect(rejected).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(bindRoles).toHaveBeenCalledTimes(1);
  });
});

describe('AUD-3 apply 중 abort가 completed를 덮어쓰지 않는다', () => {
  it('apply 진행 중 abortFromEmergencyStop이면 aborted·locked:false로 종결되고 retired가 아니다', async () => {
    const dir = await tempDir('aud3-abort-');
    const session = await readySession();
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => false,
      createSessions: async () => {
        session.abortFromEmergencyStop();
      },
      transcript: '중단',
    });
    expect(result.state.phase).toBe('aborted');
    expect(result.state.locked).toBe(false);
    expect(result.state.retired).toBe(false);
    expect(result.state.active).toBe(true);
    expect(result.state.step).toBe(3);
    expect(result.greeting).toBe('');
    expect(session.getState().phase).toBe('aborted');
    expect(session.getState().retired).toBe(false);
  });

  it('전역 isStopped가 단계 완료 직후 true가 되어도 completed로 커밋하지 않는다', async () => {
    const dir = await tempDir('aud3-stop-');
    const session = await readySession();
    let stopped = false;
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => stopped,
      createSessions: async () => { stopped = true; },
      transcript: '정지',
    });
    expect(result.state.phase).toBe('aborted');
    expect(result.state.locked).toBe(false);
    expect(result.state.retired).toBe(false);
    expect(result.state.active).toBe(true);
  });
});

describe('AUD-4 프로젝트 삭제 후 구 세션 부활 차단', () => {
  it('remove(projectId) 후 동일 id로 start하면 새 세션이 만들어진다', async () => {
    const dir = await tempDir('aud4-host-');
    const project = summary(dir);
    const host = createSetupSessionHost({
      findProject: async () => project,
      globalPlans: async () => plans,
      diagnose: async () => undefined,
      pushChanged: () => undefined,
      isStopped: () => false,
      bindRoles: async () => ({ ok: true, project, error: null }),
    });
    expect((await host.action({ projectId: project.id, action: { type: 'start', topic: RICH } })).ok).toBe(true);
    expect((await host.action({ projectId: project.id, action: { type: 'confirm-plan' } })).state?.step).toBe(2);
    const reuse = await host.action({ projectId: project.id, action: { type: 'start', topic: RICH } });
    expect(reuse.state?.step).toBe(2);
    host.remove(project.id);
    const fresh = await host.action({ projectId: project.id, action: { type: 'start', topic: RICH } });
    expect(fresh.ok).toBe(true);
    expect(fresh.state?.step).toBe(1);
    expect(fresh.state?.phase).not.toBe('org-design');
  });

  it('app-services project:delete 성공 시 setupSessionHost.remove를 호출한다', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
    expect(src).toMatch(/function cleanupUnlistedProject\(id: string\) \{\s*setupSessionHost\?\.remove\(id\)/);
    expect(src).toMatch(/'project:delete':[\s\S]*?if \(result\.ok\) cleanupUnlistedProject\(request\.projectId\)/);
  });
});

describe('AUD-5 validateCustomRoles Step 2 사전 검증', () => {
  it('Head 0명/2명, 중복 부서명, 빈 필드, 비활성 CLI를 거부한다', () => {
    expect(validateCustomRoles([])).toMatch(/Head/);
    expect(validateCustomRoles([{ ...body }])).toMatch(/Head가 없습니다/);
    expect(validateCustomRoles([head, { ...head, dept: '보조 지휘' }])).toMatch(/정확히 1명/);
    expect(validateCustomRoles([head, { ...body, dept: ' 지휘실 ' }])).toMatch(/부서명/);
    expect(validateCustomRoles([{ ...head, dept: '   ' }])).toMatch(/부서명·모델·추론/);
    expect(validateCustomRoles([{ ...head, model: '' }])).toMatch(/부서명·모델·추론/);
    expect(validateCustomRoles([{ ...head, effort: ' ' }])).toMatch(/부서명·모델·추론/);
    expect(validateCustomRoles([head, { ...body, cli: 'copilot', model: 'auto', effort: 'medium' }], plans)).toMatch(/비활성/);
    expect(validateCustomRoles([head, body], plans)).toBeNull();
  });
});

describe('AUD-6 mode:new 중복 경로 등록 차단', () => {
  it('이미 setupPending으로 등록된 폴더에 mode:new + roles:[] 재등록하면 오류를 반환한다', async () => {
    const root = await tempDir('aud6-reg-');
    const dirPath = path.join(root, 'wizard-new');
    const projects = createProjectService({
      registryPath: path.join(root, 'projects.json'),
      globalPlans: async () => plans,
    });
    const first = await projects.create({
      mode: 'new', name: '대기신규', dirPath, kitVersion: '1.5.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(first.ok, first.error ?? '').toBe(true);
    expect(first.project).toMatchObject({ setupPending: true, roles: [] });

    const second = await projects.create({
      mode: 'new', name: '대기신규2', dirPath, kitVersion: '1.5.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(second.ok).toBe(false);
    expect(second.project).toBeNull();
    expect(second.error).toMatch(/이미 등록된 프로젝트 폴더/);
  });

  it('mode:open 및 roles.length>=1 신규 생성은 기존처럼 동작한다', async () => {
    const root = await tempDir('aud6-compat-');
    const opened = path.join(root, 'opened');
    await mkdir(opened);
    const projects = createProjectService({
      registryPath: path.join(root, 'projects.json'),
      globalPlans: async () => plans,
    });
    const viaOpen = await projects.create({
      mode: 'open', name: '열기', dirPath: opened, kitVersion: '1.5.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(viaOpen.ok, viaOpen.error ?? '').toBe(true);
    expect(viaOpen.project?.setupPending).toBe(true);

    const againOpen = await projects.create({
      mode: 'open', name: '열기2', dirPath: opened, kitVersion: '1.5.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(againOpen.ok, againOpen.error ?? '').toBe(true);
    expect(againOpen.project?.id).toBe(viaOpen.project?.id);

    const fresh = path.join(root, 'fresh');
    const created = await projects.create({
      mode: 'new', name: '새프로젝트', dirPath: fresh, kitVersion: '1.5.0', initGit: false,
      topic: '주제', orgPreset: 'A', plans, roles: [head],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project?.setupPending).toBeUndefined();
    expect(created.project?.roles).toEqual([head]);
  });
});
