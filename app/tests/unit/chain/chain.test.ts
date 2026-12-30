import { describe, expect, it, vi } from 'vitest';
import { defaultPolicy, loadPolicy, updatePolicy, mandatoryGateIds } from '../../../src/main/chain-engine/policy';
import { evaluateGates, type GateFacts } from '../../../src/main/chain-engine/gates';
import { createChainEngine, type ChainSnapshot } from '../../../src/main/chain-engine/engine';
import type { HubEvent } from '../../../contracts/hub-events';

const report: HubEvent = { type: 'report.state', ai: 'codex', taskId: 'TASK-017', state: 'COMPLETE', overall: '완료', section6Questions: 0 };
const snapshot: ChainSnapshot = {
  projectId: 'project-1', taskId: 'TASK-017', planRev: 2, digest: 'a'.repeat(64),
  sessionId: 'head-1', role: 'Head', sessionState: 'IDLE_PROMPT', facts: {}, reviewVerified: true,
};
function make() {
  let now = 1000;
  let current = snapshot;
  const notify = vi.fn();
  const audit = vi.fn();
  const opened = vi.fn();
  const engine = createChainEngine({ now: () => now, ttlMs: 500, readSnapshot: () => current, notify, audit, onGate: opened });
  return { ...engine, notify, audit, opened, time(ms: number) { now += ms; }, change(update: Partial<ChainSnapshot>) { current = { ...current, ...update }; } };
}

describe('C-04 policy and structured gates', () => {
  it('defaults to dry run and rejects disabling either lock list', () => {
    const policy = defaultPolicy();
    expect(policy).toMatchObject({ dryRun: true, autoRules: { 'A-1': { enabled: true }, 'A-2': { enabled: false } } });
    expect(mandatoryGateIds).toHaveLength(10);
    for (const id of mandatoryGateIds) {
      expect(() => loadPolicy({ ...policy, gates: policy.gates.map((g) => g.id === id ? { ...g, enabled: false } : g) })).toThrow();
    }
    expect(() => updatePolicy(policy, { gates: [] })).toThrow();
    expect(() => loadPolicy({ ...policy, gates: policy.gates.map((g, n) => n ? g : { ...g, id: 'G-03' }) })).toThrow();
  });
  const rows: readonly [string, GateFacts][] = [
    ['G-01', { overall: '부분완료' }], ['G-02', { modelConfirmation: true }], ['G-03', { cliApproval: true }],
    ['G-04', { questionCount: 1 }], ['G-05', { gitMutation: true }], ['G-06', { outsideScope: true }],
    ['G-07', { contractMismatch: true }], ['G-08', { sensitiveRequest: true }], ['G-09', { installation: true }],
    ['G-10', { heldOrReplaced: true }], ['G-11', { size: 'L' }],
    ['G-13', { loops: true }], ['G-14', { reportState: 'MALFORMED' }], ['G-15', { snapshotProblem: true }],
    ['G-16', { accountNotice: true }], ['G-17', { unknownCli: true }], ['G-18', { manualPin: true }],
    ['G-19', { model: { cli: 'codex', selection: { model: 'gpt-6.2-sol', effort: null }, knownModels: ['gpt-6.2-sol'] } }],
  ];
  it.each(rows)('%s is triggered by typed evidence', (id, facts) => {
    expect(evaluateGates(defaultPolicy(), facts)).toContain(id);
  });
  it('G-12는 DEC-73 기본값(상한 없음)에서는 걸리지 않고, 상한을 1 이상으로 두면 걸린다', () => {
    const open = defaultPolicy();
    expect(open.limits).toMatchObject({ queueCapPerBody: 0, unreviewedCap: 0 });
    expect(evaluateGates(open, { bodyQueue: 999, unreviewed: 999 })).not.toContain('G-12');
    const capped = loadPolicy({ ...open, limits: { ...open.limits, queueCapPerBody: 2, unreviewedCap: 3 } });
    expect(evaluateGates(capped, { bodyQueue: 3 })).toContain('G-12');
    expect(evaluateGates(capped, { bodyQueue: 2 })).not.toContain('G-12');
    expect(evaluateGates(capped, { unreviewed: 3 })).toContain('G-12');
    expect(() => loadPolicy({ ...open, limits: { ...open.limits, queueCapPerBody: -1 } })).toThrow();
  });
  it('requires G-19 for unknown selections and higher effort', () => {
    for (const selection of [{ model: 'unlisted', effort: 'low' }, { model: 'gpt-6.2-sol', effort: 'xhigh' }]) {
      expect(evaluateGates(defaultPolicy(), { model: { cli: 'codex', knownModels: ['gpt-6.2-sol'], selection } })).toContain('G-19');
    }
    expect(evaluateGates(defaultPolicy(), { model: { cli: 'codex', knownModels: ['gpt-6.2-sol'],
      selection: { model: 'gpt-6.2-sol', effort: 'medium' } } })).not.toContain('G-19');
  });
});

