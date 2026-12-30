/**
 * TASK-658 (DEC-644 · Q-442: 2안): 태블릿 세로(Portrait) 전용 2D 오피스
 * B안(풀와이드 지휘 브리지 + 2열 스튜디오형 · 272×424) 단위·회귀 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { paintOfficeWorld } from '../../src/renderer/components/office/OfficeCanvas';
import { OfficeView } from '../../src/renderer/components/office/OfficeView';
import type { StudioSession } from '../../src/renderer/data/useStudio';
import type { ResolvedSeason } from '../../src/renderer/logic/office-season';
import {
  ATELIER_BUILDING,
  C3_BUILDING,
  OFFICE_VIEWPORT,
  PORTRAIT_BUILDING,
  PORTRAIT_VIEWPORT,
  PORTRAIT_WORLD,
  WORLD,
  computeOfficeScene,
  confirmBoardRect,
  monitorRect,
  resolveOfficeOrientation,
  zoneLabelRects,
  type BotPlacement,
  type OfficeScene,
  type Rect,
  type SceneBotInput,
} from '../../src/renderer/logic/office-scene';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

const stack = (p: BotPlacement): Rect => {
  const atDesk = p.zone === 'war-room' || p.zone === 'island';
  const w = Math.max(p.plateMaxW, atDesk ? p.size + 26 : p.size + 8) * p.scale;
  const above = 13 * p.scale + (atDesk ? 13 : 0);
  return {
    x: p.x + (p.size * p.scale - w) / 2,
    y: p.y - above,
    w,
    h: above + (p.size + 22) * p.scale,
  };
};

function makeBots(bodyCount: number, headCount = 1, clinicCount = 0, graveCount = 0): SceneBotInput[] {
  const heads = Array.from({ length: headCount }, (_, i) => ({
    key: `head${i}`,
    zone: 'war-room' as const,
    deskZone: 'war-room' as const,
    working: true,
    active: true,
  }));
  const bodies = Array.from({ length: bodyCount }, (_, i) => ({
    key: `b${i}`,
    zone: 'island' as const,
    deskZone: 'island' as const,
    working: i % 2 === 0,
    active: true,
  }));
  const clinics = Array.from({ length: clinicCount }, (_, i) => ({
    key: `c${i}`,
    zone: 'clinic' as const,
    working: false,
    active: true,
  }));
  const graves = Array.from({ length: graveCount }, (_, i) => ({
    key: `g${i}`,
    zone: 'grave' as const,
    working: false,
    active: true,
  }));
  return [...heads, ...bodies, ...clinics, ...graves];
}

function checkPortraitBoundsAndNoOverlaps(scene: OfficeScene, label: string): void {
  const placed = Object.values(scene.placements);
  const rooms: Record<BotPlacement['zone'], Rect> = {
    'war-room': scene.warRoom,
    island: scene.office,
    clinic: scene.clinic,
    grave: scene.grave,
  };
  const tags = Object.values(zoneLabelRects(scene)).filter((r) => r.w > 0 && r.h > 0);
  const obstacles = [...tags, confirmBoardRect(scene.confirmBoard), scene.seasonStrip];
  for (const p of placed) {
    const area = stack(p);
    expect(inside(area, rooms[p.zone]), `${label}: ${p.key} 방 경계 이탈`).toBe(true);
    for (const obs of obstacles) {
      expect(overlaps(area, obs), `${label}: ${p.key} 라벨/컨펌보드/루프탑 겹침`).toBe(false);
    }
    const body = { x: p.x, y: p.y, w: p.size * p.scale, h: p.size * p.scale };
    const bubble = { ...area, h: 12.5 * p.scale };
    for (const desk of scene.desks) {
      const monitor = monitorRect(desk);
      expect(overlaps(body, monitor) || overlaps(bubble, monitor), `${label}: ${p.key} 모니터 가림`).toBe(false);
    }
  }
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      expect(
        overlaps(stack(placed[i]!), stack(placed[j]!)),
        `${label}: ${placed[i]!.key} ↔ ${placed[j]!.key} 이름표 겹침`,
      ).toBe(false);
    }
  }
}

function makeSessions(bodyCount: number): StudioSession[] {
  const head: StudioSession = {
    key: 'head',
    title: 'Head',
    sessionId: 's-head',
    role: { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini', effort: 'high' },
  };
  const clis = ['claude', 'codex', 'copilot', 'deepseek', 'grok', 'claude'] as const;
  const bodies: StudioSession[] = Array.from({ length: bodyCount }, (_, i) => ({
    key: `b${i}`,
    title: `Body ${i + 1}`,
    sessionId: `s-b${i}`,
    role: { rank: 'Body', dept: `팀${i + 1}`, cli: clis[i % clis.length]!, model: 'm', effort: 'medium' },
  }));
  return [head, ...bodies];
}

function mockCanvasCtx() {
  const fills: string[] = [];
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '',
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push(`${this.fillStyle}:${x},${y},${w},${h}`);
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

describe('TASK-658 REQ-1: resolveOfficeOrientation 방향 판정 및 히스테리시스', () => {
  it('초기 판정(current 없음): aspect < 0.95면 portrait, 이상이면 landscape', () => {
    expect(resolveOfficeOrientation(600, 960)).toBe('portrait'); // 0.625
    expect(resolveOfficeOrientation(940, 1000)).toBe('portrait'); // 0.94
    expect(resolveOfficeOrientation(950, 1000)).toBe('landscape'); // 0.95
    expect(resolveOfficeOrientation(1280, 800)).toBe('landscape'); // 1.60
  });

  it('히스테리시스 경계: landscape→portrait(< 0.92), portrait→landscape(> 1.02), 0.95는 현 상태 유지', () => {
    expect(resolveOfficeOrientation(910, 1000, 'landscape')).toBe('portrait');
    expect(resolveOfficeOrientation(920, 1000, 'landscape')).toBe('landscape');
    expect(resolveOfficeOrientation(950, 1000, 'landscape')).toBe('landscape');

    expect(resolveOfficeOrientation(1030, 1000, 'portrait')).toBe('landscape');
    expect(resolveOfficeOrientation(1020, 1000, 'portrait')).toBe('portrait');
    expect(resolveOfficeOrientation(950, 1000, 'portrait')).toBe('portrait');
  });

  it('0·음수·비유한 치수는 current ?? "landscape"로 안전 폴백한다', () => {
    expect(resolveOfficeOrientation(0, 800)).toBe('landscape');
    expect(resolveOfficeOrientation(800, 0)).toBe('landscape');
    expect(resolveOfficeOrientation(-400, 800)).toBe('landscape');
    expect(resolveOfficeOrientation(NaN, 800, 'portrait')).toBe('portrait');
    expect(resolveOfficeOrientation(800, Infinity, 'portrait')).toBe('portrait');
    expect(resolveOfficeOrientation(0, 0, 'portrait')).toBe('portrait');
  });
});

describe('TASK-658 REQ-1: computeOfficeScene("portrait") B안 272×424 좌표 및 겹침 0건', () => {
  it('B안 정본 월드(272×424), 뷰포트, 외벽, 5방 좌표와 컨펌보드 내접을 정확히 반환한다', () => {
    const scene = computeOfficeScene('open-tech', makeBots(6, 1, 1, 1), 'portrait');
    expect(scene.layoutKind).toBe('portrait');
    expect([scene.worldW, scene.worldH]).toEqual([PORTRAIT_WORLD.w, PORTRAIT_WORLD.h]);
    expect([scene.worldW, scene.worldH]).toEqual([272, 424]);
    expect(scene.viewport).toEqual(PORTRAIT_VIEWPORT);
    expect(scene.building).toEqual(PORTRAIT_BUILDING);
    expect(scene.building).toEqual({ x: 10, y: 40, w: 252, h: 280 });
    expect(scene.rooftop).toEqual({ x: 10, y: 24, w: 252, h: 16 });
    expect(scene.seasonStrip).toEqual({ x: 10, y: 24, w: 252, h: 16 });
    expect(scene.warRoom).toEqual({ x: 12, y: 40, w: 248, h: 78 });
    expect(scene.confirmBoard).toEqual({ x: 178, y: 44, w: 80, h: 70 });
    expect(scene.office).toEqual({ x: 12, y: 120, w: 248, h: 198 });
    expect(scene.office2F).toEqual({ x: 12, y: 120, w: 0, h: 0 });
    expect(scene.office1F).toEqual({ x: 12, y: 120, w: 248, h: 198 });
    expect(scene.clinic).toEqual({ x: 12, y: 320, w: 120, h: 90 });
    expect(scene.grave).toEqual({ x: 136, y: 320, w: 124, h: 90 });

    const board = confirmBoardRect(scene.confirmBoard);
    expect(board).toEqual({ x: 183, y: 56, w: 70, h: 52 });
    expect(inside(board, scene.confirmBoard)).toBe(true);
    expect(overlaps(board, zoneLabelRects(scene).confirmBoard)).toBe(false);
    checkPortraitBoundsAndNoOverlaps(scene, 'portrait-6-mixed');
  });

  it('Head 1명 정본 (64, 57, 62, 36 · scale 0.84)과 Head 2명 좌측 지휘 영역(x: 16..172) 겹침 0건', () => {
    const oneHead = computeOfficeScene('startup', makeBots(2, 1), 'portrait');
    const headDesk = oneHead.desks[0]!;
    expect({ x: headDesk.x, y: headDesk.y, w: headDesk.w, h: headDesk.h }).toEqual({ x: 64, y: 57, w: 62, h: 36 });
    expect(oneHead.placements.head0?.scale).toBeCloseTo(0.84, 2);
    checkPortraitBoundsAndNoOverlaps(oneHead, 'portrait-1-head');

    const twoHeads = computeOfficeScene('startup', makeBots(4, 2), 'portrait');
    const headDesks = twoHeads.desks.slice(0, 2);
    for (const d of headDesks) {
      expect(d.x).toBeGreaterThanOrEqual(16);
      expect(d.x + d.w).toBeLessThanOrEqual(172);
    }
    expect(overlaps(headDesks[0]!, headDesks[1]!)).toBe(false);
    checkPortraitBoundsAndNoOverlaps(twoHeads, 'portrait-2-heads');
  });

  it('Body 0·4·6명(6석·scale 0.76), 7·8명(8석·scale 0.52), 10명 안전 폴백 모두 경계 내접 및 겹침 0건', () => {
    for (const bodyCount of [0, 4, 6]) {
      const scene = computeOfficeScene('open-tech', makeBots(bodyCount, 1, 2, 2), 'portrait');
      const officeDesks = scene.desks.slice(1);
      expect(officeDesks).toHaveLength(6);
      expect(officeDesks.map((d) => [d.x, d.y, d.w])).toEqual([
        [37, 146, 58],
        [177, 146, 58],
        [37, 204, 58],
        [177, 204, 58],
        [37, 262, 58],
        [177, 262, 58],
      ]);
      for (let i = 0; i < bodyCount; i += 1) {
        expect(scene.placements[`b${i}`]?.scale).toBeCloseTo(0.76, 2);
      }
      checkPortraitBoundsAndNoOverlaps(scene, `portrait-body-${bodyCount}`);
    }

    for (const bodyCount of [7, 8]) {
      const scene = computeOfficeScene('open-tech', makeBots(bodyCount, 1, 1, 1), 'portrait');
      const officeDesks = scene.desks.slice(1);
      expect(officeDesks).toHaveLength(8);
      expect(officeDesks.map((d) => [d.x, d.y, d.w])).toEqual([
        [37, 141, 58],
        [177, 141, 58],
        [37, 184, 58],
        [177, 184, 58],
        [37, 227, 58],
        [177, 227, 58],
        [37, 270, 58],
        [177, 270, 58],
      ]);
      for (let i = 0; i < bodyCount; i += 1) {
        expect(scene.placements[`b${i}`]?.scale).toBeCloseTo(0.52, 2);
      }
      checkPortraitBoundsAndNoOverlaps(scene, `portrait-body-${bodyCount}`);
    }

    const fallback10 = computeOfficeScene('multi-floor', makeBots(10, 1, 2, 2), 'portrait');
    expect(fallback10.desks.slice(1)).toHaveLength(10);
    for (let i = 0; i < 10; i += 1) {
      expect(fallback10.placements[`b${i}`]).toBeDefined();
    }
    checkPortraitBoundsAndNoOverlaps(fallback10, 'portrait-body-10');
  });
});

describe('TASK-658 REQ-2·REQ-4: 가로 무회귀 & 세로 33종 시즌 캔버스 페인트', () => {
  it('computeOfficeScene 기본값(landscape)은 atelier(0~4명) · c3(5명+) 424×265와 100% 동일하다', () => {
    const atelierDefault = computeOfficeScene('startup', makeBots(3, 1));
    const atelierExplicit = computeOfficeScene('startup', makeBots(3, 1), 'landscape');
    expect(atelierDefault).toEqual(atelierExplicit);
    expect(atelierDefault.layoutKind).toBe('atelier');
    expect([atelierDefault.worldW, atelierDefault.worldH]).toEqual([WORLD.w, WORLD.h]);
    expect(atelierDefault.viewport).toEqual(OFFICE_VIEWPORT);
    expect(atelierDefault.building).toEqual(ATELIER_BUILDING);

    const c3Default = computeOfficeScene('open-tech', makeBots(6, 1));
    const c3Explicit = computeOfficeScene('open-tech', makeBots(6, 1), 'landscape');
    expect(c3Default).toEqual(c3Explicit);
    expect(c3Default.layoutKind).toBe('c3');
    expect([c3Default.worldW, c3Default.worldH]).toEqual([WORLD.w, WORLD.h]);
    expect(c3Default.viewport).toEqual(OFFICE_VIEWPORT);
    expect(c3Default.building).toEqual(C3_BUILDING);
  });

  it('세로 B안 캔버스는 11시즌 × 3시간대 = 33조합 모두 예외 없이 페인트된다', () => {
    const seasons: readonly ResolvedSeason[] = [
      'default', 'spring', 'summer', 'autumn', 'winter',
      'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal',
    ];
    const times = ['day', 'sunset', 'night'] as const;
    const scene = computeOfficeScene('open-tech', makeBots(6, 1, 1, 1), 'portrait');
    let count = 0;
    for (const season of seasons) {
      for (const timeOfDay of times) {
        const { ctx, fills } = mockCanvasCtx();
        expect(() => paintOfficeWorld(ctx, { scene, timeOfDay, season, tick: 2 })).not.toThrow();
        expect(fills.length, `portrait-${season}-${timeOfDay}`).toBeGreaterThan(60);
        count += 1;
      }
    }
    expect(count).toBe(33);
  });
});

describe('TASK-658 REQ-3·REQ-4: OfficeView 세로 모드 렌더링 및 DEC-33 정적 검사', () => {
  it('OfficeView(orientation="portrait")는 viewBox="0 0 272 424", .office-floor.is-portrait, 5방 태그·컨펌보드·봇을 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions: makeSessions(6),
        chats: {},
        states: {},
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: 'head',
        projectName: 'AI-STRO',
        orientation: 'portrait',
        confirmBoardItems: [
          {
            id: 'c1',
            kind: 'approval',
            filter: 'tools',
            tagLabel: '도구 승인',
            summary: '세로 테스트',
            createdAtMs: null,
            stale: false,
          },
          {
            id: 'c2',
            kind: 'critical',
            filter: 'gates',
            tagLabel: '게이트',
            summary: '세로 테스트 2',
            createdAtMs: null,
            stale: false,
          },
        ],
        onSelect: () => undefined,
      }),
    );

    expect(html).toContain('layout-portrait');
    expect(html).toContain('office-floor time-');
    expect(html).toContain('is-portrait');
    expect(html).toContain('viewBox="0 0 272 424"');
    expect(html).toContain('width="272" height="424"');
    expect(html).toContain('transform="translate(16, 24)"');
    expect(html).toContain('>AI-STRO</text>');
    expect(html).toContain('>지휘실</text>');
    expect(html).toContain('>실무 사무실</text>');
    expect(html).toContain('>보건실</text>');
    expect(html).toContain('>충전 정원</text>');
    expect(html).toContain('📋 컨펌 보드 (2)');
    expect(html).toContain('svg-confirm-board');
    expect(html).toContain('svg-board-num compact has-pending');
    expect(html).toContain('svg-bot-seat selected');

    // orientation 기본값('auto')은 SSR/ResizeObserver 미지원 환경에서 가로(landscape)로 안전 폴백한다.
    const autoHtml = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions: makeSessions(6),
        chats: {},
        states: {},
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: null,
        onSelect: () => undefined,
      }),
    );
    expect(autoHtml).toContain('layout-c3');
    expect(autoHtml).toContain('viewBox="9 10 408 240"');
    expect(autoHtml).not.toContain('is-portrait');

    // 세로 모드에서도 이름표 숨김 토글(봇/호실)이 정상 동작한다.
    const hiddenHtml = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions: makeSessions(4),
        chats: {},
        states: {},
        quota: null,
        settings: { ...DEFAULT_GLOBAL_SETTINGS, officeHideBotNames: true, officeHideRoomNames: true },
        theme: 'paper',
        selectedKey: null,
        orientation: 'portrait',
        onSelect: () => undefined,
      }),
    );
    expect(hiddenHtml).toContain('layout-portrait');
    expect(hiddenHtml).not.toContain('svg-name-text');
    expect(hiddenHtml).not.toContain('svg-tag-text');
  });

  it('office.css(.office-floor.is-portrait) · v21-tablet.css(@media orientation: portrait) 스타일이 정의되어 있다', () => {
    const officeCss = readFileSync(resolve(__dirname, '../../src/renderer/styles/office.css'), 'utf8');
    const tabletCss = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');
    expect(officeCss).toMatch(/\.office-floor\.is-portrait\s*\{[^}]*aspect-ratio:\s*34\s*\/\s*53;/);
    expect(officeCss).toContain('0.6415');
    expect(tabletCss).toMatch(/@media\s*\(orientation:\s*portrait\)/);
  });

  it('DEC-33 정적 검사: 수정 파일 내 인라인 style= 0건 · CSS/TSX HEX 0건', () => {
    const files = [
      'src/renderer/logic/office-scene.ts',
      'src/renderer/components/office/OfficeCanvas.tsx',
      'src/renderer/components/office/season-art.ts',
      'src/renderer/components/office/OfficeView.tsx',
      'src/renderer/styles/office.css',
      'src/renderer/styles/v21-tablet.css',
    ];
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
    for (const rel of files) {
      const content = readFileSync(resolve(__dirname, '../..', rel), 'utf8');
      expect(content, `${rel} inline style`).not.toMatch(/\sstyle=/);
      const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(stripped.match(hexRe) ?? [], `${rel} HEX`).toHaveLength(0);
    }
  });
});
