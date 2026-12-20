import { describe, expect, it, vi } from 'vitest';
import type { ChatPermissionMode } from '../../../../contracts/protocol-engine';
import { CodexAppServerDriver } from '../../../../src/main/protocol/drivers/codex-app-server';
import { createFakeSpawn, FakeChild } from '../core/fake-child';

const threadId = '00000000-0000-4000-8000-000000000001';
const withStatus = (status: string) => ({ result: { status } });

interface Scenario {
  readonly label: string;
  readonly platform?: NodeJS.Platform;
  readonly mode: ChatPermissionMode;
  readonly readiness?: { result: unknown } | { error: { code: number; message: string } };
  readonly approvalPolicy: 'never' | 'on-request';
  readonly sandbox?: 'workspace-write' | 'read-only';
}

const scenarios: readonly Scenario[] = [
  { label: 'Windows proactive ready', mode: 'proactive', readiness: withStatus('ready'), approvalPolicy: 'never' },
  { label: 'Windows proactive notConfigured', mode: 'proactive', readiness: withStatus('notConfigured'), approvalPolicy: 'on-request' },
  { label: 'Windows proactive updateRequired', mode: 'proactive', readiness: withStatus('updateRequired'), approvalPolicy: 'on-request' },
  { label: 'Windows proactive 상태 누락', mode: 'proactive', readiness: { result: {} }, approvalPolicy: 'on-request' },
  { label: 'Windows proactive 호출 실패', mode: 'proactive', readiness: { error: { code: -32603, message: '준비 상태 확인 실패' } }, approvalPolicy: 'on-request' },
  { label: 'Windows proactive 미지원', mode: 'proactive', readiness: { error: { code: -32601, message: 'Method not found' } }, approvalPolicy: 'on-request' },
  { label: 'Windows ask ready', mode: 'ask', readiness: withStatus('ready'), approvalPolicy: 'on-request' },
  { label: 'Windows accept-edits ready', mode: 'accept-edits', readiness: withStatus('ready'), approvalPolicy: 'on-request' },
  { label: 'Windows plan ready', mode: 'plan', readiness: withStatus('ready'), approvalPolicy: 'on-request', sandbox: 'read-only' },
  { label: '비 Windows proactive', platform: 'linux', mode: 'proactive', approvalPolicy: 'never' },
  { label: '비 Windows ask', platform: 'linux', mode: 'ask', approvalPolicy: 'on-request' },
  { label: '비 Windows accept-edits', platform: 'linux', mode: 'accept-edits', approvalPolicy: 'on-request' },
  { label: '비 Windows plan', platform: 'linux', mode: 'plan', approvalPolicy: 'on-request', sandbox: 'read-only' },
];

async function frame(child: FakeChild, method: string) {
  let request: Record<string, unknown> | undefined;
  await vi.waitFor(() => {
    request = child.sentMessages().find(item => item['method'] === method);
    expect(request).toBeDefined();
  });
  return request!;
}

describe.each(['thread/start', 'thread/resume'] as const)('%s 승인 정책', threadMethod => {
  it.each(scenarios)('$label', async ({ platform = 'win32', mode, readiness, approvalPolicy, sandbox = 'workspace-write' }) => {
    const child = new FakeChild();
    const driver = new CodexAppServerDriver({ command: process.execPath, platform,
      spawn: createFakeSpawn(child).spawn, probeVersion: async () => 'codex-cli 0.172.0' });
    try {
      const starting = driver.start({ sessionId: 'sandbox-test', role: 'Body', cwd: process.cwd(),
        selection: null, permissionMode: mode, resume: threadMethod === 'thread/resume' ? threadId : null });
      void starting.catch(() => undefined);
      const initialize = await frame(child, 'initialize');
      child.emitLine({ id: initialize['id'], result: {} });

      if (platform === 'win32') {
        const request = await frame(child, 'windowsSandbox/readiness');
        child.emitLine({ id: request['id'], ...readiness });
      }
      const thread = await frame(child, threadMethod);
      expect(thread['params']).toMatchObject({ approvalPolicy, sandbox });
      child.emitLine({ id: thread['id'], result: { thread: { id: threadId }, model: 'gpt-6.2-sol' } });
      await expect(starting).resolves.toMatchObject({ resumed: threadMethod === 'thread/resume' });

      const sending = driver.sendTurn([{ type: 'text', text: '샌드박스 정책 테스트' }], 'user');
      void sending.catch(() => undefined);
      const turn = await frame(child, 'turn/start');
      expect(turn['params']).toMatchObject({ approvalPolicy, sandbox });
      child.emitLine({ id: turn['id'], result: { turn: { id: 'sandbox-turn' } } });
      await expect(sending).resolves.toMatchObject({ accepted: true });
      expect(child.sentMessages().filter(item => item['method'] === 'windowsSandbox/readiness')).toHaveLength(platform === 'win32' ? 1 : 0);
    } finally {
      child.exit(0);
      await driver.close('user-closed');
    }
  });
});
