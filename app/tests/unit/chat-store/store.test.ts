import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_LIMITS, CHAT_STORE_LIMITS, type ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { ChatStore } from '../../../src/main/chat-store/store';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const key = { projectId: 'project', roleKey: 'role-0', cli: 'claude' } as const;
const args = [key.projectId, key.roleKey] as const;
const at = '2026-12-14T12:00:00.000Z';
const notice = (id: string, text = id): ChatTranscriptItem => ({ kind: 'notice', id, at, text, level: 'info' });
let dir: string;
let store: ChatStore;
let index: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'aistro-chat-'));
  store = new ChatStore(dir);
  index = path.join(dir, 'chat', 'index.json');
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('영속 대화 저장소', () => {
  it('동일 경로를 공유하는 저장소의 동시 쓰기를 보존하고 재시작 후에도 킥오프를 유지한다', async () => {
    const other = new ChatStore(dir);
    const uuid = '00000000-0000-4000-8000-000000000000';
    const [session] = await Promise.all([
      store.upsertSession({ ...key, providerSessionId: uuid }),
      other.upsertSession({ ...key, roleKey: 'role-1' }),
    ]);
    expect(session.historyFile).toMatch(/^h-[\da-f]{16}\.jsonl$/);
    await Promise.all([
      store.appendItem(...args, notice('1')), other.markKickoffSent(...args),
      other.appendItem(...args, notice('2')), other.upsertSession({ ...key, kickoffSent: false, model: 'sonnet' }),
    ]);
    expect(await new ChatStore(dir).getSession(...args)).toMatchObject({
      itemCount: 2, providerSessionId: uuid, kickoffSent: true, model: 'sonnet',
    });
    expect(await store.listByProject(key.projectId)).toHaveLength(2);
    await store.clearProviderRef(...args);
    expect(await store.getSession(...args)).toMatchObject({ itemCount: 2, providerSessionId: null });
    expect((await store.readPage(...args)).items).toEqual([notice('1'), notice('2')]);
  });

  it('앞쪽·중간·마지막 손상 행과 불완전 항목을 건너뛰고 페이지 경계를 지킨다', async () => {
    const session = await store.upsertSession(key);
    const file = path.join(dir, 'chat', session.historyFile);
    const items = Array.from({ length: 205 }, (_, i) => notice(String(i), '가나다🙂'.repeat(180)));
    await fs.writeFile(file, ['{', ...items.map((item) => JSON.stringify(item)), '{"kind":"assistant"}', '{'].join('\n'));
    await store.appendItem(...args, notice('last'));
    const latest = await store.readPage(...args);
    expect(latest.hasMore).toBe(true);
    expect(latest.items).toHaveLength(200);
    expect(latest.items[0]?.id).toBe('6');
    expect(latest.items.at(-1)?.id).toBe('last');
    expect(await store.readPage(...args, '6', 10)).toEqual({ hasMore: false, items: items.slice(0, 6) });
    expect(await store.readPage(...args, 'unknown')).toEqual({ hasMore: false, items: [] });
  });

  it('손상 색인이 있으면 정상 .bak 백업으로 복구하고 손상 원본과 기록 파일을 보존한다', async () => {
    const session = await store.upsertSession(key);
    await store.appendItem(...args, notice('1'));
    await fs.writeFile(index, '{');
    const recovered = await store.listByProject(key.projectId);
    expect(recovered).toMatchObject([{ projectId: 'project', roleKey: 'role-0', cli: 'claude' }]);
    expect(JSON.parse(await fs.readFile(index, 'utf8'))).toEqual({
      schemaVersion: 1,
      sessions: [expect.objectContaining({ projectId: 'project', roleKey: 'role-0', cli: 'claude', historyFile: session.historyFile })],
    });
    const corrupt = (await fs.readdir(path.dirname(index))).find((name) => name.startsWith('index.corrupt-'));
    expect(await fs.readFile(path.join(path.dirname(index), corrupt!), 'utf8')).toBe('{');
    expect(await fs.readFile(path.join(path.dirname(index), session.historyFile), 'utf8')).toContain('"id":"1"');
  });

  it('손상 색인과 .bak 백업이 모두 없으면 손상 원본을 백업하고 빈 색인으로 초기화한다', async () => {
    const session = await store.upsertSession(key);
    await store.appendItem(...args, notice('1'));
    await fs.writeFile(index, '{');
    await fs.rm(`${index}.bak`, { force: true });
    expect(await store.listByProject(key.projectId)).toEqual([]);
    expect(JSON.parse(await fs.readFile(index, 'utf8'))).toEqual({ schemaVersion: 1, sessions: [] });
    const corrupt = (await fs.readdir(path.dirname(index))).find((name) => name.startsWith('index.corrupt-'));
    expect(await fs.readFile(path.join(path.dirname(index), corrupt!), 'utf8')).toBe('{');
    expect(await fs.readFile(path.join(path.dirname(index), session.historyFile), 'utf8')).toContain('"id":"1"');
  });

  it('오염된 경로와 UUID를 거르고 유효한 다른 세션을 보존한다', async () => {
    const valid = await store.upsertSession(key);
    const invalid = ['../outside.jsonl', 'a\\b.jsonl', 'a/b.jsonl', 'index.json'].map((historyFile, i) => ({
      ...valid, roleKey: 'invalid-' + i, historyFile,
    }));
    const swapped = { ...valid, projectId: 'other' };
    await fs.writeFile(index, JSON.stringify({ schemaVersion: 1, sessions: [...invalid, swapped, valid] }));
    expect(await store.listByProject(key.projectId)).toEqual([valid]);
    expect(await store.listByProject('other')).toEqual([]);
    await expect(store.upsertSession({ ...key, providerSessionId: '--arg' })).rejects.toThrow();
    await expect(store.appendItem(...args, { kind: 'text.delta' } as unknown as ChatTranscriptItem)).rejects.toThrow();
  });

  it('색인 교체 실패 뒤 재시작하고 배치를 재시도해도 JSONL 중복 없이 개수를 복구한다', async () => {
    await store.upsertSession(key);
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('색인 교체 실패'));
    const failures = await Promise.allSettled([
      store.appendItem(...args, notice('a')), store.appendItem(...args, notice('b')),
    ]);
    expect(failures.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    const reopened = new ChatStore(dir);
    await reopened.appendItem(...args, notice('a'));
    await reopened.appendItem(...args, notice('b'));
    expect(await reopened.getSession(...args)).toMatchObject({ itemCount: 2 });
    expect((await reopened.readPage(...args)).items).toEqual([notice('a'), notice('b')]);
  });

  it('두 번째 회전은 첫 세대를 교체하고 새 대화 및 삭제는 두 기록 파일을 정리한다', async () => {
    const s = await store.upsertSession({ ...key, kickoffSent: true });
    const file = path.join(path.dirname(index), s.historyFile);
    const archive = file.replace(/\.jsonl$/, '.1.jsonl');
    const pad = 'x'.repeat(CHAT_STORE_LIMITS.historyFileBytes - 130);
    await store.appendItem(...args, notice('first', pad));
    await store.appendItem(...args, notice('second', 'y'.repeat(250)));
    expect((await store.readPage(...args, 'second', 2)).items.map((item) => item.kind)).toEqual(['notice', 'notice']);
    await store.appendItem(...args, notice('third', pad));
    expect((await store.readPage(...args)).items.map((item) => item.id)).toContain('second');
    expect((await store.readPage(...args)).items.map((item) => item.id)).not.toContain('first');
    await store.resetSessionForNewChat(...args);
    expect(await store.getSession(...args)).toMatchObject({ itemCount: 0, kickoffSent: true, providerSessionId: null });
    expect((await store.readPage(...args)).items).toEqual([]);
    await store.upsertSession({ ...key, projectId: 'other' });
    await store.appendItem(...args, notice('new'));
    await fs.writeFile(archive, '');
    await store.deleteProjectSessions(key.projectId);
    expect(await store.listByProject(key.projectId)).toEqual([]);
    expect(await store.listByProject('other')).toHaveLength(1);
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(archive)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('도구 요약과 diff의 저장 상한을 지킨다', async () => {
    await store.upsertSession(key);
    const text = 'x'.repeat(CHAT_LIMITS.diffChars + 5);
    await store.appendItem(...args, {
      kind: 'tool', id: 't', at, turnId: 't1', toolKind: 'edit', name: 'edit', title: 'edit',
      input: text, output: text, status: 'completed', exitCode: 0,
      changes: [{ path: 'example.txt', kind: 'add', diff: text }],
    });
    const item = (await store.readPage(...args)).items[0];
    expect(item?.kind).toBe('tool');
    if (item?.kind === 'tool') {
      expect(item.input).toHaveLength(CHAT_LIMITS.toolInputChars);
      expect(item.output).toHaveLength(CHAT_LIMITS.toolOutputChars);
      expect(item.changes[0]?.diff).toHaveLength(CHAT_LIMITS.diffChars);
    }
  });
});
