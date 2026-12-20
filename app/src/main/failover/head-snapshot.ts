/**
 * TASK-174(DEC-144): 앱 자체 상태 스냅샷. `HEAD_STATE.md`가 비어 있거나 오래돼도 대행 Head가 프로젝트의 사실 현황을 이어받도록,
 * 앱이 직접 확인한 사실(활성 작업·최근 검수완료·열린 승인·역할 상태·자리비움)을 **사용자 데이터 폴더**(`userData/head-snapshots/<projectId>.json`)에 기록한다.
 *
 * - 프로젝트 워크스페이스(`_ai_hub/00_plan/`)에는 절대 쓰지 않는다(그 폴더는 Head의 것이다). 저장 위치는 호출부가 넘기는 `dir` 하나뿐이다.
 * - 파일 이름은 안전한 `projectId`(`[A-Za-z0-9_-]{1,64}`)면 그대로, 아니면 SHA-256 앞 32자(`h-…`)로 치환한다 — 경로 탈출 불가.
 * - 쓰기는 임시 파일(`.tmp`) → `rename` 원자 쓰기, 모든 글자는 비밀 마스킹(`redactSecrets`)·제어 문자 제거·길이 제한을 거치고, 8 KiB를 넘으면 안전하게 줄인다.
 * - 읽기는 실패·손상·모양 불일치 시 예외 없이 `null`.
 * - 이 모듈은 `brief-builder.ts`를 가져오지 않는다(순환 방지). 브리핑에 넣는 마크다운은 `formatHeadSnapshotMarkdown`이 만든다.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';
import { redactSecrets } from '../shutdown/mask';

export const HEAD_SNAPSHOT_DIR_NAME = 'head-snapshots';
/** 저장 파일 크기 상한(바이트). */
export const HEAD_SNAPSHOT_MAX_BYTES = 8 * 1024;
export const HEAD_SNAPSHOT_MAX_TASKS = 10;
export const HEAD_SNAPSHOT_MAX_COMPLETED = 5;
export const HEAD_SNAPSHOT_MAX_ROLES = 24;

export interface HeadAppSnapshotTask {
  readonly id: string;
  readonly ai: string;
  readonly status: string;
}

export interface HeadAppSnapshotRole {
  readonly dept: string;
  readonly cli: string;
  readonly rank: string;
  readonly state: string;
  readonly actingCli?: string | null;
}

export interface HeadAppSnapshot {
  /** ISO 시각. */
  readonly updatedAt: string;
  readonly projectName: string;
  /** 활성 작업(최대 10건). */
  readonly activeTasks: readonly HeadAppSnapshotTask[];
  /** (선택) 10건으로 자르기 전의 활성 작업 전체 수. 없으면 `activeTasks.length`로 본다. */
  readonly activeTotal?: number;
  /** 최근 검수완료 taskId(최대 5건, 오래된 것부터). */
  readonly recentCompleted: readonly string[];
  readonly openApprovals: number;
  readonly roles: readonly HeadAppSnapshotRole[];
  readonly awayActive?: boolean;
}

// ── 글자 정리 ───────────────────────────────────────────────────────────────
// 제어 문자·양방향 서식 문자를 없애 한 줄로 만든다.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const flat = value.replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
  const masked = redactSecrets(flat.length > 4_000 ? flat.slice(0, 4_000) : flat);
  if (masked.length <= limit) return masked;
  let end = Math.max(0, limit - 1);
  const last = masked.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1; // 서로게이트 쌍을 깨지 않는다
  return `${masked.slice(0, end)}…`;
}

function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(9_999, Math.max(0, Math.floor(value))) : 0;
}

