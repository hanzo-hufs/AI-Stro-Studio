/**
 * C3 오피스 시즌 장식 레이어(DEC-45 · DEC-470). 사옥·방을 그린 뒤 픽셀 사각형만 덧그린다.
 * 봇·이름표는 이 캔버스 위의 SVG 레이어라 장식·입자에 가리지 않는다.
 * 휘날림 입자는 spring·autumn·winter·christmas 4시즌만 생성한다.
 * 색은 rgb()/rgba()만 쓴다(HEX 금지).
 */

import type { TimeOfDay } from '../../logic/office';
import type { ResolvedSeason } from '../../logic/office-season';
import { WORLD, type OfficeScene } from '../../logic/office-scene';

export type Px = (x: number, y: number, w: number, h: number, color: string) => void;

export const DEFAULT_PROJECT_SIGN = 'AI-STRO HQ';
export const PROJECT_SIGN_MAX_CHARS = 18;

export function formatProjectSignName(name?: string | null, maxChars = PROJECT_SIGN_MAX_CHARS): string {
  const trimmed = (name ?? '').trim();
  if (trimmed === '') return DEFAULT_PROJECT_SIGN;
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

export type SeasonParticleKind = 'petal' | 'leaf' | 'snow' | null;

export const PARTICLE_SEASONS: readonly ResolvedSeason[] = ['spring', 'autumn', 'winter', 'christmas'];

export function seasonParticleKind(season: ResolvedSeason): SeasonParticleKind {
  if (season === 'spring') return 'petal';
  if (season === 'autumn') return 'leaf';
  if (season === 'winter' || season === 'christmas') return 'snow';
  return null;
}

export interface SeasonParticle {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly color: string;
}

const WHITE = 'rgb(248, 250, 252)';
const RED = 'rgb(220, 38, 38)';
const GREEN = 'rgb(34, 197, 94)';
const PINE = 'rgb(21, 128, 61)';
const GOLD = 'rgb(250, 204, 21)';
const ORANGE = 'rgb(249, 115, 22)';
const PINK = 'rgb(244, 114, 182)';
const PINK_LT = 'rgb(251, 207, 232)';
const PURPLE = 'rgb(147, 51, 234)';
const DARK = 'rgb(15, 23, 42)';
const TRUNK = 'rgb(120, 72, 40)';
const FLAG_BLUE = 'rgb(0, 71, 160)';
const STONE = 'rgb(148, 163, 184)';
const HANJI = 'rgb(245, 238, 220)';

export function createSeasonParticles(season: ResolvedSeason, tick = 0, worldW: number = WORLD.w, worldH: number = WORLD.h): readonly SeasonParticle[] {
  const kind = seasonParticleKind(season);
  if (kind === null) return [];
  if (kind === 'petal') {
    const cols = ['rgb(255, 194, 220)', 'rgb(255, 158, 196)', 'rgb(255, 228, 239)'];
    return Array.from({ length: 18 }, (_, i) => ({
      x: ((i * 39 + tick * 4) % (worldW - 10)) + 5,
      y: ((i * 25 + tick * 3) % (worldH - 12)) + 5,
      w: 3,
      h: 2,
      color: cols[i % 3]!,
    }));
  }
  if (kind === 'leaf') {
    const cols = ['rgb(232, 111, 44)', 'rgb(245, 158, 11)', 'rgb(220, 38, 38)'];
    return Array.from({ length: 16 }, (_, i) => ({
      x: ((i * 43 + tick * 3 + ((tick + i) % 7) - 3) % (worldW - 10) + worldW) % (worldW - 10) + 5,
      y: ((i * 29 + tick * 4) % (worldH - 12)) + 5,
      w: 3,
      h: 2,
      color: cols[i % 3]!,
    }));
  }
  return Array.from({ length: 24 }, (_, i) => ({
    x: ((i * 37 + tick * 2) % (worldW - 10)) + 5,
    y: ((i * 23 + tick * 4) % (worldH - 12)) + 5,
    w: i % 3 === 0 ? 2 : 1,
    h: i % 3 === 0 ? 2 : 1,
    color: WHITE,
  }));
}

export function drawSeasonParticles(px: Px, season: ResolvedSeason, tick = 0, worldW: number = WORLD.w, worldH: number = WORLD.h): void {
  for (const p of createSeasonParticles(season, tick, worldW, worldH)) px(p.x, p.y, p.w, p.h, p.color);
}

function tree(px: Px, x: number, y: number, season: ResolvedSeason, tod: TimeOfDay): void {
  if (season === 'liberation') {
    px(x + 7, y + 13, 4, 12, 'rgb(92, 58, 33)');
    px(x, y + 3, 18, 12, tod === 'night' ? 'rgb(31, 77, 54)' : 'rgb(47, 122, 68)');
    px(x + 3, y, 12, 5, tod === 'night' ? 'rgb(31, 77, 54)' : 'rgb(47, 122, 68)');
    for (const [dx, dy] of [[3, 4], [11, 3], [7, 8], [13, 9], [2, 10]] as const) {
      px(x + dx, y + dy, 4, 4, 'rgb(244, 165, 199)');
      px(x + dx + 1, y + dy + 1, 2, 2, 'rgb(190, 18, 60)');
    }
    return;
  }
  if (season === 'hangul' || season === 'seollal') {
    px(x + 7, y + 12, 4, 13, 'rgb(107, 66, 38)');
    const pine = tod === 'night' ? 'rgb(26, 71, 49)' : 'rgb(38, 99, 65)';
    px(x, y + 7, 18, 6, pine);
    px(x + 2, y + 3, 14, 5, pine);
    px(x + 5, y, 8, 4, pine);
    return;
  }
  px(x + 6, y + 12, 4, 13, 'rgb(107, 66, 38)');
  const leaf = season === 'spring' ? 'rgb(255, 158, 196)'
    : season === 'autumn' ? 'rgb(232, 111, 44)'
    : (season === 'winter' || season === 'christmas') ? (tod === 'night' ? 'rgb(165, 196, 223)' : 'rgb(237, 246, 255)')
    : season === 'halloween' ? 'rgb(91, 42, 134)'
    : (tod === 'night' ? 'rgb(36, 82, 58)' : 'rgb(61, 140, 74)');
  const hi = season === 'spring' ? 'rgb(255, 214, 232)'
    : season === 'autumn' ? 'rgb(245, 176, 65)'
    : (season === 'winter' || season === 'christmas') ? WHITE
    : season === 'halloween' ? ORANGE
    : 'rgb(107, 191, 89)';
  px(x, y + 3, 16, 11, leaf);
  px(x + 3, y, 10, 5, leaf);
  px(x + 3, y + 2, 5, 3, hi);
}

function drawKoreanFlag(px: Px, fx: number, fy: number): void {
  px(fx, fy - 28, 2, 28, 'rgb(226, 232, 240)');
  px(fx - 1, fy - 30, 4, 3, GOLD);
  const x = fx + 2;
  const y = fy - 28;
  px(x, y, 28, 18, WHITE);
  px(x + 10, y + 5, 8, 4, RED);
  px(x + 9, y + 7, 5, 3, RED);
  px(x + 10, y + 9, 8, 4, FLAG_BLUE);
  px(x + 14, y + 8, 5, 3, FLAG_BLUE);
  px(x + 3, y + 3, 4, 1, DARK);
  px(x + 3, y + 5, 4, 1, DARK);
  px(x + 3, y + 7, 4, 1, DARK);
  px(x + 21, y + 3, 2, 1, DARK);
  px(x + 24, y + 3, 2, 1, DARK);
  px(x + 21, y + 5, 4, 1, DARK);
  px(x + 21, y + 7, 2, 1, DARK);
  px(x + 24, y + 7, 2, 1, DARK);
  px(x + 3, y + 10, 4, 1, DARK);
  px(x + 3, y + 12, 2, 1, DARK);
  px(x + 6, y + 12, 2, 1, DARK);
  px(x + 3, y + 14, 4, 1, DARK);
  px(x + 21, y + 10, 2, 1, DARK);
  px(x + 24, y + 10, 2, 1, DARK);
  px(x + 21, y + 12, 2, 1, DARK);
  px(x + 24, y + 12, 2, 1, DARK);
  px(x + 21, y + 14, 2, 1, DARK);
  px(x + 24, y + 14, 2, 1, DARK);
}

function drawIndependenceGate(px: Px, x: number, y: number, tod: TimeOfDay): void {
  const stone = tod === 'night' ? 'rgb(51, 65, 85)' : tod === 'sunset' ? 'rgb(109, 76, 92)' : STONE;
  const hi = tod === 'night' ? 'rgb(71, 85, 105)' : tod === 'sunset' ? 'rgb(156, 110, 121)' : 'rgb(203, 213, 225)';
  const arch = tod === 'night' ? 'rgb(19, 31, 56)' : tod === 'sunset' ? 'rgb(184, 98, 70)' : 'rgb(168, 213, 247)';
  px(x, y + 10, 44, 46, stone);
  px(x - 3, y + 6, 50, 5, hi);
  px(x + 3, y + 2, 38, 4, hi);
  px(x + 14, y + 28, 16, 28, arch);
  px(x + 16, y + 24, 12, 5, arch);
  px(x + 15, y + 14, 14, 6, 'rgb(226, 232, 240)');
  px(x + 17, y + 16, 10, 2, 'rgb(30, 41, 59)');
}

function drawBangpaeyeon(px: Px, x: number, y: number, tod: TimeOfDay): void {
  px(x + 1, y, 12, 2, 'rgb(29, 78, 216)');
  px(x, y + 2, 14, 4, 'rgb(29, 78, 216)');
  px(x, y + 6, 14, 9, 'rgb(255, 253, 247)');
  px(x, y + 15, 14, 3, RED);
  px(x + 2, y + 14, 10, 2, GOLD);
  const hole = tod === 'night' ? 'rgb(22, 37, 68)' : tod === 'sunset' ? 'rgb(217, 118, 84)' : 'rgb(122, 199, 248)';
  px(x + 5, y + 8, 4, 4, hole);
  px(x + 6, y + 1, 1, 17, 'rgba(120, 83, 45, 0.45)');
  px(x + 1, y + 5, 12, 1, 'rgba(120, 83, 45, 0.45)');
  px(x + 1, y + 18, 2, 5, RED);
  px(x + 2, y + 23, 2, 5, RED);
  px(x + 11, y + 18, 2, 5, 'rgb(37, 99, 235)');
  px(x + 10, y + 23, 2, 5, 'rgb(37, 99, 235)');
  px(x + 2, y + 28, 2, 3, GOLD);
  px(x + 10, y + 28, 2, 3, GOLD);
}

function drawInkMountains(px: Px, tod: TimeOfDay): void {
  const far = tod === 'night' ? 'rgb(23, 35, 59)' : tod === 'sunset' ? 'rgb(88, 55, 85)' : 'rgb(159, 184, 204)';
  const mid = tod === 'night' ? 'rgb(17, 27, 46)' : tod === 'sunset' ? 'rgb(67, 40, 68)' : 'rgb(115, 145, 168)';
  const mist = tod === 'night' ? 'rgba(148, 163, 184, 0.12)' : 'rgba(255, 255, 255, 0.24)';
  px(8, 16, 50, 30, far);
  px(70, 8, 70, 38, far);
  px(160, 12, 60, 34, far);
  px(250, 6, 55, 40, far);
  px(330, 18, 80, 28, far);
  px(0, 32, 14, 14, mist);
  px(324, 90, 100, 70, far);
  px(350, 70, 74, 50, mid);
  px(390, 110, 34, 80, mid);
}

function rooftopX(scene: OfficeScene): { x: number; y: number; w: number } {
  return { x: scene.building.x, y: scene.building.y, w: scene.building.w };
}

function liberation(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  if (scene.layoutKind === 'portrait') {
    drawIndependenceGate(px, scene.grave.x + 70, scene.grave.y - 4, tod);
  } else {
    drawIndependenceGate(px, 352, 118, tod);
  }
  drawKoreanFlag(px, x + Math.floor(w * 0.54), y - 3);
  tree(px, x + w - 34, y - 26, 'liberation', tod);
  if (tod !== 'night') {
    px(48, 14, 5, 2, WHITE);
    px(49, 12, 3, 2, WHITE);
    px(163, 26, 5, 2, WHITE);
    px(164, 24, 3, 2, WHITE);
    if (scene.layoutKind !== 'portrait') {
      px(278, 14, 5, 2, WHITE);
      px(279, 13, 3, 2, WHITE);
    }
  }
  if (tod !== 'day') {
    const tx = x + Math.floor(w * 0.54) - 22;
    px(tx, y - 13, 3, 10, 'rgb(120, 53, 15)');
    px(tx - 1, y - 19, 5, 6, ORANGE);
    px(tx, y - 17, 3, 4, 'rgb(253, 224, 71)');
    px(tx - 7, y - 24, 17, 15, 'rgba(251, 146, 60, 0.28)');
  }
}

function hangul(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  drawInkMountains(px, tod);
  const dan = ['rgb(15, 118, 110)', RED, GOLD, WHITE, 'rgb(30, 41, 59)'];
  for (let dx = 0, i = 0; dx < w; dx += 6, i += 1) px(x + dx, y - 3, 6, 3, dan[i % 5]!);
  const px0 = x + Math.floor(w * 0.44);
  px(px0 - 2, y - 23, 56, 17, 'rgb(92, 58, 33)');
  px(px0, y - 21, 52, 13, HANJI);
  px(px0 + 2, y - 19, 3, 9, 'rgb(153, 27, 27)');
  px(px0 + 10, y - 18, 36, 7, DARK);
  const paper = tod === 'night' ? 'rgb(254, 240, 138)' : 'rgb(255, 248, 225)';
  for (let i = 0; i < 4; i += 1) {
    const lx = x + w - 76 + i * 18;
    px(lx + 5, y - 10, 2, 7, 'rgb(92, 58, 33)');
    px(lx, y - 22, 12, 12, paper);
    px(lx + 1, y - 21, 10, 1, 'rgb(146, 64, 14)');
    px(lx + 1, y - 12, 10, 1, 'rgb(146, 64, 14)');
    px(lx + 3, y - 19, 6, 6, DARK);
  }
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'hangul', tod);
  const lx = scene.grave.x + 10;
  const ly = scene.grave.y + 8;
  px(lx - 2, ly + 10, 6, 12, STONE);
  px(lx - 4, ly + 2, 10, 3, 'rgb(203, 213, 225)');
  px(lx - 2, ly + 5, 6, 5, tod === 'day' ? 'rgb(226, 232, 240)' : 'rgb(254, 240, 138)');
}

