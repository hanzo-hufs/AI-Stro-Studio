/**
 * TASK-288: 허브 중계 메시징 3단 정책 · Blocker Ping · send-mention · roleKey MCP · 외부 MCP 쓰기 하드 6종.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent,
  type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat/chat-service';
import { createBlockerPingRelay, extractBlockerPings } from '../../../src/main/chat/blocker-ping';
import { createProtocolDriverFactory as mockedCreateFactory } from '../../../src/main/chat';
import { createProtocolDriverFactory } from '../../../src/main/chat/driver-factory';
import { evaluateInboundMessage } from '../../../src/main/chat/inbound-policy';
import { ChatStore } from '../../../src/main/chat-store';
import { HARD_BLOCKED_REASONS, triageApproval } from '../../../src/main/failover/approval-triage';
import { evaluateProactiveApproval } from '../../../src/main/failover/proactive-policy';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type AppServicesOptions, type PushFn } from '../../../src/main/ipc/app-services';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';
import type { CreateSessionRequest, SessionInfo } from '../../../src/main/pty/session-manager';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId) => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const AT = '2026-12-19T00:00:00.000Z';
const REF = '00000000-0000-4000-8000-000000000001';
const MCP_PATH = 'C:\\data\\userData\\mcp-configs\\role-abcd1234abcd1234.json';
const PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled',
};

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? REF, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });

  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    const turnId = 'turn-1';
    this.emit({ type: 'user.message', turnId, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId, origin });
    return { accepted: true, turnId } as const;
  });
  readonly interrupt = vi.fn<ProtocolSessionDriver['interrupt']>(async () => undefined);
  readonly decideApproval = vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true);
  readonly setModel = vi.fn<ProtocolSessionDriver['setModel']>(async () => true);
  readonly setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  readonly close = vi.fn<ProtocolSessionDriver['close']>(async (reason) => {
    this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
  });

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(input: ChatEventInput): void { this.bus.emit(input); }

  finish(turnId = 'turn-1'): void {
    this.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null });
  }
}

const idleUser = {
  senderRole: 'user' as const, targetRole: 'body' as const, targetState: 'IDLE_PROMPT' as const,
  estopActive: false, frozen: false, hasPendingApproval: false,
};

function toolEvent(toolName: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's', seq: 1, at: AT, turnId: 't', approvalId: 'a',
    toolCallId: 'c1', toolName, kind: 'tool', title: toolName, detail: '{}',
    changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
}

function factoryAdapters() {
  const adapter = (executableName: string) => ({
    executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
  });
  return new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')],
    ['codex', adapter('codex.cmd')],
    ['agy', adapter('agy.exe')],
    ['copilot', adapter('copilot.cmd')],
  ]);
}

describe('REQ-1 evaluateInboundMessage', () => {
  it('Body→Body 는 DEC-12 로 refused 한다', () => {
    expect(evaluateInboundMessage({
      ...idleUser, senderRole: 'body', targetRole: 'body',
    })).toEqual({ verdict: 'refused', queued: false, reason: 'dec-12-body-to-body-forbidden' });
  });

  it('위조 마커와 E-STOP 비사용자는 refused 한다', () => {
    expect(evaluateInboundMessage({ ...idleUser, forgedMarker: true }))
      .toEqual({ verdict: 'refused', queued: false, reason: 'forged-marker' });
    expect(evaluateInboundMessage({ ...idleUser, senderRole: 'head', estopActive: true }))
      .toEqual({ verdict: 'refused', queued: false, reason: 'estop-active' });
    expect(evaluateInboundMessage({ ...idleUser, senderRole: 'body', targetRole: 'head', estopActive: true }))
      .toEqual({ verdict: 'refused', queued: false, reason: 'estop-active' });
  });

  it('동결·비사용자 승인 대기·E-STOP 사용자는 held 한다', () => {
    expect(evaluateInboundMessage({ ...idleUser, frozen: true }))
      .toEqual({ verdict: 'held', queued: false, reason: 'restructure-frozen' });
    expect(evaluateInboundMessage({ ...idleUser, senderRole: 'head', hasPendingApproval: true }))
      .toEqual({ verdict: 'held', queued: false, reason: 'approval-pending' });
    expect(evaluateInboundMessage({ ...idleUser, estopActive: true }))
      .toEqual({ verdict: 'held', queued: false, reason: 'estop-active' });
  });

  it('유휴·오프라인은 즉시 delivered, 작업 중은 queued delivered 이다', () => {
    expect(evaluateInboundMessage(idleUser))
      .toEqual({ verdict: 'delivered', queued: false, reason: 'immediate' });
    expect(evaluateInboundMessage({ ...idleUser, targetState: 'offline' }))
      .toEqual({ verdict: 'delivered', queued: false, reason: 'immediate' });
    expect(evaluateInboundMessage({ ...idleUser, targetState: 'BUSY' }))
      .toEqual({ verdict: 'delivered', queued: true, reason: 'queued-busy' });
    expect(evaluateInboundMessage({ ...idleUser, targetState: 'STARTING' }))
      .toEqual({ verdict: 'delivered', queued: true, reason: 'queued-busy' });
  });
});

describe('REQ-2 extractBlockerPings · createBlockerPingRelay', () => {
  const ping = '<!-- BLOCKED: {"taskId":"TASK-288","reason":"경로 충돌","need":"Head 결정"} -->';

  it('정상 핑을 추출하고 코드펜스·인라인 백틱 가짜 핑은 무시한다', () => {
    expect(extractBlockerPings(`진행 중\n${ping}\n끝`)).toEqual([
      { taskId: 'TASK-288', reason: '경로 충돌', need: 'Head 결정' },
    ]);
    expect(extractBlockerPings('```\n' + ping + '\n```')).toEqual([]);
    expect(extractBlockerPings('~~~\n' + ping + '\n~~~')).toEqual([]);
    expect(extractBlockerPings('`' + ping + '`')).toEqual([]);
  });

  it('비밀 토큰을 마스킹하고 BiDi 를 정화한다', () => {
    const bidi = `\u202E<!-- BLOCKED: {"taskId":"TASK-288","reason":"키 sk-abcdefghijklmnop 유출","need":"재발급"} -->`;
    const [item] = extractBlockerPings(bidi);
    expect(item?.taskId).toBe('TASK-288');
    expect(item?.reason.includes('sk-abcdefghijklmnop')).toBe(false);
    expect(item?.reason).toContain('[비밀값 마스킹]');
  });

  it('동일 해시 중복을 억제하고 60초 쿨다운을 적용한다', () => {
    let now = 1_000;
    const relay = createBlockerPingRelay({ cooldownMs: 60_000, now: () => now, newId: () => `id-${now}` });
    const input = { projectId: 'p1', roleKey: 'role-4', dept: '보안', text: ping };
    expect(relay.ingest(input)).toHaveLength(1);
    expect(relay.ingest(input)).toHaveLength(0);
    now += 61_000;
    const other = '<!-- BLOCKED: {"taskId":"TASK-288-R1","reason":"다른 이유","need":"다른 결정"} -->';
    expect(relay.ingest({ ...input, text: other })).toHaveLength(1);
    now += 1_000;
    expect(relay.ingest({ ...input, text: other })).toHaveLength(0);
    expect(relay.list('p1')).toHaveLength(2);
    const resolved = relay.resolveForRole('p1', 'role-4');
    expect(resolved.every(item => item.resolved)).toBe(true);
  });
});

describe('REQ-4 proactive-policy 외부 MCP 쓰기 하드 6종', () => {
  it('mcp__github__create_pull_request / mcp__notion__update_page 는 ask-user + external-service-write 이다', () => {
    for (const name of ['mcp__github__create_pull_request', 'mcp__notion__update_page'] as const) {
      const policy = evaluateProactiveApproval({ permissionMode: 'proactive', event: toolEvent(name), workspaceRoot: 'C:\\ws' });
      expect(policy.autoApprove, name).toBe(false);
      expect(policy.reasons, name).toContain('external-service-write');
      expect(HARD_BLOCKED_REASONS.has('external-service-write')).toBe(true);
      const triage = triageApproval({
        permissionMode: 'proactive', event: toolEvent(name), workspaceRoot: 'C:\\ws', cli: 'claude',
      });
      expect(triage.route, name).toBe('user');
      expect(triage.reasons, name).toContain('external-service-write');
    }
  });

  it('local-verify 읽기 도구는 external-service-write 에 걸리지 않는다', () => {
    const name = 'mcp__ai_stro_local_verify__workspace_stats';
    const policy = evaluateProactiveApproval({ permissionMode: 'proactive', event: toolEvent(name), workspaceRoot: 'C:\\ws' });
    expect(policy.reasons).not.toContain('external-service-write');
  });
});

describe('REQ-4 driver-factory 세션 컨텍스트 2번째 인자', () => {
  it('2번째 인자 { projectId, roleKey, workspaceRoot } 가 prepareRoleMcpConfig 에 그대로 전달된다', async () => {
    const seen: Array<{ projectId: string; roleKey: string; workspaceRoot: string; computerUse: boolean }> = [];
    const factory = createProtocolDriverFactory({
      adapters: factoryAdapters() as never,
      resolveExecutable: name => `C:\\bin\\${name}`,
      env: { Path: 'C:\\Windows' },
      homeDir: 'C:\\home',
      platform: 'win32',
      resolveComputerUse: () => false,
      resolveRoleMcpContext: () => ({ projectId: 'fallback', roleKey: '', workspaceRoot: 'C:\\fallback' }),
      prepareRoleMcpConfig: input => {
        seen.push(input);
        return MCP_PATH;
      },
    });
    type WithDeps = { deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } } };
    const driver = factory('claude', { projectId: 'proj-1', roleKey: 'role-4', workspaceRoot: 'C:\\work\\proj' }) as unknown as WithDeps;
    expect(await driver.deps.computerUse?.prepareMcpConfig?.()).toBe(MCP_PATH);
    expect(seen).toEqual([{ projectId: 'proj-1', roleKey: 'role-4', workspaceRoot: 'C:\\work\\proj', computerUse: false }]);

    seen.length = 0;
    const oneArg = factory('claude') as unknown as WithDeps;
    expect(await oneArg.deps.computerUse?.prepareMcpConfig?.()).toBe(MCP_PATH);
    expect(seen).toEqual([{ projectId: 'fallback', roleKey: '', workspaceRoot: 'C:\\fallback', computerUse: false }]);
  });
});

const chatCleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(chatCleanup.splice(0).map(dispose => dispose()));
});

describe('REQ-3 chat-service sessionContext · Body 막힘 핑 콜백', () => {
  it('createDriver 2번째 인자로 projectId/roleKey/workspaceRoot 를 넘기고 Body 턴 텍스트를 콜백한다', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'aistro-hub-msg-'));
    const store = new ChatStore(base);
    const drivers: MockDriver[] = [];
    const createDriver = vi.fn((cli: CliId) => {
      const driver = new MockDriver(cli);
      drivers.push(driver);
      return driver;
    });
    const onBodyAssistantText = vi.fn();
    const terminals = new Map<string, SessionInfo>();
    const service = new ChatService({
      store, createDriver, homeDir: base, fileExists: async () => true,
      getProject: async (projectId) => projectId === 'project-id' ? { dirPath: base, isNew: false } : null,
      terminal: {
        create: (req: CreateSessionRequest): SessionInfo => {
          const info: SessionInfo = { ...req, id: `pty-${terminals.size + 1}`, pid: 1, state: 'IDLE_PROMPT' };
          terminals.set(info.id, info);
          return info;
        },
        kill: async () => undefined,
        get: (id) => terminals.get(id),
      },
      push: () => undefined,
      onBodyAssistantText,
    });
    chatCleanup.push(async () => {
      await service.dispose();
      await rm(base, { recursive: true, force: true });
    });

    const opened = await service.open({
      projectId: 'project-id', roleKey: 'role-4', cli: 'claude', role: 'Body',
      selection: null, resumeMode: 'auto', start: true,
    });
    expect(opened.error).toBeNull();
    expect(createDriver).toHaveBeenCalledWith('claude', {
      projectId: 'project-id', roleKey: 'role-4', workspaceRoot: base, role: 'Body', hasBodyRoles: false,
    });
    const driver = drivers[0]!;
    driver.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'm', delta: '막힘 ' });
    driver.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'm', delta: '핑' });
    driver.finish();
    expect(onBodyAssistantText).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-id', roleKey: 'role-4', rank: 'Body',
    }), '막힘 핑', false);
  });
});

async function boot(extra: Partial<AppServicesOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-hub-ipc-'));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
  vi.mocked(mockedCreateFactory).mockReturnValue((cli: CliId) => new MockDriver(cli));
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  const push = vi.fn<PushFn>();
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push, showNotification: vi.fn(),
    getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    updater: { disabled: true },
    ...extra,
  });
  return {
    root, userDataDir, services, push, invoke: services.handlers.invoke, send: services.handlers.send,
    async close() {
      await services.dispose().catch(() => undefined);
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('REQ-3 chat:send-mention IPC 왕복', () => {
  it('존재하지 않는 부서는 refused, E-STOP 중에는 held, 정상 부서는 delivered 이다', async () => {
    const t = await boot();
    try {
      const dirPath = path.join(t.root, 'office');
      await mkdir(dirPath);
      const created = await t.invoke['project:create']({
        mode: 'open', name: 'office', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '주제', orgPreset: 'A', plans: PLANS,
        roles: [
          { rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
          { rank: 'Body', dept: '보안 감사·백엔드 고속팀', cli: 'claude', model: 'opus', effort: 'high' },
        ],
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const projectId = created.project!.id;

      const missing = await t.invoke['chat:send-mention']({
        projectId, targetRoleKey: 'role-9', text: '@없는부서 확인',
      });
      expect(missing).toEqual({ ok: false, verdict: 'refused', queued: false, targetDept: null, reason: 'unknown-dept' });

      t.send['chain:estop']({ active: true });
      const held = await t.invoke['chat:send-mention']({
        projectId, targetRoleKey: 'role-1', text: '@보안 감사·백엔드 고속팀 확인',
      });
      expect(held).toEqual({
        ok: false, verdict: 'held', queued: false, targetDept: '보안 감사·백엔드 고속팀', reason: 'estop-active',
      });

      t.send['chain:estop']({ active: false });
      const delivered = await t.invoke['chat:send-mention']({
        projectId, targetRoleKey: 'role-1', text: '@보안 감사·백엔드 고속팀 진행해',
      });
      expect(delivered).toEqual({
        ok: true, verdict: 'delivered', queued: false, targetDept: '보안 감사·백엔드 고속팀', reason: null,
      });
    } finally {
      await t.close();
    }
  });
});
