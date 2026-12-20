/**
 * TASK-301(DEC-470) · TASK-306: C3 3층 부티크 사옥 + 33종 시즌 + 엄격 4시즌 입자 + SVG 루프탑 간판.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { paintOfficeWorld } from '../../../src/renderer/components/office/OfficeCanvas';
import {
  DEFAULT_PROJECT_SIGN,
  PARTICLE_SEASONS,
  createSeasonParticles,
  formatProjectSignName,
  seasonParticleKind,
} from '../../../src/renderer/components/office/season-art';
import { computeOfficeScene, zoneLabelRects, type BotPlacement, type Rect } from '../../../src/renderer/logic/office-scene';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import type { ResolvedSeason } from '../../../src/renderer/logic/office-season';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const SEASONS: readonly ResolvedSeason[] = ['default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal'];
const TIMES = ['day', 'sunset', 'night'] as const;

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const stack = (p: BotPlacement): Rect => {
  const atDesk = p.zone === 'war-room' || p.zone === 'island';
  const w = Math.max(p.plateMaxW, atDesk ? p.size + 26 : p.size + 8) * p.scale;
  const above = 13 * p.scale + (atDesk ? 13 : 0);
  return { x: p.x + (p.size * p.scale - w) / 2, y: p.y - above, w, h: above + (p.size + 22) * p.scale };
};

function mockCtx() {
  const fills: string[] = [];
  const texts: string[] = [];
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push(`${this.fillStyle}:${x},${y},${w},${h}`);
    },
    fillText(text: string) { texts.push(text); },
    measureText(text: string) { return { width: text.length * 6 }; },
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    translate() {},
    scale() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    stroke() {},
    strokeRect() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, texts };
}

describe('TASK-301 REQ-1 C3 Body 12명 겹침 0 · Head 3F · 야외 묘지', () => {
  it('Body 12명은 2F 6 + 1F 6에 겹침 없이 앉고 Head는 3F 지휘실에 있다', () => {
    const input = [
      { key: 'head', zone: 'war-room' as const, working: true, active: true },
      ...Array.from({ length: 12 }, (_, i) => ({ key: `b${i}`, zone: 'island' as const, working: i % 2 === 0, active: true })),
    ];
    const scene = computeOfficeScene('multi-floor', input);
    const head = scene.placements.head!;
    expect(head.zone).toBe('war-room');
    expect(head.x).toBeGreaterThanOrEqual(scene.warRoom.x);
    expect(head.x + head.size * head.scale).toBeLessThanOrEqual(scene.warRoom.x + scene.warRoom.w);
    expect(head.y).toBeGreaterThanOrEqual(scene.warRoom.y);
    expect(head.y).toBeLessThan(scene.warRoom.y + scene.warRoom.h);

    const floor2 = Array.from({ length: 6 }, (_, i) => scene.placements[`b${i}`]!);
    const floor1 = Array.from({ length: 6 }, (_, i) => scene.placements[`b${i + 6}`]!);
    expect(floor2).toHaveLength(6);
    expect(floor1).toHaveLength(6);
    for (const p of floor2) {
      expect(p.y).toBeGreaterThanOrEqual(scene.office2F.y);
      expect(p.y).toBeLessThan(scene.office2F.y + scene.office2F.h);
    }
    for (const p of floor1) {
      expect(p.y).toBeGreaterThanOrEqual(scene.office1F.y);
      expect(p.y).toBeLessThan(scene.office1F.y + scene.office1F.h);
    }
    const placed = Object.values(scene.placements);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(overlaps(stack(placed[i]!), stack(placed[j]!)), `${placed[i]!.key}↔${placed[j]!.key}`).toBe(false);
      }
    }
  });

  it('방전 봇은 사옥 우측 야외 묘지, 피곤/고열은 3F 보건실에 둔다', () => {
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      { key: 'clinic', zone: 'clinic', working: false, active: true },
      { key: 'grave', zone: 'grave', working: false, active: true },
    ]);
    const g = scene.placements.grave!;
    expect(g.zone).toBe('grave');
    expect(g.x).toBeGreaterThanOrEqual(scene.grave.x);
    expect(scene.grave.x).toBeGreaterThan(scene.building.x + scene.building.w - 2);
    const c = scene.placements.clinic!;
    expect(c.y).toBeGreaterThanOrEqual(scene.clinic.y);
    expect(c.y).toBeLessThan(scene.clinic.y + scene.clinic.h);
  });
});

describe('TASK-301 REQ-2 엄격 입자 4시즌 + 간판', () => {
  it('11시즌 중 정확히 4시즌만 입자 > 0, 나머지 7시즌은 0', () => {
    expect([...PARTICLE_SEASONS].sort()).toEqual(['autumn', 'christmas', 'spring', 'winter']);
    for (const season of SEASONS) {
      const kind = seasonParticleKind(season);
      const particles = createSeasonParticles(season);
      if ((PARTICLE_SEASONS as readonly string[]).includes(season)) {
        expect(kind, season).not.toBeNull();
        expect(particles.length, season).toBeGreaterThan(0);
      } else {
        expect(kind, season).toBeNull();
        expect(particles.length, season).toBe(0);
      }
    }
  });

  it('projectName 간판은 비면 AI-STRO HQ, 길면 말줄임', () => {
    expect(formatProjectSignName(undefined)).toBe(DEFAULT_PROJECT_SIGN);
    expect(formatProjectSignName('')).toBe(DEFAULT_PROJECT_SIGN);
    expect(formatProjectSignName('   ')).toBe(DEFAULT_PROJECT_SIGN);
    expect(formatProjectSignName('AI-Stro')).toBe('AI-Stro');
    expect(formatProjectSignName('ABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe('ABCDEFGHIJKLMNOPQ…');
    expect(formatProjectSignName('ABCDEFGHIJKLMNOPQRSTUVWXYZ').length).toBeLessThanOrEqual(18);
  });

  it('OfficeView는 루프탑 간판을 SVG 오버레이에 두고 이름표는 SVG 최상단이며 숨김 토글이 있다', () => {
    const view = src('components/office/OfficeView.tsx');
    expect(view).toContain('formatProjectSignName(projectName)');
    expect(view).toContain('svg-project-sign');
    expect(view).toMatch(/<OfficeCanvas[\s\S]*<svg/);
    expect(view).toContain('svg-name-text');
    expect(view).toContain('officeHideBotNames');
    expect(view).toContain('officeHideRoomNames');
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('projectName={project.name}');
    expect(studio).toContain("if (view === 'guide') setView('settings')");
  });
});

describe('TASK-301 REQ-3 33종 캔버스 렌더', () => {
  it('11시즌 × 3시간대 = 33 조합이 예외 없이 페인트된다', () => {
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      { key: 'b0', zone: 'island', working: true, active: true },
      { key: 'b1', zone: 'clinic', working: false, active: true },
      { key: 'b2', zone: 'grave', working: false, active: true },
    ]);
    expect(SEASONS).toHaveLength(11);
    let combos = 0;
    for (const season of SEASONS) {
      for (const timeOfDay of TIMES) {
        const { ctx, fills, texts } = mockCtx();
        expect(() => paintOfficeWorld(ctx, { scene, timeOfDay, season, tick: 3 })).not.toThrow();
        expect(fills.length, `${season}-${timeOfDay}`).toBeGreaterThan(40);
        expect(texts, `${season}-${timeOfDay}`).toEqual([]);
        combos += 1;
      }
    }
    expect(combos).toBe(33);
  });

  it('간판 폴백과 이름표 숨김 SSR', () => {
    const { ctx, texts } = mockCtx();
    const scene = computeOfficeScene('startup', [{ key: 'h', zone: 'war-room', working: true, active: true }]);
    paintOfficeWorld(ctx, { scene, timeOfDay: 'day', season: 'default' });
    expect(texts).toEqual([]);

    const sessions = [
      { key: 'role-0', title: '지휘실 · Codex', sessionId: 's-0', role: { rank: 'Head' as const, dept: '지휘실', cli: 'codex' as const, model: 'm', effort: 'high' as const } },
      { key: 'role-1', title: 'QA팀 · Codex', sessionId: 's-1', role: { rank: 'Body' as const, dept: 'QA팀', cli: 'codex' as const, model: 'm', effort: 'high' as const } },
    ];
    const overlay = (html: string) => {
      const start = html.indexOf('class="office-svg-overlay"');
      expect(start).toBeGreaterThanOrEqual(0);
      return html.slice(start);
    };
    const shown = renderToStaticMarkup(createElement(OfficeView, {
      sessions, chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: () => undefined, projectName: 'NEXUS',
    }));
    const shownSvg = overlay(shown);
    expect(shown).toContain('svg-name-text');
    expect(shown).toContain('>지휘실</text>');
    expect(shown).toContain('>아틀리에 스튜디오</text>');
    expect(shown).toContain('>보건 코너</text>');
    expect(shown).toContain('3층 사옥 · 소규모 · 아틀리에 (1~4명)');
    expect(shown).not.toContain('스타트업 스튜디오');
    expect(src('components/office/OfficeView.tsx')).toContain('시즌·시간대는 현재 화면에만 임시 적용됩니다(기본값은 전역 설정).');
    expect(src('components/office/OfficeView.tsx')).not.toContain('낮 스튜디오');
    expect(shownSvg).toContain('class="svg-project-sign"');
    expect(shownSvg).toContain(`aria-label="${formatProjectSignName('NEXUS')}"`);
    expect(shownSvg).toContain('>NEXUS</text>');
    expect(shownSvg).toContain('transform="translate(20, 42)"');
    expect(shownSvg).toContain('class="svg-project-sign-text"');

    const fallback = renderToStaticMarkup(createElement(OfficeView, {
      sessions, chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: () => undefined,
    }));
    const fallbackSvg = overlay(fallback);
    expect(fallbackSvg).toContain(`>${DEFAULT_PROJECT_SIGN}</text>`);
    expect(fallbackSvg).toContain(`aria-label="${formatProjectSignName('')}"`);

    const hangulName = '한글프로젝트';
    const hangul = renderToStaticMarkup(createElement(OfficeView, {
      sessions, chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: () => undefined, projectName: hangulName,
    }));
    const hangulSvg = overlay(hangul);
    expect(hangulSvg).toContain(`>${formatProjectSignName(hangulName)}</text>`);
    expect(hangulSvg).toContain(`aria-label="${formatProjectSignName(hangulName)}"`);

    const hidden = renderToStaticMarkup(createElement(OfficeView, {
      sessions, chats: {}, states: {}, quota: null,
      settings: { ...DEFAULT_GLOBAL_SETTINGS, officeHideBotNames: true, officeHideRoomNames: true },
      theme: 'nocturne', selectedKey: null, onSelect: () => undefined, projectName: 'NEXUS',
    }));
    expect(hidden).not.toContain('svg-name-text');
    expect(hidden).not.toContain('svg-tag-text');
    expect(overlay(hidden)).toContain('>NEXUS</text>');
    expect(overlay(hidden)).toContain('class="svg-project-sign"');
  });

  it('DEC-33: 허용 TSX에 인라인 style= 0건, CSS/TSX HEX 0건', () => {
    for (const file of ['components/office/OfficeView.tsx', 'components/office/OfficeCanvas.tsx', 'components/office/season-art.ts', 'logic/office-scene.ts', 'styles/office.css']) {
      const text = src(file);
      expect(text, file).not.toMatch(/\sstyle=\{/);
      expect(text.replace(/\/\*[\s\S]*?\*\//g, ''), file).not.toMatch(HEX);
    }
  });
});

describe('TASK-314 C3 봇 균일 분산 & 콤팩트 호실 이름표', () => {
  it('Body 7명은 2F 4명 + 1F 3명으로 분산되고 좌우 대칭 여백(≤ 2px) · 겹침 0이다', () => {
    const input = [
      { key: 'head', zone: 'war-room' as const, working: true, active: true },
      ...Array.from({ length: 7 }, (_, i) => ({ key: `b${i}`, zone: 'island' as const, working: i % 2 === 0, active: true })),
    ];
    const scene = computeOfficeScene('open-tech', input);
    const floor2 = Array.from({ length: 4 }, (_, i) => scene.placements[`b${i}`]!);
    const floor1 = Array.from({ length: 3 }, (_, i) => scene.placements[`b${i + 4}`]!);
    for (const p of floor2) {
      expect(p.y).toBeGreaterThanOrEqual(scene.office2F.y);
      expect(p.y).toBeLessThan(scene.office2F.y + scene.office2F.h);
    }
    for (const p of floor1) {
      expect(p.y).toBeGreaterThanOrEqual(scene.office1F.y);
      expect(p.y).toBeLessThan(scene.office1F.y + scene.office1F.h);
    }
    for (const [area, count] of [[scene.office2F, 4], [scene.office1F, 3]] as const) {
      const desks = scene.desks.filter((d) => d.y >= area.y && d.y < area.y + area.h).sort((a, b) => a.x - b.x);
      expect(desks).toHaveLength(count);
      const left = desks[0]!.x - area.x;
      const last = desks[desks.length - 1]!;
      const right = area.x + area.w - (last.x + last.w);
      expect(Math.abs(left - right)).toBeLessThanOrEqual(2);
    }
    const placed = Object.values(scene.placements);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(overlaps(stack(placed[i]!), stack(placed[j]!)), `${placed[i]!.key}↔${placed[j]!.key}`).toBe(false);
      }
    }
  });

  it('호실 이름표는 높이 <= 8 · office2F.w <= 46이며 .svg-tag-text font-size: 4px · 중앙 정렬이다', () => {
    const scene = computeOfficeScene('startup', []);
    const tags = zoneLabelRects(scene);
    for (const [room, rect] of Object.entries(tags)) {
      expect(rect.h, room).toBeLessThanOrEqual(8);
    }
    expect(tags.office2F.w).toBeLessThanOrEqual(46);
    expect(src('styles/office.css')).toMatch(/\.svg-tag-text\s*\{[^}]*font-size:\s*4px;/);

    const c3Sessions = [
      { key: 'role-0', title: '지휘실 · Codex', sessionId: 's-0', role: { rank: 'Head' as const, dept: '지휘실', cli: 'codex' as const, model: 'm', effort: 'high' as const } },
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `role-${i + 1}`,
        title: `개발${i + 1} · Codex`,
        sessionId: `s-${i + 1}`,
        role: { rank: 'Body' as const, dept: `개발${i + 1}`, cli: 'codex' as const, model: 'm', effort: 'high' as const },
      })),
    ];
    const html = renderToStaticMarkup(createElement(OfficeView, {
      sessions: c3Sessions,
      chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: () => undefined,
    }));
    expect(html).toContain('width="40" height="7.5" rx="1.5" class="svg-tag-bg"');
    expect(html).toContain('<text x="2.5" y="5.3" class="svg-tag-text ');
    expect(html).toContain('<text x="2.5" y="5.3" class="svg-tag-text">📋 컨펌 보드</text>');
    expect(html).toContain('viewBox="9 10 408 240"');
    expect(html).toContain('width="408" height="240"');
    expect(src('styles/office.css')).toContain('aspect-ratio: 17 / 10;');
  });
});
