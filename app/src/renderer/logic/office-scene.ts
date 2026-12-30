/**
 * 2D 픽셀 오피스 C3 3층 부티크 IT 사옥 좌표계(DEC-39 · DEC-43 · DEC-45 · DEC-470):
 * OfficeCanvas(배경 픽셀 아트)와 OfficeView(인터랙티브 SVG 봇 레이어)가 같은 좌표를 공유한다.
 * 2F·1F에 Body 최대 6+6=12명을 겹침 없이 배치하고, 방전 봇은 우측 야외 묘지, 피곤/고열은 3F 보건실, Head는 3F 지휘실에 둔다.
 * 인라인 style 없이 SVG transform/좌표 속성만 쓰므로 CSP(style-src-attr 'none')를 지킨다.
 */

import type { OfficeLayoutTier, OfficeZone } from './office';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DeskSpot extends Rect {
  /** 이 책상에 배정된 봇 키(없으면 빈 예비 좌석). */
  readonly botKey: string | null;
  readonly working: boolean;
  readonly active: boolean;
}

export interface BotPlacement {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly scale: number;
  /** 이름표·배지의 최대 너비(이웃과 겹치지 않는 폭). */
  readonly plateMaxW: number;
  readonly zone: OfficeZone;
}

export type OfficeLayoutKind = 'atelier' | 'c3' | 'portrait';

export type OfficeOrientation = 'landscape' | 'portrait';

export interface OfficeScene {
  /** DEC-499: Body 1~4명(0명 포함)은 단층 와이드 아틀리에('atelier'), 5명 이상은 C3 3층 사옥('c3'). */
  readonly layoutKind: OfficeLayoutKind;
  readonly worldW: number;
  readonly worldH: number;
  /** DEC-498: 캔버스와 SVG 오버레이가 공유하는 사옥·묘지 클로즈업 뷰포트(0px 정합). */
  readonly viewport: Rect;
  readonly building: Rect;
  readonly rooftop: Rect;
  readonly warRoom: Rect;
  readonly confirmBoard: Rect;
  readonly office: Rect;
  readonly office2F: Rect;
  readonly office1F: Rect;
  readonly clinic: Rect;
  readonly clinicBays: readonly ClinicBay[];
  readonly grave: Rect;
  readonly seasonStrip: Rect;
  readonly desks: readonly DeskSpot[];
  readonly placements: Readonly<Record<string, BotPlacement>>;
}

export interface SceneBotInput {
  readonly key: string;
  readonly zone: OfficeZone;
  /** 봇이 치료 중에도 원래 책상 자리를 확보한다. */
  readonly deskZone?: 'war-room' | 'island';
  readonly working: boolean;
  readonly active: boolean;
}

export const WORLD = { w: 424, h: 265 } as const;

/** DEC-644(Q-442: 2안): 태블릿 세로 전용 B안(풀와이드 지휘 브리지 + 2열 스튜디오) 272×424 월드·뷰포트. */
export const PORTRAIT_WORLD = { w: 272, h: 424 } as const;
export const PORTRAIT_VIEWPORT: Rect = { x: 0, y: 0, w: 272, h: 424 };

/**
 * 컨테이너 크기(width, height)로 2D 오피스 방향을 판정한다(히스테리시스 적용).
 * - 유효하지 않은 치수(<= 0 또는 비유한)는 `current ?? 'landscape'` 폴백.
 * - 초기 판정(`current` 없음): `aspect < 0.95`면 `'portrait'`.
 * - `'landscape'` 유지 중: `aspect < 0.92`에서 `'portrait'` 진입.
 * - `'portrait'` 유지 중: `aspect > 1.02`에서 `'landscape'` 복귀.
 */
export function resolveOfficeOrientation(
  width: number,
  height: number,
  current?: OfficeOrientation,
): OfficeOrientation {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return current ?? 'landscape';
  }
  const aspect = width / height;
  if (current === 'landscape') return aspect < 0.92 ? 'portrait' : 'landscape';
  if (current === 'portrait') return aspect > 1.02 ? 'landscape' : 'portrait';
  return aspect < 0.95 ? 'portrait' : 'landscape';
}

