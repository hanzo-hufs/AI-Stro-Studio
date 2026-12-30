import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  CHAT_LIMITS, CHAT_STORE_LIMITS, CHAT_STORE_SCHEMA_VERSION, PROTOCOL_ENGINE_BY_CLI,
  type ChatTranscriptItem, type PersistedChatSession,
} from '../../../contracts/protocol-engine';
import { renameWithRetry, writeFileAtomically } from '../projects/atomic-file';
import { redactSecrets } from '../shutdown/mask';
import { indexSchema, itemSchema, sessionSchema } from './validation';

type Session = PersistedChatSession;
export type ChatSessionUpdate = Pick<Session, 'projectId' | 'roleKey' | 'cli'> &
  Partial<Pick<Session, 'providerSessionId' | 'model' | 'effort' | 'kickoffSent'>>;

const queues = new Map<string, Promise<unknown>>();
function enqueue<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
  queues.set(key, next);
  const release = () => { if (queues.get(key) === next) queues.delete(key); };
  void next.then(release, release);
  return next;
}

const pending = new Map<string, {
  sessions: Session[];
  done: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
}>();

interface IndexCacheEntry {
  readonly sessions: Session[];
  readonly size: number;
  readonly mtimeNs: bigint;
}

const indexCache = new Map<string, IndexCacheEntry>();

function filename(projectId: string, roleKey: string): string {
  const hash = createHash('sha256').update(JSON.stringify([projectId, roleKey])).digest('hex');
  return 'h-' + hash.slice(0, 16) + '.jsonl';
}
const previous = (file: string) => file.replace(/\.jsonl$/, '.1.jsonl');
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const match = (projectId: string, roleKey: string) =>
  (session: Session) => session.projectId === projectId && session.roleKey === roleKey;

interface HistoryIds {
  size: number;
  modified: bigint;
  current: Set<string>;
  archived: Set<string>;
}

/**
 * TASK-380 (`SEC-203` · `DEC-515`): 도구 입력/출력/diff와 공지(notice)의 명확한 비밀·토큰만 마스킹한다.
 * 사용자 메시지(`user`)와 AI 답변(`assistant`)은 의도 및 예시 텍스트 보존을 위해 원문을 유지한다.
 */
function maskSensitiveItem(item: ChatTranscriptItem): ChatTranscriptItem {
  try {
    if (item.kind === 'tool') {
      return {
        ...item,
        input: redactSecrets(item.input).slice(0, CHAT_LIMITS.toolInputChars),
        output: redactSecrets(item.output).slice(0, CHAT_LIMITS.toolOutputChars),
        changes: item.changes.map((change) => ({
          ...change,
          diff: change.diff === null ? null : redactSecrets(change.diff).slice(0, CHAT_LIMITS.diffChars),
        })),
      };
    }
    if (item.kind === 'notice') {
      return { ...item, text: redactSecrets(item.text) };
    }
  } catch {
    // 마스킹 실패가 저장 자체를 막지 않도록 한다.
  }
  return item;
}

function parseIndex(content: Buffer): { sessions: Session[]; dropped: number } {
  const entries = indexSchema.parse(JSON.parse(content.toString('utf8'))).sessions;
  const keys = new Set<string>();
  const files = new Set<string>();
  const sessions: Session[] = [];
  for (const entry of entries) {
    const parsed = sessionSchema.safeParse(entry);
    if (!parsed.success) continue;
    const s = parsed.data;
    const key = JSON.stringify([s.projectId, s.roleKey]);
    if (s.historyFile !== filename(s.projectId, s.roleKey) || keys.has(key) || files.has(s.historyFile)) continue;
    keys.add(key);
    files.add(s.historyFile);
    sessions.push(s);
  }
  return { sessions, dropped: entries.length - sessions.length };
}

