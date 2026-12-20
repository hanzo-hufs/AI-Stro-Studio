import { describe, expect, it } from 'vitest';
import type { OfficeSeasonMode } from '../../../contracts/ipc-channels';
import { drawOfficeSeason } from '../../../src/renderer/components/office/OfficeCanvas';
import { resolveSeason, seasonOptions, type ResolvedSeason } from '../../../src/renderer/logic/office-season';
import { computeOfficeScene } from '../../../src/renderer/logic/office-scene';

const on = (month: number, day: number, year = 2026) => new Date(year, month - 1, day, 12, 0, 0);
const auto = (month: number, day: number, year?: number) => resolveSeason(on(month, day, year), 'auto');

describe('REQ-3 resolveSeason — 자동 시즌 날짜 경계', () => {
  it.each([
    [12, 30, 'newyear'],
    [12, 31, 'newyear'],
    [1, 1, 'newyear'],
    [1, 5, 'newyear'],
    [1, 6, 'winter'],
    [2, 28, 'winter'],
    [3, 1, 'spring'],
    [5, 31, 'spring'],
    [6, 1, 'summer'],
    [8, 31, 'summer'],
    [9, 1, 'autumn'],
    [10, 19, 'autumn'],
    [10, 20, 'halloween'],
    [11, 2, 'halloween'],
    [11, 3, 'autumn'],
    [11, 30, 'autumn'],
    [12, 1, 'winter'],
    [12, 9, 'winter'],
    [12, 10, 'christmas'],
    [12, 14, 'christmas'],
    [12, 28, 'christmas'],
    [12, 29, 'winter'],
  ] as const)('%i/%i → %s', (month, day, season) => {
    expect(auto(month, day)).toBe(season);
  });

  it('윤년 2월 29일은 겨울', () => {
    expect(auto(2, 29, 2028)).toBe('winter');
  });

  it('수동 선택은 날짜와 무관하게 고정, default는 장식 없음', () => {
    const manual: ResolvedSeason[] = ['default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear'];
    for (const mode of manual) expect(resolveSeason(on(12, 14), mode)).toBe(mode);
  });

  it('드롭다운은 자동(오늘 시즌 표시) + 11개 고정 항목(TASK-221 새 시즌 3종 포함)', () => {
    const options = seasonOptions(on(12, 14));
    expect(options.map((o) => o.value)).toEqual(['auto', 'default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal'] satisfies OfficeSeasonMode[]);
    expect(options.map((o) => o.label)).toEqual(['↻ 시즌 자동 (🎄 크리스마스)', '기본', '🌸 봄', '☀ 여름', '🍁 가을', '❄ 겨울', '🎃 할로윈', '🎄 크리스마스', '🎆 새해', '🇰🇷 광복절', '🔤 한글날', '🧧 설날']);
  });
});

describe('REQ-3 drawOfficeSeason — 캔버스 장식 레이어', () => {
  const scene = computeOfficeScene('startup', [{ key: 'h', zone: 'war-room', working: true, active: true }]);
  const colorsOf = (season: ResolvedSeason) => {
    const colors: string[] = [];
    drawOfficeSeason((x, y, w, h, c) => {
      expect(x >= 0 && y >= 0 && x + w <= scene.worldW && y + h <= scene.worldH, `${season} 월드 밖 ${x},${y},${w},${h}`).toBe(true);
      colors.push(c);
    }, season, scene);
    return colors;
  };

  it('기본(default)은 아무것도 그리지 않는다', () => {
    expect(colorsOf('default')).toEqual([]);
  });

  it('시즌 7종은 각각 다른 장식을 rgb/rgba로만 그린다', () => {
    const seen = new Set<string>();
    for (const season of ['spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear'] as const) {
      const colors = colorsOf(season);
      expect(colors.length, season).toBeGreaterThan(30);
      for (const c of colors) expect(c).toMatch(/^rgba?\(/);
      seen.add(colors.join('|'));
    }
    expect(seen.size).toBe(7);
  });

  it('루프탑 시즌 띠는 사옥 위에 있고 방·책상과 겹치지 않는다', () => {
    const crowded = computeOfficeScene('open-tech', Array.from({ length: 8 }, (_, i) => ({ key: `z${i}`, zone: 'clinic' as const, working: false, active: true })));
    const s = crowded.seasonStrip;
    expect(s.y + s.h).toBeLessThanOrEqual(crowded.building.y);
    expect(s.x).toBe(crowded.building.x);
    const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const room of [crowded.warRoom, crowded.confirmBoard, crowded.clinic, crowded.office2F, crowded.office1F, crowded.grave]) {
      expect(overlaps(s, room)).toBe(false);
    }
    for (const desk of crowded.desks) {
      expect(overlaps(s, desk)).toBe(false);
    }
    let drawn = 0;
    drawOfficeSeason(() => (drawn += 1), 'christmas', crowded);
    expect(drawn).toBeGreaterThan(0);
  });
});
