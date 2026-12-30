import { createServer, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ApprovalOrigin, ChatPermissionMode } from '../../contracts/protocol-engine.js';
import * as localAi from '../../src/main/local-ai/index.js';
import * as mcp from '../../src/main/local-ai/mcp-entry.js';

let root: string;
const cleanup: (() => void)[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'local-ai-mcp-'));
  await writeFile(join(root, 'note.txt'), 'workspace note');
  await writeFile(join(root, '.env'), 'private fixture');
});
afterEach(async () => {
  cleanup.splice(0).forEach(close => close());
  await rm(root, { recursive: true, force: true });
});

async function serve(reply: (res: ServerResponse, body: string) => void) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    reply(res, Buffer.concat(chunks).toString());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  return { kind: 'openai-compatible' as const, url: 'http://127.0.0.1:' + address.port };
}

function response(res: ServerResponse, message: object) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message }] }));
}

function stream(res: ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
}

function toolReply(res: ServerResponse, body: string, commands = false) {
  const messages = JSON.parse(body).messages;
  if (messages.at(-1).role === 'tool') {
    response(res, { content: 'done' });
    return;
  }
  const toolCall = (id: string, name: string, args: object) => ({
    id, type: 'function', function: { name, arguments: JSON.stringify(args) },
  });
  const calls = [toolCall('write', 'write_file', { path: 'out.txt', content: 'saved' })];
  if (commands) calls.push(toolCall('command', 'run_command', { executable: process.execPath, args: ['--version'] }));
  response(res, { tool_calls: calls });
}

async function driverFor(
  endpoint: Awaited<ReturnType<typeof serve>>, mode: ChatPermissionMode,
  commandPolicy?: ConstructorParameters<typeof localAi.LocalAiProtocolDriver>[0]['commandPolicy'],
) {
  const driver = new localAi.LocalAiProtocolDriver({ endpoint, model: 'test', commandPolicy });
  const events: Parameters<Parameters<typeof driver.onEvent>[0]>[0][] = [];
  driver.onEvent(event => events.push(event));
  await driver.start({ sessionId: 'local-test', role: 'Body', cwd: root, permissionMode: mode, selection: null, resume: null });
  const send = () => driver.sendTurn([{ type: 'text', text: 'test' }], 'user');
  const completed = () => expect.poll(() => events.find(event => event.type === 'turn.completed')).toBeDefined();
  return { driver, events, send, completed };
}

it('publishes normalized binding, streaming and completion events', async () => {
  expect(localAi.LocalAiProtocolDriver).toBeTypeOf('function');
  const endpoint = await serve(res => { stream(res); res.end('data: [DONE]\n\n'); });
  const { events, send, completed } = await driverFor(endpoint, 'ask');
  const result = await send();
  expect(result.accepted).toBe(true);
  await completed();
  expect(events[0]).toMatchObject({ type: 'session.bound', sessionId: 'local-test', seq: 1 });
  expect(events).toContainEqual(expect.objectContaining({ type: 'text.delta', delta: 'partial' }));
  expect(events.at(-1)).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
});

