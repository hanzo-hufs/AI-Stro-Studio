/**
 * TASK-735: 조직 개편 완료 → Head 자동 체인 깨우기(DEC-687) · 전 클라이언트 실시간 편성 갱신(DEC-685) · 첨부 파서 지연 로딩(TASK-730 §6-2).
 * 메인은 가짜 CLI 드라이버로 실제 `createAppServices`를, 화면은 Chromium에서 실제 컴포넌트를 돌려 확인한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../contracts/cli-adapter';
import type { ProjectRoleSpec, ProjectSummary, RestructureStatePayload } from '../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver,
} from '../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../src/main/chat';
import { watchHub } from '../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../src/main/ipc/app-services';
import { createRestructureService } from '../src/main/projects/restructure';
import { ChatEventBus } from '../src/main/protocol';
import type { CliQuotaSnapshot } from '../src/main/protocol/quota-probe';
import { ingestSetupAttachments } from '../src/main/setup-session/attachments';

vi.mock('../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../src/main/chat', async original => ({
  ...await original<typeof import('../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../src/main/hub-watcher', async original => ({
  ...await original<typeof import('../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../src/main/projects/restructure', async original => {
  const actual = await original<typeof import('../src/main/projects/restructure')>();
  return { ...actual, createRestructureService: vi.fn(actual.createRestructureService) };
});
vi.mock('../src/main/protocol/quota-probe', async original => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    // 요금제가 감지돼야 백그라운드 감지가 끝난 뒤의 개편도 `비활성 CLI`로 거부되지 않는다.
    cli, detectedAt: new Date().toISOString(), detectedPlan: cli === 'codex' ? 'plus' : 'pro', rawPlanLabel: null,
    installed: true, loggedIn: true, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await original<typeof import('../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const oldTeam: ProjectRoleSpec = { rank: 'Body', dept: '문서·릴리스 보조팀', cli: 'claude', model: 'claude-sonnet', effort: 'medium' };
const newTeam: ProjectRoleSpec = { rank: 'Body', dept: '품질 검증팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const project = (dirPath: string, roles: readonly ProjectRoleSpec[]): ProjectSummary => ({
  id: 'p1', name: '시험 프로젝트', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
  plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles, hasHub: true, hasGit: false, lastOpenedAt: '2026-12-31T00:00:00.000Z',
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
async function tempDir(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-735-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

// ───────────────────────── DEC-687 ─────────────────────────
describe('DEC-687 조직 개편 완료 → Head 자동 체인', () => {
  const WAKE = '조직개편이 완료되었습니다. 새 역할 편성을 확인하고 보류 중인 다음 작업을 이어서 진행해 주세요.';
  const START = '[역할 변경 동기화 시작]';

  function fakeHead() {
    const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
    const sent: { readonly origin: string; readonly text: string }[] = [];
    const rejections: ('busy' | 'not-started')[] = [];
    let bus!: ChatEventBus;
    let turn = 0;
    const engine = PROTOCOL_ENGINE_BY_CLI.codex;
    const driver = {
      cli: 'codex', engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
      launchSpec(): never { throw new Error('테스트는 CLI를 실행하지 않습니다.'); },
      async start(input: DriverStartRequest) {
        bus = new ChatEventBus({ sessionId: input.sessionId });
        bus.on(event => { for (const listener of listeners) listener(event); });
        const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'gpt-6.2-sol', effort: 'high' };
        bus.emit({ type: 'session.bound', ...result, cli: 'codex', engine, cliVersion: null, permissionMode: input.permissionMode });
        return result;
      },
      onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      loadHistory: async () => [],
      sendTurn: async (parts: Parameters<ProtocolSessionDriver['sendTurn']>[0], origin: Parameters<ProtocolSessionDriver['sendTurn']>[1]) => {
        const reason = rejections.shift();
        if (reason !== undefined) return { accepted: false, reason } as const;
        sent.push({ origin, text: parts.map(part => part.type === 'text' ? part.text : '').join('') });
        const turnId = `t${turn += 1}`;
        bus.emit({ type: 'turn.started', turnId, origin });
        return { accepted: true, turnId } as const;
      },
      setModel: async () => true, setPermissionMode: async () => true, decideApproval: async () => true, interrupt: async () => undefined,
      close: async (reason: Parameters<ProtocolSessionDriver['close']>[0]) => { bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); },
    } satisfies ProtocolSessionDriver;
    return {
      driver, sent, rejections,
      endTurn: () => bus.emit({
        type: 'turn.completed', turnId: `t${turn}`, stopReason: 'end_turn', usage: null, costUsd: null, durationMs: null,
      } as unknown as Parameters<ChatEventBus['emit']>[0]),
    };
  }

  async function harness(options: { readonly openHead?: boolean } = {}) {
    const root = await tempDir();
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    vi.mocked(watchHub).mockImplementation(() => ({
      close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
    }));
    const cli = fakeHead();
    vi.mocked(createProtocolDriverFactory).mockReturnValue(() => cli.driver);
    const dirPath = path.join(root, 'workspace');
    await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project(dirPath, [head, oldTeam])]));
    vi.mocked(createRestructureService).mockClear();
    const push = vi.fn<PushFn>();
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push, updater: { disabled: true }, getPreviewHost: () => null,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    cleanups.push(() => services.dispose());
    const { invoke, send } = services.handlers;
    expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
    let sessionId = '';
    if (options.openHead !== false) {
      const opened = await invoke['chat:open']({
        projectId: 'p1', roleKey: 'role-0', cli: 'codex', role: 'Head', selection: { model: head.model, effort: head.effort }, resumeMode: 'auto', start: true,
      });
      expect(opened.error).toBeNull();
      sessionId = opened.sessionId!;
      if (cli.sent.length > 0) cli.endTurn(); // 첫 열기 안내 턴
      cli.sent.length = 0;
    }
    const settle = () => new Promise<void>(resolve => { setTimeout(resolve, 50); });
    return {
      ...cli, invoke, send, push, settle, sessionId,
      deps: vi.mocked(createRestructureService).mock.calls[0]![0],
      chains: () => cli.sent.filter(item => item.origin === 'chain'),
      /** 자동 턴이 정확히 `count`건이 될 때까지 기다리고, 그 뒤 더 늘지 않는지 본다. */
      expectChains: async (count: number) => {
        await vi.waitFor(() => expect(cli.sent.filter(item => item.origin === 'chain')).toHaveLength(count), { timeout: 10_000 });
        await settle();
        expect(cli.sent.filter(item => item.origin === 'chain')).toHaveLength(count);
      },
      say: (text: string) => invoke['chat:send']({ sessionId, parts: [{ type: 'text', text }] }),
      restructure: async (roles: readonly ProjectRoleSpec[] = [head, newTeam]) => {
        const result = await invoke['project:restructure-apply']({ projectId: 'p1', action: 'apply-now', roles, irreversibleAck: true });
        expect(result.ok, result.error ?? '').toBe(true);
        await settle();
        return result.state;
      },
    };
  }

  it('Head가 유휴이면 즉시 한 번 보내고, 편성 블록은 한 번만 실리며 다음 사용자 전송에 다시 붙지 않는다', async () => {
    const t = await harness();
    await t.restructure();
    await t.expectChains(1);
    const { text } = t.chains()[0]!;
    expect(text).toContain(WAKE);
    expect(text.split(START)).toHaveLength(2);
    expect(text).toContain('품질 검증팀');
    t.endTurn();
    await t.settle();
    await t.expectChains(1);
    expect(await t.say('다음')).toMatchObject({ accepted: true });
    expect(t.sent.at(-1)!.text).not.toContain(START);
  });

  it('같은 완료 이벤트를 다시 받으면 보내지 않고, 새 개편은 다시 한 번 보낸다', async () => {
    const t = await harness();
    const state = await t.restructure();
    t.endTurn();
    t.deps.push(state);
    t.deps.onThaw?.('p1');
    await t.settle();
    await t.expectChains(1);
    await t.restructure([head, newTeam, oldTeam]);
    await t.expectChains(2);
  });

  it('Head가 작업 중이면 기다렸다가 턴이 끝날 때 한 번만 보낸다', async () => {
    const t = await harness();
    expect(await t.say('작업')).toMatchObject({ accepted: true });
    await t.restructure();
    expect(t.chains()).toHaveLength(0);
    t.endTurn();
    await t.settle();
    await t.expectChains(1);
    expect(t.chains()[0]!.text).toContain(START);
    t.endTurn();
    await t.settle();
    await t.expectChains(1);
  });

  it('유휴 상태에서 전송이 거부되면 잠시 뒤 다시 보내고, 편성 블록을 잃지 않는다', async () => {
    const t = await harness();
    t.rejections.push('busy');
    await t.restructure();
    expect(t.chains()).toHaveLength(0);
    await t.expectChains(1);
    expect(t.chains()[0]!.text).toContain(START);
  });

  it('E-STOP 중에는 유휴·작업 중 모두 보내지 않고, 편성 블록은 다음 사용자 전송에 남는다', async () => {
    const idle = await harness();
    idle.send['chain:estop']({ active: true });
    await idle.restructure();
    idle.send['chain:estop']({ active: false });
    await idle.settle();
    expect(idle.chains()).toHaveLength(0);
    expect(await idle.say('재개')).toMatchObject({ accepted: true });
    expect(idle.sent.at(-1)!.text).toContain(START);

    const busy = await harness();
    await busy.say('작업');
    await busy.restructure();
    busy.send['chain:estop']({ active: true });
    busy.endTurn();
    await busy.settle();
    expect(busy.chains()).toHaveLength(0);
  });

  it('살아 있는 Head 세션이 없거나 개편이 실패하면 보내지 않고 오류도 없다', async () => {
    const closed = await harness({ openHead: false });
    await closed.restructure();
    expect(closed.sent).toHaveLength(0);

    const failed = await harness();
    failed.deps.push({ projectId: 'p1', phase: 'failed', proposalId: null, summary: '', frozen: false, updatedAt: '2026-12-31T01:00:00.000Z', error: '실패' });
    failed.deps.onThaw?.('p1');
    await failed.settle();
    expect(failed.chains()).toHaveLength(0);
  });
}, 60_000);

