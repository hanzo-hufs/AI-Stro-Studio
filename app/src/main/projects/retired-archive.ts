/**
 * TASK-308(Q-302: 2안): 삭제된 역할 슬롯의 대화 기록을 비밀 마스킹 후 마크다운으로 보관한다.
 * 개편 실패로 이어지지 않게 파일 단위로 잡고, 경로 탈출은 workspace realpath로 막는다.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { redactHandoverText } from '../failover/brief-builder';
import { writeFileAtomically } from './atomic-file';
import { assertRealpathInsideWorkspace } from '../setup-session/apply';

export const RETIRED_SESSIONS_REL = '_ai_hub/00_plan/retired_sessions';
export const ARCHIVE_MAX_BYTES = 512 * 1024;
export const ARCHIVE_REF_PERMISSION =
  '참조 권한: Head 및 역할을 인계·분할받은 세션 기본 참조 가능 (그 외 세션은 Head 지시서 읽기 전용 허가 필요)';
export const BODY_HUB_FOLDERS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;
export type BodyHubFolder = (typeof BODY_HUB_FOLDERS)[number];

const EMPTY_HISTORY = '저장된 대화 기록 없음';
const CONTROL = /[\u0000-\u001f\u007f]/g;
const PATH_UNSAFE = /[\\/:*?"<>|]/g;

export interface RetiredSlot {
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: string;
  readonly model: string;
}

export interface ArchiveRetiredInput {
  readonly workspaceRoot: string;
  readonly userDataDir: string;
  readonly projectId: string;
  readonly slots: readonly RetiredSlot[];
  readonly restructureId: string;
  readonly now?: Date;
}

export interface ArchiveRetiredResult {
  readonly files: readonly string[];
  readonly warnings: readonly string[];
}

export interface CompatCheck {
  readonly id: 1 | 2 | 3 | 4 | 5 | 6;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface CompatInput {
  readonly runtimeRoles: readonly ProjectRoleSpec[];
  readonly storedRoles: readonly ProjectRoleSpec[];
  readonly storedRoleKeys: readonly string[];
  readonly hubFolders: Readonly<Record<string, { readonly tasks: boolean; readonly reports: boolean }>>;
  readonly watcherActive: boolean;
  readonly dispatchRestored: boolean;
  readonly ghostDispatchCount: number;
  readonly rosterRoleCount: number | null;
  readonly mentionTargetsMatch: boolean;
  readonly leftoverBlockerPings: number;
  readonly leftoverReminders: number;
}

export interface RestructureDiff {
  readonly added: readonly string[];
  readonly kept: readonly string[];
  readonly removed: readonly string[];
}

export function historyFileName(projectId: string, roleKey: string): string {
  const hash = createHash('sha256').update(JSON.stringify([projectId, roleKey])).digest('hex');
  return `h-${hash.slice(0, 16)}.jsonl`;
}

export function hubFolderId(cli: string): BodyHubFolder | null {
  if (cli === 'agy') return 'gemini';
  return (BODY_HUB_FOLDERS as readonly string[]).includes(cli) ? cli as BodyHubFolder : null;
}

export function sanitizeDeptForFilename(dept: string): string {
  const cleaned = dept.replace(CONTROL, '').replace(PATH_UNSAFE, '').replace(/\s+/g, '-').replace(/^\.+/, '').slice(0, 40);
  return cleaned.length > 0 ? cleaned : 'dept';
}

export function formatArchiveStamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

export function diffRestructureRoles(before: readonly ProjectRoleSpec[], after: readonly ProjectRoleSpec[]): RestructureDiff {
  const beforeDepts = before.map((role) => role.dept.trim());
  const afterDepts = after.map((role) => role.dept.trim());
  const beforeSet = new Set(beforeDepts.map((dept) => dept.toLowerCase()));
  const afterSet = new Set(afterDepts.map((dept) => dept.toLowerCase()));
  return {
    added: afterDepts.filter((dept) => !beforeSet.has(dept.toLowerCase())),
    kept: afterDepts.filter((dept) => beforeSet.has(dept.toLowerCase())),
    removed: beforeDepts.filter((dept) => !afterSet.has(dept.toLowerCase())),
  };
}

export function countRosterRoleRows(rosterText: string): number {
  return rosterText.split(/\r?\n/).filter((line) => /\|\s*(Head|Body)\s*\|/.test(line)).length;
}

export function liveDisplayRoleKeys(roleCount: number): string[] {
  return Array.from({ length: roleCount }, (_, index) => `role-${index}`);
}

export function countGhostDispatchItems(
  items: readonly { readonly projectId: string; readonly roleKey: string }[],
  projectId: string,
  liveKeys: readonly string[],
): number {
  const live = new Set(liveKeys);
  return items.filter((item) => item.projectId === projectId && !live.has(item.roleKey)).length;
}

export function verifyPostRestructureCompatibility(input: CompatInput): { readonly ok: boolean; readonly checks: readonly CompatCheck[] } {
  const storedKeysOk = input.storedRoleKeys.length === input.storedRoles.length
    && new Set(input.storedRoleKeys).size === input.storedRoleKeys.length;
  const rolesMatch = input.runtimeRoles.length === input.storedRoles.length
    && input.runtimeRoles.every((role, index) => {
      const stored = input.storedRoles[index];
      return stored !== undefined && role.rank === stored.rank && role.dept.trim().toLowerCase() === stored.dept.trim().toLowerCase()
        && role.cli === stored.cli;
    });
  const bodyFolders = [...new Set(input.storedRoles.flatMap((role) => {
    if (role.rank !== 'Body') return [];
    const folder = hubFolderId(role.cli);
    return folder === null ? [] : [folder];
  }))];
  const hubsOk = bodyFolders.every((folder) => input.hubFolders[folder]?.tasks === true && input.hubFolders[folder]?.reports === true);
  const watcherOk = bodyFolders.length === 0 || input.watcherActive;
  const rosterOk = input.rosterRoleCount === null || input.rosterRoleCount === input.storedRoles.length;
  const checks: CompatCheck[] = [
    { id: 1, name: '역할 구성 일치', ok: rolesMatch && storedKeysOk, detail: rolesMatch && storedKeysOk ? `${input.storedRoles.length}석` : 'runtime/저장 불일치' },
    { id: 2, name: '허브 폴더·워처', ok: hubsOk && watcherOk, detail: hubsOk && watcherOk ? `Body ${bodyFolders.length}` : '폴더 또는 워처 비활성' },
    { id: 3, name: '배정 대기열', ok: input.dispatchRestored && input.ghostDispatchCount === 0, detail: `유령 ${input.ghostDispatchCount}건` },
    { id: 4, name: 'ROSTER 역할 수', ok: rosterOk, detail: input.rosterRoleCount === null ? 'ROSTER 없음' : `${input.rosterRoleCount}/${input.storedRoles.length}` },
    { id: 5, name: '@부서 멘션 대상', ok: input.mentionTargetsMatch, detail: input.mentionTargetsMatch ? '동기화' : '불일치' },
    { id: 6, name: '삭제 슬롯 잔여', ok: input.leftoverBlockerPings === 0 && input.leftoverReminders === 0, detail: `핑 ${input.leftoverBlockerPings} · 리마인더 ${input.leftoverReminders}` },
  ];
  return { ok: checks.every((check) => check.ok), checks };
}

export function formatRestructureNotice(input: {
  readonly ok: boolean;
  readonly checks: readonly CompatCheck[];
  readonly diff: RestructureDiff;
  readonly archives: readonly string[];
  readonly warnings: readonly string[];
}): string {
  const checkLine = input.checks.map((check) => `${check.id}${check.ok ? 'OK' : 'NG'}`).join(' ');
  const archives = input.archives.length === 0 ? '없음' : input.archives.join(', ');
  const warnings = input.warnings.length === 0 ? '' : `\n경고: ${input.warnings.join(' / ')}`;
  return [
    `조직 개편이 완료되었습니다. 호환성 점검 ${input.ok ? '통과' : '실패'} (${checkLine}).`,
    `추가 ${input.diff.added.length} · 유지 ${input.diff.kept.length} · 삭제 ${input.diff.removed.length}.`,
    `보관 파일: ${archives}.${warnings}`,
  ].join(' ');
}

export async function ensureBodyHubFolders(workspaceRoot: string, roles: readonly ProjectRoleSpec[]): Promise<readonly string[]> {
  const created: string[] = [];
  const folders = [...new Set(roles.flatMap((role) => {
    if (role.rank !== 'Body') return [];
    const folder = hubFolderId(role.cli);
    return folder === null ? [] : [folder];
  }))];
  for (const folder of folders) {
    for (const leaf of ['tasks', 'reports'] as const) {
      const relative = path.join('_ai_hub', folder, leaf);
      const dest = await assertRealpathInsideWorkspace(workspaceRoot, path.join(workspaceRoot, relative));
      await mkdir(dest, { recursive: true });
      created.push(relative.replace(/\\/g, '/'));
    }
  }
  return created;
}

export async function hubFolderPresence(workspaceRoot: string, folder: BodyHubFolder): Promise<{ readonly tasks: boolean; readonly reports: boolean }> {
  const check = async (leaf: 'tasks' | 'reports'): Promise<boolean> => {
    try {
      const dest = await assertRealpathInsideWorkspace(workspaceRoot, path.join(workspaceRoot, '_ai_hub', folder, leaf));
      return (await stat(dest)).isDirectory();
    } catch {
      return false;
    }
  };
  return { tasks: await check('tasks'), reports: await check('reports') };
}

export async function readDispatchQueueFile(userDataDir: string): Promise<readonly { readonly projectId: string; readonly roleKey: string }[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(userDataDir, 'dispatch-queue.json'), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const row = item as Record<string, unknown>;
      return typeof row['projectId'] === 'string' && typeof row['roleKey'] === 'string'
        ? [{ projectId: row['projectId'], roleKey: row['roleKey'] }]
        : [];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function summarizeTranscriptItem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const kind = item['kind'];
  const at = typeof item['at'] === 'string' ? item['at'] : '';
  if (kind === 'user' && typeof item['text'] === 'string') return `### user (${at})\n\n${item['text']}`;
  if (kind === 'assistant' && typeof item['markdown'] === 'string') return `### assistant (${at})\n\n${item['markdown']}`;
  if (kind === 'thinking' && typeof item['text'] === 'string') return `### thinking (${at})\n\n${item['text']}`;
  if (kind === 'tool') {
    const name = typeof item['name'] === 'string' ? item['name'] : 'tool';
    const title = typeof item['title'] === 'string' ? item['title'] : '';
    const status = typeof item['status'] === 'string' ? item['status'] : '';
    const output = typeof item['output'] === 'string' ? item['output'] : '';
    return `### tool ${name} (${at})\n\n${title} · ${status}\n\n${output}`;
  }
  if (kind === 'notice' && typeof item['text'] === 'string') return `### notice (${at})\n\n${item['text']}`;
  if (kind === 'approval' && typeof item['title'] === 'string') return `### approval (${at})\n\n${item['title']}`;
  return null;
}

async function readJsonlSummaries(file: string): Promise<string[]> {
  try {
    const text = await readFile(file, 'utf8');
    const lines: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue;
      try {
        const summary = summarizeTranscriptItem(JSON.parse(line) as unknown);
        if (summary !== null) lines.push(summary);
      } catch {
        /* 손상 행은 건너뛴다 */
      }
    }
    return lines;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function fitMarkdown(header: string, body: string): string {
  const notice = '\n\n> 상한(512 KiB)을 넘어 최근 대화만 남겼습니다.\n';
  let content = `${header}\n${body}`;
  if (Buffer.byteLength(content, 'utf8') <= ARCHIVE_MAX_BYTES) return content.endsWith('\n') ? content : `${content}\n`;
  const blocks = body.split('\n\n---\n\n');
  while (blocks.length > 1) {
    blocks.shift();
    content = `${header}${notice}\n${blocks.join('\n\n---\n\n')}`;
    if (Buffer.byteLength(content, 'utf8') <= ARCHIVE_MAX_BYTES) return content.endsWith('\n') ? content : `${content}\n`;
  }
  const budget = ARCHIVE_MAX_BYTES - Buffer.byteLength(`${header}${notice}`, 'utf8') - 16;
  const clipped = Buffer.from(blocks[0] ?? '', 'utf8').subarray(Math.max(0, Buffer.byteLength(blocks[0] ?? '', 'utf8') - Math.max(0, budget))).toString('utf8');
  return `${header}${notice}\n${clipped}\n`;
}

