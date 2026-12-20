import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAwayMonitor } from '../../../src/main/away/away-monitor';
import { createChainEngine } from '../../../src/main/chain-engine/engine';
import { createDispatchQueue, dispatchQueueStorage } from '../../../src/main/ipc/dispatch-queue';
import { createSafetyClassifier } from '../../../src/main/failover/safety-classifier';
import { createDiscordGateway, type WsEvent, type WsLike } from '../../../src/main/remote-approval/discord/gateway';
import { createRestartCheckDelivery } from '../../../src/main/restart/delivery';
import type { RestartCheckReport } from '../../../src/main/restart/report';
import { createShutdownController } from '../../../src/main/shutdown/controller';
import { ShutdownOrchestrator } from '../../../src/main/shutdown/orchestrator';
import { createProgressReportRelay } from '../../../src/main/chat/progress-report-relay';
import { createBlockerPingRelay } from '../../../src/main/chat/blocker-ping';
import { createReportReminder } from '../../../src/main/ipc/report-reminder';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('TASK-390 stability batch B regressions', () => {
  it('B02: restart/delivery skips onSent after close() and absorbs onSent throw', async () => {
    let resolveSend!: (value: 'accepted' | 'blocked' | 'rejected') => void;
    const onSent = vi.fn(() => { throw new Error('Object has been destroyed'); });
    const delivery = createRestartCheckDelivery({
      send: () => new Promise(resolve => { resolveSend = resolve; }),
      onSent,
    });
    const report: RestartCheckReport = { id: 'r1', count: 1, text: 'hello' };
    delivery.queue('p1', report);
    await Promise.resolve();
    delivery.close();
    resolveSend('accepted');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(onSent).not.toHaveBeenCalled();

    const throwingOnSent = vi.fn(() => { throw new Error('destroyed'); });
    const delivery2 = createRestartCheckDelivery({
      send: async () => 'accepted',
      onSent: throwingOnSent,
    });
    delivery2.queue('p2', { id: 'r2', count: 2, text: 'world' });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(throwingOnSent).toHaveBeenCalledWith(2);
    delivery2.removeProject('p2');
    delivery2.close();
  });

  it('B04: dispatchQueueStorage quarantines corrupt file as .corrupt-* and recovers empty list', async () => {
    const dir = await makeTempDir('ai-stro-dq-');
    const file = path.join(dir, 'dispatch-queue.json');
    await writeFile(file, '{corrupt json', 'utf8');
    const storage = dispatchQueueStorage(dir);
    const items = await storage.load();
    expect(items).toEqual([]);
    const files = await readdir(dir);
    expect(files.some(name => name.startsWith('dispatch-queue.json.corrupt-'))).toBe(true);

    const onError = vi.fn();
    const queue = createDispatchQueue({
      storage,
      runner: {
        rolePending: () => false,
        taskError: () => null,
        validate: async () => ({ error: 'no-task' }),
        run: async () => ({ outcome: 'rejected', response: { ok: false, sessionId: null, error: 'skip' } }),
      } as never,
      roleState: () => ({ state: 'IDLE_PROMPT', acting: false, ready: true, sessionId: 's1', approvalCount: 0, sending: false }),
      isPaused: () => false,
      notice: () => undefined,
      onError,
    });
    await queue.flush();
    expect(onError).not.toHaveBeenCalled();
    queue.dispose();
  });

  it('B08: discord gateway resets resumeUrl/sessionId/sequence after 3 consecutive failures', async () => {
    const timers: (() => void)[] = [];
    const urls: string[] = [];
    let sockets: FakeWs[] = [];

    class FakeWs implements WsLike {
      private readonly listeners = new Map<string, ((event: WsEvent) => void)[]>();
      send(): void { /* noop */ }
      close(): void { /* noop */ }
      addEventListener(type: 'message' | 'close', listener: (event: WsEvent) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
      }
      emit(type: 'message' | 'close', event: WsEvent): void {
        for (const fn of this.listeners.get(type) ?? []) fn(event);
      }
    }

    const gateway = createDiscordGateway({
      token: 'tok',
      getUrl: async () => 'wss://gateway.discord.gg',
      createWebSocket: url => {
        urls.push(url);
        const ws = new FakeWs();
        sockets.push(ws);
        return ws;
      },
      setTimer: fn => {
        timers.push(fn);
        return () => {
          const idx = timers.indexOf(fn);
          if (idx >= 0) timers.splice(idx, 1);
        };
      },
      random: () => 0,
      onInteraction: () => undefined,
    });

    gateway.start();
    await Promise.resolve();
    const first = sockets[0]!;
    first.emit('message', {
      data: JSON.stringify({
        op: 0,
        t: 'READY',
        s: 7,
        d: { session_id: 'sess-1', resume_gateway_url: 'wss://resume.discord.gg', application: { id: 'a' }, user: { id: 'u' } },
      }),
    });
    expect(gateway.state()).toBe('ready');

    // Trigger 3 consecutive non-fatal closes (1006)
    for (let i = 0; i < 3; i += 1) {
      sockets[sockets.length - 1]!.emit('close', { code: 1006 });
      const next = timers.pop();
      next?.();
      await Promise.resolve();
    }

    // After 3 failures, sessionId/resumeUrl should have been reset so the 4th socket uses base gateway URL.
    expect(urls.length).toBe(4);
    expect(urls[1]).toContain('wss://resume.discord.gg');
    expect(urls[2]).toContain('wss://resume.discord.gg');
    expect(urls[3]).toContain('wss://gateway.discord.gg');
    gateway.stop();
  });

  it('B10: shutdown controller refuses duplicate forceQuit after quit step is done', async () => {
    const quit = vi.fn();
    const files = {
      read: async () => null,
      writeAtomic: async () => undefined,
      writeAtomicSync: () => undefined,
    };
    const controller = createShutdownController({
      session: {
        list: () => [],
        interrupt: async () => undefined,
        saveResumable: async () => undefined,
        stop: async () => undefined,
      },
      head: { requestSummary: async () => null, notifyResume: async () => false },
      hooks: { cleanupPreview: async () => undefined, cleanupServices: async () => undefined, quit },
      projectRoot: () => null,
      fallbackDir: os.tmpdir(),
      hasOpenSessions: () => false,
      onProgress: () => undefined,
      files,
    });
    const first = controller.start(true);
    expect(first.started).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(quit).toHaveBeenCalledTimes(1);
    const second = controller.start(true);
    expect(second.started).toBe(false);
    expect(quit).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('B10: orchestrator cancel clears restart resume sidecar immediately', async () => {
    const writes: Record<string, string> = {};
    const files = {
      read: async () => null,
      writeAtomic: async (file: string, content: string) => { writes[file] = content; },
      writeAtomicSync: (file: string, content: string) => { writes[file] = content; },
    };
    const orch = new ShutdownOrchestrator({
      session: {
        list: () => [{ key: 'h1', role: 'Head', dept: 'Head', ai: 'claude', state: 'IDLE_PROMPT', taskId: null, lastStep: null, queuedCount: 0, pendingApprovals: 0, pendingChoices: 0 }],
        interrupt: async () => undefined,
        saveResumable: async () => undefined,
        stop: async () => undefined,
      },
      head: {
        requestSummary: () => new Promise(() => undefined), // hangs until cancelled
        notifyResume: async () => false,
      },
      files,
      hooks: { cleanupPreview: async () => undefined, cleanupServices: async () => undefined, quit: () => undefined },
      paths: { handover: 'handover.md', forcedMarker: 'forced.json', resumeSidecar: 'resume.json' },
    });
    orch.start();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(orch.cancel()).toEqual({ ok: true });
    const result = await orch.whenDone();
    expect(result.flow).toBe('cancelled');
    expect(writes['resume.json']).toBeUndefined();
  });

  it('B16: safety classifier invalidateAll aborts active runner signal', async () => {
    let capturedSignal!: AbortSignal;
    let aborted = false;
    const classifier = createSafetyClassifier({
      getPlans: () => ({ claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro' }),
      runner: (_req, signal) => new Promise((_resolve, reject) => {
        capturedSignal = signal;
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      }),
    });
    const pending = classifier.classify({
      cli: 'claude',
      role: 'Body',
      reasons: [],
      event: { approvalId: 'a1', sessionId: 's1', turnId: 't1', kind: 'shell', title: 'Run echo', detail: 'echo hi', toolName: null, changes: [], gateRules: [], options: [] },
      lastUserPrompt: 'run echo hi',
      webTainted: false,
    } as never);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(capturedSignal.aborted).toBe(false);
    classifier.invalidateAll();
    const res = await pending;
    expect(aborted).toBe(true);
    expect(res.reason).toBe('invalidated');
  });

  it('B18: chain engine clears observations on estop(true) so event can fire again after resume', () => {
    const onGate = vi.fn();
    const engine = createChainEngine({
      readSnapshot: taskId => ({
        projectId: 'p1',
        taskId,
        planRev: 1,
        digest: 'a'.repeat(64),
        sessionId: 's1',
        role: 'Head',
        sessionState: 'IDLE_PROMPT',
        reviewVerified: true,
        facts: { overall: '완료', reportState: 'COMPLETE', questionCount: 1 },
      }),
      notify: () => undefined,
      onGate,
    });
    engine.observeHub({ type: 'report.state', taskId: 'TASK-001', state: 'COMPLETE', overall: '완료', section6Questions: 1 } as never);
    expect(onGate).toHaveBeenCalledTimes(1);
    engine.estop(true);
    engine.estop(false);
    engine.observeHub({ type: 'report.state', taskId: 'TASK-001', state: 'COMPLETE', overall: '완료', section6Questions: 1 } as never);
    expect(onGate).toHaveBeenCalledTimes(2);
    engine.clearProject('p1');
    engine.dispose();
  });

  it('B19: away monitor isolates unsubscribe throws during dispose and stops polling', () => {
    const onError = vi.fn();
    const scheduled: (() => void)[] = [];
    const monitor = createAwayMonitor({
      now: () => 1_000,
      power: {
        onLockScreen: () => () => { throw new Error('lock unsub fail'); },
        onUnlockScreen: () => () => { /* must still run */ },
        onLidClose: () => () => { /* must still run */ },
        onLidOpen: () => () => { /* must still run */ },
        getSystemIdleState: () => 'active',
      },
      schedule: fn => {
        scheduled.push(fn);
        return () => undefined;
      },
      commit: async () => undefined,
      onError,
    });
    monitor.start(undefined);
    expect(() => monitor.dispose()).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    const countAfterDispose = scheduled.length;
    scheduled[scheduled.length - 1]?.();
    expect(scheduled.length).toBe(countAfterDispose);
  });

  it('B23: relays and reminder support clearProject cleanup', () => {
    const progress = createProgressReportRelay();
    progress.ingestBody({
      sessionId: 's1', projectId: 'p1', roleKey: 'role-1', dept: 'Dev', cli: 'claude',
      text: '<!-- PROGRESS-REPORT: {"taskId":"TASK-001","stage":"s","editedFiles":[],"remaining":"r","blocked":false} -->',
    });
    expect(() => progress.clearProject('p1')).not.toThrow();

    const pings = createBlockerPingRelay();
    pings.ingest({
      projectId: 'p1', roleKey: 'role-1', dept: 'Dev',
      text: '<!-- BLOCKED: {"taskId":"TASK-001","reason":"r","need":"n"} -->',
    });
    expect(pings.list('p1').length).toBe(1);
    pings.clearProject('p1');
    expect(pings.list('p1').length).toBe(0);

    const reminder = createReportReminder({
      isStopped: () => false,
      isIdle: () => true,
      isComplete: () => false,
      send: () => undefined,
    });
    expect(() => reminder.clearProject('p1')).not.toThrow();
    reminder.dispose();
  });

  it('B04 check: keeps file clean after load()', async () => {
    const dir = await makeTempDir('ai-stro-dq-valid-');
    const storage = dispatchQueueStorage(dir);
    await storage.save([]);
    const content = await readFile(path.join(dir, 'dispatch-queue.json'), 'utf8');
    expect(JSON.parse(content)).toEqual([]);
  });
});
