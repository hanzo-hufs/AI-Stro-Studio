/**
 * 2D 픽셀 오피스 C3 배경 캔버스(DEC-39 · DEC-43 · DEC-470):
 * OfficeScene 좌표로 3층 부티크 사옥·야외 묘지를 그리고 SVG 봇 레이어와 정렬한다.
 * 루프탑 프로젝트명 간판은 OfficeView SVG 오버레이가 그린다.
 * 픽셀 일러스트 색은 C-05 컴포넌트 HEX 금지 규칙을 지키기 위해 RGB 표기를 사용한다.
 */

import { useEffect, useRef, useState } from 'react';
import type { TimeOfDay } from '../../logic/office';
import type { ResolvedSeason } from '../../logic/office-season';
import { confirmBoardRect, monitorRect, type OfficeScene, type Rect } from '../../logic/office-scene';
import {
  drawSeason,
  drawSeasonParticles,
  type Px,
} from './season-art';

interface Props {
  readonly scene: OfficeScene;
  readonly timeOfDay: TimeOfDay;
  readonly theme: string;
  readonly season: ResolvedSeason;
  readonly animated?: boolean;
}

interface OfficePalette {
  readonly wallTop: string;
  readonly wallMid: string;
  readonly wainscot: string;
  readonly floorA: string;
  readonly floorB: string;
  readonly floorC: string;
  readonly floorLine: string;
  readonly skyTop: string;
  readonly skyBot: string;
  readonly city: string;
  readonly cityLit: string;
  readonly winFrame: string;
  readonly deskTop: string;
  readonly deskFront: string;
  readonly deskHi: string;
  readonly rugA: string;
  readonly rugTrim: string;
  readonly clinicFloor: string;
  readonly curtain: readonly [shade: string, fabric: string, highlight: string];
  readonly graveFloor: string;
  readonly grass: string;
  readonly boardFloor: string;
  readonly boardBorder: string;
  readonly facade: string;
  readonly facadeDark: string;
  readonly facadeTrim: string;
  readonly fence: string;
  readonly lampGlow: string;
  readonly corridor: string;
  readonly corridorTrim: string;
  readonly skyType: TimeOfDay;
}

function getPalette(tod: TimeOfDay): OfficePalette {
  if (tod === 'day') {
    return {
      wallTop: 'rgb(239, 232, 216)',
      wallMid: 'rgb(227, 218, 198)',
      wainscot: 'rgb(183, 152, 115)',
      floorA: 'rgb(201, 155, 104)',
      floorB: 'rgb(188, 141, 91)',
      floorC: 'rgb(177, 132, 82)',
      floorLine: 'rgb(142, 100, 59)',
      skyTop: 'rgb(82, 178, 245)',
      skyBot: 'rgb(211, 238, 255)',
      city: 'rgb(138, 177, 214)',
      cityLit: 'rgb(230, 245, 255)',
      winFrame: 'rgb(36, 48, 68)',
      deskTop: 'rgb(186, 132, 79)',
      deskFront: 'rgb(140, 93, 51)',
      deskHi: 'rgb(212, 161, 109)',
      rugA: 'rgb(54, 97, 83)',
      rugTrim: 'rgb(215, 176, 100)',
      clinicFloor: 'rgb(81, 115, 114)',
      curtain: ['rgba(104, 160, 143, 0.92)', 'rgba(175, 216, 191, 0.91)', 'rgba(228, 237, 205, 0.94)'],
      graveFloor: 'rgb(76, 122, 79)',
      grass: 'rgb(95, 154, 87)',
      boardFloor: 'rgb(143, 106, 71)',
      boardBorder: 'rgb(97, 67, 42)',
      facade: 'rgb(54, 65, 84)',
      facadeDark: 'rgb(31, 39, 53)',
      facadeTrim: 'rgb(203, 213, 225)',
      fence: 'rgb(107, 114, 128)',
      lampGlow: 'rgba(255, 240, 160, 0.14)',
      corridor: 'rgb(154, 124, 92)',
      corridorTrim: 'rgb(198, 169, 126)',
      skyType: 'day',
    };
  }
  if (tod === 'sunset') {
    return {
      wallTop: 'rgb(80, 59, 78)',
      wallMid: 'rgb(52, 37, 51)',
      wainscot: 'rgb(90, 58, 49)',
      floorA: 'rgb(133, 87, 61)',
      floorB: 'rgb(115, 72, 50)',
      floorC: 'rgb(101, 63, 43)',
      floorLine: 'rgb(66, 39, 27)',
      skyTop: 'rgb(76, 36, 107)',
      skyBot: 'rgb(245, 136, 74)',
      city: 'rgb(70, 37, 79)',
      cityLit: 'rgb(253, 230, 138)',
      winFrame: 'rgb(36, 48, 68)',
      deskTop: 'rgb(163, 110, 68)',
      deskFront: 'rgb(123, 79, 46)',
      deskHi: 'rgb(190, 137, 92)',
      rugA: 'rgb(74, 56, 80)',
      rugTrim: 'rgb(226, 167, 123)',
      clinicFloor: 'rgb(91, 80, 89)',
      curtain: ['rgba(125, 143, 131, 0.92)', 'rgba(195, 198, 166, 0.91)', 'rgba(243, 216, 176, 0.94)'],
      graveFloor: 'rgb(62, 78, 62)',
      grass: 'rgb(93, 83, 66)',
      boardFloor: 'rgb(92, 61, 49)',
      boardBorder: 'rgb(58, 36, 28)',
      facade: 'rgb(56, 42, 62)',
      facadeDark: 'rgb(33, 24, 38)',
      facadeTrim: 'rgb(226, 167, 123)',
      fence: 'rgb(120, 113, 108)',
      lampGlow: 'rgba(254, 215, 102, 0.28)',
      corridor: 'rgb(89, 57, 48)',
      corridorTrim: 'rgb(166, 114, 86)',
      skyType: 'sunset',
    };
  }
  return {
    wallTop: 'rgb(42, 51, 69)',
    wallMid: 'rgb(31, 37, 48)',
    wainscot: 'rgb(58, 46, 40)',
    floorA: 'rgb(97, 70, 53)',
    floorB: 'rgb(83, 59, 44)',
    floorC: 'rgb(73, 52, 38)',
    floorLine: 'rgb(50, 34, 24)',
    skyTop: 'rgb(11, 19, 38)',
    skyBot: 'rgb(29, 45, 78)',
    city: 'rgb(20, 32, 58)',
    cityLit: 'rgb(253, 230, 138)',
    winFrame: 'rgb(36, 48, 68)',
    deskTop: 'rgb(143, 101, 63)',
    deskFront: 'rgb(107, 73, 44)',
    deskHi: 'rgb(168, 122, 80)',
    rugA: 'rgb(36, 61, 57)',
    rugTrim: 'rgb(100, 116, 139)',
    clinicFloor: 'rgb(41, 65, 77)',
    curtain: ['rgba(65, 108, 111, 0.92)', 'rgba(115, 165, 158, 0.91)', 'rgba(164, 202, 189, 0.94)'],
    graveFloor: 'rgb(31, 56, 54)',
    grass: 'rgb(29, 48, 44)',
    boardFloor: 'rgb(56, 44, 38)',
    boardBorder: 'rgb(89, 69, 56)',
    facade: 'rgb(35, 45, 64)',
    facadeDark: 'rgb(18, 24, 36)',
    facadeTrim: 'rgb(100, 116, 139)',
    fence: 'rgb(100, 116, 139)',
    lampGlow: 'rgba(253, 224, 71, 0.34)',
    corridor: 'rgb(52, 43, 45)',
    corridorTrim: 'rgb(100, 116, 139)',
    skyType: 'night',
  };
}

