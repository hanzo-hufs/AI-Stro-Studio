/**
 * TASK-154 REQ-1~REQ-4: `C-01 1.5.0` 가산 · `GrokAcpDriver`(실제 Node 모의 ACP 자식 프로세스 + 실제 훅 브리지·실제 훅 스크립트) · `probeGrokQuota`.
 * 실제 `grok`·유료 턴·외부 네트워크는 쓰지 않는다. 모의 ACP는 훅 스크립트를 실제로 실행해(Grok이 `PreToolUse` 훅을 부르는 것과 같은 방식) 브리지 왕복을 만든다.
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANY_CLI_IDS, CLI_ADAPTER_CONTRACT_VERSION, CLI_IDS, CLI_IDS_WITH_GROK, GROK_CLI_ID, GROK_EFFORTS, GROK_HIGH_COST_RULE, GROK_MODELS, HIGH_COST_RULES, SUPPORTED_EFFORTS, isGrokCli,
} from '../../../contracts/cli-adapter';
import type { ApprovalRequestedEvent, DriverStartRequest, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { parseGrokUsageOutput, startGrokHookBridge, type GrokHookBridge } from '../../../src/main/grok';
import {
  GROK_ACP_BASE_ARGS, GROK_DRIVER_CAPABILITIES, GROK_ENGINE, GrokAcpDriver, grokQuotaFromUsage, probeGrokQuota,
  type GrokAcpDriverDeps, type GrokUsageExec, type GrokUsageExecResult,
} from '../../../src/main/protocol';

/** 모의 Grok(ACP 서버): 프롬프트 첫 글자열로 시나리오를 고른다. 훅 스크립트는 격리 프로필(`GROK_HOME`) 안의 것을 실제로 실행한다. */
const MOCK_ACP = String.raw`'use strict';
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 'sess-1', update: u } });
const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let cancelled = false;
let promptId = null;
let permWaiting = false;

function runHook(command) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(process.env.GROK_HOME || '', 'aistro-pretooluse-hook.cjs')], { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }));
  });
}
const finish = (stopReason) => send({ id: promptId, result: { stopReason, usage: { inputTokens: 10, outputTokens: 5 } } });

async function handlePrompt(msg) {
  promptId = msg.id;
  cancelled = false;
  const block = (msg.params.prompt || []).find((b) => b.type === 'text');
  const text = block ? block.text : '';
  if (text.startsWith('HELLO')) {
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '생각 중' } });
    chunk('안녕하세요');
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read file', kind: 'read', rawInput: { path: 'a.txt' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'ok' });
    return finish('end_turn');
  }
  if (text.startsWith('ENV')) {
    chunk('env:' + JSON.stringify({
      home: process.env.GROK_HOME, claude: process.env.CLAUDE_CONFIG_DIR,
      hasUrl: Boolean(process.env.AISTRO_GROK_BRIDGE_URL), hasToken: Boolean(process.env.AISTRO_GROK_BRIDGE_TOKEN),
    }));
    return finish('end_turn');
  }
  if (text.startsWith('SAFE') || text.startsWith('RISKY')) {
    const result = await runHook(text.startsWith('SAFE') ? 'npm test' : 'npm install left-pad');
    chunk('hook-exit:' + result.code);
    return finish(cancelled ? 'cancelled' : 'end_turn');
  }
  if (text.startsWith('CRASH')) process.exit(3);
  if (text.startsWith('PERM')) {
    permWaiting = true;
    return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'sess-1', toolCall: { toolCallId: 't9', title: 'Write file', kind: 'edit', rawInput: { path: 'a.txt' } }, options: [{ optionId: 'o-allow', kind: 'allow_once' }, { optionId: 'o-deny', kind: 'reject_once' }] } });
  }
  chunk('echo:' + text);
  return finish('end_turn');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    if (process.env.MOCK_MODE === 'noinit') return;
    return send({ id: msg.id, result: { protocolVersion: 1 } });
  }
  if (msg.method === 'session/new') return send({ id: msg.id, result: { sessionId: 'sess-1', models: { currentModelId: 'grok-4.6' } } });
  if (msg.method === 'session/load') {
    if (process.env.MOCK_MODE === 'noload') return send({ id: msg.id, error: { code: -32000, message: 'not found' } });
    return send({ id: msg.id, result: {} });
  }
  if (msg.method === 'session/cancel') { cancelled = true; return; }
  if (msg.method === 'session/prompt') { void handlePrompt(msg); return; }
  if (permWaiting && msg.id === 'perm-1') {
    permWaiting = false;
    chunk('perm:' + JSON.stringify(msg.result && msg.result.outcome));
    return finish('end_turn');
  }
});
`;

