import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { createDispatchRunner, isIndependentBodyTask } from '../../../src/main/ipc/dispatch-confirm';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(ids: readonly string[]): Promise<ProjectSummary> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-independent-dispatch-'));
  roots.push(root);
  await mkdir(path.join(root, '_ai_hub', 'claude', 'tasks'), { recursive: true });
  for (const id of ids) await writeFile(path.join(root, '_ai_hub', 'claude', 'tasks', `${id}.md`), '# 지시서');
  return {
    id: 'p1', name: 'DEMO', initials: 'D', dirPath: root, kitVersion: 'v1', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
    ],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-15T00:00:00.000Z',
  };
}

const request = (taskId: string) => ({
  projectId: 'p1', roleKey: 'role-1', taskId, selection: { model: 'Sonnet 5.5', effort: 'high' },
});

describe('독립 Body 작업 ID 판별', () => {
  it('TASK-253만 독립이고 -R1/-H1은 아니다', () => {
    expect(isIndependentBodyTask('TASK-253')).toBe(true);
    expect(isIndependentBodyTask('TASK-253-R1')).toBe(false);
    expect(isIndependentBodyTask('TASK-253-H1')).toBe(false);
    expect(isIndependentBodyTask('hello')).toBe(false);
  });
});

describe('dispatch-confirm 독립 작업 prepareIndependentTask', () => {
  it('독립 작업만 prepareIndependentTask를 부르고 -R1/-H1은 건너뛴다', async () => {
    const p = await project(['TASK-253', 'TASK-253-R1', 'TASK-253-H1']);
    const prepareIndependentTask = vi.fn(async () => ({ error: null as string | null }));
    const open = vi.fn(async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT' as const, error: null }));
    const runner = createDispatchRunner({
      getProject: async () => p,
      isHighCost: () => false,
      open,
      setModel: vi.fn(async () => true),
      sendInternal: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
      prepareIndependentTask,
    });
    expect((await runner.run(request('TASK-253'))).response.ok).toBe(true);
    expect(prepareIndependentTask).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-253' });
    expect((await runner.run(request('TASK-253-R1'))).response.ok).toBe(true);
    expect((await runner.run(request('TASK-253-H1'))).response.ok).toBe(true);
    expect(prepareIndependentTask).toHaveBeenCalledTimes(1);
  });

  it('prepareIndependentTask E-STOP 오류는 stopped로 배정을 실패하고 세션을 열지 않는다', async () => {
    const p = await project(['TASK-253']);
    const open = vi.fn(async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT' as const, error: null }));
    const runner = createDispatchRunner({
      getProject: async () => p,
      isHighCost: () => false,
      open,
      setModel: vi.fn(async () => true),
      sendInternal: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
      prepareIndependentTask: async () => ({ error: '긴급 정지(E-STOP) 중이라 배정을 보류했습니다.' }),
    });
    const result = await runner.run(request('TASK-253'));
    expect(result).toMatchObject({ outcome: 'stopped', response: { ok: false, error: expect.stringContaining('E-STOP') } });
    expect(open).not.toHaveBeenCalled();
  });
});

describe('independentTaskDivider', () => {
  it('구분선에 작업 ID를 넣는다', async () => {
    const { independentTaskDivider: fromChat } = await import('../../../src/main/chat/chat-service');
    expect(fromChat('TASK-253')).toBe('─── 새 작업 시작 (TASK-253) · 문맥 초기화 ───');
  });
});
