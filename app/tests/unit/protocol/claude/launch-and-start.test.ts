import { describe, expect, it } from 'vitest';
import {
  DRIVER_CAPABILITIES,
  PROTOCOL_BASE_ARGS,
  PROVIDER_SESSION_ID_PATTERN,
} from '../../../../contracts/protocol-engine';
import { ProtocolDriverError } from '../../../../src/main/protocol/core/errors';
import { CLAUDE_SUPPORTED_VERSIONS, createClaudeStreamJsonDriver } from '../../../../src/main/protocol/drivers/claude-stream-json';
import { CLAUDE_VERSION, FIXTURE_ACCOUNT, controlError, hookStarted } from '../../../fixtures/protocol/claude/wire-samples';
import { APP_SESSION, CWD, controlRequests, createHarness, ofType, startDriver, startRequest, tick, types, waitFor } from './harness';

const RESUME_ID = 'dd8229b6-3ead-4b6a-acc6-ef9ca3ab719e';

function argAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
}

describe('드라이버 식별', () => {
  it('계약의 엔진·능력표·지원 버전을 그대로 쓴다', () => {
    const { driver } = createHarness();
    expect(driver.cli).toBe('claude');
    expect(driver.engine).toBe('claude-stream-json');
    expect(driver.capabilities).toEqual(DRIVER_CAPABILITIES['claude-stream-json']);
    expect(driver.supportedVersions).toBe(CLAUDE_SUPPORTED_VERSIONS);
    expect(driver.supportedVersions).toBe('>=2.1.0 <3.0.0');
  });
});

