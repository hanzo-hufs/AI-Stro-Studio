import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LocalAiAgentEngine, listLocalAiModels, probeLocalAiServers, runLocalAiHelper, validateLocalAiEndpoint } from '../../src/main/local-ai/index.js';

let root: string;
const cleanup: (() => void)[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'local-ai-'));
  await writeFile(join(root, 'note.txt'), 'hello');
  await writeFile(join(root, '.env'), 'secret');
});
afterEach(async () => {
  cleanup.splice(0).forEach(close => close());
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  const close = () => { server.close(); server.closeAllConnections(); };
  cleanup.push(close);
  return { kind: 'openai-compatible' as const, url: 'http://127.0.0.1:' + address.port, close };
}

function json(res: ServerResponse, value: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

async function request(req: IncomingMessage) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

it('probes both discovery APIs and handles offline endpoints', async () => {
  const endpoint = await serve((req, res) => {
    if (req.url === '/api/tags') json(res, { models: [{ name: 'local', size: 7, details: { family: 'test' } }] });
    else if (req.url === '/v1/models') json(res, { data: [{ id: 'studio' }] });
    else res.writeHead(404).end();
  });
  const offline = await serve((_req, res) => { res.end(); });
  offline.close();
  const results = await probeLocalAiServers({ endpoints: [
    { ...endpoint, kind: 'ollama' }, { ...endpoint, kind: 'lmstudio' }, offline,
  ] });
  expect(results[0]).toMatchObject({ reachable: true, models: [{ id: 'local', size: 7 }] });
  expect(results[1]).toMatchObject({ reachable: true, models: [{ id: 'studio' }] });
  expect(results[2]).toMatchObject({ reachable: false, models: [], error: expect.any(String) });
});

it('rejects forbidden endpoints and redirects before reaching their destinations', async () => {
  for (const host of ['169.254.169.254', '169.254.2.3', '0.0.0.0', '8.8.8.8', 'example.com', 'a:b@127.0.0.1', '127.0.0.1/?', '127.0.0.1/#']) {
    expect(() => validateLocalAiEndpoint('http://' + host)).toThrow();
  }
  for (const host of ['localhost', '[::1]', '10.0.0.1', '172.31.1.1', '192.168.1.1']) {
    expect(() => validateLocalAiEndpoint('http://' + host)).not.toThrow();
  }
  let hits = 0;
  const endpoint = await serve((req, res) => {
    hits++;
    res.writeHead(302, { Location: '/redirected' }).end();
  });
  expect(await listLocalAiModels(endpoint)).toMatchObject({ reachable: false, models: [] });
  expect(hits).toBe(1);
});

it.each([
  ['read_file', 'note.txt', undefined, 'hello'],
  ['read_file', '../note.txt', undefined, '경로'],
  ['read_file', '.env', undefined, '경로'],
  ['write_file', 'out.txt', undefined, '승인'],
  ['write_file', 'out.txt', 'deny', '승인'],
  ['write_file', 'out.txt', 'allow', '저장'],
] as const)('executes SSE tool calls with policy checks (%s, %s, %s)', async (name, path, approval, result) => {
  const deltas: string[] = [];
  let output = '';
  const endpoint = await serve(async (req, res) => {
    const body = await request(req);
    if (body.messages.at(-1).role === 'tool') {
      output = body.messages.at(-1).content;
      json(res, { choices: [{ message: { content: 'done' } }] });
      return;
    }
    const args = JSON.stringify({ path, content: 'saved' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'working', tool_calls: [
      { index: 0, id: 'call', function: { name, arguments: args.slice(0, 5) } },
    ] } }] }) + '\r\n\r\n');
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
      { index: 0, function: { arguments: args.slice(5) } },
    ] } }] }) + '\r\n\r\ndata: [DONE]\r\n\r\n');
  });
  const agent = new LocalAiAgentEngine({
    workspaceRoot: root, endpoint, model: 'mock', onDelta: text => deltas.push(text),
    requestApproval: approval ? async () => approval : undefined,
  });
  expect(await agent.run('do work')).toBe('done');
  expect(deltas).toEqual(['working', 'done']);
  expect(output).toContain(result);
  if (approval === 'allow') expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('saved');
  else await expect(readFile(join(root, 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('interrupts a live SSE stream', async () => {
  const endpoint = await serve((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"started"}}]}\n\n');
  });
  const agent = new LocalAiAgentEngine({
    workspaceRoot: root, endpoint, model: 'mock', onDelta: () => agent.interrupt(),
  });
  await expect(agent.run('wait')).rejects.toMatchObject({ name: 'AbortError' });
});

it('summarizes bounded input with no tools and rejects protected paths', async () => {
  let sent: { tools?: unknown; messages: { content: string }[] } | undefined;
  const endpoint = await serve(async (req, res) => {
    sent = await request(req);
    json(res, { choices: [{ message: { content: 'summary' } }] });
  });
  const input = { endpoint, workspaceRoot: root, model: 'mock', prompt: 'summarize' };
  for (const path of ['.env', '../note.txt', '.git/HEAD', 'node_modules/a']) {
    await expect(runLocalAiHelper({ ...input, paths: [path] })).rejects.toThrow();
  }
  await expect(runLocalAiHelper({ ...input, paths: ['note.txt', 'note.txt'], maxFiles: 1 })).rejects.toThrow();
  const maxContextBytes = Buffer.byteLength('\n\n파일 "note.txt"\nhel');
  expect(await runLocalAiHelper({ ...input, paths: ['note.txt', 'note.txt'], maxFileBytes: 3, maxContextBytes })).toBe('summary');
  expect(sent?.tools).toBeUndefined();
  expect(sent?.messages.at(-1)?.content).toBe('summarize\n\n파일 "note.txt"\nhel');
});

