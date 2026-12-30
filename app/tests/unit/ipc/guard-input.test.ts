import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';
import { createAppUrlMatcher, isTrustedIpcSender, registerIpcHandlers, type IpcMainLike } from '../../../src/main/ipc/guard';
import { isStrictTerminalReply, isTerminalFocusReport, MAX_TERMINAL_REPLY_CHARS } from '../../../src/main/ipc/terminal-reply';
import { normalizeSelection, toCliModelId } from '../../../src/main/ipc/model-ids';
import { createAuditLog, sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';

describe('IPC 발신자 검증(WebContents · 메인 프레임 · 앱 URL)', () => {
  const isAppUrl = createAppUrlMatcher('file:///C:/app/dist/renderer/index.html', null);
  const policy = { expectedSenderId: () => 7, isAppUrl };

  it('메인 창의 메인 프레임에서 앱 문서가 보낸 요청만 신뢰한다', () => {
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: true, frameUrl: 'file:///C:/app/dist/renderer/index.html' }, policy)).toBe(true);
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: true, frameUrl: 'file:///C:/app/dist/renderer/index.html#/x' }, policy)).toBe(true);
    expect(isTrustedIpcSender({ senderId: 8, frameIsMain: true, frameUrl: 'file:///C:/app/dist/renderer/index.html' }, policy)).toBe(false);
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: false, frameUrl: 'file:///C:/app/dist/renderer/index.html' }, policy)).toBe(false);
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: true, frameUrl: 'file:///C:/evil/index.html' }, policy)).toBe(false);
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: true, frameUrl: null }, policy)).toBe(false);
    expect(isTrustedIpcSender({ senderId: 7, frameIsMain: true, frameUrl: 'file:///C:/app/dist/renderer/index.html' }, { ...policy, expectedSenderId: () => null })).toBe(false);
  });

  it('잘못된 퍼센트 인코딩 URL에서도 예외 없이 false(보안 리뷰 L2)', () => {
    expect(isAppUrl('file:///C:/app/dist/renderer/%E0%A4%A.html')).toBe(false);
    expect(isAppUrl('not a url')).toBe(false);
  });

  it('개발 서버는 정확한 루프백 origin만 앱 URL로 본다', () => {
    const dev = createAppUrlMatcher('file:///C:/app/dist/renderer/index.html', 'http://localhost:5173');
    expect(dev('http://localhost:5173/')).toBe(true);
    expect(dev('http://localhost:5174/')).toBe(false);
    expect(dev('http://localhost:5173.evil.test/')).toBe(false);
  });
});

function fakeIpcMain() {
  const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ons = new Map<string, (event: unknown, ...args: unknown[]) => void>();
  const main: IpcMainLike = {
    handle: (channel, listener) => { handles.set(channel, listener); },
    on: (channel, listener) => { ons.set(channel, listener); },
  };
  return { main, handles, ons };
}

function stubHandlers() {
  const invoke = Object.fromEntries(INVOKE_CHANNELS.map((c) => [c, vi.fn(async () => ({ channel: c }))]));
  const send = Object.fromEntries(SEND_CHANNELS.map((c) => [c, vi.fn()]));
  return { invoke, send } as unknown as Parameters<typeof registerIpcHandlers>[1]['handlers'] & {
    invoke: Record<string, ReturnType<typeof vi.fn>>;
    send: Record<string, ReturnType<typeof vi.fn>>;
  };
}

