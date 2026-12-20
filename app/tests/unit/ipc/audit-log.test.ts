/**
 * TASK-192: audit.jsonl 자동 로테이션(3 MB · 최근 5개)과 기존 보안 필터 무회귀.
 */
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_MAX_ARCHIVES, AUDIT_ROTATE_BYTES, createAuditLog, sanitizeAuditRecord,
} from '../../../src/main/ipc/audit-log';

const ARCHIVE_NAME = /^audit\.\d{8}-\d{6}(?:-\d+)?\.jsonl$/;

vi.mock('node:fs/promises', { spy: true });

let scratch: string;
let file: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'audit-rotate-'));
  file = path.join(scratch, 'audit.jsonl');
});
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

const session = (over: Record<string, unknown> = {}) => ({
  kind: 'session', at: '2026-12-18T03:00:00.000Z', action: 'create', sessionId: 'pty-1', cli: 'codex', role: 'Body', ...over,
});

function stamp(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

async function jsonlRecords(target: string): Promise<unknown[]> {
  const text = await readFile(target, 'utf8').catch(() => '');
  return text.trim() === '' ? [] : text.trim().split('\n').map((line) => JSON.parse(line));
}

async function allAuditRecords(): Promise<unknown[]> {
  const names = await readdir(scratch);
  const files = names.filter((name) => name === 'audit.jsonl' || ARCHIVE_NAME.test(name)).sort();
  const records: unknown[] = [];
  for (const name of files) records.push(...await jsonlRecords(path.join(scratch, name)));
  return records;
}

async function archiveNames(): Promise<string[]> {
  return (await readdir(scratch)).filter((name) => ARCHIVE_NAME.test(name)).sort();
}

describe('상수', () => {
  it('로테이션 기준은 3 MB, 보관은 5개', () => {
    expect(AUDIT_ROTATE_BYTES).toBe(3 * 1024 * 1024);
    expect(AUDIT_MAX_ARCHIVES).toBe(5);
  });
});

describe('REQ-2 로테이션', () => {
  it('maxBytes 미만이면 로테이션 없이 같은 파일에 누적한다', async () => {
    const log = createAuditLog({ filePath: file, maxBytes: 10_000, now: () => new Date('2026-12-18T03:00:00') });
    await log.write(session({ at: 'a' }));
    await log.write(session({ at: 'b', action: 'kill' }));
    expect(await readdir(scratch)).toEqual(['audit.jsonl']);
    const lines = await jsonlRecords(file);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: 'session', at: 'a', action: 'create' });
    expect(lines[1]).toMatchObject({ at: 'b', action: 'kill' });
  });

  it('maxBytes 도달 시 날짜 스탬프 파일로 분리하고 새 파일에 이어서 쓰며 레코드는 유실되지 않는다', async () => {
    const at = new Date(2026, 11, 18, 3, 0, 0);
    const log = createAuditLog({ filePath: file, maxBytes: 80, now: () => at });
    await log.write(session({ at: 'first' }));
    const afterFirst = await jsonlRecords(file);
    expect(afterFirst).toHaveLength(1);
    expect(await archiveNames()).toEqual([]);

    await log.write(session({ at: 'second', action: 'kill' }));
    const archived = `audit.${stamp(at)}-000001.jsonl`;
    expect(await archiveNames()).toEqual([archived]);
    expect(await jsonlRecords(path.join(scratch, archived))).toEqual(afterFirst);
    expect(await jsonlRecords(file)).toMatchObject([{ at: 'second', action: 'kill' }]);
    expect(await allAuditRecords()).toHaveLength(2);
    expect(await allAuditRecords()).toMatchObject([{ at: 'first' }, { at: 'second' }]);
  });

  it('같은 초 12회 로테이션이면 최신 5개 백업 레코드만 남기고 무관 파일은 유지한다', async () => {
    const at = new Date(2026, 11, 18, 3, 0, 0);
    await writeFile(path.join(scratch, 'other.jsonl'), '{"keep":true}\n');
    await writeFile(path.join(scratch, 'settings.json'), '{"theme":"paper"}\n');
    const log = createAuditLog({ filePath: file, maxBytes: 50, maxArchives: 5, now: () => at });
    await log.write(session({ at: 'seed' }));
    for (let index = 0; index < 12; index += 1) await log.write(session({ at: `rot-${index}`, action: 'kill' }));
    expect(await archiveNames()).toHaveLength(5);
    const archiveAts = [];
    for (const name of await archiveNames()) {
      for (const record of await jsonlRecords(path.join(scratch, name))) archiveAts.push((record as { at: string }).at);
    }
    expect(archiveAts).toHaveLength(5);
    expect(archiveAts).toEqual(expect.arrayContaining(['rot-6', 'rot-7', 'rot-8', 'rot-9', 'rot-10']));
    expect(await jsonlRecords(file)).toMatchObject([{ at: 'rot-11' }]);
    expect((await allAuditRecords()).map((row) => (row as { at: string }).at)).toEqual(
      expect.arrayContaining(['rot-6', 'rot-7', 'rot-8', 'rot-9', 'rot-10', 'rot-11']),
    );
    expect((await allAuditRecords())).toHaveLength(6);
    expect(await readFile(path.join(scratch, 'other.jsonl'), 'utf8')).toBe('{"keep":true}\n');
    expect(await readFile(path.join(scratch, 'settings.json'), 'utf8')).toBe('{"theme":"paper"}\n');
  });

  it('이미 있는 백업 이름은 건너뛰어 기존 로그를 덮어쓰지 않는다', async () => {
    const at = new Date(2026, 11, 18, 3, 0, 0);
    const prior = path.join(scratch, `audit.${stamp(at)}-000001.jsonl`);
    await writeFile(prior, `${JSON.stringify(session({ at: 'prior-keep' }))}\n`);
    const log = createAuditLog({ filePath: file, maxBytes: 50, now: () => at });
    await log.write(session({ at: 'seed' }));
    await log.write(session({ at: 'next', action: 'kill' }));
    expect(await jsonlRecords(prior)).toMatchObject([{ at: 'prior-keep' }]);
    expect(await jsonlRecords(path.join(scratch, `audit.${stamp(at)}-000002.jsonl`))).toMatchObject([{ at: 'seed' }]);
    expect(await jsonlRecords(file)).toMatchObject([{ at: 'next' }]);
  });

  it('재시작한 로거는 같은 초의 이전 접미사와 새 순번 뒤에 백업을 붙인다', async () => {
    const at = new Date(2026, 11, 18, 3, 0, 0);
    const prefix = `audit.${stamp(at)}-`;
    for (const suffix of ['000006', '000007', '000008', '000009', '812']) {
      await writeFile(path.join(scratch, `${prefix}${suffix}.jsonl`), `${JSON.stringify(session({ at: suffix }))}\n`);
    }
    const options = { filePath: file, maxBytes: 50, now: () => at };
    await createAuditLog(options).write(session({ at: 'before-restart' }));
    await createAuditLog(options).write(session({ at: 'after-restart' }));

    expect(await archiveNames()).toHaveLength(5);
    expect(await archiveNames()).not.toContain(`${prefix}000006.jsonl`);
    expect(await jsonlRecords(path.join(scratch, `${prefix}000813.jsonl`))).toMatchObject([{ at: 'before-restart' }]);
    expect(await jsonlRecords(file)).toMatchObject([{ at: 'after-restart' }]);
  });

  it('로테이션 rename이 실패해도 현재 파일에 이어서 기록한다', async () => {
    const at = new Date(2026, 11, 18, 3, 0, 0);
    vi.mocked(rename).mockRejectedValueOnce(new Error('rename denied'));
    const log = createAuditLog({ filePath: file, maxBytes: 50, now: () => at });
    await log.write(session({ at: 'first' }));
    await log.write(session({ at: 'second', action: 'kill' }));
    expect(await jsonlRecords(file)).toMatchObject([{ at: 'first' }, { at: 'second' }]);
    expect(await archiveNames()).toEqual([]);
  });
});