describe('launchSpec', () => {
  it('계약의 고정 인자를 순서대로 앞에 둔다(--permission-prompt-tool stdio, --permission-mode manual 포함)', () => {
    const { driver } = createHarness();
    const spec = driver.launchSpec(startRequest());
    const base = PROTOCOL_BASE_ARGS['claude-stream-json'];
    expect(spec.args.slice(0, base.length)).toEqual([...base]);
    expect(argAfter(spec.args, '--permission-prompt-tool')).toBe('stdio');
    expect(argAfter(spec.args, '--permission-mode')).toBe('manual');
    expect(argAfter(spec.args, '--permission-prompts')).toBe('host');
    expect(argAfter(spec.args, '--input-format')).toBe('stream-json');
    expect(argAfter(spec.args, '--output-format')).toBe('stream-json');
  });

  it('새 대화는 앱이 만든 UUID를 --session-id로 넘기고 --resume은 쓰지 않는다', () => {
    const { driver } = createHarness();
    const spec = driver.launchSpec(startRequest());
    const id = argAfter(spec.args, '--session-id');
    expect(id).toMatch(PROVIDER_SESSION_ID_PATTERN);
    expect(spec.args).not.toContain('--resume');
  });

  it('기본 UUID 생성기는 버전 4 UUID를 만든다', () => {
    const driver = createClaudeStreamJsonDriver({ command: 'C:\\tools\\claude.exe', probeVersion: async () => CLAUDE_VERSION, baseEnv: {}, platform: 'win32' });
    const id = argAfter(driver.launchSpec(startRequest()).args, '--session-id') ?? '';
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('이어받기는 --resume <id>를 넘기고 --session-id는 쓰지 않는다', () => {
    const { driver } = createHarness();
    const spec = driver.launchSpec(startRequest({ resume: RESUME_ID }));
    expect(argAfter(spec.args, '--resume')).toBe(RESUME_ID);
    expect(spec.args).not.toContain('--session-id');
  });

  it('모델과 추론 수준을 --model, --effort로 옮긴다', () => {
    const { driver } = createHarness();
    const spec = driver.launchSpec(startRequest({ selection: { model: 'sonnet', effort: 'Extra High' } }));
    expect(argAfter(spec.args, '--model')).toBe('sonnet');
    expect(argAfter(spec.args, '--effort')).toBe('xhigh');
    const modelOnly = driver.launchSpec(startRequest({ selection: { model: 'haiku', effort: null } }));
    expect(argAfter(modelOnly.args, '--model')).toBe('haiku');
    expect(modelOnly.args).not.toContain('--effort');
    expect(driver.launchSpec(startRequest()).args).not.toContain('--model');
  });

  it('실행 파일·작업 폴더·파이프 규격과 buildChildEnv 환경을 담는다', () => {
    const { driver } = createHarness();
    const spec = driver.launchSpec(startRequest());
    expect(spec.engine).toBe('claude-stream-json');
    expect(spec.command).toBe('C:\\tools\\claude.exe');
    expect(spec.cwd).toBe(CWD);
    expect(spec.stdio).toBe('pipe');
    expect(spec.env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(spec.env['LANG']).toBe('ko_KR.UTF-8');
    expect(spec.env['Path']).toBe('C:\\Windows');
  });

  it('권한을 우회하는 인자는 어떤 경우에도 들어가지 않는다', () => {
    const { driver } = createHarness();
    const args = driver.launchSpec(startRequest({ selection: { model: 'sonnet', effort: 'max' }, resume: RESUME_ID })).args.join(' ');
    expect(args).not.toMatch(/dangerously|bypassPermissions|--settings|--add-dir|--safe-mode/i);
  });

  it('프로세스를 띄우지 않는다(부작용 없음)', () => {
    const h = createHarness();
    h.driver.launchSpec(startRequest());
    expect(h.calls).toEqual([]);
  });

  it.each([
    ['모델 이름에 인자 주입', { selection: { model: '--dangerously-skip-permissions', effort: null } }],
    ['모델 이름에 공백', { selection: { model: 'sonnet --yolo', effort: null } }],
    ['모르는 추론 수준', { selection: { model: 'sonnet', effort: 'ludicrous' } }],
    ['UUID가 아닌 재개 ID', { resume: '../../etc/passwd' }],
    ['상대 경로 작업 폴더', { cwd: 'relative\\path' }],
    ['빈 세션 ID', { sessionId: '' }],
  ])('잘못된 입력을 거부한다: %s', (_label, overrides) => {
    const { driver } = createHarness();
    expect(() => driver.launchSpec(startRequest(overrides))).toThrow(ProtocolDriverError);
  });
});

describe('start()', () => {
  it('launchSpec대로 프로세스를 띄우고 initialize 제어 요청을 보낸 뒤 session.bound를 낸다', async () => {
    const h = createHarness();
    const result = await startDriver(h);

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toBe('C:\\tools\\claude.exe');
    expect(h.calls[0]?.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    const sessionArg = argAfter(h.calls[0]?.args ?? [], '--session-id');
    expect(sessionArg).toMatch(PROVIDER_SESSION_ID_PATTERN);

    const init = controlRequests(h.child, 'initialize');
    expect(init).toHaveLength(1);
    expect(init[0]).toEqual({ type: 'control_request', request_id: init[0]?.request_id, request: { subtype: 'initialize', hooks: null } });

    expect(result).toEqual({ providerSessionId: sessionArg, resumed: false, model: null, effort: null });
    expect(h.events).toHaveLength(2);
    expect(h.events[0]).toEqual({
      type: 'session.bound',
      sessionId: APP_SESSION,
      seq: 1,
      at: '2026-12-14T04:00:00.000Z',
      cli: 'claude',
      engine: 'claude-stream-json',
      providerSessionId: sessionArg,
      cliVersion: CLAUDE_VERSION,
      model: null,
      effort: null,
      permissionMode: 'ask',
      resumed: false,
    });
    expect(h.events[1]).toMatchObject({
      type: 'commands.updated',
      sessionId: APP_SESSION,
      seq: 2,
      commands: [{ name: 'help', description: 'Show help' }],
    });
  });

  it('이어받기는 resumed: true와 넘겨받은 대화 ID로 묶는다', async () => {
    const h = createHarness();
    const result = await startDriver(h, startRequest({ resume: RESUME_ID, selection: { model: 'sonnet', effort: 'high' } }));
    expect(argAfter(h.calls[0]?.args ?? [], '--resume')).toBe(RESUME_ID);
    expect(result).toEqual({ providerSessionId: RESUME_ID, resumed: true, model: 'sonnet', effort: 'high' });
    expect(ofType(h.events, 'session.bound')[0]).toMatchObject({ providerSessionId: RESUME_ID, resumed: true, model: 'sonnet', effort: 'high' });
  });

  it('ask가 아닌 권한 모드는 initialize 뒤 set_permission_mode로 맞춘다', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ permissionMode: 'plan' }));
    const requests = controlRequests(h.child);
    expect(requests.map((r) => r.request.subtype)).toEqual(['initialize', 'set_permission_mode']);
    expect(requests[1]?.request).toEqual({ subtype: 'set_permission_mode', mode: 'plan' });
    expect(ofType(h.events, 'session.bound')[0]?.permissionMode).toBe('plan');
  });

  it('권한 모드 변경이 실패하면 ask로 두고 경고 알림을 낸다', async () => {
    const h = createHarness();
    const started = h.driver.start(startRequest({ permissionMode: 'accept-edits' }));
    await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize');
    const init = controlRequests(h.child, 'initialize')[0];
    h.child.emitLine({ type: 'control_response', response: { subtype: 'success', request_id: init?.request_id, response: { claude_code_version: CLAUDE_VERSION } } });
    await waitFor(() => controlRequests(h.child, 'set_permission_mode').length === 1, 'set_permission_mode');
    h.child.emitLine(controlError(controlRequests(h.child, 'set_permission_mode')[0]?.request_id ?? '', 'Unsupported mode'));
    await started;
    expect(ofType(h.events, 'session.bound')[0]?.permissionMode).toBe('ask');
    expect(ofType(h.events, 'session.notice')).toHaveLength(1);
    expect(ofType(h.events, 'session.notice')[0]?.level).toBe('warning');
  });

  it('initialize 응답의 계정 정보는 결과·이벤트·로그 어디에도 나오지 않는다', async () => {
    const h = createHarness();
    const result = await startDriver(h);
    const everything = JSON.stringify({ result, events: h.events, logs: h.logs });
    expect(everything).not.toContain(FIXTURE_ACCOUNT.email);
    expect(everything).not.toContain(FIXTURE_ACCOUNT.organization);
    expect(everything).not.toContain(FIXTURE_ACCOUNT.organizationUuid);
    expect(everything).not.toContain('subscriptionType');
  });

  it('첫 입력 전의 훅 메시지는 이벤트로 내보내지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine(hookStarted());
    await tick();
    expect(types(h.events)).toEqual(['session.bound', 'commands.updated']);
  });

  it('start()는 launchSpec()이 보여 준 것과 같은 새 대화 ID로 띄운다', async () => {
    const h = createHarness();
    const audited = h.driver.launchSpec(startRequest());
    const result = await startDriver(h);
    expect(h.calls[0]?.args).toEqual(audited.args);
    expect(result.providerSessionId).toBe(argAfter(audited.args, '--session-id'));
  });

  it('버전을 확인하는 사이에 닫히면 프로세스를 띄우지 않는다', async () => {
    let release: (value: string) => void = () => undefined;
    const h = createHarness({ probeVersion: () => new Promise<string>((resolve) => (release = resolve)) });
    const started = h.driver.start(startRequest());
    const assertion = expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    await h.driver.close('user-closed');
    release('2.1.332');
    await assertion;
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'exited' });
  });

  it('두 번 시작하면 ALREADY_STARTED로 거부한다', async () => {
    const h = createHarness();
    await startDriver(h);
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'ALREADY_STARTED' });
    expect(h.calls).toHaveLength(1);
  });
});