/**
 * DEC-498(Q-321: 2안): 424×265 논리 월드와 33종 시즌 좌표를 보존하면서 외곽 하늘·하단 여백을 절제한 클로즈업 뷰포트(17:10).
 * 좌우 사옥 외벽(11)~야외 묘지 울타리(415)와 상단 해/달·태극기·크리스마스 트리 별·루프탑 간판(10~43)~하단 외벽(249)을 98%+ 채운다.
 */
export const OFFICE_VIEWPORT: Rect = { x: 9, y: 10, w: 408, h: 240 };

/** 책상 봇 · 치료/휴식 중인 봇 · 하위 세션 미니봇의 기본 크기. */
export const BOT_SIZE = { desk: 20, rest: 18, mini: 11 } as const;

/** C3 사옥 외벽(정본 office-c3-master-draft.html). */
export const C3_BUILDING: Rect = { x: 14, y: 46, w: 310, h: 201 };

/** B안 단층 와이드 아틀리에 외벽(정본 office-v18-final-preview.html · DEC-499). */
export const ATELIER_BUILDING: Rect = { x: 14, y: 58, w: 310, h: 186 };

/** 태블릿 세로 B안 풀와이드 지휘 브리지 사옥 외벽(정본 tablet-portrait-office-draft.html · DEC-644). */
export const PORTRAIT_BUILDING: Rect = { x: 10, y: 40, w: 252, h: 280 };

const ROOMS = {
  warRoom: { x: 16, y: 48, w: 102, h: 64 },
  confirmBoard: { x: 120, y: 48, w: 102, h: 64 },
  clinic: { x: 224, y: 48, w: 98, h: 64 },
  office2F: { x: 16, y: 114, w: 306, h: 65 },
  office1F: { x: 16, y: 181, w: 306, h: 64 },
  grave: { x: 328, y: 138, w: 86, h: 109 },
} as const;

const ATELIER_ROOMS = {
  floor: { x: 16, y: 60, w: 306, h: 182 },
  warRoom: { x: 16, y: 84, w: 92, h: 158 },
  office: { x: 110, y: 84, w: 128, h: 158 },
  office2F: { x: 110, y: 84, w: 0, h: 0 },
  confirmBoard: { x: 242, y: 64, w: 76, h: 56 },
  clinic: { x: 240, y: 126, w: 82, h: 116 },
  grave: { x: 328, y: 118, w: 86, h: 126 },
} as const;

const PORTRAIT_ROOMS = {
  warRoom: { x: 12, y: 40, w: 248, h: 78 },
  confirmBoard: { x: 178, y: 44, w: 80, h: 70 },
  office: { x: 12, y: 120, w: 248, h: 198 },
  office2F: { x: 12, y: 120, w: 0, h: 0 },
  clinic: { x: 12, y: 320, w: 120, h: 90 },
  grave: { x: 136, y: 320, w: 124, h: 90 },
} as const;

const OFFICE_UNION: Rect = { x: 16, y: 114, w: 306, h: 131 };
const ROOFTOP: Rect = { x: 14, y: 30, w: 310, h: 16 };
const ATELIER_ROOFTOP: Rect = { x: 14, y: 42, w: 310, h: 16 };
const PORTRAIT_ROOFTOP: Rect = { x: 10, y: 24, w: 252, h: 16 };

/** 파노라마 창문의 왼쪽 x 좌표(창 46px, 92px 간격). */
export function windowXs(worldW: number): number[] {
  const out: number[] = [];
  for (let x = 86; x < worldW - 102; x += 92) out.push(x);
  return out;
}

/** Head와 Body 책상의 모니터(24×10). */
export function monitorRect(desk: Rect): Rect {
  return { x: desk.x + Math.floor(desk.w / 2) - 12, y: desk.y + 9, w: 24, h: 10 };
}

export function workingMonitorDesks(desks: readonly DeskSpot[]): DeskSpot[] {
  return desks.filter((desk) => desk.working && desk.botKey !== null);
}

