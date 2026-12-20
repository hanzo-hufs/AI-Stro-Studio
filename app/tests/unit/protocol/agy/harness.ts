import type { DriverStartRequest, DriverStartResult, NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import type { DriverLogEntry } from '../../../../src/main/protocol/core/errors';
import { createAgyAcpDriver, type AgyAcpDriver, type AgyAcpDriverDeps } from '../../../../src/main/protocol/drivers/agy-acp';
import { AGY_CWD, AGY_HOME, SESSION_A, initializeResult, rpcError, rpcResult, sessionConfig, sessionUpdate, type Frame } from '../../../fixtures/protocol/agy/wire-samples';
import { FakeChild, createFakeSpawn, type SpawnCall } from '../core/fake-child';

export const APP_SESSION = 'app-session-agy';

export function startRequest(overrides: Partial<DriverStartRequest> = {}): DriverStartRequest {
  return { sessionId: APP_SESSION, role: 'Head', cwd: AGY_CWD, selection: null, permissionMode: 'ask', resume: null, ...overrides };
}

export interface AgyHarness {
  readonly driver: AgyAcpDriver;
  readonly child: FakeChild;
  readonly calls: SpawnCall[];
  readonly events: NormalizedChatEvent[];
  readonly killed: number[];
  readonly logs: DriverLogEntry[];
}

/** 실제 agy를 띄우지 않는 드라이버. 자식 프로세스는 `FakeChild`다. */
export function createAgyHarness(overrides: Partial<AgyAcpDriverDeps> = {}): AgyHarness {
  const child = new FakeChild();
  const fake = createFakeSpawn(child);
  const killed: number[] = [];
  const logs: DriverLogEntry[] = [];
  let counter = 0;
  const driver = createAgyAcpDriver({
    command: 'C:\\tools\\agy.exe',
    probeVersion: async () => 'agy 1.5.30',
    baseEnv: { Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' },
    registryPathDirs: [],
    platform: 'win32',
    homeDir: AGY_HOME,
    spawn: fake.spawn,
    killTree: async (pid) => {
      killed.push(pid);
    },
    now: () => new Date('2026-12-14T05:00:00.000Z'),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    },
    timeouts: { handshakeMs: 300, requestMs: 300, loadMs: 300, closeGraceMs: 40, killWaitMs: 40 },
    log: (entry) => logs.push(entry),
    ...overrides,
  });
  const events: NormalizedChatEvent[] = [];
  driver.onEvent((event) => events.push(event));
  return { driver, child, calls: fake.calls, events, killed, logs };
}

export const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** 조건이 참이 될 때까지 이벤트 루프를 돌린다(타이머도 돈다). 2초 안에 안 되면 실패다. */
export async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await tick();
  }
  if (check()) return;
  throw new Error(`조건을 기다리다 포기했습니다: ${label}`);
}

/** 드라이버가 stdin으로 보낸 모든 메시지(보낸 순서). */
export function sent(child: FakeChild): Frame[] {
  return child.sentMessages();
}

/** 드라이버가 보낸 요청(`id`가 있는 것). */
export function requests(child: FakeChild, method?: string): Frame[] {
  return sent(child).filter((frame) => typeof frame['method'] === 'string' && frame['id'] !== undefined && (method === undefined || frame['method'] === method));
}

/** 드라이버가 보낸 알림(`id`가 없는 것). */
export function notifications(child: FakeChild, method?: string): Frame[] {
  return sent(child).filter((frame) => typeof frame['method'] === 'string' && frame['id'] === undefined && (method === undefined || frame['method'] === method));
}

/** 드라이버가 CLI의 요청에 보낸 응답. */
export function responses(child: FakeChild): Frame[] {
  return sent(child).filter((frame) => frame['method'] === undefined);
}

export function methodsSent(child: FakeChild): string[] {
  return sent(child)
    .map((frame) => frame['method'])
    .filter((method): method is string => typeof method === 'string');
}

export function params(frame: Frame | undefined): Record<string, unknown> {
  return (frame?.['params'] ?? {}) as Record<string, unknown>;
}

/** n번째(0부터) `method` 요청이 나갈 때까지 기다렸다가 결과로 답한다. 답한 요청의 id를 돌려준다. */
export async function answer(child: FakeChild, method: string, result: unknown, index = 0): Promise<unknown> {
  await waitFor(() => requests(child, method).length > index, `${method} 요청 #${index}`);
  const request = requests(child, method)[index];
  if (!request) throw new Error(`${method} 요청이 없습니다.`);
  child.emitLine(rpcResult(request['id'] as number, result));
  return request['id'];
}

