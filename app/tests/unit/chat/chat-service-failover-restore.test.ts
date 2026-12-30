/**
 * TASK-100 (DEC-98, TASK-061 후속): 재시작 뒤 권한대행 복원.
 * 실제 ChatStore · RoleFailoverService · 상태 저장소(임시 폴더) + 가짜 드라이버. 실제 %APPDATA%\AI-Stro는 건드리지 않는다.
 * 대행은 ⓐ 원래 AI 토큰 복구 ⓑ 사용자 복귀 요청으로만 풀린다. 재시작·복원 실패·읽기 실패·슬롯 재생성으로는 풀리지 않는다.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent, type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { createHeadFailoverStateStore, RoleFailoverService } from '../../../src/main/failover';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';

// 통합 시험(실제 저장소·여러 번 부팅)이라 다른 작업이 기계를 쓸 때도 5초 기본 제한에 걸리지 않게 한다.
vi.setConfig({ testTimeout: 30_000 });

const AT = '2026-12-15T00:00:00.000Z';
const PID = 'project-id';
const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro' } as never;
const refOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '총괄', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
  { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
];
const CLAUDE = { model: 'Sonnet 5.5', effort: 'high' } as const;
/** 저장·이벤트 대기: 다른 작업이 기계를 쓰는 중에도 흔들리지 않도록 기본(1초)보다 넉넉히 기다린다. */
const waitUntil = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 10_000, interval: 25 });

let driverSeq = 0;

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  readonly providerRef: string;
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  private turn = 0;
  current = '';

  constructor(readonly cli: CliId, private readonly failStart: boolean) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
    driverSeq += 1;
    this.providerRef = refOf(driverSeq);
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    if (this.failStart) throw new Error(`${this.cli} 시작 실패`);
    const result = { providerSessionId: req.resume ?? this.providerRef, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });

  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    this.turn += 1;
    this.current = `${this.cli}-t${this.turn}`;
    this.emit({ type: 'user.message', turnId: this.current, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId: this.current, origin });
    return { accepted: true, turnId: this.current } as const;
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
  finish(): void { this.emit({ type: 'turn.completed', turnId: this.current, stopReason: 'end_turn', usage: null }); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  // 서비스를 먼저 닫고(뒤에 등록된 것부터) 마지막에 임시 폴더를 지운다.
  for (const dispose of cleanup.splice(0).reverse()) await dispose().catch(() => undefined);
});

interface Env { readonly base: string; readonly userData: string }

async function makeEnv(): Promise<Env> {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-failover-restore-'));
  const base = path.join(root, 'chat');
  const userData = path.join(root, 'userdata');
  mkdirSync(base, { recursive: true });
  mkdirSync(userData, { recursive: true });
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return { base, userData };
}

/** 앱을 한 번 "켠" 것과 같다: ChatService + RoleFailoverService가 같은 저장 폴더를 쓴다. */
function boot(env: Env, opts: { clock?: { t: number }; failStart?: readonly CliId[]; wired?: boolean; roles?: readonly ProjectRoleSpec[]; roleKeys?: readonly string[]; wireState?: boolean } = {}) {
  const roles = opts.roles ?? ROLES;
  const store = new ChatStore(env.base);
  const drivers: MockDriver[] = [];
  const records: Readonly<Record<string, unknown>>[] = [];
  const errors: string[] = [];
  const now = () => new Date(opts.clock ? opts.clock.t : Date.parse(AT));
  let failover!: RoleFailoverService;
  const service = new ChatService({
    store, homeDir: env.base, fileExists: async () => true, now,
    createDriver: (cli) => { const d = new MockDriver(cli, opts.failStart?.includes(cli) === true); drivers.push(d); return d; },
    getProject: async (id) => id === PID ? { dirPath: env.base, isNew: false, roles, ...(opts.roleKeys ? { roleKeys: opts.roleKeys } : {}) } : null,
    terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
    push: () => undefined,
    audit: (record) => records.push(record),
    ...(opts.wireState ? { onChatState: (identity: { projectId: string; roleKey: string }, state: Parameters<RoleFailoverService['onChatState']>[1]) => failover.onChatState(identity, state) } : {}),
    ...(opts.wired === false ? {} : { failoverRestore: (projectId: string, roleKey: string, role: { rank: 'Head' | 'Body'; cli: CliId }) => failover.restoreInfo(projectId, roleKey, role) }),
  });
  failover = new RoleFailoverService({
    chat: service,
    getProject: async (id) => id === PID ? { id: PID, name: 'p', dirPath: env.base, roles, plans: PLANS } : null,
    settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => [PID],
    buildTakeover: async () => '[취임 인계 브리프]', buildReturn: async () => '[복귀 인계 브리프]',
    pushRole: () => undefined,
    store: createHeadFailoverStateStore({ userDataDir: env.userData }),
    onError: (scope) => errors.push(scope), now,
  });
  cleanup.push(() => service.dispose());
  const open = (roleKey: string, cli: CliId, role: 'Head' | 'Body', resumeMode: 'auto' | 'fresh' = 'auto') =>
    service.open({ projectId: PID, roleKey, cli, role, selection: null, resumeMode, start: true });
  const history = async (roleKey: string) => (await store.readPage(PID, roleKey, null, 200)).items;
  return { store, service, failover, drivers, records, errors, open, history };
}