let scratch: string;
let workspace: string;
let profileDir: string;
let fakeHome: string;
let mockPath: string;
const drivers: GrokAcpDriver[] = [];
const bridges: GrokHookBridge[] = [];

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'aistro-grok-acp-'));
  workspace = path.join(scratch, 'workspace');
  profileDir = path.join(scratch, 'userData', 'grok-profile');
  fakeHome = path.join(scratch, 'home');
  await mkdir(workspace, { recursive: true });
  await mkdir(path.join(fakeHome, '.grok'), { recursive: true });
  mockPath = path.join(scratch, 'mock-acp.cjs');
  await writeFile(mockPath, MOCK_ACP, 'utf8');
});

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close().catch(() => undefined)));
  await Promise.all(bridges.splice(0).map((bridge) => bridge.close().catch(() => undefined)));
  await rm(scratch, { recursive: true, force: true });
});

function makeDriver(over: Partial<GrokAcpDriverDeps> = {}, env: Record<string, string> = {}): GrokAcpDriver {
  const hostEnv = { ...process.env };
  delete hostEnv.AISTRO_GROK_BRIDGE_URL;
  delete hostEnv.AISTRO_GROK_BRIDGE_TOKEN;
  const driver = new GrokAcpDriver({
    command: process.execPath,
    args: [mockPath],
    probeVersion: async () => 'grok 0.5.0',
    profileDir,
    baseEnv: { ...hostEnv, ...env },
    profile: { homeDir: fakeHome },
    timeouts: { handshakeMs: 5_000, requestMs: 5_000, closeGraceMs: 500, killWaitMs: 1_000 },
    startBridge: async (options) => {
      const bridge = await startGrokHookBridge(options);
      bridges.push(bridge);
      return bridge;
    },
    ...over,
  });
  drivers.push(driver);
  return driver;
}

const startRequest = (over: Partial<DriverStartRequest> = {}): DriverStartRequest => ({
  sessionId: 'app-session-1', role: 'Body', cwd: workspace, selection: null, permissionMode: 'proactive', resume: null, ...over,
});

function record(driver: GrokAcpDriver): NormalizedChatEvent[] {
  const events: NormalizedChatEvent[] = [];
  driver.onEvent((event) => events.push(event));
  return events;
}