function seollal(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  if (scene.layoutKind === 'portrait') {
    drawBangpaeyeon(px, scene.worldW - 60, 6, tod);
    drawBangpaeyeon(px, scene.worldW - 26, 12, tod);
  } else {
    drawBangpaeyeon(px, 344, 18, tod);
    drawBangpaeyeon(px, 382, 46, tod);
    px(304, 46, 40, 1, 'rgba(241, 245, 249, 0.55)');
    px(322, 46, 60, 1, 'rgba(241, 245, 249, 0.45)');
  }
  for (let lx = x + 70; lx < x + w - 30; lx += 22) {
    px(lx + 2, y - 17, 2, 2, GOLD);
    px(lx, y - 15, 6, 5, RED);
    px(lx, y - 10, 6, 5, 'rgb(29, 78, 216)');
    px(lx + 2, y - 5, 2, 2, GOLD);
  }
  tree(px, x + w - 26, y - 26, 'seollal', tod);
}

function sprinkle(px: Px, colors: readonly string[], spots: ReadonlyArray<readonly [number, number]>, w = 2, h = 2): void {
  spots.forEach(([sx, sy], i) => px(sx, sy, w, h, colors[i % colors.length]!));
}

function spring(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  px(x + Math.floor(w * 0.58), y - 16, 2, 13, 'rgb(203, 213, 225)');
  px(x + Math.floor(w * 0.58) - 11, y - 19, 24, 4, PINK);
  px(x + Math.floor(w * 0.58) - 4, y - 19, 10, 4, 'rgb(255, 251, 235)');
  tree(px, x + w - 28, y - 26, 'spring', tod);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'spring', tod);
  sprinkle(px, [PINK, PINK_LT], [
    [x + 40, y - 8], [x + 88, y - 12], [x + 130, y - 6], [x + 20, 40], [x + 60, 36],
    [200, 22], [240, 28], [280, 18], [96, 24], [150, 30], [310, 20], [50, 28],
    [scene.grave.x + 12, scene.grave.y + 40], [scene.grave.x + 28, scene.grave.y + 52],
    [scene.grave.x + 44, scene.grave.y + 46], [scene.grave.x + 60, scene.grave.y + 58],
    [scene.grave.x + 8, scene.grave.y + 70], [scene.grave.x + 36, scene.grave.y + 66],
    [170, 16], [220, 32],
  ]);
}

