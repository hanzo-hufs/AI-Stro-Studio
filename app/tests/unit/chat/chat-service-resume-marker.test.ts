/**
 * TASK-234 REQ-3: Head 어시스턴트 text.delta만 모아 턴 종료 때 콜백한다. Body·도구 출력은 부르지 않는다.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent,
  type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';
import type { CreateSessionRequest, SessionInfo } from '../../../src/main/pty/session-manager';

const AT = '2026-12-18T00:00:00.000Z';
const KEY = { projectId: 'project-id', roleKey: 'role-0' };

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
    this.bus.on(event => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? '00000000-0000-4000-8000-000000000001', resumed: req.resume !== null, model: 'demo', effort: null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    this.emit({ type: 'user.message', turnId: 'turn-1', origin, text: parts.map(part => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId: 'turn-1', origin });
    return { accepted: true, turnId: 'turn-1' } as const;
  });
  readonly interrupt = vi.fn(async () => undefined);
  readonly decideApproval = vi.fn(async () => true);
  readonly setModel = vi.fn(async () => true);
  readonly setPermissionMode = vi.fn(async () => true);
  readonly close = vi.fn(async () => { this.emit({ type: 'session.exited', reason: 'user-closed', exitCode: 0, signal: null }); });
  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(input: ChatEventInput): void { this.bus.emit(input); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(dispose => dispose()));
});

async function setup() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-resume-marker-'));
  const store = new ChatStore(base);
  const drivers: MockDriver[] = [];
  const seen: { rank: string; text: string }[] = [];
  const createDriver = vi.fn((cli: CliId) => {
    const driver = new MockDriver(cli);
    drivers.push(driver);
    return driver;
  });
  const terminals = new Map<string, SessionInfo>();
  const service = new ChatService({
    store, createDriver, homeDir: base, fileExists: async () => true,
    getProject: async id => id === KEY.projectId ? { dirPath: base, isNew: false } : null,
    terminal: {
      create: (req: CreateSessionRequest): SessionInfo => {
        const info: SessionInfo = { ...req, id: `pty-${terminals.size + 1}`, pid: 1, state: 'IDLE_PROMPT' };
        terminals.set(info.id, info);
        return info;
      },
      kill: async () => undefined,
      get: id => terminals.get(id),
    },
    push: () => undefined,
    audit: () => undefined,
    onHeadAssistantText: (identity, text) => { seen.push({ rank: identity.rank, text }); },
  });
  cleanup.push(async () => { await service.dispose(); await rm(base, { recursive: true, force: true }); });
  return { service, drivers, seen };
}

describe('ChatService onHeadAssistantText', () => {
  it('Head 텍스트 델타만 모아 턴이 끝나면 콜백하고 Body·도구 출력은 무시한다', async () => {
    const { service, drivers, seen } = await setup();
    await service.open({ ...KEY, cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true });
    const head = drivers[0]!;
    head.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'm', delta: '재개 <!-- RESUME-TASKS: TASK-220 -->' });
    head.emit({ type: 'tool.delta', turnId: 'turn-1', toolCallId: 't', stream: 'output', delta: '<!-- RESUME-TASKS: TASK-999 -->' });
    head.emit({ type: 'turn.completed', turnId: 'turn-1', stopReason: 'end_turn', usage: null });
    expect(seen).toEqual([{ rank: 'Head', text: '재개 <!-- RESUME-TASKS: TASK-220 -->' }]);

    await service.open({ projectId: KEY.projectId, roleKey: 'role-1', cli: 'deepseek', role: 'Body', selection: null, resumeMode: 'auto', start: true });
    const body = drivers[1]!;
    body.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'm', delta: '<!-- RESUME-TASKS: TASK-220 -->' });
    body.emit({ type: 'turn.completed', turnId: 'turn-1', stopReason: 'end_turn', usage: null });
    expect(seen).toHaveLength(1);
  });
});