function paintRoom(px: Px, room: Rect, border: string, floor: string): void {
  px(room.x, room.y, room.w, room.h, border);
  px(room.x + 2, room.y + 2, room.w - 4, room.h - 4, floor);
}

function paintSky(px: Px, P: OfficePalette, season: ResolvedSeason, worldW: number, worldH: number): void {
  for (let y = 0; y < worldH; y += 4) {
    const t = y / worldH;
    const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
    const parse = (c: string) => c.match(/\d+/g)!.map(Number) as [number, number, number];
    const top = parse(P.skyTop);
    const bot = parse(P.skyBot);
    px(0, y, worldW, 4, `rgb(${mix(top[0], bot[0])}, ${mix(top[1], bot[1])}, ${mix(top[2], bot[2])})`);
  }
  if (P.skyType === 'night') {
    px(worldW - 44, 10, 16, 16, season === 'halloween' ? 'rgb(255, 159, 28)' : 'rgb(255, 244, 194)');
    if (season !== 'halloween') px(worldW - 38, 10, 8, 9, P.skyTop);
    for (let i = 0; i < 34; i += 1) {
      const sx = (i * 47 + 11) % worldW;
      const sy = (i * 23 + 4) % 120;
      if (i % 4 !== 0) px(sx, sy, 1, 1, 'rgb(253, 230, 138)');
    }
  } else {
    px(worldW - 48, P.skyType === 'sunset' ? 32 : 10, 16, 16, season === 'newyear' ? 'rgb(255, 89, 56)' : P.skyType === 'sunset' ? 'rgb(255, 174, 82)' : 'rgb(255, 240, 138)');
    px(22, 12, 26, 5, P.skyType === 'sunset' ? 'rgba(255, 205, 165, 0.52)' : 'rgba(255, 255, 255, 0.74)');
    px(27, 9, 14, 3, P.skyType === 'sunset' ? 'rgba(255, 205, 165, 0.52)' : 'rgba(255, 255, 255, 0.74)');
    px(250, 22, 22, 5, P.skyType === 'sunset' ? 'rgba(255, 205, 165, 0.52)' : 'rgba(255, 255, 255, 0.74)');
    px(254, 19, 12, 3, P.skyType === 'sunset' ? 'rgba(255, 205, 165, 0.52)' : 'rgba(255, 255, 255, 0.74)');
  }
  const ground = (season === 'winter' || season === 'christmas')
    ? (P.skyType === 'night' ? 'rgb(140, 168, 199)' : 'rgb(228, 242, 255)')
    : season === 'autumn' ? 'rgb(158, 93, 46)'
    : season === 'halloween' ? 'rgb(44, 30, 58)'
    : P.grass;
  px(0, worldH - 18, worldW, 18, ground);
  px(0, worldH - 18, worldW, 2, 'rgba(0, 0, 0, 0.18)');
  if (season !== 'hangul' && season !== 'liberation') {
    const blds: ReadonlyArray<readonly [number, number, number, number]> = [[2, 162, 22, 86], [340, 148, 22, 100], [366, 134, 24, 114], [394, 158, 26, 90]];
    for (const [bx, by, bw, bh] of blds) {
      px(bx, by, bw, bh, P.city);
      for (let wy = by + 6; wy < by + bh - 8; wy += 9) {
        for (let wx = bx + 4; wx < bx + bw - 5; wx += 7) {
          if (((wx + wy) % 3) !== 0) px(wx, wy, 3, 4, P.cityLit);
        }
      }
    }
  }
}

