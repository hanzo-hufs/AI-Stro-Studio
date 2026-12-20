import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import { ProtocolDriverError } from '../../../../src/main/protocol/core/errors';
import { CODEX_SUPPORTED_VERSIONS, CodexAppServerDriver, nonCachedInputTokens } from '../../../../src/main/protocol/drivers/codex-app-server';

const MOCK_CODEX = resolve('tests/e2e/support/mock-protocol/codex.cjs');
const tempDirs: string[] = [];
const activeDrivers: CodexAppServerDriver[] = [];

function makeTempEnv(): { dir: string; logFile: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-codex-drv-'));
  tempDirs.push(dir);
  const logFile = join(dir, 'audit.jsonl');
  return {
    dir,
    logFile,
    env: { ...process.env, AISTRO_MOCK_LOG: logFile, AISTRO_MOCK_STATE_DIR: dir } as Record<string, string>,
  };
}

function createDriver(env: Record<string, string>, version = 'codex-cli 0.172.0'): CodexAppServerDriver {
  const driver = new CodexAppServerDriver({
    command: process.execPath,
    prefixArgs: [MOCK_CODEX],
    probeVersion: async () => version,
    baseEnv: env,
    platform: 'win32',
    timeouts: { handshakeMs: 8_000, controlMs: 5_000, closeGraceMs: 1_000, killWaitMs: 1_000 },
  });
  activeDrivers.push(driver);
  return driver;
}

function waitForEvent<T extends NormalizedChatEvent['type']>(
  events: NormalizedChatEvent[],
  driver: CodexAppServerDriver,
  type: T,
  predicate: (event: Extract<NormalizedChatEvent, { type: T }>) => boolean = () => true,
  timeoutMs = 5_000,
): Promise<Extract<NormalizedChatEvent, { type: T }>> {
  const existing = events.find((e): e is Extract<NormalizedChatEvent, { type: T }> => e.type === type && predicate(e as Extract<NormalizedChatEvent, { type: T }>));
  if (existing) return Promise.resolve(existing);
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      off();
      rejectPromise(new Error(`이벤트 대기 시간 초과: ${type}`));
    }, timeoutMs);
    const off = driver.onEvent((event) => {
      if (event.type === type && predicate(event as Extract<NormalizedChatEvent, { type: T }>)) {
        clearTimeout(timer);
        off();
        resolvePromise(event as Extract<NormalizedChatEvent, { type: T }>);
      }
    });
  });
}

