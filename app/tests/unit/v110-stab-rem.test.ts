/**
 * TASK-400 v1.10.0 Wave 1-E — 잔여 독립 모듈 안정화 회귀 테스트.
 * adapters/ · setup/{installer,diagnose}.ts · quota/ · projects/{organization,rules,restructure,global-settings}.ts · preview/{safe-path,office-parsers}.ts
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRoleSpec, ProjectSummary } from '../../contracts/ipc-channels';
import { parseAgyUsage } from '../../src/main/adapters/agy-usage';
import { newestFile } from '../../src/main/adapters/base';
import { createClaudeAdapter } from '../../src/main/adapters/claude';
import { createCodexAdapter } from '../../src/main/adapters/codex';
import { AdapterError, wrapForWindows } from '../../src/main/adapters/common';
import type { AdapterFs } from '../../src/main/adapters/types';
import { createAssetRegistry } from '../../src/main/preview/asset-registry';
import { readZipEntries, parseXlsxBuffer } from '../../src/main/preview/office-parsers';
import { readPreviewFile, readPreviewAsset } from '../../src/main/preview/safe-path';
import { createGlobalSettings } from '../../src/main/projects/global-settings';
import { readRestructureHistory, restructureHistoryPath, createRestructureService } from '../../src/main/projects/restructure';
import { readProjectRules, writeProjectRules } from '../../src/main/projects/rules';
import { diagnoseSetup } from '../../src/main/setup/diagnose';
import { createSetupInstaller } from '../../src/main/setup/installer';
import { probeDeepSeekQuota } from '../../src/main/quota/deepseek-quota';
import { makeDeps } from './adapters/fake-deps';

const mockFs = vi.hoisted(() => ({
  locked: new Set<string>(),
  failOnce: new Map<string, number>(),
  lockCounter: new Map<string, number>(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const keyOf = (target: unknown): string | null =>
    typeof target === 'string' ? path.resolve(target).toLowerCase() : null;
  const busy = () => Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
  return {
    ...actual,
    readFile: ((target: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      const key = keyOf(target);
      if (key !== null) {
        if (mockFs.locked.has(key)) return Promise.reject(busy());
        const remaining = mockFs.failOnce.get(key) ?? 0;
        if (remaining > 0) {
          mockFs.failOnce.set(key, remaining - 1);
          return Promise.reject(busy());
        }
      }
      return actual.readFile(target, options as never);
    }) as typeof actual.readFile,
  };
});

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
const servers: Server[] = [];

afterEach(async () => {
  mockFs.locked.clear();
  mockFs.failOnce.clear();
  mockFs.lockCounter.clear();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe('REQ-1 adapters · setup · quota 잔여 안정화', () => {
  it('AC-01 wrapForWindows: 공백·메타문자·빈 인자를 사유와 함께 거부한다 (CRASH-A12)', () => {
    const call = (arg: string) => {
      try {
        wrapForWindows('C:\\npm\\codex.cmd', [arg], 'cmd.exe');
        return null;
      } catch (error) {
        return error as AdapterError;
      }
    };
    expect(call('C:\\My Projects\\app')).toMatchObject({ code: 'UNSAFE_COMMAND', message: expect.stringContaining('공백 포함') });
    expect(call('a&calc')).toMatchObject({ code: 'UNSAFE_COMMAND', message: expect.stringContaining('메타문자 포함') });
    expect(call('')).toMatchObject({ code: 'UNSAFE_COMMAND', message: expect.stringContaining('빈 인자') });
    // .exe는 감싸지 않으므로 그대로 통과한다.
    expect(wrapForWindows('C:\\bin\\agy.exe', ['C:\\My Projects'], 'cmd.exe')).toEqual({ command: 'C:\\bin\\agy.exe', args: ['C:\\My Projects'] });
  });

  it('AC-02 adapters: 손상·잠금 fs 오류와 cmd 메타문자 경로가 예외로 새지 않는다', async () => {
    const throwingFs: AdapterFs = {
      readdir: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); },
      mtimeMs: async () => { throw new Error('stat 실패'); },
      exists: async () => false,
      readFirstLine: async () => { throw new Error('read 실패'); },
    };
    expect(await newestFile(throwingFs, 'C:\\dir', () => true)).toBeNull();
    // mtimeMs가 일부만 실패해도 나머지 파일에서 고른다.
    const partialFs: AdapterFs = {
      ...throwingFs,
      readdir: async () => ['a.jsonl', 'b.jsonl'],
      mtimeMs: async (file) => { if (file.endsWith('a.jsonl')) throw new Error('stat 실패'); return 10; },
    };
    expect(await newestFile(partialFs, 'C:\\dir', (name) => name.endsWith('.jsonl'))).toBe(path.join('C:\\dir', 'b.jsonl'));
    // codex rolled child 조회가 readdir/readFirstLine에서 던져도 locate는 null로 끝난다.
    const codexDeps = { ...makeDeps(), fs: throwingFs };
    expect(await createCodexAdapter(codexDeps).transcript.locate('C:\\work', null)).toBeNull();
    // .cmd 경로에 cmd 메타문자가 있으면 probeVersion이 던지지 않고 실패 표식을 남긴다.
    const claudeDeps = makeDeps({ resolveExecutable: () => 'C:\\a&b\\claude.cmd' });
    const probed = await createClaudeAdapter(claudeDeps).probeVersion();
    expect(probed.exitCode).toBeNull();
    expect(probed.version?.startsWith('AI-STRO-PROBE-FAIL:')).toBe(true);
    expect(claudeDeps.calls).toHaveLength(0);
  });

  it('AC-03 parseAgyUsage: BOM·비문자열·비정상 JSON에서 예외 없이 null 또는 정상 요약을 돌려준다', () => {
    expect(parseAgyUsage(undefined as unknown as string)).toBeNull();
    expect(parseAgyUsage('{"command":{"name":"usage","data":{"groups":"nope"}}}')).toBeNull();
    const body = JSON.stringify({ status: 'ok', command: { name: 'usage', data: { groups: [{ name: 'g', description: 'Models within this group: a, b', buckets: [{ id: 'b1', name: 'n', window: '5h', remaining_fraction: 0.5 }] }] } } });
    const parsed = parseAgyUsage(`\uFEFF${body}`);
    expect(parsed?.groups[0]?.models).toEqual(['a', 'b']);
    expect(parsed?.groups[0]?.buckets[0]?.remainingFraction).toBe(0.5);
  });

  it('AC-04 setup installer: 진행 콜백 예외·빈 버전·실패 뒤 잠금 해제를 안전 처리한다', async () => {
    const run = vi.fn(async () => ({ exitCode: 0, stdout: '' }));
    const progress = vi.fn();
    const api = createSetupInstaller({ run, login: vi.fn(), verify: async () => '  ', onProgress: progress });
    expect(await api.install('codex', true)).toMatchObject({ ok: false, version: null, message: '설치 또는 버전 확인에 실패했습니다.' });
    // 실패해도 installing 잠금이 풀려 다음 설치가 진행된다.
    const second = createSetupInstaller({ run: async () => { throw new Error('runner 실패'); }, login: vi.fn(), verify: async () => '1.0.0', onProgress: progress });
    expect((await second.install('codex', true)).ok).toBe(false);
    expect((await second.install('codex', true)).ok).toBe(false);
    // 실패 단계 emit가 던져도 결과는 고정 실패 응답으로 반환된다.
    const throwingProgress = createSetupInstaller({
      run, login: vi.fn(), verify: async () => '1.0.0',
      onProgress: (event) => { if (event.phase === 'failed' || event.phase === 'starting') throw new Error('창 닫힘'); },
    });
    await expect(throwingProgress.install('codex', true)).resolves.toMatchObject({ ok: false, version: null, message: '설치 또는 버전 확인에 실패했습니다.' });
  });

  it('AC-05 diagnose: 비정상 stdout·NaN 시각·locate 예외에서도 던지지 않고 안전 결과를 만든다', async () => {
    const locate = async (id: string) => (id === 'git' ? path.resolve('bin', 'git.exe') : null);
    const run = async () => ({ exitCode: 0, stdout: 42 as unknown as string });
    const result = await diagnoseSetup({ locate, run, bundledGit: path.resolve('vendor', 'git.exe'), now: () => Number.NaN });
    expect(result.tools.find((tool) => tool.id === 'git')).toMatchObject({ installed: true, version: null });
    expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
    const failed = await diagnoseSetup({
      locate: async () => { throw new Error('탐색 실패'); },
      run: async () => { throw new Error('실행 실패'); },
      locateGrok: async () => { throw new Error('grok 탐색 실패'); },
      now: () => 0,
    });
    expect(failed.tools.every((tool) => !tool.installed)).toBe(true);
    expect(failed.grok).toEqual({ installed: false, version: null });
  });

  it('AC-06 quota/deepseek-quota: 동시 probe는 하나의 요청으로 병합되고 완료 뒤에는 다시 조회한다', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '5.00', granted_balance: '0', topped_up_balance: '5.00' }] }));
      }, 30);
    });
    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => { server.once('listening', () => resolve()); });
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/user/balance`;
    const deps = { env: { DEEPSEEK_API_KEY: 'sk-test-fake-key-0001' }, claudeInstalled: true, balanceUrl: url, now: () => new Date('2026-12-20T00:00:00.000Z') };
    const [first, second] = await Promise.all([probeDeepSeekQuota(deps), probeDeepSeekQuota(deps)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ loggedIn: true, condition: 'fresh', rawPlanLabel: '잔액 약 $5.00 (17%)' });
    expect(hits).toBe(1);
    await probeDeepSeekQuota(deps);
    expect(hits).toBe(2);
  });
});

describe('REQ-2 projects · preview 잔여 안정화', () => {
  it('AC-07 global-settings: EBUSY 잠금 중 빈 기본값 덮어쓰기를 막고 일시 잠금은 재시도로 복구한다', async () => {
    const dir = await makeTempDir('aistro-gs-');
    const file = path.join(dir, 'settings.json');
    const initial = createGlobalSettings({ userDataDir: dir });
    const stored = { ...(await initial.read()).settings, theme: 'paper' as const, terminalFontSize: 18 };
    await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
    const key = path.resolve(file).toLowerCase();
    const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

    // 일시 잠금 1회 → 재시도 후 기존 값 위에 병합한다.
    mockFs.failOnce.set(key, 1);
    const settings = createGlobalSettings({ userDataDir: dir });
    const merged = await settings.update({ patch: { terminalFontSize: 20 } });
    expect(merged.ok).toBe(true);
    expect(merged.settings).toMatchObject({ theme: 'paper', terminalFontSize: 20 });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ theme: 'paper', terminalFontSize: 20 });

    // 지속 잠금 → 저장을 거부하고 기존 파일을 기본값으로 덮지 않는다.
    mockFs.locked.add(key);
    const blocked = await settings.update({ patch: { theme: 'nocturne' } });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('잠겨');
    expect(JSON.parse(await realFs.readFile(file, 'utf8'))).toMatchObject({ theme: 'paper', terminalFontSize: 20 });
    mockFs.locked.clear();

    // 알림 콜백 예외는 저장 성공을 뒤집지 않는다.
    const throwing = createGlobalSettings({ userDataDir: dir, onThemeChanged: () => { throw new Error('렌더러 없음'); }, onError: vi.fn() });
    const saved = await throwing.update({ patch: { theme: 'nocturne' } });
    expect(saved.ok).toBe(true);
    expect(saved.settings.theme).toBe('nocturne');
  });

  it('AC-08 rules: 손상된 UTF-8 규칙 파일을 격리하고 동시 읽기·쓰기를 직렬화한다', async () => {
    const root = await makeTempDir('aistro-rules-');
    await writeFile(path.join(root, 'START.md'), Buffer.from([0xff, 0xfe, 0xff, 0x00]));
    await writeFile(path.join(root, 'GPT.md'), '# Codex 원본\n', 'utf8');
    const read = await readProjectRules(root);
    expect(read.files['START.md']).toBeNull();
    expect(read.files['GPT.md']).toBe('# Codex 원본\n');
    expect(read.files['GEMINI.md']).toBeNull();

    const writes = await Promise.all([
      writeProjectRules(root, { projectId: 'p1', mode: 'single', fileName: 'CLAUDE.md', content: '첫 번째\n' }),
      writeProjectRules(root, { projectId: 'p1', mode: 'single', fileName: 'CLAUDE.md', content: '두 번째\n' }),
    ]);
    expect(writes.every((names) => names[0] === 'CLAUDE.md')).toBe(true);
    expect(['첫 번째\n', '두 번째\n']).toContain(await readFile(path.join(root, 'CLAUDE.md'), 'utf8'));
    // START.md 이진 파일은 쓰기 전 읽기 단계에서 손상 오류를 전파한다.
    await expect(writeProjectRules(root, { projectId: 'p1', mode: 'single', fileName: 'START.md', content: '고치기' })).rejects.toThrow();
  });

  it('AC-09 restructure: 기록 읽기 일시 잠금은 빈 기록으로 덮지 않고, 조회 예외는 거부 응답으로 환원한다', async () => {
    const dir = await makeTempDir('aistro-rs-');
    const userDataDir = path.join(dir, 'userData');
    const historyFile = restructureHistoryPath(userDataDir, 'proj-1');
    await mkdir(path.dirname(historyFile), { recursive: true });
    await writeFile(historyFile, '{깨진 JSON', 'utf8');
    expect(await readRestructureHistory(userDataDir, 'proj-1')).toEqual([]);

    mockFs.locked.add(path.resolve(historyFile).toLowerCase());
    await expect(readRestructureHistory(userDataDir, 'proj-1')).rejects.toThrow(/busy/i);
    mockFs.locked.clear();

    const role: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
    const service = createRestructureService({
      userDataDir,
      findProject: async () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); },
      readProposals: async () => { throw new Error('읽기 실패'); },
      hasBusySession: () => false,
      execute: async () => ({ ok: true, project: null, error: null }),
      push: () => undefined,
    });
    const rejected = await service.apply({ projectId: 'proj-1', action: 'apply-now', roles: [role], irreversibleAck: true });
    expect(rejected.ok).toBe(false);
    expect(rejected.state.phase).toBe('idle');
    expect(service.isFrozen('proj-1')).toBe(false);
  });

  it('AC-10 preview: limits 누락·비정상 범위 요청을 예외 없이 거부하고 ZIP 손상 경계를 오류 객체로 돌려준다', async () => {
    const root = await makeTempDir('aistro-preview-');
    await writeFile(path.join(root, 'a.txt'), 'hello world');
    const partial = { text: 10 } as unknown as Parameters<typeof readPreviewFile>[2];
    expect(await readPreviewFile([root], 'a.txt', partial)).toEqual({ ok: false, reason: 'too-large' });
    const assets = createAssetRegistry();
    const entry = assets.resolve(assets.register(path.join(root, 'a.txt'), 'text').url)!;
    expect(await readPreviewAsset([root], entry.path, undefined, partial)).toEqual({ ok: false, reason: 'too-large' });

    expect(readZipEntries('not-bytes' as unknown as Uint8Array).ok).toBe(false);
    // 중앙 디렉터리 항목의 extraLen이 파일 범위를 넘어가도 예외 없이 오류 객체를 돌려준다.
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(1, 28); // nameLen
    central.writeUInt16LE(0xffff, 30); // extraLen: 파일 범위 밖
    const name = Buffer.from('a');
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length + name.length, 12);
    eocd.writeUInt32LE(0, 16);
    const crafted = new Uint8Array(Buffer.concat([central, name, eocd]));
    const parsed = readZipEntries(crafted);
    expect(parsed.ok).toBe(false);
    // NaN 한도는 기본값으로 보정되어 예외 없이 처리한다.
    expect(parseXlsxBuffer(new Uint8Array([1, 2, 3])).ok).toBe(false);
    expect(parseXlsxBuffer(crafted).ok).toBe(false);
  });
});

describe('REQ-2 organization 잔여 안정화', () => {
  it('AC-11 organization: 비정상 UTF-8 조직도 파일을 덮어쓰지 않고 건너뛴다', async () => {
    const { inspectProjectDir, stageOrganizationUpdate } = await import('../../src/main/projects/organization');
    const root = await makeTempDir('aistro-org-');
    await mkdir(path.join(root, '_ai_hub', '00_plan'), { recursive: true });
    await writeFile(path.join(root, '_ai_hub', '00_plan', 'ROSTER.md'), Buffer.from([0xff, 0xfe, 0xff]));
    await writeFile(path.join(root, '_ai_hub', '00_plan', 'ORG.md'), '# 조직도\n', 'utf8');
    expect(await inspectProjectDir(root)).toEqual({ hasHub: true, orgPreset: null, roles: null });
    const project: ProjectSummary = {
      id: 'p1', name: 'Example', initials: 'EX', dirPath: root, kitVersion: '1.0', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
      roles: [{ rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
      hasHub: true, hasGit: false, lastOpenedAt: '2026-12-20T00:00:00.000Z',
    };
    const change = await stageOrganizationUpdate(project);
    expect(change).not.toBeNull();
    await change!.publish();
    await change!.dispose();
    expect((await readFile(path.join(root, '_ai_hub', '00_plan', 'ROSTER.md'))).toString('hex')).toBe('fffeff');
    expect(await readFile(path.join(root, '_ai_hub', '00_plan', 'ORG.md'), 'utf8')).toContain('Example');
  });
});
