import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ChatPermissionMode, DriverStartRequest } from '../../contracts/protocol-engine';
import { createChainEngine, type ChainSnapshot } from '../../src/main/chain-engine/engine';
import * as localAi from '../../src/main/local-ai/index.js';
import * as mcp from '../../src/main/local-ai/mcp-entry.js';
import { MAX_HELPER_FILES, MAX_HELPER_PROMPT_BYTES } from '../../src/main/local-ai/mcp-entry.js';
import { MAX_RESPONSE_BYTES, MAX_SSE_LINE_BYTES } from '../../src/main/local-ai/provider.js';
import { Workspace } from '../../src/main/local-ai/workspace.js';
import { GrokAcpDriver } from '../../src/main/protocol/drivers/grok-acp';
import { LEASE_ENV, LEASE_SESSION_ENV } from '../../src/main/computer-use/types';

let root: string;
const cleanup: (() => void)[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'redteam-local-'));
  await writeFile(join(root, 'note.txt'), 'workspace note');
});
afterEach(async () => {
  cleanup.splice(0).forEach(close => close());
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function serve(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    await handler(req, res, Buffer.concat(chunks).toString());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = () => { server.close(); server.closeAllConnections(); };
  cleanup.push(close);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  return { kind: 'openai-compatible' as const, url: 'http://127.0.0.1:' + address.port };
}

function json(res: ServerResponse, value: unknown): void {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

async function driverFor(
  endpoint: Awaited<ReturnType<typeof serve>>, mode: ChatPermissionMode,
  commandPolicy?: ConstructorParameters<typeof localAi.LocalAiProtocolDriver>[0]['commandPolicy'],
) {
  const driver = new localAi.LocalAiProtocolDriver({ endpoint, model: 'test', commandPolicy });
  const events: localAi.LocalAiChatEvent[] = [];
  driver.onEvent(event => events.push(event));
  await driver.start({ sessionId: 'local-test', role: 'Body', cwd: root, permissionMode: mode, selection: null, resume: null });
  const send = () => driver.sendTurn([{ type: 'text', text: 'test' }], 'user');
  const completed = () => expect.poll(() => events.find(event => event.type === 'turn.completed')).toBeDefined();
  return { driver, events, send, completed };
}

describe('REQ-1 / V2-BE-04 · local-ai 응답 크기 상한', () => {
  it('SSE 줄이 256KB를 넘으면 차단한다', async () => {
    expect(MAX_SSE_LINE_BYTES).toBe(256 * 1024);
    const endpoint = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"' + 'a'.repeat(MAX_SSE_LINE_BYTES + 1024) + '"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    });
    await expect(new localAi.LocalAiAgentEngine({ endpoint, workspaceRoot: root, model: 'test' }).run('x')).rejects.toThrow();
  });

  it('SSE 전체 응답이 4MB를 넘으면 차단한다', async () => {
    expect(MAX_RESPONSE_BYTES).toBe(4 * 1024 * 1024);
    const endpoint = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const line = 'data: {"choices":[{"delta":{"content":"' + 'b'.repeat(200 * 1024) + '"}}]}\n\n';
      for (let i = 0; i < 25; i += 1) res.write(line);
      res.end('data: [DONE]\n\n');
    });
    await expect(new localAi.LocalAiAgentEngine({ endpoint, workspaceRoot: root, model: 'test' }).run('x')).rejects.toThrow();
  });

  it('비-SSE JSON 응답도 4MB 상한 리더를 경유한다', async () => {
    const big = 'c'.repeat(MAX_RESPONSE_BYTES + 1024);
    const endpoint = await serve((_req, res) => json(res, { choices: [{ message: { content: big } }] }));
    await expect(localAi.runLocalAiHelper({ endpoint, workspaceRoot: root, model: 'test', prompt: 'x', paths: ['note.txt'] }))
      .rejects.toThrow();
  });
});

