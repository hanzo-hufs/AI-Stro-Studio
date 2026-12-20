/**
 * TASK-205 REQ-2: 배정 성공 장부. 활동 기록과 분리되고, 손상돼도 배정을 막지 않는다.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DISPATCH_LEDGER_FILE, createDispatchLedger, dispatchLedgerKey, dispatchLedgerPath,
} from '../../../src/main/ipc/dispatch-ledger';
import { dispatchTaskKey } from '../../../src/main/ipc/dispatch-confirm';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function scratch() {
  const root = await mkdtemp(path.join(tmpdir(), 'dispatch-ledger-'));
  roots.push(root);
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  return { userDataDir, file: dispatchLedgerPath(userDataDir) };
}

describe('dispatch-ledger', () => {
  it('성공 접수(ok/queued)만 기록하고 같은 키는 재저장해도 hit이다', async () => {
    const { userDataDir, file } = await scratch();
    const unreadable = { count: 0 };
    const ledger = createDispatchLedger({ userDataDir, onUnreadable: () => { unreadable.count += 1; } });
    expect(await ledger.lookup('p1', 'grok', 'TASK-205')).toBe('miss');
    await ledger.record({ projectId: 'p1', ai: 'grok', taskId: 'TASK-205', at: '2026-12-18T00:00:00.000Z', outcome: 'ok' });
    expect(await ledger.lookup('p1', 'grok', 'TASK-205')).toBe('hit');
    expect(await ledger.lookup('p1', 'claude', 'TASK-205')).toBe('miss');
    expect(await ledger.lookup('p2', 'grok', 'TASK-205')).toBe('miss');
    await ledger.record({ projectId: 'p1', ai: 'grok', taskId: 'TASK-205', at: '2026-12-18T00:01:00.000Z', outcome: 'queued' });
    expect(await ledger.lookup('p1', 'grok', 'TASK-205')).toBe('hit');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { entries: unknown[] };
    expect(stored.entries).toHaveLength(1);
    expect(stored.entries[0]).toMatchObject({ projectId: 'p1', ai: 'grok', taskId: 'TASK-205', outcome: 'queued' });
    expect(unreadable.count).toBe(0);
    expect(file.endsWith(DISPATCH_LEDGER_FILE)).toBe(true);
  });

  it('파일이 손상되면 unreadable을 돌려 배정을 막지 않고, 이후 기록으로 덮어 고친다', async () => {
    const { userDataDir, file } = await scratch();
    await writeFile(file, '{not-json');
    const errors: unknown[] = [];
    const ledger = createDispatchLedger({ userDataDir, onUnreadable: error => { errors.push(error); } });
    expect(await ledger.lookup('p1', 'claude', 'TASK-001')).toBe('unreadable');
    expect(errors).toHaveLength(1);
    expect(await ledger.lookup('p1', 'claude', 'TASK-001')).toBe('unreadable');
    expect(errors).toHaveLength(1);
    await ledger.record({ projectId: 'p1', ai: 'claude', taskId: 'TASK-001', at: '2026-12-18T00:00:00.000Z', outcome: 'ok' });
    expect(await ledger.lookup('p1', 'claude', 'TASK-001')).toBe('hit');
    expect(JSON.parse(await readFile(file, 'utf8')).entries).toEqual([
      { projectId: 'p1', ai: 'claude', taskId: 'TASK-001', at: '2026-12-18T00:00:00.000Z', outcome: 'ok' },
    ]);
  });

  it('대기열·세션 중복 키(dispatchTaskKey)는 프로젝트+작업 ID이며 장부 키는 AI를 더한다', () => {
    expect(dispatchTaskKey('p1', 'TASK-205')).toBe(JSON.stringify(['p1', 'TASK-205']));
    expect(dispatchLedgerKey('p1', 'grok', 'TASK-205')).toBe('p1\0grok\0TASK-205');
    expect(dispatchLedgerKey('p1', 'claude', 'TASK-205')).not.toBe(dispatchLedgerKey('p1', 'grok', 'TASK-205'));
  });
});