function summer(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  px(x + Math.floor(w * 0.58), y - 16, 2, 13, 'rgb(203, 213, 225)');
  px(x + Math.floor(w * 0.58) - 11, y - 19, 24, 4, 'rgb(14, 165, 233)');
  px(x + Math.floor(w * 0.58) - 4, y - 19, 10, 4, 'rgb(255, 251, 235)');
  tree(px, x + w - 28, y - 26, 'summer', tod);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'summer', tod);
  sprinkle(px, [WHITE], [
    [40, 12], [45, 9], [250, 22], [254, 19], [80, 14], [300, 16], [120, 10], [360, 24],
    [70, 18], [180, 8], [210, 14], [330, 12], [100, 20], [280, 10],
  ], 14, 3);
  px(scene.grave.x + 8, scene.grave.y + 36, 3, 3, GREEN);
  px(scene.grave.x + 22, scene.grave.y + 48, 3, 3, PINE);
  px(scene.grave.x + 40, scene.grave.y + 42, 3, 3, GREEN);
  px(scene.grave.x + 58, scene.grave.y + 54, 3, 3, PINE);
  px(scene.grave.x + 16, scene.grave.y + 64, 3, 3, GREEN);
  px(scene.grave.x + 50, scene.grave.y + 72, 3, 3, PINE);
}

