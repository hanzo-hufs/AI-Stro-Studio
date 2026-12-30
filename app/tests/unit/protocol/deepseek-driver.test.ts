/**
 * TASK-138 REQ-2: 딥시크 세션 구동 — `ClaudeStreamJsonDriver`의 `prepareLaunch` 훅과 `createDeepSeekPrepareLaunch`(공급자 판별·격리 프로필·Deploy.com 로컬 브리지),
 * 그리고 `createProtocolDriverFactory('deepseek')`. 실제 외부 API 호출·실제 키는 쓰지 않는다(가짜 키 문자열, 브리지는 루프백에서 열기만 하고 요청은 보내지 않는다).
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANY_CLI_IDS, CLI_ADAPTER_CONTRACT_VERSION, DEEPSEEK_CLI_ID, DEEPSEEK_EFFORTS, DEEPSEEK_HIGH_COST_RULE, DEEPSEEK_MODELS, HIGH_COST_RULES, SUPPORTED_EFFORTS, isDeepSeekCli,
} from '../../../contracts/cli-adapter';
import { DEEPSEEK_AI_ID, HUB_EVENTS_CONTRACT_VERSION } from '../../../contracts/hub-events';
import { IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { PROTOCOL_ENGINE_BY_CLI } from '../../../contracts/protocol-engine';
import { PERSONAL_PLANS_SCHEMA } from '../../../src/main/ipc/schemas';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import {
  DEEPSEEK_CLAUDE_MISSING, DEEPSEEK_KEY_MISSING, DEEPSEEK_UNSET_KEYS, DEPLOY_MODELS, OFFICIAL_MODELS, createDeepSeekPrepareLaunch, modelForProvider,
} from '../../../src/main/protocol';
import { DEPLOY_MODEL } from '../../../src/main/deepseek';
import { createHarness, startDriver, startRequest } from './claude/harness';

const OFFICIAL_KEY = 'sk-test-official-0123456789abcdef';
const DEPLOY_KEY = 'dp_test_deploy_key_0123456789';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function profileDir(): Promise<string> {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-deepseek-'));
  dirs.push(base);
  return path.join(base, 'deepseek-profile');
}

const request = (model: string | null) => startRequest({ selection: model === null ? null : { model, effort: null } });

describe('모델 선택(공급자별)', () => {
  it('4종 모델이 공식·Deploy.com으로 나뉘고, 공급자에 없는 모델은 그 공급자의 기본 모델로 바뀐다', () => {
    expect([...OFFICIAL_MODELS, ...DEPLOY_MODELS].sort()).toEqual([...DEEPSEEK_MODELS].sort());
    expect(modelForProvider('deepseek', 'deepseek-v4-pro')).toBe('deepseek-v4-pro');
    expect(modelForProvider('deepseek', 'zai-org/glm-5.3-flash')).toBe('deepseek-flash'); // 공식에는 없는 모델
    expect(modelForProvider('deepseek', null)).toBe('deepseek-flash');
    expect(modelForProvider('deploy', 'zai-org/glm-5.3-flash')).toBe('zai-org/glm-5.3-flash');
    expect(modelForProvider('deploy', 'deepseek-v4-pro')).toBe(DEPLOY_MODEL);
    expect(modelForProvider('deploy', undefined)).toBe(DEPLOY_MODEL);
  });
});

describe('실행 환경 준비(createDeepSeekPrepareLaunch)', () => {
  it('공식 DeepSeek(sk-…): 브리지 없이 공급자 주소·키·모델·격리 프로필을 환경으로 만든다', async () => {
    const dir = await profileDir();
    const startBridge = vi.fn();
    const prepared = await createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, profileDir: dir, startBridge })(request('deepseek-v4-pro'));
    expect(startBridge).not.toHaveBeenCalled();
    expect(prepared.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: OFFICIAL_KEY, ANTHROPIC_MODEL: 'deepseek-v4-pro', CLAUDE_CONFIG_DIR: expect.stringContaining('deepseek-profile'),
      ANTHROPIC_SMALL_FAST_MODEL: 'deepseek-v4-pro', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-pro', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });
    expect(prepared.unset).toEqual(DEEPSEEK_UNSET_KEYS);
    expect(prepared.unset).toContain('DEEPSEEK_API_KEY');
    expect(JSON.parse(await readFile(path.join(prepared.env['CLAUDE_CONFIG_DIR']!, '.claude.json'), 'utf8'))).toEqual({ hasCompletedOnboarding: true });
    await prepared.dispose();
  });

  it('Deploy.com: 로컬 루프백 브리지를 열고 자식에게는 브리지 주소·로컬 비밀만 준다(실제 키는 자식 환경에 없다). dispose가 브리지를 닫는다', async () => {
    const dir = await profileDir();
    const prepared = await createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: DEPLOY_KEY }, profileDir: dir })(request('zai-org/glm-5.3-flash'));
    const baseUrl = prepared.env['ANTHROPIC_BASE_URL']!;
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(prepared.env['ANTHROPIC_AUTH_TOKEN']).not.toBe(DEPLOY_KEY);
    expect(prepared.env['ANTHROPIC_AUTH_TOKEN']!.length).toBeGreaterThan(20);
    expect(prepared.env['ANTHROPIC_MODEL']).toBe('zai-org/glm-5.3-flash');
    expect(JSON.stringify(prepared.env)).not.toContain(DEPLOY_KEY);
    // 브리지는 인증 없는 요청을 401로 거절한다(열려 있다는 증거)
    expect((await fetch(`${baseUrl}/v1/messages`, { method: 'POST', body: '{}' })).status).toBe(401);
    await prepared.dispose();
    await expect(fetch(`${baseUrl}/v1/messages`, { method: 'POST', body: '{}' })).rejects.toThrow(); // 닫힘: 누수 0
    await prepared.dispose(); // 두 번 불러도 안전
  });

  it('키가 없으면 한국어 안내로 던지고 브리지·프로필을 만들지 않는다', async () => {
    const dir = await profileDir();
    const startBridge = vi.fn();
    const ensureProfile = vi.fn();
    for (const env of [{}, { DEEPSEEK_API_KEY: '' }, { DEEPSEEK_API_KEY: '   ' }]) {
      await expect(createDeepSeekPrepareLaunch({ env, profileDir: dir, startBridge, ensureProfile })(request(null))).rejects.toThrow(DEEPSEEK_KEY_MISSING);
    }
    expect(DEEPSEEK_KEY_MISSING).toMatch(/DEEPSEEK_API_KEY/);
    expect(startBridge).not.toHaveBeenCalled();
    expect(ensureProfile).not.toHaveBeenCalled();
  });

  it('프로필 준비가 실패하면 이미 연 브리지를 닫고, 오류 문장에 키가 섞이지 않는다', async () => {
    const close = vi.fn(async () => undefined);
    const startBridge = vi.fn(async () => ({ baseUrl: 'http://127.0.0.1:1', localSecret: 'local-secret', close }));
    const ensureProfile = vi.fn(async () => { throw new Error(`프로필 실패 ${DEPLOY_KEY} 상세`); });
    const failure = createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: DEPLOY_KEY }, profileDir: 'C:\\x', startBridge: startBridge as never, ensureProfile: ensureProfile as never })(request(null));
    await expect(failure).rejects.toThrow(/DeepSeek 연결을 준비하지 못했습니다/);
    await expect(failure).rejects.not.toThrow(DEPLOY_KEY);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('사용자의 ~/.claude를 프로필로 쓰려 하면 거부한다(격리 보장)', async () => {
    const home = path.join(homedir(), '.claude');
    await expect(createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, profileDir: home })(request(null))).rejects.toThrow(/격리 프로필/);
  });
});

describe('ClaudeStreamJsonDriver 연결(prepareLaunch)', () => {
  const baseEnv = { Path: 'C:\\Windows', ANTHROPIC_API_KEY: 'user-own-claude-key', anthropic_base_url: 'https://elsewhere.example', DEEPSEEK_API_KEY: OFFICIAL_KEY, KEEP_ME: 'yes' };

  it('스폰 환경: 준비한 값을 덮어쓰고 사용자 환경의 다른 공급자 설정·DEEPSEEK_API_KEY는 지운다(대소문자 무시). 다른 값은 유지', async () => {
    const dir = await profileDir();
    const h = createHarness({ baseEnv, prepareLaunch: createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, profileDir: dir }) });
    await startDriver(h, request('deepseek-flash'));
    const env = (h.calls[0]!.options as { env?: Record<string, string> }).env!;
    expect(env['ANTHROPIC_BASE_URL']).toBe('https://api.deepseek.com/anthropic');
    expect(env['ANTHROPIC_MODEL']).toBe('deepseek-flash');
    expect(env['CLAUDE_CONFIG_DIR']).toContain('deepseek-profile');
    expect(Object.keys(env).map((key) => key.toLowerCase())).not.toContain('deepseek_api_key');
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(Object.keys(env).filter((key) => key.toLowerCase() === 'anthropic_base_url')).toEqual(['ANTHROPIC_BASE_URL']); // 소문자 중복 키 없음
    expect(env['KEEP_ME']).toBe('yes');
    expect(h.calls[0]!.args).toContain('deepseek-flash');
    await h.driver.close('user-closed');
  });

  it('다른 공급자·구독 자격 증명(CLAUDE_CODE_OAUTH_TOKEN·ANTHROPIC_CUSTOM_HEADERS·AWS_*·접두 변형)은 딥시크 자식에게 주지 않고, 윈도 실행 설정(CLAUDE_CODE_GIT_BASH_PATH)은 남긴다', async () => {
    const dir = await profileDir();
    const leaky = {
      Path: 'C:\\Windows', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret', claude_code_oauth_token_extra: 'x', ANTHROPIC_CUSTOM_HEADERS: 'X-Secret: 1', ANTHROPIC_FOUNDRY_API_KEY: 'f', ANTHROPIC_BEDROCK_BASE_URL: 'b',
      CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'opus', AWS_BEARER_TOKEN_BEDROCK: 'aws', aws_secret_access_key: 'aws2', GOOGLE_APPLICATION_CREDENTIALS: 'C:\\g.json',
      VERTEX_REGION: 'us', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', HOME_KEEP: 'ok',
    };
    const h = createHarness({ baseEnv: leaky, prepareLaunch: createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, profileDir: dir }) });
    await startDriver(h, request('deepseek-flash'));
    const env = (h.calls[0]!.options as { env?: Record<string, string> }).env!;
    const names = Object.keys(env).map((key) => key.toLowerCase());
    for (const gone of ['claude_code_oauth_token', 'claude_code_oauth_token_extra', 'anthropic_custom_headers', 'anthropic_foundry_api_key', 'anthropic_bedrock_base_url', 'claude_code_use_bedrock', 'claude_code_subagent_model',
      'aws_bearer_token_bedrock', 'aws_secret_access_key', 'google_application_credentials', 'vertex_region']) expect(names, gone).not.toContain(gone);
    expect(env['CLAUDE_CODE_GIT_BASH_PATH']).toBe('C:\\Git\\bin\\bash.exe');
    expect(env['HOME_KEEP']).toBe('ok');
    expect(JSON.stringify(env)).not.toContain('oauth-secret');
    await h.driver.close('user-closed');
  });

  it('인자: 모델은 공급자에 맞게 고쳐 --model에 쓰고, 금지 인자(--setting-sources 등)는 추가하지 않는다', async () => {
    const dir = await profileDir();
    const h = createHarness({ prepareLaunch: createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: OFFICIAL_KEY }, profileDir: dir }) });
    await startDriver(h, request('zai-org/glm-5.3-flash')); // Deploy.com 모델인데 공식 키 → 공식 기본 모델로 바뀐다
    const args = h.calls[0]!.args;
    expect(args[args.indexOf('--model') + 1]).toBe('deepseek-flash');
    expect(args).not.toContain('zai-org/glm-5.3-flash');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(args).toContain('--strict-mcp-config');
    await h.driver.close('user-closed');
  });

  it('준비 뒤 프로세스 실행이 실패해도(스폰 오류) 준비한 실행 환경을 정리한다', async () => {
    const dispose = vi.fn(async () => undefined);
    const h = createHarness({ prepareLaunch: async () => ({ env: {}, dispose }), spawn: (() => { throw new Error('spawn 실패'); }) as never });
    await expect(h.driver.start(request(null))).rejects.toBeInstanceOf(Error);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it('준비를 하지 않는 일반 claude 드라이버의 환경은 그대로다(기존 동작 불변)', async () => {
    const h = createHarness({ baseEnv });
    await startDriver(h);
    const env = (h.calls[0]!.options as { env?: Record<string, string> }).env!;
    expect(env['ANTHROPIC_API_KEY']).toBe('user-own-claude-key');
    expect(env['DEEPSEEK_API_KEY']).toBe(OFFICIAL_KEY); // 일반 claude 경로는 건드리지 않는다
    await h.driver.close('user-closed');
  });

  it('준비 실패(키 없음): 프로세스를 띄우지 않고 한국어 오류로 시작이 실패한다', async () => {
    const dir = await profileDir();
    const h = createHarness({ baseEnv, prepareLaunch: createDeepSeekPrepareLaunch({ env: {}, profileDir: dir }) });
    await expect(h.driver.start(request(null))).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED', message: DEEPSEEK_KEY_MISSING });
    expect(h.calls).toHaveLength(0);
  });

  it('정리(dispose): close()·프로세스 종료·버전 불일치·시작 도중 닫힘 어느 경우에도 정확히 한 번 부른다', async () => {
    const make = () => {
      const dispose = vi.fn(async () => undefined);
      return { dispose, prepareLaunch: async () => ({ env: { ANTHROPIC_MODEL: 'x' }, dispose }) };
    };
    const closed = make();
    const a = createHarness({ prepareLaunch: closed.prepareLaunch });
    await startDriver(a);
    await a.driver.close('user-closed');
    await a.driver.close('user-closed');
    expect(closed.dispose).toHaveBeenCalledTimes(1);

    const crashed = make();
    const b = createHarness({ prepareLaunch: crashed.prepareLaunch });
    await startDriver(b);
    b.child.exit(1);
    await vi.waitFor(() => expect(crashed.dispose).toHaveBeenCalledTimes(1));

    const badVersion = make();
    const c = createHarness({ prepareLaunch: badVersion.prepareLaunch, probeVersion: async () => '0.0.1' });
    await expect(c.driver.start(request(null))).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED' });
    expect(badVersion.dispose).toHaveBeenCalledTimes(1);
    expect(c.calls).toHaveLength(0);

    const during = make();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const d = createHarness({ prepareLaunch: async (req) => { await gate; return during.prepareLaunch(); } });
    const starting = d.driver.start(request(null));
    starting.catch(() => undefined);
    await d.driver.close('user-closed'); // 준비하는 사이에 닫힘
    release();
    await expect(starting).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(during.dispose).toHaveBeenCalledTimes(1);
    expect(d.calls).toHaveLength(0);
  });

  it('dispose가 던져도 닫기는 끝나고 던지지 않는다', async () => {
    const h = createHarness({ prepareLaunch: async () => ({ env: {}, dispose: async () => { throw new Error('브리지 닫기 실패'); } }) });
    await startDriver(h);
    await expect(h.driver.close('user-closed')).resolves.toBeUndefined();
  });
});

describe('DeepSeek 채널과 현행 계약 버전', () => {
  const read = (name: string) => readFileSync(path.resolve(__dirname, '../../../contracts', name));

  it('버전과 5번째 AI 식별자·모델·효과 목록이 있고, CliId·AiId와 맵이 deepseek를 포함한다(TASK-139, 호환 별칭 유지 · TASK-156 이후 grok까지 6종, 버전 1.6.0 · 2.15.0)', () => {
    expect(CLI_ADAPTER_CONTRACT_VERSION).toBe('1.6.0');
    expect(HUB_EVENTS_CONTRACT_VERSION).toBe('1.6.0');
    expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
    expect([...ANY_CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect(Object.keys(HIGH_COST_RULES).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(Object.keys(SUPPORTED_EFFORTS).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(Object.keys(PROTOCOL_ENGINE_BY_CLI).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(PROTOCOL_ENGINE_BY_CLI.deepseek).toBe('claude-stream-json');
    expect(HIGH_COST_RULES.deepseek).toBe(DEEPSEEK_HIGH_COST_RULE);
    expect(SUPPORTED_EFFORTS.deepseek).toBe(DEEPSEEK_EFFORTS);
    expect([...DEEPSEEK_MODELS]).toEqual(['deepseek-ai/deepseek-v4.1-flash-1214', 'zai-org/glm-5.3-flash', 'deepseek-flash', 'deepseek-v4-pro']);
    expect(DEEPSEEK_EFFORTS).toEqual(SUPPORTED_EFFORTS.claude); // 같은 드라이버가 같은 추론 수준 이름을 받는다
    expect(DEEPSEEK_HIGH_COST_RULE).toEqual({ effortAtOrAbove: 'max', modelNameIncludes: [] });
    expect(isDeepSeekCli('deepseek')).toBe(true);
    expect(isDeepSeekCli('claude')).toBe(false);
    expect(DEEPSEEK_CLI_ID).toBe('deepseek');
    expect(DEEPSEEK_AI_ID).toBe('deepseek');
  });

  it('세 계약 파일 모두 UTF-8 무 BOM · LF(CR 0)이고 머리 주석이 새 버전을 적는다', () => {
    for (const [name, header] of [['cli-adapter.ts', /버전: 1\.6\.0/], ['ipc-channels.ts', /버전: 3\.26\.0\b/], ['hub-events.ts', /버전: 1\.6\.0/], ['preview-viewer.ts', /버전: 1\.3\.0/]] as const) {
      const bytes = read(name);
      expect(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, `${name} BOM`).toBe(false);
      expect(bytes.includes(0x0d), `${name} CR`).toBe(false);
      expect(bytes.toString('utf8')).toMatch(header);
    }
  });

  it('설정 스키마: 개인 요금제의 deepseek는 선택이고 pay-as-you-go·disabled만 받는다(기존 4-AI 저장 파일은 그대로 통과)', () => {
    const plans = { claude: 'pro', codex: 'plus', gemini: 'pro' } as const;
    expect(PERSONAL_PLANS_SCHEMA.safeParse(plans).success).toBe(true);
    expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...plans, deepseek: 'pay-as-you-go' }).success).toBe(true);
    expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...plans, deepseek: 'disabled' }).success).toBe(true);
    expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...plans, deepseek: 'pro' }).success).toBe(false);
    expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...plans, deepseek: 'pay-as-you-go', extra: 1 }).success).toBe(false);
  });
});

describe('드라이버 팩토리(deepseek)', () => {
  const adapter = { executableName: 'claude.exe', probeVersion: async () => ({ version: '2.1.332 (Claude Code)', exitCode: 0 }) };
  const make = (over: { claude?: string | null; env?: Record<string, string | undefined>; noProfile?: boolean } = {}) => createProtocolDriverFactory({
    adapters: new Map([['claude', adapter]]) as never,
    resolveExecutable: (name) => (name === 'claude.exe' ? (over.claude === undefined ? 'C:\\tools\\claude.exe' : over.claude) : null),
    env: over.env ?? { DEEPSEEK_API_KEY: OFFICIAL_KEY }, homeDir: 'C:\\home', platform: 'win32',
    ...(over.noProfile === true ? {} : { deepseekProfileDir: 'C:\\data\\deepseek-profile' }),
  });

  it('키와 claude가 있으면 claude 엔진 드라이버를 돌려준다(딥시크는 같은 드라이버 위에서 돈다)', () => {
    const driver = make()('deepseek');
    expect(driver.engine).toBe('claude-stream-json');
    expect(driver.cli).toBe('claude');
  });

  it('claude 실행 파일이 없으면 한국어 안내, 키가 없으면 한국어 안내(드라이버를 만들지 않는다)', () => {
    expect(() => make({ claude: null })('deepseek')).toThrow(DEEPSEEK_CLAUDE_MISSING);
    expect(() => make({ env: {} })('deepseek')).toThrow(DEEPSEEK_KEY_MISSING);
    expect(() => make({ noProfile: true })('deepseek')).toThrow(/프로필 위치/);
  });

  it('다른 AI(claude 등)의 자식 환경에는 딥시크 키가 없다(대소문자 무시). 다른 값은 그대로', () => {
    const env = { DEEPSEEK_API_KEY: OFFICIAL_KEY, deepseek_api_key: OFFICIAL_KEY, Path: 'C:\\Windows', KEEP: '1' };
    const driver = make({ env })('claude') as unknown as { launchSpec: (r: ReturnType<typeof startRequest>) => { env: Record<string, string> } };
    const launched = driver.launchSpec(startRequest()).env;
    expect(Object.keys(launched).map((key) => key.toLowerCase())).not.toContain('deepseek_api_key');
    expect(launched['KEEP']).toBe('1');
  });

  it('기존 4-AI 생성은 그대로다(claude는 claude 실행 파일 없으면 기존 오류)', () => {
    expect(() => make({ claude: null })('claude')).toThrow(/claude 실행 파일을 찾을 수 없습니다/);
    expect(make()('claude').cli).toBe('claude');
  });
});

describe('DeepSeek 무활동 워치독 · contextUsed 단일 호출 기준 (TASK-377)', () => {
  it('inactivityMs 초과 시 턴을 취소하고 turn.error를 발행하며 활동 중에는 취소하지 않는다', async () => {
    const h = createHarness({
      prepareLaunch: async () => ({ env: { ANTHROPIC_MODEL: 'deepseek-flash' }, model: 'deepseek-flash', dispose: async () => undefined }),
      timeouts: { handshakeMs: 300, controlMs: 200, closeGraceMs: 40, killWaitMs: 40, inactivityMs: 80 },
    });
    await startDriver(h, request('deepseek-flash'));
    const sent = await h.driver.sendTurn([{ type: 'text', text: '시작' }], 'user');
    expect(sent.accepted).toBe(true);

    // 활동(stream_event)이 주기적으로 오면 80ms가 넘어도 취소되지 않는다
    await new Promise((resolve) => setTimeout(resolve, 45));
    h.child.emitLine({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '진행' } } });
    await new Promise((resolve) => setTimeout(resolve, 45));
    expect(h.events.filter((event) => event.type === 'turn.error')).toHaveLength(0);

    // 무활동으로 80ms 이상 지나면 자동 취소
    await vi.waitFor(() => {
      expect(h.events.some((event) => event.type === 'turn.error' && event.message.includes('3분 동안 활동하지 않아'))).toBe(true);
    }, { timeout: 500 });
    await h.driver.close('user-closed');
  });

  it('승인 대기(can_use_tool) 중에는 무활동 워치독으로 취소하지 않고 결정 후 다시 타이머를 가동한다', async () => {
    const h = createHarness({
      prepareLaunch: async () => ({ env: { ANTHROPIC_MODEL: 'deepseek-flash' }, model: 'deepseek-flash', dispose: async () => undefined }),
      timeouts: { handshakeMs: 300, controlMs: 200, closeGraceMs: 40, killWaitMs: 40, inactivityMs: 70 },
    });
    await startDriver(h, request('deepseek-flash'));
    await h.driver.sendTurn([{ type: 'text', text: '승인 대기 테스트' }], 'user');
    h.child.emitLine({
      type: 'control_request',
      request_id: 'approval-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tool-1', input: { command: 'echo hi' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 130));
    expect(h.events.filter((event) => event.type === 'turn.error')).toHaveLength(0);

    // 승인 후 다시 무활동이 이어지면 워치독 발동
    await expect(h.driver.decideApproval('approval-1', 'allow-once', 'user-click')).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(h.events.some((event) => event.type === 'turn.error' && event.message.includes('3분 동안 활동하지 않아'))).toBe(true);
    }, { timeout: 500 });
    await h.driver.close('user-closed');
  });

  it('message_start(input_tokens: 0) → message_delta(input_tokens: 42000) → result(누적 500000) 시 contextUsed는 42000이다', async () => {
    const h = createHarness({
      prepareLaunch: async () => ({ env: { ANTHROPIC_MODEL: 'deepseek-flash' }, model: 'deepseek-flash', dispose: async () => undefined }),
    });
    await startDriver(h, request('deepseek-flash'));
    await h.driver.sendTurn([{ type: 'text', text: '토큰 테스트' }], 'user');
    h.child.emitLine({
      type: 'stream_event',
      event: { type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 0, output_tokens: 0 } } },
    });
    h.child.emitLine({
      type: 'stream_event',
      event: { type: 'message_delta', usage: { input_tokens: 42_000, output_tokens: 300 } },
    });
    h.child.emitLine({
      type: 'result',
      subtype: 'success',
      is_error: false,
      stop_reason: 'end_turn',
      usage: { input_tokens: 500_000, output_tokens: 12_000 },
    });
    const completed = h.events.find((event) => event.type === 'turn.completed');
    expect(completed?.type).toBe('turn.completed');
    if (completed?.type === 'turn.completed') {
      expect(completed.usage?.contextUsed).toBe(42_000);
    }
    await h.driver.close('user-closed');
  });
});