const stateFile = (env: Env) => path.join(env.userData, 'head-failover.json');
const readState = (env: Env) => JSON.parse(readFileSync(stateFile(env), 'utf8')) as {
  projects: Record<string, { roleFailovers: Record<string, { status: string; actingCli: string | null; roleKey: string }> }>;
};
const savedProject = (env: Env) => readState(env).projects[PID];
const savedRole = (env: Env, roleKey: string) => savedProject(env)?.roleFailovers[roleKey];

/** 첫 실행: 두 역할을 원래 AI(codex)로 열고, 요청한 역할을 claude로 대행 취임시킨다. */
async function firstRun(env: Env, acting: readonly string[], origin: 'user' | 'auto' = 'user') {
  const app = boot(env);
  for (const [roleKey, rank] of [['role-0', 'Head'], ['role-1', 'Body']] as const) {
    const r = await app.open(roleKey, 'codex', rank);
    expect(r.error).toBeNull();
  }
  for (const roleKey of acting) {
    const result = await app.failover.trigger({ projectId: PID, roleKey, candidateCli: 'claude', selection: CLAUDE }, origin);
    expect(result.ok, result.error ?? '').toBe(true);
  }
  await waitUntil(() => {
    if (acting.includes('role-0')) expect(savedRole(env, 'role-0')?.status).toBe('acting');
    if (acting.includes('role-1')) expect(savedRole(env, 'role-1')?.status).toBe('acting');
  });
  const originalRefs = Object.fromEntries(['role-0', 'role-1'].map((roleKey, i) => [roleKey, app.drivers[i]!.providerRef]));
  await waitUntil(async () => expect((await app.store.getSession(PID, 'role-0'))?.providerSessionId).toBe(originalRefs['role-0']));
  await app.service.dispose();
  return { originalRefs };
}