export function monitorFxClasses(botKey: string, animated: boolean): string {
  let hash = 0;
  for (const character of botKey) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return `fx-phase-${hash % 8} ${animated ? 'is-animated' : 'is-paused'}`;
}

/** 스탠딩 컨펌 보드(원목 이젤 + 녹색 칠판)의 칠판면 프레임. C3·아틀리에·세로 B안 벽면 보드에 맞춰 방 안에 머문다. */
export function confirmBoardRect(board: Rect): Rect {
  if (board.w <= 84 && board.h >= 68) {
    return { x: board.x + 5, y: board.y + 12, w: board.w - 10, h: Math.max(12, board.h - 18) };
  }
  return { x: board.x + 8, y: board.y + 16, w: board.w - 16, h: Math.max(12, board.h - 22) };
}

export interface ClinicBay {
  readonly bay: Rect;
  readonly rail: Rect;
  readonly curtain: Rect | null;
  readonly bed: Rect;
  readonly bot: Pick<BotPlacement, 'x' | 'y' | 'size' | 'scale' | 'plateMaxW'>;
}

/** 태그 아래에 두 칸 이상을 배치하고, 각 칸의 커튼·침대·봇 좌표를 함께 계산한다. */
export function clinicCubicles(clinic: Rect, botCount: number): ClinicBay[] {
  const count = Math.max(2, botCount);
  const inner = { x: clinic.x + 4, y: clinic.y + 16, w: clinic.w - 8, h: clinic.h - 20 };
  let columns = 2;
  let bestFit = 0;
  for (let cols = 2; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const fit = Math.min(inner.w / cols / 46, inner.h / rows / 48);
    if (fit > bestFit) {
      columns = cols;
      bestFit = fit;
    }
  }
  const rows = Math.ceil(count / columns);
  const size = BOT_SIZE.rest;

  return Array.from({ length: count }, (_, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = inner.x + Math.floor(col * inner.w / columns);
    const y = inner.y + Math.floor(row * inner.h / rows);
    const w = inner.x + Math.floor((col + 1) * inner.w / columns) - x;
    const h = inner.y + Math.floor((row + 1) * inner.h / rows) - y;
    const rail = { x: x + 1, y: y + 2, w: w - 2, h: 2 };
    const curtainW = Math.min(6, Math.max(3, Math.floor(w / 7)));
    const curtain = col < columns - 1 && i + 1 < count
      ? { x: x + w - curtainW - 1, y: rail.y + 4, w: curtainW, h: h - 10 }
      : null;
    const scale = Math.min(1, (w - 2 * (curtainW + 1)) / 36, (h - 10) / 53);
    const bot = {
      x: x + (w - size * scale) / 2,
      y: y + 6 + (h - 10 - 53 * scale) / 2 + 13 * scale,
      size,
      scale,
      plateMaxW: Math.min(48, (w - 2 * (curtainW + 1)) / scale),
    };
    // PixelBot의 보건실 침대(16×16 중 1,11부터 14×3)와 캔버스의 침대 위치를 맞춘다.
    const unit = size * scale / 16;
    const bed = { x: bot.x + unit, y: bot.y + 11 * unit, w: 14 * unit, h: 3 * unit };
    return { bay: { x, y, w, h }, rail, curtain, bed, bot };
  });
}

export function zoneLabelRects(scene: Pick<OfficeScene, 'warRoom' | 'confirmBoard' | 'office2F' | 'office1F' | 'clinic' | 'grave'>): Record<'warRoom' | 'confirmBoard' | 'office2F' | 'office1F' | 'clinic' | 'grave', Rect> {
  const tag = (rect: Rect, w: number): Rect =>
    rect.w === 0 || rect.h === 0 ? { x: rect.x, y: rect.y, w: 0, h: 0 } : { x: rect.x + 2, y: rect.y + 2, w, h: 7.5 };
  return {
    warRoom: tag(scene.warRoom, 32),
    confirmBoard: tag(scene.confirmBoard, 48),
    office2F: tag(scene.office2F, 40),
    office1F: tag(scene.office1F, 40),
    clinic: tag(scene.clinic, 32),
    grave: tag(scene.grave, 32),
  };
}

