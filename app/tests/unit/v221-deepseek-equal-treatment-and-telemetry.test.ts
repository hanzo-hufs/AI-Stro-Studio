import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONSERVATIVE_EXPECTED_DURATION_MS, createDeepSeekTelemetryStore, formatWatcherReportForHead,
  inspectSuspectedDeadlock, selectWatcherCli, startAnthropicOpenAiBridge, type DeepSeekTelemetryEvent,
} from '../../src/main/deepseek';
import { controlRequests, createHarness, ofType, startDriver, startRequest } from './protocol/claude/harness';

const MIN = 60_000;
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dispose of cleanup.splice(0)) dispose();
});

it('기본 DeepSeek 턴은 장시간 대기와 반복 도구 호출을 기록하고 계속 실행한다', async () => {
  const events: DeepSeekTelemetryEvent[] = [];
  const h = createHarness({
    prepareLaunch: async () => ({ env: {}, model: 'deepseek-flash', dispose: async () => undefined }),
    telemetry: event => events.push(event),
  });
  await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await h.driver.sendTurn([{ type: 'text', text: '작업' }], 'user');
  await vi.advanceTimersByTimeAsync(4 * MIN);
  for (let i = 0; i < 35; i += 1) {
    h.child.emitLine({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: `tool-${i}`, name: 'Read', input: { file_path: `file-${Math.min(i, 30)}` } }] },
    });
    if (i < 34) h.child.emitLine({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: `tool-${i}`, content: '본문' }] },
    });
  }
  await vi.advanceTimersByTimeAsync(16 * MIN);
  expect(ofType(h.events, 'turn.error')).toHaveLength(0);
  expect(controlRequests(h.child, 'interrupt')).toHaveLength(0);
  expect(h.killed).toHaveLength(0);
  expect(events.filter(event => event.type === 'tool.done')).toHaveLength(34);
  expect(events.at(-1)).toMatchObject({
    type: 'tool.call', consecutiveDuplicateTools: 5, consecutiveReadOnlyTools: 35, pendingTools: ['Read'],
  });
  expect(events.at(-1)?.inputHash).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(events)).not.toContain('file-30');
  h.child.emitLine({ type: 'result', subtype: 'success', stop_reason: 'end_turn' });
  h.child.exit(0);
  expect(events[0]?.type).toBe('turn.start');
  expect(events.at(-2)).toMatchObject({ type: 'turn.end', elapsedMs: 20 * MIN, pendingTools: ['Read'] });
  expect(events.at(-1)).toMatchObject({ type: 'session.exit', exitCode: 0 });
});

it('JSONL은 키를 마스킹하고 기본 2MiB 한도로 한 세대만 보관한다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deepseek-telemetry-'));
  cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
  const store = createDeepSeekTelemetryStore({ dir });
  store.record({
    type: 'tool.call', reason: 'sk-abcdefghijk OLNabcdefghijkl Bearer opaque-secret',
    ...{ authorization: 'unrecognized-secret', body: 'private-file-contents' },
  });
  const raw = readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8');
  for (const secret of ['abcdefghijk', 'OLN', 'opaque-secret', 'unrecognized-secret', 'private-file-contents']) {
    expect(raw).not.toContain(secret);
  }
  const pendingTools = Array.from({ length: 60 }, () => 'x'.repeat(160));
  for (let i = 0; i < 220; i += 1) store.record({ type: 'tool.call', pendingTools, elapsedMs: i });
  expect(statSync(path.join(dir, 'telemetry.prev.jsonl')).size).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(statSync(path.join(dir, 'telemetry.jsonl')).size).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(store.readRecentEvents()).toHaveLength(60);
  expect(store.readRecentEvents(2).map(event => event.elapsedMs)).toEqual([218, 219]);
});

