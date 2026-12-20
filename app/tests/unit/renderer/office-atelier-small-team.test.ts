import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings } from '../../../contracts/ipc-channels';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import {
  ATELIER_BUILDING,
  C3_BUILDING,
  OFFICE_VIEWPORT,
  computeOfficeScene,
  confirmBoardRect,
  monitorRect,
  zoneLabelRects,
  type BotPlacement,
  type OfficeScene,
  type Rect,
  type SceneBotInput,
} from '../../../src/renderer/logic/office-scene';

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

function makeBots(bodyCount: number, headCount = 1): SceneBotInput[] {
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
  return [...heads, ...bodies];
}

function checkNoOverlaps(scene: OfficeScene, label: string): void {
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
    expect(inside(area, rooms[p.zone]), `${label}: ${p.key} 방 경계`).toBe(true);
    for (const o of obstacles) {
      expect(overlaps(area, o), `${label}: ${p.key} 장애물 겹침`).toBe(false);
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
      expect(overlaps(stack(placed[i]!), stack(placed[j]!)), `${label}: ${placed[i]!.key} ↔ ${placed[j]!.key} 겹침`).toBe(false);
    }
  }
}

const DEFAULT_SETTINGS = {
  officeTimeMode: 'day',
  officeSeasonMode: 'auto',
  officeAnimation: false,
  officeHideBotNames: false,
  officeHideRoomNames: false,
  quotaTiredMaxPct: 35,
  quotaOverheatedMaxPct: 15,
  apiTokenModes: {},
} as unknown as GlobalAppSettings;

function makeSessions(bodyCount: number): StudioSession[] {
  const head: StudioSession = {
    key: 'head',
    title: 'Head',
    sessionId: 's-head',
    role: { rank: 'Head', dept: 'Head·PM', cli: 'agy', model: 'gemini', effort: 'medium' },
  };
  const clis = ['claude', 'codex', 'deepseek', 'grok', 'copilot', 'claude'] as const;
  const bodies: StudioSession[] = Array.from({ length: bodyCount }, (_, i) => ({
    key: `b${i}`,
    title: `Body ${i + 1}`,
    sessionId: `s-b${i}`,
    role: { rank: 'Body', dept: `팀${i + 1}`, cli: clis[i % clis.length]!, model: 'm', effort: 'medium' },
  }));
  return [head, ...bodies];
}

describe('TASK-351(DEC-499) 소규모 팀 B안 단층 와이드 아틀리에 자동 전환', () => {
  it('Body 0~4명은 layoutKind === "atelier"로 자동 전환되고 봇 배율이 C3(0.70)보다 확대되며 겹침이 0건이다', () => {
    for (const bodyCount of [0, 1, 2, 3, 4]) {
      const scene = computeOfficeScene('startup', makeBots(bodyCount, 1));
      expect(scene.layoutKind, `Body ${bodyCount}명`).toBe('atelier');
      expect(scene.building).toEqual(ATELIER_BUILDING);
      expect(scene.viewport).toEqual(OFFICE_VIEWPORT);
      expect(scene.office2F.w).toBe(0);
      expect(scene.office2F.h).toBe(0);
      expect(zoneLabelRects(scene).office2F).toEqual({ x: scene.office2F.x, y: scene.office2F.y, w: 0, h: 0 });
      expect(scene.placements.head0?.scale).toBeGreaterThanOrEqual(0.9);
      for (let i = 0; i < bodyCount; i += 1) {
        expect(scene.placements[`b${i}`]?.scale, `Body ${bodyCount}명 b${i}`).toBeGreaterThanOrEqual(0.9);
        expect(scene.placements[`b${i}`]?.scale, `Body ${bodyCount}명 b${i}`).toBeGreaterThan(0.7);
      }
      checkNoOverlaps(scene, `atelier-${bodyCount}`);
    }
  });

  it('atelier 모드에서 Head 2인(대행 복귀 대기)도 세로 2석으로 겹침 없이 배치된다', () => {
    const scene = computeOfficeScene('startup', makeBots(3, 2));
    expect(scene.layoutKind).toBe('atelier');
    expect(scene.placements.head0?.scale).toBeGreaterThanOrEqual(0.9);
    expect(scene.placements.head1?.scale).toBeGreaterThanOrEqual(0.9);
    checkNoOverlaps(scene, 'atelier-2-heads');
  });

  it('Body 5·6·8·12명은 layoutKind === "c3"로 자동 전환되고 기존 C3 좌표를 불변 보존한다', () => {
    for (const bodyCount of [5, 6, 8, 12]) {
      const tier = bodyCount <= 8 ? 'open-tech' : 'multi-floor';
      const scene = computeOfficeScene(tier, makeBots(bodyCount, 1));
      expect(scene.layoutKind, `Body ${bodyCount}명`).toBe('c3');
      expect(scene.building).toEqual(C3_BUILDING);
      expect(scene.viewport).toEqual(OFFICE_VIEWPORT);
      expect(scene.office2F).toEqual({ x: 16, y: 114, w: 306, h: 65 });
      expect(scene.office1F).toEqual({ x: 16, y: 181, w: 306, h: 64 });
      checkNoOverlaps(scene, `c3-${bodyCount}`);
    }
  });

  it('OfficeView SSR: Body 3명은 atelier 모드 라벨·컨펌 보드·간판·봇 좌석을 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions: makeSessions(3),
        chats: {},
        states: {},
        quota: null,
        settings: DEFAULT_SETTINGS,
        theme: 'dark',
        selectedKey: null,
        projectName: 'AI_Stro',
        onSelect: () => undefined,
      }),
    );
    expect(html).toContain('layout-atelier');
    expect(html).toContain('아틀리에 스튜디오');
    expect(html).toContain('지휘실');
    expect(html).toContain('보건 코너');
    expect(html).not.toContain('2F 개발 1팀');
    expect(html).toContain('svg-confirm-board');
    expect(html).toContain('svg-project-sign');
    expect(html).toContain('AI_Stro');
    expect(html).toContain('svg-bot-seat');
  });

  it('OfficeView SSR: Body 6명은 c3 모드 라벨·컨펌 보드·간판·봇 좌석을 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions: makeSessions(6),
        chats: {},
        states: {},
        quota: null,
        settings: DEFAULT_SETTINGS,
        theme: 'dark',
        selectedKey: null,
        projectName: 'AI_Stro',
        onSelect: () => undefined,
      }),
    );
    expect(html).toContain('layout-c3');
    expect(html).toContain('3F 지휘실');
    expect(html).toContain('2F 개발 1팀');
    expect(html).toContain('1F 개발 2팀');
    expect(html).toContain('3F 보건실');
    expect(html).toContain('svg-confirm-board');
    expect(html).toContain('svg-project-sign');
    expect(html).toContain('svg-bot-seat');
  });

  it('DEC-33 정적 검사: office.css HEX 0건 · OfficeView/OfficeCanvas 인라인 style= 0건', () => {
    const css = readFileSync(resolve('src/renderer/styles/office.css'), 'utf8');
    const view = readFileSync(resolve('src/renderer/components/office/OfficeView.tsx'), 'utf8');
    const canvas = readFileSync(resolve('src/renderer/components/office/OfficeCanvas.tsx'), 'utf8');
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toHaveLength(0);
    expect(view).not.toMatch(/style=/);
    expect(canvas).not.toMatch(/style=/);
  });
});