async function copyBackupFile(sourcePath: string): Promise<void> {
  const backupPath = `${sourcePath}.bak`;
  const temp = `${backupPath}.${randomUUID()}.tmp`;
  try {
    await fs.copyFile(sourcePath, temp);
    await renameWithRetry(temp, backupPath, (source, dest) => fs.rename(source, dest));
  } catch {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
}

// Walk from the tail so opening a conversation only decodes the newest page.
async function* history(file: string, stats?: { invalid: number }): AsyncGenerator<ChatTranscriptItem> {
  let handle: fs.FileHandle;
  try { handle = await fs.open(file, 'r'); }
  catch (error) { if (missing(error)) return; throw error; }
  let invalid = 0;
  let carry: Buffer[] = [];
  let carryBytes = 0;
  let skippingOversized = false;
  const maxLineBytes = CHAT_STORE_LIMITS.historyFileBytes;
  try {
    let offset = (await handle.stat()).size;
    while (offset > 0) {
      const size = Math.min(offset, 64 * 1024);
      offset -= size;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, offset);
      if (bytesRead === 0) break;
      let end = bytesRead;
      while (end > 0) {
        const newline = buffer.lastIndexOf(10, end - 1);
        const part = buffer.subarray(newline + 1, end);
        if (!skippingOversized && part.length) {
          carryBytes += part.length;
          if (carryBytes > maxLineBytes) {
            carry = [];
            carryBytes = 0;
            skippingOversized = true;
          } else {
            carry.push(part);
          }
        }
        if (newline >= 0 || offset === 0) {
          if (skippingOversized) {
            invalid++;
            skippingOversized = false;
            carry = [];
            carryBytes = 0;
          } else if (carry.length) {
            const line = Buffer.concat(carry.reverse()).toString('utf8');
            carry = [];
            carryBytes = 0;
            try { yield itemSchema.parse(JSON.parse(line)); }
            catch { invalid++; }
          }
        }
        end = newline;
      }
    }
  } finally {
    await handle.close();
    if (stats) stats.invalid = invalid;
    if (invalid) console.warn('손상된 대화 기록 행을 건너뛰었습니다.', invalid);
  }
}

export class ChatStore {
  private readonly dir: string;
  private readonly index: string;
  private readonly key: string;
  private readonly ids = new Map<string, HistoryIds>();
  private unsyncedIndex = false;

  constructor(baseDir: string) {
    this.dir = path.resolve(baseDir, 'chat');
    this.index = path.join(this.dir, 'index.json');
    this.key = process.platform === 'win32' ? this.index.toLowerCase() : this.index;
  }

  private async readIndexFile(file: string): Promise<Buffer | null> {
    try { return await fs.readFile(file); }
    catch (error) { if (missing(error)) return null; throw error; }
  }

  private preserveCorruptIndex(raw: Buffer): Promise<void> {
    const name = `index.corrupt-${Date.now()}-${randomUUID()}.json`;
    return writeFileAtomically(path.join(this.dir, name), raw);
  }

  private async backupIndex(): Promise<void> {
    const previous = await this.readIndexFile(this.index);
    if (previous === null) return;
    let valid = false;
    try { valid = parseIndex(previous).dropped === 0; }
    catch { /* 원본을 보존하고 직전 정상 백업을 유지한다. */ }
    if (valid) await writeFileAtomically(`${this.index}.bak`, previous);
    else await this.preserveCorruptIndex(previous);
  }

  private async write(sessions: Session[], sync: boolean, keepPrevious = true) {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temp = this.index + '.' + randomUUID() + '.tmp';
    const file = await fs.open(temp, 'wx', CHAT_STORE_LIMITS.fileMode);
    try {
      try {
        await file.writeFile(JSON.stringify({ schemaVersion: CHAT_STORE_SCHEMA_VERSION, sessions }) + '\n');
        if (sync) await file.sync();
      } finally { await file.close(); }
      if (keepPrevious) await this.backupIndex();
      await renameWithRetry(temp, this.index, (source, dest) => fs.rename(source, dest));
      this.unsyncedIndex = !sync;
      const st = await fs.stat(this.index, { bigint: true }).catch(() => null);
      if (st !== null) indexCache.set(this.key, { sessions: sessions.slice(), size: Number(st.size), mtimeNs: st.mtimeNs });
      else indexCache.delete(this.key);
    } catch (error) {
      indexCache.delete(this.key);
      throw error;
    } finally { await fs.rm(temp, { force: true }).catch(() => undefined); }
  }

