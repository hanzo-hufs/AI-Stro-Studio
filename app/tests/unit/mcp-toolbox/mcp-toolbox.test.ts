/**
 * TASK-280 REQ-3: MCP 도구함 단위·적대적 테스트.
 * 비밀 env 원문은 단언 메시지에도 넣지 않고, 고정 토큰이 직렬화 결과에 0바이트인지로만 검사한다.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OFFICIAL_PRESETS,
  officialPresetIds,
} from '../../../src/main/mcp-toolbox/catalog';
import { detectRequiredEnv } from '../../../src/main/mcp-toolbox/env-detect';
import {
  createLocalVerifyServer,
  isLocalVerifyEstopActive,
  LOCAL_VERIFY_TOOLS,
} from '../../../src/main/mcp-toolbox/local-verify-server';
import { buildRoleMcpServers, isExternalMcpWriteTool } from '../../../src/main/mcp-toolbox/policy';
import { createMcpToolboxStore } from '../../../src/main/mcp-toolbox/store';
import {
  emptyMcpToolboxState,
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_TOOL_NAMES,
  LOCAL_VERIFY_WORKSPACE_ENV,
  MCP_TOOLBOX_FILE_NAME,
  MCP_WRITE_VERBS,
  type BuildRoleMcpServersInput,
  type CustomServerSpec,
  type LocalVerifyLaunch,
  type McpToolboxState,
} from '../../../src/main/mcp-toolbox/types';

const SECRET = 'leak-token-9f3c2a1b-do-not-emit';
const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function leak(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text.includes(SECRET)).toBe(false);
  expect(Buffer.byteLength(SECRET) > 0).toBe(true);
}

function custom(over: Partial<CustomServerSpec> = {}): CustomServerSpec {
  return {
    id: 'docs-search',
    command: 'npx',
    args: ['-y', '@example/mcp-read'],
    requiredEnv: ['EXAMPLE_API_KEY'],
    hasWriteTools: false,
    ...over,
  };
}

const LAUNCH: LocalVerifyLaunch = {
  execPath: 'C:\\AI-Stro\\AI-Stro.exe',
  entryScriptPath: 'C:\\AI-Stro\\local-verify-entry.js',
  workspaceRoot: 'C:\\work\\project',
  estopFilePath: 'C:\\Users\\dev\\AppData\\Roaming\\AI-Stro\\estop.flag',
};

function input(over: Partial<BuildRoleMcpServersInput> = {}): BuildRoleMcpServersInput {
  return {
    estop: false,
    projectId: 'p1',
    roleKey: 'security',
    state: emptyMcpToolboxState(),
    env: {},
    localVerify: LAUNCH,
    ...over,
  };
}

const rpc = (method: string, params: object = {}, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: '2.0', method, id, params });
const initialized = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });

async function readyServer(workspaceRoot: string, estop = async () => false) {
  const server = createLocalVerifyServer({ workspaceRoot, isEstopActive: estop });
  await server.handleLine(rpc('initialize', { protocolVersion: '2025-03-26' }));
  await server.handleLine(initialized);
  const call = (name: string, args?: unknown) =>
    server.handleLine(rpc('tools/call', args === undefined ? { name } : { name, arguments: args }));
  return { server, call };
}

describe('REQ-1: 공식 프리셋 9종 기본 OFF · Perplexity · env-detect 비밀 0바이트', () => {
  it('프리셋 9종이고 Perplexity·fetch·chrome-devtools·memory가 있으며 전원 기본 OFF다', () => {
    expect(officialPresetIds()).toEqual([
      'perplexity', 'github', 'context7', 'playwright', 'notion',
      'fetch', 'chrome-devtools', 'memory', 'local-verify',
    ]);
    expect(OFFICIAL_PRESETS).toHaveLength(9);
    const perplexity = OFFICIAL_PRESETS.find((preset) => preset.id === 'perplexity');
    expect(perplexity).toMatchObject({
      requiredEnv: ['PERPLEXITY_API_KEY'],
      hasWriteTools: false,
      enabledByDefault: false,
    });
    for (const preset of OFFICIAL_PRESETS) {
      expect(preset.enabledByDefault, preset.id).toBe(false);
    }
    expect(OFFICIAL_PRESETS.map((preset) => preset.id)).toContain('perplexity');
  });

  it('requiredEnv 존재 여부만 boolean으로 돌려 비밀 원문을 0바이트로 남긴다', () => {
    const env = {
      PERPLEXITY_API_KEY: SECRET,
      GITHUB_PERSONAL_ACCESS_TOKEN: `  ${SECRET}  `,
      NOTION_API_KEY: '   ',
      EMPTY: '',
    };
    const present = detectRequiredEnv(
      ['PERPLEXITY_API_KEY', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'NOTION_API_KEY', 'EMPTY', 'MISSING'],
      env,
    );
    expect(present).toEqual({
      PERPLEXITY_API_KEY: true,
      GITHUB_PERSONAL_ACCESS_TOKEN: true,
      NOTION_API_KEY: false,
      EMPTY: false,
      MISSING: false,
    });
    leak(present);
    leak({ envKeys: Object.keys(present), values: Object.values(present) });
  });
});

describe('REQ-2: store 커스텀·바인딩·손상 복구', () => {
  it('커스텀 추가 기본 OFF, 삭제, 부서 바인딩을 저장한다', async () => {
    const dir = await tempDir('mcp-tb-store-');
    const store = createMcpToolboxStore({ userDataDir: dir });
    const added = await store.addCustomServer(custom());
    expect(added.ok).toBe(true);
    expect(added.state.customServers).toEqual([custom()]);
    expect(added.state.enabled['docs-search']).toBeUndefined();

    const enabled = await store.setServerEnabled('docs-search', true);
    expect(enabled.ok).toBe(true);
    expect(enabled.state.enabled['docs-search']).toBe(true);

    const bound = await store.setRoleBindings('p1', 'security', ['docs-search', 'perplexity']);
    expect(bound.ok).toBe(true);
    expect(bound.state.roleBindings.p1?.security).toEqual(['docs-search', 'perplexity']);

    const removed = await store.removeCustomServer('docs-search');
    expect(removed.ok).toBe(true);
    expect(removed.state.customServers).toEqual([]);
    expect(removed.state.enabled['docs-search']).toBeUndefined();
    expect(removed.state.roleBindings.p1?.security).toEqual(['perplexity']);

    const disk = JSON.parse(await readFile(path.join(dir, MCP_TOOLBOX_FILE_NAME), 'utf8')) as McpToolboxState;
    expect(disk.customServers).toEqual([]);
    leak(disk);
  });

  it('프리셋 ID 충돌·셸 메타문자·잘못된 ID는 거부한다', async () => {
    const store = createMcpToolboxStore({ userDataDir: await tempDir('mcp-tb-reject-') });
    expect((await store.addCustomServer(custom({ id: 'github' }))).ok).toBe(false);
    expect((await store.addCustomServer(custom({ id: 'X' }))).ok).toBe(false);
    expect((await store.addCustomServer(custom({ command: 'npx;calc' }))).ok).toBe(false);
    expect((await store.addCustomServer(custom({ args: ['-y', 'pkg && calc'] }))).ok).toBe(false);
    expect((await store.addCustomServer(custom({ requiredEnv: [SECRET] }))).error).toBeTruthy();
    const state = await store.readState();
    expect(state.customServers).toEqual([]);
    leak(state);
  });

  it('손상 JSON은 백업 후 전원 OFF 기본 상태로 복구한다', async () => {
    const dir = await tempDir('mcp-tb-corrupt-');
    const file = path.join(dir, MCP_TOOLBOX_FILE_NAME);
    await writeFile(file, `{not-json ${SECRET}`, 'utf8');
    const store = createMcpToolboxStore({ userDataDir: dir });
    const recovered = await store.readState();
    expect(recovered).toEqual(emptyMcpToolboxState());
    const names = await readdir(dir);
    expect(names.some((name) => name.startsWith('mcp-toolbox.corrupt-'))).toBe(true);
    const recovery = store.lastRecovery();
    expect(recovery?.backupFile).toBeTruthy();
    leak(recovered);
    leak(recovery);
    const rewritten = await readFile(file, 'utf8');
    expect(rewritten.includes(SECRET)).toBe(false);
    expect(JSON.parse(rewritten)).toEqual(emptyMcpToolboxState());
  });
});

describe('REQ-2: policy 최소 스키마 · E-STOP 빈 맵 · 쓰기 도구 분류', () => {
  it('전역 사용 AND 부서 바인딩된 서버만 넣고 비밀 env를 합성하지 않는다', () => {
    const state: McpToolboxState = {
      version: 1,
      enabled: { perplexity: true, github: true, playwright: true },
      customServers: [],
      roleBindings: { p1: { security: ['perplexity', 'github'] } },
    };
    const env = { PERPLEXITY_API_KEY: SECRET };
    const result = buildRoleMcpServers(input({ state, env }));
    expect(Object.keys(result.mcpServers)).toEqual(['perplexity']);
    expect(result.mcpServers.playwright).toBeUndefined();
    expect(result.skipped).toEqual([
      { serverId: 'github', reason: 'missing-env', envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'] },
    ]);
    expect(result.mcpServers.perplexity?.env).toBeUndefined();
    leak(result);
    leak(buildRoleMcpServers(input({ state, env, roleKey: 'ui' })));
  });

  it('바인딩 0개와 E-STOP은 빈 맵이다', () => {
    const state: McpToolboxState = {
      version: 1,
      enabled: { github: true, [LOCAL_VERIFY_SERVER_ID]: true },
      customServers: [],
      roleBindings: { p1: { security: [LOCAL_VERIFY_SERVER_ID, 'github'] } },
    };
    const env = { GITHUB_PERSONAL_ACCESS_TOKEN: SECRET };
    expect(buildRoleMcpServers(input({ state, env, estop: true })).mcpServers).toEqual({});
    expect(buildRoleMcpServers(input({
      state: { ...state, roleBindings: {} },
      env,
    })).mcpServers).toEqual({});
    const live = buildRoleMcpServers(input({ state, env: { ...env, PERPLEXITY_API_KEY: SECRET } }));
    expect(live.mcpServers[LOCAL_VERIFY_SERVER_ID]).toEqual({
      command: LAUNCH.execPath,
      args: [LAUNCH.entryScriptPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        [LOCAL_VERIFY_ESTOP_ENV]: LAUNCH.estopFilePath,
        [LOCAL_VERIFY_WORKSPACE_ENV]: LAUNCH.workspaceRoot,
      },
    });
    leak(live);
    leak(buildRoleMcpServers(input({ state, env, estop: true })));
  });

  it('mcp__server__tool 쓰기 동사는 외부 서비스 쓰기로 분류하고 local-verify 3도구는 안전 읽기다', () => {
    for (const verb of MCP_WRITE_VERBS) {
      expect(isExternalMcpWriteTool(`mcp__github__${verb}_item`), verb).toBe(true);
    }
    expect(isExternalMcpWriteTool('mcp__playwright__browser_click')).toBe(true);
    expect(isExternalMcpWriteTool('mcp__playwright__browser_navigate')).toBe(true);
    expect(isExternalMcpWriteTool('mcp__github__create_or_update_file')).toBe(true);
    expect(isExternalMcpWriteTool('mcp__perplexity__search')).toBe(false);
    expect(isExternalMcpWriteTool('mcp__context7__resolve-library-id')).toBe(false);
    for (const tool of LOCAL_VERIFY_TOOL_NAMES) {
      expect(isExternalMcpWriteTool(`mcp__${LOCAL_VERIFY_SERVER_ID}__${tool}`), tool).toBe(false);
    }
    expect(isExternalMcpWriteTool(`mcp__${LOCAL_VERIFY_SERVER_ID}__delete_file`)).toBe(true);
    expect(isExternalMcpWriteTool('Read')).toBe(false);
  });
});

describe('REQ-3: local-verify 3도구 · 경로 탈출 · E-STOP', () => {
  it('workspace_stats · file_hash · json_validate가 워크스페이스 안에서 동작한다', async () => {
    const root = await tempDir('mcp-tb-ws-');
    await writeFile(path.join(root, 'readme.md'), 'hello\r\n', 'utf8');
    await writeFile(path.join(root, 'data.json'), `${JSON.stringify({ alpha: 1, beta: 2 })}\n`, 'utf8');
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'ignore', 'utf8');
    await mkdir(path.join(root, '.git'), { recursive: true });
    await writeFile(path.join(root, '.git', 'config'), 'ignore', 'utf8');
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x', 'utf8')]);
    await writeFile(path.join(root, 'bom.txt'), bom);

    const { server, call } = await readyServer(root);
    const listed = await server.handleLine(rpc('tools/list'));
    expect(listed).toMatchObject({ result: { tools: LOCAL_VERIFY_TOOLS } });
    expect((listed && 'result' in listed && 'tools' in listed.result ? listed.result.tools : [])).toHaveLength(3);

    const statsReply = await call('workspace_stats');
    const statsText = toolText(statsReply);
    const stats = JSON.parse(statsText) as { files: number; truncated: boolean; extensions: { ext: string }[] };
    expect(stats.files).toBeGreaterThanOrEqual(3);
    expect(stats.truncated).toBe(false);
    expect(statsText.includes('node_modules')).toBe(false);
    expect(stats.extensions.some((item) => item.ext === '.md')).toBe(true);

    const hashed = JSON.parse(toolText(await call('file_hash', { path: 'readme.md' }))) as {
      sha256: string; bytes: number; bom: string | null; hasCR: boolean;
    };
    const raw = await readFile(path.join(root, 'readme.md'));
    expect(hashed.sha256).toBe(createHash('sha256').update(raw).digest('hex'));
    expect(hashed.bytes).toBe(raw.length);
    expect(hashed.hasCR).toBe(true);
    expect(hashed.bom).toBeNull();

    const bomHash = JSON.parse(toolText(await call('file_hash', { path: 'bom.txt' }))) as { bom: string };
    expect(bomHash.bom).toBe('utf-8');

    const json = JSON.parse(toolText(await call('json_validate', { path: 'data.json' }))) as {
      valid: boolean; keyCount: number; topLevelType: string;
    };
    expect(json).toEqual({ valid: true, keyCount: 2, topLevelType: 'object' });
    leak(statsReply);
  });

  it('.. 와 심볼릭 링크 탈출을 차단한다', async () => {
    const parent = await tempDir('mcp-tb-esc-');
    const root = path.join(parent, 'ws');
    const outside = path.join(parent, 'secret.txt');
    await mkdir(root);
    await writeFile(outside, SECRET, 'utf8');
    await writeFile(path.join(root, 'inside.json'), '{"ok":true}', 'utf8');
    const { call } = await readyServer(root);

    for (const escaped of ['../secret.txt', '..\\secret.txt', path.join('..', 'secret.txt')]) {
      const reply = await call('file_hash', { path: escaped });
      expect(reply).toMatchObject({ result: { isError: true } });
      expect(toolText(reply)).toBe('경로가 워크스페이스 밖입니다.');
      leak(reply);
    }

    const abs = await call('json_validate', { path: outside });
    expect(abs).toMatchObject({ result: { isError: true } });
    expect(toolText(abs).includes(SECRET)).toBe(false);

    try {
      await symlink(outside, path.join(root, 'link.txt'));
      const linked = await call('file_hash', { path: 'link.txt' });
      expect(linked).toMatchObject({ result: { isError: true } });
      expect(toolText(linked).includes(SECRET)).toBe(false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM' && (error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
  });

  it('E-STOP 파일이 있으면 도구 호출을 fail-closed 한다', async () => {
    const root = await tempDir('mcp-tb-estop-');
    await writeFile(path.join(root, 'ok.json'), '{}', 'utf8');
    const flag = path.join(root, 'estop.flag');
    expect(await isLocalVerifyEstopActive(undefined)).toBe(true);
    expect(await isLocalVerifyEstopActive(flag)).toBe(false);
    await writeFile(flag, '1\n', 'utf8');
    expect(await isLocalVerifyEstopActive(flag)).toBe(true);

    const { call } = await readyServer(root, async () => isLocalVerifyEstopActive(flag));
    for (const name of LOCAL_VERIFY_TOOL_NAMES) {
      const args = name === 'workspace_stats' ? undefined : { path: 'ok.json' };
      const reply = await call(name, args);
      expect(reply).toMatchObject({ result: { isError: true } });
      expect(toolText(reply)).toBe('E-STOP 상태입니다.');
    }
  });
});

function toolText(reply: unknown): string {
  if (!reply || typeof reply !== 'object' || !('result' in reply)) return '';
  const result = (reply as { result: { content?: { text?: string }[] } }).result;
  return result.content?.[0]?.text ?? '';
}
