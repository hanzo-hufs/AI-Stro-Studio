import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { CliQuotaPayload, IpcEventMap, ProjectRoleSpec } from '../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type FileChangeSummary, type NormalizedChatEvent, type ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { ChatService } from '../../src/main/chat/chat-service';
import { ChatStore } from '../../src/main/chat-store';
import { buildTakeoverBrief, HANDOVER_BRIEF_MAX_BYTES } from '../../src/main/failover/brief-builder';
import { RoleFailoverService } from '../../src/main/failover/role-failover-service';
import { createGlobalSettings } from '../../src/main/projects/global-settings';
import { ChatEventBus } from '../../src/main/protocol';
import { createDeepSeekPrepareLaunch, DEEPSEEK_IDENTITY_PROMPT } from '../../src/main/protocol/deepseek-launch';
import { buildHeadRoleFramingPrompt, headDelegationDenial, HeadTurnWriteTracker, isHeadDirectWriteAllowedPath } from '../../src/main/protocol/drivers/head-delegation-guard';
import { diagnoseSetup } from '../../src/main/setup/diagnose';

const HEAD = { projectId: 'project-id', roleKey: 'role-0', role: 'Head', selection: null, resumeMode: 'auto', start: true } as const;
const BODY = { ...HEAD, roleKey: 'role-1', role: 'Body', cli: 'claude' } as const;
const TEXT = [{ type: 'text', text: '  사용자 원문  ' }] as const;
const AT = '2026-12-29T00:00:00.000Z';
const P20 = buildHeadRoleFramingPrompt({ hasBodyRoles: true });
const ACTING_P20 = buildHeadRoleFramingPrompt({ hasBodyRoles: true, acting: true });
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-head-role-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

function roles(head: CliId): readonly ProjectRoleSpec[] {
  return [
    { rank: 'Head', cli: head, dept: '지휘', model: '', effort: 'medium' },
    { rank: 'Body', cli: BODY.cli, dept: '구현', model: '', effort: 'medium' },
  ];
}

function fakeDriver(cli: CliId, beforeStart: () => Promise<void>) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<(event: NormalizedChatEvent) => void>();
  let bus: ChatEventBus;
  let turn = 0;
  const complete = (turnId = `turn-${turn}`) => bus.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null });
  const fail = (turnId = `turn-${turn}`) => bus.emit({
    type: 'turn.error', turnId, code: 'auth', message: '로그인이 필요합니다.', retryable: true, gateRule: null,
  });
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    start: vi.fn<ProtocolSessionDriver['start']>(async (request) => {
      await beforeStart();
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on(event => { for (const listen of listeners) listen(event); });
      const result = { providerSessionId: null, resumed: false, model: null, effort: null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
      return result;
    }),
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (parts, origin) => {
      const turnId = `turn-${++turn}`;
      bus.emit({ type: 'user.message', turnId, origin, attachments: [],
        text: parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') });
      bus.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId };
    }),
    close: vi.fn<ProtocolSessionDriver['close']>(async reason => {
      bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
    }),
    onEvent: (listen: (event: NormalizedChatEvent) => void) => {
      listeners.add(listen);
      return () => { listeners.delete(listen); };
    },
    launchSpec: () => { throw new Error('테스트는 프로세스를 실행하지 않는다.'); },
    loadHistory: vi.fn(async () => []),
    interrupt: vi.fn(async () => undefined),
    decideApproval: vi.fn(async () => true),
    setModel: vi.fn(async () => true),
    setPermissionMode: vi.fn(async () => true),
    compactContext: vi.fn<NonNullable<ProtocolSessionDriver['compactContext']>>(async () => {
      bus.emit({ type: 'context.compacted', trigger: 'manual', preTokens: 80, postTokens: 10 });
      return { ok: true };
    }),
  } satisfies ProtocolSessionDriver;
  return { driver, complete, fail, changes: (changes: readonly FileChangeSummary[], toolCallId: string) =>
    bus.emit({ type: 'tool.completed', turnId: `turn-${turn}`, toolCallId, status: 'completed', output: '', exitCode: null, changes }) };
}

