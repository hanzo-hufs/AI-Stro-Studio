import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupApiKeyProvider, SetupDiagnoseResult } from '../../contracts/ipc-channels';
import type { NormalizedChatEvent, ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { registerIpcHandlers } from '../../src/main/ipc/guard';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { classifyRemoteInvokeChannel, isRemoteEventAllowed } from '../../src/main/remote-host/rpc-policy';
import { diagnoseSetup } from '../../src/main/setup/diagnose';
import { createSetupHelperService, parseSetupHelperReply } from '../../src/main/setup/helper-service';
import {
  clearProviderApiKey, detectApiKeys, mergeLiveUserApiEnv, redactSetupApiKeys, setProviderApiKey,
} from '../../src/main/protocol/core/api-token-env';

const secret = 'fixture-private-value-91';
const apiModule = vi.hoisted(() => ({ env: {} as NodeJS.ProcessEnv }));
vi.mock('../../src/main/protocol/core/api-token-env', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/main/protocol/core/api-token-env')>();
  return {
    ...actual,
    setProviderApiKey: vi.fn(actual.setProviderApiKey),
    clearProviderApiKey: vi.fn(actual.clearProviderApiKey),
  };
});

const marker = (action: object) => `<!-- HELPER-ACTION: ${JSON.stringify(action)} -->`;
const loginAction = { kind: 'login-cli', tool: 'codex', label: 'Codex 로그인' };
const deltaEvent = (delta: string) => ({ type: 'text.delta', delta }) as NormalizedChatEvent;
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aistro-setup-helper-test-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  if (existsSync(root)) rmSync(root, { recursive: true });
});

function diagnosis(ids: SetupDiagnoseResult['tools'][number]['id'][] = []): SetupDiagnoseResult {
  return {
    readyForFreeStart: false, checkedAt: '2026-12-29T00:00:00Z',
    apiKeysDetected: { claude: false, codex: false, grok: false, gemini: true },
    tools: ids.map(id => ({ id, installed: true, loggedIn: true, supportsFreePlan: true, version: '1.2.3',
      path: 'C:\\Private\\tool.exe', bundled: false, detail: secret })),
  };
}

function mockDriver() {
  let listener: ((event: NormalizedChatEvent) => void) | undefined;
  const unsubscribe = vi.fn(() => { listener = undefined; });
  const driver = {
    start: vi.fn<ProtocolSessionDriver['start']>().mockResolvedValue({ resumed: false, providerSessionId: null, model: null, effort: null }),
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>().mockResolvedValue({ accepted: true, turnId: 'test' }),
    setPermissionMode: vi.fn<ProtocolSessionDriver['setPermissionMode']>().mockResolvedValue(true),
    onEvent: vi.fn<ProtocolSessionDriver['onEvent']>(next => { listener = next; return unsubscribe; }),
    interrupt: vi.fn<ProtocolSessionDriver['interrupt']>().mockResolvedValue(undefined),
    close: vi.fn<ProtocolSessionDriver['close']>().mockResolvedValue(undefined),
  };
  return { driver, unsubscribe, typeDriver: driver as unknown as ProtocolSessionDriver,
    emit: (event: NormalizedChatEvent) => listener?.(event) };
}

function fixture(state = diagnosis(['codex'])) {
  const mock = mockDriver();
  const deps = {
    diagnose: vi.fn(async () => state),
    createDriver: vi.fn(() => mock.typeDriver),
    helperWorkspaceDir: path.join(root, 'isolated'),
    onChunk: vi.fn(),
    createRedactor: () => (text: string) => redactSetupApiKeys(text, { OPENAI_API_KEY: secret }),
  };
  return { ...mock, deps, helper: createSetupHelperService(deps) };
}

