/**
 * TASK-181: Claude·Codex·Grok API 토큰 3단계 모드 + 키 감지 진단.
 * 키 원문은 기대값·오류 메시지에 싣지 않고, 직렬화 결과에 가짜 값이 없음을 검사한다.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnyCliId, CliId } from '../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../../contracts/ipc-channels';
import type { DriverStartRequest, ProtocolLaunchSpec } from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import {
  API_TOKEN_ENV_KEYS, detectApiKeys, filterDriverEnvForCli, isApiTokenFallbackAvailable, shouldUseApiToken,
} from '../../../src/main/protocol';
import { diagnoseSetup } from '../../../src/main/setup/diagnose';

const CLAUDE_KEY = 'sk-ant-fixture-not-a-secret';
const CLAUDE_AUTH = 'auth-token-fixture-not-a-secret';
const CODEX_KEY = 'sk-openai-fixture-not-a-secret';
const GROK_KEY = 'xai-fixture-not-a-secret';
const DEEPSEEK_KEY = 'sk-deepseek-fixture-not-a-secret';
const SECRET_VALUES = [CLAUDE_KEY, CLAUDE_AUTH, CODEX_KEY, GROK_KEY, DEEPSEEK_KEY] as const;

const ALL_KEYS_ENV: Record<string, string | undefined> = {
  Path: 'C:\\Windows',
  KEEP: '1',
  ANTHROPIC_API_KEY: CLAUDE_KEY,
  ANTHROPIC_AUTH_TOKEN: CLAUDE_AUTH,
  OPENAI_API_KEY: CODEX_KEY,
  XAI_API_KEY: GROK_KEY,
  DEEPSEEK_API_KEY: DEEPSEEK_KEY,
};

const API_NAMES = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY',
] as const;

function foldedKeys(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env).map((key) => key.toUpperCase());
}

function assertNoSecretText(value: unknown): void {
  const text = JSON.stringify(value);
  for (const secret of SECRET_VALUES) {
    expect(text).not.toContain(secret);
  }
}

const startRequest = (): DriverStartRequest => ({
  sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null,
});

describe('REQ-1 API_TOKEN_ENV_KEYS · detectApiKeys · shouldUseApiToken · filterDriverEnvForCli', () => {
  it('주 키 매핑이 계약 3-AI와 같다', () => {
    expect(API_TOKEN_ENV_KEYS.claude).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
    expect(API_TOKEN_ENV_KEYS.codex).toEqual(['OPENAI_API_KEY']);
    expect(API_TOKEN_ENV_KEYS.grok).toEqual(['XAI_API_KEY']);
  });

  it.each([
    ['없음', {}, { claude: false, codex: false, grok: false }],
    ['정상 값', { ANTHROPIC_API_KEY: CLAUDE_KEY, OPENAI_API_KEY: CODEX_KEY, XAI_API_KEY: GROK_KEY }, { claude: true, codex: true, grok: true }],
    ['Claude AUTH만', { ANTHROPIC_AUTH_TOKEN: CLAUDE_AUTH }, { claude: true, codex: false, grok: false }],
    ['대소문자 무시', { anthropic_api_key: CLAUDE_KEY, OpenAI_Api_Key: CODEX_KEY, xai_api_key: GROK_KEY }, { claude: true, codex: true, grok: true }],
    ['빈 문자열', { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '' }, { claude: false, codex: false, grok: false }],
    ['공백', { ANTHROPIC_API_KEY: '   ', OPENAI_API_KEY: '\t', XAI_API_KEY: '\n' }, { claude: false, codex: false, grok: false }],
    ['제어문자', { ANTHROPIC_API_KEY: `ok${'\x00'}x`, OPENAI_API_KEY: `ok${'\x1f'}x`, XAI_API_KEY: `ok${'\x07'}x` }, { claude: false, codex: false, grok: false }],
  ] as const)('detectApiKeys %s', (_label, env, expected) => {
    const detected = detectApiKeys(env);
    expect(detected).toEqual(expected);
    assertNoSecretText(detected);
  });

  it.each([
    { mode: 'off' as const, exhausted: false, keyPresent: true, expected: false },
    { mode: 'off' as const, exhausted: true, keyPresent: true, expected: false },
    { mode: 'always' as const, exhausted: false, keyPresent: true, expected: true },
    { mode: 'always' as const, exhausted: true, keyPresent: false, expected: false },
    { mode: 'on-exhausted' as const, exhausted: false, keyPresent: true, expected: false },
    { mode: 'on-exhausted' as const, exhausted: true, keyPresent: true, expected: true },
    { mode: 'on-exhausted' as const, exhausted: true, keyPresent: false, expected: false },
    { mode: undefined, exhausted: true, keyPresent: true, expected: false },
  ])('shouldUseApiToken mode=$mode exhausted=$exhausted keyPresent=$keyPresent → $expected', (row) => {
    expect(shouldUseApiToken({ mode: row.mode, exhausted: row.exhausted, keyPresent: row.keyPresent })).toBe(row.expected);
  });

  it('Claude Extra Usage는 키 없이도 on-exhausted/always에서 fallback 가능하고, 키 주입은 하지 않는다', () => {
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'on-exhausted', exhausted: true, keyPresent: false })).toBe(true);
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'always', exhausted: true, keyPresent: false })).toBe(true);
    expect(isApiTokenFallbackAvailable({ cli: 'claude', mode: 'off', exhausted: true, keyPresent: false })).toBe(false);
    expect(isApiTokenFallbackAvailable({ cli: 'codex', mode: 'on-exhausted', exhausted: true, keyPresent: false })).toBe(false);
    expect(isApiTokenFallbackAvailable({ cli: 'grok', mode: 'always', exhausted: true, keyPresent: false })).toBe(false);
  });

  it('claude 세션은 자기 키만 남기고 OPENAI/XAI/DEEPSEEK를 뺀다', () => {
    const kept = filterDriverEnvForCli('claude', ALL_KEYS_ENV, true);
    const keys = foldedKeys(kept);
    expect(keys).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'KEEP']));
    for (const name of ['OPENAI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY'] as const) expect(keys).not.toContain(name);
    const stripped = filterDriverEnvForCli('claude', ALL_KEYS_ENV, false);
    for (const name of API_NAMES) expect(foldedKeys(stripped)).not.toContain(name);
    expect(stripped.KEEP).toBe('1');
  });

  it('codex·grok도 교차 키를 제거하고, agy·copilot은 4종+딥시크를 모두 뺀다', () => {
    const codex = foldedKeys(filterDriverEnvForCli('codex', ALL_KEYS_ENV, true));
    expect(codex).toContain('OPENAI_API_KEY');
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'XAI_API_KEY', 'DEEPSEEK_API_KEY'] as const) expect(codex).not.toContain(name);
    const grok = foldedKeys(filterDriverEnvForCli('grok', ALL_KEYS_ENV, true));
    expect(grok).toContain('XAI_API_KEY');
    for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY'] as const) expect(grok).not.toContain(name);
    for (const cli of ['agy', 'copilot'] as const) {
      const keys = foldedKeys(filterDriverEnvForCli(cli, { ...ALL_KEYS_ENV, openai_api_key: CODEX_KEY }, false));
      for (const name of API_NAMES) expect(keys).not.toContain(name);
    }
  });

  it('deepseek 경로 함수는 DEEPSEEK_API_KEY를 남긴다(팩토리는 이 함수를 쓰지 않음)', () => {
    const kept = filterDriverEnvForCli('deepseek', ALL_KEYS_ENV, false);
    expect(foldedKeys(kept)).toContain('DEEPSEEK_API_KEY');
    expect(foldedKeys(kept)).not.toContain('ANTHROPIC_API_KEY');
  });
});

describe('REQ-2 driver-factory 연동', () => {
  const adapter = (executableName: string) => ({
    executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
  });
  const adapters = new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')],
    ['codex', adapter('codex.cmd')],
    ['agy', adapter('agy.exe')],
    ['copilot', adapter('copilot.cmd')],
  ]);
  const grokProfileDir = 'C:\\data\\userData\\grok-profile';
  const onClaudeRateLimit = () => undefined;

  const make = (over: {
    env?: Record<string, string | undefined>;
    resolveApiTokenMode?: (cli: ApiTokenCliId) => { readonly mode: ApiTokenMode; readonly exhausted: boolean };
  } = {}) => createProtocolDriverFactory({
    adapters: adapters as never,
    resolveExecutable: (name) => `C:\\bin\\${name}`,
    env: over.env ?? ALL_KEYS_ENV,
    homeDir: 'C:\\home',
    platform: 'win32',
    grokProfileDir,
    deepseekProfileDir: 'C:\\data\\deepseek-profile',
    onClaudeRateLimit,
    resolveApiTokenMode: over.resolveApiTokenMode,
  });

  const launchEnv = (cli: AnyCliId, over?: Parameters<typeof make>[0]): Record<string, string> => {
    const driver = make(over)(cli) as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
    return driver.launchSpec(startRequest()).env;
  };

  const claudeDeps = (over?: Parameters<typeof make>[0]) => (
    make(over)('claude') as unknown as { deps: { onRateLimit?: unknown } }
  ).deps;

  it('기본값 off: 키가 있어도 자식 환경에서 3-AI 키와 딥시크 키를 뺀다', () => {
    for (const cli of ['claude', 'codex', 'grok', 'agy', 'copilot'] as const) {
      const keys = foldedKeys(launchEnv(cli));
      for (const name of API_NAMES) expect(keys, cli).not.toContain(name);
      expect(launchEnv(cli).KEEP).toBe('1');
    }
  });

  it('always: 해당 AI 키만 남기고 교차 키는 0건', () => {
    const always = (cli: ApiTokenCliId) => (id: ApiTokenCliId) => ({ mode: id === cli ? 'always' as const : 'off' as const, exhausted: false });
    const claude = foldedKeys(launchEnv('claude', { resolveApiTokenMode: always('claude') }));
    expect(claude).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']));
    for (const name of ['OPENAI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY'] as const) expect(claude).not.toContain(name);
    const codex = foldedKeys(launchEnv('codex', { resolveApiTokenMode: always('codex') }));
    expect(codex).toContain('OPENAI_API_KEY');
    for (const name of ['ANTHROPIC_API_KEY', 'XAI_API_KEY'] as const) expect(codex).not.toContain(name);
    const grok = foldedKeys(launchEnv('grok', { resolveApiTokenMode: always('grok') }));
    expect(grok).toContain('XAI_API_KEY');
    expect(grok).not.toContain('OPENAI_API_KEY');
  });

  it('on-exhausted: 비소진이면 키를 빼고, 소진이면 해당 키만 남긴다', () => {
    const mode = (exhausted: boolean) => () => ({ mode: 'on-exhausted' as const, exhausted });
    expect(foldedKeys(launchEnv('codex', { resolveApiTokenMode: mode(false) }))).not.toContain('OPENAI_API_KEY');
    expect(foldedKeys(launchEnv('codex', { resolveApiTokenMode: mode(true) }))).toContain('OPENAI_API_KEY');
  });

  it('키가 없거나 공백·제어문자면 always여도 키를 넘기지 않는다', () => {
    const always = () => ({ mode: 'always' as const, exhausted: false });
    expect(foldedKeys(launchEnv('claude', { env: { ...ALL_KEYS_ENV, ANTHROPIC_API_KEY: '  ', ANTHROPIC_AUTH_TOKEN: undefined }, resolveApiTokenMode: always }))).not.toContain('ANTHROPIC_API_KEY');
    expect(foldedKeys(launchEnv('grok', { env: { ...ALL_KEYS_ENV, XAI_API_KEY: `x${'\x00'}y` }, resolveApiTokenMode: always }))).not.toContain('XAI_API_KEY');
  });

  it('Grok API 모드면 grok-api-profile로 분리하고, 구독 모드면 기존 프로필을 쓴다', () => {
    const grokLaunch = (mode: ApiTokenMode) => {
      const driver = make({ resolveApiTokenMode: () => ({ mode, exhausted: mode === 'on-exhausted' }) })('grok') as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
      return driver.launchSpec(startRequest()).env.GROK_HOME;
    };
    expect(grokLaunch('off')).toBe(grokProfileDir);
    expect(grokLaunch('always')).toBe(path.join(path.dirname(grokProfileDir), 'grok-api-profile'));
    expect(grokLaunch('on-exhausted')).toBe(path.join(path.dirname(grokProfileDir), 'grok-api-profile'));
  });

  it('Claude API 모드면 onClaudeRateLimit을 연결하지 않고, 구독 모드면 연결한다', () => {
    expect(claudeDeps().onRateLimit).toBe(onClaudeRateLimit);
    expect(claudeDeps({ resolveApiTokenMode: () => ({ mode: 'always', exhausted: false }) }).onRateLimit).toBeUndefined();
    expect(claudeDeps({ resolveApiTokenMode: () => ({ mode: 'on-exhausted', exhausted: true }) }).onRateLimit).toBeUndefined();
    expect(claudeDeps({ resolveApiTokenMode: () => ({ mode: 'on-exhausted', exhausted: false }) }).onRateLimit).toBe(onClaudeRateLimit);
  });

  it('deepseek 자식 환경은 기존처럼 DEEPSEEK_API_KEY를 유지한다', () => {
    const driver = make()('deepseek') as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
    expect(foldedKeys(driver.launchSpec(startRequest()).env)).toContain('DEEPSEEK_API_KEY');
  });
});

describe('REQ-3 diagnose apiKeysDetected', () => {
  const locate = async () => null;
  const run = async () => ({ exitCode: 1, stdout: '' });

  it('주입 env 기준으로 boolean만 돌려주고 키 원문은 직렬화에 없다', async () => {
    const present = await diagnoseSetup({ locate, run, now: () => 0, env: ALL_KEYS_ENV });
    expect(present.apiKeysDetected).toEqual({ claude: true, codex: true, grok: true });
    assertNoSecretText(present);
    const absent = await diagnoseSetup({ locate, run, now: () => 0, env: { ANTHROPIC_API_KEY: '  ', OPENAI_API_KEY: `x${'\x01'}y` } });
    expect(absent.apiKeysDetected).toEqual({ claude: false, codex: false, grok: false });
    expect(absent.deepseek).toBeUndefined();
    expect(absent.grok).toBeUndefined();
  });

  it('deepseekKeyDetected·locateGrok 기존 필드는 그대로다', async () => {
    const result = await diagnoseSetup({
      locate, run, now: () => 0, env: {},
      deepseekKeyDetected: () => true,
      locateGrok: async () => null,
    });
    expect(result.deepseek).toEqual({ claudeInstalled: false, keyDetected: true });
    expect(result.grok).toEqual({ installed: false, version: null });
    expect(result.apiKeysDetected).toEqual({ claude: false, codex: false, grok: false });
  });
});
