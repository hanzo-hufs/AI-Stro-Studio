import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';

// Frames vary by CLI. Assertions below exercise the JSON received through actual OS pipes.
type Frame = Record<string, any>;
const cleanups: (() => Promise<void>)[] = [];
const claudeArgs = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--include-partial-messages', '--permission-mode', 'manual', '--permission-prompt-tool', 'stdio',
  '--session-id', '12345678-1234-4234-8234-123456789abc'];

function start(provider: string, args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-wire-'));
  const log = join(dir, 'audit.jsonl');
  const child = spawn(process.execPath, [resolve('tests/e2e/support/mock-protocol', provider + '.cjs'), ...args],
    { env: { ...process.env, AISTRO_MOCK_LOG: log, AISTRO_MOCK_STATE_DIR: dir }, stdio: 'pipe' });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const frames: Frame[] = [];
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    send(frame: Frame) { child.stdin.write(JSON.stringify(frame) + '\n'); },
    async until(matches: (frame: Frame) => boolean) {
      while (true) {
        const { done, value } = await lines.next();
        if (done) throw new Error(provider + ' closed its output before the expected frame');
        const frame: Frame = JSON.parse(value);
        frames.push(frame);
        if (matches(frame)) return frame;
      }
    },
    audit(): Frame[] { return readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)); },
    async exit() { child.stdin.end(); return (await closed)[0]; },
    frames,
  };
}
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const input = (text: string) => [{ type: 'text', text }];
const hasId = (id: number) => (frame: Frame) => frame.id === id && !frame.method;
const methodIs = (method: string) => (frame: Frame) => frame.method === method;
const typeIs = (type: string) => (frame: Frame) => frame.type === type;