describe('REQ-2 Head 대행 복원', () => {
  it('재시작 뒤 Head 슬롯이 대행 AI·모델로 열리고 대행 정보가 채워지며 알림·인계 브리프가 전달된다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env);
    const r = await app.open('role-0', 'codex', 'Head');
    expect(r.error).toBeNull();
    const acting = app.drivers.at(-1)!;
    expect(acting.cli).toBe('claude');
    expect(acting.start).toHaveBeenCalledWith(expect.objectContaining({ selection: { model: 'claude-sonnet-5-5', effort: 'high' }, resume: null }));
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'claude', actingSessionKey: 'head-acting:claude', originalCli: 'codex', sessionId: r.sessionId });
    expect(acting.sendTurn).toHaveBeenCalledWith([
      { type: 'text', text: expect.stringContaining('현재 Head 권한대행이다') },
      { type: 'text', text: '[취임 인계 브리프]' },
    ], 'handover');
    const notices = (await app.history('role-0')).filter((item) => item.kind === 'notice').map((item) => (item as { text: string }).text);
    expect(notices.some((text) => text.includes('재시작 뒤 권한대행 복원'))).toBe(true);
    expect(app.records).toContainEqual(expect.objectContaining({ action: 'failover-swap', cli: 'claude', rank: 'Head', reason: 'restart-restore' }));
    // 서비스 상태도 대행이다(구동 AI와 어긋나지 않음).
    expect((await app.failover.headState(PID))?.status).toBe('acting');
  });

  it('저장소에는 대행 공급자 세션 ID가 없으므로(DEC-56) 복원 정보에도 없고 새 대행 세션으로 열린다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env);
    const info = await app.failover.restoreInfo(PID, 'role-0', { rank: 'Head', cli: 'codex' });
    expect(info).toMatchObject({ actingCli: 'claude', status: 'acting' });
    expect(info?.actingProviderSessionId ?? null).toBeNull();
  });

  it('저장 기록이 없거나 normal이면 지금과 똑같이 원래 AI로 열린다', async () => {
    const env = await makeEnv();
    const app = boot(env);
    const r = await app.open('role-0', 'codex', 'Head');
    expect(r.error).toBeNull();
    expect(app.drivers.at(-1)!.cli).toBe('codex');
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null });
    expect(app.records.some((record) => record['reason'] === 'restart-restore')).toBe(false);
  });

  it('주입이 없으면(failoverRestore 미연결) 지금과 같은 동작이다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env, { wired: false });
    await app.open('role-0', 'codex', 'Head');
    expect(app.drivers.at(-1)!.cli).toBe('codex');
  });

  it('역할 구성이 달라졌으면(원래 AI·등급) 적용하지 않고 저장 기록을 정리한다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const changed: readonly ProjectRoleSpec[] = [{ rank: 'Head', dept: '총괄', cli: 'agy', model: 'Gemini 3.5 Pro', effort: 'high' }, ROLES[1]!];
    const app = boot(env, { roles: changed });
    await app.open('role-0', 'agy', 'Head');
    expect(app.drivers.at(-1)!.cli).toBe('agy');
    expect(app.service.roleRuntime(PID, 'role-0')?.actingSessionKey).toBeNull();
    await waitUntil(() => expect(savedRole(env, 'role-0')).toBeUndefined());
    expect(app.errors).toContain('failover.stale');
  });
});

describe('REQ-3 Body 대행 복원', () => {
  it('bodyFailovers에 기록된 Body가 대행 AI로 열리고, Head 대행과 동시여도 서로 영향이 없다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0', 'role-1']);
    const app = boot(env);
    expect((await app.open('role-1', 'codex', 'Body')).error).toBeNull();
    expect(app.service.roleRuntime(PID, 'role-1')).toMatchObject({ cli: 'claude', actingSessionKey: 'body-acting:role-1:claude', originalCli: 'codex' });
    expect(app.service.roleRuntime(PID, 'role-0')).toBeNull(); // 아직 열지 않은 Head는 영향 없음
    expect((await app.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'claude', actingSessionKey: 'head-acting:claude' });
    expect(app.service.roleRuntime(PID, 'role-1')).toMatchObject({ cli: 'claude', actingSessionKey: 'body-acting:role-1:claude' });
  });

  it('역할 키 매핑(roleKeys)이 있는 프로젝트에서도 표시 키 기준으로 복원되고 기록은 저장 키 아래에 남는다', async () => {
    const env = await makeEnv();
    const roleKeys = ['uuid-head', 'uuid-body'] as const;
    const first = boot(env, { roleKeys });
    for (const [roleKey, rank] of [['role-0', 'Head'], ['role-1', 'Body']] as const) expect((await first.open(roleKey, 'codex', rank)).error).toBeNull();
    expect((await first.failover.trigger({ projectId: PID, roleKey: 'role-1', candidateCli: 'claude', selection: CLAUDE })).ok).toBe(true);
    await waitUntil(() => expect(savedRole(env, 'role-1')?.status).toBe('acting'));
    await first.service.dispose();
    const app = boot(env, { roleKeys });
    expect((await app.open('role-1', 'codex', 'Body')).error).toBeNull();
    expect(app.service.roleRuntime(PID, 'role-1')).toMatchObject({ cli: 'claude', actingSessionKey: 'body-acting:role-1:claude' });
    const notices = (await app.history('uuid-body')).filter((item) => item.kind === 'notice' && (item as { text: string }).text.includes('재시작 뒤 권한대행 복원'));
    expect(notices).toHaveLength(1);
    expect(await app.store.getSession(PID, 'uuid-body')).toMatchObject({ cli: 'codex' }); // 원래 AI 바인딩은 덮어쓰지 않는다
  });

  it('Body만 대행 중이면 Head는 원래 AI로 열린다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-1']);
    const app = boot(env);
    await app.open('role-0', 'codex', 'Head');
    await app.open('role-1', 'codex', 'Body');
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null });
    expect(app.service.roleRuntime(PID, 'role-1')).toMatchObject({ cli: 'claude' });
  });
});

