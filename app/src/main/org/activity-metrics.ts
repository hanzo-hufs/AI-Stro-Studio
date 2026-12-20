/**
 * TASK-106 REQ-1: 부서별 활동 집계(순수 함수).
 * 입력은 활동 기록(`ActivityEventRecord`)의 일부 필드와 현재 조직 명단뿐이고, 입력을 바꾸지 않는다.
 * 나중에 `ActivitySummaryResponse.byDept`(HEAD_BACKLOG §5-8)가 그대로 가져다 쓸 수 있게 화면·저장소·파일 시스템을 모른다.
 */
import type { CliId } from '../../../contracts/cli-adapter';
import type { ActivityEventKind } from '../../../contracts/ipc-channels';

export type DiagnosticsWindow = '7d' | 'all';
export const WINDOW_MS = { '7d': 7 * 24 * 60 * 60 * 1000 } as const;

/** 집계에 필요한 활동 기록 필드(`ActivityEventRecord`의 부분집합). */
export interface ActivityRecordLike {
  readonly at: string;
  readonly projectId: string;
  readonly cli: CliId;
  readonly dept: string;
  readonly kind: ActivityEventKind;
  readonly taskId: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** 캐시 읽기 입력. 없으면 0으로 집계한다. */
  readonly cachedInputTokens?: number;
}

/** 집계에 필요한 조직 명단 필드(`ProjectRoleSpec`의 부분집합). */
export interface RosterRoleLike {
  readonly dept: string;
  readonly rank: 'Head' | 'Body';
  readonly cli: CliId;
}

export interface DeptActivity {
  /** 부서 이름(명단 표기 우선). 기록의 `dept`가 비어 있으면 null. */
  readonly dept: string | null;
  /** 현재 명단에 있는 부서인가(이름이 바뀌었거나 삭제된 부서의 옛 기록은 false). */
  readonly inRoster: boolean;
  readonly clis: readonly CliId[];
  readonly events: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly turns: number;
  readonly reports: number;
  readonly tasksIssued: number;
  readonly approvals: number;
  /** 프로젝트 토큰 합계 대비 비중(%, 소수 첫째 자리). 합계가 0이면 null(토큰을 알려 주지 않는 AI만 있을 때 추측하지 않는다). */
  readonly tokenSharePct: number | null;
  /** 프로젝트 기록 건수 대비 비중(%). 기록이 없으면 null. */
  readonly eventSharePct: number | null;
}

export interface ActivityTotals {
  readonly events: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly turns: number;
  readonly reports: number;
  readonly tasksIssued: number;
}

export interface ActivityAggregate {
  /** 창 시작 시각(ISO). `all`이면 null. 진단 파일에는 싣지 않는다(시간이 갈수록 값이 바뀌어 "내용이 같으면 쓰지 않음"을 깨므로). */
  readonly since: string | null;
  readonly totals: ActivityTotals;
  readonly depts: readonly DeptActivity[];
  /** Head 부서의 활동(부서 합산에서 분리). 기록이 없으면 null. */
  readonly head: DeptActivity | null;
}

export interface AggregateOptions {
  readonly now: number;
  readonly window: DiagnosticsWindow;
  readonly projectId: string;
  readonly roles: readonly RosterRoleLike[];
}

export function windowStart(now: number, window: DiagnosticsWindow): number | null {
  return window === 'all' ? null : now - WINDOW_MS[window];
}

const DEPT_NAME_MAX = 60;

/**
 * 출력용 부서 이름: 유니코드 NFC · 제어·방향·제로폭 같은 서식 문자 제거(Head가 읽는 파일로 지시문이 섞여 들어가지 않게) · 연속 공백 1칸 · 앞뒤 공백 제거 · 60자 제한.
 * 이름은 사용자가 정한 값이라 내용은 그대로 두고, 눈에 보이지 않는 문자와 길이만 정리한다.
 */
export function sanitizeDeptName(name: string): string {
  return Array.from(cleanName(name)).slice(0, DEPT_NAME_MAX).join('').trim();
}

/** 공백 구실을 하는 제어 문자(탭·줄바꿈·`\v`·`\f`·NEL)는 공백으로, 눈에 보이지 않는 채움·변형 선택 문자(한글 채움·점자 빈칸·결합 그래핌 이음쇠·변형 선택자)와 나머지 제어·서식 문자는 지운다. */
const WHITESPACE_CONTROLS = /[\t\n\v\f\r\u0085]/g;
const INVISIBLE_FILLERS = /[ᅟᅠㅤﾠ⠀͏︀-️\u{E0100}-\u{E01EF}]/gu;
const cleanName = (name: string): string => name.normalize('NFC').replace(WHITESPACE_CONTROLS, ' ').replace(INVISIBLE_FILLERS, '').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();