function autumn(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  px(x + Math.floor(w * 0.58), y - 16, 2, 13, 'rgb(203, 213, 225)');
  px(x + Math.floor(w * 0.58) - 11, y - 19, 24, 4, 'rgb(217, 119, 6)');
  px(x + Math.floor(w * 0.58) - 4, y - 19, 10, 4, 'rgb(255, 251, 235)');
  tree(px, x + w - 28, y - 26, 'autumn', tod);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'autumn', tod);
  sprinkle(px, [ORANGE, RED, GOLD], [
    [x + 36, y - 8], [x + 72, y - 11], [x + 110, y - 7], [180, 20], [220, 28], [260, 16],
    [90, 24], [140, 18], [200, 12], [300, 22], [50, 30], [320, 14],
    [scene.grave.x + 14, scene.grave.y + 42], [scene.grave.x + 30, scene.grave.y + 54],
    [scene.grave.x + 48, scene.grave.y + 50], [scene.grave.x + 64, scene.grave.y + 62],
    [scene.grave.x + 20, scene.grave.y + 70], [scene.grave.x + 54, scene.grave.y + 74],
    [100, 20], [270, 26],
  ], 3, 2);
}

function winter(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  const snow = tod === 'night' ? 'rgb(194, 216, 238)' : WHITE;
  px(x - 2, y - 6, w + 4, 3, snow);
  const sx = x + Math.floor(w * 0.62);
  px(sx - 4, y - 12, 9, 8, WHITE);
  px(sx - 3, y - 18, 7, 6, WHITE);
  px(sx + 1, y - 15, 3, 2, ORANGE);
  px(sx - 3, y - 12, 7, 2, RED);
  tree(px, x + w - 28, y - 26, 'winter', tod);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'winter', tod);
  sprinkle(px, [WHITE], [
    [40, 18], [90, 28], [140, 12], [200, 22], [260, 8], [320, 16], [70, 10], [110, 20],
    [160, 6], [230, 14], [290, 24], [350, 12], [20, 26], [180, 30],
    [scene.grave.x + 16, scene.grave.y + 44], [scene.grave.x + 40, scene.grave.y + 56],
    [scene.grave.x + 8, scene.grave.y + 62], [scene.grave.x + 58, scene.grave.y + 68],
  ]);
}