describe('REQ-4 복원 실패·읽기 실패는 대행을 풀지 않는다', () => {
  it('복원 중 슬롯 시작 실패: 서비스 상태·저장 기록은 acting 유지, 원래 AI로 열지 않고 오류를 알리며, 최소 간격 뒤 다시 시도한다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const clock = { t: Date.parse(AT) };
    const failing = boot(env, { clock, failStart: ['claude'] });
    const first = await failing.open('role-0', 'codex', 'Head');
    expect(first.error).toContain('권한대행');
    expect(failing.drivers.length).toBeGreaterThan(0);
    expect(failing.drivers.every((driver) => driver.cli === 'claude')).toBe(true); // 원래 AI(codex)는 시작하지 않았다
    expect((await failing.failover.headState(PID))?.status).toBe('acting');
    expect(savedRole(env, 'role-0')?.status).toBe('acting');
    // 최소 간격 안에서는 다시 시도하지 않는다(알림 도배 방지).
    const startsBefore = failing.drivers.length;
    const again = await failing.open('role-0', 'codex', 'Head');
    expect(again.error).toContain('권한대행');
    expect(failing.drivers).toHaveLength(startsBefore);
    const notices = (await failing.history('role-0')).filter((item) => item.kind === 'notice' && (item as { text: string }).text.includes('복원 실패'));
    expect(notices).toHaveLength(1);
    // 간격이 지나면 다시 시도해 성공하면 대행이 이어진다(시작 실패가 풀려 있다고 가정해 새 부팅으로 확인).
    clock.t += 60_000;
    const ok = boot(env, { clock });
    expect((await ok.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(ok.drivers.at(-1)!.cli).toBe('claude');
    expect(savedRole(env, 'role-0')?.status).toBe('acting');
  });

  it('같은 서비스에서 간격이 지나면 다시 시도한다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const clock = { t: Date.parse(AT) };
    const app = boot(env, { clock, failStart: ['claude'] });
    await app.open('role-0', 'codex', 'Head');
    const before = app.drivers.length;
    clock.t += 60_000;
    await app.open('role-0', 'codex', 'Head');
    expect(app.drivers.length).toBeGreaterThan(before);
    expect(app.drivers.length).toBeGreaterThan(0);
    expect(app.drivers.every((driver) => driver.cli === 'claude')).toBe(true);
  });

  it('같은 서비스에서도 저장소를 읽을 수 있게 되고 간격이 지나면 복원된다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const good = readFileSync(stateFile(env), 'utf8');
    const clock = { t: Date.parse(AT) };
    rmSync(stateFile(env));
    mkdirSync(stateFile(env));
    const app = boot(env, { clock });
    expect((await app.open('role-0', 'codex', 'Head')).error).toContain('권한대행');
    rmSync(stateFile(env), { recursive: true });
    writeFileSync(stateFile(env), good);
    // 간격 안에서는 읽지 않고 계속 열지 않는다.
    expect((await app.open('role-0', 'codex', 'Head')).error).toContain('권한대행');
    expect(app.drivers).toHaveLength(0);
    clock.t += 60_000;
    expect((await app.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(app.drivers.at(-1)!.cli).toBe('claude');
  });

  it('저장소 읽기 실패: 대행을 풀지 않고(원래 AI로 열지 않고) 오류를 알리며 normal로 확정하지 않는다. 읽을 수 있게 되면 복원된다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const good = readFileSync(stateFile(env), 'utf8');
    // 파일 자리를 폴더로 바꿔 읽기 오류(EISDIR)를 만든다.
    const clock = { t: Date.parse(AT) };
    rmSync(stateFile(env));
    mkdirSync(stateFile(env));
    const broken = boot(env, { clock });
    const r = await broken.open('role-0', 'codex', 'Head');
    expect(r.error).toContain('권한대행');
    expect(broken.drivers).toHaveLength(0);
    expect(broken.errors).toContain('failover.rehydrate');
    rmSync(stateFile(env), { recursive: true });
    writeFileSync(stateFile(env), good);
    clock.t += 60_000;
    const retry = boot(env, { clock });
    expect((await retry.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(retry.drivers.at(-1)!.cli).toBe('claude');
  });

  it('대조: 최초 취임 실패의 되돌리기는 지금대로다(원래 AI 유지, 대행 정보 없음)', async () => {
    const env = await makeEnv();
    const app = boot(env, { failStart: ['claude'] });
    await app.open('role-0', 'codex', 'Head');
    const result = await app.failover.trigger({ projectId: PID, roleKey: 'role-0', candidateCli: 'claude', selection: CLAUDE });
    expect(result.ok).toBe(false);
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null });
    expect(app.records).not.toContainEqual(expect.objectContaining({ reason: 'restart-restore' }));
    expect((await app.failover.headState(PID))?.status).toBe('normal');
  });
});