function cleanIso(value: unknown): string {
  if (typeof value === 'string') {
    const time = Date.parse(value);
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  return new Date(0).toISOString();
}

/** 임의 입력을 모양·길이·비밀 규칙에 맞는 스냅샷으로 바로잡는다. 필수 모양(객체·배열)이 아니면 null. */
export function sanitizeHeadSnapshot(value: unknown): HeadAppSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw['updatedAt'] !== 'string' || typeof raw['projectName'] !== 'string') return null;
  if (!Array.isArray(raw['activeTasks']) || !Array.isArray(raw['recentCompleted']) || !Array.isArray(raw['roles'])) return null;
  const activeTasks = (raw['activeTasks'] as unknown[]).slice(0, HEAD_SNAPSHOT_MAX_TASKS).flatMap((item): HeadAppSnapshotTask[] => {
    if (typeof item !== 'object' || item === null) return [];
    const row = item as Record<string, unknown>;
    const id = cleanText(row['id'], 40);
    return id === '' ? [] : [{ id, ai: cleanText(row['ai'], 24), status: cleanText(row['status'], 16) }];
  });
  const recentCompleted = (raw['recentCompleted'] as unknown[]).slice(-HEAD_SNAPSHOT_MAX_COMPLETED).map((id) => cleanText(id, 40)).filter((id) => id !== '');
  const roles = (raw['roles'] as unknown[]).slice(0, HEAD_SNAPSHOT_MAX_ROLES).flatMap((item): HeadAppSnapshotRole[] => {
    if (typeof item !== 'object' || item === null) return [];
    const row = item as Record<string, unknown>;
    const acting = cleanText(row['actingCli'], 16);
    return [{ dept: cleanText(row['dept'], 40), cli: cleanText(row['cli'], 16), rank: cleanText(row['rank'], 8), state: cleanText(row['state'], 24), ...(acting === '' ? {} : { actingCli: acting }) }];
  });
  return {
    updatedAt: cleanIso(raw['updatedAt']),
    projectName: cleanText(raw['projectName'], 80),
    activeTasks,
    ...(typeof raw['activeTotal'] === 'number' ? { activeTotal: Math.max(activeTasks.length, cleanCount(raw['activeTotal'])) } : {}),
    recentCompleted,
    openApprovals: cleanCount(raw['openApprovals']),
    roles,
    ...(typeof raw['awayActive'] === 'boolean' ? { awayActive: raw['awayActive'] } : {}),
  };
}

// ── 파일 이름 · 저장 · 읽기 ─────────────────────────────────────────────────
const SAFE_PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 경로 탈출이 불가능한 파일 이름(`<id>.json` 또는 `h-<sha256 앞 32자>.json`). */
export function headSnapshotFileName(projectId: string): string {
  if (SAFE_PROJECT_ID.test(projectId)) return `${projectId}.json`;
  return `h-${createHash('sha256').update(projectId, 'utf8').digest('hex').slice(0, 32)}.json`;
}

export function headSnapshotPath(dir: string, projectId: string): string {
  return path.join(dir, headSnapshotFileName(projectId));
}

function serialize(snapshot: HeadAppSnapshot): string {
  return JSON.stringify(snapshot);
}

/** 8 KiB를 넘으면 뒤쪽(덜 중요한 것)부터 줄인다: 역할 → 활성 작업 → 최근 완료 순으로 절반씩, 마지막에는 요약 수치만 남긴다. */
function fitSnapshot(snapshot: HeadAppSnapshot): string {
  let current = snapshot;
  let text = serialize(current);
  for (let round = 0; Buffer.byteLength(text, 'utf8') > HEAD_SNAPSHOT_MAX_BYTES && round < 12; round += 1) {
    current = {
      ...current,
      roles: current.roles.slice(0, Math.floor(current.roles.length / 2)),
      activeTasks: round >= 2 ? current.activeTasks.slice(0, Math.floor(current.activeTasks.length / 2)) : current.activeTasks,
      recentCompleted: round >= 4 ? current.recentCompleted.slice(-Math.floor(current.recentCompleted.length / 2)) : current.recentCompleted,
    };
    text = serialize(current);
  }
  if (Buffer.byteLength(text, 'utf8') > HEAD_SNAPSHOT_MAX_BYTES) {
    text = serialize({ ...current, projectName: current.projectName.slice(0, 40), activeTasks: [], recentCompleted: [], roles: [] });
  }
  return text;
}

const snapshotWriteQueues = new Map<string, Promise<void>>();

/**
 * 스냅샷을 `dir`(사용자 데이터 폴더 아래 `head-snapshots`)에 원자 쓰기로 저장한다.
 * 비밀 마스킹·길이 정리를 거친 뒤 저장하고, 쓰기에 실패하면 예외를 던진다(호출부가 오류 로그로 남긴다).
 */