describe('REQ-1 / V2-BE-05·06 · workspace 보호 경로와 원자적 쓰기', () => {
  it.each(['.npmrc', '.pypirc', '.netrc', '_netrc', '.aws/credentials', '.ssh/id_ed25519', '.ssh/id_rsa', 'vault.kdbx',
    'cert.pem', 'key.ppk', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore', 'a.ovpn', 'service-account.json', 'service_account.json',
    'con .txt', 'nul   .log'])('protected: %s', async (target) => {
    await expect(localAi.runLocalAiHelper({
      endpoint: { kind: 'ollama', url: 'http://127.0.0.1:1' }, workspaceRoot: root, model: 'test', prompt: 'x', paths: [target],
    })).rejects.toThrow('허용되지 않는 작업 공간 경로');
  });

  it('write가 원자적 교체 후 임시 파일을 남기지 않는다', async () => {
    const workspace = await Workspace.open(root);
    const signal = new AbortController().signal;
    await workspace.write('out.txt', 'first', signal);
    await workspace.write('out.txt', 'second', signal);
    expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('second');
    expect((await readdir(root)).filter(name => name.includes('.aistro-write-'))).toEqual([]);
  });
});

describe('REQ-1 / V2-BE-07 · 수동 승인 강제', () => {
  it.each(['powershell', 'node', 'C:\\Windows\\System32\\cmd.exe'])('run_command %s는 proactive 자동 승인에서 제외한다', async (executable) => {
    let delegated = false;
    const endpoint = await serve((_req, res, body) => {
      if (JSON.parse(body).messages.at(-1).role === 'tool') return json(res, { choices: [{ message: { content: 'done' } }] });
      json(res, { choices: [{ message: { tool_calls: [{
        id: 'command', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ executable, args: ['--version'] }) },
      }] } }] });
    });
    const { driver, events, send, completed } = await driverFor(endpoint, 'proactive', () => {
      delegated = true;
      return 'allow-once';
    });
    await send();
    await expect.poll(() => events.find(event => event.type === 'approval.requested')).toBeDefined();
    const pending = events.find(event => event.type === 'approval.requested')!;
    expect(await driver.decideApproval(pending.approvalId, 'allow-once', 'proactive-policy')).toBe(false);
    await driver.decideApproval(pending.approvalId, 'deny', 'user-click');
    await completed();
    expect(delegated).toBe(false);
  });

  it('accept-edits 모드에서도 package.json write_file은 수동 승인을 강제한다', async () => {
    const endpoint = await serve((_req, res, body) => {
      const messages = JSON.parse(body).messages;
      if (messages.at(-1).role === 'tool') return json(res, { choices: [{ message: { content: 'done' } }] });
      json(res, { choices: [{ message: { tool_calls: [{
        id: 'write', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'package.json', content: '{"name":"x"}' }) },
      }] } }] });
    });
    const { driver, events, send, completed } = await driverFor(endpoint, 'accept-edits');
    await send();
    await expect.poll(() => events.find(event => event.type === 'approval.requested')).toBeDefined();
    const pending = events.find(event => event.type === 'approval.requested')!;
    await expect(readFile(join(root, 'package.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await driver.decideApproval(pending.approvalId, 'allow-once', 'user-click')).toBe(true);
    await completed();
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe('{"name":"x"}');
  });
});

