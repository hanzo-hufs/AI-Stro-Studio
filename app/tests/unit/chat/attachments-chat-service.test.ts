/**
 * TASK-135 REQ-3: ChatService가 파일·폴더 원본 경로 첨부를 (1) 메인에서 다시 검사해 드라이버에 넘기고(렌더러 값 불신, 20MB 초과는 거부),
 * (2) 사용자 메시지 기록에 `pathAttachments` 메타로 저장하며, (3) 기록을 열 때 원본이 사라졌으면 `missing`으로 보여 주되 깨지지 않는지 확인한다.
 * 드라이버는 가짜이고 파일은 임시 폴더의 것이다(내용을 읽거나 복사하지 않는다).
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  ATTACHMENT_LIMITS, DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent, type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../../../src/main/protocol/core/attachment-reference';

const REF = '00000000-0000-4000-8000-000000000001';
const KEY = { projectId: 'project-id', roleKey: 'role-0' };
const OPEN = { ...KEY, cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true } as const;
const AT = '2026-12-14T00:00:00.000Z';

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
  /** 실제 드라이버와 같은 모양으로 `user.message`를 낸다(글은 `text`에, 파일·폴더는 `pathAttachments`에). */
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    const turnId = 'turn-1';
    const pathAttachments = parts.filter(isPathInputPart).map(pathAttachmentMeta);
    this.emit({
      type: 'user.message', turnId, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' ').trim(), attachments: [],
      ...(pathAttachments.length > 0 ? { pathAttachments } : {}),
    });
    this.emit({ type: 'turn.started', turnId, origin });
    return { accepted: true, turnId } as const;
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

  finish(): void { this.emit({ type: 'turn.completed', turnId: 'turn-1', stopReason: 'end_turn', usage: null }); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((dispose) => dispose())); });

async function setup() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-attach-chat-'));
  const files = path.join(base, 'files');
  await mkdir(files);
  const store = new ChatStore(path.join(base, 'store'));
  const drivers: MockDriver[] = [];
  const service = new ChatService({
    store, createDriver: vi.fn((cli: CliId) => { const driver = new MockDriver(cli); drivers.push(driver); return driver; }), homeDir: base, fileExists: async () => true,
    getProject: async (projectId) => projectId === KEY.projectId ? { dirPath: base, isNew: false } : null, // isNew면 킥오프 턴이 먼저 돌아 busy가 된다
    terminal: { create: vi.fn(), kill: vi.fn(async () => undefined), get: () => undefined },
    push: () => undefined, audit: () => undefined,
  });
  cleanup.push(async () => { await service.dispose(); await rm(base, { recursive: true, force: true }); });
  return { service, drivers, files, base };
}

/** 한 턴을 보내고 끝낸 뒤 대화를 닫아 저장을 마친다. */
async function sendAndStore(service: ChatService, driver: MockDriver, sessionId: string, parts: readonly UserInputPart[]) {
  const result = await service.send(sessionId, parts);
  driver.finish();
  await service.close(sessionId);
  return result;
}

describe('전송: 메인이 다시 검사해 드라이버에 넘긴다', () => {
  it('렌더러가 만든 이름·크기·경고·없음 값은 버리고 검사한 값으로 채운다', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const report = path.join(files, 'report.pdf');
    await writeFile(report, Buffer.alloc(321));
    await expect(service.send(sessionId!, [
      { type: 'text', text: '봐줘' },
      { type: 'file', path: report, name: 'FAKE.exe', sizeBytes: 1, secretWarning: '가짜', missing: true },
      { type: 'folder', path: files },
    ])).resolves.toMatchObject({ accepted: true });
    const sent = drivers[0]!.sendTurn.mock.calls[0]![0];
    expect(sent).toEqual([
      { type: 'text', text: expect.stringContaining('사용자와의 대화가 최우선') },
      { type: 'text', text: '봐줘' },
      { type: 'file', path: report, name: 'report.pdf', ext: '.pdf', sizeBytes: 321, mime: 'application/pdf' },
      { type: 'folder', path: files, name: 'files' },
    ]);
    expect(drivers[0]!.sendTurn.mock.calls[0]![1]).toBe('user');
  });

  it('20MB를 넘는 파일은 거부하고(드라이버 호출 없음) 한국어 이유를 message로 돌려준다', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const big = path.join(files, 'big.bin');
    await writeFile(big, Buffer.alloc(ATTACHMENT_LIMITS.maxFileBytes + 1));
    const result = await service.send(sessionId!, [{ type: 'text', text: 'x' }, { type: 'file', path: big }]);
    expect(result).toMatchObject({ accepted: false, reason: 'empty-input', message: expect.stringContaining('20MB를 넘어') });
    expect(drivers[0]!.sendTurn).not.toHaveBeenCalled();
  });

  it('비밀 이름이어도 막지 않고 경고 메타를 붙여 보낸다', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const env = path.join(files, '.env');
    await writeFile(env, 'A=1');
    await expect(service.send(sessionId!, [{ type: 'file', path: env }])).resolves.toMatchObject({ accepted: true });
    expect(drivers[0]!.sendTurn.mock.calls[0]![0][1]).toMatchObject({ type: 'file', name: '.env', secretWarning: expect.stringContaining('비밀 정보') });
  });

  it('없는 원본은 거부하지 않고 missing으로 보낸다(참조 문구에 "원본이 없음")', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const gone = path.join(files, 'gone.txt');
    await expect(service.send(sessionId!, [{ type: 'file', path: gone }])).resolves.toMatchObject({ accepted: true });
    const part = drivers[0]!.sendTurn.mock.calls[0]![0][1]!;
    expect(part).toEqual({ type: 'file', path: gone, name: 'gone.txt', missing: true });
    expect(isPathInputPart(part) && attachmentReferenceText(part)).toContain('원본이 없음');
  });

  it('Head 안내 뒤의 글과 이미지 입력을 그대로 드라이버에 넘긴다', async () => {
    const { service, drivers } = await setup();
    const { sessionId } = await service.open(OPEN);
    const parts: readonly UserInputPart[] = [{ type: 'text', text: '안녕' }, { type: 'image', path: 'C:\\a.png' }];
    await service.send(sessionId!, parts);
    expect(drivers[0]!.sendTurn.mock.calls[0]![0].slice(1)).toEqual(parts);
  });

  it('자동 입력(sendInternal)은 Head 안내 뒤에 원래 글을 전달한다', async () => {
    const { service, drivers } = await setup();
    const { sessionId } = await service.open(OPEN);
    const parts: readonly UserInputPart[] = [{ type: 'text', text: '자동' }];
    await service.sendInternal(sessionId!, parts, 'chain');
    expect(drivers[0]!.sendTurn.mock.calls[0]![0].slice(1)).toEqual(parts);
  });
});