it('브리지가 이어붙인 도구 JSON 복구와 HTTP 오류를 기록한다', async () => {
  let status = 200;
  const upstream = createServer((req, res) => {
    req.resume();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{
      finish_reason: 'tool_calls',
      message: { tool_calls: [{ id: 'a', function: { name: 'Read', arguments: '{"a":1}{"a":2}' } }] },
    }] }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('테스트 포트를 열 수 없습니다.');
  const events: DeepSeekTelemetryEvent[] = [];
  const bridge = await startAnthropicOpenAiBridge({
    baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'local-fixture', onTelemetry: event => events.push(event),
  });
  try {
    const post = () => fetch(`${bridge.baseUrl}/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': bridge.localSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'test', max_tokens: 32, messages: [{ role: 'user', content: '진단' }] }),
    });
    const response = await post();
    expect(await response.json()).toMatchObject({ content: [{ type: 'tool_use', input: { a: 1 } }] });
    status = 429;
    const error = await post();
    expect(error.status).toBe(429);
    await error.text();
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'bridge.request', reason: 'start' }),
      expect.objectContaining({ type: 'bridge.request', status: 200, elapsedMs: expect.any(Number) }),
      expect.objectContaining({ type: 'bridge.args.repaired', repairs: 1 }),
      expect.objectContaining({ type: 'bridge.error', status: 429 }),
    ]));
  } finally {
    await bridge.close();
    await new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); });
  }
});

describe('이종 구독 감시자', () => {
  const duration = CONSERVATIVE_EXPECTED_DURATION_MS.M;
  const input = {
    taskId: 'TASK-630', targetCli: 'deepseek' as const, expectedDurationMs: duration, elapsedMs: duration + 1,
    recentTelemetry: [], recentTranscriptSummary: '요약 Bearer opaque-secret', workspaceDirtySummary: '변경 1건',
  };
  const verdict = {
    verdict: 'deadlocked', confidence: 0.9, rootCauseCategory: 'upstream-stall', summaryKo: '응답 지연',
    evidence: ['스트림 공백'], recommendedAction: 'interrupt-and-reassign',
  };

  it('Claude 우선순위와 자기 감시 금지를 적용한다', () => {
    expect(selectWatcherCli('deepseek', ['codex', 'claude'])).toBe('claude');
    expect(selectWatcherCli('claude', ['claude', 'codex'])).toBe('codex');
    expect(selectWatcherCli('codex', ['codex'])).toBeUndefined();
    expect(selectWatcherCli('deepseek', ['deepseek'])).toBeUndefined();
  });

  it('예상 시간이 지난 뒤에만 감시하고 판정과 근거를 브리핑한다', async () => {
    const runWatcherCompletion = vi.fn(async () => JSON.stringify(verdict));
    const options = { availableClis: ['claude'] as const, runWatcherCompletion };
    expect((await inspectSuspectedDeadlock({ ...input, elapsedMs: 10 }, options)).verdict).toBe('progressing');
    expect(runWatcherCompletion).not.toHaveBeenCalled();
    const result = await inspectSuspectedDeadlock(input, options);
    expect(runWatcherCompletion).toHaveBeenCalledWith({ watcherCli: 'claude', prompt: expect.not.stringContaining('opaque-secret') });
    expect(result).toMatchObject({ ...verdict, watcherCli: 'claude' });
    const report = formatWatcherReportForHead(result);
    for (const detail of ['TASK-630', 'deepseek', 'claude', String(duration), 'deadlocked', 'upstream-stall', '스트림 공백', '중단 후 재배정']) {
      expect(report).toContain(detail);
    }
    runWatcherCompletion.mockResolvedValueOnce(JSON.stringify({ ...verdict, verdict: 'progressing', rootCauseCategory: 'none' }));
    expect(await inspectSuspectedDeadlock(input, options)).toMatchObject({ verdict: 'progressing', recommendedAction: 'continue' });
  });

  it('판정 파싱 오류와 CLI 실행 오류는 계속 진행으로 반환한다', async () => {
    const runWatcherCompletion = vi.fn().mockResolvedValueOnce('잘못된 JSON').mockRejectedValueOnce(new Error('failed'));
    const options = { availableClis: ['claude'] as const, runWatcherCompletion };
    for (let i = 0; i < 2; i += 1) {
      expect(await inspectSuspectedDeadlock(input, options)).toMatchObject({
        verdict: 'needs-attention', recommendedAction: 'continue', watcherCli: 'claude',
      });
    }
  });
});
