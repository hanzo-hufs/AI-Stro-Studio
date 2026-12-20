/**
 * TASK-263 REQ-1 (Q-281:1): 작업 트리 4번째 탭 `논의·안건` — props 기반 독립 컴포넌트.
 * 확정 시안 docs/design/v1.4/work-tree-discussions-draft.html 반영: 3-KPI 리본 · 필터 바 · `앞으로 논의할 것` 레인 ·
 * 버전별 확정 결정 아코디언 · 우측 슬라이드 상세 서랍(Esc 닫기).
 * 데이터 모델은 main/hub-watcher/discussions-parser.ts 와 1:1 호환되는 독립 타입이다(main 런타임 import 금지).
 * DEC-33: 인라인 style 0건 · HEX 0건(스타일은 styles/v15-panels.css).
 */
import { useEffect, useMemo, useState } from 'react';

export type DiscussionKind = 'open-question' | 'reserved-discussion' | 'draft-pending';

export interface DiscussionUpcomingItem {
  readonly id: string;
  readonly title: string;
  readonly targetVersion: string | null;
  readonly kind: DiscussionKind;
  readonly summary: string;
  readonly sourcePath: string;
}

export interface DiscussionDecisionItem {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly rationale: string;
  readonly version: string;
  readonly archived: boolean;
  readonly relatedTasks: readonly string[];
  readonly relatedQuestions: readonly string[];
}

export interface DiscussionVersionGroup {
  readonly version: string;
  readonly count: number;
  readonly items: readonly DiscussionDecisionItem[];
}

export interface DiscussionsSummary {
  readonly upcomingCount: number;
  readonly decidedTotal: number;
  readonly latestVersion: string | null;
}

export interface DiscussionsTabData {
  readonly summary: DiscussionsSummary;
  readonly upcoming: readonly DiscussionUpcomingItem[];
  readonly groups: readonly DiscussionVersionGroup[];
}

export interface DiscussionsFilter {
  readonly query: string;
  /** `'all'` 이면 전체 버전. */
  readonly version: string;
  readonly includeArchived: boolean;
}

export interface FilteredDiscussions {
  readonly upcoming: readonly DiscussionUpcomingItem[];
  readonly groups: readonly DiscussionVersionGroup[];
}

export const DISCUSSION_KIND_LABEL: Record<DiscussionKind, string> = {
  'open-question': '미결 질문',
  'reserved-discussion': '논의 예정',
  'draft-pending': '시안 검토',
};

export const DISCUSSIONS_EMPTY_UPCOMING = '현재 보류 중인 논의 안건이 없습니다.';
const LOG_PATH = '_ai_hub/00_plan/DECISION_LOG.md';
const ARCHIVE_PATH = '_ai_hub/00_plan/DECISION_ARCHIVE.md';

const EMPTY_DATA: DiscussionsTabData = {
  summary: { upcomingCount: 0, decidedTotal: 0, latestVersion: null },
  upcoming: [],
  groups: [],
};

function hit(needle: string, ...fields: readonly (string | null | undefined)[]): boolean {
  return fields.some((f) => (f ?? '').toLowerCase().includes(needle));
}

/** 검색어(대소문자 무시) · 버전 · 아카이브 조합 필터. 순수 함수 — DOM 불필요. 결정이 0건인 그룹은 제외한다. */
export function filterDiscussions(data: DiscussionsTabData | null | undefined, filter: DiscussionsFilter): FilteredDiscussions {
  const src = data ?? EMPTY_DATA;
  const needle = filter.query.trim().toLowerCase();
  const allVersions = filter.version === 'all' || filter.version === '';
  const upcoming = src.upcoming.filter((item) => {
    if (!allVersions && item.targetVersion !== filter.version) return false;
    return needle === '' || hit(needle, item.id, item.title, item.summary, item.targetVersion);
  });
  const groups: DiscussionVersionGroup[] = [];
  for (const group of src.groups) {
    if (!allVersions && group.version !== filter.version) continue;
    const items = group.items.filter((d) => {
      if (!filter.includeArchived && d.archived) return false;
      return needle === '' || hit(needle, d.id, d.title, d.summary, d.rationale, ...d.relatedTasks, ...d.relatedQuestions);
    });
    if (items.length > 0) groups.push({ version: group.version, count: items.length, items });
  }
  return { upcoming, groups };
}

type Selection = { readonly type: 'upcoming' | 'decision'; readonly id: string } | null;

export interface DiscussionsTabProps {
  readonly data: DiscussionsTabData | null | undefined;
  readonly loading?: boolean;
  readonly onOpenFile?: (path: string) => void;
  readonly onSelectTask?: (taskId: string) => void;
  /** 초기 UI 상태(서버 렌더·테스트용). */
  readonly initialQuery?: string;
  readonly initialVersion?: string;
  readonly initialIncludeArchived?: boolean;
  readonly initialSelection?: Selection;
}

