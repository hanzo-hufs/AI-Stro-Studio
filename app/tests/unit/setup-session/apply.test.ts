/**
 * TASK-261 REQ-3: 임시 디렉터리 파일 생성 + E-STOP 즉시 중단 + Step 4 Head 인계 브리프.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { buildHeadHandoverGreeting, createSetupSession } from '../../../src/main/setup-session';

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'setup-apply-'));
  scratch.push(dir);
  return dir;
}

const plans: PersonalPlansConfig = {
  claude: 'max', codex: 'disabled', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled',
};

const RICH = '팀 사용자가 쓰는 웹 대시보드. Next.js + Supabase, 로그인과 푸시 알림이 핵심 기능. 네이티브 앱은 제외.';

async function readySession() {
  const session = createSetupSession({ projectName: 'MySaaS', plans, topic: RICH });
  expect(session.confirmPlan().ok).toBe(true);
  expect(session.acknowledgeNotice().ok).toBe(true);
  return session;
}

async function readUtf(root: string, relative: string): Promise<string> {
  return readFile(path.join(root, relative), 'utf8');
}

describe('REQ-3 Step 3·4 잠금 셋업', () => {
  it('성공 시 PLAN.md·ROSTER.md·SETUP_TRANSCRIPT.md·_ai_hub를 만들고 Step 4 인계 브리프를 반환한다', async () => {
    const dir = await tempDir();
    const session = await readySession();
    const bound: ProjectRoleSpec[][] = [];
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => false,
      createSessions: (roles) => { bound.push([...roles]); },
      transcript: '사용자: 대시보드를 만들고 싶어요.\nSet-UP: 요약 카드를 확정했습니다.',
    });

    expect(result.state.step).toBe(4);
    expect(result.state.phase).toBe('completed');
    expect(result.state.locked).toBe(false);
    expect(result.state.active).toBe(false);
    expect(result.state.retired).toBe(true);
    expect(result.state.applySteps.every((step) => step.status === 'done')).toBe(true);
    expect(bound).toHaveLength(1);
    expect(bound[0]?.some((role) => role.rank === 'Head')).toBe(true);

    await expect(stat(path.join(dir, '_ai_hub', '00_plan'))).resolves.toMatchObject({ });
    await expect(stat(path.join(dir, '_ai_hub', 'gemini', 'tasks'))).resolves.toMatchObject({ });
    await expect(stat(path.join(dir, '_ai_hub', 'templates'))).resolves.toMatchObject({ });

    const plan = await readUtf(dir, path.join('_ai_hub', '00_plan', 'PLAN.md'));
    expect(plan).toContain('MySaaS');
    expect(plan).toContain('확정된 기획 요약');
    expect(plan).toContain('목표');

    const roster = await readUtf(dir, path.join('_ai_hub', '00_plan', 'ROSTER.md'));
    expect(roster).toContain('ROSTER');
    expect(roster).toContain('MySaaS');

    const status = await readUtf(dir, path.join('_ai_hub', '00_plan', 'STATUS.md'));
    expect(status).toContain('rev-1');

    const transcript = await readUtf(dir, path.join('_ai_hub', '00_plan', 'SETUP_TRANSCRIPT.md'));
    expect(transcript).toContain('대시보드를 만들고 싶어요');

    const contracts = await readUtf(dir, path.join('_ai_hub', '00_plan', 'CONTRACTS.md'));
    expect(contracts).toContain('CONTRACTS');

    const gemini = await readUtf(dir, 'GEMINI.md');
    expect(gemini).toContain('Gemini');
    const copilot = await readUtf(dir, 'COPILOT.md');
    expect(copilot).toContain('Copilot');
    const deepseek = await readUtf(dir, 'DEEPSEEK.md');
    expect(deepseek).toContain('BLOCKED:');
    const agents = await readUtf(dir, 'AGENTS.md');
    expect(agents).toContain('Codex');
    expect(agents).toContain('# AGENTS.md');

    expect(result.greeting).toContain('PLAN.md');
    expect(result.greeting).toContain('ROSTER.md');
    expect(result.greeting).toContain('MySaaS');
    expect(result.state.handoverPrompt).toBe(result.greeting);
    expect(buildHeadHandoverGreeting({
      projectName: 'MySaaS',
      plan: session.getState().interview.planDraft,
      roles: session.getState().org.roles,
    })).toContain('자동 인계 첫 인사');
  });

  it('이미 있는 파일은 덮어쓰지 않는다', async () => {
    const dir = await tempDir();
    const existing = path.join(dir, '_ai_hub', '00_plan', 'PLAN.md');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.dirname(existing), { recursive: true });
    await writeFile(existing, '원본 사용자 PLAN\n', 'utf8');
    const session = await readySession();
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => false,
      createSessions: () => undefined,
      transcript: 't',
    });
    expect(result.state.phase).toBe('completed');
    expect(await readUtf(dir, path.join('_ai_hub', '00_plan', 'PLAN.md'))).toBe('원본 사용자 PLAN\n');
    expect(result.skippedExisting.some((item) => item.endsWith('PLAN.md'))).toBe(true);
  });

  it('E-STOP이 단계 진입 직전에 true면 즉시 aborted·잠금 해제·부분 파일 유지', async () => {
    const dir = await tempDir();
    const session = await readySession();
    let calls = 0;
    const bound: number[] = [];
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => {
        calls += 1;
        return calls > 1;
      },
      createSessions: () => { bound.push(1); },
      transcript: '중단 시험',
    });

    expect(result.state.phase).toBe('aborted');
    expect(result.state.locked).toBe(false);
    expect(result.state.step).toBe(3);
    expect(result.state.active).toBe(true);
    expect(result.state.retired).toBe(false);
    expect(bound).toEqual([]);
    expect(result.state.applySteps.find((step) => step.id === 'hub-structure')?.status).toBe('done');
    expect(result.state.applySteps.find((step) => step.id === 'plan-doc')?.status).toBe('aborted');
    await expect(stat(path.join(dir, '_ai_hub', '00_plan', 'STATUS.md'))).resolves.toBeDefined();
    await expect(stat(path.join(dir, '_ai_hub', '00_plan', 'PLAN.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(result.greeting).toBe('');
  });

  it('시작 전에 이미 정지되어 있으면 파일을 만들지 않는다', async () => {
    const dir = await tempDir();
    const session = await readySession();
    const result = await session.runApply({
      dirPath: dir,
      isStopped: () => true,
      createSessions: () => { throw new Error('호출되면 안 됨'); },
      transcript: '',
    });
    expect(result.state.phase).toBe('aborted');
    expect(result.written).toEqual([]);
    await expect(stat(path.join(dir, '_ai_hub'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
