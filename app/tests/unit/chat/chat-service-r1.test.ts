/**
 * TASK-042-R1 REQ-1 · REQ-4: ChatService 리뷰 반영분 회귀 + 기본 권한 proactive(DEC-60).
 * 코드 M1(검사~정지 사이 await 제거) · M2(스왑·복귀 실패 시 재오픈) · M3(pendingHandover 정리)
 * 보안 M-3(E-STOP 중 자동 컨펌 중단) · M-4(Undo 링크·실경로 재검사) · REQ-4(저장값 없으면 proactive, 저장값 존중, 핫스왑 유지).
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type ChatPermissionMode, type DriverStartRequest,
  type NormalizedChatEvent, type ProtocolSessionDriver, type SendTurnResult, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';

const AT = '2026-12-15T00:00:00.000Z';
const PID = 'project-id';
let seq = 0;
const refOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Knobs {
  failStart: Set<CliId>;
  rejectSend: Set<CliId>;
}

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  readonly providerRef: string;
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  private turn = 0;
  current = '';

  constructor(readonly cli: CliId, private readonly knobs: Knobs) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
    seq += 1;
    this.providerRef = refOf(seq);
  }

  launchSpec(): never { throw new Error('no process'); }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    if (this.knobs.failStart.has(this.cli)) throw new Error(`${this.cli} 시작 실패`);
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? this.providerRef, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> => {
    if (this.knobs.rejectSend.has(this.cli)) return { accepted: false, reason: 'busy' };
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
  edit(file: string): void {
    this.emit({ type: 'tool.started', turnId: this.current, toolCallId: `${this.current}-e`, kind: 'edit', name: 'Edit', title: file, input: '', paths: [file], parentToolCallId: null, subagentLabel: null });
  }
  ask(approvalId: string, detail: string): void {
    this.emit({ type: 'approval.requested', approvalId, turnId: this.current || 'turn-x', kind: 'command', title: '명령 실행', detail,
      allowed: ['allow-once', 'deny'], toolCallId: null, toolName: 'Bash', changes: [], gateRules: [] });
  }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

async function setup(opts: { permissionMode?: ChatPermissionMode; defaultPermissionMode?: ChatPermissionMode | null; stopped?: () => boolean; projectGate?: () => Promise<void> } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-chat-r1-'));
  const store = new ChatStore(base);
  const knobs: Knobs = { failStart: new Set(), rejectSend: new Set() };
  const drivers: MockDriver[] = [];
  const records: Readonly<Record<string, unknown>>[] = [];
  const service = new ChatService({
    store, homeDir: base, fileExists: async () => true,
    createDriver: (cli) => { const d = new MockDriver(cli, knobs); drivers.push(d); return d; },
    getProject: async (projectId) => {
      await opts.projectGate?.();
      return projectId === PID ? { dirPath: base, isNew: false, ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}) } : null;
    },
    terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
    push: () => undefined,
    audit: (record) => records.push(record),
    ...(opts.defaultPermissionMode !== undefined ? { defaultPermissionMode: async () => opts.defaultPermissionMode ?? null } : {}),
    ...(opts.stopped ? { isStopped: opts.stopped } : {}),
  });
  cleanup.push(async () => {
    await service.dispose().catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  });
  const open = async (roleKey = 'role-0', cli: CliId = 'codex', role: 'Head' | 'Body' = 'Head') => {
    const r = await service.open({ projectId: PID, roleKey, cli, role, selection: null, resumeMode: 'auto', start: true });
    expect(r.error).toBeNull();
    return r.sessionId!;
  };
  const history = async (roleKey = 'role-0') => (await store.readPage(PID, roleKey, null, 200)).items;
  const swap = (cli: CliId = 'claude') =>
    service.swapDriverInPlace(PID, 'role-0', { cli, selection: { model: 'Sonnet 5.5', effort: 'high' }, actingSessionKey: `head-acting:${cli}`, handoverBrief: '인계' });
  return { base, store, service, drivers, records, knobs, open, history, swap };
}

describe('REQ-4 (DEC-60) 전 세션 기본 권한 proactive', () => {
  it.each(['claude', 'codex', 'agy', 'copilot'] as const)('저장값이 없으면 %s 새 세션은 proactive로 시작한다(Head·Body 모두)', async (cli) => {
    const t = await setup();
    await t.open('role-0', cli, 'Head');
    await t.open('role-1', cli, 'Body');
    for (const driver of t.drivers) expect(driver.start).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'proactive' }));
  });

  it('사용자가 프로젝트·전역에서 고른 값을 존중한다(프로젝트 → 전역 → proactive)', async () => {
    const project = await setup({ permissionMode: 'ask', defaultPermissionMode: 'plan' });
    await project.open();
    expect(project.drivers[0]!.start).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'ask' }));
    const global = await setup({ defaultPermissionMode: 'accept-edits' });
    await global.open();
    expect(global.drivers[0]!.start).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'accept-edits' }));
  });

  it('권한대행 핫스왑·원대복귀 뒤에도 proactive가 그대로 이어진다', async () => {
    const t = await setup();
    await t.open();
    await t.swap('claude');
    expect(t.drivers[1]!.start).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'proactive' }));
    t.drivers[1]!.finish();
    await t.service.restoreOriginalDriverInPlace(PID, 'role-0', { returnBrief: '' });
    expect(t.drivers[2]!.start).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'proactive' }));
  });
});

describe('코드 M1: 상태 검사와 드라이버 정지 사이에 await가 없다', () => {
  it('복귀 요청의 프로젝트 조회 중에 사용자 턴이 시작되면 대행 턴을 끊지 않고 pending을 돌려준다', async () => {
    let release: (() => void) | null = null;
    let gate = false;
    const t = await setup({ projectGate: () => (gate ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve()) });
    const sessionId = await t.open();
    await t.swap('claude');
    const acting = t.drivers[1]!;
    acting.finish();
    gate = true;
    const pending = t.service.restoreOriginalDriverInPlace(PID, 'role-0', { returnBrief: '' });
    await vi.waitFor(() => expect(release).not.toBeNull());
    // 조회가 끝나기 전에 사용자가 대행 Head에게 말을 건다.
    expect((await t.service.send(sessionId, [{ type: 'text', text: '바로 이것 좀' }])).accepted).toBe(true);
    release!();
    expect((await pending).status).toBe('pending');
    expect(acting.close).not.toHaveBeenCalled();
  });
});

describe('코드 M2: 스왑·복귀 실패 시 직전 드라이버를 다시 연다', () => {
  it('대행 드라이버 시작이 실패하면 원래 AI를 원래 대화 ID로 다시 열고 실패 구분선을 남긴다', async () => {
    const t = await setup();
    const sessionId = await t.open();
    const original = t.drivers[0]!;
    t.knobs.failStart.add('claude');
    const result = await t.swap('claude');
    expect(result.ok).toBe(false);
    const reopened = t.drivers.at(-1)!;
    expect(reopened.cli).toBe('codex');
    expect(reopened.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId, resume: original.providerRef }));
    expect(t.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null, sessionId });
    await vi.waitFor(async () => expect((await t.history()).some((i) => i.kind === 'notice' && i.text.startsWith('⚠️ 권한대행 전환 실패'))).toBe(true));
  });

  it('원래 AI 복구가 실패하면 대행 상태로 되돌리고 대행 드라이버를 다시 연다', async () => {
    const t = await setup();
    const sessionId = await t.open();
    await t.swap('claude');
    t.drivers[1]!.finish();
    t.knobs.failStart.add('codex');
    const result = await t.service.restoreOriginalDriverInPlace(PID, 'role-0', { returnBrief: '' });
    expect(result.status).toBe('error');
    expect(t.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'claude', actingSessionKey: 'head-acting:claude', sessionId });
    expect(t.drivers.at(-1)!.cli).toBe('claude');
    await vi.waitFor(async () => expect((await t.history()).some((i) => i.kind === 'notice' && i.text.startsWith('⚠️ 원대복귀 실패'))).toBe(true));
  });
});

describe('코드 M3: 보류된 인계 브리핑은 다음 세션으로 새지 않는다', () => {
  it('대행 세션이 닫히면 보류 중이던 브리핑을 버린다', async () => {
    const t = await setup();
    const sessionId = await t.open();
    t.knobs.rejectSend.add('claude');
    await t.swap('claude');
    const acting = t.drivers[1]!;
    expect(acting.sendTurn).toHaveBeenCalledTimes(1);
    expect((await t.service.close(sessionId)).closed).toBe(true);
    t.knobs.rejectSend.clear();
    await t.service.open({ projectId: PID, roleKey: 'role-0', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true });
    const next = t.drivers.at(-1)!;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(next.sendTurn).not.toHaveBeenCalledWith([{ type: 'text', text: '인계' }], 'handover');
  });
});

describe('보안 M-3: E-STOP 중에는 능동적 처리 자동 컨펌을 멈춘다', () => {
  it('E-STOP이 켜져 있으면 비크리티컬 요청도 사용자 카드로 남긴다', async () => {
    let stopped = true;
    const t = await setup({ stopped: () => stopped });
    await t.open('role-1', 'codex', 'Body');
    t.drivers[0]!.ask('a1', 'npm test');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.drivers[0]!.decideApproval).not.toHaveBeenCalled();
    stopped = false;
    t.drivers[0]!.ask('a2', 'npm test');
    await vi.waitFor(() => expect(t.drivers[0]!.decideApproval).toHaveBeenCalledWith('a2', 'allow-once', 'proactive-policy'));
    expect(t.records.some((r) => r.action === 'proactive-auto-approve' && r.sessionId !== undefined && r.approvalId === 'a2')).toBe(true);
  });
});

describe('보안 M-4: Undo 파일 원복은 링크(정션)를 따라 워크스페이스 밖을 지우지 않는다', () => {
  it('정션 아래에 새로 만든 파일은 원복 대상에서 건너뛴다', async (ctx) => {
    const t = await setup();
    const outside = await mkdtemp(path.join(tmpdir(), 'aistro-chat-r1-outside-'));
    cleanup.push(() => rm(outside, { recursive: true, force: true }));
    try {
      await symlink(outside, path.join(t.base, 'link'), 'junction');
    } catch {
      ctx.skip();
      return;
    }
    const sessionId = await t.open();
    const driver = t.drivers[0]!;
    expect((await t.service.send(sessionId, [{ type: 'text', text: '파일 만들어' }])).accepted).toBe(true);
    driver.edit('link/new.txt');
    await writeFile(path.join(outside, 'new.txt'), '밖의 파일');
    driver.finish();
    await vi.waitFor(async () => expect((await t.history()).some((i) => i.kind === 'user')).toBe(true));
    const result = await t.service.undo({ projectId: PID, roleKey: 'role-0', revertFiles: true });
    expect(result.ok).toBe(true);
    expect(result.revertedFiles).toEqual([]);
    expect(await readFile(path.join(outside, 'new.txt'), 'utf8')).toBe('밖의 파일');
    expect(t.records.some((r) => r.action === 'undo-file-skipped')).toBe(true);
  });

  it('워크스페이스 안 일반 파일은 그대로 원복한다', async () => {
    const t = await setup();
    await mkdir(path.join(t.base, 'src'), { recursive: true });
    await writeFile(path.join(t.base, 'src', 'a.ts'), 'v0');
    const sessionId = await t.open();
    const driver = t.drivers[0]!;
    expect((await t.service.send(sessionId, [{ type: 'text', text: '수정해' }])).accepted).toBe(true);
    driver.edit('src/a.ts');
    await writeFile(path.join(t.base, 'src', 'a.ts'), 'v1');
    driver.finish();
    await vi.waitFor(async () => expect((await t.history()).some((i) => i.kind === 'user')).toBe(true));
    const result = await t.service.undo({ projectId: PID, roleKey: 'role-0', revertFiles: true });
    expect(result.revertedFiles).toEqual(['src/a.ts']);
    expect(await readFile(path.join(t.base, 'src', 'a.ts'), 'utf8')).toBe('v0');
  });
});