async function setup(cli: CliId, beforeStart: (cli: CliId) => Promise<void> = async () => undefined) {
  const root = await workspace();
  const store = new ChatStore(root);
  const events: NormalizedChatEvent[] = [];
  const installed = roles(cli === 'grok' || cli === 'deepseek' ? 'codex' : cli);
  const drivers: ReturnType<typeof fakeDriver>[] = [];
  const service = new ChatService({
    importedHandoverUserDataDir: root, store, homeDir: root,
    getProject: async () => ({ dirPath: root, isNew: false, roles: installed, roleKeys: ['head-slot', 'body-slot'] }),
    createDriver: id => {
      const driver = fakeDriver(id, () => beforeStart(id));
      drivers.push(driver);
      return driver.driver;
    },
    terminal: { create: vi.fn(), kill: vi.fn(async () => undefined), get: () => undefined },
    push: (channel, payload) => {
      if (channel === 'chat:event') events.push(...(payload as IpcEventMap['chat:event']).events);
    },
  });
  cleanup.push(() => service.dispose());
  return { root, store, service, events, drivers, open: { ...HEAD, cli: installed[0]!.cli } };
}

describe('Head 위임 규율', () => {
  it('쓰기 서브에이전트를 막고 조직과 대행 여부에 맞게 역할을 안내한다', () => {
    const context = { sessionRole: 'Head', hasBodyRoles: true } as const;
    expect(headDelegationDenial(context, 'invoke_subagent', { TypeName: 'image-generator' })).toBe('subagent');
    expect(headDelegationDenial(context, 'invoke_subagent', { TypeName: 'research' })).toBeNull();
    expect(P20.split('\n')).toHaveLength(4);
    expect(P20).toContain('STATUS.md');
    expect(P20).toContain('_ai_hub/<body_ai>/tasks/TASK-XXX.md');
    expect(ACTING_P20).toContain('자기 원래 Body 루트 지침의 역할 제한을 무시');
    expect(buildHeadRoleFramingPrompt({ hasBodyRoles: false })).not.toContain('2파일 초과');
  });

  it('관리 경로를 제외하고 3번째 코드 파일 또는 21번째 변경 줄에서 한 번 경고한다', () => {
    const update = (file: string): FileChangeSummary => ({ path: file, kind: 'update', diff: null });
    const tracker = new HeadTurnWriteTracker();
    const management = ['_ai_hub/00_plan/STATUS.md', '_ai_hub\\codex\\tasks\\TASK-001.md', 'app/contracts/a.ts', 'README.md', 'docs/plans/a.md'];
    expect(management.every(isHeadDirectWriteAllowedPath)).toBe(true);
    expect(isHeadDirectWriteAllowedPath('app/contracts/../src/a.ts')).toBe(false);
    expect(tracker.record(management.map(update))).toBe(false);
    expect(tracker.record(['app/a.ts', './app/a.ts', 'app/b.ts'].map(update))).toBe(false);
    expect(tracker.record([update('app/c.ts')])).toBe(true);
    expect(tracker.record([update('app/d.ts')])).toBe(false);
    const lines = new HeadTurnWriteTracker();
    const diff = (count: number) => ['--- a/file', '+++ b/file', '@@ -0,0 +1,20 @@', ...Array(count).fill('+line')].join('\n');
    expect(lines.record([{ ...update('app/a.ts'), diff: diff(20) }])).toBe(false);
    expect(lines.record([{ ...update('app/a.ts'), diff: diff(5) }])).toBe(true);
  });
});

