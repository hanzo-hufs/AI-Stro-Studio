/**
 * TASK-285 REQ-4: C-02 3.3.0 Wave 2 메인 Part A 통합 시험.
 * preview:parse-office · mcp-toolbox:* · claudeCodeMode · 부서 MCP `--mcp-config`(Computer Use 꺼짐).
 * 비밀 env 원문은 단언 메시지에 넣지 않는다.
 */
import { deflateRawSync } from 'node:zlib';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import type { DriverStartRequest, ProtocolLaunchSpec } from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory as mockedCreateFactory } from '../../../src/main/chat';
import { createProtocolDriverFactory } from '../../../src/main/chat/driver-factory';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type AppServicesOptions, type PushFn } from '../../../src/main/ipc/app-services';
import { OFFICIAL_PRESETS } from '../../../src/main/mcp-toolbox/catalog';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';
import { createHarness, startDriver, startRequest } from '../protocol/claude/harness';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled',
};
const SECRET = 'leak-token-9f3c2a1b-do-not-emit';
const MCP_PATH = 'C:\\data\\userData\\mcp-configs\\role-abcd1234abcd1234.json';

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

function buildZip(files: readonly { readonly name: string; readonly data: string }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.from(file.data, 'utf8');
    const stored = deflateRawSync(raw);
    const name = Buffer.from(file.name, 'utf8');
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(8), u16(0), u16(0), u32(0),
      u32(stored.length), u32(raw.length), u16(name.length), u16(0), name, stored,
    ]);
    centrals.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(0), u32(0),
      u32(stored.length), u32(raw.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name,
    ]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0),
  ]);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