function addDesk(desks: DeskSpot[], placements: Record<string, BotPlacement>, rect: Rect, bot: SceneBotInput | undefined, scale: number): void {
  desks.push({ ...rect, botKey: bot?.key ?? null, working: bot?.working ?? false, active: bot?.active ?? false });
  if (!bot) return;
  const size = BOT_SIZE.desk;
  placements[bot.key] = {
    key: bot.key,
    zone: bot.zone,
    x: rect.x + (rect.w - size * scale) / 2,
    y: rect.y + 21,
    size,
    scale,
    plateMaxW: rect.w / scale,
  };
}

function placeFloorDesks(
  desks: DeskSpot[],
  placements: Record<string, BotPlacement>,
  area: Rect,
  bots: readonly SceneBotInput[],
  slotCount: number,
): void {
  const total = Math.max(0, slotCount);
  if (total === 0) return;
  const columns = Math.min(6, total);
  const rows = Math.ceil(total / columns);
  const tagH = 10;
  const innerY = area.y + tagH;
  const innerH = area.h - tagH - 1;
  const padX = 6;
  const usableW = area.w - padX * 2;
  const cellW = usableW / columns;
  const cellH = Math.floor(innerH / rows);
  const deskW = Math.min(42, Math.max(18, Math.floor(cellW) - 4));
  // 스택 높이 13+55s 가 칸 높이에 들어가도록 계산(말풍선 13px 비스케일 포함 · DEC-498 클로즈업 0.70 배율).
  const scale = Math.min(0.7, deskW / 46, Math.max(0.2, (cellH - 13.5) / 55));
  const stackTopFromDesk = 21 - 13 - 13 * scale;
  const maxDeskY = area.y + area.h - 21 - 42 * scale;
  for (let i = 0; i < total; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = Math.round(area.x + padX + (col + 0.5) * cellW - deskW / 2);
    const y = Math.min(maxDeskY, Math.ceil(innerY - stackTopFromDesk + row * cellH));
    const bot = bots[i];
    addDesk(desks, placements, { x, y, w: deskW, h: 36 }, bot?.zone === 'island' ? bot : undefined, scale);
  }
}

function placeGraveSeats(placements: Record<string, BotPlacement>, bots: readonly SceneBotInput[], area: Rect): void {
  const count = bots.length;
  if (count === 0) return;
  let columns = 1;
  let scale = 0;
  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    const fit = Math.min(1, area.w / cols / 56, area.h / rows / 57);
    if (fit > scale) {
      columns = cols;
      scale = fit;
    }
  }

  const cellW = area.w / columns;
  const cellH = area.h / Math.ceil(count / columns);
  const size = BOT_SIZE.rest;
  bots.forEach((bot, i) => {
    placements[bot.key] = {
      key: bot.key,
      zone: bot.zone,
      x: area.x + (i % columns + .5) * cellW - size * scale / 2,
      y: area.y + Math.floor(i / columns) * cellH + (cellH - 57 * scale) / 2 + 14 * scale,
      size,
      scale,
      plateMaxW: Math.min(62, (cellW - 2) / scale),
    };
  });
}