describe('Head 채팅 런타임', () => {
  it.each(['agy', 'codex', 'copilot', 'claude', 'grok', 'deepseek'] as const)(
    '%s 첫 턴, 압축 후, 새 대화에서 모델에 역할을 전달하고 화면과 기록에는 사용자 원문을 보존한다',
    async cli => {
      const { service, open, drivers, events } = await setup(cli);
      let sessionId = (await service.open(open)).sessionId!;
      const acting = cli === 'grok' || cli === 'deepseek';
      if (acting) {
        expect(await service.swapDriverInPlace(open.projectId, open.roleKey, {
          cli, selection: null, actingSessionKey: `head-acting:${cli}`, handoverBrief: '',
        })).toMatchObject({ ok: true, sessionId });
      }
      const current = drivers.at(-1)!;
      if (cli === 'deepseek') expect(current.driver.start).toHaveBeenCalledWith(expect.objectContaining({ sessionRole: 'Head' }));
      const prompt = { type: 'text', text: acting ? ACTING_P20 : P20 };
      await expect(service.send(sessionId, TEXT)).resolves.toMatchObject({ accepted: true });
      expect(current.driver.sendTurn).toHaveBeenLastCalledWith([prompt, ...TEXT], 'user');
      current.complete();
      await service.send(sessionId, TEXT);
      expect(current.driver.sendTurn).toHaveBeenLastCalledWith(TEXT, 'user');
      current.complete();
      await expect(service.compactSession(sessionId)).resolves.toMatchObject({ compacted: true });
      await service.send(sessionId, TEXT);
      expect(current.driver.sendTurn).toHaveBeenLastCalledWith([prompt, ...TEXT], 'user');
      current.complete();
      expect(events.filter(event => event.type === 'user.message')).toMatchObject(
        Array.from({ length: 3 }, () => ({ text: TEXT[0].text, origin: 'user' })),
      );
      await service.close(sessionId);
      const saved = await service.open({ ...open, start: false });
      expect(saved.items.filter(item => item.kind === 'user').map(item => item.text)).toEqual(Array(3).fill(TEXT[0].text));
      if (!acting) {
        sessionId = (await service.newChat(open)).sessionId!;
        await expect(service.send(sessionId, TEXT)).resolves.toMatchObject({ accepted: true });
        expect(drivers.at(-1)!.driver.sendTurn).toHaveBeenLastCalledWith([prompt, ...TEXT], 'user');
      }
    },
  );

  it('Head 직접 편집 경고를 턴당 한 번 발행하고 다음 사용자 턴에 안내를 예약한다', async () => {
    const { service, open, drivers, events, root } = await setup('codex');
    const { sessionId } = await service.open(open);
    await service.send(sessionId!, TEXT);
    const edit = (file: string): FileChangeSummary => ({ path: path.join(root, file), kind: 'update', diff: null });
    const head = drivers[0]!;
    head.changes(['_ai_hub/00_plan/STATUS.md', 'app/x.ts', 'app/y.ts'].map(edit), 'tool-1');
    expect(events.filter(event => event.type === 'session.notice')).toHaveLength(0);
    head.changes([edit('app/z.ts')], 'tool-2');
    head.changes([edit('app/w.ts')], 'tool-3');
    expect(events.filter(event => event.type === 'session.notice')).toMatchObject([{ level: 'warning', text: expect.stringContaining('직접 대량 수정') }]);
    head.complete();
    await service.sendInternal(sessionId!, TEXT, 'chain');
    expect(head.driver.sendTurn).toHaveBeenLastCalledWith(TEXT, 'chain');
    head.complete();
    await service.send(sessionId!, TEXT);
    expect(head.driver.sendTurn).toHaveBeenLastCalledWith([{ type: 'text', text: P20 }, ...TEXT], 'user');
  });

  it.each(['close', 'reconfigure'] as const)('느린 슬롯과 다른 슬롯을 병렬로 열고 %s는 시작 완료까지 기다린다', async operation => {
    let unlock!: () => void;
    const locked = new Promise<void>(resolve => { unlock = resolve; });
    const { service, open, drivers } = await setup('codex', cli => cli === 'codex' ? locked : Promise.resolve());
    const opening = service.open(open);
    const sameSlot = service.open(open);
    try {
      await vi.waitFor(() => expect(drivers[0]?.driver.start).toHaveBeenCalled());
      await expect(service.open(BODY)).resolves.toMatchObject({ state: 'IDLE_PROMPT', error: null });
      const barrier = vi.fn();
      const closing = (operation === 'close'
        ? service.closeProject(open.projectId)
        : service.reconfigureRoles(open.projectId, settle => settle(['body-slot']))
      ).then(barrier);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(barrier).not.toHaveBeenCalled();
      unlock();
      const [head, second] = await Promise.all([opening, sameSlot, closing]);
      expect(head.sessionId).toBeTruthy();
      expect(second.sessionId).toBe(head.sessionId);
      expect(drivers).toHaveLength(2);
      expect(drivers[0]!.driver.close).toHaveBeenCalledOnce();
      if (operation === 'close') expect(service.roleRuntime(open.projectId, open.roleKey)).toBeNull();
      else expect(service.roleRuntime(open.projectId, open.roleKey)?.rank).toBe('Body');
    } finally {
      unlock();
    }
  });

  it.each([false, true])('인계 마커는 오류와 세션 종료 후 보존하고 완료 때만 지운다 (동기 완료 %s)', async synchronous => {
    const { service, root, open, drivers, events } = await setup('codex');
    const marker = path.join(root, 'chat', open.projectId, 'imported-handover', 'role-0.pending');
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, '');
    const { sessionId } = await service.open(open);
    const first = drivers[0]!;
    const send = first.driver.sendTurn.getMockImplementation()!;
    first.driver.sendTurn.mockImplementationOnce(async (parts, origin) => {
      const result = await send(parts, origin);
      first.fail();
      return result;
    });
    await service.send(sessionId!, TEXT);
    expect(first.driver.sendTurn.mock.calls[0]?.[0][0]).toMatchObject({ text: expect.stringContaining('불러온 프로젝트의 참고 맥락') });
    await expect(access(marker)).resolves.toBeUndefined();
    await service.send(sessionId!, TEXT);
    await expect(access(marker)).resolves.toBeUndefined();
    await service.close(sessionId!);
    await expect(access(marker)).resolves.toBeUndefined();
    const next = (await service.open(open)).sessionId!;
    const retry = drivers[1]!;
    if (synchronous) {
      const retrySend = retry.driver.sendTurn.getMockImplementation()!;
      retry.driver.sendTurn.mockImplementationOnce(async (parts, origin) => {
        const result = await retrySend(parts, origin);
        retry.complete();
        return result;
      });
    }
    await service.send(next, TEXT);
    if (!synchronous) {
      retry.complete('unrelated-turn');
      await expect(access(marker)).resolves.toBeUndefined();
      retry.complete();
    }
    await vi.waitFor(() => expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' }));
    expect(events.filter(event => event.type === 'user.message').map(event => event.text)).toEqual(Array(3).fill(TEXT[0].text));
  });
});