describe('API 키 저장 경계', () => {
  it.each([
    ['claude', 'ANTHROPIC_API_KEY'], ['codex', 'OPENAI_API_KEY'], ['grok', 'XAI_API_KEY'],
    ['deepseek', 'DEEPSEEK_API_KEY'], ['gemini', 'GEMINI_API_KEY'],
  ] as const)('%s 저장과 삭제를 레지스트리와 현재 환경에 동시에 반영한다', (provider, name) => {
    const env: NodeJS.ProcessEnv = {};
    const stored = new Map<string, string>();
    const execFileSync = vi.fn((_file: string, args: readonly string[]) => {
      if (args[0] === 'add') stored.set(name, args[7]!);
      else stored.delete(name);
    });
    const options = { env, platform: 'win32' as const, execFileSync, readUserEnv: (key: string) => stored.get(key) };
    const result = setProviderApiKey(provider, secret, options);
    expect(result).toMatchObject({ provider, ok: true, detected: true });
    expect(env[name]).toBe(secret);
    expect(execFileSync).toHaveBeenCalledWith('reg.exe',
      ['add', 'HKCU\\Environment', '/v', name, '/t', 'REG_SZ', '/d', secret, '/f'],
      expect.objectContaining({ shell: false, windowsHide: true, stdio: 'ignore' }));
    const cleared = clearProviderApiKey(provider, options);
    expect(cleared).toMatchObject({ provider, ok: true, detected: false });
    expect(execFileSync).toHaveBeenLastCalledWith('reg.exe',
      ['delete', 'HKCU\\Environment', '/v', name, '/f'], expect.objectContaining({ shell: false }));
    expect(JSON.stringify([result, cleared, env])).not.toContain(secret);
  });

  it('조작된 입력과 실행 오류가 키를 노출하거나 현재 환경을 변경하지 않는다', () => {
    const execFileSync = vi.fn(() => { throw new Error(secret); });
    const env = { OPENAI_API_KEY: 'previous' };
    const options = { platform: 'win32' as const, env, execFileSync, readUserEnv: () => undefined };
    for (const value of ['', '   ', `${secret}\n`, `${secret}\x00`, 'a'.repeat(513)]) {
      expect(setProviderApiKey('codex', value, options).ok).toBe(false);
    }
    expect(execFileSync).not.toHaveBeenCalled();
    expect(() => setProviderApiKey('__proto__' as SetupApiKeyProvider, secret, options)).toThrow('지원하지 않는');
    const failed = setProviderApiKey('codex', secret, options);
    expect(failed).toMatchObject({ ok: false, detected: true });
    expect(JSON.stringify(failed)).not.toContain(secret);
    expect(env.OPENAI_API_KEY).toBe('previous');
  });

  it('Windows 레지스트리의 Gemini 별칭과 DeepSeek 키는 감지 여부만 제공한다', async () => {
    const loaded = mergeLiveUserApiEnv({}, { platform: 'win32',
      readUserEnv: name => ['GOOGLE_API_KEY', 'DEEPSEEK_API_KEY'].includes(name) ? secret : undefined });
    const detected = detectApiKeys(loaded);
    expect(detected).toMatchObject({ gemini: true, deepseek: true });
    const report = await diagnoseSetup({ env: loaded, locate: async () => null,
      run: async () => ({ exitCode: 1, stdout: '' }), deepseekKeyDetected: () => false });
    expect(report).toMatchObject({ apiKeysDetected: { gemini: true }, deepseek: { keyDetected: true } });
    expect(JSON.stringify([detected, report])).not.toContain(secret);
  });
});

