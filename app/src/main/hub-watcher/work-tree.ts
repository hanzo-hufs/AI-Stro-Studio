import { createHash } from 'node:crypto';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { WorkTreeNodePayload, WorkTreeNodeStatus, WorkTreeResponse, WorkTreeTimelineEntry, WorkTreeTopicPayload } from '../../../contracts/ipc-channels';
import { parseProjectDiscussions } from './discussions-parser';
import { headerFields, proseLines, tableCells, taskIdPattern, taskIds, unmark } from './markdown';
import { parseStatus } from './plan-parser';
import { inside } from './workspace-path';

const HEADER_BYTES = 16 * 1024;
const STATUS_BYTES = 4 * 1024 * 1024;
const STATUS_PATH = '_ai_hub/00_plan/STATUS.md';
// 완료된 옛 작업을 분리해 둔 선택적 장부. 없으면 STATUS.md만으로 동작한다.
const STATUS_ARCHIVE_PATH = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
// 타임라인(DEC-275): 결정 기록과 설치판 증거는 결정 장부의 제목 칸에서만 읽는다.
const DECISION_PATH = '_ai_hub/00_plan/DECISION_LOG.md';
const DECISION_ARCHIVE_PATH = '_ai_hub/00_plan/DECISION_ARCHIVE.md';
const HEAD_STATE_PATH = '_ai_hub/00_plan/HEAD_STATE.md';
const MAX_TIMELINE = 1_000;
const MAX_TIMELINE_TITLE = 200;
const decisionIdPattern = /^DEC-\d+$/;
// 설치판 증거: 인스톨러 파일명(버전 포함)과 "패키징/빌드/패치 완료" 표현이 제목에 함께 있을 때만 인정한다.
const installerPattern = /AI-Stro-Setup-(\d+\.\d+\.\d+)\.exe/;
const installerDonePattern = /(?:패키징|빌드|패치)\s*완료/;
const MAX_DRAFT_DEPTH = 6;
const MAX_DRAFT_DIRS = 128;
const MAX_DRAFT_FILES = 200;
// 초안과 무관한 항목이 한 디렉터리에 몰려 있어도 순회량을 제한한다.
const MAX_DRAFT_ENTRIES = 8_192;

const statuses = new Map<string, WorkTreeNodeStatus>([
  ['검수완료', 'done'], ['발행됨', 'issued'], ['보고수신', 'reported'], ['보완필요', 'needs-revision'],
  ['취소됨', 'cancelled'], ['대체됨', 'superseded'], ['진행중', 'running'], ['진행 중', 'running'],
  ['예정', 'planned'], ['보류', 'hold'],
]);

async function checkedPath(root: string, relative: string) {
  let file = root;
  for (const component of relative.split('/')) {
    if (!component || component === '.' || component === '..' || /[\\:\p{Cc}]|[. ]$/u.test(component)) return null;
    file = path.join(file, component);
    if ((await lstat(file)).isSymbolicLink()) return null;
  }
  const resolved = await realpath(file);
  return inside(root, resolved) && path.relative(file, resolved) === '' ? resolved : null;
}

