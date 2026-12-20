import { describe, expect, it, vi } from 'vitest';
import type { AiId, HubEvent } from '../../../contracts/hub-events';
import type { GateOpenedPayload } from '../../../contracts/ipc-channels';
import type { ChainOptions } from '../../../src/main/chain-engine';
import type { SessionInfo } from '../../../src/main/pty/session-manager';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';
import { createChainBridge } from '../../../src/main/ipc/chain-bridge';

const issued = (ai: AiId, taskId: string): HubEvent => ({
  type: 'task.issued', ai, taskId, size: 'M', dep: 'D0', recommendedModel: 'Opus + high', contracts: [],
});

describe('허브 이벤트 → 대기열·산출물 투영', () => {
  it('발행 작업을 AI별 순서로 대기열에 올리고, 완료 보고·검수완료면 내린다', () => {
    const pushes: [string, unknown][] = [];
    const hub = createHubProjection({ push: (c, p) => pushes.push([c, p]) });
    hub.handle(issued('codex', 'TASK-002'));
    hub.handle(issued('claude', 'TASK-001'));
    hub.handle(issued('codex', 'TASK-004'));
    expect(hub.queue()).toEqual([
      { ai: 'claude', taskId: 'TASK-001', status: '발행됨', recommendedModel: 'Opus + high', position: 1 },
      { ai: 'codex', taskId: 'TASK-002', status: '발행됨', recommendedModel: 'Opus + high', position: 1 },
      { ai: 'codex', taskId: 'TASK-004', status: '발행됨', recommendedModel: 'Opus + high', position: 2 },
    ]);
    hub.handle({ type: 'report.state', ai: 'codex', taskId: 'TASK-002', state: 'IN_PROGRESS' });
    expect(hub.queue().find((q) => q.taskId === 'TASK-002')?.status).toBe('진행중');
    hub.handle({ type: 'report.state', ai: 'claude', taskId: 'TASK-001', state: 'COMPLETE', overall: '완료' });
    hub.handle({ type: 'status.changed', taskId: 'TASK-004', from: '발행됨', to: '검수완료', rev: 3 });
    expect(hub.queue().map((q) => q.taskId)).toEqual(['TASK-002']);
    expect(hub.queue()[0]?.position).toBe(1);
    expect(hub.planRev()).toBe(3);
    expect(hub.reportState('TASK-001')).toBe('COMPLETE');
    expect(pushes.filter(([c]) => c === 'hub:event')).toHaveLength(6);
    const changes = pushes.filter(([c]) => c === 'queue:changed');
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.at(-1)?.[1]).toEqual({ items: hub.queue() });
  });

  it('Copilot 작업을 별도 그룹에 작업 번호순으로 올리고 완료 보고를 반영한다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle(issued('copilot', 'TASK-004'));
    hub.handle(issued('gemini', 'TASK-008'));
    hub.handle(issued('copilot', 'TASK-001'));
    expect(hub.queue().map(({ ai, taskId, position }) => ({ ai, taskId, position }))).toEqual([
      { ai: 'gemini', taskId: 'TASK-008', position: 1 },
      { ai: 'copilot', taskId: 'TASK-001', position: 1 },
      { ai: 'copilot', taskId: 'TASK-004', position: 2 },
    ]);
    hub.handle({ type: 'report.state', ai: 'copilot', taskId: 'TASK-001', state: 'COMPLETE' });
    expect(hub.queue().at(-1)).toMatchObject({ ai: 'copilot', taskId: 'TASK-004', position: 1 });
  });

  it('산출물 감지를 프리뷰 목록으로 모으고(중복 제거·최신 우선) 종류로 거른다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle({ type: 'deliverable.detected', kind: 'image', path: 'out/shot.png', sizeBytes: 10, sourceTaskId: 'TASK-001', origin: 'report-section3', detectedAt: 't1' });
    hub.handle({ type: 'deliverable.detected', kind: 'web', path: 'http://localhost:5173/', sizeBytes: 0, sourceTaskId: 'TASK-001', origin: 'localhost-url', detectedAt: 't2' });
    hub.handle({ type: 'deliverable.detected', kind: 'image', path: 'out/shot.png', sizeBytes: 12, sourceTaskId: 'TASK-003', origin: 'report-section3', detectedAt: 't3' });
    expect(hub.previews()).toEqual([
      { source: { type: 'file', path: 'out/shot.png', kind: 'image', sizeBytes: 12, mime: null }, sourceTaskId: 'TASK-003', detectedAt: 't3' },
      { source: { type: 'localhost', url: 'http://localhost:5173/', kind: 'web' }, sourceTaskId: 'TASK-001', detectedAt: 't2' },
    ]);
    expect(hub.previews(['web'])).toHaveLength(1);
    hub.reset();
    expect(hub.previews()).toEqual([]);
    expect(hub.queue()).toEqual([]);
  });
});