describe('REQ-1 대행을 푸는 경로: 풀리지 않아야 하는 것', () => {
  it('복원 대기 중 새 대화·비상 터미널은 대행을 풀지 못한다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env);
    expect((await app.service.newChat({ projectId: PID, roleKey: 'role-0' })).error).toContain('권한대행 중');
    await expect(app.service.createTerminal(PID, { cli: 'codex', role: 'Head', roleKey: 'role-0', selection: null, resumeMode: 'auto' } as never)).rejects.toThrow('권한대행');
    expect(app.drivers).toHaveLength(0);
  });

  it('대행 중인 실제 대화가 켜져 있어도 fresh로 열어 원래 AI를 시작하거나 기록을 지우지 못한다', async () => {
    const env = await makeEnv();
    const app = boot(env);
    await app.open('role-0', 'codex', 'Head');
    await app.failover.trigger({ projectId: PID, roleKey: 'role-0', candidateCli: 'claude', selection: CLAUDE });
    const acting = app.drivers.at(-1)!;
    const before = app.drivers.length;
    const blocked = await app.open('role-0', 'codex', 'Head', 'fresh');
    expect(blocked.error).toContain('권한대행 중');
    expect(app.drivers).toHaveLength(before);
    expect(acting.close).not.toHaveBeenCalled();
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'claude', actingSessionKey: 'head-acting:claude' });
    expect((await app.history('role-0')).length).toBeGreaterThan(0);
  });

  it('같은 역할을 동시에 열어도 대행 세션은 하나만 시작된다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env);
    const [a, b] = await Promise.all([app.open('role-0', 'codex', 'Head'), app.open('role-0', 'codex', 'Head')]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect(a.sessionId).toBe(b.sessionId);
    expect(app.drivers.filter((driver) => driver.cli === 'claude')).toHaveLength(1);
    expect(app.drivers.filter((driver) => driver.cli === 'codex')).toHaveLength(0);
  });

  it('새 대화(fresh)로 열기도 대행을 풀지 못한다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0']);
    const app = boot(env);
    expect((await app.open('role-0', 'codex', 'Head', 'fresh')).error).toContain('권한대행 중');
    expect(app.drivers).toHaveLength(0);
  });

  it('대행 드라이버가 끝난 뒤 다시 열어도 대행 AI로 열린다(원래 AI로 슬쩍 돌아가지 않는다)', async () => {
    const env = await makeEnv();
    const app = boot(env);
    await app.open('role-0', 'codex', 'Head');
    await app.failover.trigger({ projectId: PID, roleKey: 'role-0', candidateCli: 'claude', selection: CLAUDE });
    const acting = app.drivers.at(-1)!;
    await acting.close('crash' as never);
    await waitUntil(() => expect(app.service.roleRuntime(PID, 'role-0')?.sessionId).toBeNull()); // 끝난 세션은 실행 상태에서 빠진다
    const reopened = await app.open('role-0', 'codex', 'Head');
    expect(reopened.error).toBeNull();
    expect(app.drivers.at(-1)!.cli).toBe('claude');
    expect(app.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'claude', actingSessionKey: 'head-acting:claude' });
  });

  it('일반 종료로 슬롯이 사라져도(프로젝트 닫기) 저장 기록은 남아 다음에 다시 대행으로 열린다', async () => {
    const env = await makeEnv();
    const app = boot(env);
    await app.open('role-0', 'codex', 'Head');
    await app.failover.trigger({ projectId: PID, roleKey: 'role-0', candidateCli: 'claude', selection: CLAUDE });
    await waitUntil(() => expect(savedRole(env, 'role-0')?.status).toBe('acting'));
    await app.service.closeProject(PID);
    expect(savedRole(env, 'role-0')?.status).toBe('acting');
    expect((await app.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(app.drivers.at(-1)!.cli).toBe('claude');
  });
});