describe('설정 도우미 단일 턴', () => {
  it.each([
    ['Codex 설치', 'install-cli'], ['Codex 로그인', 'login-cli'], ['Gemini API 키', 'api-key'],
    ['모바일 연결', 'open-settings-tab'], ['시작하기', 'open-project-wizard'],
  ])('내장 모드에서 %s 카드를 제안한다', async (message, kind) => {
    const { deps, helper } = fixture();
    const result = await helper.send({ cli: 'builtin', message });
    expect(result).toMatchObject({ ok: true, mode: 'builtin', usedCli: null });
    expect(result.actions).toContainEqual(expect.objectContaining({ kind }));
    expect(deps.diagnose).toHaveBeenCalledOnce();
    expect(deps.createDriver).not.toHaveBeenCalled();
  });

  it('자동 모드에서 로그인한 CLI가 없으면 내장 응답을 반환한다', async () => {
    const { helper, deps } = fixture(diagnosis());
    await expect(helper.send({ message: '시작하기' })).resolves.toMatchObject({ ok: true, mode: 'builtin' });
    expect(deps.createDriver).not.toHaveBeenCalled();
  });

  it('다른 CLI를 쓸 수 없으면 등록된 DeepSeek를 마지막 후보로 선택한다', async () => {
    const { helper, deps, driver } = fixture({ ...diagnosis(), deepseek: { claudeInstalled: true, keyDetected: true } });
    driver.start.mockRejectedValueOnce(new Error('모의 공급자 기동 중단'));
    await expect(helper.send({ cli: 'auto', message: '도움' })).resolves.toMatchObject({ mode: 'builtin', fallbackReason: 'driver' });
    expect(deps.createDriver).toHaveBeenCalledWith('deepseek');
  });

  it('자동 우선순위와 읽기 전용 권한을 적용하고 안전한 행만 스트리밍한다', async () => {
    const { helper, deps, driver, emit, unsubscribe } = fixture(diagnosis(['codex', 'claude', 'agy']));
    const pending = helper.send({ message: `설정 방법 ${secret}`, history: [{ role: 'user', text: secret }], requestId: 'req' });
    await vi.waitFor(() => expect(driver.sendTurn).toHaveBeenCalledOnce());
    expect(deps.createDriver).toHaveBeenCalledWith('agy');
    expect(driver.setPermissionMode).toHaveBeenCalledWith('plan');
    const start = driver.start.mock.calls[0]![0];
    expect(start).toMatchObject({ permissionMode: 'plan', resume: null });
    expect(path.dirname(start.cwd)).toBe(deps.helperWorkspaceDir);
    expect(readdirSync(start.cwd)).toEqual([]);
    const prompt = driver.sendTurn.mock.calls[0]![0][0];
    expect(prompt).toMatchObject({ type: 'text', text: expect.stringContaining('"gemini":true') });
    expect(JSON.stringify(prompt)).not.toContain('Private');
    expect(JSON.stringify(prompt)).not.toContain(secret);
    emit(deltaEvent('설정 안내\n'));
    expect(deps.onChunk).toHaveBeenCalledWith({ requestId: 'req', delta: '설정 안내\n', done: false });
    emit(deltaEvent(secret.slice(0, 9)));
    emit(deltaEvent(secret.slice(9) + '\n' + marker(loginAction).slice(0, 14)));
    emit(deltaEvent(marker(loginAction).slice(14)));
    emit({ type: 'turn.completed' } as NormalizedChatEvent);
    const result = await pending;
    expect(result).toMatchObject({ ok: true, mode: 'ai', usedCli: 'agy', actions: [loginAction] });
    expect(JSON.stringify([result, deps.onChunk.mock.calls])).not.toContain(secret);
    expect(result.reply).not.toContain('HELPER-ACTION');
    expect(deps.onChunk).toHaveBeenLastCalledWith({ requestId: 'req', delta: '', done: true });
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(driver.close).toHaveBeenCalledOnce();
  });

  it('명시 선택을 우선하며 사용할 수 없는 CLI와 기동 실패에서 내장 응답을 반환한다', async () => {
    const { helper, deps, driver } = fixture(diagnosis(['agy', 'codex']));
    const unavailable = await helper.send({ cli: 'claude', message: '로그인' });
    expect(unavailable).toMatchObject({ mode: 'builtin', fallbackReason: 'auth', actions: expect.arrayContaining([
      expect.objectContaining({ kind: 'install-cli', tool: 'claude' }),
    ]) });
    expect(deps.createDriver).not.toHaveBeenCalled();
    driver.start.mockRejectedValueOnce(new Error(secret));
    const failed = await helper.send({ cli: 'codex', message: '로그인' });
    expect(deps.createDriver).toHaveBeenCalledWith('codex');
    expect(failed).toMatchObject({ mode: 'builtin', fallbackReason: 'driver', actions: expect.arrayContaining([loginAction]) });
    expect(JSON.stringify(failed)).not.toContain(secret);
  });

  it('미인증 오류와 권한 협상 실패는 내장 안내로 전환한다', async () => {
    const auth = fixture();
    const pending = auth.helper.send({ message: '도움' });
    await vi.waitFor(() => expect(auth.driver.sendTurn).toHaveBeenCalledOnce());
    auth.emit({ type: 'turn.error', code: 'auth', message: secret } as NormalizedChatEvent);
    await expect(pending).resolves.toMatchObject({ mode: 'builtin', fallbackReason: 'auth' });

    const denied = fixture();
    denied.driver.setPermissionMode.mockResolvedValueOnce(false);
    await expect(denied.helper.send({ message: '도움' })).resolves.toMatchObject({ mode: 'builtin', fallbackReason: 'permission' });
    expect(denied.driver.sendTurn).not.toHaveBeenCalled();
    expect(denied.driver.close).toHaveBeenCalledOnce();
  });

  it('도구가 요청되면 명령을 승인하지 않고 내장 안내로 전환한다', async () => {
    const { helper, driver, emit } = fixture();
    const pending = helper.send({ message: '설정 안내' });
    await vi.waitFor(() => expect(driver.sendTurn).toHaveBeenCalledOnce());
    emit({ type: 'tool.started' } as NormalizedChatEvent);
    await expect(pending).resolves.toMatchObject({ mode: 'builtin', fallbackReason: 'permission' });
    expect(driver.interrupt).toHaveBeenCalledOnce();
  });

  it('중단 요청은 진행 중 드라이버를 닫고 늦게 도착한 청크를 버린다', async () => {
    const { helper, driver, deps, emit } = fixture();
    const pending = helper.send({ message: '설정 안내' });
    await vi.waitFor(() => expect(driver.sendTurn).toHaveBeenCalledOnce());
    await expect(helper.send({ message: '중복 요청' })).resolves.toMatchObject({ ok: false });
    expect(helper.abort()).toEqual({ aborted: true });
    emit(deltaEvent('늦은 청크\n'));
    await expect(pending).resolves.toMatchObject({ ok: false, reply: '' });
    expect(driver.interrupt).toHaveBeenCalledOnce();
    expect(driver.close).toHaveBeenCalledOnce();
    expect(deps.onChunk.mock.calls).toEqual([[expect.objectContaining({ done: true, delta: '' })]]);
    expect(helper.abort()).toEqual({ aborted: false });
  });

  it('90초 안에 완료되지 않으면 프로세스를 중단하고 복구 카드를 반환한다', async () => {
    vi.useFakeTimers();
    try {
      const { deps, driver } = fixture();
      const helper = createSetupHelperService(deps);
      const pending = helper.send({ message: '설정 안내' });
      await vi.advanceTimersByTimeAsync(89_999);
      expect(driver.interrupt).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ mode: 'builtin', fallbackReason: 'timeout',
        actions: expect.arrayContaining([loginAction]) });
      expect(driver.interrupt).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('코드 펜스, 미허용 작업, 잘못된 JSON, 미허용 대상과 6개 초과 액션을 무시한다', () => {
    const parsed = parseSetupHelperReply([
      '앞 내용', '~~~json', marker(loginAction), '~~~', marker({ ...loginAction, tool: 'git' }),
      marker({ ...loginAction, command: 'anything' }), marker({ kind: 'open-settings-tab', tab: 'unknown', label: '설정' }),
      marker({ kind: 'shell', label: '명령' }), '<!-- HELPER-ACTION: broken -->',
      ...Array.from({ length: 8 }, (_, index) => marker({ ...loginAction, label: `로그인 ${index}` })), '뒤 내용',
    ].join('\n'));
    expect(parsed.actions).toHaveLength(6);
    expect(parsed.actions[0]).toEqual({ ...loginAction, label: '로그인 0' });
    expect(parsed.reply).toContain('뒤 내용');
    expect(parsed.reply).not.toContain('HELPER-ACTION');
  });
});

describe('로컬 호출 및 원격 분류', () => {
  it('요청 길이, 공급자, 알 수 없는 속성을 엄격히 검증한다', () => {
    const send = INVOKE_SCHEMAS['setup:helper-send'];
    expect(send.safeParse({ message: 'x'.repeat(8_001) }).success).toBe(false);
    expect(send.safeParse({ message: '질문', history: Array(21).fill({ role: 'user', text: '질문' }) }).success).toBe(false);
    expect(send.safeParse({ message: '질문', history: [{ role: 'user', text: '질문', extra: true }] }).success).toBe(false);
    expect(INVOKE_SCHEMAS['setup:api-key-set'].safeParse({ provider: 'copilot', value: secret }).success).toBe(false);
    expect(INVOKE_SCHEMAS['setup:helper-abort'].safeParse({ extra: true }).success).toBe(false);
    for (const channel of ['setup:api-key-set', 'setup:api-key-clear', 'setup:helper-send', 'setup:helper-abort']) {
      expect(classifyRemoteInvokeChannel(channel, {})).toBe('LOCAL_ONLY');
    }
    expect(isRemoteEventAllowed('setup:helper-chunk')).toBe(false);
  });

  it('가드를 통과한 4개 채널이 실제 앱 서비스에서 처리되고 완료 이벤트를 발행한다', async () => {
    const actual = await vi.importActual<typeof import('../../src/main/protocol/core/api-token-env')>('../../src/main/protocol/core/api-token-env');
    vi.mocked(setProviderApiKey).mockImplementationOnce((provider, value) => actual.setProviderApiKey(provider, value, { env: apiModule.env, platform: 'linux' }));
    vi.mocked(clearProviderApiKey).mockImplementationOnce(provider => actual.clearProviderApiKey(provider, { env: apiModule.env, platform: 'linux' }));
    const push = vi.fn<PushFn>();
    const services = await createAppServices({
      userDataDir: root, resourcesPath: root, push, updater: { disabled: true },
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    try {
      const handles = new Map<string, (event: unknown, request: unknown) => unknown>();
      const rejected = vi.fn();
      registerIpcHandlers({ handle: (channel, listener) => { handles.set(channel, listener); }, on: () => undefined },
        { isTrusted: event => event === 'trusted', handlers: services.handlers, onRejected: rejected });
      const invoke = (channel: string, request: unknown, sender = 'trusted') => handles.get(channel)!(sender, request);
      await expect(invoke('setup:api-key-set', { provider: 'codex', value: secret }, 'foreign')).rejects.toThrow('발신자');
      await expect(invoke('setup:api-key-set', { provider: 'codex', value: secret + '\n' })).rejects.toThrow('요청 형식');
      expect(JSON.stringify(rejected.mock.calls)).not.toContain(secret);
      await expect(invoke('setup:api-key-set', { provider: 'codex', value: secret })).resolves.toMatchObject({ ok: true, detected: true });
      await expect(invoke('setup:api-key-clear', { provider: 'codex' })).resolves.toMatchObject({ ok: true, detected: false });
      await expect(invoke('setup:helper-send', { message: '모바일 연결', cli: 'builtin', requestId: 'local' }))
        .resolves.toMatchObject({ ok: true, mode: 'builtin', actions: [expect.objectContaining({ tab: 'remote-host' })] });
      expect(push).toHaveBeenCalledWith('setup:helper-chunk', { requestId: 'local', delta: '', done: true });
      await expect(invoke('setup:helper-abort', {})).resolves.toEqual({ aborted: false });
    } finally {
      await services.dispose();
    }
  }, 30_000);
});