function Chip(props: { readonly label: string; readonly onClick?: () => void; readonly tone?: string }) {
  const cls = `v15-chip${props.tone ? ` v15-chip--${props.tone}` : ''}`;
  if (props.onClick) {
    return (
      <button type="button" className={`${cls} v15-chip--link`} onClick={props.onClick}>
        {props.label}
      </button>
    );
  }
  return <span className={cls}>{props.label}</span>;
}

export function DiscussionsTab(props: DiscussionsTabProps) {
  const { data, loading, onOpenFile, onSelectTask } = props;
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [version, setVersion] = useState(props.initialVersion ?? 'all');
  const [includeArchived, setIncludeArchived] = useState(props.initialIncludeArchived ?? true);
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const [selection, setSelection] = useState<Selection>(props.initialSelection ?? null);

  const src = data ?? EMPTY_DATA;
  const filtered = useMemo(
    () => filterDiscussions(src, { query, version, includeArchived }),
    [src, query, version, includeArchived],
  );

  useEffect(() => {
    if (!selection) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelection(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection]);

  if (loading && !data) {
    return (
      <section className="v15-disc" aria-busy="true">
        <p className="v15-empty">논의·안건을 불러오는 중입니다…</p>
      </section>
    );
  }

  const nothingAtAll = src.upcoming.length === 0 && src.groups.length === 0;
  const searching = query.trim() !== '';
  const latestGroupVersion = src.groups[0]?.version ?? null;

  const isOpen = (g: DiscussionVersionGroup): boolean => {
    const override = toggled[g.version];
    if (override !== undefined) return override;
    return g.version === latestGroupVersion || searching;
  };

  const selectedUpcoming = selection?.type === 'upcoming' ? src.upcoming.find((u) => u.id === selection.id) : undefined;
  const selectedDecision =
    selection?.type === 'decision' ? src.groups.flatMap((g) => g.items).find((d) => d.id === selection.id) : undefined;

  const pathButton = (path: string) =>
    onOpenFile ? (
      <button type="button" className="v15-link" onClick={() => onOpenFile(path)}>
        {path}
      </button>
    ) : (
      <code>{path}</code>
    );

  return (
    <section className="v15-disc" aria-label="논의·안건">
      <div className="v15-kpis" role="group" aria-label="요약">
        <div className="v15-kpi">
          <span className="v15-kpi-label">앞으로 논의할 것</span>
          <strong className="v15-kpi-value" data-kpi="upcoming">{src.summary.upcomingCount}</strong>
        </div>
        <div className="v15-kpi">
          <span className="v15-kpi-label">확정된 결정</span>
          <strong className="v15-kpi-value" data-kpi="decided">{src.summary.decidedTotal}</strong>
        </div>
        <div className="v15-kpi">
          <span className="v15-kpi-label">최신 기준 버전</span>
          <strong className="v15-kpi-value" data-kpi="latest">{src.summary.latestVersion ?? '—'}</strong>
        </div>
      </div>

      <div className="v15-filter" role="search">
        <input
          type="search"
          className="v15-search"
          placeholder="ID · 제목 · 내용 · 작업/질문 검색"
          aria-label="논의·안건 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="v15-vchips" role="group" aria-label="버전 필터">
          <button
            type="button"
            className={`v15-vchip${version === 'all' ? ' is-active' : ''}`}
            aria-pressed={version === 'all'}
            onClick={() => setVersion('all')}
          >
            전체
          </button>
          {src.groups.map((g) => (
            <button
              key={g.version}
              type="button"
              className={`v15-vchip${version === g.version ? ' is-active' : ''}`}
              aria-pressed={version === g.version}
              onClick={() => setVersion(g.version)}
            >
              {g.version}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`v15-toggle${includeArchived ? ' is-on' : ''}`}
          aria-pressed={includeArchived}
          onClick={() => setIncludeArchived((v) => !v)}
        >
          {includeArchived ? '아카이브 포함' : '아카이브 숨김'}
        </button>
      </div>

      {nothingAtAll ? (
        <p className="v15-empty">아직 정리된 논의·안건이 없습니다. 결정 기록이 쌓이면 이곳에 표시됩니다.</p>
      ) : (
        <>
          <div className="v15-lane" aria-label="앞으로 논의할 것">
            <h3 className="v15-lane-title">앞으로 논의할 것</h3>
            {filtered.upcoming.length === 0 ? (
              <p className="v15-empty">
                {searching || version !== 'all' ? '조건에 맞는 안건이 없습니다.' : DISCUSSIONS_EMPTY_UPCOMING}
              </p>
            ) : (
              <ul className="v15-cards">
                {filtered.upcoming.map((u) => (
                  <li key={u.id}>
                    <button type="button" className="v15-card" onClick={() => setSelection({ type: 'upcoming', id: u.id })}>
                      <span className="v15-card-head">
                        <span className={`v15-badge v15-badge--${u.kind}`}>{DISCUSSION_KIND_LABEL[u.kind]}</span>
                        <span className="v15-id">{u.id}</span>
                        {u.targetVersion ? <span className="v15-chip v15-chip--ver">{u.targetVersion}</span> : null}
                      </span>
                      <span className="v15-card-title">{u.title}</span>
                      <span className="v15-card-sum">{u.summary}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="v15-groups" aria-label="확정 결정">
            <h3 className="v15-lane-title">확정 결정</h3>
            {filtered.groups.length === 0 ? (
              <p className="v15-empty">조건에 맞는 확정 결정이 없습니다.</p>
            ) : (
              filtered.groups.map((g) => {
                const open = isOpen(g);
                return (
                  <div key={g.version} className="v15-group" data-open={open ? 'true' : 'false'}>
                    <button
                      type="button"
                      className="v15-group-head"
                      aria-expanded={open}
                      onClick={() => setToggled((t) => ({ ...t, [g.version]: !open }))}
                    >
                      <span className="v15-group-ver">{g.version}</span>
                      <span className="v15-group-count">{g.count}건</span>
                      <span className="v15-group-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
                    </button>
                    {open ? (
                      <ul className="v15-rows">
                        {g.items.map((d) => (
                          <li key={d.id}>
                            <button type="button" className="v15-row" onClick={() => setSelection({ type: 'decision', id: d.id })}>
                              <span className="v15-badge v15-badge--dec">{d.id}</span>
                              <span className="v15-row-main">
                                <span className="v15-row-title">{d.title}</span>
                                <span className="v15-row-sum">{d.summary}</span>
                              </span>
                              <span className="v15-row-chips">
                                {d.relatedTasks.slice(0, 3).map((t) => (
                                  <span key={t} className="v15-chip v15-chip--task">{t}</span>
                                ))}
                                {d.relatedQuestions.slice(0, 3).map((q) => (
                                  <span key={q} className="v15-chip v15-chip--q">{q}</span>
                                ))}
                                {d.archived ? <span className="v15-badge v15-badge--archived">보관됨</span> : null}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {selectedUpcoming || selectedDecision ? (
        <aside className="v15-drawer" role="dialog" aria-modal="false" aria-label="상세 보기">
          <div className="v15-drawer-head">
            {selectedUpcoming ? (
              <span className={`v15-badge v15-badge--${selectedUpcoming.kind}`}>{DISCUSSION_KIND_LABEL[selectedUpcoming.kind]}</span>
            ) : (
              <span className="v15-badge v15-badge--dec">{selectedDecision?.id}</span>
            )}
            <button type="button" className="v15-drawer-close" onClick={() => setSelection(null)}>
              닫기
            </button>
          </div>
          {selectedUpcoming ? (
            <div className="v15-drawer-body">
              <h4 className="v15-drawer-title">{selectedUpcoming.title}</h4>
              <dl className="v15-dl">
                <dt>ID</dt>
                <dd>{selectedUpcoming.id}</dd>
                <dt>대상 버전</dt>
                <dd>{selectedUpcoming.targetVersion ?? '미정'}</dd>
                <dt>내용</dt>
                <dd>{selectedUpcoming.summary}</dd>
                <dt>출처</dt>
                <dd>{pathButton(selectedUpcoming.sourcePath)}</dd>
              </dl>
            </div>
          ) : selectedDecision ? (
            <div className="v15-drawer-body">
              <h4 className="v15-drawer-title">{selectedDecision.title}</h4>
              <dl className="v15-dl">
                <dt>ID</dt>
                <dd>{selectedDecision.id}</dd>
                <dt>버전</dt>
                <dd>{selectedDecision.version}</dd>
                <dt>확정 내용</dt>
                <dd>{selectedDecision.summary}</dd>
                <dt>이유</dt>
                <dd>{selectedDecision.rationale || '기록된 이유가 없습니다.'}</dd>
                <dt>관련 작업</dt>
                <dd>
                  {selectedDecision.relatedTasks.length === 0
                    ? '없음'
                    : selectedDecision.relatedTasks.map((t) => (
                        <Chip key={t} label={t} tone="task" onClick={onSelectTask ? () => onSelectTask(t) : undefined} />
                      ))}
                </dd>
                <dt>관련 질문</dt>
                <dd>
                  {selectedDecision.relatedQuestions.length === 0
                    ? '없음'
                    : selectedDecision.relatedQuestions.map((q) => <Chip key={q} label={q} tone="q" />)}
                </dd>
                <dt>출처</dt>
                <dd>{pathButton(selectedDecision.archived ? ARCHIVE_PATH : LOG_PATH)}</dd>
              </dl>
            </div>
          ) : null}
        </aside>
      ) : null}
    </section>
  );
}