function paintWindows(px: Px, room: Rect, P: OfficePalette): void {
  const wh = Math.min(18, Math.floor(room.h * 0.28));
  px(room.x, room.y, room.w, wh, P.wallTop);
  px(room.x, room.y + wh, room.w, 1, 'rgba(0, 0, 0, 0.14)');
  for (let wx = room.x + 12; wx + 22 < room.x + room.w - 8; wx += 36) {
    px(wx - 1, room.y + 3, 24, wh - 5, P.winFrame);
    px(wx, room.y + 4, 22, wh - 7, P.skyType === 'day' ? 'rgb(154, 213, 255)' : P.skyType === 'sunset' ? 'rgb(238, 145, 89)' : 'rgb(28, 43, 72)');
    px(wx + 2, room.y + 5, 4, Math.max(1, wh - 9), 'rgba(255, 255, 255, 0.22)');
  }
}

function paintGraveYard(px: Px, scene: OfficeScene, P: OfficePalette, season: ResolvedSeason, tod: TimeOfDay): void {
  const r = scene.grave;
  const lawnTop = r.y + Math.floor(r.h * 0.32);
  const lawn = (season === 'winter' || season === 'christmas')
    ? (tod === 'night' ? 'rgb(123, 153, 184)' : 'rgb(226, 241, 255)')
    : season === 'autumn' ? 'rgb(140, 84, 43)'
    : season === 'halloween' ? 'rgb(44, 30, 61)'
    : P.graveFloor;
  px(r.x, lawnTop, r.w, r.y + r.h - lawnTop, lawn);
  const fy = lawnTop - 9;
  if (season === 'hangul' || season === 'seollal') {
    px(r.x, fy + 2, r.w, 8, 'rgb(168, 162, 158)');
    px(r.x - 1, fy, r.w + 2, 3, 'rgb(71, 85, 105)');
  } else {
    px(r.x, fy + 2, r.w, 2, P.fence);
    px(r.x, fy + 7, r.w, 2, P.fence);
    for (let fx = r.x + 2; fx < r.x + r.w - 1; fx += 7) px(fx, fy, 2, 10, P.fence);
  }
  const lx = r.x + 10;
  const ly = fy - 14;
  if (season === 'hangul') {
    px(lx - 2, ly + 10, 6, 12, 'rgb(148, 163, 184)');
    px(lx - 4, ly + 2, 10, 3, 'rgb(203, 213, 225)');
    px(lx - 2, ly + 5, 6, 5, tod === 'day' ? 'rgb(226, 232, 240)' : 'rgb(254, 240, 138)');
    if (tod !== 'day') px(lx - 9, ly, 20, 14, P.lampGlow);
  } else if (season === 'liberation' && tod !== 'day') {
    px(lx, ly + 6, 3, 16, 'rgb(120, 53, 15)');
    px(lx - 1, ly, 5, 6, 'rgb(249, 115, 22)');
    px(lx, ly + 2, 3, 4, 'rgb(253, 224, 71)');
    px(lx - 8, ly - 5, 19, 16, 'rgba(251, 146, 60, 0.32)');
  } else {
    px(lx, ly + 4, 2, 20, 'rgb(51, 65, 85)');
    px(lx - 2, ly, 6, 4, 'rgb(253, 224, 71)');
    if (tod !== 'day') px(lx - 9, ly - 5, 20, 16, P.lampGlow);
  }
  const gy = lawnTop + Math.floor((r.y + r.h - lawnTop) * 0.48);
  for (const gx of [r.x + Math.floor(r.w * 0.24), r.x + Math.floor(r.w * 0.62)]) {
    px(gx, gy + 2, 11, 10, 'rgb(148, 163, 184)');
    px(gx + 2, gy, 7, 3, 'rgb(203, 213, 225)');
  }
}