it.each([
  ['allow-once', 'user-click', true, true],
  ['allow-once', 'proactive-policy', true, true],
  ['deny', 'user-click', true, false],
  ['allow-once', 'remote-approval', false, false],
  ['allow-session', 'user-click', false, false],
] as const)('resolves ask approval (%s, %s)', async (decision, origin, accepted, written) => {
  const { driver, events, send, completed } = await driverFor(await serve(toolReply), 'ask');
  await send();
  const pending = () => events.find(event => event.type === 'approval.requested');
  await expect.poll(pending).toMatchObject({ toolCallId: 'write', allowed: ['allow-once', 'deny'] });
  await expect(readFile(join(root, 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await driver.decideApproval(pending()!.approvalId, decision, origin as ApprovalOrigin)).toBe(accepted);
  await completed();
  if (written) expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('saved');
  else await expect(readFile(join(root, 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('blocks writes and commands immediately in plan mode', async () => {
  const { events, send, completed } = await driverFor(await serve((res, body) => toolReply(res, body, true)), 'plan');
  await send();
  await completed();
  expect(events.filter(event => event.type === 'approval.requested')).toHaveLength(0);
  expect(events.filter(event => event.type === 'tool.completed').map(event => event.status)).toEqual(['declined', 'declined']);
  await expect(readFile(join(root, 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps approval events ordered when a subscriber decides synchronously', async () => {
  const driver = new localAi.LocalAiProtocolDriver({ endpoint: await serve(toolReply), model: 'test' });
  const approvals: string[] = [];
  driver.onEvent(event => {
    if (event.type === 'approval.requested') void driver.decideApproval(event.approvalId, 'deny', 'user-click');
  });
  driver.onEvent(event => {
    if (event.type === 'approval.requested' || event.type === 'approval.resolved') approvals.push(event.type);
  });
  await driver.start({ sessionId: 'local-test', role: 'Body', cwd: root, permissionMode: 'ask', selection: null, resume: null });
  await driver.sendTurn([{ type: 'text', text: 'test' }], 'user');
  await expect.poll(() => approvals.length).toBe(2);
  expect(approvals).toEqual(['approval.requested', 'approval.resolved']);
  await driver.close('user-closed');
});

it('allows safe edits in accept-edits and waits for command approval', async () => {
  const { driver, events, send, completed } = await driverFor(await serve((res, body) => toolReply(res, body, true)), 'accept-edits');
  await send();
  const pending = () => events.find(event => event.type === 'approval.requested');
  await expect.poll(pending).toMatchObject({ toolName: 'run_command' });
  expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('saved');
  await driver.decideApproval(pending()!.approvalId, 'deny', 'user-click');
  await completed();
});

it.each([
  ['npm', ['test'], true], ['node', ['--version'], false], ['powershell', ['-NoProfile', '-Command', 'x'], false],
  ['npm', ['publish'], false],
] as const)(
  'delegates proactive command eligibility for %s %j', async (executable, args, eligible) => {
    let delegated = false;
    const endpoint = await serve((res, body) => {
      if (JSON.parse(body).messages.at(-1).role === 'tool') return response(res, { content: 'done' });
      response(res, { tool_calls: [{
        id: 'command', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ executable, args }) },
      }] });
    });
    const { driver, events, send, completed } = await driverFor(endpoint, 'proactive', () => {
      delegated = true;
      return 'deny';
    });
    const pending = () => events.find(event => event.type === 'approval.requested');
    await send();
    await expect.poll(pending).toBeDefined();
    if (!eligible) {
      expect(await driver.decideApproval(pending()!.approvalId, 'allow-once', 'proactive-policy')).toBe(false);
    }
    await completed();
    expect(delegated).toBe(eligible);
  },
);

it.each(['stream', 'approval', 'close'] as const)('cancels a pending %s promptly', async phase => {
  const endpoint = await serve(phase === 'stream' ? stream : toolReply);
  const { driver, events, send, completed } = await driverFor(endpoint, 'ask');
  await send();
  await expect.poll(() => events.some(event => event.type === (phase === 'stream' ? 'text.delta' : 'approval.requested'))).toBe(true);
  if (phase === 'close') await driver.close('user-closed');
  else await driver.interrupt();
  await completed();
  expect(events).toContainEqual(expect.objectContaining({ type: 'turn.completed', stopReason: 'interrupted' }));
  if (phase !== 'stream') expect(events).toContainEqual(expect.objectContaining({ type: 'approval.resolved', outcome: 'deny' }));
  if (phase === 'close') expect(events.at(-1)).toMatchObject({ type: 'session.exited' });
  await expect(readFile(join(root, 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('initializes, advertises only the helper, and summarizes a workspace file', async () => {
  expect(localAi.handleLocalAiMcpMessage).toBeTypeOf('function');
  const endpoint = await serve((res, body) => response(res, { content: body.includes('workspace note') ? 'summary' : 'missing' }));
  const env = {
    AISTRO_LOCAL_AI_WORKSPACE: root, AISTRO_LOCAL_AI_ENDPOINT: endpoint.url,
    AISTRO_LOCAL_AI_MODEL: 'test', AISTRO_LOCAL_AI_KIND: endpoint.kind,
  };
  const call = (method: string, params?: object) => localAi.handleLocalAiMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, env);
  expect(await call('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({ result: {
    capabilities: { tools: {} }, serverInfo: { name: 'ai-stro-local-ai-helper', version: '1.0.0' },
  } });
  expect(await localAi.handleLocalAiMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, env)).toBeUndefined();
  expect(await call('tools/list')).toMatchObject({ result: { tools: [expect.objectContaining({ name: 'local_ai_helper' })] } });
  const summarize = (paths: unknown) => call('tools/call', { name: 'local_ai_helper', arguments: { prompt: '요약', paths } });
  expect(await summarize(['note.txt'])).toMatchObject({ result: { content: [{ type: 'text', text: 'summary' }], isError: false } });
  for (const paths of [['.env'], ['../note.txt'], [42]]) {
    expect(await summarize(paths)).toMatchObject({ result: { isError: true } });
  }
  expect(await localAi.handleLocalAiMcpMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'local_ai_helper', arguments: { prompt: '요약', paths: [] } },
  }, {})).toMatchObject({ result: { isError: true } });
});

it('handles split NDJSON, notifications and invalid frames over stdio', async () => {
  expect(mcp.runLocalAiMcpStdio).toBeTypeOf('function');
  const input = new PassThrough();
  const output = new PassThrough();
  let data = '';
  output.on('data', chunk => { data += chunk.toString(); });
  const done = mcp.runLocalAiMcpStdio(input, output, {});
  input.write('{"jsonrpc":"2.0","id":1,"meth');
  input.end('od":"tools/list"}\r\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{\n'
    + 'x'.repeat(32 * 1024 + 1) + '\n{"jsonrpc":"2.0","method":"ping","id":2}\n');
  await done;
  output.end();
  await finished(output);
  const replies = data.trim().split('\n').map(line => JSON.parse(line));
  expect(replies).toMatchObject([
    { id: 1, result: { tools: [{ name: 'local_ai_helper' }] } },
    { id: null, error: { code: -32700 } },
    { id: null, error: { code: -32600 } },
    { id: 2, result: {} },
  ]);
});