const session = (id: string, cli: SessionInfo['cli'], role: SessionInfo['role'], state: SessionInfo['state'] = 'IDLE_PROMPT'): SessionInfo => ({
  id, cli, role, cwd: 'C:\\p', state, pid: 1, selection: null, sessionRef: null,
});

function bridgeSetup(sessions: SessionInfo[]) {
  const pushes: [string, unknown][] = [];
  const hub = createHubProjection({ push: () => undefined });
  let captured: ChainOptions | null = null;
  const engine = {
    observeHub: vi.fn(),
    decide: vi.fn(() => 'MANUAL_ONLY' as const),
    estop: vi.fn(),
    update: vi.fn((input: unknown) => {
      if ((input as { dryRun?: unknown }).dryRun === 'bad') throw new Error('invalid');
      return '{"dryRun":false}';
    }),
    policyJson: () => '{"dryRun":true}',
  };
  const notifyReview = vi.fn(() => true);
  const persist = vi.fn();
  const bridge = createChainBridge({
    createEngine: (options) => { captured = options; return engine; },
    push: (c, p) => pushes.push([c, p]),
    hub,
    sessions: () => sessions,
    projectId: () => 'proj-1',
    digestOf: async () => 'a'.repeat(64),
    preflightEligible: () => true,
    notifyReview,
    persistPolicy: persist,
  });
  return { bridge, hub, engine, pushes, notifyReview, persist, options: () => captured! };
}

