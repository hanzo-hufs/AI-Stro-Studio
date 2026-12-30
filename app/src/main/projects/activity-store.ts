import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { appendFile, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CliId } from '../../../contracts/cli-adapter';
import type {
  ActivityEventKind, ActivityEventRecord, ActivitySummaryResponse, IpcInvokeMap,
} from '../../../contracts/ipc-channels';
import { writeFileAtomically } from './atomic-file';

const MAX_LINES = 10_000;
/** 상한을 넘으면 이만큼만 남긴다. 여유분이 있어야 다음 이벤트부터 다시 한 줄씩 덧붙일 수 있다. */
const TRIMMED_LINES = 8_000;
const DEFAULT_DAYS = 182;
const titles: Readonly<Record<ActivityEventKind, string>> = {
  'turn.completed': '턴 완료',
  'report.complete': '보고서 완료',
  'task.issued': '지시서 발행',
  'approval.decided': '승인 결정',
};

type ActivityRecordInput = Omit<ActivityEventRecord, 'id' | 'at' | 'day' | 'title'>;
type HubActivityInput = Omit<ActivityRecordInput, 'kind' | 'taskId'> & {
  readonly kind: 'report.complete' | 'task.issued';
  readonly taskId: string;
};
type SummaryRequest = IpcInvokeMap['activity:summary']['request'];

interface ActivityStoreOptions {
  readonly userDataDir: string;
  readonly now?: () => Date | number;
}

interface Snapshot {
  readonly file: Stats | null;
  readonly lineCount: number;
  readonly endsWithNewline: boolean;
  readonly records: ActivityEventRecord[];
}

const pending = new Map<string, Promise<unknown>>();