export function drawOfficeSeason(px: Px, season: ResolvedSeason, scene: OfficeScene, tod: TimeOfDay = 'day'): void {
  drawSeason(px, season, scene, tod);
}

export interface PaintOfficeWorldArgs {
  readonly scene: OfficeScene;
  readonly timeOfDay: TimeOfDay;
  readonly season: ResolvedSeason;
  readonly tick?: number;
}

function paintClinicAndGrave(
  px: Px,
  scene: OfficeScene,
  P: OfficePalette,
  season: ResolvedSeason,
  timeOfDay: TimeOfDay,
): void {
  const clinic = scene.clinic;
  px(clinic.x + clinic.w - 20, clinic.y + 4, 12, 8, 'rgb(226, 232, 240)');
  px(clinic.x + clinic.w - 15, clinic.y + 5, 2, 6, 'rgb(220, 38, 38)');
  px(clinic.x + clinic.w - 17, clinic.y + 7, 6, 2, 'rgb(220, 38, 38)');

  const [shade, fabric, highlight] = P.curtain;
  for (const { bay, rail, curtain, bed, bot } of scene.clinicBays) {
    px(bay.x + 1, bay.y + 4, bay.w - 2, bay.h - 5, 'rgba(204, 251, 230, 0.08)');
    px(rail.x, rail.y, rail.w, rail.h, 'rgb(148, 163, 174)');
    px(rail.x, rail.y, rail.w, 1, 'rgba(226, 241, 235, 0.64)');
    if (curtain) {
      const { x, y, w, h } = curtain;
      px(x, bay.y + bay.h - 3, w, 1, 'rgba(14, 27, 37, 0.32)');
      px(x, y, w, h, fabric);
      for (let dx = 0; dx < w; dx++) {
        px(x + dx, y - 1, 1, 1, dx % 2 === 0 ? highlight : shade);
        if (dx % 2 === 0) px(x + dx, y, 1, h - 1, dx % 4 === 0 ? shade : highlight);
      }
      px(x, y + h - 1, w, 1, shade);
    }
    const unit = bot.size * bot.scale / 16;
    px(bed.x, bed.y + bed.h, bed.w, 1, 'rgba(14, 27, 37, 0.32)');
    px(bed.x, bed.y, bed.w, bed.h, 'rgb(217, 214, 204)');
    px(bed.x, bed.y - 2 * unit, 4 * unit, 3 * unit, 'rgb(244, 241, 232)');
    px(bed.x, bed.y - 2 * unit, 4 * unit, unit, 'rgb(255, 255, 255)');
    px(bed.x + 6 * unit, bed.y - 2 * unit, 7 * unit, 3 * unit, 'rgb(106, 143, 168)');
    px(bed.x + 6 * unit, bed.y - 2 * unit, 7 * unit, unit, 'rgb(186, 210, 226)');
  }

  paintGraveYard(px, scene, P, season, timeOfDay);
}

function paintConfirmChalkboard(px: Px, boardRoom: Rect): void {
  const { x: bx, y: by, w: bw, h: bh } = confirmBoardRect(boardRoom);
  px(bx - 2, by + bh + 2, bw + 4, 2, 'rgba(0, 0, 0, 0.32)');
  px(bx - 3, by - 3, bw + 6, bh + 6, 'rgb(91, 64, 40)');
  px(bx - 2, by - 2, bw + 4, bh + 4, 'rgb(138, 98, 58)');
  px(bx - 2, by - 2, bw + 4, 1, 'rgb(168, 124, 78)');
  px(bx, by, bw, bh, 'rgb(25, 50, 42)');
  px(bx + 2, by + 2, bw - 4, bh - 4, 'rgb(33, 66, 55)');
  px(bx - 3, by + bh + 1, bw + 6, 3, 'rgb(108, 74, 42)');
  px(bx + 5, by + bh - 1, 9, 2, 'rgb(248, 250, 252)');
  px(bx + 17, by + bh - 1, 8, 2, 'rgb(250, 204, 21)');
  px(bx + bw - 14, by + bh - 2, 10, 3, 'rgb(180, 130, 80)');
}

function paintDesks(px: Px, scene: OfficeScene, P: OfficePalette): void {
  for (const d of scene.desks) {
    px(d.x, d.y + 32, d.w, 4, 'rgba(0, 0, 0, 0.24)');
    px(d.x, d.y + 18, d.w, 12, P.deskTop);
    px(d.x, d.y + 18, d.w, 2, P.deskHi);
    px(d.x, d.y + 30, d.w, 4, P.deskFront);
    const { x: mx, y: my, w: mw, h: mh } = monitorRect(d);
    px(mx, my, mw, mh, 'rgb(30, 41, 59)');
    px(mx + 1, my + 1, mw - 2, mh - 2, d.working ? 'rgb(20, 83, 45)' : d.active ? 'rgb(30, 58, 95)' : 'rgb(15, 23, 42)');
    if (!d.working && d.active) px(mx + 3, my + 4, 12, 1, 'rgb(96, 165, 250)');
    px(mx + 5, d.y + 21, 14, 3, 'rgb(51, 65, 85)');
  }
}