  private async syncIndexFile(): Promise<void> {
    this.unsyncedIndex = false;
    try {
      const handle = await fs.open(this.index, 'r+');
      try { await handle.sync(); } finally { await handle.close(); }
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }

  private async sessions(): Promise<Session[]> {
    const dirty = pending.get(this.key);
    if (dirty) return dirty.sessions.slice();
    const cached = indexCache.get(this.key);
    if (cached !== undefined) {
      try {
        const st = await fs.stat(this.index, { bigint: true });
        if (Number(st.size) === cached.size && st.mtimeNs === cached.mtimeNs) return cached.sessions.slice();
      } catch (error) {
        if (!missing(error)) throw error;
      }
      indexCache.delete(this.key);
    }
    const content = await this.readIndexFile(this.index);
    let parsed: ReturnType<typeof parseIndex> | undefined;
    if (content !== null) {
      try { parsed = parseIndex(content); }
      catch { /* 백업 복구 경로에서 원본을 보존한다. */ }
    }
    if (parsed === undefined || parsed.dropped > 0) {
      if (content !== null) await this.preserveCorruptIndex(content);
      const backup = await this.readIndexFile(`${this.index}.bak`);
      let recovered: ReturnType<typeof parseIndex> | undefined;
      if (backup !== null) {
        try { recovered = parseIndex(backup); }
        catch { /* 기존 대화 파일로 복구할 수 있도록 원본을 남긴다. */ }
      }
      if (recovered?.dropped === 0) {
        await this.write(recovered.sessions, true, false);
        return recovered.sessions;
      }
      if (content === null && backup === null) return [];
      const historyFiles = (await fs.readdir(this.dir)).filter((file) => /^h-.*\.jsonl$/i.test(file)).length;
      console.warn('대화 인덱스 정상 백업을 찾지 못했습니다. 복구 가능한 대화 기록 파일 수:', historyFiles);
      const sessions = parsed?.sessions ?? [];
      await this.write(sessions, true, false);
      return sessions;
    }
    const result = parsed.sessions;
    const st = await fs.stat(this.index, { bigint: true }).catch(() => null);
    if (st !== null) indexCache.set(this.key, { sessions: result.slice(), size: Number(st.size), mtimeNs: st.mtimeNs });
    return result;
  }

  private async persist(sessions: Session[], sync = false) {
    const batch = pending.get(this.key);
    if (batch) clearTimeout(batch.timer);
    try {
      await this.write(sessions, sync);
      if (batch && pending.get(this.key) === batch) pending.delete(this.key);
      batch?.resolve();
    } catch (error) {
      if (batch && pending.get(this.key) === batch) pending.delete(this.key);
      batch?.reject(error);
      throw error;
    }
  }

  private flushBatch() {
    return enqueue(this.key, async () => {
      const batch = pending.get(this.key);
      if (batch) await this.persist(batch.sessions, false);
    });
  }

  private batch(sessions: Session[]) {
    const active = pending.get(this.key);
    if (active) {
      active.sessions = sessions;
      return active.done;
    }
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    const timer = setTimeout(() => { void this.flushBatch().catch(reject); }, 100);
    pending.set(this.key, { sessions, done, resolve, reject, timer });
    return done;
  }

  flush() {
    return enqueue(this.key, async () => {
      const batch = pending.get(this.key);
      if (batch) {
        await this.persist(batch.sessions, true);
        return;
      }
      if (this.unsyncedIndex) await this.syncIndexFile();
    });
  }

  invalidate(): void {
    indexCache.delete(this.key);
    this.ids.clear();
  }

  async close(): Promise<void> {
    await this.flush();
    this.invalidate();
  }

  getSession(projectId: string, roleKey: string) {
    return enqueue(this.key, async () => (await this.sessions()).find(match(projectId, roleKey)) ?? null);
  }

  listByProject(projectId: string) {
    return enqueue(this.key, async () => (await this.sessions()).filter((s) => s.projectId === projectId));
  }

  upsertSession(input: ChatSessionUpdate): Promise<Session> {
    return enqueue(this.key, async () => {
      const sessions = await this.sessions();
      const i = sessions.findIndex(match(input.projectId, input.roleKey));
      const old = sessions[i];
      const sameCli = old?.cli === input.cli;
      const now = new Date().toISOString();
      const session = sessionSchema.parse({
        projectId: input.projectId, roleKey: input.roleKey, cli: input.cli, engine: PROTOCOL_ENGINE_BY_CLI[input.cli],
        providerSessionId: input.providerSessionId === undefined && sameCli ? old.providerSessionId : input.providerSessionId ?? null,
        model: input.model === undefined && sameCli ? old.model : input.model ?? null,
        effort: input.effort === undefined && sameCli ? old.effort : input.effort ?? null,
        kickoffSent: old?.kickoffSent || input.kickoffSent || false,
        itemCount: old?.itemCount ?? 0, historyFile: old?.historyFile ?? filename(input.projectId, input.roleKey),
        createdAt: old?.createdAt ?? now, updatedAt: now,
      });
      if (!old && sessions.some((s) => s.historyFile === session.historyFile)) throw new Error('대화 기록 파일 이름 충돌');
      sessions[i < 0 ? sessions.length : i] = session;
      await this.persist(sessions);
      return session;
    });
  }

  private change(projectId: string, roleKey: string, update: (s: Session) => Promise<Partial<Session>>) {
    return enqueue(this.key, async () => {
      const sessions = await this.sessions();
      const i = sessions.findIndex(match(projectId, roleKey));
      const session = sessions[i];
      if (!session) return;
      sessions[i] = { ...session, ...await update(session), updatedAt: new Date().toISOString() };
      await this.persist(sessions);
    });
  }

  clearProviderRef(projectId: string, roleKey: string) {
    return this.change(projectId, roleKey, async () => ({ providerSessionId: null }));
  }

  markKickoffSent(projectId: string, roleKey: string) {
    return this.change(projectId, roleKey, async () => ({ kickoffSent: true }));
  }

  private async removeHistory(s: Session) {
    const file = path.join(this.dir, s.historyFile);
    this.ids.delete(file);
    await fs.rm(previous(file), { force: true });
    await fs.rm(file, { force: true });
  }

  // JSONL is durable before the index. Rebuild from both retained generations
  // after a restart (or writes by another instance) so replaying a failed batch is safe.
  private async historyIds(file: string, handle: fs.FileHandle): Promise<HistoryIds> {
    const stat = await handle.stat({ bigint: true });
    const size = Number(stat.size);
    const cached = this.ids.get(file);
    if (cached && cached.size === size && cached.modified === stat.mtimeNs) return cached;
    const ids = { size, modified: stat.mtimeNs, current: new Set<string>(), archived: new Set<string>() };
    for await (const item of history(file)) ids.current.add(item.id);
    for await (const item of history(previous(file))) ids.archived.add(item.id);
    this.ids.set(file, ids);
    return ids;
  }

  resetSessionForNewChat(projectId: string, roleKey: string) {
    return this.change(projectId, roleKey, async (session) => {
      await this.removeHistory(session);
      return { providerSessionId: null, itemCount: 0 };
    });
  }

  deleteProjectSessions(projectId: string) {
    return enqueue(this.key, async () => {
      const sessions = await this.sessions();
      for (const s of sessions) if (s.projectId === projectId) await this.removeHistory(s);
      await this.persist(sessions.filter((s) => s.projectId !== projectId));
    });
  }

  async appendItem(projectId: string, roleKey: string, item: ChatTranscriptItem): Promise<void> {
    const { done } = await enqueue(this.key, async () => {
      const sessions = await this.sessions();
      const i = sessions.findIndex(match(projectId, roleKey));
      const s = sessions[i];
      if (!s) throw new Error('저장된 대화 세션을 찾지 못했습니다.');
      const parsed = maskSensitiveItem(itemSchema.parse(item));
      const line = JSON.stringify(parsed) + '\n';
      const length = Buffer.byteLength(line);
      if (length > CHAT_STORE_LIMITS.historyFileBytes) throw new RangeError('대화 항목이 파일 상한을 넘었습니다.');
      const file = path.join(this.dir, s.historyFile);
      let handle = await fs.open(file, 'a+', CHAT_STORE_LIMITS.fileMode);
      let count: number;
      try {
        const ids = await this.historyIds(file, handle);
        const size = ids.size;
        count = ids.current.size + ids.archived.size;
        if (ids.current.has(parsed.id) || ids.archived.has(parsed.id)) {
          if (count !== s.itemCount) {
            sessions[i] = { ...s, itemCount: count };
            await this.persist(sessions);
          }
          return { done: pending.get(this.key)?.done ?? Promise.resolve() };
        }
        let prefix = '';
        if (size) {
          const last = Buffer.alloc(1);
          await handle.read(last, 0, 1, size - 1);
          if (last[0] !== 10) prefix = '\n';
        }
        if (size + prefix.length + length > CHAT_STORE_LIMITS.historyFileBytes) {
          await handle.close();
          try {
            await renameWithRetry(file, previous(file), (source, dest) => fs.rename(source, dest));
            handle = await fs.open(file, 'a+', CHAT_STORE_LIMITS.fileMode);
          } catch (error) {
            this.ids.delete(file);
            throw error;
          }
          ids.archived = ids.current;
          ids.current = new Set();
          const noticeId = randomUUID();
          const notice = JSON.stringify({
            kind: 'notice', id: noticeId, at: parsed.at, level: 'info', text: '이전 대화는 CLI에 남아 있습니다.',
          }) + '\n';
          prefix = Buffer.byteLength(notice) + length <= CHAT_STORE_LIMITS.historyFileBytes ? notice : '';
          if (prefix) ids.current.add(noticeId);
        }
        await handle.appendFile(prefix + line);
        ids.current.add(parsed.id);
        const stat = await handle.stat({ bigint: true });
        ids.size = Number(stat.size);
        ids.modified = stat.mtimeNs;
        count = ids.current.size + ids.archived.size;
      } finally { await handle.close(); }
      sessions[i] = { ...s, itemCount: count, updatedAt: new Date().toISOString() };
      if (parsed.kind === 'turn-end') {
        await this.persist(sessions, true);
        return { done: Promise.resolve() };
      }
      return { done: this.batch(sessions) };
    });
    await done;
  }

  readPage(projectId: string, roleKey: string, beforeItemId: string | null = null, limit: number = CHAT_STORE_LIMITS.initialItems) {
    return enqueue(this.key, async () => {
      if (!Number.isInteger(limit) || limit < 1) throw new RangeError('페이지 크기는 양의 정수여야 합니다.');
      const size = Math.min(limit, CHAT_STORE_LIMITS.pageItems);
      const s = (await this.sessions()).find(match(projectId, roleKey));
      const items: ChatTranscriptItem[] = [];
      if (s) {
        const current = path.join(this.dir, s.historyFile);
        let collecting = beforeItemId === null;
        for (const file of [current, previous(current)]) {
          for await (const item of history(file)) {
            if (!collecting) { collecting = item.id === beforeItemId; continue; }
            if (items.length === size) return { items: items.reverse(), hasMore: true };
            items.push(item);
          }
        }
      }
      return { items: items.reverse(), hasMore: false };
    });
  }

  /**
   * 가장 최근의 사용자 턴(`kind === 'user' && origin === 'user'`)과 그 이후 항목들을 안전하게 제거한다.
   * 성공 시 되돌린 `turnId`와 원래 입력 `restoredText`를 돌려준다.
   */
  undoLastTurn(projectId: string, roleKey: string): Promise<{
    readonly undone: boolean;
    readonly turnId: string | null;
    readonly restoredText: string | null;
  }> {
    return this.undoToTurn(projectId, roleKey).then(({ undone, turnId, restoredText }) => ({ undone, turnId, restoredText }));
  }

  /**
   * DEC-53 · C-07 v1.3.0: 사용자 메시지 시점까지 되돌린다.
   * - `targetTurnId` 미지정: 가장 최근 사용자 턴(`origin === 'user'`)부터 그 이후 항목 전체를 제거(직전 1턴).
   * - `targetTurnId` 지정: 그 사용자 메시지(`origin === 'user'`)부터 이후 항목 전체를 제거(여러 턴).
   * 되돌린 기준 사용자 메시지 원문(`restoredText`)과 제거된 모든 턴 ID(`turnIds`, 발생 순서)를 돌려준다.
   * 현재 기록 파일(가장 최근 세대)에 있는 메시지만 되돌릴 수 있다. 보관 세대(.previous)는 건드리지 않는다.
   */
  undoToTurn(projectId: string, roleKey: string, targetTurnId?: string): Promise<{
    readonly undone: boolean;
    readonly turnId: string | null;
    readonly restoredText: string | null;
    readonly turnIds: readonly string[];
  }> {
    const none = { undone: false, turnId: null, restoredText: null, turnIds: [] as readonly string[] } as const;
    return enqueue(this.key, async () => {
      const sessions = await this.sessions();
      const idx = sessions.findIndex(match(projectId, roleKey));
      const s = sessions[idx];
      if (!s) return none;
      const currentFile = path.join(this.dir, s.historyFile);
      const historyStats = { invalid: 0 };
      const revItems: ChatTranscriptItem[] = [];
      for await (const item of history(currentFile, historyStats)) revItems.push(item);
      const items = revItems.reverse();
      let cut = -1;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const it = items[i];
        if (it?.kind === 'user' && it.origin === 'user' && (targetTurnId === undefined || it.turnId === targetTurnId)) {
          cut = i;
          break;
        }
      }
      if (cut < 0) return none;
      if (historyStats.invalid > 0) await copyBackupFile(currentFile);
      const target = items[cut] as Extract<ChatTranscriptItem, { kind: 'user' }>;
      const removedTurnIds: string[] = [];
      for (const it of items.slice(cut)) {
        if ('turnId' in it && typeof it.turnId === 'string' && !removedTurnIds.includes(it.turnId)) removedTurnIds.push(it.turnId);
      }
      const kept = items.slice(0, cut);
      const temp = `${currentFile}.${randomUUID()}.tmp`;
      const payload = kept.map((it) => JSON.stringify(it) + '\n').join('');
      await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
      try {
        const handle = await fs.open(temp, 'wx', CHAT_STORE_LIMITS.fileMode);
        try {
          if (payload.length > 0) await handle.writeFile(payload, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await renameWithRetry(temp, currentFile, (source, dest) => fs.rename(source, dest));
      } finally {
        await fs.rm(temp, { force: true }).catch(() => undefined);
      }
      this.ids.delete(currentFile);
      let archivedCount = 0;
      for await (const _ of history(previous(currentFile))) archivedCount += 1;
      sessions[idx] = { ...s, itemCount: kept.length + archivedCount, updatedAt: new Date().toISOString() };
      await this.persist(sessions);
      return { undone: true, turnId: target.turnId, restoredText: target.text, turnIds: removedTurnIds };
    });
  }
}
