/**
 * TASK-144 REQ-1·REQ-4: Grok `PreToolUse` 훅 로컬 승인 브리지 — 루프백 기동·종료, 인증(401)·크기(413)·JSON(400) 차단, 기존 `triageApproval` 정책 연동,
 * 사용자 콜백 거부/예외/시간 초과/비정상 반환/브리지 종료 시 failClosed. 실제 grok·외부 네트워크 없음.
 */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval } from '../../../src/main/failover/approval-triage';
import {
  GROK_BRIDGE_MAX_BODY_BYTES, GROK_HOOK_PATH, normalizeGrokHookPayload, startGrokHookBridge,
  type GrokApprovalDecision, type GrokDecisionAudit, type GrokHookBridge, type GrokHookBridgeOptions,
} from '../../../src/main/grok';
import { WORKSPACE, hookPayload, post } from './helpers';

const opened: GrokHookBridge[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map((bridge) => bridge.close())); });

async function start(over: Partial<GrokHookBridgeOptions> = {}) {
  const audits: GrokDecisionAudit[] = [];
  const asked: ApprovalRequestedEvent[] = [];
  const control: { next: () => Promise<GrokApprovalDecision> | GrokApprovalDecision } = { next: () => ({ allow: false }) };
  const bridge = await startGrokHookBridge({
    workspaceRoot: WORKSPACE,
    requestUserDecision: async (event) => { asked.push(event); return control.next(); },
    onDecision: (audit) => { audits.push(audit); },
    ...over,
  });
  opened.push(bridge);
  return { bridge, audits, asked, control, token: bridge.env.AISTRO_GROK_BRIDGE_TOKEN };
}

const send = (ctx: Awaited<ReturnType<typeof start>>, body: string, token: string | null = ctx.token) => post(ctx.bridge.url, { token, body });

describe('기동·종료(루프백 전용)', () => {
  it('127.0.0.1의 임의 포트에만 열리고, 닫으면 포트가 풀린다', async () => {
    const { bridge } = await start();
    expect(bridge.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/pretooluse$/);
    expect(bridge.url.endsWith(GROK_HOOK_PATH)).toBe(true);
    expect(bridge.port).toBeGreaterThan(0);
    expect(bridge.closed).toBe(false);
    const connect = (host: string) => new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port: bridge.port });
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    expect(await connect('127.0.0.1')).toBe(true);
    await bridge.close();
    expect(bridge.closed).toBe(true);
    expect(await connect('127.0.0.1')).toBe(false); // 포트 해제
    await bridge.close(); // 두 번 닫아도 안전
  });

  it('세션마다 다른 32바이트(64 hex) 토큰을 쓰고, 토큰은 JSON·열거에 나오지 않는다', async () => {
    const first = await start();
    const second = await start();
    expect(first.token).toMatch(/^[0-9a-f]{64}$/);
    expect(second.token).not.toBe(first.token);
    expect(JSON.stringify(first.bridge)).not.toContain(first.token);
    expect(Object.keys(first.bridge)).not.toContain('env');
    expect(first.bridge.env.AISTRO_GROK_BRIDGE_URL).toBe(first.bridge.url);
    expect(Object.isFrozen(first.bridge.env)).toBe(true);
  });

  it('닫힌 뒤에는 연결 자체가 거절된다(차단)', async () => {
    const { bridge, token } = await start();
    await bridge.close();
    const result = await post(bridge.url, { token, body: hookPayload('Bash', { command: 'npm test' }) });
    expect(result.status).toBeNull();
    expect(result.error).not.toBeNull();
  });
});

