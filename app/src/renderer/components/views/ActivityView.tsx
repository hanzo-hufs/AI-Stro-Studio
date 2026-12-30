/**
 * DEC-48(B-1) 활동 기록 대시보드: KPI 4종 · 4-AI 기여 비율 · 26주 잔디 · 타임라인.
 */

import { useMemo, useState, type KeyboardEvent } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { ActivityEventKind, ActivityEventRecord, ActivitySummaryResponse } from '../../../../contracts/ipc-channels';
import { formatClock } from '../../data/bridge';
import { useActivity } from '../../data/useActivity';
import { ACTIVITY_CLIS, buildHeatmapGrid, cliLabel, dayDetail, dayKey, filterActivity, formatCompactTokens, moveDay, type CliFilter, type HeatmapGrid } from '../../logic/activity';
import { pctClass } from '../../logic/gauge';

export type ActivityScope = 'all' | 'current';

const SCOPES: readonly { readonly id: ActivityScope; readonly label: string }[] = [
  { id: 'all', label: '전체 프로젝트' },
  { id: 'current', label: '현재 프로젝트' },
];

const KIND_LABEL: Readonly<Record<ActivityEventKind, string>> = {
  'turn.completed': '턴 완료',
  'report.complete': '보고서 완료',
  'task.issued': '지시서 발급',
  'approval.decided': '승인 결정',
};

const WEEKDAYS = ['', '월', '', '수', '', '금', ''] as const;
const KEY_STEP: Readonly<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };

interface Props {
  readonly summary: ActivitySummaryResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly scope: ActivityScope;
  readonly onScope: (scope: ActivityScope) => void;
  readonly endDate: Date;
}

