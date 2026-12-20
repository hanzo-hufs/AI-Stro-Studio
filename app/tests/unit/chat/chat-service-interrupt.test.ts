/**
 * TASK-231(DEC-349) REQ-1·4: `ChatService.interrupt`의 상태별 응답 표 고정.
 * 렌더러가 `interrupted:false`를 사용자에게 알리게 되었으므로, 메인이 어떤 상태에서 false를 돌려주는지와 응답 형태(`{ interrupted }`)를 못 박는다.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent,
  type ProtocolSessionDriver, type SendTurnResult, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';

const AT = '2026-12-18T00:00:00.000Z';
const PID = 'project-id';
let seq = 0;
const refOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  readonly providerRef: string;
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  private turn = 0;
  current = '';

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
    seq += 1;
    this.providerRef = refOf(seq);
  }

  launchSpec(): never { throw new Error('no process'); }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? this.providerRef, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> => {
    this.turn += 1;
    this.current = `${this.cli}-t${this.turn}`;
    this.emit({ type: 'user.message', turnId: this.current, origin, text: parts.map((p) => p.type === 'text' ? p.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId: this.current, origin });
    return { accepted: true, turnId: this.current };
  });
  readonly interrupt = vi.fn<ProtocolSessionDriver['interrupt']>(async () => undefined);
  readonly decideApproval = vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true);
  readonly setModel = vi.fn<ProtocolSessionDriver['setModel']>(async () => true);
  readonly setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  readonly close = vi.fn<ProtocolSessionDriver['close']>(async (reason) => { this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); });
  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(input: ChatEventInput): void { this.bus.emit(input); }
  finish(): void { this.emit({ type: 'turn.completed', turnId: this.current, stopReason: 'end_turn', usage: null }); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

async function setup() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-chat-interrupt-'));
  const drivers: MockDriver[] = [];
  const service = new ChatService({
    store: new ChatStore(base), homeDir: base, fileExists: async () => true,
    createDriver: (cli) => { const d = new MockDriver(cli); drivers.push(d); return d; },
    getProject: async (projectId) => (projectId === PID ? { dirPath: base, isNew: false } : null),
    terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
    push: () => undefined,
    audit: () => undefined,
  });
  cleanup.push(async () => {
    await service.dispose().catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  });
  const r = await service.open({ projectId: PID, roleKey: 'role-0', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true });
  expect(r.error).toBeNull();
  return { service, driver: drivers[0]!, sessionId: r.sessionId! };
}

describe('REQ-1 chat:interrupt 상태별 응답 표 (ChatService.interrupt)', () => {
  it('알 수 없는 세션 ID는 interrupted:false이고 드라이버를 건드리지 않는다', async () => {
    const t = await setup();
    expect(await t.service.interrupt('no-such-session')).toEqual({ interrupted: false });
    expect(t.driver.interrupt).not.toHaveBeenCalled();
  });

  it('유휴(IDLE_PROMPT)에서는 중단할 턴이 없어 interrupted:false다', async () => {
    const t = await setup();
    expect(await t.service.interrupt(t.sessionId)).toEqual({ interrupted: false });
    expect(t.driver.interrupt).not.toHaveBeenCalled();
  });

  it('작업 중(BUSY)이면 드라이버에 중단을 요청하고 정확히 { interrupted: true }를 돌려준다', async () => {
    const t = await setup();
    expect((await t.service.send(t.sessionId, [{ type: 'text', text: '작업' }])).accepted).toBe(true);
    const result = await t.service.interrupt(t.sessionId);
    expect(result).toEqual({ interrupted: true });
    expect(Object.keys(result)).toEqual(['interrupted']);
    expect(t.driver.interrupt).toHaveBeenCalledTimes(1);
  });

  it('턴이 끝난 뒤에는 다시 interrupted:false다(중복 클릭·늦은 클릭)', async () => {
    const t = await setup();
    await t.service.send(t.sessionId, [{ type: 'text', text: '작업' }]);
    expect(await t.service.interrupt(t.sessionId)).toEqual({ interrupted: true });
    t.driver.finish();
    await vi.waitFor(async () => expect(await t.service.interrupt(t.sessionId)).toEqual({ interrupted: false }));
    expect(t.driver.interrupt).toHaveBeenCalledTimes(1);
  });

  it('드라이버가 중단 요청에 응답하지 않아도(성공처럼 반환) 서비스는 접수만 알린다 — 실제 종료 여부는 렌더러가 턴 상태로 감시한다', async () => {
    const t = await setup();
    await t.service.send(t.sessionId, [{ type: 'text', text: '작업' }]);
    t.driver.interrupt.mockImplementation(async () => undefined); // 응답 없음 로그만 남기고 반환하는 드라이버 동작과 같은 모양
    expect(await t.service.interrupt(t.sessionId)).toEqual({ interrupted: true });
  });
});