describe('stdio 모의 프로토콜', () => {
  it.each(['claude', 'codex', 'agy'])('%s 필수 인자 누락 시 종료 코드 2', async provider => {
    expect(await start(provider, []).exit()).toBe(2);
  });

  it('Claude 제어, 승인 응답 되울림, 사용량, 중단과 정상 종료', async () => {
    const cli = start('claude', claudeArgs);
    const control = async (subtype: string, params = {}) => {
      cli.send({ type: 'control_request', request_id: subtype, request: { subtype, ...params } });
      return (await cli.until(f => f.type === 'control_response' && f.response.request_id === subtype)).response.response;
    };
    expect(await control('initialize')).toHaveProperty('session_state', 'idle');
    expect(await control('set_model', { model: 'sonnet' })).toEqual({ model: 'claude-sonnet-5-5' });
    expect(await control('set_permission_mode', { mode: 'plan' })).toEqual({ mode: 'plan' });
    const prompt = (text: string) => cli.send({ type: 'user', message: { role: 'user', content: input(text) } });
    prompt('approval example');
    const request = await cli.until(typeIs('control_request'));
    expect(request.request.subtype).toBe('can_use_tool');
    expect(cli.audit().filter(typeIs('control_response'))).toHaveLength(0);
    const decision = { type: 'control_response', response: { subtype: 'success', request_id: request.request_id,
      response: { behavior: 'deny', message: 'Declined' } } };
    cli.send(decision);
    expect(await cli.until(typeIs('control_response'))).toEqual(decision);
    expect((await cli.until(typeIs('user'))).message.content[0]).toMatchObject({ content: 'Declined', is_error: true });
    expect((await cli.until(typeIs('result'))).permission_denials).toHaveLength(1);
    expect(cli.frames.some(f => f.event?.type === 'message_delta' && f.event.usage.output_tokens > 0)).toBe(true);
    expect(cli.audit().filter(typeIs('control_response'))).toEqual([decision]);
    prompt('slow');
    await cli.until(f => f.event?.type === 'message_start');
    expect(await control('interrupt')).toEqual({ still_queued: [] });
    expect((await cli.until(typeIs('result'))).stop_reason).toBe('interrupted');
    expect(await cli.exit()).toBe(0);
  });

  it('Codex 재개, 숫자 0 승인, 누적 사용량 두 번, 중단과 정상 종료', async () => {
    const cli = start('codex', ['app-server']);
    const rpc = async (id: number, method: string, params = {}) => {
      cli.send({ id, method, params });
      return cli.until(hasId(id));
    };
    expect((await rpc(1, 'initialize')).result.userAgent).toContain('codex');
    cli.send({ method: 'initialized' });
    expect((await rpc(2, 'windowsSandbox/readiness')).result.status).toBe('ready');
    expect((await rpc(3, 'model/list')).result.data).toHaveLength(8);
    const missing = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect((await rpc(4, 'thread/resume', { threadId: missing })).error).toEqual({
      code: -32600, message: 'no rollout found for thread id ' + missing });
    const threadId = (await rpc(5, 'thread/start')).result.thread.id;
    expect((await rpc(6, 'thread/resume', { threadId })).result.thread.id).toBe(threadId);
    await rpc(7, 'turn/start', { threadId, input: input('approval') });
    const request = await cli.until(methodIs('item/commandExecution/requestApproval'));
    expect(request.id).toBe(0);
    expect(request.params.availableDecisions).toContain('accept');
    expect(cli.audit().filter(hasId(0))).toHaveLength(0);
    cli.send({ id: 0, result: { decision: 'decline' } });
    expect((await cli.until(methodIs('serverRequest/resolved'))).params.requestId).toBe(0);
    expect((await cli.until(methodIs('item/completed'))).params.item.status).toBe('declined');
    expect((await cli.until(methodIs('turn/completed'))).params.turn.status).toBe('completed');
    const usage = cli.frames.filter(methodIs('thread/tokenUsage/updated')).map(f => f.params.tokenUsage);
    expect(usage).toHaveLength(2);
    expect(usage[1].total.totalTokens).toBe(usage[0].total.totalTokens + usage[1].last.totalTokens);
    expect(cli.frames.filter(methodIs('item/agentMessage/delta')).map(f => f.params.delta).join('')).toBe('PING');
    const turnId = (await rpc(8, 'turn/start', { threadId, input: input('slow') })).result.turn.id;
    await rpc(9, 'turn/interrupt', { threadId, turnId });
    expect((await cli.until(methodIs('turn/completed'))).params.turn.status).toBe('interrupted');
    expect(cli.frames.every(f => !('jsonrpc' in f))).toBe(true);
    expect(await cli.exit()).toBe(0);
  });

  it('agy 승인, 설정, diff, 이미지, 과거 기록 재생, 중단과 정상 종료', async () => {
    const cli = start('agy', ['acp']);
    function send(id: number, method: string, params = {}) { cli.send({ jsonrpc: '2.0', id, method, params }); }
    send(1, 'initialize');
    expect((await cli.until(hasId(1))).result.protocolVersion).toBe(1);
    send(2, 'session/new');
    const sessionId = (await cli.until(hasId(2))).result.sessionId;
    send(3, 'session/set_mode', { sessionId, modeId: 'auto' });
    expect((await cli.until(hasId(3))).error.code).toBe(-32602);
    send(4, 'session/set_model', { sessionId, modelId: 'gemini-4-hydrogen-low' });
    expect((await cli.until(hasId(4))).result).toEqual({});
    const prompt = (id: number, text: string) => send(id, 'session/prompt', { sessionId, prompt: input(text) });
    prompt(5, 'approval');
    const request = await cli.until(methodIs('session/request_permission'));
    expect(request.id).toBe('1');
    expect(request.params.options.map((v: Frame) => v.kind)).toEqual(['allow_once', 'reject_once']);
    expect(cli.audit().filter(f => typeof f.id === 'string' && f.result)).toHaveLength(0);
    cli.send({ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    expect((await cli.until(hasId(5))).result.stopReason).toBe('end_turn');
    prompt(6, 'diff');
    await cli.until(hasId(6));
    expect(cli.frames.some(f => f.params?.update?.content?.[0]?.type === 'diff')).toBe(true);
    prompt(7, 'image');
    await cli.until(hasId(7));
    expect(cli.frames.some(f => f.params?.update?.content?.text?.includes('/brain/' + sessionId + '/daisy.png'))).toBe(true);
    const offset = cli.frames.length;
    send(8, 'session/load', { sessionId });
    await cli.until(hasId(8));
    expect(cli.frames.slice(offset).filter(f => f.params?.update.sessionUpdate === 'user_message_chunk')
      .map(f => f.params.update.content.text)).toEqual(['approval', 'diff', 'image']);
    prompt(9, 'slow');
    await cli.until(f => f.params?.update.sessionUpdate === 'usage_update');
    cli.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    expect((await cli.until(hasId(9))).result.stopReason).toBe('cancelled');
    expect(cli.frames.every(f => f.jsonrpc === '2.0')).toBe(true);
    expect(await cli.exit()).toBe(0);
  });
});