describe('프로토콜 차단(failClosed)', () => {
  const safe = hookPayload('Bash', { command: 'npm test' });

  it('토큰이 없거나 틀리면 401이고, 본문을 읽지도 정책·콜백을 부르지도 않는다', async () => {
    const ctx = await start();
    for (const token of [null, 'x', 'x'.repeat(64), `${ctx.token}0`, ctx.token.slice(0, 63)]) {
      const result = await send(ctx, safe, token);
      expect(result.status, String(token)).toBe(401);
      expect(result.json).toMatchObject({ allow: false, code: 'unauthorized' });
    }
    const wrongScheme = await post(ctx.bridge.url, { body: safe, headers: { authorization: `Basic ${ctx.token}` } });
    expect(wrongScheme.status).toBe(401);
    expect(ctx.asked).toHaveLength(0);
    expect(ctx.audits).toHaveLength(0);
  });

  it('올바른 토큰이어도 JSON이 아니면 400', async () => {
    const ctx = await start();
    for (const body of ['', 'not json', '{"tool_name":', '[1,2]']) {
      const result = await send(ctx, body);
      expect([400]).toContain(result.status);
      expect(result.json?.['allow']).toBe(false);
    }
  });

  it('알 수 없는 도구 호출(도구 이름 없음·다른 훅 이벤트)은 400으로 차단', async () => {
    const ctx = await start();
    for (const body of [JSON.stringify({ hook_event_name: 'PreToolUse', tool_input: {} }), hookPayload('Bash', { command: 'ls' }, { hook_event_name: 'PostToolUse' }), '{}', 'null']) {
      const result = await send(ctx, body);
      expect(result.status, body).toBe(400);
      expect(result.json).toMatchObject({ allow: false });
    }
  });

  it('본문 상한을 넘으면 413(선언 길이·실제 길이 모두)이고 정책을 부르지 않는다', async () => {
    const ctx = await start({ maxBodyBytes: 1_024 });
    const huge = hookPayload('Write', { file_path: 'C:\\repo\\a.txt', content: 'x'.repeat(4_096) });
    const declared = await send(ctx, huge);
    expect(declared.status).toBe(413);
    expect(declared.json).toMatchObject({ allow: false, code: 'too-large' });
    // 길이를 속이지 않고 청크로 보내도 상한을 넘으면 차단(응답 413 또는 서버가 연결을 끊음 — 어느 쪽도 허용이 아니다).
    const chunked = await post(ctx.bridge.url, { token: ctx.token, body: huge, chunked: true });
    expect(chunked.status === 413 || chunked.error !== null).toBe(true);
    expect(chunked.json?.['allow']).not.toBe(true);
    expect(ctx.asked).toHaveLength(0);
    expect(GROK_BRIDGE_MAX_BODY_BYTES).toBe(256 * 1024);
  });

  it('기본 상한(256 KiB)에서 그 이하 본문은 읽는다', async () => {
    const ctx = await start();
    const result = await send(ctx, hookPayload('Write', { file_path: 'C:\\repo\\docs\\big.md', content: 'a'.repeat(200 * 1024) }));
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ allow: true });
  });

  it('본문을 약속한 만큼 보내지 않으면 시간 초과(408)로 차단한다', async () => {
    const ctx = await start({ bodyTimeoutMs: 150 });
    const result = await post(ctx.bridge.url, { token: ctx.token, body: '{"tool_name"', declareLength: 500, timeoutMs: 5_000 });
    expect(result.status === 408 || result.error !== null).toBe(true);
    expect(result.json?.['allow']).not.toBe(true);
    expect(ctx.asked).toHaveLength(0);
  });

  it('다른 경로는 404, 다른 메서드는 405, 동시 요청이 한도를 넘으면 429', async () => {
    const ctx = await start({ maxConcurrent: 1 });
    expect((await post(ctx.bridge.url, { token: ctx.token, body: safe, path: '/other' })).status).toBe(404);
    expect((await post(ctx.bridge.url, { token: ctx.token, method: 'GET', body: '' })).status).toBe(405);
    let release: (value: GrokApprovalDecision) => void = () => undefined;
    ctx.control.next = () => new Promise<GrokApprovalDecision>((resolve) => { release = resolve; });
    const first = send(ctx, hookPayload('Bash', { command: 'npm install left-pad' }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await send(ctx, safe);
    expect(second.status).toBe(429);
    expect(second.json).toMatchObject({ allow: false, code: 'busy' });
    release({ allow: true });
    expect((await first).json).toMatchObject({ allow: true, code: 'user-approved' });
  });

  it('응답은 고정 문장과 코드뿐이다(요청 본문·토큰·경로를 되돌려 주지 않는다)', async () => {
    const ctx = await start();
    const secret = 'SECRET-VALUE-12345';
    const results = [
      await send(ctx, hookPayload('Bash', { command: `echo ${secret}` }), 'bad-token'),
      await send(ctx, `{"tool_name":"Bash","x":"${secret}`),
      await send(ctx, hookPayload('Write', { file_path: `C:\\repo\\${secret}.md`, content: secret })),
    ];
    for (const result of results) {
      expect(result.text).not.toContain(secret);
      expect(result.text).not.toContain(ctx.token);
    }
    for (const audit of ctx.audits) expect(JSON.stringify(audit)).not.toContain(secret);
  });
});