describe('버전 가드(G-17)', () => {
  it.each([
    ['범위 밖 버전', '3.0.1'],
    ['낮은 버전', '2.0.9'],
    ['알 수 없는 버전', null],
  ])('%s이면 CLI를 띄우지 않고 turn.error(protocol, G-17)를 낸다', async (_label, version) => {
    const h = createHarness({ probeVersion: async () => version });
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ name: 'ProtocolDriverError', code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });
    expect(h.calls).toEqual([]);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ type: 'turn.error', turnId: null, code: 'protocol', retryable: false, gateRule: 'G-17', seq: 1 });
  });

  it('버전 조회가 예외로 끝나도 띄우지 않는다', async () => {
    const h = createHarness({
      probeVersion: async () => {
        throw new Error('spawn ENOENT');
      },
    });
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED' });
    expect(h.calls).toEqual([]);
  });

  it('막힌 뒤에는 입력을 받지 않는다', async () => {
    const h = createHarness({ probeVersion: async () => '9.9.9' });
    await expect(h.driver.start(startRequest())).rejects.toBeInstanceOf(ProtocolDriverError);
    await expect(h.driver.sendTurn([{ type: 'text', text: 'hi' }], 'user')).resolves.toEqual({ accepted: false, reason: 'not-started' });
  });
});

describe('핸드셰이크 실패(G-17)', () => {
  it('initialize 응답 전에 프로세스가 끝나면 HANDSHAKE_FAILED와 turn.error(protocol)·session.exited(crash)를 낸다', async () => {
    const h = createHarness();
    const started = h.driver.start(startRequest({ resume: RESUME_ID }));
    const assertion = expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED', gateRule: 'G-17' });
    await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize');
    h.child.stderr.emit('data', Buffer.from(`No conversation found with session ID: ${RESUME_ID}\n`));
    h.child.exit(1);
    await assertion;
    expect(types(h.events)).toEqual(['turn.error', 'session.exited']);
    expect(h.events[0]).toMatchObject({ type: 'turn.error', turnId: null, code: 'protocol', gateRule: 'G-17' });
    expect(h.events[1]).toMatchObject({ type: 'session.exited', reason: 'crash', exitCode: 1 });
    expect(ofType(h.events, 'session.bound')).toEqual([]);
  });

  it('initialize 응답이 제한 시간 안에 오지 않으면 프로세스를 정리하고 거부한다', async () => {
    const h = createHarness({ timeouts: { handshakeMs: 30, controlMs: 30, closeGraceMs: 20, killWaitMs: 20 } });
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(h.child.stdin.ended).toBe(true);
    await waitFor(() => h.killed.length === 1, '프로세스 트리 종료');
    expect(h.killed).toEqual([4242]);
    expect(ofType(h.events, 'turn.error')[0]).toMatchObject({ code: 'protocol', gateRule: 'G-17' });
  });

  it('initialize가 오류 응답이면 거부한다', async () => {
    const h = createHarness();
    const started = h.driver.start(startRequest());
    const assertion = expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    await waitFor(() => controlRequests(h.child, 'initialize').length === 1, 'initialize');
    h.child.emitLine(controlError(controlRequests(h.child, 'initialize')[0]?.request_id ?? '', 'bad request'));
    await assertion;
    h.child.exit(0);
  });

  it('실행 파일이 없으면(ENOENT) 거부한다', async () => {
    const h = createHarness({
      spawn: () => {
        const error = new Error('spawn ENOENT') as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      },
    });
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(types(h.events)).toEqual(['turn.error', 'session.exited']);
  });
});