function computeAtelierScene(
  _tier: OfficeLayoutTier,
  bots: readonly SceneBotInput[],
  heads: readonly SceneBotInput[],
  islandBots: readonly SceneBotInput[],
): OfficeScene {
  const { warRoom, office, office2F, confirmBoard, clinic, grave } = ATELIER_ROOMS;
  const desks: DeskSpot[] = [];
  const placements: Record<string, BotPlacement> = {};

  // 좌측 지휘실(Head 1~2인: 대행 복귀 대기 시 세로 2석 지원, 큰 배율 유지).
  const headSlots = Math.max(1, heads.length);
  if (headSlots === 1) {
    const deskW = 56;
    const scale = 0.96;
    const x = warRoom.x + Math.floor((warRoom.w - deskW) / 2);
    const bot = heads[0];
    addDesk(desks, placements, { x, y: 114, w: deskW, h: 36 }, bot?.zone === 'war-room' ? bot : undefined, scale);
  } else {
    const deskW = 52;
    const scale = 0.9;
    const rowStep = Math.floor((warRoom.h - 24) / headSlots);
    const x = warRoom.x + Math.floor((warRoom.w - deskW) / 2);
    for (let i = 0; i < headSlots; i += 1) {
      const bot = heads[i];
      const y = warRoom.y + 22 + i * rowStep;
      addDesk(desks, placements, { x, y, w: deskW, h: 36 }, bot?.zone === 'war-room' ? bot : undefined, scale);
    }
  }

  // 중앙 단층 아틀리에 협업 데스크(Body 0~4명 균형 배치 · 겹침 0px · 0.90~1.05 대형 배율).
  const filled = islandBots.length;
  const slots: ReadonlyArray<{ readonly cx: number; readonly y: number; readonly w: number; readonly scale: number }> =
    filled <= 0
      ? [
          { cx: 145, y: 118, w: 48, scale: 0.96 },
          { cx: 203, y: 118, w: 48, scale: 0.96 },
        ]
      : filled === 1
        ? [{ cx: 174, y: 114, w: 54, scale: 1.05 }]
        : filled === 2
          ? [
              { cx: 145, y: 118, w: 48, scale: 0.96 },
              { cx: 203, y: 118, w: 48, scale: 0.96 },
            ]
          : filled === 3
            ? [
                { cx: 145, y: 112, w: 46, scale: 0.9 },
                { cx: 203, y: 112, w: 46, scale: 0.9 },
                { cx: 174, y: 180, w: 46, scale: 0.9 },
              ]
            : [
                { cx: 145, y: 112, w: 46, scale: 0.9 },
                { cx: 203, y: 112, w: 46, scale: 0.9 },
                { cx: 145, y: 180, w: 46, scale: 0.9 },
                { cx: 203, y: 180, w: 46, scale: 0.9 },
              ];

  slots.forEach((slot, i) => {
    const bot = islandBots[i];
    const x = Math.round(slot.cx - slot.w / 2);
    addDesk(desks, placements, { x, y: slot.y, w: slot.w, h: 36 }, bot?.zone === 'island' ? bot : undefined, slot.scale);
  });

  const clinicBots = bots.filter((b) => b.zone === 'clinic');
  const clinicBays = clinicCubicles(clinic, clinicBots.length);
  clinicBots.forEach((bot, i) => {
    placements[bot.key] = { ...clinicBays[i]!.bot, key: bot.key, zone: bot.zone };
  });
  placeGraveSeats(placements, bots.filter((b) => b.zone === 'grave'), { x: grave.x + 4, y: grave.y + 16, w: grave.w - 8, h: grave.h - 22 });

  return {
    layoutKind: 'atelier',
    worldW: WORLD.w,
    worldH: WORLD.h,
    viewport: OFFICE_VIEWPORT,
    building: ATELIER_BUILDING,
    rooftop: ATELIER_ROOFTOP,
    warRoom,
    confirmBoard,
    office,
    office2F,
    office1F: office,
    clinic,
    clinicBays,
    grave,
    seasonStrip: ATELIER_ROOFTOP,
    desks,
    placements,
  };
}

