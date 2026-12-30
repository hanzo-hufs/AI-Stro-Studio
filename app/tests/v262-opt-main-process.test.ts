/**
 * TASK-730(DEC-682): 2단계 최적화 묶음 B — 메인 프로세스 멈춤 제거 · 디스크 I/O · 콜드 스타트.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../contracts/cli-adapter';
import type { HubEvent } from '../contracts/hub-events';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type ChatTranscriptItem, type DriverStartRequest,
  type NormalizedChatEvent, type ProtocolSessionDriver,
} from '../contracts/protocol-engine';
import { createAdapterRegistry } from '../src/main/adapters/index';
import { ChatService } from '../src/main/chat';
import { ChatStore } from '../src/main/chat-store';
import { TranscriptAggregator } from '../src/main/chat-store/transcript-aggregator';
import { capTextBytes, MAX_TEXT_FIELD_BYTES, TRUNCATION_SUFFIX } from '../src/main/chat-store/validation';
import { watchHub } from '../src/main/hub-watcher';
import { runRollingArchive } from '../src/main/hub-watcher/rolling-archive';
import { digest, readStableHashed } from '../src/main/hub-watcher/stable-read';
import { createActivityStore } from '../src/main/projects/activity-store';
import { createGlobalSettings } from '../src/main/projects/global-settings';
import { ChatEventBus, type ChatEventInput } from '../src/main/protocol';
import {
  clearProviderApiKey, invalidateUserApiEnvCache, mergeLiveUserApiEnv, setProviderApiKey, warmUserApiEnvCache,
} from '../src/main/protocol/core/api-token-env';
import { PtySessionManager } from '../src/main/pty/session-manager';
import { CWD, makeDeps } from './unit/adapters/fake-deps';
import { createFakeSpawn } from './unit/pty/fake-pty';

const reg = vi.hoisted(() => ({
  values: new Map<string, string>(),
  sync: 0,
  async: 0,
  fail: false,
  /** 채워 두면 비동기 조회의 응답을 여기에 붙잡아 둔다. */
  held: null as (() => void)[] | null,
}));
const files = vi.hoisted(() => ({ reads: [] as string[], writes: [] as string[], active: 0, peak: 0, failRead: '' }));

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  const isReg = (file: string) => /reg\.exe$/i.test(file);
  const dump = () => ['', 'HKEY_CURRENT_USER\\Environment', '    Path    REG_EXPAND_SZ    C:\\bin',
    ...[...reg.values].map(([name, value]) => `    ${name}    REG_SZ    ${value}`), ''].join('\r\n');
  return {
    ...actual,
    execFileSync: (file: string, args: readonly string[], options: never) => {
      if (!isReg(file)) return actual.execFileSync(file, args, options);
      if (args[0] === 'add') { reg.values.set(args[3]!, args[7]!); return ''; }
      if (args[0] === 'delete') { reg.values.delete(args[3]!); return ''; }
      reg.sync += 1;
      if (reg.fail) throw new Error('reg timeout');
      return dump();
    },
    execFile: (file: string, args: readonly string[], options: never, callback: (error: Error | null, stdout: string) => void) => {
      if (!isReg(file)) return actual.execFile(file, args, options, callback as never);
      reg.async += 1;
      const stdout = dump();
      const reply = () => callback(null, stdout);
      if (reg.held === null) queueMicrotask(reply);
      else reg.held.push(reply);
      return undefined;
    },
  };
});

vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  const track = async <T>(target: unknown, work: () => Promise<T>): Promise<T> => {
    files.reads.push(path.basename(String(target)));
    if (files.failRead !== '' && String(target).endsWith(files.failRead)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    files.active += 1;
    files.peak = Math.max(files.peak, files.active);
    try { return await work(); } finally { files.active -= 1; }
  };
  return {
    ...actual,
    readFile: (target: never, options: never) => track(target, () => actual.readFile(target, options)),
    open: (target: never, ...rest: never[]) => track(target, () => actual.open(target, ...rest)),
    rename: async (from: string, to: string) => { files.writes.push(path.basename(to)); return actual.rename(from, to); },
  };
});

