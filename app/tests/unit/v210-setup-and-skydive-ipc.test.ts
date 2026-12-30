import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectSummary, SetupSessionActionRequest } from '../../contracts/ipc-channels';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { createSetupSessionHost } from '../../src/main/ipc/setup-session-host';
import { createActionOverlayChannel } from '../../src/main/computer-use/skydive-hybrid';

it('Set-UP 호스트에서 심층 인터뷰 추천안을 선택하고 조기 완료한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-interview-'));
  const project = { id: 'sample', name: 'Sample', dirPath: root, plans: {} } as ProjectSummary & { dirPath: string };
  let stopped = false;
  const host = createSetupSessionHost({
    findProject: async () => project, pushChanged: vi.fn(), isStopped: () => stopped,
    globalPlans: vi.fn(), diagnose: vi.fn(), bindRoles: vi.fn(),
  });
  const invoke = (action: SetupSessionActionRequest) => host.action(
    INVOKE_SCHEMAS['setup-session:action'].parse({ projectId: project.id, action }),
  );
  try {
    await expect(invoke({ type: 'start', topic: '팀 일정 관리 서비스' })).resolves.toMatchObject({ ok: true });
    const response = await invoke({ type: 'set-depth', depth: 'deep' });
    expect(response).toMatchObject({ ok: true, state: { interview: { depth: 'deep', maxRounds: 8 } } });
    const node = response.state?.interview.currentNode;
    const recommendation = node?.options.find(option => option.id === node.recommendedOptionId);
    expect(recommendation?.recommended).toBe(true);
    expect(JSON.stringify(response)).not.toContain('GrillMe');
    await expect(invoke({ type: 'answer', text: recommendation!.value })).resolves.toMatchObject({
      ok: true, state: { interview: { canFinishEarly: true } },
    });
    stopped = true;
    await expect(invoke({ type: 'finish-early' })).resolves.toMatchObject({ ok: false });
    stopped = false;
    await expect(invoke({ type: 'finish-early' })).resolves.toMatchObject({
      ok: true, state: { phase: 'plan-review', interview: { currentNode: null } },
    });
    await expect(invoke({ type: 'set-depth', depth: 'quick' })).resolves.toMatchObject({ ok: false });
  } finally {
    host.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it('Skydive 설정을 재시작 후 복원하고 비인가 출처와 E-STOP을 차단한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-skydive-'));
  const options = {
    userDataDir: root, resourcesPath: root, push: vi.fn<PushFn>(), updater: { disabled: true as const },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  };
  const schema = INVOKE_SCHEMAS['computer-use:skydive-confirm'];
  expect(schema.safeParse({ decision: 'confirm-live', source: 'model' }).success).toBe(false);
  expect(schema.safeParse({ decision: 'confirm-live', extra: true }).success).toBe(false);
  try {
    const first = await createAppServices(options);
    try {
      const update = INVOKE_SCHEMAS['settings:global-update'].parse({
        patch: { computerUse: { codex: true, skydivePolicy: 'always-live' } },
      });
      await expect(first.handlers.invoke['settings:global-update'](update)).resolves.toMatchObject({ ok: true });
    } finally {
      await first.dispose();
    }
    const second = await createAppServices(options);
    try {
      await expect(second.handlers.invoke['settings:global-read']({})).resolves.toMatchObject({
        settings: { computerUse: { codex: true, skydivePolicy: 'always-live' } },
      });
      const invoke = second.handlers.invoke['computer-use:skydive-confirm'];
      await expect(invoke({ decision: 'confirm-live', source: 'model' as never })).resolves.toMatchObject({
        ok: false, reason: 'invalid-origin',
      });
      second.handlers.send['chain:estop']({ active: true });
      for (const decision of ['confirm-live', 'fallback-diff', 'resume-after-override'] as const) {
        await expect(invoke(schema.parse({ decision }))).resolves.toMatchObject({
          ok: false, reason: 'estop', state: { skydive: { mode: 'stopped' } },
        });
      }
    } finally {
      await second.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('오버레이 코어는 입력 원문을 전달하지 않는다', () => {
  const channel = createActionOverlayChannel();
  const listener = vi.fn();
  channel.subscribe(listener);
  const secret = '비밀🙂';
  channel.emitActionPreview({ name: 'desktop_type', text: secret });
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({ label: '텍스트 입력 (3자)' }));
  expect(JSON.stringify(listener.mock.calls)).not.toContain(secret);
});
