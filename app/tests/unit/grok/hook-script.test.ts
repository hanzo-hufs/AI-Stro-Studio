/**
 * TASK-144 REQ-2·REQ-4: 생성된 `PreToolUse` 훅 `.cjs`를 실제 Node 자식 프로세스로 실행해 failClosed를 실측한다.
 * 허용(종료 코드 0)은 "HTTP 200 + allow === true" 하나뿐이고, 그 밖(거부·브리지 꺼짐·잘못된 토큰·비-200·비정상 본문·시간 초과·입력 오류)은 종료 코드 2 + 차단 사유 JSON이다.
 * 실제 grok·외부 네트워크 없음(루프백 브리지·가짜 서버만).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  GROK_ENV_BRIDGE_TOKEN, GROK_ENV_BRIDGE_URL, GROK_ENV_HOOK_TIMEOUT_MS, ensureGrokProfile, startGrokHookBridge,
  type GrokApprovalDecision, type GrokHookBridge, type GrokHookBridgeOptions,
} from '../../../src/main/grok';
import { WORKSPACE, hookPayload, runHookScript, type ScriptResult } from './helpers';

let scratch: string;
let scriptPath: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'aistro-grok-hook-'));
  scriptPath = (await ensureGrokProfile(path.join(scratch, 'grok-profile'))).hookScriptPath;
});
afterAll(async () => { await rm(scratch, { recursive: true, force: true }); });

const bridges: GrokHookBridge[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
});

async function bridge(decision: GrokApprovalDecision | (() => Promise<GrokApprovalDecision>) = { allow: false }, over: Partial<GrokHookBridgeOptions> = {}) {
  const started = await startGrokHookBridge({
    workspaceRoot: WORKSPACE,
    requestUserDecision: async () => (typeof decision === 'function' ? decision() : decision),
    ...over,
  });
  bridges.push(started);
  return started;
}

/** 가짜 브리지 서버(응답을 마음대로 정한다). */
async function fakeServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/pretooluse`;
}

const TOKEN = 'a'.repeat(64);
const safe = hookPayload('Bash', { command: 'npm test' });
const risky = hookPayload('Bash', { command: 'npm install left-pad' });
const envOf = (b: GrokHookBridge, extra: Record<string, string> = {}) => ({ ...b.env, ...extra });

function expectBlocked(result: ScriptResult, secrets: string[] = []): void {
  expect(result.code, `stderr=${result.stderr}`).toBe(2);
  const line = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
  expect(line).toMatchObject({ decision: 'block', permissionDecision: 'deny', allow: false });
  expect(typeof line['reason']).toBe('string');
  expect(result.stderr.trim()).toBe(line['reason']);
  for (const secret of secrets) {
    expect(result.stdout).not.toContain(secret);
    expect(result.stderr).not.toContain(secret);
  }
}

describe('실제 브리지와 함께', () => {
  it('자동 허용(auto) → 종료 코드 0, 출력 없음', async () => {
    const b = await bridge();
    const result = await runHookScript(scriptPath, safe, envOf(b));
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('사용자 승인 → 종료 코드 0', async () => {
    const b = await bridge({ allow: true });
    expect((await runHookScript(scriptPath, risky, envOf(b))).code).toBe(0);
  });

  it('사용자 거부 → 종료 코드 2 + 차단 사유(JSON·stderr), 토큰 비노출', async () => {
    const b = await bridge({ allow: false });
    expectBlocked(await runHookScript(scriptPath, risky, envOf(b)), [b.env.AISTRO_GROK_BRIDGE_TOKEN]);
  });

  it('사용자 콜백이 던져도 차단', async () => {
    const b = await bridge(() => Promise.reject(new Error('callback failed')));
    expectBlocked(await runHookScript(scriptPath, risky, envOf(b)), [b.env.AISTRO_GROK_BRIDGE_TOKEN]);
  });

  it('승인 대기 시간이 지나면 차단(브리지 쪽 시간 초과)', async () => {
    const b = await bridge(() => new Promise(() => undefined), { userDecisionTimeoutMs: 100 });
    expectBlocked(await runHookScript(scriptPath, risky, envOf(b)));
  });

  it('브리지가 꺼져 있으면(연결 거절) 차단', async () => {
    const b = await bridge();
    await b.close();
    expectBlocked(await runHookScript(scriptPath, safe, envOf(b)), [b.env.AISTRO_GROK_BRIDGE_TOKEN]);
  });

  it('토큰이 틀리면(401) 차단', async () => {
    const b = await bridge();
    const result = await runHookScript(scriptPath, safe, envOf(b, { [GROK_ENV_BRIDGE_TOKEN]: TOKEN }));
    expectBlocked(result, [TOKEN, b.env.AISTRO_GROK_BRIDGE_TOKEN]);
  });

  it('입력이 비었거나 JSON이 아니거나 도구 이름이 없으면 브리지가 400으로 막아 차단', async () => {
    const b = await bridge();
    for (const stdin of ['', 'not json', '{}', JSON.stringify({ tool_input: {} })]) {
      expectBlocked(await runHookScript(scriptPath, stdin, envOf(b)));
    }
  });

  it('입력이 1 MiB를 넘으면 스크립트가 직접 차단', async () => {
    const b = await bridge();
    const result = await runHookScript(scriptPath, Buffer.alloc(1024 * 1024 + 10, 120), envOf(b));
    expect(result.code).toBe(2);
    expect(result.stdout).toContain('"allow":false');
  });
});

describe('가짜 브리지(응답이 틀린 모양)', () => {
  it('양성 대조: HTTP 200 + allow === true만 허용', async () => {
    const url = await fakeServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"allow":true}'); });
    expect((await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN })).code).toBe(0);
  });

  it.each<[string, number, string]>([
    ['allow가 false', 200, '{"allow":false,"message":"거부"}'],
    ['allow가 문자열', 200, '{"allow":"true"}'],
    ['allow가 숫자', 200, '{"allow":1}'],
    ['allow 없음', 200, '{"ok":true}'],
    ['JSON이 아님', 200, 'allow'],
    ['빈 본문', 200, ''],
    ['배열', 200, '[true]'],
    ['비-200이면 allow:true여도', 500, '{"allow":true}'],
    ['201이어도', 201, '{"allow":true}'],
    ['401', 401, '{"allow":true}'],
    ['302', 302, '{"allow":true}'],
  ])('%s → 차단', async (_label, status, body) => {
    const url = await fakeServer((req, res) => { req.resume(); res.writeHead(status, { 'content-type': 'application/json' }); res.end(body); });
    expectBlocked(await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN }), [TOKEN]);
  });

  it('응답이 너무 크면(64 KiB 초과) 차단', async () => {
    const url = await fakeServer((req, res) => { req.resume(); res.writeHead(200); res.end('x'.repeat(200 * 1024)); });
    expectBlocked(await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN }));
  });

  it('응답이 없으면 설정한 시간 안에 차단한다(시간 초과)', async () => {
    const url = await fakeServer((req) => { req.resume(); /* 응답하지 않는다 */ });
    const result = await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN, [GROK_ENV_HOOK_TIMEOUT_MS]: '300' });
    expectBlocked(result, [TOKEN]);
    expect(result.ms).toBeLessThan(8_000);
  });

  it('연결 후 응답 도중 끊기면 차단', async () => {
    const url = await fakeServer((req, res) => { req.resume(); res.writeHead(200); res.write('{"allow":'); setTimeout(() => res.destroy(), 20); });
    expectBlocked(await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN }));
  });

  it('요청에 Bearer 토큰과 도구 호출 JSON 본문이 그대로 간다', async () => {
    let seen: { auth: string | undefined; body: string; path: string | undefined; method: string | undefined } | null = null;
    const url = await fakeServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (chunk: Buffer) => parts.push(chunk));
      req.on('end', () => {
        seen = { auth: req.headers.authorization, body: Buffer.concat(parts).toString('utf8'), path: req.url, method: req.method };
        res.writeHead(200); res.end('{"allow":true}');
      });
    });
    await runHookScript(scriptPath, safe, { [GROK_ENV_BRIDGE_URL]: url, [GROK_ENV_BRIDGE_TOKEN]: TOKEN });
    expect(seen).toEqual({ auth: `Bearer ${TOKEN}`, body: safe, path: '/pretooluse', method: 'POST' });
  });
});

describe('환경 변수 오류', () => {
  it.each<[string, Record<string, string | undefined>]>([
    ['주소·토큰 모두 없음', {}],
    ['토큰 없음', { [GROK_ENV_BRIDGE_URL]: 'http://127.0.0.1:9/pretooluse' }],
    ['주소 없음', { [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
    ['빈 토큰', { [GROK_ENV_BRIDGE_URL]: 'http://127.0.0.1:9/pretooluse', [GROK_ENV_BRIDGE_TOKEN]: '' }],
    ['주소 형식 오류', { [GROK_ENV_BRIDGE_URL]: 'not a url', [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
    ['루프백이 아닌 주소(localhost 이름 포함)', { [GROK_ENV_BRIDGE_URL]: 'http://localhost:9/pretooluse', [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
    ['외부 주소', { [GROK_ENV_BRIDGE_URL]: 'http://example.com:80/pretooluse', [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
    ['https', { [GROK_ENV_BRIDGE_URL]: 'https://127.0.0.1:9/pretooluse', [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
    ['포트 없음', { [GROK_ENV_BRIDGE_URL]: 'http://127.0.0.1/pretooluse', [GROK_ENV_BRIDGE_TOKEN]: TOKEN }],
  ])('%s → 차단(네트워크를 열지도 않는다)', async (_label, env) => {
    const result = await runHookScript(scriptPath, safe, env);
    expectBlocked(result, [TOKEN]);
    expect(result.ms).toBeLessThan(10_000);
  });
});
