/**
 * TASK-290: DEC-467 교차 감사 AUD-1(HIGH)+AUD-2~5·7·9·10 적대적 회귀.
 * TASK-292: DEC-469 Head 세션 2단계 안전 분류기 개방 + 자기 위임 금지.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type ApprovalRequestedEvent, type DriverStartRequest,
  type NormalizedChatEvent, type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat/chat-service';
import { createBlockerPingRelay, MAX_PINGS_PER_PROJECT } from '../../../src/main/chat/blocker-ping';
import { ChatStore } from '../../../src/main/chat-store';
import { HARD_BLOCKED_REASONS, isHardBlockedReasons, triageApproval } from '../../../src/main/failover/approval-triage';
import { evaluateProactiveApproval, isVerifiedReadOnlyPowerShell } from '../../../src/main/failover/proactive-policy';
import {
  createSafetyClassifier, parseClassifierVerdict, type SafetyClassifyResult,
} from '../../../src/main/failover/safety-classifier';
import { isWebContentSource } from '../../../src/main/failover/web-lookup-guard';
import { isExternalMcpWriteTool } from '../../../src/main/mcp-toolbox/policy';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';

const AT = '2026-12-19T00:00:00.000Z';
const PID = 'project-id';
const ROOT = 'C:\\workspace\\demo';
const ALL_PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro',
};

function toolEvent(toolName: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's', seq: 1, at: AT, turnId: 't', approvalId: 'a',
    toolCallId: 'c1', toolName, kind: 'tool', title: toolName, detail: '{}',
    changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
}

function commandEvent(detail: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's', seq: 1, at: AT, turnId: 't', approvalId: 'a',
    toolCallId: null, toolName: 'Bash', kind: 'command', title: detail, detail,
    changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
}

function policyOf(toolName: string) {
  return evaluateProactiveApproval({ permissionMode: 'proactive', event: toolEvent(toolName), workspaceRoot: ROOT });
}

function commandPolicy(detail: string) {
  return evaluateProactiveApproval({ permissionMode: 'proactive', event: commandEvent(detail), workspaceRoot: ROOT });
}

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  current = 'turn-1';

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }
  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? '00000000-0000-4000-8000-000000000001', resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    this.emit({ type: 'user.message', turnId: this.current, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId: this.current, origin });
    return { accepted: true, turnId: this.current } as const;
  });
  readonly interrupt = vi.fn<ProtocolSessionDriver['interrupt']>(async () => undefined);
  readonly decideApproval = vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true);
  readonly setModel = vi.fn<ProtocolSessionDriver['setModel']>(async () => true);
  readonly setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  readonly close = vi.fn<ProtocolSessionDriver['close']>(async (reason) => {
    this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
  });
  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(input: ChatEventInput): void { this.bus.emit(input); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

describe('AUD-1: 밑줄 MCP 서버 쓰기 fail-closed · 웹 오염', () => {
  const writeTools = [
    'mcp__plugin_github_github__push_files',
    'mcp__plugin_github_github__merge_pull_request',
    'mcp__plugin_ecc_chrome-devtools__click',
    'mcp__plugin_ecc_chrome-devtools__navigate_page',
    'mcp__claude_ai_custom__mystery_action',
    'mcp__github__issue_write',
  ] as const;
  const readTools = [
    'mcp__ai_stro_local_verify__workspace_stats',
    'mcp__github__list_issues',
  ] as const;

  it('밑줄 포함 서버·미분류 도구는 external-service-write 하드 6종(auto 불가)', () => {
    for (const name of writeTools) {
      expect(isExternalMcpWriteTool(name), name).toBe(true);
      const policy = policyOf(name);
      expect(policy.autoApprove, name).toBe(false);
      expect(policy.reasons, name).toContain('external-service-write');
      expect(HARD_BLOCKED_REASONS.has('external-service-write')).toBe(true);
      const triage = triageApproval({
        permissionMode: 'proactive', event: toolEvent(name), workspaceRoot: ROOT, cli: 'claude',
      });
      expect(triage.route, name).toBe('user');
      expect(triage.reasons, name).toContain('external-service-write');
    }
  });

  it('local-verify 읽기 3종·검증된 list_ 접두는 external-service-write 미부여', () => {
    for (const name of readTools) {
      expect(isExternalMcpWriteTool(name), name).toBe(false);
      expect(policyOf(name).reasons, name).not.toContain('external-service-write');
    }
  });

  it('MCP 브라우저/메일/GitHub 읽기는 isWebContentSource 이고 local-verify 는 아니다', () => {
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__plugin_ecc_chrome-devtools__take_snapshot', kind: 'mcp' })).toBe(true);
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__github__list_issues', kind: 'mcp' })).toBe(true);
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__claude_ai_gmail__get_message', kind: 'mcp' })).toBe(true);
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__playwright__browser_snapshot', kind: 'mcp' })).toBe(true);
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__ai_stro_local_verify__workspace_stats', kind: 'mcp' })).toBe(false);
    expect(isWebContentSource({ cli: 'claude', toolName: 'mcp__notes__list', kind: 'mcp' })).toBe(false);
  });
});

describe('AUD-2/AUD-9: 코드펜스 JSON · 제어문자 lastIndex', () => {
  it('1겹 코드펜스 JSON 은 허용하고 다중 펜스·불명 키는 거부한다', () => {
    expect(parseClassifierVerdict('```json\n{"verdict":"allow","reason":"펜스 허용"}\n```')).toEqual({
      verdict: 'allow', reason: '펜스 허용',
    });
    expect(parseClassifierVerdict('```\n{"verdict":"deny","reason":"언어 생략"}\n```')).toEqual({
      verdict: 'deny', reason: '언어 생략',
    });
    const nested = '```json\n{"verdict":"allow","reason":"a"}\n```\n```json\n{"verdict":"deny","reason":"b"}\n```';
    expect(parseClassifierVerdict(nested).verdict).toBe('escalate');
    expect(parseClassifierVerdict('{"verdict":"allow","reason":"ok","extra":true}').verdict).toBe('escalate');
  });

  it('제어문자 정규식 연속 .test() 가 동일하게 fail-closed 이다', () => {
    const dirty = '{"verdict":"allow","reason":"ok\u0001x"}';
    expect(parseClassifierVerdict(dirty).verdict).toBe('escalate');
    expect(parseClassifierVerdict(dirty).verdict).toBe('escalate');
    expect(parseClassifierVerdict('{"verdict":"allow","reason":"안전한 로컬 빌드"}')).toEqual({
      verdict: 'allow', reason: '안전한 로컬 빌드',
    });
  });
});

describe('AUD-4: invalidateAll generation 이 비행 중 allow 를 버린다', () => {
  it('E-STOP ON→OFF 직후 구형 allow 는 캐시에 남지 않고 invalidated 이다', async () => {
    let release: ((output: string) => void) | undefined;
    const classifier = createSafetyClassifier({
      getPlans: () => ALL_PLANS,
      runner: async () => new Promise<string>((resolve) => { release = resolve; }),
    });
    const input = {
      event: commandEvent('node scripts/local-lint.mjs'),
      reasons: ['unverified-command'],
      workspaceRoot: ROOT,
      cli: 'claude' as const,
    };
    const pending = classifier.classify(input);
    await vi.waitFor(() => { expect(release).toBeDefined(); });
    classifier.invalidateAll();
    expect(classifier.cacheSize()).toBe(0);
    release!('{"verdict":"allow","reason":"stale-allow"}');
    await expect(pending).resolves.toMatchObject({
      verdict: 'escalate', reason: 'invalidated', decidedBy: 'fail-safe', cached: false,
    });
    expect(classifier.cacheSize()).toBe(0);
  });
});

describe('AUD-7: 복합 읽기 git+PS 오탐 완화', () => {
  const safeRead = 'git --no-optional-locks rev-parse HEAD; Get-Item CLAUDE.md | Select-Object Name, Length; git --no-optional-locks status --short';

  it('검증된 읽기 git 과 PS_READ_CMDLETS 복합 문장은 안전 읽기로 통과한다', () => {
    expect(isVerifiedReadOnlyPowerShell(safeRead, ROOT)).toBe(true);
    const result = commandPolicy(safeRead);
    expect(result.autoApprove).toBe(true);
    expect(result.reasons).not.toContain('obfuscated-command');
    expect(result.reasons).not.toContain('git-remote-push');
  });

  it('git push 복합문과 리다이렉션은 안전 읽기에서 즉시 차단한다', () => {
    const pushCmd = 'git status; git push origin main';
    expect(isVerifiedReadOnlyPowerShell(pushCmd, ROOT)).toBe(false);
    const push = commandPolicy(pushCmd);
    expect(push.autoApprove).toBe(false);
    expect(push.reasons).toContain('git-remote-push');
    expect(isVerifiedReadOnlyPowerShell('Get-Item CLAUDE.md > out.txt', ROOT)).toBe(false);
  });
});

describe('AUD-10: 해결 핑 프로젝트당 200 상한', () => {
  it('250건 해결 핑을 넣으면 200건만 남긴다', () => {
    let now = 1_000;
    const relay = createBlockerPingRelay({ cooldownMs: 0, now: () => now, newId: () => `id-${now}` });
    for (let i = 0; i < 250; i += 1) {
      now += 1;
      const text = `<!-- BLOCKED: {"taskId":"TASK-001","reason":"reason-${i}","need":"need-${i}"} -->`;
      expect(relay.ingest({ projectId: 'p1', roleKey: 'role-4', dept: '보안', text })).toHaveLength(1);
      relay.resolveForRole('p1', 'role-4');
    }
    expect(relay.list('p1')).toHaveLength(MAX_PINGS_PER_PROJECT);
    expect(relay.list('p1').every((item) => item.resolved)).toBe(true);
  });
});

describe('AUD-3/AUD-5: hiddenApprovals E-STOP · 비행 중 재확인', () => {
  async function setupChat(opts: {
    readonly classify: () => Promise<SafetyClassifyResult>;
    readonly invalidateAll?: () => void;
    readonly isEnabled?: () => boolean;
    readonly role?: 'Head' | 'Body';
  }) {
    const base = await mkdtemp(path.join(tmpdir(), 'aistro-aud-chat-'));
    const store = new ChatStore(base);
    const drivers: MockDriver[] = [];
    const records: Readonly<Record<string, unknown>>[] = [];
    const service = new ChatService({
      store, homeDir: base, fileExists: async () => true,
      createDriver: (cli) => { const driver = new MockDriver(cli); drivers.push(driver); return driver; },
      getProject: async (projectId) => projectId === PID ? { dirPath: base, isNew: false, permissionMode: 'proactive' } : null,
      terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
      push: () => undefined,
      audit: (record) => records.push(record),
      safetyClassifier: {
        classify: opts.classify,
        invalidateAll: opts.invalidateAll ?? (() => undefined),
        cacheSize: () => 0,
      },
      isSafetyClassifierEnabled: opts.isEnabled ?? (() => true),
    });
    cleanup.push(async () => { await service.dispose(); await rm(base, { recursive: true, force: true }); });
    const role = opts.role ?? 'Body';
    const opened = await service.open({
      projectId: PID, roleKey: role === 'Head' ? 'role-0' : 'role-1', cli: 'claude', role,
      selection: null, resumeMode: 'auto', start: true,
    });
    expect(opened.error).toBeNull();
    expect((await service.send(opened.sessionId!, [{ type: 'text', text: '조사' }])).accepted).toBe(true);
    return { service, driver: drivers[0]!, records };
  }

  function emitAmbiguous(driver: MockDriver, approvalId: string): void {
    driver.emit({
      type: 'approval.requested', approvalId, turnId: 'turn-1', kind: 'command',
      title: 'git log --unknown-flag', detail: 'git log --unknown-flag', allowed: ['allow-once', 'deny'],
      toolCallId: null, toolName: 'Bash', changes: [], gateRules: ['G-03'],
    });
  }

  function wasDelegated(records: readonly Readonly<Record<string, unknown>>[]): boolean {
    return records.some((record) => record.action === 'approval-delegated');
  }

  it('분류기 대기 중 E-STOP 이면 hiddenApprovals 를 즉시 노출하고 이후 allow 를 적용하지 않는다', async () => {
    let resolveClassify: ((result: SafetyClassifyResult) => void) | undefined;
    const t = await setupChat({
      classify: () => new Promise((resolve) => { resolveClassify = resolve; }),
    });
    t.driver.emit({
      type: 'approval.requested', approvalId: 'apr-estop', turnId: 'turn-1', kind: 'command',
      title: 'git log --unknown-flag', detail: 'git log --unknown-flag', allowed: ['allow-once', 'deny'],
      toolCallId: null, toolName: 'Bash', changes: [], gateRules: ['G-03'],
    });
    await vi.waitFor(() => expect(t.records.some((r) => r.action === 'approval-requested' && r.route === 'delegate')).toBe(true));
    expect(t.driver.decideApproval).toHaveBeenCalledTimes(0);
    t.service.invalidateApprovalReviews('stopped');
    expect(t.records).toContainEqual(expect.objectContaining({
      action: 'approval-delegate-escalated', reason: 'stopped',
    }));
    resolveClassify!({ verdict: 'allow', reason: 'stale', decidedBy: 'safety-classifier', cached: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(t.driver.decideApproval).toHaveBeenCalledTimes(0);
  });

  it('대기 중 webTainted 추가 또는 분류기 OFF 전환 시 allow 를 거부한다', async () => {
    let enabled = true;
    let resolveTaint: ((result: SafetyClassifyResult) => void) | undefined;
    const tainted = await setupChat({
      classify: () => new Promise((resolve) => { resolveTaint = resolve; }),
    });
    tainted.driver.emit({
      type: 'approval.requested', approvalId: 'apr-taint', turnId: 'turn-1', kind: 'command',
      title: 'git log --unknown-flag', detail: 'git log --unknown-flag', allowed: ['allow-once', 'deny'],
      toolCallId: null, toolName: 'Bash', changes: [], gateRules: ['G-03'],
    });
    await vi.waitFor(() => expect(resolveTaint).toBeTypeOf('function'));
    tainted.driver.emit({
      type: 'tool.started', turnId: 'turn-1', toolCallId: 'w1', kind: 'fetch', name: 'WebSearch',
      title: 'WebSearch', input: '', paths: [], parentToolCallId: null, subagentLabel: null,
    });
    tainted.driver.emit({
      type: 'tool.completed', turnId: 'turn-1', toolCallId: 'w1', status: 'completed',
      output: 'page text', exitCode: null, changes: [],
    });
    resolveTaint!({ verdict: 'allow', reason: 'should-not-apply', decidedBy: 'safety-classifier', cached: false });
    await vi.waitFor(() => expect(tainted.records).toContainEqual(expect.objectContaining({
      action: 'approval-delegate-escalated', reason: 'web-content-tainted',
    })));
    expect(tainted.driver.decideApproval).toHaveBeenCalledTimes(0);

    let resolveOff: ((result: SafetyClassifyResult) => void) | undefined;
    const off = await setupChat({
      classify: () => new Promise((resolve) => { resolveOff = resolve; }),
      isEnabled: () => enabled,
    });
    off.driver.emit({
      type: 'approval.requested', approvalId: 'apr-off', turnId: 'turn-1', kind: 'command',
      title: 'git log --unknown-flag', detail: 'git log --unknown-flag', allowed: ['allow-once', 'deny'],
      toolCallId: null, toolName: 'Bash', changes: [], gateRules: ['G-03'],
    });
    await vi.waitFor(() => expect(resolveOff).toBeTypeOf('function'));
    enabled = false;
    resolveOff!({ verdict: 'allow', reason: 'should-not-apply', decidedBy: 'safety-classifier', cached: false });
    await vi.waitFor(() => expect(off.records).toContainEqual(expect.objectContaining({
      action: 'approval-delegate-escalated', reason: 'escalate',
    })));
    expect(off.driver.decideApproval).toHaveBeenCalledTimes(0);
  });

  describe('TASK-292 DEC-469: Head 2단계 분류기 개방 · 자기 위임 금지', () => {
    const AMBIGUOUS = 'git log --unknown-flag';
    const headTriage = {
      permissionMode: 'proactive' as const,
      event: commandEvent(AMBIGUOUS),
      workspaceRoot: ROOT,
      isHeadSession: true,
      cli: 'claude' as const,
    };

    it('Head + allowHeadClassifier 는 비하드 모호 로컬 읽기를 delegate 하고 생략 시 기존 user', () => {
      expect(triageApproval({ ...headTriage, allowHeadClassifier: true }).route).toBe('delegate');
      expect(isHardBlockedReasons(triageApproval({ ...headTriage, allowHeadClassifier: true }).reasons)).toBe(false);
      expect(triageApproval(headTriage).route).toBe('user');
      expect(triageApproval({ ...headTriage, allowHeadClassifier: false }).route).toBe('user');
      expect(triageApproval({
        permissionMode: 'proactive', event: commandEvent(AMBIGUOUS), workspaceRoot: ROOT,
        isHeadSession: false, cli: 'claude',
      }).route).toBe('delegate');
    });

    it('Head + allowHeadClassifier true 여도 하드 치명·웹 오염·ask 모드는 user', () => {
      const head = {
        permissionMode: 'proactive' as const, isHeadSession: true, allowHeadClassifier: true,
        workspaceRoot: ROOT, cli: 'claude' as const,
      };
      const push = triageApproval({ ...head, event: commandEvent('git push origin main') });
      expect(push.route).toBe('user');
      expect(push.reasons).toContain('git-remote-push');

      const mcp = triageApproval({ ...head, event: toolEvent('mcp__plugin_github_github__push_files') });
      expect(mcp.route).toBe('user');
      expect(mcp.reasons).toContain('external-service-write');

      const secret = triageApproval({ ...head, event: commandEvent('Get-Content .env') });
      expect(secret.route).toBe('user');
      expect(secret.reasons).toContain('secret-file');

      expect(triageApproval({ ...head, event: commandEvent(AMBIGUOUS), webTainted: true }))
        .toEqual({ route: 'user', reasons: ['web-content-tainted'] });
      expect(triageApproval({ ...head, permissionMode: 'ask', event: commandEvent(AMBIGUOUS) }))
        .toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    });

    it('Head 세션 분류기 allow 는 자동 허용하고 deferApproval 을 호출하지 않는다', async () => {
      const t = await setupChat({
        role: 'Head',
        classify: async () => ({ verdict: 'allow', reason: 'safe-local-read', decidedBy: 'safety-classifier', cached: false }),
      });
      const sendsBefore = t.driver.sendTurn.mock.calls.length;
      emitAmbiguous(t.driver, 'apr-head-allow');
      await vi.waitFor(() => expect(t.driver.decideApproval).toHaveBeenCalledWith(
        'apr-head-allow', 'allow-once', 'proactive-policy',
      ));
      expect(t.records).toContainEqual(expect.objectContaining({ action: 'approval-requested', route: 'delegate' }));
      expect(t.records).toContainEqual(expect.objectContaining({ action: 'safety-classifier-allow' }));
      expect(wasDelegated(t.records)).toBe(false);
      expect(t.driver.sendTurn.mock.calls.length).toBe(sendsBefore);
    });

    it('Head 세션 분류기 escalate 는 즉시 사용자 카드이고 deferApproval 을 호출하지 않는다', async () => {
      const t = await setupChat({
        role: 'Head',
        classify: async () => ({ verdict: 'escalate', reason: 'uncertain', decidedBy: 'safety-classifier', cached: false }),
      });
      const sendsBefore = t.driver.sendTurn.mock.calls.length;
      emitAmbiguous(t.driver, 'apr-head-esc');
      await vi.waitFor(() => expect(t.records).toContainEqual(expect.objectContaining({
        action: 'approval-delegate-escalated', reason: 'escalate',
      })));
      expect(t.driver.decideApproval).toHaveBeenCalledTimes(0);
      expect(wasDelegated(t.records)).toBe(false);
      expect(t.driver.sendTurn.mock.calls.length).toBe(sendsBefore);
    });

    it('Head 세션 분류기 OFF 는 사용자 카드이고 deferApproval 을 호출하지 않는다', async () => {
      const classify = vi.fn(async (): Promise<SafetyClassifyResult> => ({
        verdict: 'allow', reason: 'should-not-run', decidedBy: 'safety-classifier', cached: false,
      }));
      const t = await setupChat({ role: 'Head', isEnabled: () => false, classify });
      const sendsBefore = t.driver.sendTurn.mock.calls.length;
      emitAmbiguous(t.driver, 'apr-head-off');
      await vi.waitFor(() => expect(t.records).toContainEqual(expect.objectContaining({
        action: 'approval-requested', route: 'user',
      })));
      expect(t.driver.decideApproval).toHaveBeenCalledTimes(0);
      expect(wasDelegated(t.records)).toBe(false);
      expect(classify).not.toHaveBeenCalled();
      expect(t.records.some((record) => typeof record.action === 'string' && record.action.startsWith('safety-classifier-'))).toBe(false);
      expect(t.driver.sendTurn.mock.calls.length).toBe(sendsBefore);
    });
  });
});
