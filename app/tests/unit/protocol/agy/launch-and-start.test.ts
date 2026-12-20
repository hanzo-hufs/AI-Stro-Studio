import { describe, expect, it } from 'vitest';
import { DRIVER_CAPABILITIES, type ChatPermissionMode } from '../../../../contracts/protocol-engine';
import { ProtocolDriverError } from '../../../../src/main/protocol/core/errors';
import { AGY_SUPPORTED_VERSIONS } from '../../../../src/main/protocol/drivers/agy-acp';
import { AGY_CWD, SESSION_B, initializeResult, rpcError } from '../../../fixtures/protocol/agy/wire-samples';
import {
  answer,
  answerError,
  createAgyHarness,
  methodsSent,
  ofType,
  params,
  requests,
  startAgy,
  startRequest,
  types,
  waitFor,
} from './harness';

describe('agy-acp 실행 규격', () => {
  it('엔진 식별과 능력표는 C-07 값을 그대로 쓴다', () => {
    const { driver } = createAgyHarness();
    expect(driver.cli).toBe('agy');
    expect(driver.engine).toBe('agy-acp');
    expect(driver.capabilities).toBe(DRIVER_CAPABILITIES['agy-acp']);
    expect(driver.supportedVersions).toBe(AGY_SUPPORTED_VERSIONS);
    expect(AGY_SUPPORTED_VERSIONS).toBe('>=1.5.0 <2.0.0');
  });

  it('인자는 `acp`뿐이다(모델·이어받기·권한 모드는 실행 중 요청으로 정한다)', () => {
    const { driver } = createAgyHarness();
    const spec = driver.launchSpec(
      startRequest({ resume: SESSION_B, selection: { model: 'gemini-4-hydrogen', effort: 'low' }, permissionMode: 'plan' }),
    );
    expect(spec).toMatchObject({ engine: 'agy-acp', command: 'C:\\tools\\agy.exe', args: ['acp'], cwd: AGY_CWD, stdio: 'pipe' });
    expect(spec.env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(spec.env['Path']).toContain('C:\\Windows');
  });

  it('잘못된 시작 요청은 INVALID_INPUT으로 거부한다', () => {
    const { driver } = createAgyHarness();
    const bad = [
      startRequest({ sessionId: ' ' }),
      startRequest({ cwd: 'relative\\dir' }),
      startRequest({ permissionMode: 'auto' as unknown as ChatPermissionMode }),
      startRequest({ resume: 'not-a-uuid' }),
      startRequest({ selection: { model: 'bad model; rm -rf', effort: null } }),
      startRequest({ selection: { model: 'gemini-4-hydrogen', effort: 'ultra' } }),
    ];
    for (const request of bad) {
      expect(() => driver.launchSpec(request), JSON.stringify(request)).toThrowError(ProtocolDriverError);
    }
  });
});

describe('agy-acp 시작(새 대화는 session/new를 미룬다, DEC-38)', () => {
  it('initialize만 하고 session/new는 부르지 않는다', async () => {
    const h = createAgyHarness();
    const result = await startAgy(h);
    expect(result).toEqual({ providerSessionId: null, resumed: false, model: null, effort: null });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.args).toEqual(['acp']);
    expect(methodsSent(h.child)).toEqual(['initialize']);
    const init = requests(h.child, 'initialize')[0];
    expect(init?.['jsonrpc']).toBe('2.0');
    expect(params(init)).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'ai-stro' },
    });
  });

  it('session.bound(providerSessionId: null)를 내고, ask 모드 투명 안내를 한 번 낸다(DEC-42 Q1=A)', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    expect(types(h.events)).toEqual(['session.bound', 'session.notice']);
    const [bound] = ofType(h.events, 'session.bound');
    expect(bound).toMatchObject({
      cli: 'agy',
      engine: 'agy-acp',
      providerSessionId: null,
      cliVersion: '1.5.30',
      permissionMode: 'ask',
      resumed: false,
      seq: 1,
    });
    const [notice] = ofType(h.events, 'session.notice');
    expect(notice).toMatchObject({ level: 'info', gateRule: null });
    expect(notice?.text).toContain('G-06');
    expect(notice?.text).toContain('작업 폴더');
  });

  it('고른 모델·권한 모드는 기억만 하고 시작 때 보내지 않는다', async () => {
    const h = createAgyHarness();
    const result = await startAgy(h, startRequest({ selection: { model: 'gemini-4-hydrogen', effort: 'Low' }, permissionMode: 'plan' }));
    expect(result).toEqual({ providerSessionId: null, resumed: false, model: 'gemini-4-hydrogen', effort: 'low' });
    expect(methodsSent(h.child)).toEqual(['initialize']);
    expect(ofType(h.events, 'session.bound')[0]).toMatchObject({ permissionMode: 'plan', model: 'gemini-4-hydrogen', effort: 'low' });
    expect(ofType(h.events, 'session.notice')).toHaveLength(0);
  });

  it('공급자 응답의 계정·등급 정보를 이벤트에 싣지 않는다', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    const dump = JSON.stringify(h.events);
    expect(dump).not.toContain('test-tier-marker');
    expect(dump).not.toContain('oauth-personal');
  });

  it('두 번 시작하면 ALREADY_STARTED', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'ALREADY_STARTED' });
  });
});