export async function answerError(child: FakeChild, method: string, code: number, message: string, index = 0): Promise<unknown> {
  await waitFor(() => requests(child, method).length > index, `${method} 요청 #${index}`);
  const request = requests(child, method)[index];
  if (!request) throw new Error(`${method} 요청이 없습니다.`);
  child.emitLine(rpcError(request['id'] as number, code, message));
  return request['id'];
}

export function emitUpdates(child: FakeChild, sessionId: string, updates: readonly Frame[]): void {
  for (const update of updates) child.emitLine(sessionUpdate(sessionId, update));
}

export interface StartOptions {
  /** 이어받기 때 `session/load` 응답 전에 흘려 줄 과거 기록. */
  readonly history?: readonly Frame[];
  readonly loadModel?: string;
  readonly loadMode?: string;
}

/** `start()`를 부르고 `initialize`(이어받기면 `session/load`·`set_mode`·`set_model`) 응답을 흉내 낸다. */
export async function startAgy(h: AgyHarness, request: DriverStartRequest = startRequest(), options: StartOptions = {}): Promise<DriverStartResult> {
  const started = h.driver.start(request);
  // 응답을 흉내 내기 전에 실패해도 처리되지 않은 거부로 남지 않게 한다. 결과는 아래 `await started`가 그대로 전한다.
  started.catch(() => undefined);
  await answer(h.child, 'initialize', initializeResult());
  if (request.resume !== null) {
    await waitFor(() => requests(h.child, 'session/load').length === 1, 'session/load 요청');
    emitUpdates(h.child, request.resume, options.history ?? []);
    await answer(h.child, 'session/load', sessionConfig(request.resume, options.loadModel, options.loadMode));
    await answer(h.child, 'session/set_mode', {});
    if (request.selection !== null) await answer(h.child, 'session/set_model', {});
  }
  return started;
}

export interface OpenedTurn {
  readonly turnId: string;
  readonly promptId: unknown;
}

/**
 * 새 대화의 첫 입력을 보내고 `session/new`·`set_mode`(·`set_model`) 응답을 흉내 낸 뒤 `session/prompt`가 나갈 때까지 기다린다.
 * 대화가 이미 있으면 `session/prompt`만 기다린다.
 */
export async function sendTurn(h: AgyHarness, text = '작업을 시작해', options: { withModel?: boolean; promptIndex?: number } = {}): Promise<OpenedTurn> {
  const promptIndex = options.promptIndex ?? requests(h.child, 'session/prompt').length;
  // 드라이버는 `session/new`를 동기적으로 보낸다. 대화가 아직 없는지는 부르기 전에 판단한다.
  const fresh = promptIndex === 0 && requests(h.child, 'session/new').length === 0 && requests(h.child, 'session/load').length === 0;
  const result = h.driver.sendTurn([{ type: 'text', text }], 'user');
  result.catch(() => undefined);
  if (fresh) {
    await answer(h.child, 'session/new', sessionConfig(SESSION_A));
    await answer(h.child, 'session/set_mode', {});
    if (options.withModel === true) await answer(h.child, 'session/set_model', {});
  }
  const accepted = await result;
  if (!accepted.accepted) throw new Error(`입력이 거부됐습니다: ${accepted.reason}`);
  await waitFor(() => requests(h.child, 'session/prompt').length > promptIndex, 'session/prompt 요청');
  return { turnId: accepted.turnId, promptId: requests(h.child, 'session/prompt')[promptIndex]?.['id'] };
}

/** 시작하고 첫 입력까지 보낸 상태를 만든다. */
export async function startAndSend(h: AgyHarness, text = '작업을 시작해'): Promise<OpenedTurn> {
  await startAgy(h);
  return sendTurn(h, text);
}

export function finishPrompt(h: AgyHarness, promptId: unknown, result: unknown): void {
  h.child.emitLine(rpcResult(promptId as number, result));
}

export function ofType<T extends NormalizedChatEvent['type']>(events: readonly NormalizedChatEvent[], type: T): Extract<NormalizedChatEvent, { type: T }>[] {
  return events.filter((event): event is Extract<NormalizedChatEvent, { type: T }> => event.type === type);
}

export function types(events: readonly NormalizedChatEvent[]): string[] {
  return events.map((event) => event.type);
}
