/**
 * 실제 OS 파이프 교차검증 — `ClaudeStreamJsonDriver` + 실제 `ProcessRunner` + `node` 자식 프로세스(`mock-protocol/claude.cjs`).
 * 실제 `claude.exe`는 띄우지 않는다. 바꾼 것은 `spawn`뿐이다(명령을 `node <claude.cjs>`로 바꿔 실행한다).
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DriverStartRequest, NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import type { SpawnLike } from '../../../../src/main/protocol/core/process-runner';
import { createClaudeStreamJsonDriver, type ClaudeStreamJsonDriver } from '../../../../src/main/protocol/drivers/claude-stream-json';

const MOCK_CLAUDE = resolve('tests/e2e/support/mock-protocol/claude.cjs');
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
  readonly cwd: string;
  readonly log: string;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function rig(): PipeRig {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-claude-pipe-'));
  const cwd = join(dir, 'cwd');
  mkdirSync(cwd);
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  return { cwd, log: join(dir, 'mock-stdin.jsonl') };
}

interface Running {
  readonly driver: ClaudeStreamJsonDriver;
  readonly events: NormalizedChatEvent[];
}

function createDriver(r: PipeRig): Running {
  const driver = createClaudeStreamJsonDriver({
    command: 'claude.exe',
    probeVersion: async () => '2.1.332 (Claude Code)',
    baseEnv: { ...process.env, AISTRO_MOCK_LOG: r.log },
    platform: process.platform,
    spawn: nodeScriptSpawn(MOCK_CLAUDE),
    timeouts: { handshakeMs: 15_000, controlMs: 15_000, closeGraceMs: 5_000, killWaitMs: 2_000 },
  });
  const events: NormalizedChatEvent[] = [];
  driver.onEvent((event) => events.push(event));
  cleanups.unshift(async () => {
    await driver.close('app-quit');
  });
  return { driver, events };
}

function request(r: PipeRig, overrides: Partial<DriverStartRequest> = {}): DriverStartRequest {
  return { sessionId: 'pipe-claude', role: 'Head', cwd: r.cwd, selection: null, permissionMode: 'ask', resume: null, ...overrides };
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
  await until(() => turnEvents(run.events, turnId).some((event) => event.type === 'turn.completed' || event.type === 'turn.error'), '턴 종료');
  const end = turnEvents(run.events, turnId).find((event) => event.type === 'turn.completed' || event.type === 'turn.error');
  if (!end) throw new Error('턴 종료 이벤트가 없습니다.');
  return end;
}

/** 드라이버가 모의 서버의 승인 요청(can_use_tool)에 보낸 답. */
function approvalAnswers(r: PipeRig): Frame[] {
  return audit(r).filter((frame) => frame['type'] === 'control_response');
}

function userFrames(r: PipeRig): Frame[] {
  return audit(r).filter((frame) => frame['type'] === 'user');
}

describe('claude-stream-json × mock-protocol/claude.cjs 실제 파이프', () => {
  it(
    '핸드셰이크 · 1턴 · 도구 · 승인(클릭 전 응답 0건) · 거부 · 중단 · 정상 종료',
    async () => {
      const r = rig();
      const run = createDriver(r);

      // 핸드셰이크: --session-id UUID와 initialize
      const started = await run.driver.start(request(r));
      expect(started.providerSessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(ofType(run.events, 'session.bound')[0]).toMatchObject({ cliVersion: '2.1.332', resumed: false, permissionMode: 'ask' });
      expect(audit(r).map((frame) => (frame['request'] as Frame | undefined)?.['subtype'])[0]).toBe('initialize');

      // 1턴(텍스트)
      const first = await runTurn(run, 'hello');
      expect(await finished(run, first)).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
      expect(ofType(turnEvents(run.events, first), 'text.delta').map((event) => event.delta).join('')).toBe('PING');

      // 도구
      const toolTurn = await runTurn(run, 'tool');
      await finished(run, toolTurn);
      expect(ofType(turnEvents(run.events, toolTurn), 'tool.started')[0]).toMatchObject({ kind: 'edit', name: 'Write' });
      expect(ofType(turnEvents(run.events, toolTurn), 'tool.completed')[0]).toMatchObject({
        status: 'completed',
        changes: [expect.objectContaining({ path: 'ping.txt', kind: 'add' })],
      });

      // 승인: 사용자가 누르기 전에는 응답 0건
      const approvalTurn = await runTurn(run, 'approval');
      await until(() => ofType(turnEvents(run.events, approvalTurn), 'approval.requested').length === 1, 'approval.requested');
      const approval = ofType(turnEvents(run.events, approvalTurn), 'approval.requested')[0];
      expect(approval).toMatchObject({ toolName: 'Write' });
      expect(approval?.allowed).toContain('allow-once');
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 150));
      expect(approvalAnswers(r)).toHaveLength(0);
      await expect(run.driver.decideApproval(approval?.approvalId ?? '', 'allow-once', 'user-click')).resolves.toBe(true);
      expect(await finished(run, approvalTurn)).toMatchObject({ type: 'turn.completed', stopReason: 'end_turn' });
      expect(ofType(turnEvents(run.events, approvalTurn), 'tool.completed')[0]?.status).toBe('completed');
      const answers = approvalAnswers(r);
      expect(answers).toHaveLength(1);
      const answered = answers[0]?.['response'] as Frame | undefined;
      expect(answered?.['request_id']).toBe(approval?.approvalId);
      expect((answered?.['response'] as Frame | undefined)?.['behavior']).toBe('allow');

      // 거부: 도구는 declined
      const denyTurn = await runTurn(run, 'approval');
      await until(() => ofType(turnEvents(run.events, denyTurn), 'approval.requested').length === 1, '두 번째 approval.requested');
      const second = ofType(turnEvents(run.events, denyTurn), 'approval.requested')[0];
      await expect(run.driver.decideApproval(second?.approvalId ?? '', 'deny', 'user-click')).resolves.toBe(true);
      await finished(run, denyTurn);
      expect(ofType(turnEvents(run.events, denyTurn), 'tool.completed')[0]?.status).toBe('declined');
      expect(((approvalAnswers(r)[1]?.['response'] as Frame | undefined)?.['response'] as Frame | undefined)?.['behavior']).toBe('deny');

      // 중단
      const slowTurn = await runTurn(run, 'slow');
      await until(() => userFrames(r).length === 5, 'slow 입력 수신');
      await run.driver.interrupt();
      expect(await finished(run, slowTurn)).toMatchObject({ type: 'turn.completed', stopReason: 'interrupted' });

      // 정상 종료(stdin 닫기)
      await run.driver.close('user-closed');
      await until(() => ofType(run.events, 'session.exited').length === 1, 'session.exited');
      expect(ofType(run.events, 'session.exited')[0]).toMatchObject({ reason: 'user-closed', exitCode: 0 });
      expect(ofType(run.events, 'turn.error')).toHaveLength(0);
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