// ───────────────────────── TASK-730 §6-2 ─────────────────────────
describe('TASK-730 §6-2 첨부 파서 지연 로딩', () => {
  function zip(files: Readonly<Record<string, string>>): string {
    const num = (size: 2 | 4, value: number) => { const b = Buffer.alloc(size); b.writeUIntLE(value, 0, size); return b; };
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [fileName, text] of Object.entries(files)) {
      const name = Buffer.from(fileName);
      const raw = Buffer.from(text);
      const data = deflateRawSync(raw);
      const common = [num(2, 0), num(2, 8), num(4, 0), num(4, 0), num(4, data.length), num(4, raw.length), num(2, name.length), num(2, 0)];
      const local = Buffer.concat([num(4, 0x04034b50), num(2, 20), ...common, name, data]);
      centrals.push(Buffer.concat([num(4, 0x02014b50), num(2, 20), num(2, 20), ...common, num(2, 0), num(2, 0), num(2, 0), num(4, 0), num(4, offset), name]));
      locals.push(local);
      offset += local.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.concat([num(4, 0x06054b50), num(2, 0), num(2, 0), num(2, centrals.length), num(2, centrals.length), num(4, directory.length), num(4, offset), num(2, 0)]);
    return Buffer.concat([...locals, directory, end]).toString('base64');
  }

  it('정적 import가 없고 .docx·.xlsx 본문을 그대로 읽는다', async () => {
    const source = readFileSync(new URL('../src/main/setup-session/attachments.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^import .*office-parsers/m);
    expect(source.match(/await import\('\.\.\/preview\/office-parsers/g)).toHaveLength(2);

    const [docx, xlsx, broken] = await ingestSetupAttachments({ projectDir: await tempDir(), files: [
      { name: '기획.docx', bytesBase64: zip({ 'word/document.xml': '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>기획 본문</w:t></w:r></w:p></w:body></w:document>' }) },
      { name: '예산.xlsx', bytesBase64: zip({
        'xl/workbook.xml': '<workbook><sheets><sheet name="예산" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>인건비</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
      }) },
      { name: '손상.docx', bytesBase64: Buffer.from('not a zip').toString('base64') },
    ] });
    expect(docx).toMatchObject({ kind: 'document', extractedText: '기획 본문' });
    expect(xlsx).toMatchObject({ kind: 'document', extractedText: '인건비\t42\n' });
    expect(broken!.extractedText).toContain('첨부 파일: 손상.docx');
  });
});

// ───────────────────────── DEC-685 ─────────────────────────
describe('DEC-685 개편 완료 → 전 클라이언트 실시간 갱신(Chromium)', { timeout: 30_000 }, () => {
  const renderer = new URL('../src/renderer/', import.meta.url);
  let browser: Browser;
  let page: Page;
  let bundle = '';

  beforeAll(async () => {
    const entry = 'v262-restructure-fixture';
    const from = (file: string) => JSON.stringify(fileURLToPath(new URL(file, renderer)).replaceAll('\\', '/'));
    // 네트워크·네이티브 저장소와 거대한 지휘실 화면만 대역으로 바꾼다. App·useStudio·TabletApp·MobileAppRoot는 실제 코드다.
    const stubs: Readonly<Record<string, string>> = {
      'remote/remote-bridge.ts': 'export const MAX_RECONNECT_ATTEMPTS = 10; export const createRemoteAistroBridge = () => window.T.bridge;',
      'remote/secure-credential-store.ts': `
        export const consumePendingPairUrl = async () => ({ url: null });
        export const createNativeSecureCredentialStore = () => ({ load: async () => window.T.credentials, save: async () => true, clear: async () => undefined });`,
      'components/shell/Studio.tsx': `
        import { createElement as h } from 'react';
        const names = (list) => list.map((p) => p.roles.map((r) => r.dept + '/' + r.cli).join(',')).join('|');
        export const Studio = (props) => h('pre', { id: 'studio' }, 'local=' + names(props.projects) + ' remote=' + names((props.remoteProjects ?? []).map((p) => p.project ?? p)));`,
    };
    const result = await build({
      configFile: false, logLevel: 'silent',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      oxc: { jsx: { runtime: 'automatic', development: false } },
      plugins: [{
        name: entry,
        enforce: 'pre',
        resolveId: (id) => (id === entry ? `\0${entry}` : undefined),
        load: (id) => {
          const stub = Object.keys(stubs).find((file) => id.replaceAll('\\', '/').endsWith(`/src/renderer/${file}`));
          if (stub !== undefined) return { code: stubs[stub]!, moduleType: 'js' };
          return id === `\0${entry}` ? `
            import { createElement as h, useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import { App } from ${from('App.tsx')};
            import { useStudio } from ${from('data/useStudio.ts')};
            import { MobileAppRoot, useDeskSessions } from ${from('mobile/mobile-entry.tsx')};
            import { TabletApp } from ${from('tablet/tablet-entry.tsx')};
            const root = createRoot(document.getElementById('root'));
            const Harness = ({ initial }) => {
              const [project, setProject] = useState(initial);
              window.T.setProject = setProject;
              const data = useStudio(project);
              return h('pre', { id: 'studio' }, data.sessions.map((s) => s.key + '=' + s.role.dept + '/' + s.role.cli).join(','));
            };
            const Desks = ({ initial }) => {
              const [project, setProject] = useState(initial);
              window.T.setProject = setProject;
              const { history } = useDeskSessions(window.T.remote.ipc, true, project, false);
              return h('pre', null, 'desks ' + Object.entries(history).map(([key, list]) => key + '=' + list.map((m) => m.text ?? m.content ?? JSON.stringify(m)).join('+')).join(' '));
            };
            Object.assign(window.T, { App, Harness, Desks, MobileAppRoot, TabletApp, show: (type, props) => root.render(h(type, props)) });
          ` : undefined;
        },
      }],
      build: { write: false, rolldownOptions: { input: entry }, lib: { entry, name: 'RestructureFixture', formats: ['iife'] } },
    });
    const output = Array.isArray(result) ? result[0]! : result;
    if (!('output' in output)) throw new Error('테스트 번들을 읽을 수 없습니다.');
    bundle = output.output.find((item) => item.type === 'chunk')!.code;
    const executablePath = chromium.executablePath();
    browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : { channel: 'msedge' });
  }, 120_000);
  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); });

  const run = <R,>(body: string) => page.evaluate(`(async () => { const T = window.T; ${body} })()`) as Promise<R>;
  const before = project('C:/w', [head, oldTeam]);
  const after = project('C:/w', [head, newTeam]);
  const count = (host: 'local' | 'remote', channel: string) =>
    run<number>(`return T.${host}.calls.filter((c) => c === ${JSON.stringify(channel)}).length;`);

  /** 가짜 호스트: `projects`를 바꾸고 `emit`으로 푸시한다. 모르는 채널은 거부한다(화면은 조용히 넘긴다). */
  async function open(show: string) {
    page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><div id="root"></div>' }));
    await page.goto('http://fixture.test/');
    await page.evaluate(`
      const createHost = () => {
        const listeners = new Map();
        const host = { projects: [${JSON.stringify(before)}], calls: [], items: {} };
        const answers = {
          'project:list': () => ({ projects: host.projects }),
          'project:open': () => ({ ok: true, project: host.projects[0], error: null }),
          'chat:open': (r) => ({ sessionId: 's-' + r.roleKey, state: 'IDLE_PROMPT', items: host.items[r.roleKey] ?? [], hasMore: false, resumed: true, error: null }),
          'chat:queued-list': () => ({ byRole: {} }),
          'queue:list': () => ({ items: [] }),
          'preview:list': () => ({ entries: [] }),
          'mcp-toolbox:state': () => ({ state: { roleStatuses: {} } }),
          'remote-client:session-load': () => ({ session: null }),
        };
        host.ipc = {
          invoke: async (channel, request) => {
            host.calls.push(channel);
            if (!answers[channel]) throw new Error('unsupported ' + channel);
            return structuredClone(answers[channel](request));
          },
          send: () => undefined,
          on: (channel, listener) => {
            const set = listeners.get(channel) ?? listeners.set(channel, new Set()).get(channel);
            set.add(listener);
            return () => set.delete(listener);
          },
        };
        host.emit = (channel, payload) => [...(listeners.get(channel) ?? [])].forEach((listener) => listener(payload));
        return host;
      };
      const connected = { status: 'connected', endpoint: { url: 'http://192.168.0.2:1', mode: 'lan', latencyMs: 1 }, reconnectAttempt: 0, lastSeq: 0, lastError: null };
      const remote = createHost();
      const credentials = {
        hostId: 'host', deviceId: 'device', deviceSecret: 'c2VjcmV0', accessToken: 'a', refreshToken: 'r', trustTier: 'standard', baseUrl: 'http://192.168.0.2:1', lanUrl: 'http://192.168.0.2:1',
      };
      window.T = {
        local: createHost(), remote, credentials,
        bridge: {
          ipc: remote.ipc, connect: async () => undefined, disconnect: () => undefined, getConnectionState: () => connected,
          onConnectionStateChange: (listener) => { listener(connected); return () => undefined; },
        },
        restructure: (host, phase, updatedAt) => host.emit('project:restructure-state', { projectId: 'p1', phase, proposalId: null, summary: '', frozen: false, updatedAt, error: null }),
      };
    `);
    await page.evaluate(bundle);
    await run(show);
  }
  const text = () => page.locator('#root').innerText();
  const waitText = (value: string) => page.waitForFunction((needle) => document.getElementById('root')!.innerText.includes(needle), value);
  /** 비완료 단계 무시 → 완료 1회 조회·새 편성 표시 → 같은 완료 무시. */
  async function verifyLiveSync(host: 'local' | 'remote') {
    await waitText(oldTeam.dept);
    await page.waitForTimeout(200);
    const base = await count(host, 'project:list');
    await run(`T.${host}.projects = [${JSON.stringify(after)}];
      for (const phase of ['idle', 'scheduled', 'running', 'failed']) T.restructure(T.${host}, phase, 'u0');`);
    await page.waitForTimeout(200);
    expect(await count(host, 'project:list')).toBe(base);
    expect(await text()).toContain(oldTeam.dept);
    await run(`T.restructure(T.${host}, 'completed', 'u1'); T.restructure(T.${host}, 'completed', 'u1');`);
    await waitText(newTeam.dept);
    await page.waitForTimeout(200);
    expect(await text()).not.toContain(oldTeam.dept);
    expect(await count(host, 'project:list')).toBe(base + 1);
    await run(`T.restructure(T.${host}, 'completed', 'u2');`);
    await page.waitForTimeout(200);
    expect(await count(host, 'project:list')).toBe(base + 2);
  }

  it('App 로컬: 새 부서명·AI로 바뀐다', async () => {
    await open('globalThis.aiStro = { ipc: T.local.ipc }; T.show(T.App, {});');
    await verifyLiveSync('local');
    expect(await text()).toContain(`local=지휘실/codex,${newTeam.dept}/codex`);
  });

  it('App 원격 PC: 원격 목록만 다시 읽고 로컬 목록은 건드리지 않는다', async () => {
    await open(`globalThis.aiStro = { ipc: T.local.ipc };
      localStorage.setItem('aistro.bootstrap.mode.v1', JSON.stringify({ mode: 'remote', meta: { hostId: 'host', deviceId: 'device', deviceName: '집 PC' } }));
      T.local.projects = [];
      T.show(T.App, { remoteAuth: { deviceId: 'device' } });`);
    await waitText('remote=지휘실');
    const local = await count('local', 'project:list');
    await verifyLiveSync('remote');
    expect(await count('local', 'project:list')).toBe(local);
  });

  it('useStudio: 완료 때만 자리별 MCP 상태를 한 번 다시 읽고, 새 편성이 오면 바뀐 자리만 다시 연다', async () => {
    await open(`globalThis.aiStro = { ipc: T.local.ipc }; T.show(T.Harness, { initial: ${JSON.stringify(before)} });`);
    await waitText(`role-1=${oldTeam.dept}/claude`);
    await page.waitForTimeout(200);
    const mcp = await count('local', 'mcp-toolbox:state');
    const opens = await count('local', 'chat:open');
    await run("T.restructure(T.local, 'running', 'u0'); T.restructure(T.local, 'failed', 'u0');");
    expect(await count('local', 'mcp-toolbox:state')).toBe(mcp);
    await run(`T.restructure(T.local, 'completed', 'u1'); T.restructure(T.local, 'completed', 'u1'); T.setProject(${JSON.stringify(after)});`);
    await waitText(`role-1=${newTeam.dept}/codex`);
    await page.waitForTimeout(200);
    expect(await count('local', 'mcp-toolbox:state')).toBe(mcp + 1);
    expect(await count('local', 'chat:open')).toBe(opens + 1);
  });

  it('태블릿: 새 부서명으로 바뀐다', async () => {
    await open('T.show(T.TabletApp, {});');
    await verifyLiveSync('remote');
  });

  const mobile = `T.show(T.MobileAppRoot, { initialTab: 'office', initialConnection: {
    credentials: T.credentials, bridge: T.bridge, pushRouter: { handleEvent: async () => undefined }, hostLabel: 'host', hostId: 'host',
    setResyncHandler: () => undefined, setHostStatusHandler: () => undefined, ensureNotificationPermission: async () => 'granted' } });`;

  it('모바일: 새 부서명으로 바뀐다', async () => {
    await open(mobile);
    await verifyLiveSync('remote');
  });

  it('모바일·태블릿 공용 대화: 부서가 바뀐 자리의 옛 대화는 비우고 그대로인 Head 대화는 남긴다', async () => {
    const item = (id: string, markdown: string) => ({ kind: 'assistant', id, at: '2026-12-31T00:00:00.000Z', turnId: id, markdown, streaming: false });
    await open(`T.remote.items = { 'role-0': [${JSON.stringify(item('h1', 'Head 대화'))}], 'role-1': [${JSON.stringify(item('b1', '옛 부서 대화'))}] };
      T.show(T.Desks, { initial: ${JSON.stringify(before)} });`);
    await waitText('옛 부서 대화');
    await run(`T.remote.items['role-1'] = [${JSON.stringify(item('n1', '새 부서 대화'))}]; T.setProject(${JSON.stringify(after)});`);
    await waitText('새 부서 대화');
    expect(await text()).not.toContain('옛 부서 대화');
    expect(await text()).toContain('Head 대화');
  });
});
