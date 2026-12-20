/**
 * 실제 OS 파이프 교차검증 — `AgyAcpDriver` + 실제 `ProcessRunner` + `node` 자식 프로세스(`mock-protocol/agy.cjs`).
 * 실제 `agy.exe`는 띄우지 않는다. 바꾼 것은 `spawn`뿐이다(명령을 `node <agy.cjs>`로 바꿔 실행한다).
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DriverStartRequest, NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import type { SpawnLike } from '../../../../src/main/protocol/core/process-runner';
import { createAgyAcpDriver, type AgyAcpDriver } from '../../../../src/main/protocol/drivers/agy-acp';

const MOCK_AGY = resolve('tests/e2e/support/mock-protocol/agy.cjs');
const MOCK_HOME = 'C:\\mock';
const TEST_TIMEOUT_MS = 40_000;

type Frame = Record<string, unknown>;

function nodeScriptSpawn(script: string): SpawnLike {
  return (_command, args, options) =>
    nodeSpawn(process.execPath, [script, ...args], {
      cwd: options.cwd,
      env: { ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
}

interface PipeRig {
  readonly dir: string;
  readonly cwd: string;
  readonly log: string;
  readonly state: string;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function rig(): PipeRig {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-agy-pipe-'));
  const cwd = join(dir, 'cwd');
  mkdirSync(cwd);
  const value = { dir, cwd, log: join(dir, 'mock-stdin.jsonl'), state: join(dir, 'state') };
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  return value;
}

interface Running {
  readonly driver: AgyAcpDriver;
  readonly events: NormalizedChatEvent[];
}

function createDriver(r: PipeRig): Running {
  const driver = createAgyAcpDriver({
    command: 'agy.exe',
    probeVersion: async () => 'agy 1.5.30',
    baseEnv: { ...process.env, AISTRO_MOCK_LOG: r.log, AISTRO_MOCK_STATE_DIR: r.state },
    platform: process.platform,
    homeDir: MOCK_HOME,
    spawn: nodeScriptSpawn(MOCK_AGY),
    timeouts: { handshakeMs: 15_000, requestMs: 15_000, loadMs: 15_000, closeGraceMs: 5_000, killWaitMs: 2_000 },
  });
  const events: NormalizedChatEvent[] = [];
  driver.onEvent((event) => events.push(event));
  cleanups.unshift(async () => {
    await driver.close('app-quit');
  });
  return { driver, events };
}

function request(r: PipeRig, overrides: Partial<DriverStartRequest> = {}): DriverStartRequest {
  return { sessionId: 'pipe-agy', role: 'Head', cwd: r.cwd, selection: null, permissionMode: 'ask', resume: null, ...overrides };
}

/** 모의 서버가 stdin으로 받은 줄(실제 파이프를 지난 프레임). */
function audit(r: PipeRig): Frame[] {
  let text = '';
  try {
    text = readFileSync(r.log, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Frame);
}

async function until(check: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 10));
  }
  if (check()) return;
  throw new Error(`실제 파이프에서 기다리다 포기했습니다: ${label}`);
}

function ofType<T extends NormalizedChatEvent['type']>(events: readonly NormalizedChatEvent[], type: T): Extract<NormalizedChatEvent, { type: T }>[] {
  return events.filter((event): event is Extract<NormalizedChatEvent, { type: T }> => event.type === type);
}

function turnEvents(events: readonly NormalizedChatEvent[], turnId: string): NormalizedChatEvent[] {
  return events.filter((event) => 'turnId' in event && event.turnId === turnId);
}

async function runTurn(run: Running, text: string): Promise<string> {
  const accepted = await run.driver.sendTurn([{ type: 'text', text }], 'user');
  if (!accepted.accepted) throw new Error(`입력이 거부됐습니다: ${accepted.reason}`);
  return accepted.turnId;
}