function paintFloorPlanks(px: Px, floor: Rect, startY: number, P: OfficePalette): void {
  for (let row = 0, y = startY; y < floor.y + floor.h - 2; row += 1, y += 9) {
    const h = Math.min(9, floor.y + floor.h - 2 - y);
    for (let x = floor.x + 2 - (row % 2) * 18; x < floor.x + floor.w - 2; x += 36) {
      const left = Math.max(floor.x + 2, x);
      const w = Math.min(floor.x + floor.w - 2, x + 36) - left;
      const tone = (row + Math.floor((x - floor.x) / 36)) % 2 === 0 ? P.floorB : P.floorC;
      px(left, y, Math.max(0, w - 1), h - 1, tone);
    }
  }
}

function paintPlant(px: Px, x: number, y: number): void {
  px(x, y + 6, 8, 5, 'rgb(154, 91, 50)');
  px(x - 1, y + 1, 10, 5, 'rgb(34, 197, 94)');
  px(x + 1, y - 2, 6, 3, 'rgb(22, 163, 74)');
}

function paintPortraitSky(px: Px, scene: OfficeScene, P: OfficePalette, season: ResolvedSeason): void {
  const { worldW: W, worldH: H, grave } = scene;
  const parse = (c: string) => c.match(/\d+/g)!.map(Number) as [number, number, number];
  const top = parse(P.skyTop);
  const bot = parse(P.skyBot);
  const mix = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  for (let y = 0; y < H; y += 4) {
    const t = y / H;
    px(0, y, W, 4, `rgb(${mix(top[0], bot[0], t)}, ${mix(top[1], bot[1], t)}, ${mix(top[2], bot[2], t)})`);
  }
  if (P.skyType === 'night') {
    px(W - 34, 8, 15, 15, season === 'halloween' ? 'rgb(255, 159, 28)' : 'rgb(255, 244, 194)');
    if (season !== 'halloween') px(W - 28, 8, 8, 9, P.skyTop);
    for (let i = 0; i < 26; i += 1) {
      const sx = (i * 37 + 9) % W;
      const sy = (i * 17 + 4) % 44;
      if (i % 3 !== 0) px(sx, sy, 1, 1, 'rgb(253, 230, 138)');
    }
    px(grave.x + 28, grave.y + 7, 1, 1, 'rgb(253, 230, 138)');
    px(grave.x + 68, grave.y + 11, 1, 1, 'rgb(253, 230, 138)');
    px(grave.x + 98, grave.y + 6, 1, 1, 'rgb(253, 230, 138)');
  } else {
    px(
      W - 36,
      P.skyType === 'sunset' ? 16 : 8,
      15,
      15,
      season === 'newyear' ? 'rgb(255, 89, 56)' : P.skyType === 'sunset' ? 'rgb(255, 174, 82)' : 'rgb(255, 240, 138)',
    );
    const cloud = P.skyType === 'sunset' ? 'rgba(255, 205, 165, 0.52)' : 'rgba(255, 255, 255, 0.76)';
    px(18, 11, 24, 5, cloud);
    px(23, 8, 13, 3, cloud);
    px(W - 92, 16, 20, 4, cloud);
    px(W - 88, 13, 10, 3, cloud);
  }
  if (season !== 'hangul' && season !== 'liberation') {
    const cityBlds: ReadonlyArray<readonly [number, number, number, number]> = [
      [grave.x + 12, grave.y + 8, 22, 36],
      [grave.x + 40, grave.y + 3, 26, 42],
      [grave.x + 72, grave.y + 10, 24, 34],
      [grave.x + 100, grave.y + 6, 20, 38],
    ];
    for (const [bx, by, bw, bh] of cityBlds) {
      px(bx, by, bw, bh, P.city);
      for (let wy = by + 5; wy < by + bh - 8; wy += 8) {
        for (let wx = bx + 4; wx < bx + bw - 5; wx += 7) {
          if ((wx + wy) % 3 !== 0) px(wx, wy, 3, 3, P.cityLit);
        }
      }
    }
  }
  const ground = (season === 'winter' || season === 'christmas')
    ? (P.skyType === 'night' ? 'rgb(140, 168, 199)' : 'rgb(228, 242, 255)')
    : season === 'autumn' ? 'rgb(158, 93, 46)'
    : season === 'halloween' ? 'rgb(44, 30, 58)'
    : P.grass;
  px(0, H - 14, W, 14, ground);
  px(0, H - 14, W, 2, 'rgba(0, 0, 0, 0.18)');
}