async function until<T>(read: () => T | undefined | null | false, label: string, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`시간 초과: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const textOf = (events: readonly NormalizedChatEvent[]) => events.filter((event) => event.type === 'text.delta').map((event) => (event as { delta: string }).delta).join('');
const approvalOf = (events: readonly NormalizedChatEvent[]) => events.find((event) => event.type === 'approval.requested') as (ApprovalRequestedEvent & { sessionId: string }) | undefined;
const completed = (events: readonly NormalizedChatEvent[]) => events.find((event) => event.type === 'turn.completed') as (NormalizedChatEvent & { stopReason: string }) | undefined;

function portClosed(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
}

describe('REQ-1 C-01 하위 호환 가산(1.5.0 → TASK-156에서 1.6.0으로 6종 통합)', () => {
  it('버전 1.6.0, CliId·고비용·추론 수준 표에 Grok 항목이 통합되어 6종이다', () => {
    expect(CLI_ADAPTER_CONTRACT_VERSION).toBe('1.6.0');
    expect([...CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect(Object.keys(HIGH_COST_RULES)).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect(Object.keys(SUPPORTED_EFFORTS)).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect(GROK_CLI_ID).toBe('grok');
    expect(isGrokCli('grok')).toBe(true);
    expect(isGrokCli('claude')).toBe(false);
    expect([...GROK_MODELS]).toEqual(['grok-4.6']);
    expect([...GROK_EFFORTS]).toEqual(['low', 'medium', 'high']);
    expect(GROK_HIGH_COST_RULE).toEqual({ effortAtOrAbove: null, modelNameIncludes: [] });
    expect([...CLI_IDS_WITH_GROK]).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    // TASK-156: 호환 별칭도 CliId 6종으로 통일했다(driver-factory.ts가 grok 분기를 가진다).
    expect([...ANY_CLI_IDS]).toEqual([...CLI_IDS]);
  });

  it('cli-adapter.ts는 UTF-8 무 BOM · LF(CR 0)다', () => {
    const bytes = readFileSync(path.resolve(__dirname, '../../../contracts/cli-adapter.ts'));
    expect(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf).toBe(false);
    expect(bytes.includes(0x0d)).toBe(false);
  });
});

describe('REQ-2 GrokAcpDriver — 실행 규격·능력', () => {
  it('launchSpec: grok-acp 엔진·기본 인자·격리 GROK_HOME(토큰은 없다)', () => {
    const driver = makeDriver({ args: undefined, command: 'grok.exe' }, {});
    const spec = driver.launchSpec(startRequest());
    expect(spec.engine).toBe(GROK_ENGINE);
    expect(spec.command.toLowerCase()).toContain('grok');
    expect(spec.args).toEqual([...GROK_ACP_BASE_ARGS]);
    expect(spec.stdio).toBe('pipe');
    expect(spec.env['GROK_HOME']).toBe(profileDir);
    expect(spec.env['CLAUDE_CONFIG_DIR']).toBe(path.join(profileDir, 'claude-config'));
    expect(Object.keys(spec.env)).not.toContain('AISTRO_GROK_BRIDGE_TOKEN');
    expect(driver.cli).toBe('grok');
    expect(driver.engine).toBe('grok-acp');
    expect(driver.capabilities).toBe(GROK_DRIVER_CAPABILITIES);
    expect(GROK_DRIVER_CAPABILITIES).toMatchObject({ resume: true, historySource: 'none', interrupt: true, newSessionIdTiming: 'at-first-turn', editApprovalInAskMode: 'asks', liveModelSwitch: false });
  });
});

describe('REQ-2·REQ-4 시작: 격리 환경·브리지·프로필', () => {
  it('브리지 → 프로필 → 프로세스 순으로 열고, 자식에는 격리 GROK_HOME과 브리지 주소·토큰이 환경 변수로만 간다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    const started = await driver.start(startRequest());
    expect(started).toMatchObject({ providerSessionId: null, resumed: false });
    expect(events.find((event) => event.type === 'session.bound')).toMatchObject({ cli: 'grok', engine: 'grok-acp', providerSessionId: null, permissionMode: 'proactive' });
    expect(bridges).toHaveLength(1);

    const accepted = await driver.sendTurn([{ type: 'text', text: 'ENV' }], 'user');
    expect(accepted.accepted).toBe(true);
    await until(() => completed(events), '턴 완료');
    const env = JSON.parse(textOf(events).replace(/^env:/, '')) as { home: string; claude: string; hasUrl: boolean; hasToken: boolean };
    expect(env.home).toBe(profileDir);
    expect(env.home.toLowerCase().startsWith(path.join(fakeHome, '.grok').toLowerCase())).toBe(false);
    expect(env.claude).toBe(path.join(profileDir, 'claude-config'));
    expect(env.hasUrl).toBe(true);
    expect(env.hasToken).toBe(true);

    // 프로필에는 failClosed 훅 설정과 훅 스크립트가 있고 토큰·주소는 디스크에 없다.
    const settings = await readFile(path.join(profileDir, 'settings.json'), 'utf8');
    expect(JSON.parse(settings)).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ failClosed: true }] }] } });
    expect((await stat(path.join(profileDir, 'aistro-pretooluse-hook.cjs'))).isFile()).toBe(true);
    expect(settings).not.toContain(bridges[0]!.env.AISTRO_GROK_BRIDGE_TOKEN);
    expect(settings).not.toContain(String(bridges[0]!.port));
  });

  it('첫 입력에서 session/new로 대화를 만들고 session.bound에 대화 ID가 실린다(at-first-turn)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'HELLO' }], 'user');
    await until(() => completed(events), '턴 완료');
    const bound = events.filter((event) => event.type === 'session.bound');
    expect(bound).toHaveLength(2);
    expect(bound[1]).toMatchObject({ providerSessionId: 'sess-1', resumed: false, model: 'grok-4.6' });
  });

  it('저장된 providerSessionId로 session/load 재개(성공)하고, 로드 실패면 새 대화로 시작한다', async () => {
    const ok = makeDriver();
    expect(await ok.start(startRequest({ resume: 'sess-1' }))).toMatchObject({ providerSessionId: 'sess-1', resumed: true });
    const failing = makeDriver({}, { MOCK_MODE: 'noload' });
    expect(await failing.start(startRequest({ resume: 'sess-1' }))).toMatchObject({ providerSessionId: null, resumed: false });
    // 모양이 이상한 ID는 로드를 시도하지 않는다.
    const odd = makeDriver();
    expect(await odd.start(startRequest({ resume: '../../etc/passwd' }))).toMatchObject({ providerSessionId: null, resumed: false });
  });
});

describe('REQ-2·REQ-4 턴 스트리밍', () => {
  it('생각·본문·도구·완료·사용량이 표준 이벤트로 나온다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    const result = await driver.sendTurn([{ type: 'text', text: 'HELLO' }], 'user');
    expect(result.accepted).toBe(true);
    await until(() => completed(events), '턴 완료');
    const types = events.map((event) => event.type);
    for (const type of ['user.message', 'turn.started', 'thinking.delta', 'text.delta', 'tool.started', 'tool.completed', 'turn.completed']) expect(types, type).toContain(type);
    expect(textOf(events)).toBe('안녕하세요');
    expect(completed(events)).toMatchObject({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } });
    expect(events.find((event) => event.type === 'tool.started')).toMatchObject({ kind: 'read', title: 'Read file' });
  });

  it('진행 중에는 새 입력을 받지 않고(busy), 빈 입력은 거부한다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    await until(() => approvalOf(events), '승인 요청');
    expect(await driver.sendTurn([{ type: 'text', text: 'overlap' }], 'user')).toEqual({ accepted: false, reason: 'busy' });
    await driver.interrupt();
    await until(() => completed(events), '턴 종료');
    expect(await driver.sendTurn([{ type: 'text', text: '   ' }], 'user')).toEqual({ accepted: false, reason: 'empty-input' });
  });

  it('시작 전·종료 후 입력은 거부된다', async () => {
    const driver = makeDriver();
    expect(await driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).toEqual({ accepted: false, reason: 'not-started' });
    await driver.start(startRequest());
    await driver.close();
    expect(await driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).toEqual({ accepted: false, reason: 'exited' });
  });
});

describe('REQ-2·REQ-4 훅 브리지 왕복(실제 브리지 + 실제 훅 스크립트)', () => {
  it('자동 승인 도구(npm test)는 사용자 카드 없이 통과한다(훅 종료 코드 0)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'SAFE' }], 'user');
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:0');
    expect(approvalOf(events)).toBeUndefined();
  });

  it('위험 도구(npm install)는 approval.requested로 올라오고, allow-once 응답으로 실행이 허용된다(종료 코드 0)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(approval).toMatchObject({ kind: 'command', toolName: 'Bash' });
    expect(approval.allowed).toEqual(expect.arrayContaining(['allow-once', 'deny']));
    expect(approval.allowed).not.toContain('allow-session'); // 훅은 호출마다 묻는다(세션 허용 없음)
    expect(approval.gateRules).toContain('G-09');
    expect(approval.detail).toContain('npm install left-pad');
    expect(await driver.decideApproval(approval.approvalId, 'allow-once', 'user-click')).toBe(true);
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:0');
    expect(events.find((event) => event.type === 'approval.resolved')).toMatchObject({ approvalId: approval.approvalId, outcome: 'allow-once', decidedBy: 'user-click' });
    // 결정은 한 번만 받는다.
    expect(await driver.decideApproval(approval.approvalId, 'deny', 'user-click')).toBe(false);
  });

  it('deny 응답이면 실행이 차단된다(종료 코드 2)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(await driver.decideApproval(approval.approvalId, 'deny', 'user-click')).toBe(true);
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:2');
  });

  it('결정 권한: ask 모드에서는 자동 정책·Head 위임이 통하지 않고, 허용 목록에 없는 결정·없는 승인도 거부된다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest({ permissionMode: 'ask' }));
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(await driver.decideApproval(approval.approvalId, 'allow-once', 'proactive-policy')).toBe(false);
    expect(await driver.decideApproval(approval.approvalId, 'allow-once', 'head-delegate')).toBe(false);
    expect(await driver.decideApproval(approval.approvalId, 'allow-session', 'user-click')).toBe(false);
    expect(await driver.decideApproval('없는-승인', 'allow-once', 'user-click')).toBe(false);
    await driver.decideApproval(approval.approvalId, 'deny', 'user-click');
    await until(() => completed(events), '턴 완료');
  });

  it('proactive 모드에서는 Head 위임의 deny를 받는다(allow-session은 거부)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest({ permissionMode: 'proactive' }));
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(await driver.decideApproval(approval.approvalId, 'allow-session', 'head-delegate')).toBe(false);
    expect(await driver.decideApproval(approval.approvalId, 'deny', 'head-delegate')).toBe(true);
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:2');
  });

  it('사용자가 오래 답하지 않으면(브리지 시간 초과) 자동 거부되고 카드는 expired로 닫힌다', async () => {
    const driver = makeDriver({ bridge: { userDecisionTimeoutMs: 250 } });
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:2');
    expect(events.find((event) => event.type === 'approval.resolved')).toMatchObject({ approvalId: approval.approvalId, outcome: 'expired' });
    expect(await driver.decideApproval(approval.approvalId, 'allow-once', 'user-click')).toBe(false);
  });

  it('긴급 정지(E-STOP) 중에는 평소 자동 허용인 도구도 자동 통과하지 못하고 사용자 카드로 올라온다(거부하면 종료 코드 2)', async () => {
    const driver = makeDriver({ isStopped: () => true });
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'SAFE' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(approval.detail).toContain('npm test');
    expect(await driver.decideApproval(approval.approvalId, 'deny', 'user-click')).toBe(true);
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('hook-exit:2');
  });
});

describe('REQ-2·REQ-4 중단·종료 시 fail-closed와 브리지 정리', () => {
  it('interrupt(): 열린 승인은 즉시 거부(종료 코드 2)·expired로 닫히고 턴은 interrupted로 끝난다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    await driver.interrupt();
    await until(() => completed(events), '턴 종료');
    expect(textOf(events)).toBe('hook-exit:2');
    expect(completed(events)).toMatchObject({ stopReason: 'interrupted' });
    expect(events.find((event) => event.type === 'approval.resolved')).toMatchObject({ approvalId: approval.approvalId, outcome: 'expired' });
    expect(await driver.decideApproval(approval.approvalId, 'allow-once', 'user-click')).toBe(false);
  });

  it('close(): 승인을 거부하고 프로세스를 끝내며 브리지 포트를 닫는다(누수 0)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    const bridge = bridges[0]!;
    await driver.sendTurn([{ type: 'text', text: 'RISKY' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    await driver.close();
    expect(bridge.closed).toBe(true);
    expect(await portClosed(bridge.port)).toBe(true);
    expect(events.find((event) => event.type === 'approval.resolved')).toMatchObject({ approvalId: approval.approvalId, outcome: 'expired' });
    expect(events.find((event) => event.type === 'session.exited')).toMatchObject({ reason: 'user-closed' });
    await driver.close(); // 두 번 닫아도 안전
  });

  it('프로세스가 비정상 종료하면 crash로 알리고 브리지도 닫는다', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    const bridge = bridges[0]!;
    await driver.sendTurn([{ type: 'text', text: 'CRASH' }], 'user');
    const exited = await until(() => events.find((event) => event.type === 'session.exited'), '종료 이벤트');
    expect(exited).toMatchObject({ reason: 'crash', exitCode: 3 });
    await until(() => bridge.closed, '브리지 닫힘');
    expect(await portClosed(bridge.port)).toBe(true);
  });

  it('Grok이 직접 session/request_permission을 보내도 사용자 카드로 올리고 결정대로 답한다(모르는 방식은 허용하지 않는다)', async () => {
    const driver = makeDriver();
    const events = record(driver);
    await driver.start(startRequest());
    await driver.sendTurn([{ type: 'text', text: 'PERM' }], 'user');
    const approval = await until(() => approvalOf(events), '승인 요청');
    expect(approval).toMatchObject({ kind: 'file-change', title: 'Write file' });
    expect(await driver.decideApproval(approval.approvalId, 'deny', 'user-click')).toBe(true);
    await until(() => completed(events), '턴 완료');
    expect(textOf(events)).toBe('perm:{"outcome":"selected","optionId":"o-deny"}');
  });
});

describe('REQ-2·REQ-4 시작 실패 시 리소스 누수 0(fail-closed)', () => {
  it('핸드셰이크가 끝나지 않으면 시작을 실패시키고 브리지·프로세스를 닫는다', async () => {
    const driver = makeDriver({ timeouts: { handshakeMs: 300, requestMs: 1_000, closeGraceMs: 300, killWaitMs: 500 } }, { MOCK_MODE: 'noinit' });
    await expect(driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(bridges).toHaveLength(1);
    expect(bridges[0]!.closed).toBe(true);
    expect(await portClosed(bridges[0]!.port)).toBe(true);
    expect(await driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).toEqual({ accepted: false, reason: 'exited' });
  });

  it('프로필 준비가 실패하면 Grok 프로세스를 띄우지 않고 브리지를 닫는다', async () => {
    let spawned = 0;
    const driver = makeDriver({
      ensureProfile: async () => { throw new Error('프로필 폴더를 만들 수 없습니다.'); },
      spawn: ((...args: unknown[]) => { spawned += 1; throw new Error(`spawn 호출 금지: ${String(args[0])}`); }) as never,
    });
    await expect(driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(spawned).toBe(0);
    expect(bridges[0]!.closed).toBe(true);
  });

  it('브리지를 못 열면 프로필도 프로세스도 만들지 않는다', async () => {
    let profileCalls = 0;
    let spawned = 0;
    const driver = makeDriver({
      startBridge: async () => { throw new Error('포트를 열 수 없습니다.'); },
      ensureProfile: async () => { profileCalls += 1; throw new Error('호출되면 안 됩니다.'); },
      spawn: (() => { spawned += 1; throw new Error('spawn 호출 금지'); }) as never,
    });
    await expect(driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(profileCalls).toBe(0);
    expect(spawned).toBe(0);
  });

  it('지원하지 않는 Grok 버전이면 브리지도 열지 않고 G-17로 막는다', async () => {
    let bridgeCalls = 0;
    const driver = makeDriver({
      probeVersion: async () => 'grok 9.9.9',
      startBridge: async () => { bridgeCalls += 1; throw new Error('호출되면 안 됩니다.'); },
    });
    const events = record(driver);
    await expect(driver.start(startRequest())).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED' });
    expect(bridgeCalls).toBe(0);
    expect(events.find((event) => event.type === 'turn.error')).toMatchObject({ code: 'protocol', gateRule: 'G-17' });
    const unknown = makeDriver({ probeVersion: async () => null });
    await expect(unknown.start(startRequest())).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED' });
  });

  it('두 번 시작할 수 없다', async () => {
    const driver = makeDriver();
    await driver.start(startRequest());
    await expect(driver.start(startRequest())).rejects.toMatchObject({ code: 'ALREADY_STARTED' });
  });
});

describe('REQ-2 모델·권한 모드', () => {
  it('대화가 만들어지기 전 setModel은 값을 기억하고 true, 만들어진 뒤에는 재시작 전환(false). 잘못된 이름은 거부', async () => {
    const driver = makeDriver();
    await driver.start(startRequest());
    expect(await driver.setModel({ model: 'grok-4.6', effort: 'high' }, 'not-high-cost')).toBe(true);
    await expect(driver.setModel({ model: 'bad model!', effort: null }, 'not-high-cost')).rejects.toThrow();
    const events = record(driver);
    await driver.sendTurn([{ type: 'text', text: 'HELLO' }], 'user');
    await until(() => completed(events), '턴 완료');
    expect(await driver.setModel({ model: 'grok-4.6', effort: 'low' }, 'not-high-cost')).toBe(false);
    expect(await driver.setPermissionMode('plan')).toBe(true);
  });
});

describe('REQ-3 probeGrokQuota', () => {
  const NOW = new Date('2026-12-17T10:00:00.000Z');
  const exec = (result: Partial<GrokUsageExecResult>): GrokUsageExec => async () => ({ stdout: '', stderr: '', exitCode: 0, ...result });
  const probe = (result: Partial<GrokUsageExecResult>, extra: Partial<Parameters<typeof probeGrokQuota>[0]> = {}) =>
    probeGrokQuota({ command: 'grok.exe', now: () => NOW, exec: exec(result), baseEnv: {}, ...extra });
  const json = (value: unknown) => JSON.stringify(value);

  it('정상: 5시간·주간 창을 라벨로 매핑하고 남은 비율·초기화 시각·컨디션을 채운다', async () => {
    const snapshot = await probe({ stdout: json({ windows: [
      { window: '5h', usedPercent: 20, resetsAt: '2026-12-17T13:00:00Z' },
      { window: 'weekly', usedPercent: 60, resetsAt: '2026-12-21T00:00:00Z' },
    ] }) });
    expect(snapshot).toMatchObject({ cli: 'grok', installed: true, loggedIn: true, source: 'cli-live', error: null, condition: 'fresh', detectedAt: NOW.toISOString() });
    expect(snapshot.fiveHour).toEqual({ windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: '2026-12-17T13:00:00.000Z' });
    expect(snapshot.weekly).toEqual({ windowLabel: 'weekly', remainingPct: 40, usedPct: 60, resetsAt: '2026-12-21T00:00:00.000Z' });
  });

  it('컨디션은 5시간·주간 중 더 적게 남은 값 기준이다(방전·고열·피곤·쌩쌩)', async () => {
    const at = (five: number, weekly: number) => json({ windows: [{ window: '5h', usedPercent: 100 - five }, { window: 'weekly', usedPercent: 100 - weekly }] });
    expect((await probe({ stdout: at(100, 0) })).condition).toBe('exhausted');
    expect((await probe({ stdout: at(50, 10) })).condition).toBe('overheated');
    expect((await probe({ stdout: at(80, 25) })).condition).toBe('tired');
    expect((await probe({ stdout: at(90, 70) })).condition).toBe('fresh');
  });

  it('라벨이 없는 창은 순서대로 5시간 → 주간, 월간 창은 주간 자리에 monthly 라벨로 둔다', async () => {
    const ordered = await probe({ stdout: json({ usage: [{ usedPercent: 10 }, { usedPercent: 30 }] }) });
    expect(ordered.fiveHour).toMatchObject({ windowLabel: '5h', remainingPct: 90 });
    expect(ordered.weekly).toMatchObject({ windowLabel: 'weekly', remainingPct: 70 });
    const monthly = await probe({ stdout: json({ usage: { monthly: { usedPercent: 25 } } }) });
    expect(monthly.fiveHour).toBeNull();
    expect(monthly.weekly).toMatchObject({ windowLabel: 'monthly', remainingPct: 75 });
    expect(grokQuotaFromUsage(parseGrokUsageOutput({ stdout: json({ usage: { fiveHour: { usedPercent: 5 }, weekly: { usedPercent: 15 } } }), exitCode: 0 }), NOW.toISOString()).weekly).toMatchObject({ remainingPct: 85 });
  });

  it('미인증: 종료 코드 1 + 인증 문구 → loggedIn false, 빈 출력 비-0 종료는 loggedIn null(둘 다 unavailable)', async () => {
    const auth = await probe({ exitCode: 1, stderr: 'Error: Not authenticated. Run grok login.' });
    expect(auth).toMatchObject({ installed: true, loggedIn: false, source: 'unavailable', fiveHour: null, weekly: null });
    expect(auth.error).toBe('Grok 로그인이 필요합니다.');
    const empty = await probe({ exitCode: 1 });
    expect(empty).toMatchObject({ installed: true, loggedIn: null, source: 'unavailable' });
  });

  it('시간 초과·미설치·실행 실패·손상 응답·모르는 구조는 던지지 않고 unavailable', async () => {
    expect(await probe({ timedOut: true, exitCode: null })).toMatchObject({ installed: true, source: 'unavailable', error: 'Grok 사용량 조회가 시간 안에 끝나지 않았습니다.' });
    expect(await probe({}, { command: null })).toMatchObject({ installed: false, source: 'unavailable' });
    expect(await probe({ spawnError: 'ENOENT', exitCode: null })).toMatchObject({ installed: false, source: 'unavailable' });
    expect(await probe({ stdout: '{"usedPercent": 10' })).toMatchObject({ source: 'unavailable', error: 'Grok 사용량 응답을 해석하지 못했습니다.' });
    expect(await probe({ stdout: '{"hello":"world"}' })).toMatchObject({ source: 'unavailable' });
    expect(await probe({ stdout: '' })).toMatchObject({ source: 'unavailable', error: 'Grok 사용량 응답이 비어 있습니다.' });
    const throwing = await probeGrokQuota({ command: 'grok.exe', now: () => NOW, baseEnv: {}, exec: async () => { throw new Error('boom sk-secret-123'); } });
    expect(throwing).toMatchObject({ installed: true, source: 'unavailable', error: 'Grok 한도를 확인하지 못했습니다.' });
  });

  it('출력 원문·비밀·계정 문구는 스냅샷 어디에도 없다', async () => {
    const secret = 'sk-live-ABCDEF0123456789';
    const ok = await probe({ stdout: json({ account: 'person@example.com', token: secret, windows: [{ window: '5h', usedPercent: 1 }] }) });
    const bad = await probe({ exitCode: 1, stdout: secret, stderr: `${secret} person@example.com` });
    for (const snapshot of [ok, bad]) {
      expect(JSON.stringify(snapshot)).not.toContain(secret);
      expect(JSON.stringify(snapshot)).not.toContain('person@example.com');
    }
  });

  it('GROK_HOME 옵션을 주면 조회 환경에 반영하고, 인자는 usage --json이다', async () => {
    let seen: { command: string; args: readonly string[]; home: string | undefined; timeout: number } | null = null;
    await probeGrokQuota({
      command: 'grok.exe', now: () => NOW, baseEnv: {}, grokHome: path.join(scratch, 'home-x'), timeoutMs: 1234,
      exec: async (command, args, timeoutMs, env) => { seen = { command, args, home: env['GROK_HOME'], timeout: timeoutMs }; return { stdout: '', stderr: '', exitCode: 1 }; },
    });
    expect(seen).toEqual({ command: 'grok.exe', args: ['usage', '--json'], home: path.join(scratch, 'home-x'), timeout: 1234 });
  });

  it('기본 실행기도 안전하다: 실제 프로세스(여기서는 node가 usage 파일을 못 찾아 실패)를 돌려도 던지지 않고 unavailable', async () => {
    const snapshot = await probeGrokQuota({ command: process.execPath, baseEnv: process.env, timeoutMs: 15_000, now: () => NOW });
    expect(snapshot).toMatchObject({ cli: 'grok', source: 'unavailable', fiveHour: null, weekly: null });
    expect(JSON.stringify(snapshot)).not.toContain(scratch);
  });
});