async function finished(run: Running, turnId: string): Promise<NormalizedChatEvent> {
  await until(() => turnEvents(run.events, turnId).some((event) => event.type === 'turn.completed' || event.type === 'turn.error'), `턴 종료 ${text(turnId)}`);
  const end = turnEvents(run.events, turnId).find((event) => event.type === 'turn.completed' || event.type === 'turn.error');
  if (!end) throw new Error('턴 종료 이벤트가 없습니다.');
  return end;
}

function text(value: string): string {
  return value.slice(0, 12);
}

describe('agy-acp × mock-protocol/agy.cjs 실제 파이프', () => {
  it(
    '핸드셰이크 · 1턴 · 도구/diff · 승인(클릭 전 응답 0건) · 거부 · 중단 · 정상 종료',
    async () => {
      const r = rig();
      const run = createDriver(r);

      // 핸드셰이크: 새 대화는 session/new를 미룬다.
      const started = await run.driver.start(request(r, { selection: { model: 'gemini-4-hydrogen', effort: 'low' } }));
      expect(started).toMatchObject({ providerSessionId: null, resumed: false });
      await until(() => audit(r).length >= 1, 'initialize 수신');
      expect(audit(r).map((frame) => frame['method'])).toEqual(['initialize']);

      // 1턴(텍스트)
      const first = await runTurn(run, 'hello');
      const firstEnd = await finished(run, first);
      expect(firstEnd).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
      expect(ofType(turnEvents(run.events, first), 'text.delta').map((event) => event.delta).join('')).toBe('PING');
      expect(ofType(turnEvents(run.events, first), 'usage.updated').length).toBeGreaterThanOrEqual(2);
      const bound = ofType(run.events, 'session.bound');
      const providerSessionId = bound.at(-1)?.providerSessionId ?? '';
      expect(providerSessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(audit(r).map((frame) => frame['method']).slice(0, 5)).toEqual([
        'initialize',
        'session/new',
        'session/set_mode',
        'session/set_model',
        'session/prompt',
      ]);
      expect(audit(r).find((frame) => frame['method'] === 'session/set_model')?.['params']).toMatchObject({ modelId: 'gemini-4-hydrogen-low' });

      // 도구 · diff
      const diffTurn = await runTurn(run, 'diff');
      await finished(run, diffTurn);
      expect(ofType(turnEvents(run.events, diffTurn), 'tool.started')[0]).toMatchObject({ kind: 'edit', name: 'write_file' });
      const change = ofType(turnEvents(run.events, diffTurn), 'tool.completed')[0]?.changes[0];
      expect(change).toMatchObject({ path: join(r.cwd, 'ping.txt'), kind: 'add' });
      expect(change?.diff).toContain('+pong');

      // 승인: 사용자가 누르기 전에는 응답 0건
      const approvalTurn = await runTurn(run, 'approval');
      await until(() => ofType(turnEvents(run.events, approvalTurn), 'approval.requested').length === 1, 'approval.requested');
      const approval = ofType(turnEvents(run.events, approvalTurn), 'approval.requested')[0];
      expect(approval).toMatchObject({ approvalId: '1', toolName: 'run_command', kind: 'command', allowed: ['allow-once', 'deny', 'cancel'] });
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 150));
      expect(audit(r).filter((frame) => frame['method'] === undefined)).toHaveLength(0);
      await expect(run.driver.decideApproval('1', 'allow-once', 'user-click')).resolves.toBe(true);
      expect(await finished(run, approvalTurn)).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
      expect(ofType(turnEvents(run.events, approvalTurn), 'tool.completed')[0]).toMatchObject({ status: 'completed', exitCode: 0 });
      const answered = audit(r).filter((frame) => frame['method'] === undefined);
      expect(answered).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);

      // 거부: 문자열 id "2", 도구는 declined
      const denyTurn = await runTurn(run, 'approval');
      await until(() => ofType(turnEvents(run.events, denyTurn), 'approval.requested').length === 1, '두 번째 approval.requested');
      expect(ofType(turnEvents(run.events, denyTurn), 'approval.requested')[0]?.approvalId).toBe('2');
      await expect(run.driver.decideApproval('2', 'deny', 'user-click')).resolves.toBe(true);
      await finished(run, denyTurn);
      expect(ofType(turnEvents(run.events, denyTurn), 'tool.completed')[0]?.status).toBe('declined');

      // 중단
      const slowTurn = await runTurn(run, 'slow');
      await until(() => ofType(turnEvents(run.events, slowTurn), 'usage.updated').length >= 1, 'slow 턴 시작');
      await run.driver.interrupt();
      expect(await finished(run, slowTurn)).toMatchObject({ type: 'turn.completed', stopReason: 'interrupted' });
      expect(audit(r).some((frame) => frame['method'] === 'session/cancel')).toBe(true);

      // NanoBanana 링크(모의 서버는 Windows 경로를 준다)
      if (process.platform === 'win32') {
        const imageTurn = await runTurn(run, 'image');
        await finished(run, imageTurn);
        expect(ofType(turnEvents(run.events, imageTurn), 'media.generated')).toEqual([
          expect.objectContaining({ path: `${MOCK_HOME}\\.gemini\\antigravity-cli\\brain\\${providerSessionId}\\daisy.png`, mime: 'image/png', origin: 'text-link' }),
        ]);
        expect(ofType(turnEvents(run.events, imageTurn), 'tool.started')[0]).toMatchObject({ kind: 'image', subagentLabel: 'Image Generator' });
      }

      // 정상 종료(stdin 닫기)
      await run.driver.close('user-closed');
      await until(() => ofType(run.events, 'session.exited').length === 1, 'session.exited');
      expect(ofType(run.events, 'session.exited')[0]).toMatchObject({ reason: 'user-closed', exitCode: 0 });
      expect(audit(r).filter((frame) => frame['method'] === 'session/new')).toHaveLength(1);
      expect(audit(r).every((frame) => frame['jsonrpc'] === '2.0')).toBe(true);
      expect(JSON.stringify(audit(r))).not.toContain('"auto"');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '다시 띄운 프로세스에서 session/load로 이어받고 loadHistory로 과거 기록을 돌려준다',
    async () => {
      const r = rig();
      const first = createDriver(r);
      await first.driver.start(request(r));
      const turnId = await runTurn(first, 'hello');
      await finished(first, turnId);
      const providerSessionId = ofType(first.events, 'session.bound').at(-1)?.providerSessionId ?? null;
      expect(providerSessionId).not.toBeNull();
      await first.driver.close('user-closed');
      await until(() => ofType(first.events, 'session.exited').length === 1, '첫 프로세스 종료');

      const second = createDriver(r);
      const resumed = await second.driver.start(request(r, { resume: providerSessionId }));
      expect(resumed).toMatchObject({ providerSessionId, resumed: true });
      // 재생 기록은 실시간 이벤트로 나오지 않는다.
      expect(second.events.map((event) => event.type)).toEqual(['session.bound', 'session.notice']);
      const history = await second.driver.loadHistory();
      expect(ofType(history, 'user.message').map((event) => event.text)).toEqual(['hello']);
      expect(ofType(history, 'text.delta').map((event) => event.delta).join('')).toBe('PING');
      const items = await second.driver.loadHistoryTranscript();
      expect(items.map((item) => item.kind)).toEqual(['user', 'assistant']);
      await second.driver.close('user-closed');
      await until(() => ofType(second.events, 'session.exited').length === 1, '둘째 프로세스 종료');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '응답 도중 프로세스가 죽으면 turn.error와 session.exited(crash)',
    async () => {
      const r = rig();
      const run = createDriver(r);
      await run.driver.start(request(r));
      const turnId = await runTurn(run, 'crash');
      await until(() => ofType(run.events, 'session.exited').length === 1, 'session.exited');
      expect(ofType(run.events, 'turn.error')).toEqual([expect.objectContaining({ turnId })]);
      expect(ofType(run.events, 'session.exited')[0]).toMatchObject({ reason: 'crash', exitCode: 1 });
    },
    TEST_TIMEOUT_MS,
  );
});