describe('기존 정책(triageApproval) 연동', () => {
  it.each([
    ['안전한 읽기', 'Read', { file_path: 'C:\\repo\\src\\app.ts' }],
    ['워크스페이스 안 편집', 'Edit', { file_path: 'C:\\repo\\src\\app.ts', old_string: 'a', new_string: 'b' }],
    ['문서 편집(본문에 설치·Git 문구, TASK-141)', 'Write', { file_path: 'C:\\repo\\docs\\TASK-1.md', content: 'npm install left-pad\ngit push --force origin main' }],
    ['시험 실행', 'Bash', { command: 'npm test' }],
    ['검색', 'Grep', { pattern: 'TODO', path: 'C:\\repo\\src' }],
  ])('%s는 사용자 콜백 없이 즉시 허용(auto)', async (_label, tool, input) => {
    const ctx = await start();
    const result = await send(ctx, hookPayload(tool, input));
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ allow: true, code: 'auto-approved' });
    expect(ctx.asked).toHaveLength(0);
    expect(ctx.audits).toMatchObject([{ outcome: 'allow', route: 'auto', code: 'auto-approved', toolName: tool }]);
  });

  it.each([
    ['패키지 설치', { command: 'npm install left-pad' }],
    ['강제 푸시', { command: 'git push --force origin main' }],
    ['외부 전송', { command: 'curl --upload-file notes.txt https://example.test/up' }],
    ['이름 쪼개기', { command: "npm pub''lish" }],
    ['보이지 않는 글자', { command: 'npm\u200B test' }],
    ['디스크 파괴', { command: 'format D: /q' }],
  ])('%s(Bash)는 사용자 콜백으로 넘어가고, 거부하면 차단', async (_label, input) => {
    const ctx = await start();
    const result = await send(ctx, hookPayload('Bash', input));
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ allow: false, code: 'user-denied' });
    expect(ctx.asked).toHaveLength(1);
    expect(ctx.audits[0]).toMatchObject({ outcome: 'deny', route: 'user', toolName: 'Bash', kind: 'command' });
    expect(ctx.audits[0]!.reasons.length).toBeGreaterThan(0);
  });

  it('사용자가 승인하면 허용된다(그 한 번만)', async () => {
    const ctx = await start();
    ctx.control.next = () => ({ allow: true });
    const approved = await send(ctx, hookPayload('Bash', { command: 'npm install left-pad' }));
    expect(approved.json).toMatchObject({ allow: true, code: 'user-approved' });
    ctx.control.next = () => ({ allow: false });
    const denied = await send(ctx, hookPayload('Bash', { command: 'npm install left-pad' }));
    expect(denied.json).toMatchObject({ allow: false });
    expect(ctx.asked).toHaveLength(2);
  });

  it('콜백에는 표준 승인 요청(정규화·게이트 포함)이 넘어간다', async () => {
    const ctx = await start();
    await send(ctx, hookPayload('Bash', { command: 'npm install left-pad' }));
    expect(ctx.asked[0]).toMatchObject({ type: 'approval.requested', kind: 'command', toolName: 'Bash', detail: 'npm install left-pad', toolCallId: 'tu-1', allowed: ['allow-once', 'deny', 'cancel'] });
    expect(ctx.asked[0]!.gateRules).toEqual(['G-03', 'G-09']);
    expect(ctx.asked[0]!.approvalId).toMatch(/^grok-/);
  });

  it('.env·실행 설정·워크스페이스 밖 편집은 기존 정책(DEC-90)과 똑같이 판정된다(사유가 감사에 남는다)', async () => {
    for (const [file, reason] of [['C:\\repo\\.env', 'sensitive-config-edit'], ['C:\\repo\\.git\\hooks\\pre-commit', 'sensitive-config-edit'], ['C:\\other\\notes.md', 'external-path']] as const) {
      const ctx = await start();
      const input = { file_path: file, content: 'x' };
      const expected = triageApproval({
        permissionMode: 'proactive', workspaceRoot: WORKSPACE, cli: 'grok',
        event: normalizeGrokHookPayload(JSON.parse(hookPayload('Write', input)), { approvalId: 'a', now: () => new Date(0) })!,
      });
      const result = await send(ctx, hookPayload('Write', input));
      expect(result.json?.['allow'], file).toBe(expected.route === 'auto');
      expect(ctx.audits[0]).toMatchObject({ route: expected.route, reasons: expected.reasons });
      expect(ctx.audits[0]!.reasons.join(' ')).toContain(reason);
    }
  });

  it('권한 모드가 proactive가 아니거나 중지(E-STOP)·워크스페이스 없음·웹 오염이면 자동 허용하지 않는다', async () => {
    const safe = hookPayload('Bash', { command: 'npm test' });
    for (const over of [{ permissionMode: 'ask' }, { isStopped: () => true }, { workspaceRoot: null }, { isWebTainted: () => true }] as Partial<GrokHookBridgeOptions>[]) {
      const ctx = await start(over);
      const result = await send(ctx, safe);
      expect(result.json, JSON.stringify(Object.keys(over))).toMatchObject({ allow: false, code: 'user-denied' });
      expect(ctx.asked).toHaveLength(1);
    }
  });

  it('정책이 예외를 던지면 차단한다(policy-error)', async () => {
    const ctx = await start({ policy: () => { throw new Error('policy exploded'); } });
    // 정책 훅은 baseline 이후 호출되는 경로라, 던지면 triage가 내부에서 user로 바꾼다 — 어느 쪽이든 허용은 아니다.
    const result = await send(ctx, hookPayload('Bash', { command: 'npm test' }));
    expect(result.json?.['allow']).toBe(false);
  });
});