let root: string;
const cleanups: (() => Promise<unknown>)[] = [];
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aistro-opt-main-'));
  Object.assign(reg, { sync: 0, async: 0, fail: false, held: null });
  reg.values.clear();
  Object.assign(files, { reads: [], writes: [], active: 0, peak: 0, failRead: '' });
  invalidateUserApiEnvCache();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rm(root, { recursive: true, force: true });
});

describe('api-token-env 레지스트리 캐시', () => {
  const merge = (env: Record<string, string> = {}) => mergeLiveUserApiEnv(env, { platform: 'win32' });

  it('7개 키를 1회 조회로 읽고, 캐시가 유효하면 다시 실행하지 않으며, 30초 뒤에는 새로 읽는다', () => {
    vi.useFakeTimers();
    reg.values.set('ANTHROPIC_API_KEY', 'fixture-claude').set('GOOGLE_API_KEY', 'fixture-google').set('OTHER_SECRET', 'x');
    expect(merge()).toEqual({ ANTHROPIC_API_KEY: 'fixture-claude', GOOGLE_API_KEY: 'fixture-google' });
    reg.values.set('OPENAI_API_KEY', 'fixture-openai');
    vi.advanceTimersByTime(29_999);
    expect(merge()).not.toHaveProperty('OPENAI_API_KEY');
    expect(reg.sync).toBe(1);
    vi.advanceTimersByTime(1);
    expect(merge()).toHaveProperty('OPENAI_API_KEY', 'fixture-openai');
    expect(reg.sync).toBe(2);
  });

  it('비동기 워밍 뒤에는 동기 조회가 0회이고, 동시에 불러도 한 번만 실행한다', async () => {
    reg.values.set('XAI_API_KEY', 'fixture-grok');
    await Promise.all([warmUserApiEnvCache('win32'), warmUserApiEnvCache('win32')]);
    expect(merge()).toEqual({ XAI_API_KEY: 'fixture-grok' });
    await warmUserApiEnvCache('win32');
    await warmUserApiEnvCache('linux');
    expect(reg).toMatchObject({ sync: 0, async: 1 });
  });

  it('키를 저장·삭제하면 캐시를 바로 버린다', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(merge()).toEqual({});
    expect(setProviderApiKey('codex', 'fixture-new', { platform: 'win32', env }).ok).toBe(true);
    expect(merge()).toEqual({ OPENAI_API_KEY: 'fixture-new' });
    expect(clearProviderApiKey('codex', { platform: 'win32', env })).toMatchObject({ ok: true, detected: false });
    expect(merge()).toEqual({});
  });

  it('저장 전에 시작한 비동기 조회의 옛 결과가 캐시를 덮지 않는다', async () => {
    reg.held = [];
    const warming = warmUserApiEnvCache('win32');
    setProviderApiKey('claude', 'fixture-after', { platform: 'win32', env: {} });
    invalidateUserApiEnvCache();
    for (const reply of reg.held) reply();
    await warming;
    expect(merge()).toEqual({ ANTHROPIC_API_KEY: 'fixture-after' });
  });

  it('조회 실패는 캐시하지 않고, 이미 모든 키가 있으면 조회하지 않는다', () => {
    reg.values.set('OPENAI_API_KEY', 'fixture-openai');
    reg.fail = true;
    expect(merge()).toEqual({});
    reg.fail = false;
    expect(merge()).toEqual({ OPENAI_API_KEY: 'fixture-openai' });
    invalidateUserApiEnvCache();
    const before = reg.sync;
    merge(Object.fromEntries(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'XAI_API_KEY',
      'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'].map(name => [name, 'set'])));
    expect(reg.sync).toBe(before);
  });
});

