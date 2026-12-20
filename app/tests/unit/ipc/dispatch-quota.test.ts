import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { createDispatchConfirm } from '../../../src/main/ipc/dispatch-confirm';
import { createChatModelSwitch } from '../../../src/main/ipc/chat-model-switch';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import { createQuotaService } from '../../../src/main/ipc/quota-service';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'aistro-ipc-v2-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('지시서 배정 확인', () => {
  function dispatch() {
    const project: ProjectSummary = {
      id: 'p', name: '프로젝트', dirPath: root, initials: 'P', hasHub: true, hasGit: false,
      kitVersion: 'v1', lastOpenedAt: '2026-12-14T00:00:00Z', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
      roles: [{ rank: 'Body', cli: 'codex', dept: '개발', model: 'GPT-6.2 Sol', effort: 'high' }],
    };
    const open = vi.fn(async () => ({ sessionId: 'session', resumed: true, items: [], hasMore: false, state: 'IDLE_PROMPT' as const, error: null }));
    const setModel = vi.fn(async () => true);
    const sendInternal = vi.fn(async () => ({ accepted: true as const, turnId: 'turn' }));
    return { open, setModel, sendInternal, confirm: createDispatchConfirm({
      getProject: async id => id === project.id ? project : null,
      isHighCost: (_cli, selection) => selection.effort === 'ultra',
      open, setModel, sendInternal,
    }) };
  }
  const request = { projectId: 'p', roleKey: 'role-0', taskId: 'TASK-029',
    selection: { model: 'GPT-6.2 Sol', effort: 'ultra' } } as const;

  it('승인과 실제 지시서가 모두 확인된 뒤에만 모델을 바꾸고 채팅으로 보낸다', async () => {
    const { confirm, open, setModel, sendInternal } = dispatch();
    expect((await confirm(request)).error).toContain('G-19');
    expect((await confirm({ ...request, allowHighCost: true })).ok).toBe(false);
    expect(open).not.toHaveBeenCalled();
    const tasks = path.join(root, '_ai_hub', 'codex', 'tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'TASK-029.md'), '# 테스트 지시서');
    expect(await confirm({ ...request, allowHighCost: true })).toEqual({ ok: true, sessionId: 'session', error: null });
    expect(setModel).toHaveBeenCalledWith('session', { model: 'gpt-6.2-sol', effort: 'ultra' }, 'user-click');
    expect(sendInternal).toHaveBeenCalledWith('session', [{ type: 'text', text: 'TASK-029 진행해' }], 'chain');
    expect(setModel.mock.invocationCallOrder[0]).toBeLessThan(sendInternal.mock.invocationCallOrder[0]!);
  });

  it('실패한 모델 전환은 턴을 시작하지 않는다', async () => {
    const { confirm, setModel, sendInternal } = dispatch();
    const tasks = path.join(root, '_ai_hub', 'codex', 'tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'TASK-029.md'), '# 테스트 지시서');
    setModel.mockResolvedValue(false);
    expect((await confirm({ ...request, allowHighCost: true })).ok).toBe(false);
    expect(sendInternal).not.toHaveBeenCalled();
  });
});

describe('채팅 모델 전환과 감사 로그', () => {
  it('유휴 초고비용 수동 전환은 즉시 user-click으로 한 번 적용한다 (DEC-452)', async () => {
    const selection = { model: 'gpt-6.2-sol', effort: 'high' };
    const setModel = vi.fn(async () => true);
    const push = vi.fn();
    const models = createChatModelSwitch({
      context: () => ({ cli: 'codex', selection, state: 'IDLE_PROMPT' }),
      isHighCostUpgrade: (_cli, _from, to) => to.model === 'gpt-6.2-astra',
      setModel, push,
    });
    const to = { model: 'gpt-6.2-astra', effort: 'medium' };
    const first = await models.request('chat-1', to);
    expect(first.highCostUpgrade).toBe(true);
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat-1', to, 'user-click');
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ status: 'resumed', highCostUpgrade: true }));
    expect(await models.decide(first.switchId, true)).toBe(false);
  });

  it('승인의 ID와 결과를 남기고 원문은 제거한다', () => {
    const metadata = { kind: 'chat', action: 'approval-decide', gateId: 'G-03', sessionId: 's', approvalId: '0', decision: 'deny', ok: true };
    expect(sanitizeAuditRecord({ ...metadata, command: 'private', detail: 'private', path: 'private' })).toEqual(metadata);
  });
});

describe('한도 감지 IPC', () => {
  it('동시 감지를 공유하고 캐시, 강제 갱신 및 프로젝트용 최소 필드를 검증한다', async () => {
    const detectedAt = '2026-12-14T00:00:00.000Z';
    const sample = (cli: CliQuotaSnapshot['cli']): CliQuotaSnapshot => ({
      cli, detectedAt, detectedPlan: 'plus', rawPlanLabel: 'account@example.com', condition: 'fresh', source: 'cli-live',
      installed: true, loggedIn: true, weekly: null, error: 'account@example.com',
      fiveHour: { windowLabel: '5h', remainingPct: 17, usedPct: 83, resetsAt: detectedAt },
    });
    const probe = vi.fn(async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }));
    const push = vi.fn();
    const onWriteError = vi.fn();
    const service = createQuotaService({ probe, push, onWriteError, now: () => Date.parse(detectedAt),
      settings: async () => ({ quotaOverheatedMaxPct: 18, quotaTiredMaxPct: 35 }) });
    const plan = path.join(root, '_ai_hub', '00_plan');
    await service.read(false, root);
    await expect(readFile(path.join(plan, 'QUOTA_STATE.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(plan, { recursive: true });
    const [result] = await Promise.all([service.read(true, root), service.read(true, root)]);
    expect(probe).toHaveBeenCalledTimes(2);
    await service.read(false, root);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(result.snapshots.codex.condition).toBe('overheated');
    expect(JSON.stringify(result)).not.toContain('account@example.com');
    expect(push).toHaveBeenCalledWith('quota:state', { snapshots: result.snapshots, updatedAt: detectedAt });
    expect(onWriteError).not.toHaveBeenCalled();
    const written = JSON.parse(await readFile(path.join(plan, 'QUOTA_STATE.json'), 'utf8'));
    expect(written.snapshots.codex).toEqual({
      condition: 'overheated', fiveHour: { remainingPct: 17, resetsAt: detectedAt }, weekly: null,
    });
  });
});