export function ActivityDashboard({ summary, loading, error, scope, onScope, endDate }: Props) {
  const [cliFilter, setCliFilter] = useState<CliFilter>('all');

  return (
    <section className="page activity-view" aria-label="활동 기록">
      <div className="row-between">
        <h2 className="page-title">활동 기록</h2>
        <div className="seg" role="group" aria-label="프로젝트 범위">
          {SCOPES.map((s) => (
            <button key={s.id} type="button" aria-pressed={scope === s.id} className={scope === s.id ? 'active' : ''} onClick={() => onScope(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className="route-note" role="alert">
          활동 기록을 읽지 못했습니다: {error}
        </p>
      )}
      {summary === null ? (
        loading && <p className="secondary">불러오는 중…</p>
      ) : (
        <Body summary={summary} endDate={endDate} cliFilter={cliFilter} onFilter={setCliFilter} />
      )}
    </section>
  );
}

interface BodyProps {
  readonly summary: ActivitySummaryResponse;
  readonly endDate: Date;
  readonly cliFilter: CliFilter;
  readonly onFilter: (next: CliFilter) => void;
}

function Body({ summary, endDate, cliFilter, onFilter }: BodyProps) {
  // endDate 객체는 렌더마다 새로 만들어지므로 날짜 키로 메모한다.
  const today = dayKey(endDate);
  const overall = useMemo(() => buildHeatmapGrid(summary.days, endDate), [summary, today]);
  const view = useMemo(() => filterActivity(summary, { cliFilter }), [summary, cliFilter]);
  const grid = useMemo(() => buildHeatmapGrid(view.days, endDate), [view, today]);
  const empty = overall.weeks.every((w) => w.every((c) => c.count === 0));

  const kpis = [
    { label: '총 완료 턴', value: summary.totalTurns.toLocaleString('ko-KR'), note: '최근 26주' },
    { label: '총 처리 토큰', value: formatCompactTokens(summary.totalTokens), note: '입력 + 출력' },
    { label: '완료 보고서', value: summary.totalReports.toLocaleString('ko-KR'), note: '최근 26주' },
    { label: '연속 작업 일수', value: `${overall.currentStreak}일`, note: `최장 ${overall.longestStreak}일` },
  ];

  return (
    <>
      <div className="grid-4">
        {kpis.map((k) => (
          <div key={k.label} className="card kpi">
            <span className="small secondary">{k.label}</span>
            <strong className="kpi-value">{k.value}</strong>
            <span className="small muted">{k.note}</span>
          </div>
        ))}
      </div>
      <Contribution byCli={summary.byCli} />
      <div className="card stack">
        <div className="row-between">
          <strong>작업 잔디 (최근 26주)</strong>
          <div className="seg" role="group" aria-label="AI 필터">
            {(['all', ...ACTIVITY_CLIS] as const).map((id) => (
              <button key={id} type="button" aria-pressed={cliFilter === id} className={cliFilter === id ? 'active' : ''} onClick={() => onFilter(id)}>
                {id === 'all' ? '전체' : cliLabel(id)}
              </button>
            ))}
          </div>
        </div>
        {empty && <p className="small secondary">아직 기록이 없습니다. 작업을 한 번 마치면 여기에 잔디가 생깁니다.</p>}
        <Heatmap grid={grid} today={today} />
      </div>
      <Timeline events={view.recent} />
    </>
  );
}

function Contribution({ byCli }: { readonly byCli: ActivitySummaryResponse['byCli'] }) {
  const total = ACTIVITY_CLIS.reduce((sum, cli) => sum + (byCli[cli]?.count ?? 0), 0);
  const rows = ACTIVITY_CLIS.map((cli) => {
    const count = byCli[cli]?.count ?? 0;
    return { cli, count, tokens: byCli[cli]?.tokens ?? 0, pct: total === 0 ? 0 : Math.round((count / total) * 100) };
  });
  return (
    <div className="card stack">
      <strong>AI별 기여 비율</strong>
      <div className="track ratio-bar" role="img" aria-label={rows.map((r) => `${cliLabel(r.cli)} ${r.pct}%`).join(', ')}>
        {rows
          .filter((r) => r.count > 0)
          .map((r) => (
            <span key={r.cli} className={`fill-${r.cli} ${pctClass(r.pct)}`} />
          ))}
      </div>
      <ul className="activity-legend small">
        {rows.map((r) => (
          <li key={r.cli}>
            <AiDot cli={r.cli} />
            {cliLabel(r.cli)} {r.pct}%{' '}
            <span className="muted">
              {r.count}건 · {formatCompactTokens(r.tokens)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const AiDot = ({ cli }: { readonly cli: CliId }) => <span className={`activity-dot dot-${cli}`} aria-hidden="true" />;

function Heatmap({ grid, today }: { readonly grid: HeatmapGrid; readonly today: string }) {
  const [picked, setPicked] = useState(today);
  const cells = grid.weeks.flat();
  const selected = cells.find((c) => c.day === picked && !c.future) ?? cells.find((c) => c.day === today);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, day: string) => {
    const step = KEY_STEP[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = moveDay(grid, day, step);
    setPicked(next);
    e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
  };

  return (
    <>
      <div className="heat-scroll">
        <div className="heat-weekdays" aria-hidden="true">
          {WEEKDAYS.map((d, i) => (
            <span key={i}>{d}</span>
          ))}
        </div>
        <div>
          <div className="heat-months" aria-hidden="true">
            {grid.weeks.map((week, col) => (
              <span key={week[0]!.day}>{grid.months.find((m) => m.col === col)?.label ?? ''}</span>
            ))}
          </div>
          <div className="heat-grid" role="group" aria-label="날짜별 작업량. 화살표 키로 이동">
            {cells.map((c) => {
              const on = c.day === selected?.day;
              const text = c.future ? `${c.day} · 아직 지나지 않은 날` : dayDetail(c);
              return (
                <button
                  key={c.day}
                  type="button"
                  data-day={c.day}
                  className={`heat-cell heat-${c.level}${c.future ? ' is-future' : ''}${on ? ' is-selected' : ''}`}
                  title={text}
                  aria-label={text}
                  aria-pressed={on}
                  tabIndex={on ? 0 : -1}
                  disabled={c.future}
                  onClick={() => setPicked(c.day)}
                  onKeyDown={(e) => onKey(e, c.day)}
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="row-between">
        <span className="small" aria-live="polite">
          {selected ? dayDetail(selected) : ''}
        </span>
        <span className="row small muted">
          적음
          {[0, 1, 2, 3, 4].map((level) => (
            <span key={level} className={`heat-swatch heat-${level}`} aria-hidden="true" />
          ))}
          많음
        </span>
      </div>
    </>
  );
}

/** 화면 밖 카드는 배치·그리기를 건너뛴다. JSX `style=` 없이 DOM으로 넣고(DEC-33), 초점 테두리가 잘리지 않게 여유를 둔다. */
function skipOffscreen(el: HTMLLIElement | null): void {
  el?.style.setProperty('content-visibility', 'auto');
  el?.style.setProperty('contain-intrinsic-size', 'auto 30px');
  el?.style.setProperty('overflow-clip-margin', '4px');
}

function Timeline({ events }: { readonly events: readonly ActivityEventRecord[] }) {
  return (
    <div className="card stack">
      <strong>최근 활동</strong>
      {events.length === 0 ? (
        <p className="small secondary">표시할 활동이 없습니다.</p>
      ) : (
        <ol className="activity-timeline">
          {events.map((e) => {
            const tokens = e.inputTokens + e.outputTokens;
            const heading = e.taskId ? `${e.title} · ${e.taskId}` : e.title;
            return (
              <li key={e.id} ref={skipOffscreen}>
                <time dateTime={e.at} className="muted">
                  {e.day.slice(5).replace('-', '/')} {formatClock(e.at)}
                </time>
                <span>{e.projectName}</span>
                <span className="row">
                  <AiDot cli={e.cli} />
                  {cliLabel(e.cli)}
                </span>
                <span className="secondary">{e.dept}</span>
                <span className="activity-title" title={heading}>
                  <span className="pill tone-muted">{KIND_LABEL[e.kind]}</span> {heading}
                </span>
                <span className="activity-tokens muted">{tokens > 0 ? `${formatCompactTokens(tokens)} 토큰` : ''}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export function ActivityView({ projectId }: { readonly projectId: string }) {
  const [scope, setScope] = useState<ActivityScope>('all');
  const data = useActivity(scope === 'current' ? projectId : null);
  return <ActivityDashboard {...data} scope={scope} onScope={setScope} endDate={new Date()} />;
}