describe('REQ-2 보안 필터 무회귀', () => {
  it('허용 키만 남기고 본문 성격의 필드는 JSONL에 쓰지 않는다', async () => {
    const log = createAuditLog({ filePath: file });
    await log.write({
      kind: 'chain', at: '2026-12-11T00:00:00.000Z', gateId: 'g1', ruleId: 'G-02', choice: 'send',
      taskId: 'TASK-001', planRev: 3, text: '비밀 대화', proposedInput: 'TASK-001 진행해',
    });
    await log.write({
      kind: 'session', at: 'x', action: 'create', sessionId: 'pty-1', cli: 'claude', role: 'Head',
      data: 'rm -rf', markdown: '본문',
    });
    await log.write({ kind: 'other', text: 'x' });
    await log.write('raw');
    const text = await readFile(file, 'utf8');
    const lines = text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      kind: 'chain', at: '2026-12-11T00:00:00.000Z', gateId: 'g1', ruleId: 'G-02', choice: 'send', taskId: 'TASK-001', planRev: 3,
    });
    expect(lines[1]).toEqual({ kind: 'session', at: 'x', action: 'create', sessionId: 'pty-1', cli: 'claude', role: 'Head' });
    expect(text).not.toContain('비밀 대화');
    expect(text).not.toContain('TASK-001 진행해');
    expect(text).not.toContain('rm -rf');
    expect(text).not.toContain('본문');
    expect(sanitizeAuditRecord({ kind: 'other', text: 'x' })).toBeNull();
    expect(sanitizeAuditRecord('raw')).toBeNull();
  });
});
