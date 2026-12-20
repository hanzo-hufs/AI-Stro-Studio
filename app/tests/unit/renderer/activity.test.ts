/**
 * DEC-48(B-1): GitHub 잔디 히트맵 · 연속 일수 · AI 필터 · 토큰 표기 · 대시보드 서버 렌더.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ActivityDayBucket, ActivityEventRecord, ActivitySummaryResponse } from '../../../contracts/ipc-channels';
import { ActivityDashboard } from '../../../src/renderer/components/views/ActivityView';
import { buildDemoActivity } from '../../../src/renderer/data/demo';
import { buildHeatmapGrid, dayDetail, dayKey, filterActivity, formatCompactTokens, levelOf, moveDay } from '../../../src/renderer/logic/activity';

const END = new Date(2026, 11, 14, 21, 0, 0); // 2026-12-14(월) 로컬

const byCli = (claude = 0, codex = 0, agy = 0, copilot = 0, deepseek = 0): Record<CliId, number> => ({ claude, codex, agy, copilot, deepseek });

function bucket(day: string, counts: Record<CliId, number>, tokens = 0): ActivityDayBucket {
  return { day, count: counts.claude + counts.codex + counts.agy + counts.copilot + counts.deepseek, tokens, byCli: counts };
}

function event(id: string, cli: CliId, at: string): ActivityEventRecord {
  return { id, at, day: at.slice(0, 10), projectId: 'p1', projectName: 'DEMO', cli, dept: '코어 구현팀', kind: 'report.complete', title: '보고서', taskId: 'TASK-001', inputTokens: 1000, outputTokens: 500 };
}

function summary(days: readonly ActivityDayBucket[], recent: readonly ActivityEventRecord[] = []): ActivitySummaryResponse {
  return {
    days,
    recent,
    totalTurns: 12,
    totalTokens: 42_100,
    totalReports: 3,
    byCli: { claude: { count: 6, tokens: 30_000 }, codex: { count: 3, tokens: 8_000 }, agy: { count: 0, tokens: 0 }, copilot: { count: 3, tokens: 4_100 }, deepseek: { count: 0, tokens: 0 } },
  };
}

describe('잔디 그리드', () => {
  const grid = buildHeatmapGrid([bucket('2026-12-14', byCli(5, 3), 42_100)], END);

  it('26열 × 7행(일~토) = 182칸, 마지막 열은 오늘이 든 주', () => {
    expect(grid.weeks).toHaveLength(26);
    expect(grid.weeks.every((w) => w.length === 7)).toBe(true);
    const last = grid.weeks[25]!;
    expect(last[0]!.day).toBe('2026-12-13');
    expect(last[1]!).toMatchObject({ day: '2026-12-14', count: 8, level: 3, future: false, tokens: 42_100 });
    expect(last[2]!.future).toBe(true);
    expect(grid.weeks[0]![0]!.day).toBe('2026-06-21');
  });

  it('월이 바뀌는 열에만 라벨', () => {
    expect(grid.months.map((m) => m.label)).toEqual(['6월', '7월', '8월', '9월', '10월', '11월', '12월']);
    expect(grid.months[0]).toEqual({ col: 0, label: '6월' });
  });

  it('5단계 강도 경계', () => {
    expect([0, 1, 2, 3, 5, 6, 9, 10, 40].map(levelOf)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('연속 작업 일수: 오늘 기록이 아직 없으면 어제까지를 현재 연속으로 본다', () => {
    const days = ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((d) => bucket(d, byCli(1)));
    const g = buildHeatmapGrid(days, END);
    expect(g.currentStreak).toBe(3);
    expect(g.longestStreak).toBe(4);
    expect(buildHeatmapGrid([...days, bucket('2026-12-14', byCli(1))], END).currentStreak).toBe(4);
    expect(buildHeatmapGrid([], END)).toMatchObject({ currentStreak: 0, longestStreak: 0 });
  });

  it('dayKey는 로컬 날짜, moveDay는 그리드 범위와 오늘을 넘지 않는다', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(moveDay(grid, '2026-12-14', -1)).toBe('2026-12-13');
    expect(moveDay(grid, '2026-12-14', 1)).toBe('2026-12-14');
    expect(moveDay(grid, '2026-06-21', -7)).toBe('2026-06-21');
    expect(moveDay(grid, '2026-12-14', -7)).toBe('2026-12-07');
  });
});

describe('AI 필터와 표기', () => {
  const data = summary([bucket('2026-12-14', byCli(4, 3, 0, 1), 42_100)], [event('a', 'claude', '2026-12-14T09:00:00Z'), event('b', 'codex', '2026-12-14T10:00:00Z')]);

  it('선택한 AI 기준으로 강도·타임라인을 거르고, 일별 토큰은 AI별 값이 없어 null', () => {
    const all = filterActivity(data, { cliFilter: 'all' });
    expect(all.days[0]).toMatchObject({ count: 8, tokens: 42_100 });
    expect(all.recent.map((e) => e.id)).toEqual(['b', 'a']);
    const claude = filterActivity(data, { cliFilter: 'claude' });
    expect(claude.days[0]).toMatchObject({ count: 4, tokens: null });
    expect(claude.recent.map((e) => e.id)).toEqual(['a']);
  });

  it('셀 상세 한 줄', () => {
    const cell = buildHeatmapGrid(data.days, END).weeks[25]![1]!;
    expect(dayDetail(cell)).toBe('2026-12-14 · 8건 · 42.1K 토큰 · Claude 4 · Codex 3 · Copilot 1');
    const filtered = buildHeatmapGrid(filterActivity(data, { cliFilter: 'codex' }).days, END).weeks[25]![1]!;
    expect(dayDetail(filtered)).toBe('2026-12-14 · 3건 · Codex 3');
  });

  it('토큰 축약 표기', () => {
    expect([0, 950, 1_000, 12_400, 999_960, 1_200_000].map(formatCompactTokens)).toEqual(['0', '950', '1K', '12.4K', '1M', '1.2M']);
    expect(formatCompactTokens(Number.NaN)).toBe('0');
  });
});

describe('데모 활동 데이터', () => {
  const demo = buildDemoActivity(END);

  it('182일 범위 안의 기록과 4-AI 합계가 맞고 결정적이다', () => {
    const grid = buildHeatmapGrid(demo.days, END);
    const cells = grid.weeks.flat().filter((c) => !c.future && c.count > 0);
    expect(cells.length).toBeGreaterThan(60);
    expect(demo.totalTurns).toBeGreaterThan(0);
    expect(demo.totalTokens).toBe(Object.values(demo.byCli).reduce((n, c) => n + c.tokens, 0));
    // 데모 기록은 구독형 4종만 섞는다(딥시크는 데모 조직에 없다) — 4종은 모두 1건 이상, 딥시크는 0건.
    expect(Object.entries(demo.byCli).filter(([cli]) => cli !== 'deepseek' && cli !== 'grok').every(([, c]) => c.count > 0)).toBe(true);
    expect(demo.byCli.deepseek).toEqual({ count: 0, tokens: 0 });
    expect(demo.byCli.grok).toEqual({ count: 0, tokens: 0 }); // TASK-156: Grok도 데모 조직에 없다
    expect(buildDemoActivity(END)).toEqual(demo);
  });
});

describe('대시보드 서버 렌더', () => {
  const render = (s: ActivitySummaryResponse | null, extra: Partial<Parameters<typeof ActivityDashboard>[0]> = {}) =>
    renderToStaticMarkup(createElement(ActivityDashboard, { summary: s, loading: false, error: null, scope: 'all', onScope: () => undefined, endDate: END, ...extra }));

  it('KPI 4종 · 4-AI 필터 · 182칸 · 범례 · 타임라인', () => {
    const html = render(summary([bucket('2026-12-14', byCli(4, 3, 0, 1), 42_100)], [event('a', 'agy', '2026-12-14T09:00:00Z')]));
    for (const text of ['총 완료 턴', '총 처리 토큰', '완료 보고서', '연속 작업 일수', '전체 프로젝트', '현재 프로젝트', '적음', '많음', 'TASK-001']) expect(html).toContain(text);
    expect(html).toContain('42.1K');
    expect(html.match(/class="heat-cell /g)).toHaveLength(182);
    expect(html).toContain('heat-cell heat-3');
    expect(html).toContain('fill-claude');
    expect(html).toContain('fill-copilot');
    // 0건인 AI는 막대 조각 없이 범례에만 남는다.
    expect(html).not.toContain('fill-agy');
    expect(html).toContain('dot-agy');
    expect(html).toContain('2026-12-14 · 8건 · 42.1K 토큰 · Claude 4 · Codex 3 · Copilot 1');
    expect(html).not.toContain('style=');
    // 좁은 창에서 잘려도 전체 제목을 확인할 수 있다.
    expect(html).toContain('title="보고서 · TASK-001"');
  });

  it('로딩·오류·빈 기록 상태', () => {
    expect(render(null, { loading: true })).toContain('불러오는 중');
    expect(render(null, { error: '조회 실패' })).toContain('조회 실패');
    expect(render(summary([]))).toContain('아직 기록이 없습니다');
  });
});