describe('기록: 첨부 메타 저장과 원본 없음 갱신', () => {
  it('사용자 메시지 항목에 pathAttachments(kind·name·path·ext·sizeBytes)가 저장되고 내용·참조 문구는 저장되지 않는다', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const report = path.join(files, 'report.pdf');
    await writeFile(report, Buffer.alloc(77));
    await sendAndStore(service, drivers[0]!, sessionId!, [{ type: 'text', text: '요약해줘' }, { type: 'file', path: report }, { type: 'folder', path: files }]);
    const stored = await service.history({ ...KEY, beforeItemId: null, limit: 200 });
    const user = stored.items.find((item) => item.kind === 'user');
    expect(user).toMatchObject({
      kind: 'user', text: '요약해줘', origin: 'user',
      pathAttachments: [{ kind: 'file', path: report, name: 'report.pdf', ext: '.pdf', sizeBytes: 77, mime: 'application/pdf' }, { kind: 'folder', path: files, name: 'files' }],
    });
    expect(JSON.stringify(user)).not.toContain('첨부 파일:');
  });

  it('첨부가 없는 사용자 메시지에는 pathAttachments 키가 없다(기존 기록과 같은 모양)', async () => {
    const { service, drivers } = await setup();
    const { sessionId } = await service.open(OPEN);
    await sendAndStore(service, drivers[0]!, sessionId!, [{ type: 'text', text: '안녕' }]);
    const user = (await service.history({ ...KEY, beforeItemId: null, limit: 200 })).items.find((item) => item.kind === 'user');
    expect(Object.keys(user ?? {})).not.toContain('pathAttachments');
  });

  it('원본이 지워진 뒤 기록을 열면 missing true로 보이고, 다시 생기면 사라진다(조회는 깨지지 않는다)', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const note = path.join(files, 'note.md');
    await writeFile(note, 'x');
    await sendAndStore(service, drivers[0]!, sessionId!, [{ type: 'file', path: note }]);
    const pick = async () => ((await service.history({ ...KEY, beforeItemId: null, limit: 200 })).items.find((item) => item.kind === 'user') as { pathAttachments?: { missing?: boolean }[] }).pathAttachments?.[0];
    expect((await pick())?.missing).toBeUndefined();
    await rm(note);
    expect((await pick())?.missing).toBe(true);
    await writeFile(note, 'back');
    expect((await pick())?.missing).toBeUndefined();
  });

  it('open(start:false)로 복원한 첫 화면에서도 원본 없음이 반영된다', async () => {
    const { service, drivers, files } = await setup();
    const { sessionId } = await service.open(OPEN);
    const note = path.join(files, 'note.md');
    await writeFile(note, 'x');
    await sendAndStore(service, drivers[0]!, sessionId!, [{ type: 'file', path: note }]);
    await rm(note);
    const restored = await service.open({ ...OPEN, start: false });
    const user = restored.items.find((item) => item.kind === 'user') as { pathAttachments?: { missing?: boolean }[] };
    expect(user.pathAttachments?.[0]?.missing).toBe(true);
  });
});
