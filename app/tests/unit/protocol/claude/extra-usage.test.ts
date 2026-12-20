/**
 * TASK-340 REQ-2·REQ-3: Claude MAX Extra Usage(OAuth overage) — 키 없이 소진 시 계속 실행.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AnyCliId, CliId } from '../../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../../../contracts/ipc-channels';
import type { DriverStartRequest, ProtocolLaunchSpec } from '../../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../../src/main/chat';
import {
  filterDriverEnvForCli, isApiTokenFallbackAvailable, isClaudeExtraUsageEnabled, shouldUseApiToken,
} from '../../../../src/main/protocol';
import { parseClaudeRateLimitEvent } from '../../../../src/main/protocol/drivers/claude-stream-json';
import { createHarness, ofType, startDriver } from './harness';

const CODEX_KEY = 'sk-openai-fixture-not-a-secret';
const GROK_KEY = 'xai-fixture-not-a-secret';
const DEEPSEEK_KEY = 'sk-deepseek-fixture-not-a-secret';

const NO_CLAUDE_KEY_ENV: Record<string, string | undefined> = {
  Path: 'C:\\Windows',
  KEEP: '1',
  OPENAI_API_KEY: CODEX_KEY,
  XAI_API_KEY: GROK_KEY,
  DEEPSEEK_API_KEY: DEEPSEEK_KEY,
};

function foldedKeys(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env).map((key) => key.toUpperCase());
}

function event(info: unknown) {
  return { type: 'rate_limit_event', rate_limit_info: info, uuid: 'fixture-uuid', session_id: 'fixture-session' };
}

describe('isApiTokenFallbackAvailable · Claude Extra Usage', () => {
  it('ANTHROPIC_API_KEY 없음 + on-exhausted + exhausted → true', () => {
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'on-exhausted', exhausted: true, keyPresent: false })).toBe(true);
    expect(isClaudeExtraUsageEnabled('on-exhausted')).toBe(true);
    expect(shouldUseApiToken({ mode: 'on-exhausted', exhausted: true, keyPresent: false })).toBe(false);
  });

  it('always는 키 없어도 Extra Usage 가용, off는 소진이어도 불가', () => {
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'always', exhausted: true, keyPresent: false })).toBe(true);
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'always', exhausted: false, keyPresent: false })).toBe(true);
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'off', exhausted: true, keyPresent: false })).toBe(false);
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'on-exhausted', exhausted: false, keyPresent: false })).toBe(false);
  });

  it('codex·grok은 키 없으면 Extra Usage와 무관하게 false', () => {
    for (const cli of ['codex', 'grok'] as const) {
      expect(isApiTokenFallbackAvailable({ cli, mode: 'on-exhausted', exhausted: true, keyPresent: false })).toBe(false);
      expect(isApiTokenFallbackAvailable({ cli, mode: 'always', exhausted: true, keyPresent: false })).toBe(false);
      expect(isApiTokenFallbackAvailable({ cli, mode: 'always', exhausted: true, keyPresent: true })).toBe(true);
    }
  });
});

describe('filterDriverEnvForCli — Extra Usage는 OAuth 그대로(키 미주입)', () => {
  it('claude + useApiToken false는 ANTHROPIC 키를 넣지 않고 타 AI 키를 격리한다', () => {
    const env = filterDriverEnvForCli('claude', NO_CLAUDE_KEY_ENV, false);
    const keys = foldedKeys(env);
    expect(keys).not.toContain('ANTHROPIC_API_KEY');
    expect(keys).not.toContain('ANTHROPIC_AUTH_TOKEN');
    expect(keys).not.toContain('OPENAI_API_KEY');
    expect(keys).not.toContain('XAI_API_KEY');
    expect(keys).not.toContain('DEEPSEEK_API_KEY');
    expect(env.KEEP).toBe('1');
  });
});

describe('driver-factory Extra Usage (키 없음)', () => {
  const adapter = (executableName: string) => ({
    executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
  });
  const adapters = new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')],
    ['codex', adapter('codex.cmd')],
    ['agy', adapter('agy.exe')],
    ['copilot', adapter('copilot.cmd')],
  ]);
  const make = (over: {
    env?: Record<string, string | undefined>;
    resolveApiTokenMode?: (cli: ApiTokenCliId) => { readonly mode: ApiTokenMode; readonly exhausted: boolean };
  } = {}) => createProtocolDriverFactory({
    adapters: adapters as never,
    resolveExecutable: (name) => `C:\\bin\\${name}`,
    env: over.env ?? NO_CLAUDE_KEY_ENV,
    homeDir: 'C:\\home',
    platform: 'win32',
    grokProfileDir: 'C:\\data\\userData\\grok-profile',
    deepseekProfileDir: 'C:\\data\\deepseek-profile',
    onClaudeRateLimit: () => undefined,
    resolveApiTokenMode: over.resolveApiTokenMode,
  });
  const startRequest = (): DriverStartRequest => ({
    sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null,
  });
  const launchEnv = (cli: AnyCliId, over?: Parameters<typeof make>[0]): Record<string, string> => {
    const driver = make(over)(cli) as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
    return driver.launchSpec(startRequest()).env;
  };

  it('키 없음 + on-exhausted + exhausted여도 ANTHROPIC 키를 강제하지 않고 OAuth로 실행한다', () => {
    const env = launchEnv('claude', { resolveApiTokenMode: () => ({ mode: 'on-exhausted', exhausted: true }) });
    const keys = foldedKeys(env);
    expect(keys).not.toContain('ANTHROPIC_API_KEY');
    expect(keys).not.toContain('OPENAI_API_KEY');
    expect(keys).not.toContain('XAI_API_KEY');
    expect(env.KEEP).toBe('1');
    const deps = (make({ resolveApiTokenMode: () => ({ mode: 'on-exhausted', exhausted: true }) })('claude') as unknown as { deps: { onRateLimit?: unknown } }).deps;
    expect(deps.onRateLimit).toBeDefined();
  });
});

describe('parseClaudeRateLimitEvent Extra Usage', () => {
  it('isUsingOverage·overageStatus=allowed를 파싱하고 기본 창 호환을 유지한다', () => {
    expect(parseClaudeRateLimitEvent(event({
      isUsingOverage: true, overageStatus: 'allowed',
      unifiedWindows: { seven_day: { utilization: 1 }, five_hour: { utilization: 1 } },
    }))).toEqual({
      fiveHour: { remainingPct: 0 },
      weekly: { remainingPct: 0 },
      isUsingOverage: true,
      overageStatus: 'allowed',
    });
    expect(parseClaudeRateLimitEvent(event({
      overageStatus: 'allowed_warning',
      unifiedWindows: { five_hour: { utilization: 0.5 } },
    }))).toEqual({
      fiveHour: { remainingPct: 50 },
      overageStatus: 'allowed_warning',
    });
  });

  it('overageStatus=rejected는 Extra Usage 활성 필드가 아니다(기존 호환)', () => {
    expect(parseClaudeRateLimitEvent(event({
      status: 'allowed', rateLimitType: 'five_hour', overageStatus: 'rejected', utilization: 0.2,
    }))).toEqual({ fiveHour: { remainingPct: 80 } });
  });
});

describe('handleRateLimit Extra Usage는 세션을 실패로 중단하지 않는다', () => {
  it('isUsingOverage + utilization 1 + rejected여도 G-16 알림·turn.error가 없다', async () => {
    const onRateLimit = vi.fn();
    const harness = createHarness({ onRateLimit });
    await startDriver(harness);
    harness.child.emitLine(event({
      status: 'rejected', rateLimitType: 'seven_day', utilization: 1,
      isUsingOverage: true, overageStatus: 'allowed',
    }));
    expect(onRateLimit).toHaveBeenCalled();
    expect(ofType(harness.events, 'session.notice').filter((notice) => notice.gateRule === 'G-16')).toHaveLength(0);
    expect(ofType(harness.events, 'turn.error')).toHaveLength(0);
    harness.child.exit(0);
  });
});