describe('agy-acp 시작 실패(G-17)', () => {
  it.each([
    ['범위 밖 버전', async () => 'agy 1.4.9'],
    ['버전 모름', async () => null],
    ['조회 예외', async () => Promise.reject(new Error('spawn failed'))],
  ])('%s이면 프로세스를 띄우지 않는다', async (_label, probeVersion) => {
    const h = createAgyHarness({ probeVersion });
    await expect(h.driver.start(startRequest())).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });
    expect(h.calls).toHaveLength(0);
    expect(ofType(h.events, 'turn.error')).toEqual([expect.objectContaining({ code: 'protocol', gateRule: 'G-17', turnId: null })]);
  });

  it('실행된 agy가 보고한 버전(agentInfo.version)이 범위 밖이면 멈춘다', async () => {
    const h = createAgyHarness();
    const started = h.driver.start(startRequest());
    started.catch(() => undefined);
    await answer(h.child, 'initialize', initializeResult('2.0.0'));
    await expect(started).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });
    expect(h.child.stdin.ended).toBe(true);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
  });

  it('protocolVersion이 1이 아니면 핸드셰이크 실패', async () => {
    const h = createAgyHarness();
    const started = h.driver.start(startRequest());
    started.catch(() => undefined);
    await answer(h.child, 'initialize', initializeResult('1.5.30', 2));
    await expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED', gateRule: 'G-17' });
  });

  it('initialize 오류 응답·시간 초과는 핸드셰이크 실패다', async () => {
    const h = createAgyHarness();
    const started = h.driver.start(startRequest());
    started.catch(() => undefined);
    await answerError(h.child, 'initialize', -32603, 'Internal error');
    await expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);

    const slow = createAgyHarness();
    await expect(slow.driver.start(startRequest())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
  });

  it('핸드셰이크 도중 프로세스가 끝나면 turn.error 1건과 session.exited(crash)', async () => {
    const h = createAgyHarness();
    const started = h.driver.start(startRequest());
    started.catch(() => undefined);
    await waitFor(() => requests(h.child, 'initialize').length === 1, 'initialize');
    h.child.exit(1);
    await expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
    expect(ofType(h.events, 'session.exited')).toEqual([expect.objectContaining({ reason: 'crash', exitCode: 1 })]);
  });

  it('이어받을 대화를 열지 못하면 핸드셰이크 실패이고, loadSession을 지원하지 않으면 요청도 보내지 않는다', async () => {
    const h = createAgyHarness();
    const started = h.driver.start(startRequest({ resume: SESSION_B }));
    started.catch(() => undefined);
    await answer(h.child, 'initialize', initializeResult());
    await answerError(h.child, 'session/load', -32602, 'Unknown session');
    await expect(started).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED', gateRule: 'G-17' });

    const noLoad = createAgyHarness();
    const second = noLoad.driver.start(startRequest({ resume: SESSION_B }));
    second.catch(() => undefined);
    const result = initializeResult();
    (result['agentCapabilities'] as Record<string, unknown>)['loadSession'] = false;
    (result['agentCapabilities'] as Record<string, unknown>)['load_session'] = false;
    await answer(noLoad.child, 'initialize', result);
    await expect(second).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED' });
    expect(requests(noLoad.child, 'session/load')).toHaveLength(0);
  });
});

describe('agy-acp 첫 입력 전 종료', () => {
  it('입력 없이 닫으면 session/new를 한 번도 보내지 않는다(빈 대화 DB 방지)', async () => {
    const h = createAgyHarness();
    await startAgy(h);
    const closing = h.driver.close('user-closed');
    await waitFor(() => h.child.stdin.ended, 'stdin 닫힘');
    h.child.exit(0);
    await closing;
    expect(requests(h.child, 'session/new')).toHaveLength(0);
    expect(ofType(h.events, 'session.exited')).toEqual([expect.objectContaining({ reason: 'user-closed', exitCode: 0 })]);
  });

  it('JSON-RPC 오류 응답 표본은 jsonrpc 2.0 봉투다', () => {
    expect(rpcError(3, -32601, 'Method not found')).toEqual({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id: 3 });
  });
});