describe('chain approval and dispatch boundaries', () => {
  it('only previews a fixed review request in dry run', () => {
    const ctx = make();
    ctx.observeHub(report);
    expect(ctx.opened).toHaveBeenCalledOnce();
    expect(ctx.opened.mock.calls[0]?.[0]).toMatchObject({ dryRun: true, proposedInput: 'TASK-017 보고 확인해' });
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(JSON.stringify(ctx.audit.mock.calls)).not.toContain('보고 확인해');
  });
  it('ignores unrelated hub events and refuses untyped input', () => {
    const ctx = make();
    ctx.observeHub({ type: 'gate:opened' } as unknown as HubEvent);
    ctx.observeHub({ type: 'session.state', sessionId: 'head-1', from: 'BUSY', to: 'IDLE_PROMPT', at: 'now' });
    expect(ctx.opened).not.toHaveBeenCalled();
  });
  it('requires positive report and change-scope verification', () => {
    const ctx = make();
    ctx.update({ dryRun: false });
    ctx.change({ reviewVerified: false });
    ctx.observeHub(report);
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.opened).not.toHaveBeenCalled();
  });
  it('rejects replay, timeout, revision drift, mismatched targets and estop', () => {
    function createPending() {
      const ctx = make();
      ctx.update({ dryRun: false });
      ctx.change({ facts: { cliApproval: true } });
      ctx.observeHub(report);
      return { ctx, id: ctx.opened.mock.calls[0]?.[0].gateId as string };
    }
    const { ctx, id } = createPending();
    expect(ctx.decide(id, 'send', 'head-2')).toBe('TARGET_MISMATCH');
    expect(ctx.decide(id, 'send', 'head-1')).toBe('MANUAL_ONLY');
    expect(ctx.decide(id, 'send', 'head-1')).toBe('UNKNOWN');
    const expired = createPending(); expired.ctx.time(500);
    expect(expired.ctx.decide(expired.id, 'send', 'head-1')).toBe('EXPIRED');
    const drift = createPending(); drift.ctx.change({ planRev: 3 });
    expect(drift.ctx.decide(drift.id, 'send', 'head-1')).toBe('REV_DRIFT');
    const stop = createPending(); stop.ctx.estop(true); stop.ctx.estop(false);
    expect(stop.ctx.decide(stop.id, 'send', 'head-1')).toBe('UNKNOWN');
    expect([ctx, expired.ctx, drift.ctx, stop.ctx].every((part) => part.notify.mock.calls.length === 0)).toBe(true);
  });
  it('consumes a valid review approval exactly once', () => {
    const ctx = make();
    ctx.update({ dryRun: false });
    ctx.change({ facts: { questionCount: 1 } });
    ctx.observeHub(report);
    const id = ctx.opened.mock.calls[0]?.[0].gateId as string;
    expect(ctx.decide(id, 'send', 'head-1')).toBe('APPROVED');
    expect(ctx.decide(id, 'send', 'head-1')).toBe('UNKNOWN');
    expect(ctx.notify).toHaveBeenCalledOnce();
  });
  it('backs off repeat review notifications and keeps a stop raised during audit effective', () => {
    const ctx = make();
    ctx.update({ dryRun: false });
    ctx.observeHub(report);
    ctx.change({ digest: 'b'.repeat(64) });
    ctx.observeHub(report);
    expect(ctx.opened).toHaveBeenCalledWith(expect.objectContaining({ ruleId: 'G-13' }));
    expect(ctx.notify).toHaveBeenCalledOnce();
    const notify = vi.fn();
    const chain = createChainEngine({ readSnapshot: () => snapshot, notify, onGate: vi.fn(),
      audit: () => { chain.estop(true); chain.estop(false); } });
    chain.update({ dryRun: false });
    chain.observeHub(report);
    expect(notify).not.toHaveBeenCalled();
  });
  it('notifies once for a verified review and keeps A-2 behind a human start decision', () => {
    const ctx = make();
    ctx.update({ dryRun: false, a2OptIn: true });
    ctx.observeHub(report);
    ctx.observeHub(report);
    expect(ctx.notify.mock.calls).toMatchObject([[{ taskId: 'TASK-017', kind: 'review' }]]);
    ctx.change({ sessionId: 'body-1', role: 'Body', startEligible: true });
    ctx.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '발행됨', rev: 2 });
    // TASK-499 (DEC-52): A-2 발행만으로 G-02를 자동 발동하지 않는다. 명시적 modelConfirmation 사실일 때만 발동한다.
    expect(ctx.opened).not.toHaveBeenCalled();
    expect(ctx.notify).toHaveBeenCalledOnce();
    ctx.change({ facts: { modelConfirmation: true } });
    ctx.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '발행됨', rev: 2 });
    expect(ctx.opened).toHaveBeenCalledWith(expect.objectContaining({ ruleId: 'G-02' }));
  });
});