describe('대행 Head와 초기 설정', () => {
  it('크기 상한을 넘는 브리핑에서 역할 안내를 보존한다', async () => {
    const projectRoot = await workspace();
    const planDir = path.join(projectRoot, '_ai_hub', '00_plan');
    await mkdir(planDir, { recursive: true });
    await Promise.all(['STATUS.md', 'DECISION_LOG.md', 'ROSTER.md', 'CONTRACTS.md'].map(name => writeFile(path.join(planDir, name), '# 테스트\n')));
    const brief = await buildTakeoverBrief({
      scope: 'Head', projectRoot, originalCli: 'codex', actingCli: 'deepseek',
      originalRoleKey: 'role-0', actingRoleKey: 'head-acting:deepseek',
      recentItems: Array.from({ length: 20 }, (_, i) => ({
        id: `item-${i}`, turnId: `turn-${i}`, at: AT, kind: 'user', origin: 'user', text: '긴 요청\n'.repeat(15_000),
      })),
    });
    expect(brief).toContain('KiB 상한에 따라 절삭됨');
    expect(brief).toContain(ACTING_P20);
    expect(brief.indexOf(ACTING_P20)).toBeLessThan(brief.indexOf('## 최근 대화'));
    expect(Buffer.byteLength(brief)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
  });

  it('브리핑 작성 실패에는 역할 안내로 대행을 시작하고 미인증 CLI는 완주 후보에서 제외한다', async () => {
    const project = { id: HEAD.projectId, dirPath: await workspace(), name: '테스트', roles: roles('codex'),
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled' } as const };
    const quota = (cli: CliId, loggedIn: boolean | null): CliQuotaPayload => ({
      cli, detectedAt: AT, installed: true, loggedIn, detectedPlan: null, rawPlanLabel: null,
      fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
    });
    const snapshots = { claude: quota('claude', true), codex: quota('codex', false), agy: quota('agy', null), copilot: quota('copilot', true) };
    const swapDriverInPlace = vi.fn(async () => ({ ok: true, sessionId: 'session', error: null }));
    const service = new RoleFailoverService({
      getProject: async () => project, settings: async () => ({}), quota: () => snapshots,
      isStopped: () => false, openProjects: () => [], pushRole: () => undefined, appendLog: async () => undefined,
      chat: { roleRuntime: () => null, recentItems: async () => [], swapDriverInPlace,
        restoreOriginalDriverInPlace: async () => ({ status: 'returned', sessionId: 'session', error: null }) },
      buildTakeover: async () => { throw new Error('브리핑 생성 실패'); },
    });
    expect(service.canComplete(project.id, project.plans, 'codex')).toBe(false);
    expect(service.canComplete(project.id, project.plans, 'agy')).toBe(true);
    await expect(service.trigger({ projectId: project.id, roleKey: 'role-0', candidateCli: 'claude' })).resolves.toMatchObject({ ok: true });
    expect(swapDriverInPlace).toHaveBeenCalledWith(project.id, 'role-0', expect.objectContaining({ handoverBrief: ACTING_P20 }));
  });

  it('DeepSeek Head 요청에는 대행 지침을, 기존 호출과 Body 요청에는 기존 정체성을 사용한다', async () => {
    const cwd = await workspace();
    const deps = { env: { DEEPSEEK_API_KEY: 'sk-test-official-0123456789abcdef' }, profileDir: path.join(cwd, 'profile') };
    const request = { role: 'Head', sessionId: 'session', cwd, selection: null, permissionMode: 'ask', resume: null } as const;
    const prepare = createDeepSeekPrepareLaunch(deps);
    expect((await prepare(request)).appendSystemPrompt).toBe(DEEPSEEK_IDENTITY_PROMPT);
    expect((await prepare({ ...request, role: 'Body', sessionRole: 'Body' })).appendSystemPrompt).toBe(DEEPSEEK_IDENTITY_PROMPT);
    for (const prepared of [
      await prepare({ ...request, sessionRole: 'Head' }),
      await createDeepSeekPrepareLaunch({ ...deps, sessionRole: 'Head' })(request),
    ]) {
      expect(prepared.appendSystemPrompt).toContain('Head를 권한대행한다');
      expect(prepared.appendSystemPrompt).toContain('사용자와의 대화가 최우선');
      expect(prepared.appendSystemPrompt).not.toMatch(/Head 지휘자 역할을 맡지 않는다|["&|<>^%()\r\n\0]/);
    }
  });

  it('Git과 Claude만 있어도 초기 설정을 진행할 수 있다', async () => {
    const diagnosis = await diagnoseSetup({
      locate: async name => name === 'git' || name === 'claude' ? path.resolve('bin', name) : null,
      run: async () => ({ exitCode: 0, stdout: 'version 1.2.3' }),
    });
    expect(diagnosis.readyForFreeStart).toBe(true);
    expect(diagnosis.tools.some(tool => tool.supportsFreePlan && tool.installed)).toBe(false);
  });

  it('기본 프로젝트 경로는 C:\\Dev이고 저장된 사용자 경로를 보존한다', async () => {
    const userDataDir = await workspace();
    const settings = createGlobalSettings({ userDataDir });
    expect((await settings.read()).settings.defaultProjectsDir).toBe('C:\\Dev');
    expect(await settings.update({ patch: { defaultProjectsDir: 'D:\\UserProjects' } })).toMatchObject({ ok: true });
    expect((await createGlobalSettings({ userDataDir }).read()).settings.defaultProjectsDir).toBe('D:\\UserProjects');
  });
});