function paintWinStrip(px: Px, x: number, y: number, w: number, wh: number, step: number, P: OfficePalette): void {
  px(x, y, w, wh, P.wallTop);
  px(x, y + wh, w, 1, 'rgba(0, 0, 0, 0.15)');
  const winSky = P.skyType === 'day' ? 'rgb(154, 213, 255)' : P.skyType === 'sunset' ? 'rgb(238, 145, 89)' : 'rgb(28, 43, 72)';
  for (let wx = x + 10; wx + 22 < x + w - 8; wx += step) {
    px(wx - 1, y + 3, 24, wh - 5, P.winFrame);
    px(wx, y + 4, 22, wh - 7, winSky);
    px(wx + 2, y + 5, 4, Math.max(1, wh - 9), 'rgba(255, 255, 255, 0.22)');
  }
}

/** 정적 오피스 월드 레이어(하늘·건물·방·창문·책상·보건실·묘지·계절 정적 소품)만 그린다. */
export function paintOfficeStaticWorld(ctx: CanvasRenderingContext2D, args: Omit<PaintOfficeWorldArgs, 'tick'>): void {
  const { scene, timeOfDay, season } = args;
  const { worldW, worldH } = scene;
  ctx.imageSmoothingEnabled = false;
  const P = getPalette(timeOfDay);
  const px: Px = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };

  if (scene.layoutKind === 'portrait') {
    paintPortraitSky(px, scene, P, season);
    // L형 사옥 외벽: 상·중 타워(building) + 하좌 보건실 윙(10, 318, 124, 92)
    const bt = scene.building;
    const bc: Rect = { x: 10, y: 318, w: 124, h: 92 };
    px(bt.x - 3, bt.y - 2, bt.w + 6, bt.h + 4, P.facadeDark);
    px(bc.x - 3, bc.y - 2, bc.w + 6, bc.h + 4, P.facadeDark);
    px(bt.x - 2, bt.y - 1, bt.w + 4, bt.h + 2, P.facade);
    px(bc.x - 2, bc.y - 1, bc.w + 4, bc.h + 2, P.facade);
    px(bt.x - 2, bt.y - 3, bt.w + 4, 3, P.facadeTrim);
    px(bc.x + bc.w + 2, bt.y + bt.h, bt.x + bt.w - (bc.x + bc.w) + 1, 2, P.facadeTrim);

    // 1) 상단 풀와이드 지휘 브리지 + 우측 벽면 통합 컨펌보드
    paintRoom(px, scene.warRoom, P.rugTrim, P.rugA);
    paintWinStrip(px, scene.warRoom.x + 2, scene.warRoom.y + 2, 162, 14, 36, P);
    px(scene.warRoom.x + 8, scene.warRoom.y + 24, 14, 24, P.deskFront);
    px(scene.warRoom.x + 9, scene.warRoom.y + 25, 12, 18, P.deskTop);
    paintPlant(px, scene.warRoom.x + 10, scene.warRoom.y + scene.warRoom.h - 16);
    px(scene.confirmBoard.x - 3, scene.warRoom.y + 2, scene.confirmBoard.w + 5, scene.warRoom.h - 4, P.boardBorder);
    px(scene.confirmBoard.x - 1, scene.warRoom.y + 4, scene.confirmBoard.w + 1, scene.warRoom.h - 8, P.boardFloor);
    paintConfirmChalkboard(px, scene.confirmBoard);

    // 2) 중앙 실무 부서 사무실(중앙 복도 + 좌/우 원목 플랭크 스튜디오)
    paintRoom(px, scene.office, P.floorLine, P.floorA);
    paintWinStrip(px, scene.office.x + 2, scene.office.y + 2, scene.office.w - 4, 14, 38, P);
    paintFloorPlanks(px, scene.office, scene.office.y + 17, P);
    const corridor: Rect = { x: 120, y: 138, w: 32, h: 178 };
    px(scene.office.x + 8, scene.office.y + 24, 98, scene.office.h - 32, 'rgba(240, 184, 91, 0.09)');
    px(corridor.x + corridor.w + 6, scene.office.y + 24, 98, scene.office.h - 32, 'rgba(240, 184, 91, 0.09)');
    px(corridor.x, corridor.y, corridor.w, corridor.h, P.corridor);
    px(corridor.x, corridor.y, 1, corridor.h, P.corridorTrim);
    px(corridor.x + corridor.w - 1, corridor.y, 1, corridor.h, P.corridorTrim);
    for (let cy = corridor.y + 12; cy < corridor.y + corridor.h - 18; cy += 14) {
      px(corridor.x + 15, cy, 2, 6, 'rgba(255, 255, 255, 0.14)');
    }
    const officeDesksCount = scene.desks.filter((d) => d.y >= scene.office.y && d.y < scene.office.y + scene.office.h).length;
    if (officeDesksCount <= 8) {
      px(corridor.x + 10, corridor.y + 4, 12, 16, 'rgb(71, 85, 105)');
      px(corridor.x + 12, corridor.y + 6, 8, 4, 'rgb(148, 163, 184)');
      px(corridor.x + 13, corridor.y + 12, 6, 5, 'rgb(30, 41, 59)');
      paintPlant(px, corridor.x + 12, corridor.y + corridor.h - 16);
    }

    // 3) 하좌 보건실 + 하우 야외 묘지 + 책상·모니터
    paintRoom(px, scene.clinic, 'rgb(71, 145, 135)', P.clinicFloor);
    paintClinicAndGrave(px, scene, P, season, timeOfDay);
    paintDesks(px, scene, P);

    drawSeason(px, season, scene, timeOfDay);
    return;
  }

  paintSky(px, P, season, worldW, worldH);

  const b = scene.building;
  px(b.x - 3, b.y - 2, b.w + 6, b.h + 4, P.facadeDark);
  px(b.x - 2, b.y - 1, b.w + 4, b.h + 2, P.facade);
  px(b.x - 2, b.y - 3, b.w + 4, 3, P.facadeTrim);

  if (scene.layoutKind === 'atelier') {
    // B안 단층 와이드 아틀리에 (DEC-499)
    const inner = { x: b.x + 2, y: b.y + 2, w: b.w - 4, h: b.h - 4 };
    px(inner.x, inner.y, inner.w, inner.h, P.floorA);
    // 상단 파노라마 와이드 창문 (우상단 컨펌 보드 왼쪽까지)
    px(inner.x, inner.y, inner.w, 24, P.wallTop);
    px(inner.x, inner.y + 24, inner.w, 1, 'rgba(0, 0, 0, 0.14)');
    const winSky = P.skyType === 'day' ? 'rgb(154, 213, 255)' : P.skyType === 'sunset' ? 'rgb(238, 145, 89)' : 'rgb(28, 43, 72)';
    for (let wx = inner.x + 12; wx + 32 < scene.confirmBoard.x - 4; wx += 46) {
      px(wx - 1, inner.y + 3, 34, 18, P.winFrame);
      px(wx, inner.y + 4, 32, 16, winSky);
      px(wx + 2, inner.y + 5, 5, 14, 'rgba(255, 255, 255, 0.22)');
    }

    // 좌측 지휘실 존
    paintRoom(px, scene.warRoom, P.rugTrim, P.rugA);
    px(scene.warRoom.x + scene.warRoom.w, scene.warRoom.y + 2, 2, scene.warRoom.h - 4, P.facade);
    paintPlant(px, scene.warRoom.x + 8, scene.warRoom.y + scene.warRoom.h - 18);

    // 중앙 1~4인 협업 아틀리에 스튜디오
    paintFloorPlanks(px, scene.office, scene.office.y + 2, P);
    // 스튜디오 러그 포인트(인라인 style/원형 대신 픽셀 직사각형 조합)
    px(scene.office.x + 10, scene.office.y + 20, scene.office.w - 20, scene.office.h - 32, 'rgba(240, 184, 91, 0.11)');
    px(scene.office.x + 12, scene.office.y + 18, scene.office.w - 24, 2, 'rgba(240, 184, 91, 0.11)');
    px(scene.office.x + 12, scene.office.y + scene.office.h - 12, scene.office.w - 24, 2, 'rgba(240, 184, 91, 0.11)');
    // 소품: 좌하단 커피 머신 · 우하단 화분
    px(scene.office.x + 4, scene.office.y + scene.office.h - 22, 12, 18, 'rgb(71, 85, 105)');
    px(scene.office.x + 6, scene.office.y + scene.office.h - 20, 8, 4, 'rgb(148, 163, 184)');
    px(scene.office.x + 7, scene.office.y + scene.office.h - 13, 6, 5, 'rgb(30, 41, 59)');
    paintPlant(px, scene.office.x + scene.office.w - 13, scene.office.y + scene.office.h - 16);

    // 우상단 벽걸이 컨펌 보드 & 우하단 보건 코너
    paintRoom(px, scene.clinic, 'rgb(71, 145, 135)', P.clinicFloor);
    paintClinicAndGrave(px, scene, P, season, timeOfDay);
    paintConfirmChalkboard(px, scene.confirmBoard);
    paintDesks(px, scene, P);
  } else {
    // C3 3층 클로즈업 사옥 (Body 5명 이상 불변 보존)
    paintRoom(px, scene.warRoom, P.rugTrim, P.rugA);
    paintRoom(px, scene.confirmBoard, P.boardBorder, P.boardFloor);
    paintRoom(px, scene.clinic, 'rgb(71, 145, 135)', P.clinicFloor);
    paintRoom(px, scene.office2F, P.floorLine, P.floorA);
    paintRoom(px, scene.office1F, P.floorLine, P.floorB);
    paintWindows(px, scene.warRoom, P);
    paintWindows(px, scene.confirmBoard, P);
    paintWindows(px, scene.clinic, P);
    paintWindows(px, scene.office2F, P);
    paintWindows(px, scene.office1F, P);

    for (const floor of [scene.office2F, scene.office1F]) {
      paintFloorPlanks(px, floor, floor.y + 18, P);
    }

    paintClinicAndGrave(px, scene, P, season, timeOfDay);
    paintConfirmChalkboard(px, scene.confirmBoard);
    paintDesks(px, scene, P);
  }

  drawSeason(px, season, scene, timeOfDay);
}