describe('rolling-archive 읽기 생략', () => {
  const statusText = (count: number) => ['| 작업 ID | AI | 상태 |', '| :--- | :--- | :--- |',
    ...Array.from({ length: count }, (_, i) => `| \`TASK-${String(i + 1).padStart(3, '0')}\` | \`claude\` | \`검수완료\` |`)].join('\n');
  async function plan(count: number) {
    const dir = path.join(root, '_ai_hub', '00_plan');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'STATUS.md'), statusText(count));
    await writeFile(path.join(dir, 'STATUS_ARCHIVE.md'), '| `TASK-900` | `claude` | `검수완료` |\n');
    files.reads = [];
    return dir;
  }
  const run = () => runRollingArchive({ projectDir: root, isHeadIdle: true });

  it('옮길 행이 없으면 아카이브를 읽지 않고, 활성 파일이 그대로면 활성 파일도 다시 읽지 않는다', async () => {
    const dir = await plan(30);
    expect(await run()).toEqual({ skipped: false, statusMoved: 0, decisionsMoved: 0 });
    expect(files.reads).toEqual(['STATUS.md']);
    await run();
    expect(files.reads).toEqual(['STATUS.md']);
    const later = new Date(Date.now() + 5_000);
    await utimes(path.join(dir, 'STATUS.md'), later, later);
    await run();
    expect(files.reads).toEqual(['STATUS.md', 'STATUS.md']);
  });

  it('옮길 행이 생기면 아카이브를 먼저 쓰고 활성 파일을 줄이며 기존 기록을 지킨다', async () => {
    const dir = await plan(30);
    await run();
    await writeFile(path.join(dir, 'STATUS.md'), statusText(33));
    files.writes = [];
    expect(await run()).toMatchObject({ skipped: false, statusMoved: 3 });
    expect(files.writes).toEqual(['STATUS_ARCHIVE.md', 'STATUS.md']);
    const archive = await readFile(path.join(dir, 'STATUS_ARCHIVE.md'), 'utf8');
    for (const id of ['TASK-900', 'TASK-001', 'TASK-002', 'TASK-003']) expect(archive).toContain(id);
    expect(await readFile(path.join(dir, 'STATUS.md'), 'utf8')).not.toContain('TASK-003');
  });

  it('아카이브가 잠겨 읽지 못하면 두 파일을 모두 그대로 둔다', async () => {
    const dir = await plan(33);
    files.failRead = 'STATUS_ARCHIVE.md';
    files.writes = [];
    await expect(run()).rejects.toMatchObject({ code: 'EBUSY' });
    files.failRead = '';
    expect(files.writes).toEqual([]);
    expect(await readFile(path.join(dir, 'STATUS.md'), 'utf8')).toBe(statusText(33));
    expect(await run()).toMatchObject({ statusMoved: 3 });
  });
});

describe('hub-watcher 초기 스캔', () => {
  it('파일 동시 읽기를 8개로 제한하고 모든 보고서를 전달한다', async () => {
    const dir = path.join(root, '_ai_hub', 'claude', 'reports');
    await mkdir(dir, { recursive: true });
    const ids = Array.from({ length: 40 }, (_, i) => `TASK-${100 + i}`);
    await Promise.all(ids.map(id => writeFile(path.join(dir, `${id}_report.md`), `# ${id}\n\n<!-- REPORT-COMPLETE: ${id} -->\n`)));
    Object.assign(files, { reads: [], peak: 0 });
    const events: HubEvent[] = [];
    const watcher = watchHub({ root, onEvent: event => events.push(event) });
    cleanups.push(() => watcher.close());
    await vi.waitFor(() => expect(watcher.isInitialScanning?.()).toBe(false), { timeout: 10_000, interval: 20 });
    const seen = new Set(events.flatMap(event => event.type === 'report.state' ? [event.taskId] : []));
    expect([...seen].sort()).toEqual(ids);
    expect(files.reads.filter(name => name.endsWith('_report.md')).length).toBeGreaterThanOrEqual(80);
    expect(files.peak).toBeGreaterThan(1);
    expect(files.peak).toBeLessThanOrEqual(8);
  }, 15_000);

  it('readStableHashed는 두 번 읽어 확인한 내용의 해시를 함께 돌려준다', async () => {
    let reads = 0;
    const result = await readStableHashed(async () => { reads += 1; return Buffer.from('내용'); });
    expect(reads).toBe(2);
    expect(result.hash).toBe(digest(result.bytes));
    // 호출한 쪽이 해시를 다시 만들지 않는다.
    expect(readFileSync(path.resolve(__dirname, '../src/main/hub-watcher/index.ts'), 'utf8')).not.toMatch(/\bdigest\(/);
  });
});

describe('activity-store 여유 절삭', () => {
  it('10,000줄을 넘으면 8,000줄로 줄이고 다음 기록은 한 줄만 덧붙인다', async () => {
    const store = createActivityStore({ userDataDir: root });
    const input = { projectId: 'p', projectName: 'P', cli: 'claude', dept: '개발', kind: 'turn.completed',
      taskId: null, inputTokens: 1, outputTokens: 1 } as const;
    const first = await store.record(input);
    const file = path.join(root, 'activity', 'events.jsonl');
    await writeFile(file, Array.from({ length: 10_000 }, (_, i) => JSON.stringify({ ...first, id: `old-${i}` })).join('\n') + '\n');
    files.writes = [];
    const over = await store.record(input);
    let lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(8_000);
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: 'old-2001' });
    expect(JSON.parse(lines.at(-1)!)).toEqual(over);
    await store.record(input);
    await store.record(input);
    lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(8_002);
    expect(files.writes).toEqual(['events.jsonl']);
  });
});