function localDay(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function perCli<T>(create: () => T): Record<CliId, T> {
  return { claude: create(), codex: create(), agy: create(), copilot: create(), deepseek: create(), grok: create() };
}

function validTokens(count: unknown): count is number {
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
}

function parseRecord(line: string): ActivityEventRecord | null {
  let value: Partial<ActivityEventRecord> | null;
  try {
    value = JSON.parse(line) as Partial<ActivityEventRecord> | null;
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  const { id, at, day, projectId, projectName, cli, dept, kind, title, taskId, inputTokens, outputTokens, cachedInputTokens } = value;
  if (typeof id !== 'string' || id.length === 0 || typeof at !== 'string' || !Number.isFinite(Date.parse(at))
    || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
    || typeof projectId !== 'string' || typeof projectName !== 'string' || typeof dept !== 'string'
    || (cli !== 'claude' && cli !== 'codex' && cli !== 'agy' && cli !== 'copilot' && cli !== 'deepseek' && cli !== 'grok')
    || typeof kind !== 'string' || !Object.hasOwn(titles, kind) || typeof title !== 'string'
    || (taskId !== null && typeof taskId !== 'string') || !validTokens(inputTokens) || !validTokens(outputTokens)) {
    return null;
  }
  return Object.freeze({
    id, at, day, projectId, projectName, cli, dept, kind, title: titles[kind], taskId, inputTokens, outputTokens,
    ...(validTokens(cachedInputTokens) && cachedInputTokens > 0 ? { cachedInputTokens } : {}),
  });
}

async function activityStat(file: string): Promise<Stats | null> {
  try {
    return await stat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function sameFile(previous: Stats | null, current: Stats | null): boolean {
  if (previous === null || current === null) return previous === current;
  return previous.ino === current.ino && previous.size === current.size
    && previous.mtimeMs === current.mtimeMs && previous.ctimeMs === current.ctimeMs;
}

export function createActivityStore(options: ActivityStoreOptions) {
  const directory = path.resolve(options.userDataDir, 'activity');
  const file = path.join(directory, 'events.jsonl');
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const now = options.now ?? Date.now;
  let snapshot: Snapshot | undefined;

  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const previous = pending.get(key) ?? Promise.resolve();
    const operation = previous.then(run, run);
    pending.set(key, operation);
    const clear = () => { if (pending.get(key) === operation) pending.delete(key); };
    void operation.then(clear, clear);
    return operation;
  }

  async function load(): Promise<Snapshot> {
    const current = await activityStat(file);
    if (snapshot !== undefined && sameFile(snapshot.file, current)) return snapshot;

    const content = current === null ? '' : await readFile(file, 'utf8');
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const records: ActivityEventRecord[] = [];
    for (const line of lines.slice(-MAX_LINES)) {
      const event = parseRecord(line);
      if (event !== null) records.push(event);
    }
    snapshot = { file: current, lineCount: lines.length, endsWithNewline: content.endsWith('\n'), records };
    return snapshot;
  }

  function createEvent(input: ActivityRecordInput): ActivityEventRecord {
    const date = new Date(now());
    // Construct the stored shape explicitly. Titles come from the event kind.
    return Object.freeze({
      id: randomUUID(),
      at: date.toISOString(),
      day: localDay(date),
      projectId: input.projectId,
      projectName: input.projectName,
      cli: input.cli,
      dept: input.dept,
      kind: input.kind,
      title: titles[input.kind],
      taskId: input.taskId,
      inputTokens: validTokens(input.inputTokens) ? input.inputTokens : 0,
      outputTokens: validTokens(input.outputTokens) ? input.outputTokens : 0,
      ...(validTokens(input.cachedInputTokens) && input.cachedInputTokens > 0 ? { cachedInputTokens: input.cachedInputTokens } : {}),
    });
  }

  async function persist(current: Snapshot, event: ActivityEventRecord): Promise<ActivityEventRecord> {
    let records = current.records;
    let lineCount = current.lineCount + 1;
    snapshot = undefined;
    if (lineCount > MAX_LINES) {
      records = [...records.slice(-(TRIMMED_LINES - 1)), event];
      await writeFileAtomically(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
      lineCount = records.length;
    } else {
      if (current.file === null) await mkdir(directory, { recursive: true });
      const separator = current.lineCount > 0 && !current.endsWithNewline ? '\n' : '';
      await appendFile(file, separator + JSON.stringify(event) + '\n', { mode: 0o600 });
      records.push(event);
    }
    const written = await activityStat(file).catch(() => null);
    if (written !== null) snapshot = { file: written, lineCount, endsWithNewline: true, records };
    return event;
  }

  return {
    async record(input: ActivityRecordInput): Promise<ActivityEventRecord> {
      const event = createEvent(input);
      return serialize(async () => persist(await load(), event));
    },

    async recordHubEvent(input: HubActivityInput): Promise<ActivityEventRecord | null> {
      const event = createEvent(input);
      return serialize(async () => {
        const current = await load();
        // Opening a watcher can replay task and report files already in the activity log.
        if (current.records.some((prior) => prior.projectId === event.projectId && prior.kind === event.kind
          && prior.cli === event.cli && prior.taskId === event.taskId)) return null;
        return persist(current, event);
      });
    },

    async summary(request: SummaryRequest = {}): Promise<ActivitySummaryResponse> {
      const { projectId, days = DEFAULT_DAYS } = request;
      const dayCount = Number.isFinite(days) ? Math.max(1, Math.min(366, Math.trunc(days))) : DEFAULT_DAYS;
      const today = new Date(now());
      today.setHours(12, 0, 0, 0);
      return serialize(async () => {
        const buckets = new Map<string, { day: string; count: number; tokens: number; byCli: Record<CliId, number> }>();
        for (let offset = dayCount - 1; offset >= 0; offset -= 1) {
          const date = new Date(today);
          date.setDate(today.getDate() - offset);
          const day = localDay(date);
          buckets.set(day, { day, count: 0, tokens: 0, byCli: perCli(() => 0) });
        }

        let totalTurns = 0;
        let totalTokens = 0;
        let totalReports = 0;
        const byCli = perCli(() => ({ count: 0, tokens: 0 }));
        const recent: ActivityEventRecord[] = [];
        const { records } = await load();
        for (let index = records.length - 1; index >= 0; index -= 1) {
          const event = records[index];
          if (event === undefined || (projectId != null && event.projectId !== projectId)) continue;
          const bucket = buckets.get(event.day);
          if (bucket === undefined) continue;

          const tokens = event.inputTokens + event.outputTokens;
          bucket.count += 1;
          bucket.tokens += tokens;
          bucket.byCli[event.cli] += 1;
          byCli[event.cli].count += 1;
          byCli[event.cli].tokens += tokens;
          totalTokens += tokens;
          if (event.kind === 'turn.completed') totalTurns += 1;
          if (event.kind === 'report.complete') totalReports += 1;
          recent.push(event);
        }
        recent.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
        return { days: [...buckets.values()], recent: recent.slice(0, 60), totalTurns, totalTokens, totalReports, byCli };
      });
    },
  };
}