function computePortraitScene(
  _tier: OfficeLayoutTier,
  bots: readonly SceneBotInput[],
  heads: readonly SceneBotInput[],
  islandBots: readonly SceneBotInput[],
): OfficeScene {
  const { warRoom, confirmBoard, office, office2F, clinic, grave } = PORTRAIT_ROOMS;
  const desks: DeskSpot[] = [];
  const placements: Record<string, BotPlacement> = {};

  // 상단 풀와이드 지휘 브리지(좌측 지휘 영역 x: 16..172) — Head 1명 정본 (64, 57, 62, 36), 2명 이상 겹침 없이 분할 배치.
  const headSlots = Math.max(1, heads.length);
  if (headSlots === 1) {
    const bot = heads[0];
    addDesk(desks, placements, { x: 64, y: 57, w: 62, h: 36 }, bot?.zone === 'war-room' ? bot : undefined, 0.84);
  } else {
    const zoneLeft = 16;
    const zoneW = 156;
    const cellW = zoneW / headSlots;
    const deskW = Math.min(58, Math.max(24, Math.floor(cellW) - 8));
    const scale = Math.min(0.78, deskW / 46);
    for (let i = 0; i < headSlots; i += 1) {
      const bot = heads[i];
      const x = Math.round(zoneLeft + (i + 0.5) * cellW - deskW / 2);
      addDesk(desks, placements, { x, y: 58, w: deskW, h: 36 }, bot?.zone === 'war-room' ? bot : undefined, scale);
    }
  }

  // 중앙 2열 스튜디오 사무실(중앙 복도 x: 120..152 유지) — Body 0~6명(6석), 7~8명(8석), 9명 이상 다행 안전 그리드.
  const filled = islandBots.length;
  if (filled <= 6) {
    const colXs = [37, 177] as const;
    const rowYs = [146, 204, 262] as const;
    for (let i = 0; i < 6; i += 1) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const bot = islandBots[i];
      addDesk(desks, placements, { x: colXs[col]!, y: rowYs[row]!, w: 58, h: 36 }, bot?.zone === 'island' ? bot : undefined, 0.76);
    }
  } else if (filled <= 8) {
    const colXs = [37, 177] as const;
    const rowYs = [141, 184, 227, 270] as const;
    for (let i = 0; i < 8; i += 1) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const bot = islandBots[i];
      addDesk(desks, placements, { x: colXs[col]!, y: rowYs[row]!, w: 58, h: 36 }, bot?.zone === 'island' ? bot : undefined, 0.52);
    }
  } else {
    const innerY = office.y + 11;
    const innerH = office.h - 13;
    const padX = 6;
    const usableW = office.w - padX * 2;
    let columns = 3;
    let bestScale = 0;
    for (let c = 2; c <= Math.min(6, filled); c += 1) {
      const r = Math.ceil(filled / c);
      const cw = usableW / c;
      const ch = innerH / r;
      const dw = Math.min(54, Math.max(18, Math.floor(cw) - 4));
      const sc = Math.min(0.68, dw / 46, Math.max(0.2, (ch - 14) / 55));
      if (sc > bestScale) {
        bestScale = sc;
        columns = c;
      }
    }
    const rows = Math.ceil(filled / columns);
    const cellW = usableW / columns;
    const cellH = innerH / rows;
    const deskW = Math.min(54, Math.max(18, Math.floor(cellW) - 4));
    const scale = Math.min(0.68, deskW / 46, Math.max(0.2, (cellH - 14) / 55));
    const stackTopFromDesk = 21 - 13 - 13 * scale;
    const maxDeskY = office.y + office.h - 21 - 42 * scale;
    for (let i = 0; i < filled; i += 1) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      const x = Math.round(office.x + padX + (col + 0.5) * cellW - deskW / 2);
      const y = Math.min(maxDeskY, Math.ceil(innerY - stackTopFromDesk + row * cellH));
      const bot = islandBots[i];
      addDesk(desks, placements, { x, y, w: deskW, h: 36 }, bot?.zone === 'island' ? bot : undefined, scale);
    }
  }

  const clinicBots = bots.filter((b) => b.zone === 'clinic');
  const clinicBays = clinicCubicles(clinic, clinicBots.length);
  clinicBots.forEach((bot, i) => {
    placements[bot.key] = { ...clinicBays[i]!.bot, key: bot.key, zone: bot.zone };
  });
  placeGraveSeats(placements, bots.filter((b) => b.zone === 'grave'), { x: grave.x + 4, y: grave.y + 16, w: grave.w - 8, h: grave.h - 22 });

  return {
    layoutKind: 'portrait',
    worldW: PORTRAIT_WORLD.w,
    worldH: PORTRAIT_WORLD.h,
    viewport: PORTRAIT_VIEWPORT,
    building: PORTRAIT_BUILDING,
    rooftop: PORTRAIT_ROOFTOP,
    warRoom,
    confirmBoard,
    office,
    office2F,
    office1F: office,
    clinic,
    clinicBays,
    grave,
    seasonStrip: PORTRAIT_ROOFTOP,
    desks,
    placements,
  };
}