function minimalXlsx(): Uint8Array {
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return buildZip([
    { name: 'xl/workbook.xml', data: `<?xml version="1.0"?><workbook ${ns}><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hello</t></is></c></row></sheetData></worksheet>' },
  ]);
}

function minimalDocx(): Uint8Array {
  return buildZip([
    { name: 'word/document.xml', data: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hello doc</w:t></w:r></w:p></w:body></w:document>' },
  ]);
}

async function boot(extra: Partial<AppServicesOptions> = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-v16-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
  vi.mocked(mockedCreateFactory).mockReturnValue(() => {
    throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.');
  });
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
    root, userDataDir, services, push, invoke: services.handlers.invoke,
    async close() {
      await services.dispose().catch(() => undefined);
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function openProject(t: Awaited<ReturnType<typeof boot>>, name = 'office'): Promise<{ dirPath: string; projectId: string }> {
  const dirPath = path.join(t.root, name);
  await mkdir(dirPath);
  const created = await t.invoke['project:create']({
    mode: 'open', name, dirPath, kitVersion: '1.0.0', initGit: false,
    topic: '주제', orgPreset: 'A', plans: PLANS,
    roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
  });
  expect(created.ok, created.error ?? '').toBe(true);
  return { dirPath, projectId: created.project!.id };
}

describe('REQ-1 preview:parse-office', () => {
  it('허용 경로 밖 .xlsx 는 not-allowed 이다', async () => {
    const t = await boot();
    try {
      const outside = path.join(t.root, 'outside.xlsx');
      await writeFile(outside, Buffer.from(minimalXlsx()));
      const result = await t.invoke['preview:parse-office']({ path: outside });
      expect(result).toMatchObject({ ok: false, reason: 'not-allowed' });
    } finally { await t.close(); }
  });

  it('정상 최소 .xlsx / .docx 는 ok:true 구조로 돌아온다', async () => {
    const t = await boot();
    try {
      const { dirPath } = await openProject(t);
      const xlsxPath = path.join(dirPath, 'book.xlsx');
      const docxPath = path.join(dirPath, 'note.docx');
      await writeFile(xlsxPath, Buffer.from(minimalXlsx()));
      await writeFile(docxPath, Buffer.from(minimalDocx()));
      const xlsx = await t.invoke['preview:parse-office']({ path: xlsxPath });
      expect(xlsx).toMatchObject({ ok: true, kind: 'xlsx', totalSheets: 1 });
      if (xlsx.ok && xlsx.kind === 'xlsx') {
        expect(xlsx.sheets[0]?.name).toBe('Sheet1');
        expect(xlsx.sheets[0]?.rows[0]).toEqual(['hello']);
      }
      const docx = await t.invoke['preview:parse-office']({ path: docxPath });
      expect(docx).toMatchObject({ ok: true, kind: 'docx', truncated: false });
      if (docx.ok && docx.kind === 'docx') {
        expect(docx.blocks.some(block => block.kind === 'paragraph' && block.text.includes('hello doc'))).toBe(true);
      }
    } finally { await t.close(); }
  });

  it('손상 바이트 .xlsx 는 parse-failed 이다', async () => {
    const t = await boot();
    try {
      const { dirPath } = await openProject(t, 'broken');
      const broken = path.join(dirPath, 'bad.xlsx');
      await writeFile(broken, Buffer.from('not-a-zip-office-file'));
      const result = await t.invoke['preview:parse-office']({ path: broken });
      expect(result).toMatchObject({ ok: false, reason: 'parse-failed' });
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    } finally { await t.close(); }
  });
});

describe('REQ-2 mcp-toolbox:* 왕복 · 비밀 0바이트', () => {
  const prevKey = process.env.PERPLEXITY_API_KEY;
  afterEach(() => {
    if (prevKey === undefined) delete process.env.PERPLEXITY_API_KEY;
    else process.env.PERPLEXITY_API_KEY = prevKey;
  });

  it('초기 state 는 프리셋 6종 기본 OFF 이고 envPresent 는 boolean 만 싣는다', async () => {
    process.env.PERPLEXITY_API_KEY = SECRET;
    const t = await boot();
    try {
      const { state } = await t.invoke['mcp-toolbox:state']({});
      expect(state.servers).toHaveLength(OFFICIAL_PRESETS.length);
      expect(state.servers.every(server => server.preset && server.enabled === false)).toBe(true);
      expect(state.servers.map(server => server.id)).toEqual(OFFICIAL_PRESETS.map(preset => preset.id));
      const serialized = JSON.stringify(state);
      expect(serialized.includes(SECRET)).toBe(false);
      const perplexity = state.servers.find(server => server.id === 'perplexity');
      expect(perplexity?.envPresent).toEqual({ PERPLEXITY_API_KEY: true });
      expect(Object.values(perplexity?.envPresent ?? {}).every(flag => flag === true || flag === false)).toBe(true);
      expect(state.servers.find(server => server.id === 'local-verify')?.local).toBe(true);
    } finally { await t.close(); }
  });

  it('set-enabled → set-role-bindings → add-custom / remove-custom 왕복', async () => {
    const t = await boot();
    try {
      const { projectId } = await openProject(t, 'mcp');
      const enabled = await t.invoke['mcp-toolbox:set-enabled']({ serverId: 'context7', enabled: true });
      expect(enabled.ok, enabled.error ?? '').toBe(true);
      expect(enabled.state.servers.find(server => server.id === 'context7')?.enabled).toBe(true);

      const bound = await t.invoke['mcp-toolbox:set-role-bindings']({
        projectId, roleKey: 'role-0', serverIds: ['context7'],
      });
      expect(bound.ok, bound.error ?? '').toBe(true);
      expect(bound.state.roleBindings[projectId]?.['role-0']).toEqual(['context7']);

      const added = await t.invoke['mcp-toolbox:add-custom']({
        id: 'docs-search', command: 'npx', args: ['-y', '@example/mcp-read'], requiredEnv: ['EXAMPLE_API_KEY'],
      });
      expect(added.ok, added.error ?? '').toBe(true);
      const custom = added.state.servers.find(server => server.id === 'docs-search');
      expect(custom).toMatchObject({ preset: false, enabled: false, command: 'npx', hasWriteTools: false });
      expect(custom?.envPresent).toEqual({ EXAMPLE_API_KEY: false });

      const removed = await t.invoke['mcp-toolbox:remove-custom']({ id: 'docs-search' });
      expect(removed.ok, removed.error ?? '').toBe(true);
      expect(removed.state.servers.some(server => server.id === 'docs-search')).toBe(false);
    } finally { await t.close(); }
  });
});

describe('REQ-3 ClaudeStreamJsonDriver 부서 MCP --mcp-config (Computer Use 꺼짐)', () => {
  it('enabled:false + prepareMcpConfig 경로 → --no-chrome 과 --mcp-config 를 함께 붙인다', async () => {
    const prepare = vi.fn(async () => MCP_PATH);
    const h = createHarness({ computerUse: { enabled: false, prepareMcpConfig: prepare } });
    await startDriver(h);
    expect(prepare).toHaveBeenCalledTimes(1);
    const args = h.calls[0]?.args ?? [];
    expect(args).toContain('--no-chrome');
    expect(args).not.toContain('--chrome');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe(MCP_PATH);
    expect(args.lastIndexOf('--mcp-config')).toBeGreaterThan(args.lastIndexOf('--no-chrome'));
  });

  it('prepareMcpConfig 가 null 이면 --mcp-config 를 붙이지 않는다', async () => {
    const prepare = vi.fn(async () => null);
    const h = createHarness({ computerUse: { enabled: false, prepareMcpConfig: prepare } });
    await startDriver(h);
    expect(prepare).toHaveBeenCalledTimes(1);
    const args = h.calls[0]?.args ?? [];
    expect(args).toContain('--no-chrome');
    expect(args).not.toContain('--mcp-config');
  });

  it('팩토리는 computerUse 꺼져 있어도 prepareRoleMcpConfig 가 있으면 prepareMcpConfig 를 넘긴다', async () => {
    const adapter = (executableName: string) => ({
      executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
    });
    const adapters = new Map<CliId, ReturnType<typeof adapter>>([
      ['claude', adapter('claude.exe')],
      ['codex', adapter('codex.cmd')],
      ['agy', adapter('agy.exe')],
      ['copilot', adapter('copilot.cmd')],
    ]);
    const seen: Array<{ projectId: string; roleKey: string; workspaceRoot: string; computerUse: boolean }> = [];
    const factory = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: name => `C:\\bin\\${name}`,
      env: { Path: 'C:\\Windows' },
      homeDir: 'C:\\home',
      platform: 'win32',
      resolveComputerUse: () => false,
      resolveRoleMcpContext: () => ({ projectId: 'p1', roleKey: 'security', workspaceRoot: 'C:\\work\\proj' }),
      prepareRoleMcpConfig: input => {
        seen.push(input);
        return MCP_PATH;
      },
    });
    type WithDeps = { deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } } };
    const driver = factory('claude') as unknown as WithDeps;
    expect(driver.deps.computerUse?.enabled).toBe(false);
    expect(await driver.deps.computerUse?.prepareMcpConfig?.()).toBe(MCP_PATH);
    expect(seen).toEqual([{ projectId: 'p1', roleKey: 'security', workspaceRoot: 'C:\\work\\proj', computerUse: false }]);

    const empty = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: name => `C:\\bin\\${name}`,
      env: { Path: 'C:\\Windows' },
      homeDir: 'C:\\home',
      platform: 'win32',
      resolveComputerUse: () => false,
      prepareRoleMcpConfig: () => null,
    })('claude') as unknown as WithDeps;
    expect(await empty.deps.computerUse?.prepareMcpConfig?.()).toBeNull();
    const request: DriverStartRequest = {
      sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null,
    };
    const args = (empty as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec }).launchSpec(request).args;
    expect(args).toContain('--no-chrome');
    expect(args).not.toContain('--mcp-config');
  });
});

describe('REQ-2·4 claudeCodeMode 전역 설정', () => {
  it('기본 false 이고 settings:global-update 로 true/false 를 저장·복원한다', async () => {
    const t = await boot();
    try {
      const initial = await t.invoke['settings:global-read']({});
      expect(initial.settings.claudeCodeMode).toBe(false);
      const on = await t.invoke['settings:global-update']({ patch: { claudeCodeMode: true } });
      expect(on.ok, on.error ?? '').toBe(true);
      expect(on.settings.claudeCodeMode).toBe(true);
      expect((await t.invoke['settings:global-read']({})).settings.claudeCodeMode).toBe(true);
      const off = await t.invoke['settings:global-update']({ patch: { claudeCodeMode: false } });
      expect(off.ok, off.error ?? '').toBe(true);
      expect(off.settings.claudeCodeMode).toBe(false);
      expect((await t.invoke['settings:global-read']({})).settings.claudeCodeMode).toBe(false);
    } finally { await t.close(); }
  });
});