describe('REQ-5 종료 조건 두 가지는 복원된 대행에서도 정상 동작', () => {
  const recovered = (cli: CliId): CliQuotaPayload => ({
    cli, detectedAt: AT, installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: AT }, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
  });

  it('ⓑ 사용자 복귀 요청: 원래 AI를 원래 대화 ID로 --resume하고 저장 기록이 normal이 되어 다음 재시작에는 원래 AI로 뜬다', async () => {
    const env = await makeEnv();
    const { originalRefs } = await firstRun(env, ['role-0']);
    const second = boot(env);
    await second.open('role-0', 'codex', 'Head');
    // 복원 직후 인계 브리프를 처리하는 대행 턴이 끝나 유휴가 되어야 복귀할 수 있다(진행 중인 턴은 끊지 않는다).
    second.drivers.at(-1)!.finish();
    await waitUntil(() => expect(second.service.roleRuntime(PID, 'role-0')?.state).toBe('IDLE_PROMPT'));
    const returned = await second.failover.returnRole({ projectId: PID, roleKey: 'role-0' });
    expect(returned.ok, returned.error ?? '').toBe(true);
    const original = second.drivers.at(-1)!;
    expect(original.cli).toBe('codex');
    expect(original.start).toHaveBeenCalledWith(expect.objectContaining({ resume: originalRefs['role-0'] }));
    expect(second.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null });
    await waitUntil(() => expect(savedRole(env, 'role-0')).toBeUndefined());
    await second.service.dispose();
    const third = boot(env);
    await third.open('role-0', 'codex', 'Head');
    expect(third.drivers.at(-1)!.cli).toBe('codex');
    expect(third.service.roleRuntime(PID, 'role-0')?.actingSessionKey).toBeNull();
  });

  it('return-pending으로 저장된 대행도 대행 AI로 복원되고, 유휴가 되면 기존 복귀 규칙대로 원래 AI로 돌아간다', async () => {
    const env = await makeEnv();
    const first = boot(env, { wireState: true });
    await first.open('role-0', 'codex', 'Head');
    await first.failover.trigger({ projectId: PID, roleKey: 'role-0', candidateCli: 'claude', selection: CLAUDE });
    const acting = first.drivers.at(-1)!;
    acting.finish();
    await waitUntil(() => expect(first.service.roleRuntime(PID, 'role-0')?.state).toBe('IDLE_PROMPT'));
    // 대행 턴이 진행 중일 때 복귀를 요청하면 return-pending으로 접수·저장된다.
    expect((await first.service.send(first.service.roleRuntime(PID, 'role-0')!.sessionId!, [{ type: 'text', text: '일 시키기' }])).accepted).toBe(true);
    expect((await first.failover.returnRole({ projectId: PID, roleKey: 'role-0' })).state?.status).toBe('return-pending');
    await waitUntil(() => expect(savedRole(env, 'role-0')?.status).toBe('return-pending'));
    await first.service.dispose();
    const second = boot(env, { wireState: true });
    expect((await second.open('role-0', 'codex', 'Head')).error).toBeNull();
    expect(second.drivers.at(-1)!.cli).toBe('claude'); // 일단 저장 상태대로 대행으로 시작
    second.drivers.at(-1)!.finish(); // 인계 브리프 턴이 끝나 유휴가 되면 기존 규칙이 복귀를 정리한다
    await waitUntil(() => expect(second.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null }));
    await waitUntil(() => expect(savedRole(env, 'role-0')).toBeUndefined());
  });

  it('ⓐ 원래 AI 토큰 복구(한도 갱신)로 자동 복귀하고 그 뒤 재시작하면 원래 AI로 뜬다', async () => {
    const env = await makeEnv();
    await firstRun(env, ['role-0'], 'auto');
    const second = boot(env);
    await second.open('role-0', 'codex', 'Head');
    second.drivers.at(-1)!.finish();
    await waitUntil(() => expect(second.service.roleRuntime(PID, 'role-0')?.state).toBe('IDLE_PROMPT'));
    await second.failover.onQuotaUpdated({ claude: recovered('claude'), codex: recovered('codex'), agy: recovered('agy'), copilot: recovered('copilot') });
    await waitUntil(() => expect(second.service.roleRuntime(PID, 'role-0')).toMatchObject({ cli: 'codex', actingSessionKey: null }));
    await waitUntil(() => expect(savedRole(env, 'role-0')).toBeUndefined());
    const third = boot(env);
    await third.open('role-0', 'codex', 'Head');
    expect(third.drivers.at(-1)!.cli).toBe('codex');
  });
});