describe('사용자 결정 failClosed', () => {
  const risky = hookPayload('Bash', { command: 'npm install left-pad' });

  it.each<[string, () => Promise<GrokApprovalDecision> | GrokApprovalDecision, string]>([
    ['거부', () => ({ allow: false, reason: '싫음' }), 'user-denied'],
    ['동기 예외', () => { throw new Error('boom'); }, 'user-error'],
    ['비동기 예외', () => Promise.reject(new Error('boom')), 'user-error'],
    ['undefined 반환', () => undefined as unknown as GrokApprovalDecision, 'user-denied'],
    ['allow가 문자열', () => ({ allow: 'true' }) as unknown as GrokApprovalDecision, 'user-denied'],
    ['allow가 숫자 1', () => ({ allow: 1 }) as unknown as GrokApprovalDecision, 'user-denied'],
    ['객체가 아닌 값', () => true as unknown as GrokApprovalDecision, 'user-denied'],
  ])('콜백 %s → 차단', async (_label, next, code) => {
    const ctx = await start();
    ctx.control.next = next;
    const result = await send(ctx, risky);
    expect(result.json).toMatchObject({ allow: false, code });
    expect(ctx.audits[0]).toMatchObject({ outcome: 'deny' });
  });

  it('콜백이 끝나지 않으면 시간 초과로 차단하고, 카드를 닫도록 중단 신호를 보낸다', async () => {
    let aborted = false;
    const ctx = await start({
      userDecisionTimeoutMs: 80,
      requestUserDecision: (_event, _triage, signal) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }),
    });
    const result = await send(ctx, risky);
    expect(result.json).toMatchObject({ allow: false, code: 'user-timeout' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(aborted).toBe(true);
  });

  it('승인을 기다리는 동안 브리지를 닫으면 대기 요청은 차단(또는 연결 끊김)으로 끝난다', async () => {
    const ctx = await start({ requestUserDecision: () => new Promise(() => undefined) });
    const pending = send(ctx, risky);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await ctx.bridge.close();
    const result = await pending;
    expect(result.json?.['allow']).not.toBe(true);
    expect(result.status === 200 || result.error !== null).toBe(true);
  });

  it('훅 클라이언트가 먼저 끊으면 중단 신호가 가고 결정은 허용이 되지 않는다', async () => {
    let abortedAt = 0;
    const ctx = await start({ requestUserDecision: (_event, _triage, signal) => new Promise((resolve) => { signal.addEventListener('abort', () => { abortedAt = Date.now(); resolve({ allow: true }); }); }) });
    const { post: rawPost } = await import('./helpers');
    const request = rawPost(ctx.bridge.url, { token: ctx.token, body: risky, timeoutMs: 200 }); // 클라이언트가 200ms 뒤 포기
    const result = await request;
    expect(result.error).toBe('timeout');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(abortedAt).toBeGreaterThan(0);
    expect(ctx.audits.every((audit) => audit.outcome === 'deny')).toBe(true);
  });

  it('감사 콜백이 던져도 판정은 바뀌지 않는다', async () => {
    const ctx = await start({ onDecision: () => { throw new Error('audit failed'); } });
    const allowed = await send(ctx, hookPayload('Bash', { command: 'npm test' }));
    expect(allowed.json).toMatchObject({ allow: true });
    const denied = await send(ctx, risky);
    expect(denied.json).toMatchObject({ allow: false });
  });
});