describe('global-settings 캐시', () => {
  it('파일이 그대로면 다시 읽지 않고, 저장·외부 변경은 바로 반영하며, 돌려준 객체를 고쳐도 캐시가 안 바뀐다', async () => {
    const store = createGlobalSettings({ userDataDir: root });
    await store.update({ patch: { terminalFontSize: 18 } });
    const first = await store.read();
    files.reads = [];
    (first.settings as { terminalFontSize: number }).terminalFontSize = 99;
    expect((await store.read()).settings.terminalFontSize).toBe(18);
    expect(files.reads).toEqual([]);
    await store.update({ patch: { terminalFontSize: 19 } });
    expect((await store.read()).settings.terminalFontSize).toBe(19);
    // 다른 인스턴스가 같은 크기로 저장해도 알아챈다.
    await createGlobalSettings({ userDataDir: root }).update({ patch: { terminalFontSize: 17 } });
    expect((await store.read()).settings.terminalFontSize).toBe(17);
  });

  it('손상된 파일은 캐시하지 않아 복구 표시가 계속 나온다', async () => {
    const store = createGlobalSettings({ userDataDir: root });
    await store.update({ patch: { terminalFontSize: 18 } });
    await store.read();
    await writeFile(path.join(root, 'settings.json'), '{깨짐');
    expect(await store.read()).toMatchObject({ recoveredFromCorrupt: true });
    expect(await store.read()).toMatchObject({ recoveredFromCorrupt: true });
    expect((await readdir(root)).filter(name => name.includes('.corrupt-'))).toHaveLength(1);
  });
});

describe('transcript-aggregator 증분 누적', () => {
  const base = { sessionId: 's', turnId: 't', at: '2026-12-31T00:00:00Z' };
  async function collect(deltas: readonly string[], type: 'text.delta' | 'thinking.delta' = 'text.delta'): Promise<string> {
    const items: ChatTranscriptItem[] = [];
    const aggregator = new TranscriptAggregator(async item => { items.push(item); });
    let seq = 0;
    for (const delta of deltas) {
      seq += 1;
      await aggregator.accept(type === 'text.delta' ? { ...base, seq, type, messageId: 'm', delta }
        : { ...base, seq, type, messageId: 'm', delta, summarized: false, estimatedTokens: null });
    }
    await aggregator.accept({ ...base, seq: seq + 1, type: 'turn.completed', stopReason: 'end_turn', usage: null });
    const [item] = items;
    if (item?.kind === 'assistant') return item.markdown;
    if (item?.kind === 'thinking') return item.text;
    throw new Error('글 항목이 없습니다.');
  }
  /** 최적화 전 구현: 조각마다 전체를 다시 검사한다. */
  const previous = (deltas: readonly string[]) => deltas.reduce((text, delta, index) =>
    index > 0 && text.endsWith(TRUNCATION_SUFFIX) ? text : capTextBytes(text + delta, MAX_TEXT_FIELD_BYTES), '');

  it('상한 앞뒤의 바이트·서로게이트 경계에서 이전 구현과 결과가 같다', async () => {
    const fill = (bytes: number) => 'a'.repeat(bytes);
    const [high, low] = ['😀'[0]!, '😀'[1]!];
    const cases: string[][] = [
      [fill(MAX_TEXT_FIELD_BYTES - 1), 'b'],
      [fill(MAX_TEXT_FIELD_BYTES), '', 'b', 'c'],
      [fill(MAX_TEXT_FIELD_BYTES - 4), high, low],
      [fill(MAX_TEXT_FIELD_BYTES - 3), high, low, '뒤'],
      [fill(MAX_TEXT_FIELD_BYTES - 6), high, high, low],
      ['가'.repeat(Math.floor(MAX_TEXT_FIELD_BYTES / 3)), '나', '다'],
      ['😀'.repeat(MAX_TEXT_FIELD_BYTES / 4), '😀'],
      ['앞', TRUNCATION_SUFFIX.slice(0, 5), TRUNCATION_SUFFIX.slice(5), '무시'],
      [TRUNCATION_SUFFIX, '무시'],
      [fill(MAX_TEXT_FIELD_BYTES + 10), 'b'],
      [low, high, low, '', '끝'],
    ];
    for (const deltas of cases) {
      const expected = previous(deltas);
      // 큰 문자열의 차이를 출력하면 시험이 멈추므로 같은지 여부만 본다.
      expect(await collect(deltas) === expected).toBe(true);
      expect(await collect(deltas, 'thinking.delta') === expected).toBe(true);
    }
  });

  it('조각마다 드는 검사량이 쌓인 길이에 비례해 늘지 않는다', async () => {
    const measured = vi.spyOn(Buffer, 'byteLength');
    try {
      const deltas = Array.from({ length: 20_000 }, (_, i) => `조각 ${i % 10} `);
      expect(await collect(deltas) === deltas.join('')).toBe(true);
      const scanned = measured.mock.calls.reduce((sum, [value]) => sum + (typeof value === 'string' ? value.length : 0), 0);
      expect(scanned).toBeLessThanOrEqual(deltas.join('').length + 1_000);
    } finally {
      measured.mockRestore();
    }
  });
});