describe('IPC 등록 · 공통 가드(zod 요청 스키마)', () => {
  const head = { rank: 'Head', dept: '연구', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
  const body = { ...head, rank: 'Body', dept: '개발' };

  it('invoke 143개는 handle, send 7개는 on으로 정확히 등록하고 이벤트 채널은 등록하지 않는다', () => {
    const { main, handles, ons } = fakeIpcMain();
    registerIpcHandlers(main, { isTrusted: () => true, handlers: stubHandlers() });
    expect([...handles.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
    expect([...ons.keys()].sort()).toEqual([...SEND_CHANNELS].sort());
    expect(handles.size).toBe(143);
    expect(ons.size).toBe(7);
    expect(EVENT_CHANNELS).toHaveLength(37);
    for (const c of EVENT_CHANNELS) expect(handles.has(c) || ons.has(c)).toBe(false);
  });

  it('신뢰하지 않는 발신자는 invoke를 거부하고 send를 무시한다', async () => {
    const { main, handles, ons } = fakeIpcMain();
    const handlers = stubHandlers();
    const rejected = vi.fn();
    registerIpcHandlers(main, { isTrusted: () => false, handlers, onRejected: rejected });
    await expect(Promise.resolve(handles.get('queue:list')!({}, {}))).rejects.toThrow();
    ons.get('chain:estop')!({}, { active: true });
    expect(handlers.invoke['queue:list']).not.toHaveBeenCalled();
    expect(handlers.send['chain:estop']).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledTimes(2);
  });

  it('스키마 밖 요청(추가 키·잘못된 형식·자동 입력 source)은 처리기에 닿지 않는다', async () => {
    const { main, handles, ons } = fakeIpcMain();
    const handlers = stubHandlers();
    registerIpcHandlers(main, { isTrusted: () => true, handlers });
    await expect(Promise.resolve(handles.get('queue:list')!({}, { extra: 1 }))).rejects.toThrow();
    await expect(Promise.resolve(handles.get('session:kill')!({}, { sessionId: 3 }))).rejects.toThrow();
    await expect(Promise.resolve(handles.get('setup:install-cli')!({}, { tool: 'powershell' }))).rejects.toThrow();
    await expect(Promise.resolve(handles.get('preview:read')!({}, { path: 'x'.repeat(40_000) }))).rejects.toThrow();
    ons.get('session:input')!({}, { sessionId: 's', data: 'ls', source: 'automation' });
    ons.get('session:resize')!({}, { sessionId: 's', cols: 0, rows: 10 });
    ons.get('gate:decide')!({}, { gateId: 'g', choice: 'auto' });
    expect(handlers.invoke['queue:list']).not.toHaveBeenCalled();
    expect(handlers.invoke['session:kill']).not.toHaveBeenCalled();
    expect(handlers.send['session:input']).not.toHaveBeenCalled();
    expect(handlers.send['session:resize']).not.toHaveBeenCalled();
    expect(handlers.send['gate:decide']).not.toHaveBeenCalled();
  });

  it('올바른 요청은 검증된 값으로 처리기를 부르고 결과를 돌려준다', async () => {
    const { main, handles, ons } = fakeIpcMain();
    const handlers = stubHandlers();
    registerIpcHandlers(main, { isTrusted: () => true, handlers });
    await expect(Promise.resolve(handles.get('session:kill')!({}, { sessionId: 'pty-1' }))).resolves.toEqual({ channel: 'session:kill' });
    ons.get('session:input')!({}, { sessionId: 'pty-1', data: '\x1b[12;40R', source: 'terminal-reply' });
    expect(handlers.send['session:input']).toHaveBeenCalledWith({ sessionId: 'pty-1', data: '\x1b[12;40R', source: 'terminal-reply' });
  });

  it.each([
    ['chat:send', { sessionId: 's', parts: [{ type: 'text', text: 'hello' }], origin: 'chain' }],
    ['chat:send', { sessionId: 's', parts: [{ type: 'image', path: 'file.png', origin: 'kickoff' }] }],
    ['chat:history', { projectId: 'p', roleKey: 'role-0', beforeItemId: null, limit: 0 }],
    ['project:rules-write', { projectId: 'p', mode: 'single', fileName: '../GPT.md', content: '' }],
    ['project:rules-write', { projectId: 'p', mode: 'common', content: 'missing commonRules' }],
    ['project:plans-update', { projectId: 'p', plans: { claude: 'free', codex: 'plus', gemini: 'free' } }],
    ['project:roles-update', { projectId: 'p', roles: [] }],
    ['project:roles-update', { projectId: 'p', roles: [body] }],
    ['project:roles-update', { projectId: 'p', roles: [head, head] }],
    ['project:roles-update', { projectId: 'p', roles: [head, ...Array(30).fill(body)] }],
    ['project:roles-update', { projectId: 'p', roles: [{ ...head, dept: '연구\n' }] }],
    ['project:role-proposal-decide', { projectId: 'p', proposalId: 'new-dept', decision: 'auto' }],
    ['project:role-proposal-decide', { projectId: 'p', proposalId: 'new-dept\u0085', decision: 'reject' }],
    ['project:role-proposal-decide', { projectId: 'p', proposalId: 'new-dept', decision: 'accept', overrideRole: { ...body, source: 'user' } }],
    ['project:delete', { projectId: 'p', mode: 'trash' }],
    ['task:dispatch-confirm', { projectId: 'p', roleKey: 'role-1', taskId: 'TASK-029\n', selection: { model: 'm', effort: null } }],
    ['activity:summary', { projectId: '' }],
    ['activity:summary', { projectId: 'bad\nid' }],
    ['activity:summary', { days: 0 }],
    ['activity:summary', { days: 367 }],
    ['activity:summary', { days: 1.5 }],
    ['activity:summary', { limit: 20 }],
    ['project:bg-status', { projectId: 'p' }],
    ['settings:global-update', { patch: { planOverrides: { claude: 'free' } } }],
    ['settings:global-update', { patch: { planOverrides: { agy: 'free' } } }],
    ['settings:global-update', { patch: { planOverrides: null } }],
    ['quota:probe', { forceRefresh: 'true' }],
    ['settings:global-update', { patch: { quotaOverheatedMaxPct: 101 } }],
    ['settings:global-update', { patch: { officeSeasonMode: 'monsoon' } }],
    ['settings:global-update', { patch: { notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true, extra: true } } }],
  ])('%s 채널의 잘못된 요청은 처리기에 전달하지 않는다', async (channel, request) => {
    const { main, handles } = fakeIpcMain();
    const handlers = stubHandlers();
    registerIpcHandlers(main, { isTrusted: () => true, handlers });
    await expect(Promise.resolve(handles.get(channel)!({}, request))).rejects.toThrow();
    expect(handlers.invoke[channel]).not.toHaveBeenCalled();
  });

  it.each([
    ['session:create', { cli: 'codex', role: 'Head', cwd: 'C:/project', selection: null, roleKey: 'role-0', resumeMode: 'auto' }],
    ['chat:open', { projectId: 'p', roleKey: 'role-0', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: false }],
    ['project:rules-write', { projectId: 'p', mode: 'common', commonRules: '' }],
    ['project:plans-update', { projectId: 'p', plans: null }],
    ['project:roles-update', { projectId: 'p', roles: [head, body] }],
    ['project:role-proposal-decide', { projectId: 'p', proposalId: 'new-dept', decision: 'accept', overrideRole: body }],
    ['project:role-proposal-decide', { projectId: 'p', proposalId: 'new-dept', decision: 'reject' }],
    ['project:delete', { projectId: 'p', mode: 'unlist', confirmName: 'Exact Name' }],
    ['task:dispatch-confirm', { projectId: 'p', roleKey: 'role-1', taskId: 'TASK-029-R1', selection: { model: 'm', effort: null }, allowHighCost: true }],
    ['activity:summary', {}],
    ['activity:summary', { projectId: null, days: 366 }],
    ['activity:summary', { projectId: 'project-1', days: 1 }],
    ['project:bg-status', {}],
    ['settings:global-update', { patch: { planOverrides: { codex: 'plus', gemini: undefined } } }],
    ['settings:global-update', { patch: { planOverrides: {} } }],
    ['settings:global-update', { patch: { planOverrides: undefined } }],
    ['quota:probe', { forceRefresh: true }],
    ['settings:global-update', { patch: { theme: 'paper', defaultProjectsDir: '' } }],
    ['settings:global-update', { patch: { officeSeasonMode: 'christmas' } }],
  ])('%s 채널의 계약 요청을 원문 그대로 처리기에 전달한다', async (channel, request) => {
    const { main, handles } = fakeIpcMain();
    const handlers = stubHandlers();
    registerIpcHandlers(main, { isTrusted: () => true, handlers });
    await expect(Promise.resolve(handles.get(channel)!({}, request))).resolves.toEqual({ channel });
    expect(handlers.invoke[channel]).toHaveBeenCalledWith(request);
  });

  it('채팅 승인에는 계약에 정의된 필드와 결정값만 받는다', () => {
    const { main, ons } = fakeIpcMain();
    const handlers = stubHandlers();
    registerIpcHandlers(main, { isTrusted: () => true, handlers });
    const decide = ons.get('chat:approval-decide')!;
    const payload = { sessionId: 's', approvalId: 'a', decision: 'allow-once' };
    decide({}, { ...payload, source: 'user-click' });
    decide({}, { ...payload, decision: 'approve-all' });
    expect(handlers.send['chat:approval-decide']).not.toHaveBeenCalled();
    decide({}, payload);
    expect(handlers.send['chat:approval-decide']).toHaveBeenCalledExactlyOnceWith(payload);
  });
});

describe('terminal-reply 엄격 필터(DEC-33 ②)', () => {
  it('xterm DA/CPR/DSR 자동 응답만 통과한다', () => {
    for (const ok of ['\x1b[12;40R', '\x1b[?12;40R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[0n', '\x1b[1;1R\x1b[?1;2c']) {
      expect(isStrictTerminalReply(ok)).toBe(true);
    }
  });

  it('사용자 입력·다른 제어 시퀀스·섞인 문자열·과도한 길이는 거부한다', () => {
    for (const bad of [
      '',
      'ls -la\r',
      '\x03',
      '\x1b[2J',
      '\x1b[A',
      '\x1b]0;title\x07',
      '\x1b[12;40Rrm -rf .\r',
      'y\x1b[12;40R',
      '\x1b[?2026;2$y',
      '\x1bP!|00000000\x1b\\',
      '\x1b[12;40R'.repeat(Math.ceil(MAX_TERMINAL_REPLY_CHARS / 8) + 1),
      42,
      null,
    ]) {
      expect(isStrictTerminalReply(bad)).toBe(false);
    }
  });
});

describe('표시용 모델명 → 실제 CLI 모델 ID 정규화', () => {
  it('마법사 표시값을 CLI 모델 ID로 바꾸고 괄호 꼬리표를 떼어 낸다', () => {
    expect(toCliModelId('claude', 'Opus 5.5')).toBe('claude-opus-5-5');
    expect(toCliModelId('claude', 'Sonnet 5.5')).toBe('claude-sonnet-5-5');
    expect(toCliModelId('claude', 'Haiku 5.5')).toBe('claude-haiku-5-5');
    expect(toCliModelId('claude', 'claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(toCliModelId('codex', 'GPT-6.2 Sol')).toBe('gpt-6.2-sol');
    expect(toCliModelId('codex', 'GPT-6.2 Astra (Ultrafast)')).toBe('gpt-6.2-astra');
    expect(toCliModelId('codex', 'GPT-6 Luna / Mini (무료)')).toBe('gpt-6.2-mini');
    expect(toCliModelId('agy', 'gemini-4-neon (제한)')).toBe('gemini-4-neon');
    expect(toCliModelId('agy', 'gemini-4-hydrogen (무료)')).toBe('gemini-4-hydrogen');
  });

  it('형식을 만들 수 없는 값은 null', () => {
    expect(toCliModelId('claude', '')).toBeNull();
    expect(toCliModelId('claude', '   ')).toBeNull();
    expect(toCliModelId('codex', '--yolo')).toBeNull();
    expect(toCliModelId('agy', '모델')).toBeNull();
  });

  it('선택 전체를 정규화하고 effort는 C-01 SUPPORTED_EFFORTS 안에서만 허용한다', () => {
    expect(normalizeSelection('claude', null)).toBeNull();
    expect(normalizeSelection('claude', { model: '', effort: null })).toBeNull();
    expect(normalizeSelection('claude', { model: 'Opus 5.5', effort: 'High' })).toEqual({ model: 'claude-opus-5-5', effort: 'high' });
    expect(normalizeSelection('codex', { model: 'GPT-6.2 Sol', effort: 'extra high' })).toEqual({ model: 'gpt-6.2-sol', effort: 'xhigh' });
    expect(normalizeSelection('codex', { model: 'GPT-6.2 Sol', effort: 'max' })).toEqual({ model: 'gpt-6.2-sol', effort: 'max' });
    expect(() => normalizeSelection('codex', { model: 'GPT-6.2 Sol', effort: 'minimal' })).toThrow();
    expect(() => normalizeSelection('agy', { model: '모델', effort: null })).toThrow();
  });
});

describe('감사 로그: 메타데이터만(대화 본문 0바이트)', () => {
  let dir = '';
  beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-audit-')); });
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it('허용 키만 남기고 본문 성격의 필드는 버린다', () => {
    const chain = sanitizeAuditRecord({ kind: 'chain', at: '2026-12-11T00:00:00.000Z', gateId: 'g1', ruleId: 'G-02', choice: 'send', taskId: 'TASK-001', planRev: 3, text: '비밀 대화', proposedInput: 'TASK-001 진행해' });
    expect(chain).toEqual({ kind: 'chain', at: '2026-12-11T00:00:00.000Z', gateId: 'g1', ruleId: 'G-02', choice: 'send', taskId: 'TASK-001', planRev: 3 });
    const session = sanitizeAuditRecord({ kind: 'session', at: 'x', action: 'create', sessionId: 'pty-1', cli: 'claude', role: 'Head', data: 'rm -rf', markdown: '본문' });
    expect(session).toEqual({ kind: 'session', at: 'x', action: 'create', sessionId: 'pty-1', cli: 'claude', role: 'Head' });
    expect(sanitizeAuditRecord({ kind: 'other', text: 'x' })).toBeNull();
    expect(sanitizeAuditRecord('raw')).toBeNull();
  });

  it('JSONL로 차례대로 덧붙이고 상한을 넘으면 로테이션하며 본문은 남기지 않는다', async () => {
    const file = path.join(dir, 'audit.jsonl');
    const log = createAuditLog({ filePath: file, maxBytes: 400 });
    await log.write({ kind: 'session', at: 'a', action: 'create', sessionId: 'pty-1', cli: 'codex', role: 'Body', text: '대화 본문' });
    await log.write({ kind: 'chain', at: 'b', gateId: null, ruleId: 'A-1', choice: 'notify', taskId: 'TASK-002', planRev: 1 });
    for (let i = 0; i < 20; i += 1) await log.write({ kind: 'session', at: String(i), action: 'kill', sessionId: 'pty-1' });
    const names = (await readdir(dir)).filter((name) => name === 'audit.jsonl' || /^audit\.\d{8}-\d{6}(?:-\d+)?\.jsonl$/.test(name));
    const chunks: string[] = [];
    const records: unknown[] = [];
    for (const name of names.sort()) {
      const text = await readFile(path.join(dir, name), 'utf8');
      chunks.push(text);
      for (const line of text.trim().split('\n').filter(Boolean)) records.push(JSON.parse(line));
    }
    const joined = chunks.join('');
    expect(joined).not.toContain('대화 본문');
    expect(records[0]).toEqual({ kind: 'session', at: 'a', action: 'create', sessionId: 'pty-1', cli: 'codex', role: 'Body' });
    expect(records).toHaveLength(22);
    expect(Buffer.byteLength(await readFile(file, 'utf8'))).toBeLessThanOrEqual(400);
  });
});

describe('터미널 초점 보고 판정(TASK-020)', () => {
  it('초점 들어옴 ESC[I · 나감 ESC[O 만으로 이뤄진 입력만 초점 보고다', () => {
    for (const ok of ['\x1b[I', '\x1b[O', '\x1b[O\x1b[I', '\x1b[I\x1b[O\x1b[I']) expect(isTerminalFocusReport(ok)).toBe(true);
  });

  it('키 입력·다른 제어열·섞인 문자열·과도한 반복·문자열이 아닌 값은 초점 보고가 아니다', () => {
    for (const bad of ['', 'I', '\x1b[', '\x1b[A', '\x1b[Z', '\x1bOI', '\x1b[I\r', 'y\x1b[I', '\x1b[1I', '\x1b[I'.repeat(9), 42, null, undefined]) {
      expect(isTerminalFocusReport(bad)).toBe(false);
    }
  });
});