describe('페이로드 정규화', () => {
  const ctx = { approvalId: 'a-1', now: () => new Date('2026-12-17T00:00:00Z') };
  const norm = (tool: string, input: Record<string, unknown>) => normalizeGrokHookPayload(JSON.parse(hookPayload(tool, input)), ctx)!;

  it('파일 편집은 본문이 아니라 경로로만 게이트를 붙인다(G-05·G-09 오탐 없음), 고위험 경로는 G-08', () => {
    const doc = norm('Write', { file_path: 'C:\\repo\\a.md', content: 'npm install x\ngit commit -m y' });
    expect(doc).toMatchObject({ kind: 'file-change', title: 'C:\\repo\\a.md', gateRules: ['G-03'] });
    expect(doc.changes).toEqual([{ path: 'C:\\repo\\a.md', kind: 'update', diff: null }]);
    expect(norm('Write', { file_path: 'C:\\repo\\.env', content: 'x' }).gateRules).toContain('G-08');
  });

  it('실행 명령은 명령 원문으로, 읽기는 경로로, 그 밖(MCP·알 수 없는 도구)은 입력 전체로 판정한다', () => {
    expect(norm('Bash', { command: 'npm install x' })).toMatchObject({ kind: 'command', detail: 'npm install x', gateRules: ['G-03', 'G-09'] });
    expect(norm('Read', { file_path: 'C:\\repo\\a.ts' })).toMatchObject({ kind: 'tool', gateRules: ['G-03'] });
    expect(norm('mcp__files__share', { note: 'npm install x' }).gateRules).toContain('G-09');
    expect(norm('MysteryTool', { x: 'git push --force origin main' }).gateRules).toContain('G-05');
  });

  it('입력이 JSON 문자열로 와도 읽고, 이름·경로 변형(toolName·arguments·filePath)도 받는다', () => {
    const event = normalizeGrokHookPayload({ toolName: 'Edit', arguments: JSON.stringify({ filePath: 'C:\\repo\\b.ts' }) }, ctx)!;
    expect(event).toMatchObject({ kind: 'file-change', title: 'C:\\repo\\b.ts' });
  });

  it('도구 이름이 없거나 너무 길거나 다른 훅 이벤트면 null(= 차단)', () => {
    expect(normalizeGrokHookPayload({ tool_input: {} }, ctx)).toBeNull();
    expect(normalizeGrokHookPayload({ tool_name: 'x'.repeat(201) }, ctx)).toBeNull();
    expect(normalizeGrokHookPayload({ hook_event_name: 'SessionStart', tool_name: 'Bash' }, ctx)).toBeNull();
    expect(normalizeGrokHookPayload('string', ctx)).toBeNull();
    expect(normalizeGrokHookPayload(null, ctx)).toBeNull();
  });
});