async function readText(root: string, relative: string, limit: number, prefix = false) {
  try {
    const file = await checkedPath(root, relative);
    if (file === null || !(await lstat(file)).isFile()) return null;
    const handle = await open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || (!prefix && stat.size > limit)) return null;
      if (await checkedPath(root, relative) !== file) return null;
      const current = await lstat(file);
      if (stat.dev !== current.dev || stat.ino !== current.ino) return null;
      const buffer = Buffer.alloc(Math.min(stat.size, limit));
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      let text = buffer.toString('utf8', 0, offset);
      if (prefix && stat.size > limit) text = text.slice(0, text.lastIndexOf('\n') + 1);
      if (text.includes('\0')) return null;
      return { text, updatedAt: stat.mtime.toISOString() };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function draftPaths(root: string): Promise<string[]> {
  const pending = [{ dir: 'docs/design', depth: 0 }];
  const result: string[] = [];
  let examined = 0;
  scan: for (const { dir, depth } of pending) {
    try {
      const checked = await checkedPath(root, dir);
      if (checked === null) continue;
      const entries = await opendir(checked);
      const staged = dir.endsWith('/staged-tasks');
      for await (const entry of entries) {
        examined += 1;
        const relative = `${dir}/${entry.name}`;
        if (depth < MAX_DRAFT_DEPTH && pending.length < MAX_DRAFT_DIRS && entry.isDirectory()) {
          pending.push({ dir: relative, depth: depth + 1 });
        }
        if (staged && entry.isFile() && entry.name.endsWith('.draft.md')) result.push(relative);
        if (examined >= MAX_DRAFT_ENTRIES || result.length >= MAX_DRAFT_FILES) break scan;
      }
    } catch {
      // 누락되거나 접근할 수 없는 디렉터리는 이미 모은 결과에 영향을 주지 않는다.
    }
  }
  return result.sort();
}

async function reportUpdatedAt(root: string, relative: string | null): Promise<string | null> {
  if (relative === null) return null;
  try {
    const report = await checkedPath(root, relative);
    const stat = report === null ? null : await lstat(report);
    return stat?.isFile() ? stat.mtime.toISOString() : null;
  } catch {
    return null;
  }
}

function clean(value: string): string {
  return value.replace(/[`*]/g, '').trim().replace(/\s+/g, ' ');
}

function metadata(text: string) {
  const lines = proseLines(text.replace(/<!--[\s\S]*?(?:-->|$)/g, ''));
  const sectionStart = lines.findIndex(line => /^##\s/.test(line));
  const header = lines.slice(0, sectionStart < 0 ? undefined : sectionStart);
  const fields = headerFields(header.flatMap(line => line.split(/\s+·\s+(?=\*\*[^*]+:\*\*)/).map((part, index) => index === 0 ? part : `- ${part}`)));
  const heading = header.find(line => /^#\s+지시서\s*:/.test(line)) ?? header.find(line => /^#\s+/.test(line)) ?? '';
  const textField = (key: string) => clean(fields.get(key) ?? '');
  const title = textField('제목') || clean(heading.replace(/^#\s+(?:지시서\s*:\s*)?(?:\[TASK-[\w-]+\]\s*)?/, ''));
  const priority = /^(긴급|높음|보통|낮음)(?=$|\s|\()/.exec(textField('우선순위'))?.[1] as WorkTreeNodePayload['priority'] | undefined;
  const parent = textField('상위 요청');
  return {
    id: unmark(fields.get('작업 ID') ?? ''), title,
    ai: textField('담당 AI'),
    topic: /^(?:없음|해당 없음|[-—])$/.test(parent) ? '' : parent,
    dependsOn: taskIds(fields.get('선행 작업 / 의존성') ?? fields.get('선행 작업') ?? fields.get('선행') ?? ''),
    priority: priority ?? null,
    holdReason: textField('보류 사유') || textField('보류 이유') || null,
    held: /^보류(?:$|\s|[(:：])/.test(textField('상태')) || /(?:\[보류\]|(?:^|\s)보류(?:$|\s|[:：]))/.test(title),
  };
}

function topicFor(parent: string, title: string) {
  const topicTitle = (parent || /^v\d+(?:\.\d+)+(?:\s*\([^)]*\))?/i.exec(title)?.[0]
    || /^[\[(]([^\])]+)[\])]/.exec(title)?.[1] || '기타 작업').normalize('NFC');
  return { topicTitle, topicId: createHash('sha256').update(topicTitle).digest('hex').slice(0, 24) };
}

function statusDetails(text: string) {
  const details = new Map<string, { title: string; status: string; taskPath: string; reportPath: string }>();
  let columns: string[] = [];
  for (const line of proseLines(text)) {
    const cells = tableCells(line);
    if (cells.length === 0 || columns.length === 0) {
      columns = cells;
      continue;
    }
    if (cells.length !== columns.length) continue;
    const column = (name: string) => cells[columns.indexOf(name)] ?? '';
    const id = column('작업 ID');
    if (taskIdPattern.test(id) && column('상태')) {
      details.set(id, { title: clean(column('제목')), status: clean(column('상태')),
        taskPath: column('지시서 경로'), reportPath: column('보고서 경로') });
    }
  }
  return details;
}

function summarize(nodes: readonly WorkTreeNodePayload[]): WorkTreeTopicPayload[] {
  const topics = new Map<string, WorkTreeTopicPayload>();
  for (const node of nodes) {
    const previous = topics.get(node.topicId);
    const active = ['running', 'issued', 'reported', 'needs-revision'].includes(node.status);
    const priorDate = previous?.updatedAt ?? '';
    const updatedAt = ((node.updatedAt ?? '') > priorDate ? node.updatedAt : priorDate) || null;
    topics.set(node.topicId, {
      id: node.topicId, title: node.topicTitle, total: (previous?.total ?? 0) + 1,
      done: (previous?.done ?? 0) + Number(node.status === 'done'),
      active: (previous?.active ?? 0) + Number(active),
      isHold: (previous?.isHold ?? true) && node.status === 'hold', updatedAt,
    });
  }
  return [...topics.values()].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.title.localeCompare(b.title, 'ko'));
}

interface DecisionRow {
  readonly id: string;
  readonly archived: boolean;
  readonly title: string;
  readonly at: string | null;
  readonly tasks: readonly string[];
  readonly release: string | null;
}

function decisionRows(text: string, archived = false): DecisionRow[] {
  const seen = new Set<string>();
  const rows: DecisionRow[] = [];
  for (const line of proseLines(text)) {
    const cells = tableCells(line);
    const id = cells[0] ?? '';
    if (cells.length < 2 || !decisionIdPattern.test(id) || seen.has(id)) continue;
    seen.add(id);
    const raw = cells[1] ?? '';
    const stamp = /(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*KST/.exec(raw);
    const parsed = stamp ? new Date(`${stamp[1]}T${stamp[2]}:00+09:00`) : null;
    rows.push({
      id, archived, title: clean(raw.replace(/\*\*/g, '')).slice(0, MAX_TIMELINE_TITLE),
      at: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null,
      tasks: taskIds(raw),
      release: installerDonePattern.test(raw) ? installerPattern.exec(raw)?.[1] ?? null : null,
    });
  }
  return rows;
}

/** 현행·아카이브가 이미 합쳐진 노드(현행 우선)와 결정 장부를 이어 타임라인을 만든다. */
function buildTimeline(nodes: readonly WorkTreeNodePayload[], decisions: readonly DecisionRow[]): WorkTreeTimelineEntry[] {
  const decisionsById = new Map(decisions.map(decision => [decision.id, decision]));
  const firstDecision = new Map<string, string>();
  const installed = new Map<string, { version: string; decisionId: string }>();
  for (const decision of decisions) {
    for (const task of decision.tasks) {
      if (!firstDecision.has(task)) firstDecision.set(task, decision.id);
      if (decision.release !== null && !installed.has(task)) installed.set(task, { version: decision.release, decisionId: decision.id });
    }
  }
  const entries: WorkTreeTimelineEntry[] = decisions.map(decision => ({
    id: `decision:${decision.id}`, title: decision.title, at: decision.at, status: 'decided', decisionId: decision.id,
    ...(decision.archived ? { decisionArchived: true } : {}),
  }));
  for (const node of nodes) {
    if (node.isDraft) continue;
    const reviewed = node.status === 'done';
    const active = ['running', 'issued', 'reported', 'needs-revision'].includes(node.status);
    if (!reviewed && !active) continue;
    // 검수 완료 작업만 설치판 증거와 연결한다: 결정 제목에 이름이 있고 인스톨러 완료 표현이 있을 때 한정.
    const release = reviewed ? installed.get(node.id) : undefined;
    const decisionId = release?.decisionId ?? firstDecision.get(node.id);
    const matchingDecision = decisionId === undefined ? undefined : decisionsById.get(decisionId);
    entries.push({
      id: `task:${node.id}`, title: node.title.slice(0, MAX_TIMELINE_TITLE), at: node.updatedAt,
      status: release ? 'released' : reviewed ? 'reviewed' : 'in-progress', taskId: node.id,
      ...(decisionId === undefined ? {} : { decisionId }),
      ...(matchingDecision?.archived ? { decisionArchived: true } : {}),
      ...(release ? { releaseVersion: release.version } : {}),
    });
  }
  return entries
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.id.localeCompare(b.id))
    .slice(0, MAX_TIMELINE);
}

export async function buildWorkTree(projectDir: string): Promise<WorkTreeResponse> {
  const updatedAt = new Date().toISOString();
  const root = await realpath(projectDir).catch(() => null);
  if (root === null) return { ok: false, topics: [], nodes: [], updatedAt, error: '프로젝트 폴더를 읽을 수 없습니다.' };
  const board = await readText(root, STATUS_PATH, STATUS_BYTES);
  const archive = await readText(root, STATUS_ARCHIVE_PATH, STATUS_BYTES);
  // 동일 taskId가 양쪽에 있으면 STATUS.md(최신) 항목이 우선한다: 아카이브 행을 먼저 두고 상세는 STATUS.md가 덮어쓴다.
  const details = new Map([...statusDetails(archive?.text ?? ''), ...statusDetails(board?.text ?? '')]);
  const boardRows = parseStatus(board?.text ?? '').rows;
  const boardIds = new Set(boardRows.map(row => row.id));
  const entries = [
    ...parseStatus(archive?.text ?? '').rows.filter(row => !boardIds.has(row.id)).map(row => ({ row, boardTime: archive?.updatedAt ?? null })),
    ...boardRows.map(row => ({ row, boardTime: board?.updatedAt ?? null })),
  ];
  const nodes = new Map<string, WorkTreeNodePayload>();
  for (const { row, boardTime } of entries) {
    const detail = details.get(row.id);
    const rawStatus = detail?.status ?? row.state;
    const status = statuses.get(row.state.trim()) ?? statuses.get(rawStatus.split(/[\s(]/)[0] ?? '') ?? 'planned';
    const base = row.ai === null ? null : `_ai_hub/${row.ai}`;
    const taskPath = base === null ? null : `${base}/tasks/${row.id}.md`;
    const expectedReport = base === null ? null : `${base}/reports/${row.id}_report.md`;
    const reportPath = detail?.reportPath === expectedReport ? expectedReport : null;
    const inCancelledDir = detail?.taskPath.replace(/\\/g, '/').includes('/_cancelled/') ?? false;
    const task = taskPath === null || inCancelledDir || status === 'cancelled' ? null : await readText(root, taskPath, HEADER_BYTES, true);
    const meta = metadata(task?.text ?? '');
    const title = meta.title || detail?.title || row.id;
    const reportTime = await reportUpdatedAt(root, reportPath);
    const taskTime = task?.updatedAt ?? '';
    nodes.set(row.id, {
      id: row.id, ...topicFor(meta.topic, title), title, ai: row.ai, status, rawStatus,
      dependsOn: meta.dependsOn.filter(id => id !== row.id), priority: meta.priority,
      taskPath: task ? taskPath : null, reportPath,
      isDraft: false, holdReason: null, updatedAt: ((reportTime ?? '') > taskTime ? reportTime : taskTime) || boardTime,
    });
  }
  for (const relative of await draftPaths(root)) {
    const draft = await readText(root, relative, HEADER_BYTES, true);
    if (draft === null) continue;
    const meta = metadata(draft.text);
    const id = taskIdPattern.test(meta.id) ? meta.id : `draft:${relative}`;
    if (nodes.has(id) || !meta.title) continue;
    const ai = /^(claude|codex|gemini|copilot|deepseek|grok)$/i.test(meta.ai) ? meta.ai.toLowerCase() as WorkTreeNodePayload['ai'] : null;
    const status = meta.holdReason || meta.held ? 'hold' : 'planned';
    nodes.set(id, {
      id, ...topicFor(meta.topic, meta.title), title: meta.title, ai, status, rawStatus: status === 'hold' ? '보류' : '예정',
      dependsOn: meta.dependsOn.filter(dependency => dependency !== id), priority: meta.priority,
      taskPath: relative, reportPath: null, isDraft: true, holdReason: meta.holdReason, updatedAt: draft.updatedAt,
    });
  }
  const result = [...nodes.values()];
  const [decisionLog, decisionArchive, headState] = await Promise.all([
    readText(root, DECISION_PATH, STATUS_BYTES),
    readText(root, DECISION_ARCHIVE_PATH, STATUS_BYTES),
    readText(root, HEAD_STATE_PATH, STATUS_BYTES),
  ]);
  const currentDecisions = decisionRows(decisionLog?.text ?? '');
  const currentIds = new Set(currentDecisions.map(decision => decision.id));
  const archivedDecisions = decisionRows(decisionArchive?.text ?? '', true).filter(decision => !currentIds.has(decision.id));
  const timeline = buildTimeline(result, [...archivedDecisions, ...currentDecisions]);
  const discussions = parseProjectDiscussions({
    decisionLog: decisionLog?.text ?? null,
    decisionArchive: decisionArchive?.text ?? null,
    headState: headState?.text ?? null,
    statusText: board?.text ?? null,
  });
  return { ok: true, topics: summarize(result), nodes: result, updatedAt, error: null, timeline, discussions };
}
