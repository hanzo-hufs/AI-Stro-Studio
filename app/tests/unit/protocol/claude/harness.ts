import type { DriverStartRequest, DriverStartResult, NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import type { DriverLogEntry } from '../../../../src/main/protocol/core/errors';
import {
  createClaudeStreamJsonDriver,
  type ClaudeStreamJsonDriver,
  type ClaudeStreamJsonDriverDeps,
} from '../../../../src/main/protocol/drivers/claude-stream-json';
import { controlSuccess, initializeResponse } from '../../../fixtures/protocol/claude/wire-samples';
import { FakeChild, createFakeSpawn, type SpawnCall } from '../core/fake-child';

export const APP_SESSION = 'app-session-1';
export const CWD = 'C:\\work\\cwd';

export function startRequest(overrides: Partial<DriverStartRequest> = {}): DriverStartRequest {
  return { sessionId: APP_SESSION, role: 'Head', cwd: CWD, selection: null, permissionMode: 'ask', resume: null, ...overrides };
}

export interface Harness {
  readonly driver: ClaudeStreamJsonDriver;
  readonly child: FakeChild;
  readonly calls: SpawnCall[];
  readonly events: NormalizedChatEvent[];
  readonly killed: number[];
  readonly logs: DriverLogEntry[];
}

/** 실제 CLI를 띄우지 않는 드라이버. 자식 프로세스는 `FakeChild`다. */
export function createHarness(overrides: Partial<ClaudeStreamJsonDriverDeps> = {}): Harness {
  const child = new FakeChild();
  const fake = createFakeSpawn(child);
  const killed: number[] = [];
  const logs: DriverLogEntry[] = [];
  let counter = 0;
  const driver = createClaudeStreamJsonDriver({
    command: 'C:\\tools\\claude.exe',
    probeVersion: async () => '2.1.332 (Claude Code)',
    baseEnv: { Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' },
    registryPathDirs: [],
    platform: 'win32',
    spawn: fake.spawn,
    killTree: async (pid) => {
      killed.push(pid);
    },
    now: () => new Date('2026-12-14T04:00:00.000Z'),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    },
    timeouts: { handshakeMs: 300, controlMs: 300, closeGraceMs: 40, killWaitMs: 40 },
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

interface ControlRequestMessage {
  readonly type: 'control_request';
  readonly request_id: string;
  readonly request: { readonly subtype: string } & Record<string, unknown>;
}

/** 드라이버가 stdin으로 보낸 제어 요청. */
export function controlRequests(child: FakeChild, subtype?: string): ControlRequestMessage[] {
  return child
    .sentMessages()
    .filter((message) => message['type'] === 'control_request')
    .map((message) => message as unknown as ControlRequestMessage)
    .filter((message) => subtype === undefined || message.request.subtype === subtype);
}

export interface SentControlResponse {
  readonly request_id: string;
  readonly subtype: string;
  readonly response?: Record<string, unknown>;
  readonly error?: string;
}

/** 드라이버가 stdin으로 보낸 제어 응답(승인 응답 등). */
export function controlResponses(child: FakeChild): SentControlResponse[] {
  return child
    .sentMessages()
    .filter((message) => message['type'] === 'control_response')
    .map((message) => message['response'] as SentControlResponse);
}

/** 드라이버가 stdin으로 보낸 사용자 입력. */
export function userMessages(child: FakeChild): Record<string, unknown>[] {
  return child.sentMessages().filter((message) => message['type'] === 'user');
}

/** n번째(0부터) `subtype` 제어 요청이 나갈 때까지 기다렸다가 성공 응답을 흉내 낸다. */
export async function answerControl(child: FakeChild, subtype: string, response: Record<string, unknown>, index = 0): Promise<string> {
  await waitFor(() => controlRequests(child, subtype).length > index, `${subtype} 제어 요청 #${index}`);
  const request = controlRequests(child, subtype)[index];
  if (!request) throw new Error(`${subtype} 제어 요청이 없습니다.`);
  child.emitLine(controlSuccess(request.request_id, response));
  return request.request_id;
}

/** `start()`를 부르고 `initialize`(필요하면 `set_permission_mode`) 응답을 흉내 낸다. */
export async function startDriver(h: Harness, request: DriverStartRequest = startRequest()): Promise<DriverStartResult> {
  const started = h.driver.start(request);
  // 응답을 흉내 내기 전에 실패해도 처리되지 않은 거부로 남지 않게 한다. 결과는 아래 `await started`가 그대로 전한다.
  started.catch(() => undefined);
  await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize 제어 요청');
  const init = controlRequests(h.child, 'initialize')[0];
  if (!init) throw new Error('initialize 제어 요청이 없습니다.');
  h.child.emitLine(initializeResponse(init.request_id));
  if (request.permissionMode !== 'ask') {
    const mode = request.permissionMode === 'plan' ? 'plan' : 'acceptEdits';
    await answerControl(h.child, 'set_permission_mode', { mode });
  }
  return started;
}

export function emitAll(child: FakeChild, messages: readonly Record<string, unknown>[]): void {
  for (const message of messages) child.emitLine(message);
}

export function ofType<T extends NormalizedChatEvent['type']>(events: readonly NormalizedChatEvent[], type: T): Extract<NormalizedChatEvent, { type: T }>[] {
  return events.filter((event): event is Extract<NormalizedChatEvent, { type: T }> => event.type === type);
}

export function types(events: readonly NormalizedChatEvent[]): string[] {
  return events.map((event) => event.type);
}

/** TASK-328: `commands.updated`는 initialize 보조 이벤트라 기존 턴 순서 단언에서 빼 허용한다. */
export function coreTypes(events: readonly NormalizedChatEvent[]): string[] {
  return types(events).filter((type) => type !== 'commands.updated');
}

/** 새 대화를 시작하고 첫 입력을 보낸 상태까지 만든다. 돌려주는 값은 턴 ID다. */
export async function startAndSend(h: Harness, text = '작업을 시작해'): Promise<string> {
  await startDriver(h);
  const result = await h.driver.sendTurn([{ type: 'text', text }], 'user');
  if (!result.accepted) throw new Error(`입력이 거부됐습니다: ${result.reason}`);
  return result.turnId;
}