/** 부서 이름 비교용 정규화: 출력용 정화(제어·서식 문자 제거)에 더해 대소문자를 무시한다. 명단·기록 어느 쪽 이름이든 같은 키가 된다. */
export function normalizeDeptName(name: string): string {
  return cleanName(name).toLowerCase();
}

interface Bucket {
  display: string | null;
  inRoster: boolean;
  clis: Set<CliId>;
  events: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  turns: number;
  reports: number;
  tasksIssued: number;
  approvals: number;
}

/** 로케일(ICU) 설정과 무관한 코드 값 순서 비교: 진단 파일의 순서가 실행 환경에 따라 흔들리지 않게 한다. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const tokenCount = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const share = (part: number, total: number): number | null => (total > 0 ? Math.round((part / total) * 1000) / 10 : null);
const emptyBucket = (display: string | null, inRoster: boolean): Bucket => ({ display, inRoster, clis: new Set(), events: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, reports: 0, tasksIssued: 0, approvals: 0 });

export function aggregateDeptActivity(records: readonly ActivityRecordLike[], options: AggregateOptions): ActivityAggregate {
  const start = windowStart(options.now, options.window);
  const headKeys = new Set(options.roles.filter((role) => role.rank === 'Head').map((role) => normalizeDeptName(role.dept)));
  const headRole = options.roles.find((role) => role.rank === 'Head');
  const buckets = new Map<string, Bucket>();
  const head = emptyBucket(headRole === undefined ? null : sanitizeDeptName(headRole.dept), true);
  for (const role of options.roles) {
    if (role.rank !== 'Body') continue;
    const key = normalizeDeptName(role.dept);
    if (headKeys.has(key)) continue;
    const bucket = buckets.get(key) ?? emptyBucket(sanitizeDeptName(role.dept), true);
    bucket.clis.add(role.cli);
    buckets.set(key, bucket);
  }

  const totals = { events: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, reports: 0, tasksIssued: 0 };
  for (const record of records) {
    if (record.projectId !== options.projectId) continue;
    const at = Date.parse(record.at);
    if (!Number.isFinite(at) || (start !== null && at < start)) continue;
    const key = normalizeDeptName(typeof record.dept === 'string' ? record.dept : '');
    let bucket: Bucket;
    if (headKeys.has(key)) bucket = head;
    else {
      const found = buckets.get(key);
      if (found !== undefined) bucket = found;
      else {
        bucket = emptyBucket(key === '' ? null : sanitizeDeptName(record.dept), false);
        buckets.set(key, bucket);
      }
    }
    const input = tokenCount(record.inputTokens);
    const output = tokenCount(record.outputTokens);
    const cached = tokenCount(record.cachedInputTokens);
    bucket.clis.add(record.cli);
    bucket.events += 1;
    bucket.inputTokens += input;
    bucket.outputTokens += output;
    bucket.cachedInputTokens += cached;
    totals.events += 1;
    totals.inputTokens += input;
    totals.outputTokens += output;
    totals.cachedInputTokens += cached;
    if (record.kind === 'turn.completed') { bucket.turns += 1; totals.turns += 1; }
    else if (record.kind === 'report.complete') { bucket.reports += 1; totals.reports += 1; }
    else if (record.kind === 'task.issued') { bucket.tasksIssued += 1; totals.tasksIssued += 1; }
    else if (record.kind === 'approval.decided') bucket.approvals += 1;
  }

  const totalTokens = totals.inputTokens + totals.outputTokens;
  const finish = (bucket: Bucket): DeptActivity => ({
    dept: bucket.display, inRoster: bucket.inRoster, clis: [...bucket.clis].sort(), events: bucket.events,
    inputTokens: bucket.inputTokens, outputTokens: bucket.outputTokens, cachedInputTokens: bucket.cachedInputTokens, turns: bucket.turns, reports: bucket.reports, tasksIssued: bucket.tasksIssued, approvals: bucket.approvals,
    tokenSharePct: share(bucket.inputTokens + bucket.outputTokens, totalTokens), eventSharePct: share(bucket.events, totals.events),
  });
  const depts = [...buckets.values()].map(finish).sort((a, b) =>
    (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens) || b.events - a.events
    || (a.dept === null ? 1 : 0) - (b.dept === null ? 1 : 0) || compareText(a.dept ?? '', b.dept ?? ''));
  return {
    since: start === null ? null : new Date(start).toISOString(),
    totals,
    depts,
    head: head.events === 0 ? null : finish(head),
  };
}