function christmas(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  px(x - 2, y - 5, w + 4, 2, tod === 'night' ? 'rgb(194, 216, 238)' : WHITE);
  const cx = x + Math.floor(w * 0.64);
  px(cx - 10, y - 9, 20, 6, PINE);
  px(cx - 7, y - 15, 14, 6, PINE);
  px(cx - 4, y - 20, 8, 5, PINE);
  px(cx - 2, y - 24, 4, 4, PINE);
  px(cx - 2, y - 28, 4, 4, GOLD);
  const cols = [RED, GOLD, GREEN, 'rgb(56, 189, 248)'];
  for (let i = 0, lx = x + 4; lx < x + w - 4; lx += 11, i += 1) px(lx, y - 2, 3, 2, cols[i % 4]!);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'christmas', tod);
  sprinkle(px, [RED, GOLD, GREEN, 'rgb(56, 189, 248)'], [
    [cx - 8, y - 8], [cx + 4, y - 12], [cx - 2, y - 16], [70, 14], [110, 22], [160, 10], [210, 18],
    [90, 8], [130, 16], [190, 12], [250, 20], [40, 22], [300, 10], [340, 18],
    [scene.grave.x + 12, scene.grave.y + 48], [scene.grave.x + 40, scene.grave.y + 60],
  ]);
}

