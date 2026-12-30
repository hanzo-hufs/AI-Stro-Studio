import { describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import { archiveClosureUpdate } from '../../src/main/hub-watcher/plan-parser';
import { createChainBridge, type ChainBridgeDeps } from '../../src/main/ipc/chain-bridge';
import { createHubProjection } from '../../src/main/ipc/hub-projection';
import { initialDocuments } from '../../src/main/setup/project-documents';

const digest = 'a'.repeat(64);
const taskId = 'TASK-001';
const issued = (id: string): HubEvent => ({
  type: 'task.issued', taskId: id, ai: 'codex', size: 'S', dep: 'D0',
  recommendedModel: null, contracts: [],
});
const status = (to: string): HubEvent => ({
  type: 'status.changed', taskId, from: '발행됨', to, rev: 1,
});
const report: HubEvent = {
  type: 'report.state', taskId, ai: 'codex', state: 'COMPLETE', overall: '완료',
};

function setup(digestOf = vi.fn<ChainBridgeDeps['digestOf']>().mockResolvedValue(digest)) {
  const hub = createHubProjection({ push: () => undefined, shouldPublishQueue: () => false });
  const createEngine = vi.fn<ChainBridgeDeps['createEngine']>(() => ({
    observeHub: vi.fn(), decide: () => 'UNKNOWN', estop: () => undefined,
    update: () => '{}', policyJson: () => '{}',
  }));
  const bridge = createChainBridge({
    hub, createEngine, digestOf, push: () => undefined, projectId: () => 'project',
    sessions: () => [
      { id: 'body', cli: 'codex', role: 'Body', state: 'IDLE_PROMPT' },
      { id: 'head', cli: 'claude', role: 'Head', state: 'IDLE_PROMPT' },
    ],
    preflightEligible: () => true, notifyReview: () => false,
  });
  return { bridge, digestOf, ...createEngine.mock.calls[0]![0], engine: createEngine.mock.results[0]!.value };
}

describe('자동체인 해시 캐시', () => {
  it.each(['검수완료', '대체됨', '취소됨'])('%s 전이와 후속 이벤트는 해시를 계산하지 않는다', async (closed) => {
    const { bridge, digestOf, readSnapshot, engine } = setup();
    await bridge.observe(status('발행됨'));
    await bridge.observe(issued(taskId));
    expect(readSnapshot(taskId)?.digest).toBe(digest);

    digestOf.mockClear();
    const close = status(closed);
    await bridge.observe(close);
    await bridge.observe(issued(taskId));
    await bridge.observe(report);
    expect(digestOf).not.toHaveBeenCalled();
    expect(readSnapshot(taskId)).toBeNull();
    expect(engine.observeHub).toHaveBeenCalledWith(close);
  });

  it('아카이브 목록에 든 작업의 해시를 제거하고 진행 중이던 해시 읽기의 재삽입을 막는다', async () => {
    const { bridge, digestOf, readSnapshot } = setup();
    await bridge.observe(status('발행됨'));
    await bridge.observe(issued(taskId));
    expect(readSnapshot(taskId)?.digest).toBe(digest);
    let finish!: (value: string) => void;
    digestOf.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    const pending = bridge.observe(issued(taskId));

    digestOf.mockClear();
    await bridge.observe(archiveClosureUpdate(new Set([taskId, 'TASK-002'])));
    finish(digest);
    await pending;
    await bridge.observe(issued('TASK-002'));
    await bridge.observe(report);
    expect(digestOf).not.toHaveBeenCalled();
    expect(readSnapshot(taskId)).toBeNull();
    expect(readSnapshot('TASK-002')).toBeNull();
  });

  it('257건 적재 시 먼저 삽입한 해시를 하나 제거한다', async () => {
    const { bridge, readSnapshot } = setup();
    await bridge.observe(status('발행됨'));
    const ids = Array.from({ length: 257 }, (_, index) => `TASK-${String(index + 1).padStart(3, '0')}`);
    for (const id of ids) await bridge.observe(issued(id));

    expect(readSnapshot(taskId)).toBeNull();
    expect(ids.slice(1).every((id) => readSnapshot(id)?.digest === digest)).toBe(true);
  });

  it('활성 상태와 완료 보고의 해시를 갱신하고 리뷰 스냅샷을 제공한다', async () => {
    const { bridge, digestOf, readSnapshot, engine } = setup();
    await bridge.observe(status('발행됨'));
    await bridge.observe(issued(taskId));
    expect(readSnapshot(taskId)).toMatchObject({ digest, sessionId: 'body', startEligible: true });

    const reviewDigest = 'b'.repeat(64);
    digestOf.mockClear().mockResolvedValue(reviewDigest);
    await bridge.observe(status('보고수신'));
    await bridge.observe(status('보완필요'));
    await bridge.observe(report);
    expect(digestOf.mock.calls).toEqual([[taskId], [taskId], [taskId]]);
    expect(engine.observeHub).toHaveBeenLastCalledWith(report);
    expect(readSnapshot(taskId)).toMatchObject({
      digest: reviewDigest, sessionId: 'head', reviewVerified: false,
      facts: { reportState: 'COMPLETE', overall: '완료' },
    });
  });
});

it('새 프로젝트의 HEAD_PLAYBOOK.md §10에는 최신 허용 키 목록이 한 번만 들어간다', () => {
  const project: ProjectCreateRequest = {
    mode: 'new', name: 'Test', dirPath: process.cwd(), initGit: false, kitVersion: '4.0.0',
    plans: { claude: 'max', codex: 'plus', gemini: 'disabled' },
    orgPreset: 'B', topic: '테스트 프로젝트', roles: [],
  };
  const playbook = initialDocuments(project)['HEAD_PLAYBOOK.md'];
  const section = playbook.split('## 10. ')[1]?.split('## 11. ')[0];
  expect(section?.match(/^- 허용 키는 .*claudeCodeMode이다\.$/gm)).toHaveLength(1);
  expect(section).not.toContain('허용 필드:');
});