it('blocks junction escapes in agent and helper paths', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'local-ai-outside-'));
  try {
    await writeFile(join(outside, 'note.txt'), 'outside');
    await symlink(outside, join(root, 'escape'), 'junction');
    let output = '';
    const endpoint = await serve(async (req, res) => {
      const body = await request(req);
      if (body.messages.at(-1).role === 'tool') {
        output = body.messages.at(-1).content;
        json(res, { choices: [{ message: { content: 'done' } }] });
        return;
      }
      json(res, { choices: [{ message: { tool_calls: [
        { id: 'read', function: { name: 'read_file', arguments: '{"path":"escape/note.txt"}' } },
      ] } }] });
    });
    const input = { endpoint, workspaceRoot: root, model: 'mock' };
    await expect(runLocalAiHelper({ ...input, paths: ['escape/note.txt'], prompt: 'read' })).rejects.toThrow('심볼릭 링크');
    expect(await new LocalAiAgentEngine(input).run('read')).toBe('done');
    expect(output).toContain('심볼릭 링크');
  } finally {
    await rm(join(root, 'escape'), { force: true, recursive: true });
    await rm(outside, { force: true, recursive: true });
  }
});

it('caps command timeouts and interrupts an approved running process', async () => {
  const endpoint = await serve(async (_req, res) => {
    json(res, { choices: [{ message: { tool_calls: [
      { id: 'command', function: { name: 'run_command', arguments: JSON.stringify({
        executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 60_000,
      }) } },
    ] } }] });
  });
  const agent = new LocalAiAgentEngine({
    endpoint, workspaceRoot: root, model: 'mock',
    requestApproval: request => {
      expect(request).toMatchObject({ tool: 'run_command', timeoutMs: 30_000 });
      setTimeout(() => agent.interrupt(), 100);
      return 'allow';
    },
  });
  await expect(agent.run('run')).rejects.toMatchObject({ name: 'AbortError' });
});

it('enforces the tool round limit without running an extra tool', async () => {
  let starts = 0;
  const endpoint = await serve((_req, res) => {
    json(res, { choices: [{ message: { tool_calls: [
      { id: 'list', function: { name: 'list_dir', arguments: '{"path":"."}' } },
    ] } }] });
  });
  const agent = new LocalAiAgentEngine({
    endpoint, workspaceRoot: root, model: 'mock', maxToolRounds: 1, onToolStart: () => { starts++; },
  });
  await expect(agent.run('list')).rejects.toThrow('라운드 상한');
  expect(starts).toBe(1);
});

it('returns directory, literal search and approved command results to the model', async () => {
  let outputs: string[] = [];
  const endpoint = await serve(async (req, res) => {
    const body = await request(req);
    if (body.messages.at(-1).role === 'tool') {
      outputs = body.messages.filter((message: { role: string }) => message.role === 'tool')
        .map((message: { content: string }) => message.content);
      json(res, { choices: [{ message: { content: 'done' } }] });
      return;
    }
    const calls = [
      ['list_dir', { path: '.' }],
      ['search_text', { path: 'note.txt', query: 'ell' }],
      ['run_command', { executable: process.execPath, args: ['-e', 'process.stdout.write("approved")'] }],
    ] as const;
    json(res, { choices: [{ message: { tool_calls: calls.map(([name, args], id) => ({
      id: String(id), function: { name, arguments: JSON.stringify(args) },
    })) } }] });
  });
  const agent = new LocalAiAgentEngine({
    endpoint, workspaceRoot: root, model: 'mock', requestApproval: () => 'allow',
  });
  expect(await agent.run('run')).toBe('done');
  expect(outputs).toEqual(['["note.txt"]', '1: hello', 'approved']);
});

it('cancels a helper HTTP stream through its external signal', async () => {
  const controller = new AbortController();
  const endpoint = await serve((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"started"}}]}\n\n');
  });
  await expect(runLocalAiHelper({
    endpoint, workspaceRoot: root, model: 'mock', paths: ['note.txt'], prompt: 'summarize',
    signal: controller.signal, onDelta: () => controller.abort(),
  })).rejects.toMatchObject({ name: 'AbortError' });
});

it('sends a custom API key as a header and omits the upstream error body', async () => {
  let authorization: string | undefined;
  const endpoint = await serve((req, res) => {
    authorization = req.headers.authorization;
    res.writeHead(401).end('test-key');
  });
  const result = await listLocalAiModels({ ...endpoint, apiKey: 'test-key' });
  expect(authorization).toBe('Bearer test-key');
  expect(result.reachable).toBe(false);
  expect(JSON.stringify(result)).not.toContain('test-key');
});