/**
 * 현재 층의 봇 목록으로 오피스 월드의 구역·책상·봇 좌표를 계산한다.
 * - `orientation === 'portrait'`: 태블릿 세로 전용 B안(풀와이드 지휘 브리지 + 2열 스튜디오 · 272×424, DEC-644).
 * - `orientation === 'landscape'`(기본): Body 0~4명 아틀리에('atelier'), 5명 이상 C3 3층 사옥('c3') · 424×265 (DEC-499).
 */
export function computeOfficeScene(
  tier: OfficeLayoutTier,
  bots: readonly SceneBotInput[],
  orientation: OfficeOrientation = 'landscape',
): OfficeScene {
  const heads = bots.filter((b) => (b.deskZone ?? b.zone) === 'war-room');
  const islandBots = bots.filter((b) => (b.deskZone ?? b.zone) === 'island');
  if (orientation === 'portrait') {
    return computePortraitScene(tier, bots, heads, islandBots);
  }
  if (islandBots.length <= 4) {
    return computeAtelierScene(tier, bots, heads, islandBots);
  }

  const { warRoom, office2F, office1F, clinic, grave } = ROOMS;
  const seasonStrip = ROOFTOP;
  const desks: DeskSpot[] = [];
  const placements: Record<string, BotPlacement> = {};
  // 원래 Head와 대행 Head가 함께 표시되는 복귀 대기에는 보조 책상을 펼친다.
  const headSlots = Math.max(1, heads.length);
  const headCellW = Math.floor((warRoom.w - 8) / headSlots);
  const headDeskW = Math.min(42, headCellW - 2);
  const headScale = Math.min(0.7, headDeskW / 46);
  for (let i = 0; i < headSlots; i += 1) {
    const x = warRoom.x + 4 + i * headCellW + Math.floor((headCellW - headDeskW) / 2);
    const bot = heads[i];
    addDesk(desks, placements, { x, y: warRoom.y + 12, w: headDeskW, h: 36 }, bot?.zone === 'war-room' ? bot : undefined, headScale);
  }

  const filled = islandBots.length;
  const minIsland = filled === 0 ? (tier === 'startup' ? 2 : 3) : 0;
  const f2Count = Math.min(6, Math.ceil(filled / 2));
  const f2Filled = islandBots.slice(0, f2Count);
  const f1Filled = islandBots.slice(f2Count);
  const f2Slots = filled === 0 ? minIsland : f2Filled.length;
  const f1Slots = f1Filled.length;
  placeFloorDesks(desks, placements, office2F, f2Filled, f2Slots);
  placeFloorDesks(desks, placements, office1F, f1Filled, f1Slots);

  const clinicBots = bots.filter((b) => b.zone === 'clinic');
  const clinicBays = clinicCubicles(clinic, clinicBots.length);
  clinicBots.forEach((bot, i) => {
    placements[bot.key] = { ...clinicBays[i]!.bot, key: bot.key, zone: bot.zone };
  });
  placeGraveSeats(placements, bots.filter((b) => b.zone === 'grave'), { x: grave.x + 4, y: grave.y + 16, w: grave.w - 8, h: grave.h - 22 });

  return {
    layoutKind: 'c3',
    worldW: WORLD.w,
    worldH: WORLD.h,
    viewport: OFFICE_VIEWPORT,
    building: C3_BUILDING,
    rooftop: ROOFTOP,
    warRoom: ROOMS.warRoom,
    confirmBoard: ROOMS.confirmBoard,
    office: OFFICE_UNION,
    office2F: ROOMS.office2F,
    office1F: ROOMS.office1F,
    clinic: ROOMS.clinic,
    grave: ROOMS.grave,
    clinicBays,
    seasonStrip,
    desks,
    placements,
  };
}
