import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ContractCheck } from '../../../src/main/hub-watcher/contract-verifier';
import type { StatusRow } from '../../../src/main/hub-watcher/plan-parser';
import type { TaskIssuedEvent } from '../../../src/main/ipc/auto-dispatch';
import { preflightWithContracts, schedulePreflightRetry } from '../../../src/main/ipc/dispatch-preflight';

const ref = { id: 'C-07', path: 'app/contracts/protocol-engine.ts', version: '1.4.0', sha256: 'a'.repeat(64) };
const event: TaskIssuedEvent = { type: 'task.issued', ai: 'codex', taskId: 'TASK-060', size: 'M', dep: 'D1', recommendedModel: null, contracts: [ref] };
const row: StatusRow = { id: event.taskId, ai: event.ai, state: '발행됨', replacement: null, replacementAi: null };
const valid: ContractCheck = { ok: true, reason: null, event: { ...ref, type: 'contract.checked', hasBom: false, crCount: 0, registeredSha256: ref.sha256, status: '고정' } };

function setup(checks: readonly ContractCheck[] | undefined, present = true) {
  let rows = present ? [row] : [];
  const relativePath = '_ai_hub/codex/tasks/TASK-060.md';
  const locate = vi.fn(async () => ({ owner: 'codex' as const, relativePath, rerouted: false }));
  const checkContracts = vi.fn(async () => checks);
  const runtime = { project: { dirPath: path.resolve('fixture-root') }, watcher: { checkContracts,
    snapshot: () => ({ archiveClosedRows: [], tasks: [{ event, predecessors: [], supersedes: null, workType: null, contractRefsValid: true }], status: { rev: 1, rows } }),
  } };
  return { checkContracts, locate, runtime, relativePath, publish: () => { rows = [row]; } };
}

describe('DEC-74 계약 사전 점검', () => {
  it('D1 지시서의 계약을 찾아 검증하고 일치하면 통과한다', async () => {
    const t = setup([valid]);
    await expect(preflightWithContracts(t.runtime, event, t.locate)).resolves.toBe(true);
    expect(t.locate).toHaveBeenCalledWith(t.runtime.project.dirPath, 'codex', event.taskId);
    expect(t.checkContracts).toHaveBeenCalledWith(path.join(t.runtime.project.dirPath, t.relativePath));
  });

  it.each([
    { checks: undefined }, { checks: [] }, { checks: [{ ...valid, ok: false, reason: 'hash' as const }] },
    { checks: [{ ...valid, event: { ...valid.event, sha256: 'b'.repeat(64) } }] },
  ])('계약 결과 누락·불일치를 차단한다 (%j)', async ({ checks }) => {
    const t = setup(checks);
    await expect(preflightWithContracts(t.runtime, event, t.locate)).resolves.toBe(false);
  });

  it('STATUS 행이 늦으면 5·15·45초 간격으로 새 스냅샷을 읽는다', async () => {
    vi.useFakeTimers();
    try {
      const t = setup([valid], false);
      const decisions: boolean[] = [];
      const retry = async (attempt: number) => {
        const result = await preflightWithContracts(t.runtime, event, t.locate);
        decisions.push(result);
        if (!result) schedulePreflightRetry(attempt, ['preflight'], next => { void retry(next); });
      };
      await retry(0);
      for (const delay of [5_000, 15_000]) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(decisions).toHaveLength(delay === 5_000 ? 1 : 2);
        await vi.advanceTimersByTimeAsync(1);
      }
      t.publish();
      await vi.advanceTimersByTimeAsync(44_999);
      expect(decisions).toEqual([false, false, false]);
      await vi.advanceTimersByTimeAsync(1);
      expect(decisions).toEqual([false, false, false, true]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