/** 틱에 따라 변하는 계절 파티클 레이어만 덧그린다. */
export function paintOfficeParticles(ctx: CanvasRenderingContext2D, args: PaintOfficeWorldArgs): void {
  const { scene, season, tick = 0 } = args;
  ctx.imageSmoothingEnabled = false;
  const px: Px = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  drawSeasonParticles(px, season, tick, scene.worldW, scene.worldH);
}

/** 테스트·캔버스가 공유하는 C3 / 아틀리에 / 세로 B안 월드 페인터. */
export function paintOfficeWorld(ctx: CanvasRenderingContext2D, args: PaintOfficeWorldArgs): void {
  paintOfficeStaticWorld(ctx, args);
  paintOfficeParticles(ctx, args);
}

function serializeRect(r: Rect): string {
  return `${r.x},${r.y},${r.w},${r.h}`;
}

export function buildOfficeStaticCacheKey(
  scene: OfficeScene,
  timeOfDay: TimeOfDay,
  theme: string,
  season: ResolvedSeason,
): string {
  const bays = scene.clinicBays
    .map((b) => `${serializeRect(b.bay)}:${b.curtain ? serializeRect(b.curtain) : ''}:${serializeRect(b.bed)}:${b.bot.size}:${b.bot.scale}`)
    .join('|');
  const desks = scene.desks
    .map((d) => `${d.x},${d.y},${d.w},${d.h},${d.working ? 1 : 0},${d.active ? 1 : 0}`)
    .join('|');
  return [
    timeOfDay,
    theme,
    season,
    scene.layoutKind,
    scene.worldW,
    scene.worldH,
    serializeRect(scene.viewport),
    serializeRect(scene.building),
    serializeRect(scene.warRoom),
    serializeRect(scene.confirmBoard),
    serializeRect(scene.clinic),
    serializeRect(scene.office),
    serializeRect(scene.office2F),
    serializeRect(scene.office1F),
    serializeRect(scene.grave),
    bays,
    desks,
  ].join(';');
}

function createOffscreenCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const off = document.createElement('canvas');
  if (!off || typeof off.getContext !== 'function') return null;
  off.width = w;
  off.height = h;
  return off;
}

export function OfficeCanvas({ scene, timeOfDay, theme, season, animated = false }: Props) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const [tick, setTick] = useState(0);
  const { viewport } = scene;
  const staticKey = buildOfficeStaticCacheKey(scene, timeOfDay, theme, season);

  useEffect(() => {
    if (!animated) {
      setTick(0);
      return;
    }
    const id = window.setInterval(() => setTick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [animated]);

  // 정적 월드(배경·건물·책상·보건실·묘지)는 viewport·theme·season·zones·desks가 바뀔 때만 오프스크린에 1회 캐시한다.
  useEffect(() => {
    if (offscreenRef.current?.key === staticKey) return;
    const off = offscreenRef.current?.canvas ?? createOffscreenCanvas(viewport.w, viewport.h);
    if (!off) {
      offscreenRef.current = null;
      return;
    }
    if (off.width !== viewport.w) off.width = viewport.w;
    if (off.height !== viewport.h) off.height = viewport.h;
    const offCtx = off.getContext('2d');
    if (!offCtx) {
      offscreenRef.current = null;
      return;
    }
    offCtx.clearRect(0, 0, viewport.w, viewport.h);
    offCtx.save();
    offCtx.translate(-viewport.x, -viewport.y);
    paintOfficeStaticWorld(offCtx, { scene, timeOfDay, season });
    offCtx.restore();
    offscreenRef.current = { key: staticKey, canvas: off };
  }, [staticKey, scene, timeOfDay, season, viewport.x, viewport.y, viewport.w, viewport.h]);

  // 500ms 파티클 틱에서는 canvas.width/height 재할당 없이 clearRect + drawImage(offscreen) + 파티클만 실행한다.
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    if (canvas.width !== viewport.w) canvas.width = viewport.w;
    if (canvas.height !== viewport.h) canvas.height = viewport.h;
    ctx.clearRect(0, 0, viewport.w, viewport.h);
    const cached = offscreenRef.current;
    if (cached && cached.key === staticKey && typeof ctx.drawImage === 'function') {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cached.canvas, 0, 0);
      ctx.save();
      ctx.translate(-viewport.x, -viewport.y);
      paintOfficeParticles(ctx, { scene, timeOfDay, season, tick: animated ? tick : 0 });
      ctx.restore();
      return;
    }
    // 오프스크린 미지원 환경 폴백 보존
    ctx.save();
    ctx.translate(-viewport.x, -viewport.y);
    paintOfficeWorld(ctx, { scene, timeOfDay, season, tick: animated ? tick : 0 });
    ctx.restore();
  }, [staticKey, scene, timeOfDay, season, viewport.x, viewport.y, viewport.w, viewport.h, tick, animated]);

  return <canvas ref={ref} className="office-canvas" width={viewport.w} height={viewport.h} aria-hidden />;
}