function readAuditFrames(logFile: string): Record<string, unknown>[] {
  try {
    return readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

afterEach(async () => {
  for (const drv of activeDrivers.splice(0)) {
    await drv.close('user-closed').catch(() => undefined);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('CodexAppServerDriver (C-07 + 실제 OS 파이프 검증)', () => {
  it('launchSpec은 잘못된 입력을 거부하고 C-01 v1.1.0 추론 수준(max/ultra)을 수용한다', () => {
    const { dir, env } = makeTempEnv();
    const driver = createDriver(env);
    expect(driver.supportedVersions).toBe(CODEX_SUPPORTED_VERSIONS);
    const spec = driver.launchSpec({
      sessionId: 'sess-1',
      role: 'Body',
      cwd: dir,
      selection: { model: 'gpt-6.2-sol', effort: 'max' },
      permissionMode: 'ask',
      resume: null,
    });
    expect(spec.engine).toBe('codex-app-server');
    expect(spec.args).toContain('app-server');
    expect(spec.stdio).toBe('pipe');

    expect(() =>
      driver.launchSpec({
        sessionId: 'sess-1',
        role: 'Body',
        cwd: 'relative/path',
        selection: null,
        permissionMode: 'ask',
        resume: null,
      }),
    ).toThrow(ProtocolDriverError);

    expect(() =>
      driver.launchSpec({
        sessionId: 'sess-1',
        role: 'Body',
        cwd: dir,
        selection: { model: 'gpt-6.2-sol', effort: 'minimal' },
        permissionMode: 'ask',
        resume: null,
      }),
    ).toThrow(ProtocolDriverError);
  });

  it('지원 범위 밖 버전이면 프로세스를 띄우지 않고 G-17 turn.error를 낸다', async () => {
    const { dir, env } = makeTempEnv();
    const driver = createDriver(env, 'codex-cli 0.150.0');
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    await expect(
      driver.start({ sessionId: 'sess-ver', role: 'Body', cwd: dir, selection: null, permissionMode: 'ask', resume: null }),
    ).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });

    expect(events.some((e) => e.type === 'turn.error' && e.code === 'protocol' && e.gateRule === 'G-17')).toBe(true);
  });

  it('실제 mock-protocol/codex.cjs 파이프에서 1턴 스트림 + total-diff 사용량 + 사고 과정을 정규화한다', async () => {
    const { dir, env } = makeTempEnv();
    const driver = createDriver(env);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    const started = await driver.start({
      sessionId: 'sess-turn',
      role: 'Body',
      cwd: dir,
      selection: { model: 'gpt-6.2-sol', effort: 'high' },
      permissionMode: 'ask',
      resume: null,
    });
    expect(started.resumed).toBe(false);
    expect(started.providerSessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(events.some((e) => e.type === 'session.bound')).toBe(true);
    expect(events.some((e) => e.type === 'session.notice' && e.text.includes('G-06'))).toBe(true);

    const turnRes = await driver.sendTurn([{ type: 'text', text: 'thinking please' }], 'user');
    expect(turnRes.accepted).toBe(true);
    const completed = await waitForEvent(events, driver, 'turn.completed');
    expect(completed.stopReason).toBe('end_turn');
    // codex.cjs는 턴 중 (12, 2) + (14, 1) 두 번 누적 total을 보낸다 → total-diff는 26/3이어야 한다(중복 합산 금지).
    expect(completed.usage).toMatchObject({
      inputTokens: 26,
      outputTokens: 3,
      contextSize: 258400,
    });
    const text = events.filter((e) => e.type === 'text.delta').map((e) => e.delta).join('');
    expect(text).toBe('PING');
    expect(events.some((e) => e.type === 'thinking.delta' && e.summarized && e.delta.includes('Checking input'))).toBe(true);
    expect(events.filter((e) => e.type === 'usage.updated')).toHaveLength(2);

    // 두 번째 턴: total-diff 기준점이 1턴 끝으로 갱신돼야 다시 26/3이 나온다.
    const second = await driver.sendTurn([{ type: 'text', text: 'text second' }], 'user');
    expect(second.accepted).toBe(true);
    const completed2 = await waitForEvent(events, driver, 'turn.completed', (e) => e.turnId !== completed.turnId);
    expect(completed2.usage).toMatchObject({ inputTokens: 26, outputTokens: 3 });

    await driver.close('user-closed');
    expect(events.at(-1)?.type).toBe('session.exited');
  });

  it('숫자 id: 0 승인 · availableDecisions 교집합 · 비-user-click 차단(G-03) · 거부 시 declined 처리', async () => {
    const { dir, logFile, env } = makeTempEnv();
    const driver = createDriver(env);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    await driver.start({ sessionId: 'sess-app', role: 'Body', cwd: dir, selection: null, permissionMode: 'ask', resume: null });
    await driver.sendTurn([{ type: 'text', text: 'approval run' }], 'user');

    const req = await waitForEvent(events, driver, 'approval.requested');
    expect(req.approvalId).toBe('0');
    expect(req.gateRules).toContain('G-03');
    // acceptWithExecpolicyAmendment는 allow-session으로 매핑하면 안 된다!
    expect(req.allowed).toContain('allow-once');
    expect(req.allowed).toContain('deny');
    expect(req.allowed).not.toContain('allow-session');

    // 사용자 클릭 전에는 승인 응답 0건
    expect(readAuditFrames(logFile).filter((f) => f['id'] === 0 && 'result' in f)).toHaveLength(0);

    // 비-user-click 차단(G-03)
    const blocked = await driver.decideApproval('0', 'allow-once', 'automation' as 'user-click');
    expect(blocked).toBe(false);
    expect(readAuditFrames(logFile).filter((f) => f['id'] === 0 && 'result' in f)).toHaveLength(0);

    // 사용자 클릭 거부
    const decided = await driver.decideApproval('0', 'deny', 'user-click');
    expect(decided).toBe(true);

    const toolDone = await waitForEvent(events, driver, 'tool.completed');
    expect(toolDone.status).toBe('declined');
    await waitForEvent(events, driver, 'turn.completed');

    // 숫자 0 그대로 전달됐는지 감사 로그 검증
    const sentAnswers = readAuditFrames(logFile).filter((f) => f['id'] === 0 && 'result' in f);
    expect(sentAnswers).toHaveLength(1);
    expect(typeof sentAnswers[0]!['id']).toBe('number');
  });

  it('없는 UUID로 thread/resume 시 -32600을 감지해 새 스레드로 자동 복구한다', async () => {
    const { dir, env } = makeTempEnv();
    const driver = createDriver(env);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    const missingId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const result = await driver.start({
      sessionId: 'sess-rec',
      role: 'Body',
      cwd: dir,
      selection: null,
      permissionMode: 'ask',
      resume: missingId,
    });

    expect(result.resumed).toBe(false);
    expect(result.providerSessionId).not.toBe(missingId);
    expect(events.some((e) => e.type === 'session.notice' && e.level === 'warning')).toBe(true);
  });

  it('저장된 스레드를 재개(thread/resume)하고 loadHistory()로 과거 턴을 복원한다', async () => {
    const { dir, env } = makeTempEnv();
    const d1 = createDriver(env);
    const e1: NormalizedChatEvent[] = [];
    d1.onEvent((e) => e1.push(e));
    const started1 = await d1.start({ sessionId: 'sess-h1', role: 'Body', cwd: dir, selection: null, permissionMode: 'ask', resume: null });
    await d1.sendTurn([{ type: 'text', text: 'text hello' }], 'user');
    await waitForEvent(e1, d1, 'turn.completed');
    await d1.close('user-closed');

    const d2 = createDriver(env);
    const started2 = await d2.start({
      sessionId: 'sess-h2',
      role: 'Body',
      cwd: dir,
      selection: null,
      permissionMode: 'ask',
      resume: started1.providerSessionId,
    });
    expect(started2.resumed).toBe(true);
    expect(started2.providerSessionId).toBe(started1.providerSessionId);

    const history = await d2.loadHistory();
    expect(history.some((e) => e.type === 'user.message')).toBe(true);
    expect(history.some((e) => e.type === 'text.delta' && e.delta === 'PING')).toBe(true);
    expect(history.some((e) => e.type === 'turn.completed')).toBe(true);
  });

  it('quota 오류(G-16), slow 턴 중단(interrupt), G-19 초고비용 승격 차단, plan 권한 전환을 검증한다', async () => {
    const { dir, env } = makeTempEnv();
    const driver = createDriver(env);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    await driver.start({
      sessionId: 'sess-ops',
      role: 'Body',
      cwd: dir,
      selection: { model: 'gpt-6.2-sol', effort: 'medium' },
      permissionMode: 'ask',
      resume: null,
    });

    // G-19 초고비용 승격(xhigh/max/ultra) 비승인 차단
    await expect(driver.setModel({ model: 'gpt-6.2-sol', effort: 'xhigh' }, 'not-high-cost')).rejects.toMatchObject({
      code: 'HIGH_COST_APPROVAL_REQUIRED',
      gateRule: 'G-19',
    });
    await expect(driver.setModel({ model: 'gpt-6.2-sol', effort: 'max' }, 'not-high-cost')).rejects.toMatchObject({
      code: 'HIGH_COST_APPROVAL_REQUIRED',
      gateRule: 'G-19',
    });
    // 사용자 클릭 승인 시 허용
    expect(await driver.setModel({ model: 'gpt-6.2-sol', effort: 'xhigh' }, 'user-click')).toBe(true);
    expect(await driver.setPermissionMode('plan')).toBe(true);

    // quota 오류 → G-16
    await driver.sendTurn([{ type: 'text', text: 'quota test' }], 'user');
    const qErr = await waitForEvent(events, driver, 'turn.error');
    expect(qErr.code).toBe('quota');
    expect(qErr.gateRule).toBe('G-16');

    // slow 턴 → interrupt → interrupted
    await driver.sendTurn([{ type: 'text', text: 'slow run' }], 'user');
    await waitForEvent(events, driver, 'turn.started', (e) => e.turnId !== qErr.turnId);
    await driver.interrupt();
    const interrupted = await waitForEvent(events, driver, 'turn.completed');
    expect(interrupted.stopReason).toBe('interrupted');
  });
});

describe('TASK-177 Codex 비캐시 입력 분리', () => {
  it('input >= cached이면 비캐시 입력만 남기고, cached가 더 크면 0으로 클램프한다', () => {
    expect(nonCachedInputTokens(100, 80)).toBe(20);
    expect(nonCachedInputTokens(26, 0)).toBe(26);
    expect(nonCachedInputTokens(40, 40)).toBe(0);
    expect(nonCachedInputTokens(10, 50)).toBe(0);
  });
});