describe('REQ-1 / V2-BE-14·20 · MCP 입력 상한과 initialize 선행', () => {
  it('maxFiles 50·prompt 32KiB 상한과 available<=0 조기 종료', async () => {
    expect(MAX_HELPER_FILES).toBe(50);
    expect(MAX_HELPER_PROMPT_BYTES).toBe(32 * 1024);
    const endpoint = await serve((_req, res) => json(res, { choices: [{ message: { content: 'summary' } }] }));
    const env = {
      AISTRO_LOCAL_AI_WORKSPACE: root, AISTRO_LOCAL_AI_ENDPOINT: endpoint.url,
      AISTRO_LOCAL_AI_MODEL: 'test', AISTRO_LOCAL_AI_KIND: endpoint.kind,
    };
    const call = (args: object) => localAi.handleLocalAiMcpMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'local_ai_helper', arguments: args },
    }, env);
    expect(await call({ prompt: 'x', paths: ['note.txt'], maxFiles: 51 })).toMatchObject({ result: { isError: true } });
    expect(await call({ prompt: 'x', paths: Array.from({ length: 51 }, () => 'note.txt') })).toMatchObject({ result: { isError: true } });
    expect(await call({ prompt: 'p'.repeat(32 * 1024 + 1), paths: ['note.txt'] })).toMatchObject({ result: { isError: true } });

    const header = '\n\n파일 "note.txt"\n';
    const maxContextBytes = Buffer.byteLength(header) + 3;
    // 두 번째 경로(.env)는 remaining<=0이면 읽지 않아야 한다(읽으면 보호 경로 예외가 난다).
    expect(await localAi.runLocalAiHelper({
      endpoint, workspaceRoot: root, model: 'test', prompt: 'x', paths: ['note.txt', '.env'], maxFileBytes: 3, maxContextBytes,
    })).toBe('summary');
  });

  it('stdio 세션은 initialize 전 tools/call을 거부한다', async () => {
    const { PassThrough } = await import('node:stream');
    const { finished } = await import('node:stream/promises');
    const input = new PassThrough();
    const output = new PassThrough();
    let data = '';
    output.on('data', chunk => { data += chunk.toString(); });
    const done = mcp.runLocalAiMcpStdio(input, output, {});
    input.end('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"local_ai_helper","arguments":{"prompt":"x","paths":["a"]}}}\n'
      + '{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n');
    await done;
    output.end();
    await finished(output);
    const replies = data.trim().split('\n').map(line => JSON.parse(line));
    expect(replies[0]).toMatchObject({ id: 1, error: { code: -32002 } });
    expect(replies[1]).toMatchObject({ id: 2, result: { serverInfo: { name: 'ai-stro-local-ai-helper' } } });
  });
});

