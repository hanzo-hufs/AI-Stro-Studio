/**
 * TASK-042-R1 REQ-1 · REQ-3 (DEC-59): 배정 파이프라인 정체 수정 + 리뷰 반영분 회귀.
 * - 단계별 시간 상한(열기 60초 · 모델 전환 30초 · 전송 30초) + 초과 시 역할 잠금 해제
 * - 대상 Body가 BUSY · 승인 대기 · 모델 전환 중이면 기다리지 않고 즉시 실패
 * - 전송 전 단계의 시간 초과와 실행기 단독 BUSY 응답
 * - 코드 M6(대행 중 슬롯 자동 배정 제외) · 보안 M-1(초기 스캔 재생 구간) · 보안 M-3(전송 직전 E-STOP 재확인)
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../../contracts/hub-events';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import {
  INITIAL_SCAN_MS, isInitialScanReplay, planAutoDispatch, type TaskIssuedEvent,
} from '../../../src/main/ipc/auto-dispatch';
import { DISPATCH_TIMEOUTS, createDispatchConfirm, createDispatchRunner } from '../../../src/main/ipc/dispatch-confirm';

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<ProjectSummary> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-dispatch-r1-'));
  roots.push(root);
  await mkdir(path.join(root, '_ai_hub', 'claude', 'tasks'), { recursive: true });
  await writeFile(path.join(root, '_ai_hub', 'claude', 'tasks', 'TASK-050.md'), '# 지시서');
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

const REQUEST = { projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-050', selection: { model: 'Sonnet 5.5', effort: 'high' } } as const;
const never = <T>() => new Promise<T>(() => undefined);
const opened = (state: SessionState) => ({ sessionId: 's-claude', resumed: false, items: [], hasMore: false, state, error: null });

async function harness(over: Partial<Parameters<typeof createDispatchRunner>[0]> = {}) {
  const p = await project();
  const deps = {
    getProject: async () => p,
    isHighCost: () => false,
    open: vi.fn(async () => opened('IDLE_PROMPT')),
    setModel: vi.fn(async () => true),
    sendInternal: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
    ...over,
  };
  return { deps, runner: createDispatchRunner(deps), confirm: createDispatchConfirm(deps) };
}

describe('REQ-3 단계별 시간 상한 + 역할 잠금 해제', () => {
  it('시간 상한 상수: 열기 60초 · 모델 전환 30초 · 전송 30초', () => {
    expect(DISPATCH_TIMEOUTS).toEqual({ openMs: 60_000, setModelMs: 30_000, sendMs: 30_000 });
  });

  it.each([
    ['세션 열기', 'open', DISPATCH_TIMEOUTS.openMs],
    ['모델 전환', 'setModel', DISPATCH_TIMEOUTS.setModelMs],
  ] as const)('%s 단계가 응답하지 않으면 시간 상한에 실패하고, 같은 역할의 다음 배정이 바로 가능하다', async (_label, step, limit) => {
    const hung = vi.fn(() => never());
    const t = await harness({ [step]: hung } as never);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // 지시서 파일 확인(실제 디스크 I/O)이 끝나 그 단계가 실제로 불린 뒤에 시간을 진행한다.
    const untilCalled = async (times: number) => {
      const startedAt = Date.now();
      while (hung.mock.calls.length < times && Date.now() - startedAt < 3_000) await new Promise((resolve) => setImmediate(resolve));
      expect(hung).toHaveBeenCalledTimes(times);
    };
    const pending = t.runner.run(REQUEST);
    await untilCalled(1);
    await vi.advanceTimersByTimeAsync(limit - 1);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.outcome).toBe('timeout');
    expect(result.response).toMatchObject({ ok: false, error: 'Claude가 응답하지 않아 배정을 중단했습니다. 잠시 후 다시 시도해 주세요.' });
    // 잠금이 풀렸다: 같은 역할의 다음 배정은 "진행 중"(busy)으로 거절되지 않고 다시 그 단계까지 간다.
    const second = t.runner.run(REQUEST);
    await untilCalled(2);
    await vi.advanceTimersByTimeAsync(limit);
    const again = await second;
    expect(again.outcome).toBe('timeout');
    expect(again.response.error ?? '').not.toContain('이 역할에 대한 작업 배정이 진행 중입니다');
  });
});

describe('REQ-3 대상 Body가 바쁘면 기다리지 않고 즉시 실패', () => {
  it.each(['BUSY', 'AWAITING_USER_TUI', 'SWITCHING_MODEL'] as const)('%s', async (state) => {
    const t = await harness({ open: vi.fn(async () => opened(state)) });
    const result = await t.runner.run(REQUEST);
    expect(result.outcome).toBe('busy');
    expect(result.response.error).toBe('Claude가 이전 작업을 아직 진행 중입니다. 끝난 뒤 다시 배정해 주세요.');
    expect(t.deps.setModel).not.toHaveBeenCalled();
    expect(t.deps.sendInternal).not.toHaveBeenCalled();
  });

  it('IDLE_PROMPT면 정상 배정(모델 적용 → TASK 진행해)', async () => {
    const t = await harness();
    expect(await t.confirm(REQUEST)).toEqual({ ok: true, sessionId: 's-claude', error: null });
    expect(t.deps.sendInternal).toHaveBeenCalledWith('s-claude', [{ type: 'text', text: 'TASK-050 진행해' }], 'chain');
  });
});

describe('보안 M-3: 착수 전송 직전 E-STOP 재확인', () => {
  it('모델을 적용하는 사이 E-STOP이 켜지면 진행해를 보내지 않는다', async () => {
    let stopped = false;
    const t = await harness({ setModel: vi.fn(async () => { stopped = true; return true; }), isStopped: () => stopped });
    const result = await t.confirm(REQUEST);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('E-STOP');
    expect(t.deps.sendInternal).not.toHaveBeenCalled();
  });
});

describe('코드 M6 · 보안 M-1', () => {
  const event: TaskIssuedEvent = { type: 'task.issued', ai: 'claude', taskId: 'TASK-050', size: 'M', dep: 'D1', recommendedModel: 'Claude Sonnet 5.5 + high', contracts: [] };

  it('대상 Body 슬롯이 대행 중이면 자동 배정하지 않는다(role-acting)', async () => {
    const p = await project();
    const decision = planAutoDispatch({
      event, autoDispatch: true, stopped: false, preflightEligible: true, roles: p.roles,
      isHighCost: () => false, canComplete: () => true, isActing: (roleKey) => roleKey === 'role-1',
    });
    expect(decision).toMatchObject({ plan: null, reasons: ['role-acting'] });
  });

  it('워처를 연 직후 10초는 초기 스캔 재생 구간으로 본다', () => {
    expect(INITIAL_SCAN_MS).toBe(10_000);
    const opened = 1_000_000;
    expect(isInitialScanReplay(opened, opened + 9_999)).toBe(true);
    expect(isInitialScanReplay(opened, opened + 10_000)).toBe(true);
    expect(isInitialScanReplay(opened, opened + 10_001)).toBe(false);
  });
});