describe('체이닝 엔진 연결(보수적 스냅샷 공급자)', () => {
  it('작업·계획 리비전·문서 해시·대상 세션이 모두 확인될 때만 스냅샷을 준다', async () => {
    const t = bridgeSetup([session('h', 'agy', 'Head'), session('b', 'codex', 'Body')]);
    expect(t.options().readSnapshot('TASK-002')).toBeNull(); // 아직 발행 이벤트 없음
    await t.bridge.observe(issued('codex', 'TASK-002'));
    expect(t.options().readSnapshot('TASK-002')).toBeNull(); // 계획 리비전 없음
    await t.bridge.observe({ type: 'status.changed', taskId: 'TASK-002', from: null, to: '발행됨', rev: 2 });
    const body = t.options().readSnapshot('TASK-002');
    expect(body).toMatchObject({ projectId: 'proj-1', taskId: 'TASK-002', planRev: 2, digest: 'a'.repeat(64), sessionId: 'b', role: 'Body', sessionState: 'IDLE_PROMPT', reviewVerified: false, startEligible: true });
    await t.bridge.observe({ type: 'report.state', ai: 'codex', taskId: 'TASK-002', state: 'COMPLETE', overall: '완료' });
    expect(t.options().readSnapshot('TASK-002')).toMatchObject({ sessionId: 'h', role: 'Head', reviewVerified: false });
    expect(t.engine.observeHub).toHaveBeenCalledTimes(3);
  });

  it('대상 세션이 없거나 둘 이상이면(모호) 스냅샷을 주지 않는다', async () => {
    const t = bridgeSetup([session('b1', 'codex', 'Body'), session('b2', 'codex', 'Body')]);
    await t.bridge.observe(issued('codex', 'TASK-002'));
    await t.bridge.observe({ type: 'status.changed', taskId: 'TASK-002', from: null, to: '발행됨', rev: 2 });
    expect(t.options().readSnapshot('TASK-002')).toBeNull();
    const none = bridgeSetup([session('h', 'agy', 'Head'), session('x', 'codex', 'Body', 'EXITED')]);
    await none.bridge.observe(issued('codex', 'TASK-002'));
    await none.bridge.observe({ type: 'status.changed', taskId: 'TASK-002', from: null, to: '발행됨', rev: 2 });
    expect(none.options().readSnapshot('TASK-002')).toBeNull();
  });

  it('Copilot 작업의 체이닝 대상은 Copilot Body 세션이다', async () => {
    const t = bridgeSetup([session('codex-body', 'codex', 'Body'), session('copilot-body', 'copilot', 'Body')]);
    await t.bridge.observe(issued('copilot', 'TASK-002'));
    await t.bridge.observe({ type: 'status.changed', taskId: 'TASK-002', from: null, to: '발행됨', rev: 2 });
    expect(t.options().readSnapshot('TASK-002')).toMatchObject({ sessionId: 'copilot-body', role: 'Body' });
  });

  it('게이트 카드는 푸시하고, 결정은 카드가 가리킨 세션으로만 엔진에 넘긴다', async () => {
    const t = bridgeSetup([]);
    const gate: GateOpenedPayload = { gateId: 'g-1', ruleId: 'G-02', taskId: 'TASK-002', sessionId: 'b', evidence: ['G-02'], proposedInput: null, dryRun: true };
    t.options().onGate(gate);
    expect(t.pushes).toContainEqual(['gate:opened', gate]);
    expect(t.bridge.decide({ gateId: 'g-1', choice: 'send' })).toBe('MANUAL_ONLY');
    expect(t.engine.decide).toHaveBeenCalledWith('g-1', 'send', 'b');
    expect(t.bridge.decide({ gateId: 'g-1', choice: 'send' })).toBe('UNKNOWN'); // 한 번만 소비
    expect(t.bridge.decide({ gateId: 'nope', choice: 'hold' })).toBe('UNKNOWN');
    expect(t.engine.decide).toHaveBeenCalledTimes(1);
  });

  it('E-STOP은 엔진을 멈추고 상태를 푸시하며, 검토 알림은 세션 서비스로 넘긴다', () => {
    const t = bridgeSetup([]);
    t.bridge.estop(true);
    expect(t.engine.estop).toHaveBeenCalledWith(true);
    expect(t.pushes).toContainEqual(['chain:estop-state', { active: true }]);
    t.options().notify({ kind: 'review', projectId: 'proj-1', taskId: 'TASK-002', sessionId: 'h', planRev: 2 });
    expect(t.notifyReview).toHaveBeenCalled();
  });

  it('정책 갱신은 dryRun·A-2만 받고 실패하면 기존 정책과 오류를 돌려준다', () => {
    const t = bridgeSetup([]);
    expect(t.bridge.policyGet()).toEqual({ policyJson: '{"dryRun":true}' });
    expect(t.bridge.policyUpdate({ dryRun: false })).toEqual({ ok: true, policyJson: '{"dryRun":false}', error: null });
    expect(t.persist).toHaveBeenCalledWith('{"dryRun":false}');
    const bad = t.bridge.policyUpdate({ dryRun: 'bad' as never });
    expect(bad.ok).toBe(false);
    expect(bad.policyJson).toBe('{"dryRun":true}');
    expect(bad.error).toBeTypeOf('string');
  });
});