describe('REQ-2 / V2-FE-15 · Grok ACP sessionId 검증', () => {
  const startRequest = (sessionId: string): DriverStartRequest => ({
    sessionId, role: 'Body', cwd: root, selection: null, permissionMode: 'ask', resume: null,
  });

  it('개행이 포함된 sessionId로 start()를 호출하면 프로세스를 열기 전에 거부한다', async () => {
    const probeVersion = vi.fn(async () => '2.0.21');
    const driver = new GrokAcpDriver({ command: 'grok', profileDir: join(root, 'grok-profile'), probeVersion });
    await expect(driver.start(startRequest('sess\nbad'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(probeVersion).not.toHaveBeenCalled();
  });

  it('mcpServersForSession은 잘못된 appSessionId를 리스 env에 넣지 않는다', () => {
    const driver = new GrokAcpDriver({
      command: 'grok', profileDir: join(root, 'grok-profile'), probeVersion: async () => '2.0.21',
      mcpServers: [{ name: 'ai_stro_desktop', command: 'node', args: ['mcp-entry.js'], env: { [LEASE_ENV]: 'lease-token' } }],
    });
    (driver as unknown as { appSessionId: string }).appSessionId = 'bad\nid';
    const serialized = (driver as unknown as {
      mcpServersForSession: () => readonly { env: readonly { name: string; value: string }[] }[];
    }).mcpServersForSession();
    expect(serialized[0]?.env.some(item => item.name === LEASE_SESSION_ENV)).toBe(false);
  });
});

describe('REQ-2 / G-02 구식 팝업 제거 (DEC-52)', () => {
  function make(initial: Partial<ChainSnapshot> = {}) {
    let current: ChainSnapshot = {
      projectId: 'project-1', taskId: 'TASK-017', planRev: 2, digest: 'a'.repeat(64),
      sessionId: 'body-1', role: 'Body', sessionState: 'IDLE_PROMPT', facts: {}, reviewVerified: true, startEligible: true,
      ...initial,
    };
    const opened = vi.fn();
    const engine = createChainEngine({ now: () => 1000, ttlMs: 500, readSnapshot: () => current, notify: vi.fn(), audit: vi.fn(), onGate: opened });
    engine.update({ dryRun: false, a2OptIn: true });
    return { engine, opened, change(update: Partial<ChainSnapshot>) { current = { ...current, ...update }; } };
  }

  it('A-2 새 지시서 발행만으로는 G-02를 발동하지 않는다', () => {
    const ctx = make();
    ctx.engine.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '발행됨', rev: 2 });
    expect(ctx.opened).not.toHaveBeenCalled();
  });

  it('기본 정책(dryRun: true)에서도 걸린 게이트가 없는 A-2 발행에는 거짓 G-02 컨펌을 띄우지 않는다', () => {
    const ctx = make();
    ctx.engine.update({ dryRun: true, a2OptIn: true });
    ctx.engine.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '발행됨', rev: 2 });
    expect(ctx.opened).not.toHaveBeenCalled();
  });

  it('명시적 modelConfirmation: true이면 G-02가 정상 발동한다', () => {
    const ctx = make({ facts: { modelConfirmation: true } });
    ctx.engine.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '발행됨', rev: 2 });
    expect(ctx.opened).toHaveBeenCalledWith(expect.objectContaining({ ruleId: 'G-02', evidence: ['G-02'] }));
  });

  it('고위험 게이트(G-05)는 A-3에서 그대로 유지된다', () => {
    let current: ChainSnapshot = {
      projectId: 'project-1', taskId: 'TASK-017', planRev: 3, digest: 'b'.repeat(64),
      sessionId: 'head-1', role: 'Head', sessionState: 'IDLE_PROMPT', facts: {}, reviewVerified: true,
    };
    const opened = vi.fn();
    const engine = createChainEngine({ now: () => 1000, ttlMs: 500, readSnapshot: () => current, notify: vi.fn(), audit: vi.fn(), onGate: opened });
    engine.update({ dryRun: false });
    engine.observeHub({ type: 'status.changed', taskId: 'TASK-017', from: null, to: '검수완료', rev: 3 });
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ ruleId: 'G-05' }));
  });
});

describe('REQ-2 / TASK-493 §6 · Body local_ai_helper 런타임 배선', () => {
  const main = path.resolve(__dirname, '../../src/main');
  const chatService = readFileSync(path.join(main, 'chat/chat-service.ts'), 'utf8');
  const appServices = readFileSync(path.join(main, 'ipc/app-services.ts'), 'utf8');

  it('chat-service는 createDriver에 role을 전달한다', () => {
    expect(chatService).toMatch(/createDriver\(cli, \{\s*projectId: slot\.key\.projectId,\s*roleKey: slot\.displayRoleKey,\s*workspaceRoot: project\.dirPath,\s*role,/);
  });

  it('app-services는 localAiHelperMcpServer를 buildLocalAiHelperMcpServer로 배선한다', () => {
    expect(appServices).toContain("path.resolve(__dirname, '../local-ai/mcp-entry.js')");
    expect(appServices).toContain('localAiHelperMcpServer: sessionContext => buildLocalAiHelperMcpServer({');
    expect(appServices).toContain('role: sessionContext?.role');
    expect(appServices).toContain('estopActive: stopped || disposed');
    expect(appServices).toContain('settings: currentLocalAiSettings');
    expect(appServices).toContain('currentLocalAiSettings = startupSettings.localAi');
    expect(appServices).toContain('currentLocalAiSettings = result.settings.localAi');
  });
});
