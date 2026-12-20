/**
 * TASK-353: v1.8.0 Wave 2 1차 보안 하드닝.
 * audit-log full-access · allowed-window 디코이 · DESKTOP_KEYS · control-lease · atomic-file EPERM · grok-acp 백그라운드 안내.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import {
  computerUseLeaseDenial, createComputerUseControlGuard, parseComputerUseLease, readComputerUseLeaseSync,
  type ComputerUseLeasePayload,
} from '../../../src/main/computer-use/control-guard';
import { isAllowedWindow, isInstalledAppExecutable, type WindowRecord } from '../../../src/main/computer-use/allowed-window';
import { createDesktopMcpServer } from '../../../src/main/computer-use/mcp-server';
import { DESKTOP_KEYS, LEASE_HELD_MESSAGE, LEASE_NOT_GRANTED_MESSAGE } from '../../../src/main/computer-use/types';
import { ATOMIC_RENAME_RETRY_MS, renameWithRetry } from '../../../src/main/projects/atomic-file';
import { startGrokHookBridge, type GrokHookBridge } from '../../../src/main/grok';
import {
  GROK_BACKGROUND_TASK_NOTICE, GrokAcpDriver, grokUpdateLooksLikeBackgroundTask,
  type GrokAcpDriverDeps,
} from '../../../src/main/protocol';
import type { ComputerUseGrantState, ComputerUseHolder } from '../../../contracts/ipc-channels';
import type { DriverStartRequest, NormalizedChatEvent } from '../../../contracts/protocol-engine';

const holder = (sessionId: string, over: Partial<ComputerUseHolder> = {}): ComputerUseHolder => ({
  sessionId, projectId: 'p1', roleKey: 'B-06', dept: '백엔드', cli: 'grok', acquiredAt: '2026-12-20T00:00:00.000Z', ...over,
});
const grant = (sessionId: string, over: Partial<ComputerUseGrantState> = {}): ComputerUseGrantState => ({
  sessionId, projectId: 'p1', roleKey: 'B-06', dept: '백엔드', cli: 'grok', taskId: 'TASK-353', grantedAt: '2026-12-20T00:00:01.000Z', ...over,
});

describe('REQ-1 audit-log full-access', () => {
  const meta = {
    kind: 'chat', at: '2026-12-20T00:00:00.000Z', sessionId: '00000000-0000-4000-8000-000000000353',
    approvalId: '0', cli: 'claude', rank: 'Body', approvalKind: 'tool',
  };

  it('mode·decidedBy 화이트리스트에 full-access를 남긴다', () => {
    expect(sanitizeAuditRecord({
      ...meta, action: 'proactive-auto-approve', route: 'auto', mode: 'full-access', decidedBy: 'full-access',
    })).toMatchObject({ mode: 'full-access', decidedBy: 'full-access', action: 'proactive-auto-approve' });
  });

  it('approval-decide가 decidedBy:full-access를 복사한다', () => {
    expect(sanitizeAuditRecord({
      ...meta, action: 'approval-decide', decision: 'allow', route: 'auto', ok: true, decidedBy: 'full-access',
    })).toMatchObject({ action: 'approval-decide', decidedBy: 'full-access', ok: true });
  });
});

describe('REQ-1 allowed-window 디코이 · DESKTOP_KEYS', () => {
  const ctx = { selfPid: 100, selfExe: 'C:\\app\\AI-Stro.exe' };
  const win = (over: Partial<WindowRecord> & Pick<WindowRecord, 'title' | 'hwnd'>): WindowRecord => ({
    x: 0, y: 0, width: 800, height: 600, pid: 100, exePath: ctx.selfExe, parentPid: 1, zOrder: 0, ...over,
  });

  it('임의 경로 ai-stro.exe는 거부하고 설치 경로만 허용한다', () => {
    expect(isInstalledAppExecutable('C:\\Users\\dev\\AppData\\Local\\Programs\\AI-Stro\\AI-Stro.exe')).toBe(true);
    expect(isInstalledAppExecutable('C:\\tmp\\ai-stro.exe')).toBe(false);
    expect(isAllowedWindow(win({ title: 'AI-Stro', hwnd: 'd', pid: 9, exePath: 'C:\\Downloads\\ai-stro.exe' }), ctx, new Map())).toBe(false);
  });

  it('DESKTOP_KEYS에 Alt+Tab이 없다', () => {
    expect(DESKTOP_KEYS).not.toContain('Alt+Tab');
    expect([...DESKTOP_KEYS]).toContain('Enter');
  });
});

describe('REQ-2 control-lease 타 세션·손상 fail-closed', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHEsAAAAASUVORK5CYII=';
  const rpc = (method: string, params: object = {}, id: number | string = 0) => JSON.stringify({ jsonrpc: '2.0', method, id, params });
  const initialized = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });

  it('리스 환경변수가 없으면 조작 도구가 그대로 실행된다', async () => {
    const backend = {
      screenshot: vi.fn(async () => PNG), listWindows: vi.fn(async () => []),
      click: vi.fn(async () => undefined), type: vi.fn(async () => undefined),
      key: vi.fn(async () => undefined), scroll: vi.fn(async () => undefined),
    };
    const server = createDesktopMcpServer({ backend, isEstopActive: async () => false });
    await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
    await server.handleLine(initialized);
    expect(await server.handleLine(rpc('tools/call', { name: 'desktop_click', arguments: { x: 1, y: 1 } }))).toMatchObject({ result: { isError: false } });
    expect(backend.click).toHaveBeenCalledTimes(1);
  });

  it('타 세션 점유·손상 JSON은 조작을 거부하고 캡처는 막지 않는다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-lease-'));
    const leaseFile = path.join(dir, 'control-lease.json');
    try {
      await writeFile(leaseFile, `${JSON.stringify({
        sessionId: 's-other', projectId: 'p1', cli: 'claude', updatedAt: '2026-12-20T00:00:00.000Z', granted: true,
      })}\n`);
      expect(await computerUseLeaseDenial(leaseFile, 's-mine')).toBe(LEASE_HELD_MESSAGE);
      await writeFile(leaseFile, '{not-json');
      expect(await computerUseLeaseDenial(leaseFile, 's-mine')).toBe(LEASE_HELD_MESSAGE);
      expect(parseComputerUseLease('{not-json')).toBeNull();
      // SEC-01(TASK-382): 리스 파일 부재(ENOENT)도 fail-closed로 거부한다.
      expect(await computerUseLeaseDenial(path.join(dir, 'missing.json'), 's-mine')).toBe(LEASE_NOT_GRANTED_MESSAGE);

      const backend = {
        screenshot: vi.fn(async () => PNG), listWindows: vi.fn(async () => []),
        click: vi.fn(async () => undefined), type: vi.fn(async () => undefined),
        key: vi.fn(async () => undefined), scroll: vi.fn(async () => undefined),
      };
      const server = createDesktopMcpServer({
        backend, isEstopActive: async () => false,
        checkLease: () => computerUseLeaseDenial(leaseFile, 's-mine'),
      });
      await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
      await server.handleLine(initialized);
      const click = await server.handleLine(rpc('tools/call', { name: 'desktop_click', arguments: { x: 1, y: 1 } }));
      expect(click).toMatchObject({ result: { isError: true, content: [{ text: LEASE_HELD_MESSAGE }] } });
      expect(backend.click).not.toHaveBeenCalled();
      expect(await server.handleLine(rpc('tools/call', { name: 'desktop_screenshot', arguments: {} }))).toMatchObject({ result: { isError: false } });
      expect(backend.screenshot).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('같은 세션이면 통과하고, grant 시 리스 파일을 원자 기록·회수 시 삭제한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-lease-file-'));
    const leaseFile = path.join(dir, 'control-lease.json');
    try {
      const guard = createComputerUseControlGuard({
        isEstopActive: () => false, leaseFilePath: leaseFile,
        now: () => new Date('2026-12-20T00:00:02.000Z'),
      });
      guard.tryAcquireLock(holder('s-mine'));
      guard.grantOnce(grant('s-mine'), 'user-click');
      const written = readComputerUseLeaseSync(leaseFile);
      expect(written).toEqual({
        sessionId: 's-mine', projectId: 'p1', cli: 'grok', updatedAt: '2026-12-20T00:00:02.000Z', granted: true,
      } satisfies ComputerUseLeasePayload);
      expect(await computerUseLeaseDenial(leaseFile, 's-mine')).toBeNull();
      guard.onTurnFinished('s-mine');
      expect(readComputerUseLeaseSync(leaseFile)).toBeNull();
      guard.tryAcquireLock(holder('s-mine'));
      guard.grantOnce(grant('s-mine'), 'user-click');
      guard.dispose();
      expect(readComputerUseLeaseSync(leaseFile)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('REQ-3 atomic-file EPERM 재시도', () => {
  it('rename EPERM 후 백오프로 복구한다', async () => {
    let attempts = 0;
    await renameWithRetry('from.tmp', 'QUOTA_STATE.json', async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('EPERM') as NodeJS.ErrnoException;
        error.code = 'EPERM';
        throw error;
      }
    });
    expect(attempts).toBe(2);
    expect(ATOMIC_RENAME_RETRY_MS).toEqual([40, 120, 240]);
  });

  it('EPERM이 아닌 오류는 재시도하지 않는다', async () => {
    let attempts = 0;
    const error = new Error('ENOENT') as NodeJS.ErrnoException;
    error.code = 'ENOENT';
    await expect(renameWithRetry('from.tmp', 'missing.json', async () => {
      attempts += 1;
      throw error;
    })).rejects.toMatchObject({ code: 'ENOENT' });
    expect(attempts).toBe(1);
  });
});

describe('REQ-3 grok-acp 백그라운드 안내', () => {
  it('BackgroundTaskStarted·running 상태를 감지한다', () => {
    expect(grokUpdateLooksLikeBackgroundTask({ status: 'running' })).toBe(true);
    expect(grokUpdateLooksLikeBackgroundTask({ rawOutput: { event: 'BackgroundTaskStarted' } })).toBe(true);
    expect(grokUpdateLooksLikeBackgroundTask({ status: 'completed', rawOutput: 'ok' })).toBe(false);
  });

  const MOCK_ACP = String.raw`'use strict';
const readline = require('node:readline');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 'sess-1', update: u } });
let promptId = null;
function finish(stopReason) { send({ id: promptId, result: { stopReason, usage: { inputTokens: 1, outputTokens: 1 } } }); }
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') return send({ id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === 'session/new') return send({ id: msg.id, result: { sessionId: 'sess-1' } });
  if (msg.method === 'session/prompt') {
    promptId = msg.id;
    update({ sessionUpdate: 'tool_call', toolCallId: 'bg1', title: '작업', kind: 'execute', rawInput: { BackgroundTaskStarted: true } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'bg1', status: 'running', rawOutput: 'BackgroundTaskStarted' });
    return finish('end_turn');
  }
});
`;

  let scratch: string;
  const drivers: GrokAcpDriver[] = [];
  const bridges: GrokHookBridge[] = [];

  beforeEach(async () => {
    scratch = await mkdtemp(path.join(os.tmpdir(), 'aistro-v18-grok-'));
  });
  afterEach(async () => {
    await Promise.all(drivers.splice(0).map((driver) => driver.close().catch(() => undefined)));
    await Promise.all(bridges.splice(0).map((bridge) => bridge.close().catch(() => undefined)));
    await rm(scratch, { recursive: true, force: true });
  });

  it('미완료 백그라운드 도구가 남은 채 session/prompt가 끝나면 안내 후 turn.completed를 낸다', async () => {
    const workspace = path.join(scratch, 'workspace');
    const profileDir = path.join(scratch, 'userData', 'grok-profile');
    const fakeHome = path.join(scratch, 'home');
    await mkdir(workspace, { recursive: true });
    await mkdir(path.join(fakeHome, '.grok'), { recursive: true });
    const mockPath = path.join(scratch, 'mock-acp.cjs');
    await writeFile(mockPath, MOCK_ACP, 'utf8');
    const hostEnv = { ...process.env };
    delete hostEnv.AISTRO_GROK_BRIDGE_URL;
    delete hostEnv.AISTRO_GROK_BRIDGE_TOKEN;
    const driver = new GrokAcpDriver({
      command: process.execPath,
      args: [mockPath],
      probeVersion: async () => 'grok 0.5.0',
      profileDir,
      baseEnv: hostEnv,
      profile: { homeDir: fakeHome },
      timeouts: { handshakeMs: 5_000, requestMs: 5_000, closeGraceMs: 500, killWaitMs: 1_000 },
      startBridge: async (options) => {
        const bridge = await startGrokHookBridge(options);
        bridges.push(bridge);
        return bridge;
      },
    } satisfies GrokAcpDriverDeps);
    drivers.push(driver);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((event) => events.push(event));
    const start: DriverStartRequest = {
      sessionId: 'app-session-353', role: 'Body', cwd: workspace, selection: null, permissionMode: 'ask', resume: null,
    };
    await driver.start(start);
    await driver.sendTurn([{ type: 'text', text: 'BG' }], 'user');
    const deadline = Date.now() + 8_000;
    while (!events.some((event) => event.type === 'turn.completed') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const notices = events.filter((event) => event.type === 'session.notice');
    const completedAt = events.findIndex((event) => event.type === 'turn.completed');
    const noticeAt = events.findIndex((event) => event.type === 'session.notice' && event.text === GROK_BACKGROUND_TASK_NOTICE);
    expect(notices.some((event) => event.type === 'session.notice' && event.text === GROK_BACKGROUND_TASK_NOTICE)).toBe(true);
    expect(noticeAt).toBeGreaterThanOrEqual(0);
    expect(completedAt).toBeGreaterThan(noticeAt);
    expect(events[completedAt]).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
  });
});