describe('PTY 종료 세션 정리', () => {
  it('종료 뒤 유예 시간에는 다시 읽을 수 있고, 지나면 버퍼와 함께 지운다', async () => {
    vi.useFakeTimers();
    const fake = createFakeSpawn();
    const manager = new PtySessionManager({ spawn: fake.spawn, killTree: async () => undefined, adapters: createAdapterRegistry(makeDeps()) });
    const open = () => manager.create({ cli: 'claude', role: 'Body', cwd: CWD, selection: null, sessionRef: null }).id;
    const ended = open();
    const alive = open();
    fake.ptys[0]!.emitData('마지막 출력');
    fake.ptys[0]!.emitExit(0);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(manager.get(ended)?.state).toBe('EXITED');
    expect(manager.replay(ended, 0)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.list().map(session => session.id)).toEqual([alive]);
    expect(manager.replay(ended, 0)).toEqual([]);
    await manager.kill(ended);
    await manager.disposeAll();
  });
});

describe('chat-service 체크포인트 상한', () => {
  const MIB = 1024 * 1024;
  async function chatHarness() {
    let emit: (event: ChatEventInput) => void = () => undefined;
    let turn = 0;
    const audits: Readonly<Record<string, unknown>>[] = [];
    const createDriver = (cli: CliId) => {
      const engine = PROTOCOL_ENGINE_BY_CLI[cli];
      const listeners = new Set<(event: NormalizedChatEvent) => void>();
      return {
        cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
        async start(request: DriverStartRequest) {
          const bus = new ChatEventBus({ sessionId: request.sessionId });
          bus.on(event => { for (const listener of listeners) listener(event); });
          emit = event => { bus.emit(event); };
          const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'demo', effort: null };
          emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
          return result;
        },
        onEvent(listener: (event: NormalizedChatEvent) => void) { listeners.add(listener); return () => listeners.delete(listener); },
        loadHistory: async () => [],
        async sendTurn(_parts: unknown, origin: 'user') {
          turn += 1;
          emit({ type: 'user.message', turnId: `t${turn}`, origin, text: `요청 ${turn}`, attachments: [] });
          emit({ type: 'turn.started', turnId: `t${turn}`, origin });
          return { accepted: true, turnId: `t${turn}` };
        },
        interrupt: async () => undefined, decideApproval: async () => true, setModel: async () => true, setPermissionMode: async () => true,
        close: async (reason: 'user-closed') => { emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); },
      } as unknown as ProtocolSessionDriver;
    };
    const service = new ChatService({
      store: new ChatStore(path.join(root, 'store')), homeDir: root, fileExists: async () => true, createDriver,
      getProject: async () => ({ dirPath: root, isNew: false }),
      terminal: { create: () => { throw new Error('사용하지 않음'); }, kill: async () => undefined, get: () => undefined },
      push: () => undefined, audit: record => { audits.push(record); },
    });
    cleanups.push(() => service.dispose());
    const { sessionId } = await service.open({ projectId: 'p', roleKey: 'role-0', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true });
    /** 한 턴에서 파일들을 고친다. 편집 알림이 실제 쓰기보다 먼저 온다. */
    const edit = async (names: readonly string[]) => {
      expect((await service.send(sessionId!, [{ type: 'text', text: '고쳐줘' }])).accepted).toBe(true);
      for (let i = 0; i < names.length; i += 20) {
        emit({ type: 'tool.started', turnId: `t${turn}`, toolCallId: `tool-${turn}-${i}`, kind: 'edit', name: 'Edit', title: '편집', input: '',
          paths: names.slice(i, i + 20), parentToolCallId: null, subagentLabel: null });
      }
      await Promise.all(names.map(name => writeFile(path.join(root, name), 'changed')));
      emit({ type: 'turn.completed', turnId: `t${turn}`, stopReason: 'end_turn', usage: null });
    };
    return { edit, audits, undo: (targetTurnId: string) => service.undo({ projectId: 'p', roleKey: 'role-0', revertFiles: true, targetTurnId }) };
  }
  const seed = (prefix: string, count: number) => Promise.all(Array.from({ length: count }, async (_, i) => {
    await writeFile(path.join(root, `${prefix}${i}.bin`), Buffer.alloc(2 * MIB, prefix));
    return `${prefix}${i}.bin`;
  }));

  it('합계가 32 MiB를 넘으면 가장 오래된 턴의 백업부터 버리고 최근 턴은 그대로 복원한다', async () => {
    const h = await chatHarness();
    const [a, b, c] = [await seed('a', 6), await seed('b', 6), await seed('c', 6)];
    await h.edit(a);
    await h.edit(b);
    await h.edit(c);
    const undone = await h.undo('t1');
    expect(undone.ok).toBe(true);
    expect([...undone.revertedFiles].sort()).toEqual([...b, ...c]);
    expect((await stat(path.join(root, c[0]!))).size).toBe(2 * MIB);
    expect(await readFile(path.join(root, a[0]!), 'utf8')).toBe('changed');
  });

  it('한 턴이 혼자 상한을 채우면 넘는 파일만 건너뛰고 감사에 남긴다', async () => {
    const h = await chatHarness();
    const names = await seed('d', 18);
    await h.edit(names);
    expect((await h.undo('t1')).revertedFiles).toHaveLength(16);
    expect(h.audits.filter(record => record.action === 'undo-backup-skipped')).toHaveLength(2);
  });
});

describe('콜드 스타트 배선', () => {
  const source = (name: string) => readFileSync(path.resolve(__dirname, '../src/main', name), 'utf8');

  it('패키지 앱의 기본 메뉴 해제가 whenReady보다 먼저다', () => {
    const index = source('index.ts');
    const early = index.indexOf('if (app.isPackaged) Menu.setApplicationMenu(null);');
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(index.indexOf('app.whenReady()'));
  });

  it('첫 모델 조회는 창 로드 뒤에 예약하고 종료 때 취소한다', () => {
    const index = source('index.ts');
    expect(index.slice(index.indexOf("once('did-finish-load', () => {\n    if (isSmoke) return;"))).toContain('scheduleModelCatalogRefresh()');
    const services = source('ipc/app-services.ts');
    expect(services).not.toMatch(/^\s*refreshModelCatalog\(\);/m);
    expect(services).toContain('clearTimeout(modelCatalogStartTimer)');
  });

  it('드라이브 백업과 오피스 파서를 정적으로 불러오지 않는다', () => {
    const services = source('ipc/app-services.ts');
    expect(services).not.toMatch(/^import .*(?:drive-backup|office-parsers)/m);
    expect(services).toContain("await import('../drive-backup/index.js')");
  });
});