async function uniqueArchivePath(dir: string, stamp: string, dept: string, ai: string): Promise<string> {
  const base = `${stamp}_${dept}_${ai}`;
  for (let suffix = 0; suffix < 10_000; suffix++) {
    const name = suffix === 0 ? `${base}.md` : `${base}-${suffix + 1}.md`;
    const dest = path.join(dir, name);
    try {
      await stat(dest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return dest;
      throw error;
    }
  }
  throw new Error('아카이브 파일 이름을 만들 수 없습니다.');
}

function archiveHeader(slot: RetiredSlot, at: string, restructureId: string): string {
  const ai = hubFolderId(slot.cli) ?? slot.cli;
  return [
    `# 삭제 세션 아카이브`,
    '',
    `- **삭제 전 부서명:** ${slot.dept}`,
    `- **담당 AI:** ${ai}`,
    `- **모델:** ${slot.model}`,
    `- **삭제 시각:** ${at}`,
    `- **개편 ID:** ${restructureId}`,
    `- **${ARCHIVE_REF_PERMISSION}**`,
    '',
    '## 대화',
    '',
  ].join('\n');
}

export async function archiveRetiredSessions(input: ArchiveRetiredInput): Promise<ArchiveRetiredResult> {
  const files: string[] = [];
  const warnings: string[] = [];
  const now = input.now ?? new Date();
  const stamp = formatArchiveStamp(now);
  const at = now.toISOString();
  const root = await realpath(input.workspaceRoot);
  const dir = await assertRealpathInsideWorkspace(root, path.join(root, RETIRED_SESSIONS_REL));
  await mkdir(dir, { recursive: true });
  const realDir = await realpath(dir);

  for (const slot of input.slots) {
    try {
      const ai = hubFolderId(slot.cli) ?? sanitizeDeptForFilename(slot.cli);
      const dest = await uniqueArchivePath(realDir, stamp, sanitizeDeptForFilename(slot.dept), ai);
      const bounded = await assertRealpathInsideWorkspace(root, dest);
      const chatDir = path.join(input.userDataDir, 'chat');
      const latest = path.join(chatDir, historyFileName(input.projectId, slot.roleKey));
      const previous = latest.replace(/\.jsonl$/, '.1.jsonl');
      const summaries = [...await readJsonlSummaries(previous), ...await readJsonlSummaries(latest)];
      const body = summaries.length === 0
        ? EMPTY_HISTORY
        : redactHandoverText(summaries.join('\n\n---\n\n')).replace(/\u0000/g, '');
      const markdown = fitMarkdown(archiveHeader(slot, at, input.restructureId), body);
      await writeFileAtomically(bounded, markdown);
      files.push(path.posix.join(RETIRED_SESSIONS_REL, path.basename(bounded)));
    } catch (error) {
      warnings.push(`${slot.dept}: ${error instanceof Error ? error.message : '아카이브 실패'}`);
    }
  }
  return { files, warnings };
}
