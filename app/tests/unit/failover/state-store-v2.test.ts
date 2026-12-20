import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHeadFailoverStateStore, type PersistedRoleFailover } from '../../../src/main/failover/state-store';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function dir() {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'aistro-store-v2-'));
  dirs.push(userDataDir);
  return userDataDir;
}

/** v1 JSON 원문(허용된 마이그레이션 픽스처). */
const V1_HEAD = {
  projectId: 'p1',
  status: 'acting',
  originalHeadCli: 'agy',
  originalHeadRoleKey: 'role-0',
  actingCli: 'claude',
  actingRoleKey: 'head-acting:claude',
  actingSessionId: 'sess-head',
  actingModel: { model: 'claude-sonnet-5-5', effort: 'high' },
  activeHeadRoleKey: 'head-acting:claude',
  reason: '한도 소진',
  originalResetsAt: '2026-12-15T04:00:00.000Z',
  startedAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T01:00:00.000Z',
};

const V1_BODY = {
  originalRoleKey: 'role-2',
  originalCli: 'codex',
  status: 'return-pending',
  actingCli: 'claude',
  actingRoleKey: 'body-acting:role-2:claude',
  actingSessionId: 'sess-body',
  actingModel: { model: 'claude-sonnet-5-5', effort: 'high' },
  reason: '복귀 대기',
  updatedAt: '2026-12-15T02:00:00.000Z',
};

describe('state-store v1→v2 무손실 이관', () => {
  it('schemaVersion 1 {head, bodyFailovers}를 roleFailovers로 옮기고 핵심 필드를 보존한다', async () => {
    const userDataDir = await dir();
    const file = path.join(userDataDir, 'head-failover.json');
    await writeFile(file, JSON.stringify({
      schemaVersion: 1,
      projects: { p1: { head: V1_HEAD, bodyFailovers: { 'role-2': V1_BODY } } },
    }));
    const store = createHeadFailoverStateStore({ userDataDir });
    const roles = await store.getRoleFailovers('p1');
    const expectedHead: PersistedRoleFailover = {
      scope: 'Head',
      roleKey: 'role-0',
      originalCli: 'agy',
      status: 'acting',
      actingCli: 'claude',
      actingModel: { model: 'claude-sonnet-5-5', effort: 'high' },
      actingSessionId: 'sess-head',
      actingProviderSessionKey: 'head-acting:claude',
      originalModel: null,
      hotSwapped: true,
      reason: '한도 소진',
      originalResetsAt: '2026-12-15T04:00:00.000Z',
      startedAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T01:00:00.000Z',
    };
    const expectedBody: PersistedRoleFailover = {
      scope: 'Body',
      roleKey: 'role-2',
      originalCli: 'codex',
      status: 'return-pending',
      actingCli: 'claude',
      actingModel: { model: 'claude-sonnet-5-5', effort: 'high' },
      actingSessionId: 'sess-body',
      actingProviderSessionKey: 'body-acting:role-2:claude',
      originalModel: null,
      hotSwapped: true,
      reason: '복귀 대기',
      originalResetsAt: null,
      startedAt: null,
      updatedAt: '2026-12-15T02:00:00.000Z',
    };
    expect(roles['role-0']).toEqual(expectedHead);
    expect(roles['role-2']).toEqual(expectedBody);
    const persisted = JSON.parse(await readFile(file, 'utf8')) as { schemaVersion: number; projects: unknown };
    expect(persisted.schemaVersion).toBe(2);
    expect(JSON.parse(await readFile(path.join(userDataDir, 'head-failover.prev.json'), 'utf8')).schemaVersion).toBe(1);
    expect(await store.load()).toMatchObject({ schemaVersion: 2, projects: { p1: { roleFailovers: roles } } });
  });

  it('v2 파일을 다시 읽어도 같은 roleFailovers를 돌려준다', async () => {
    const userDataDir = await dir();
    await writeFile(path.join(userDataDir, 'head-failover.json'), JSON.stringify({
      schemaVersion: 1,
      projects: { p1: { head: V1_HEAD, bodyFailovers: {} } },
    }));
    await createHeadFailoverStateStore({ userDataDir }).getRoleFailovers('p1');
    const reopened = createHeadFailoverStateStore({ userDataDir });
    expect((await reopened.getRoleFailovers('p1'))['role-0']?.actingSessionId).toBe('sess-head');
    expect((await reopened.load()).schemaVersion).toBe(2);
  });
});