function halloween(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  const px0 = x + Math.floor(w * 0.56);
  px(px0, y - 12, 12, 9, ORANGE);
  px(px0 + 2, y - 9, 2, 2, 'rgb(254, 240, 138)');
  px(px0 + 8, y - 9, 2, 2, 'rgb(254, 240, 138)');
  px(px0 + 3, y - 5, 6, 2, 'rgb(254, 240, 138)');
  tree(px, x + w - 28, y - 26, 'halloween', tod);
  tree(px, scene.grave.x + scene.grave.w - 20, scene.grave.y - 4, 'halloween', tod);
  px(36, 16, 6, 2, DARK);
  px(38, 17, 2, 2, DARK);
  px(132, 34, 6, 2, DARK);
  px(228, 16, 6, 2, DARK);
  px(324, 34, 6, 2, DARK);
  const pumpkin = (gx: number, gy: number) => {
    px(gx, gy + 3, 14, 9, ORANGE);
    px(gx + 2, gy + 1, 10, 13, ORANGE);
    px(gx + 6, gy - 2, 2, 3, PINE);
    px(gx + 3, gy + 5, 2, 2, DARK);
    px(gx + 9, gy + 5, 2, 2, DARK);
    px(gx + 4, gy + 9, 6, 2, DARK);
  };
  pumpkin(scene.grave.x + 8, scene.grave.y + 48);
  pumpkin(x + 24, y - 18);
  px(0, 0, 18, 1, 'rgba(248, 250, 252, 0.55)');
  px(0, 0, 1, 18, 'rgba(248, 250, 252, 0.55)');
  for (let i = 0; i < 12; i += 1) px(i, i, 1, 1, 'rgba(248, 250, 252, 0.7)');
}

function newyear(px: Px, scene: OfficeScene, tod: TimeOfDay): void {
  const { x, y, w } = rooftopX(scene);
  px(x + Math.floor(w * 0.58), y - 16, 2, 13, 'rgb(203, 213, 225)');
  px(x + Math.floor(w * 0.58) - 11, y - 19, 24, 4, 'rgb(14, 165, 233)');
  tree(px, x + w - 28, y - 26, 'newyear', tod);
  const bursts: ReadonlyArray<readonly [number, number]> = scene.layoutKind === 'portrait'
    ? [[scene.worldW - 44, 22], [154, 16]]
    : [[366, 28], [218, 18]];
  const cols = [RED, GOLD, 'rgb(92, 200, 255)', PURPLE];
  bursts.forEach(([fx, fy], bi) => {
    for (let k = 0; k < 8; k += 1) {
      const dx = k === 0 || k === 4 ? 8 : k === 1 || k === 5 ? 6 : k === 2 || k === 6 ? 0 : -6;
      const dy = k === 2 || k === 6 ? 8 : k === 3 || k === 7 ? 6 : k === 0 || k === 4 ? 0 : -6;
      px(fx + (bi === 1 ? -dx : dx), fy + dy, 2, 2, cols[(k + bi) % 4]!);
    }
  });
  px(72, 12, 8, 3, GOLD);
  px(70, 15, 12, 10, RED);
  px(73, 18, 6, 3, GOLD);
  sprinkle(px, [GOLD, RED, 'rgb(92, 200, 255)', PURPLE], [
    [40, 10], [80, 18], [120, 8], [160, 16], [200, 12], [280, 20], [320, 14], [360, 8],
  ]);
}

const DECORATE: Readonly<Record<Exclude<ResolvedSeason, 'default'>, (px: Px, scene: OfficeScene, tod: TimeOfDay) => void>> = {
  spring,
  summer,
  autumn,
  winter,
  halloween,
  christmas,
  newyear,
  liberation,
  hangul,
  seollal,
};

export function drawSeason(px: Px, season: ResolvedSeason, scene: OfficeScene, tod: TimeOfDay = 'day'): void {
  if (season === 'default') return;
  DECORATE[season](px, scene, tod);
}