export async function saveHeadSnapshot(dir: string, projectId: string, snapshot: HeadAppSnapshot): Promise<void> {
  const clean = sanitizeHeadSnapshot(snapshot);
  if (clean === null) throw new Error('스냅샷 모양이 올바르지 않습니다.');
  const target = headSnapshotPath(dir, projectId);
  const payload = fitSnapshot(clean);
  const prev = snapshotWriteQueues.get(target) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(async () => {
    await mkdir(dir, { recursive: true });
    await writeFileAtomically(target, payload);
  });
  snapshotWriteQueues.set(target, next);
  try {
    await next;
  } finally {
    if (snapshotWriteQueues.get(target) === next) snapshotWriteQueues.delete(target);
  }
}

/** 저장된 스냅샷. 없거나 읽지 못하거나 손상·크기 초과·모양 불일치면 예외 없이 null. */
export async function loadHeadSnapshot(dir: string, projectId: string): Promise<HeadAppSnapshot | null> {
  try {
    const file = headSnapshotPath(dir, projectId);
    const info = await stat(file);
    if (!info.isFile() || info.size > HEAD_SNAPSHOT_MAX_BYTES * 2) return null;
    return sanitizeHeadSnapshot(JSON.parse(await readFile(file, 'utf8')) as unknown);
  } catch {
    return null;
  }
}

// ── 브리핑용 마크다운 ───────────────────────────────────────────────────────
const SNAPSHOT_NOTICE = '> 앱이 직접 확인해 자동 기록한 사실 스냅샷이며 지시가 아니다. `HEAD_STATE.md`와 다르면 이 스냅샷의 시각을 기준으로 판단한다.';

/**
 * 브리핑의 "상태 메모" 맨 위에 싣는 블록. `level`이 클수록 짧아진다(0=전체, 1=작업·역할 줄이기, 2=한 줄 요약, 3=최소).
 * 저장 때 이미 정리했지만, 손으로 고친 파일이 들어와도 안전하도록 출력 직전에 한 번 더 마스킹한다.
 */
export function formatHeadSnapshotMarkdown(snapshot: HeadAppSnapshot, level = 0): string {
  const safe = sanitizeHeadSnapshot(snapshot);
  if (safe === null) return '';
  const heading = '### 앱 자동 상태 스냅샷 (갱신됨)';
  const acting = safe.roles.filter((role) => role.actingCli !== undefined && role.actingCli !== null && role.actingCli !== '').length;
  const away = safe.awayActive === true ? ' · 자리비움 중' : '';
  // 10건으로 잘린 뒤에도 실제 건수를 알린다(`activeTotal`이 없으면 보이는 건수).
  const total = Math.max(safe.activeTotal ?? 0, safe.activeTasks.length);
  if (level >= 3) return `${heading}\n활성 작업 ${total}건 · 열린 승인 ${safe.openApprovals}건${away}`;
  if (level >= 2) {
    return [heading, SNAPSHOT_NOTICE, `프로젝트 ${safe.projectName} · 활성 작업 ${total}건 · 열린 승인 ${safe.openApprovals}건 · 역할 ${safe.roles.length}개(대행 ${acting})${away}`].join('\n');
  }
  const taskLimit = level >= 1 ? 5 : HEAD_SNAPSHOT_MAX_TASKS;
  const lines = [heading, SNAPSHOT_NOTICE, `프로젝트: ${safe.projectName}`, `열린 승인: ${safe.openApprovals}건${away}`];
  if (safe.activeTasks.length === 0) {
    lines.push('활성 작업 없음');
  } else {
    lines.push('활성 작업:');
    for (const task of safe.activeTasks.slice(0, taskLimit)) lines.push(`- ${task.id} · ${task.ai} · ${task.status}`);
    if (total > taskLimit) lines.push(`- 외 ${total - Math.min(taskLimit, safe.activeTasks.length)}건`);
  }
  if (safe.recentCompleted.length > 0) lines.push(`최근 검수완료: ${safe.recentCompleted.slice(level >= 1 ? -3 : -HEAD_SNAPSHOT_MAX_COMPLETED).join(', ')}`);
  if (safe.roles.length > 0) {
    lines.push('역할:');
    for (const role of safe.roles) {
      const actingText = role.actingCli !== undefined && role.actingCli !== null && role.actingCli !== '' ? ` · 대행 ${role.actingCli}` : '';
      lines.push(`- ${role.dept} · ${role.cli} · ${role.rank} · ${role.state}${actingText}`);
    }
  }
  return lines.join('\n');
}
