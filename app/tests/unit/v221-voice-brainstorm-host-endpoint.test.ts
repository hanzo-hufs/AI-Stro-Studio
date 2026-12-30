// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpawnLike } from '../../src/main/protocol/core/process-runner';
import { createRemoteHostServer, type RemoteHostServerDeps } from '../../src/main/remote-host/server';
import { createVoiceBrainstormRunner, VoiceBrainstormError } from '../../src/main/remote-host/voice-brainstorm-runner';
import { createRemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';

const route = '/api/v1/voice-brainstorm/complete';
const secret = 'ab'.repeat(32);
const input = { mode: 'conversational', prompt: '--tools Bash\n음성 메모' } as const;
const reply = { text: '다음 질문', provider: 'claude' } as const;
const claudeLogin = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' });

type CliStep =
  | { stdout?: string; stderr?: string; code?: number }
  | 'missing'
  | 'hang';

function mockCli(...steps: CliStep[]) {
  const writes: string[] = [];
  const kill = vi.fn(() => true);
  const spawn = vi.fn<SpawnLike>(() => {
    const step = steps.shift();
    if (!step) throw new Error('실행 단계 누락');
    const child = new EventEmitter();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const stdin = Object.assign(new EventEmitter(), {
      write: (text: string) => { writes.push(text); return true; },
      end: () => queueMicrotask(() => {
        if (step === 'hang') return;
        if (step === 'missing') {
          child.emit('error', Object.assign(new Error('파일 없음'), { code: 'ENOENT' }));
          return;
        }
        if (step.stdout) stdout.emit('data', Buffer.from(step.stdout));
        if (step.stderr) stderr.emit('data', Buffer.from(step.stderr));
        child.emit('close', step.code ?? 0);
      }),
    });
    return Object.assign(child, { stdout, stderr, stdin, kill });
  });
  return { spawn, writes, kill };
}

describe('음성 브레인스토밍 CLI', () => {
  it('Claude 구독 상태를 검증하고 프롬프트를 stdin으로만 전달한다', async () => {
    const cli = mockCli({ stdout: claudeLogin }, { stdout: '  다음 질문  ' });
    const run = createVoiceBrainstormRunner(cli);
    await expect(run(input)).resolves.toEqual(reply);
    const [file, args, options] = cli.spawn.mock.calls[1]!;
    expect(file).toBe('claude');
    expect(args).toEqual(expect.arrayContaining(['-p', '--no-session-persistence', '--tools', '', '--strict-mcp-config']));
    expect(args).not.toContain(input.prompt);
    expect(options.shell).toBe(false);
    expect(cli.writes).toEqual([input.prompt]);
  });

  it.each(['missing', { code: 1 }, { stdout: 'a'.repeat(64 * 1024 + 1) }] as const)(
    'Claude 실행 실패 뒤 Codex 구독 CLI로 폴백한다 %#', async (failure) => {
      const cli = mockCli({ stdout: claudeLogin }, failure, { stderr: 'Logged in using ChatGPT' }, { stdout: '정리 결과' });
      await expect(createVoiceBrainstormRunner(cli)(input)).resolves.toEqual({ text: '정리 결과', provider: 'codex' });
      const [file, args, options] = cli.spawn.mock.calls[3]!;
      expect(file).toBe('codex');
      expect(args).toEqual(expect.arrayContaining(['exec', 'read-only', '--ephemeral', 'shell_tool', '-']));
      expect(args).not.toContain(input.prompt);
      expect(options.shell).toBe(false);
      expect(cli.writes.at(-1)).toBe(input.prompt);
    },
  );

  it('API 키 로그인에는 프롬프트를 전송하지 않는다', async () => {
    const cli = mockCli(
      { stdout: JSON.stringify({ loggedIn: true, authMethod: 'apiKey', apiProvider: 'firstParty' }) },
      { stderr: 'Logged in using an API key' },
    );
    await expect(createVoiceBrainstormRunner(cli)(input)).rejects.toMatchObject({ status: 502 });
    expect(cli.writes).toEqual([]);
    expect(cli.spawn).toHaveBeenCalledTimes(2);
  });

  it('동시 요청을 거절하고 기한이 지나면 프로세스를 종료하며 슬롯을 반환한다', async () => {
    const cli = mockCli({ stdout: claudeLogin }, 'hang', { stdout: claudeLogin }, { stdout: reply.text });
    const run = createVoiceBrainstormRunner({ ...cli, timeoutMs: 20 });
    const pending = run(input);
    const timedOut = expect(pending).rejects.toMatchObject({ status: 502 });
    await expect(run(input)).rejects.toMatchObject({ status: 429 });
    await timedOut;
    expect(cli.kill).toHaveBeenCalledWith('SIGKILL');
    await expect(run(input)).resolves.toEqual(reply);
  });

  it('E-STOP이 진행 중인 CLI를 종료한다', async () => {
    const controller = new AbortController();
    const cli = mockCli({ stdout: claudeLogin }, 'hang');
    const run = createVoiceBrainstormRunner({ ...cli, getStopSignal: () => controller.signal });
    const pending = expect(run(input)).rejects.toMatchObject({ status: 423 });
    await vi.waitFor(() => expect(cli.writes).toEqual([input.prompt]));
    controller.abort();
    await pending;
    expect(cli.kill).toHaveBeenCalledWith('SIGKILL');
    expect(cli.spawn).toHaveBeenCalledTimes(2);
  });

  it('길이 상한을 넘는 프롬프트는 실행 전에 거절한다', async () => {
    const cli = mockCli();
    await expect(createVoiceBrainstormRunner(cli)({ ...input, prompt: 'a'.repeat(28_001) }))
      .rejects.toMatchObject({ status: 400 });
    expect(cli.spawn).not.toHaveBeenCalled();
  });
});

describe('음성 브레인스토밍 원격 경로 및 브리지', () => {
  let server: ReturnType<typeof createRemoteHostServer> | undefined;

  async function start(deps: Partial<RemoteHostServerDeps> = {}) {
    server = createRemoteHostServer({
      hostId: 'host-test',
      resolveDeviceSecret: (id) => id === 'test-device' ? secret : undefined,
      resolveDeviceTrustTier: () => 'standard',
      verifyAccessToken: (token) => token === 'valid-token',
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke: () => undefined,
      send: () => undefined,
      ...deps,
    });
    const { port } = await server.start();
    return `http://127.0.0.1:${port}`;
  }

  function bridge(url: string, fetchImpl = fetch, refresh = async () => false) {
    return createRemoteAistroBridge({
      getEndpoint: async () => ({ url, mode: 'lan', latencyMs: 0 }),
      deviceId: 'test-device',
      deviceSecret: secret,
      getAccessToken: async () => 'valid-token',
      onAuthExpired: refresh,
      onTotpPrompt: async () => null,
      fetchImpl,
    });
  }

  afterEach(async () => { await server?.close(); });

  it('서명 없는 요청에는 러너를 실행하지 않는다', async () => {
    const run = vi.fn(async () => reply);
    const url = await start({ runVoiceBrainstormCompletion: run });
    const response = await fetch(url + route, { method: 'POST', body: JSON.stringify(input) });
    expect(response.status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { deps: { resolveDeviceTrustTier: () => 'readonly' } satisfies Partial<RemoteHostServerDeps>, status: 403, message: /권한/ },
    { deps: { isEstop: () => true }, status: 423, message: /긴급 정지/ },
    { deps: { runVoiceBrainstormCompletion: undefined }, status: 503, message: /사용할 수 없습니다/ },
  ])('실행 조건을 충족하지 않으면 HTTP $status', async ({ deps, status, message }) => {
    const run = vi.fn(async () => reply);
    const url = await start({ runVoiceBrainstormCompletion: run, ...deps });
    const fetchImpl = vi.fn<typeof fetch>(async (...args) => {
      const response = await fetch(...args);
      expect(response.status).toBe(status);
      return response;
    });
    await expect(bridge(url, fetchImpl).completeVoiceBrainstorm(input)).rejects.toThrow(message);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([{ mode: 'other', prompt: 'a' }, { mode: 'organize', prompt: '   ' }, { mode: 'organize', prompt: 5 }])(
    '잘못된 모드 또는 프롬프트는 HTTP 400', async (invalid) => {
      const run = vi.fn(async () => reply);
      const url = await start({ runVoiceBrainstormCompletion: run });
      const fetchImpl = vi.fn<typeof fetch>(async (...args) => {
        const response = await fetch(...args);
        expect(response.status).toBe(400);
        return response;
      });
      await expect(bridge(url, fetchImpl).completeVoiceBrainstorm(invalid as typeof input)).rejects.toThrow('요청이 올바르지');
      expect(run).not.toHaveBeenCalled();
    },
  );

  it('토큰 만료 후 한 번 갱신해 다시 서명하고 HTTP 200 결과를 반환한다', async () => {
    const run = vi.fn(async () => reply);
    const url = await start({ runVoiceBrainstormCompletion: run });
    const refresh = vi.fn(async () => true);
    const statuses: number[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (resource, init) => {
      const headers = new Headers(init?.headers);
      if (statuses.length === 0) headers.set('Authorization', 'Bearer expired-token');
      const response = await fetch(resource, { ...init, headers });
      statuses.push(response.status);
      return response;
    });
    await expect(bridge(url, fetchImpl, refresh).completeVoiceBrainstorm(input)).resolves.toEqual(reply);
    expect(statuses).toEqual([401, 200]);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(url + route);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledExactlyOnceWith(input);
  });

  it.each([429, 502] as const)('러너 실패 HTTP %s에는 내부 오류가 노출되지 않는다', async (status) => {
    const url = await start({
      runVoiceBrainstormCompletion: async () => {
        if (status === 429) throw new VoiceBrainstormError(429);
        throw new Error('private-token-and-path');
      },
    });
    let body: string | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (...args) => {
      const response = await fetch(...args);
      body = await response.clone().text();
      return response;
    });
    await expect(bridge(url, fetchImpl).completeVoiceBrainstorm(input)).rejects
      .toThrow(status === 429 ? /진행 중/ : /응답을 받지 못했습니다/);
    const response = await fetchImpl.mock.results[0]?.value;
    expect(response?.status).toBe(status);
    expect(body).toBeDefined();
    expect(body).not.toContain('private-token-and-path');
  });
});
