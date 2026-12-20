import { describe, expect, it } from 'vitest';
import { assignFloors, officeLayout } from '../../../src/renderer/logic/office';
import {
  BOT_SIZE,
  OFFICE_VIEWPORT,
  computeOfficeScene,
  confirmBoardRect,
  clinicCubicles,
  monitorRect,
  windowXs,
  zoneLabelRects,
  type BotPlacement,
  type OfficeScene,
  type Rect,
  type SceneBotInput,
} from '../../../src/renderer/logic/office-scene';

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/** 말풍선·미니봇부터 이름표와 컨디션 배지까지의 표시 영역. */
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

const roomOf = (scene: OfficeScene) => ({
  'war-room': scene.warRoom,
  island: scene.office,

  clinic: scene.clinic,
  grave: scene.grave,
});

function bots(count: number, zone: (i: number) => SceneBotInput['zone']): SceneBotInput[] {
  return Array.from({ length: count }, (_, i) => ({ key: `r${i}`, zone: zone(i), working: i % 2 === 0, active: true }));
}

function checkScene(scene: OfficeScene, label: string) {
  const placed = Object.values(scene.placements);
  const rooms = roomOf(scene);
  const obstacles = [...Object.values(zoneLabelRects(scene)), confirmBoardRect(scene.confirmBoard), scene.seasonStrip];
  for (const p of placed) {
    const area = stack(p);
    expect(inside(area, rooms[p.zone]), `${label}: ${p.key} 방 경계`).toBe(true);
    for (const o of obstacles) expect(overlaps(area, o), `${label}: ${p.key} 가구·라벨과 겹침`).toBe(false);
    const body = { x: p.x, y: p.y, w: p.size * p.scale, h: p.size * p.scale };
    const bubble = { ...area, h: 12.5 * p.scale };
    for (const desk of scene.desks) {
      const monitor = monitorRect(desk);
      expect(overlaps(body, monitor) || overlaps(bubble, monitor), `${label}: ${p.key} 모니터를 가림`).toBe(false);
    }
  }
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      expect(overlaps(stack(placed[i]!), stack(placed[j]!)), `${label}: ${placed[i]!.key} ↔ ${placed[j]!.key} 이름표 겹침`).toBe(false);
    }
  }
}

describe('TASK-148 오피스 5개 방 배치', () => {
  it('어느 인원수에서도 424×265 월드, 파노라마 창문 3개', () => {
    for (const tier of ['startup', 'open-tech', 'multi-floor'] as const) {
      const scene = computeOfficeScene(tier, bots(3, (i) => (i === 0 ? 'war-room' : 'island')));
      expect([scene.worldW, scene.worldH]).toEqual([424, 265]);
      expect(scene.worldW / scene.worldH).toBeCloseTo(1.6, 2);
    }
    expect(windowXs(424)).toEqual([86, 178, 270]);
  });

  it('C3 3층 사옥·야외 묘지·라벨을 월드 내에 배치한다 (Body 5명 이상)', () => {
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      ...bots(5, () => 'island'),
    ]);
    const rooms = {
      warRoom: scene.warRoom,
      confirmBoard: scene.confirmBoard,
      office2F: scene.office2F,
      office1F: scene.office1F,
      clinic: scene.clinic,
      grave: scene.grave,
    };
    expect(scene.layoutKind).toBe('c3');
    expect(rooms).toEqual({
      warRoom: { x: 16, y: 48, w: 102, h: 64 },
      confirmBoard: { x: 120, y: 48, w: 102, h: 64 },
      office2F: { x: 16, y: 114, w: 306, h: 65 },
      office1F: { x: 16, y: 181, w: 306, h: 64 },
      clinic: { x: 224, y: 48, w: 98, h: 64 },
      grave: { x: 328, y: 138, w: 86, h: 109 },
    });
    expect(scene.office).toEqual({ x: 16, y: 114, w: 306, h: 131 });
    expect(scene.building).toEqual({ x: 14, y: 46, w: 310, h: 201 });
    const tags = zoneLabelRects(scene);
    expect(scene).not.toHaveProperty('lounge');
    expect(tags).not.toHaveProperty('lounge');
    expect(scene.grave.x).toBeGreaterThan(scene.building.x + scene.building.w);
    const world = { x: 0, y: 0, w: scene.worldW, h: scene.worldH };
    for (const [key, room] of Object.entries(rooms)) {
      expect(inside(room, world)).toBe(true);
      expect(inside(tags[key as keyof typeof tags], room)).toBe(true);
      for (const other of Object.values(rooms)) {
        if (other !== room) expect(overlaps(other, room)).toBe(false);
      }
    }
    const board = confirmBoardRect(scene.confirmBoard);
    expect(board).toEqual({ x: 128, y: 64, w: 86, h: 42 });
    expect(inside(board, scene.confirmBoard)).toBe(true);
    expect(overlaps(board, tags.confirmBoard)).toBe(false);
    for (const other of [scene.warRoom, scene.office, scene.clinic, scene.grave]) expect(overlaps(board, other)).toBe(false);
    expect(scene.seasonStrip.y + scene.seasonStrip.h).toBeLessThanOrEqual(scene.building.y);
    expect(overlaps(scene.seasonStrip, tags.office2F)).toBe(false);
    expect(scene.desks.map((d) => d.botKey)).toEqual(['head', 'r0', 'r1', 'r2', 'r3', 'r4']);
    for (const [i, desk] of scene.desks.entries()) {
      expect(inside(desk, i === 0 ? scene.warRoom : scene.office)).toBe(true);
      expect(overlaps(desk, scene.seasonStrip)).toBe(false);
    }
  });

  it('봇은 20×20, 보건실·묘지 18×18, 미니봇 11×11', () => {
    expect(BOT_SIZE).toEqual({ desk: 20, rest: 18, mini: 11 });
    const scene = computeOfficeScene('startup', [...bots(2, (i) => (i === 0 ? 'war-room' : 'island')), { key: 'z', zone: 'clinic', working: false, active: true }]);
    expect(scene.placements['r0']?.size).toBe(20);
    expect(scene.placements['r1']?.size).toBe(20);
    expect(scene.placements['z']?.size).toBe(18);
  });

  it('책상 뒤 모니터는 봇에 가리지 않는다(봇이 모니터 아래에 앉는다)', () => {
    const scene = computeOfficeScene('open-tech', bots(6, (i) => (i === 0 ? 'war-room' : 'island')));
    for (const d of scene.desks) {
      if (!d.botKey) continue;
      const p = scene.placements[d.botKey]!;
      expect(p.y).toBeGreaterThanOrEqual(monitorRect(d).y + monitorRect(d).h);
    }
  });

  it('1~8명 · 작업/방전 배치 어느 조합에서도 봇·이름표·가구가 겹치지 않는다', () => {
    for (let n = 1; n <= 8; n += 1) {
      const tier = officeLayout(n).tier;
      checkScene(computeOfficeScene(tier, bots(n, (i) => (i === 0 ? 'war-room' : 'island'))), `${n}명 근무`);
      if (n >= 3) {
        checkScene(computeOfficeScene(tier, bots(n, (i) => (i === 0 ? 'war-room' : i === 2 ? 'clinic' : 'island'))), `${n}명 방전`);
      }
    }
  });

  it('9~30명은 층마다 나눠도 겹치지 않는다', () => {
    for (let n = 9; n <= 30; n += 1) {
      const all = Array.from({ length: n }, (_, i) => ({ rank: (i === 0 ? 'Head' : 'Body') as 'Head' | 'Body', key: `r${i}` }));
      for (const floor of assignFloors(all)) {
        const input = floor.map((r, i) => ({ key: r.key, zone: (r.rank === 'Head' ? 'war-room' : 'island') as SceneBotInput['zone'], working: i % 2 === 0, active: true }));
        checkScene(computeOfficeScene('multi-floor', input), `${n}명 중 ${input.length}명 층`);
      }
    }
  });

  it('보건실이나 묘지에 봇이 몰려도 서로 겹치지 않는다', () => {
    for (const zone of ['clinic', 'grave'] as const) {
      for (const n of [4, 8, 16, 32]) {
        const scene = computeOfficeScene('multi-floor', bots(n, () => zone));
        checkScene(scene, `${n}명 ${zone}`);
        expect(Object.values(scene.placements)).toHaveLength(n);
        expect(Object.values(scene.placements).every((p) => p.zone === zone)).toBe(true);
      }
    }
  });

  it('빈 보건실에도 두 침대가 있고, 봇 1~4마리는 각자 커튼 칸의 침대를 사용한다', () => {
    for (let n = 0; n <= 4; n++) {
      const scene = computeOfficeScene('startup', bots(n, () => 'clinic'));
      const bays = clinicCubicles(scene.clinic, n);
      expect(scene.clinicBays).toEqual(bays);
      expect(bays).toHaveLength(Math.max(2, n));
      expect(bays.some(({ curtain }) => curtain !== null)).toBe(true);
      bays.forEach(({ bay, rail, curtain, bed }, i) => {
        expect(inside(bay, scene.clinic)).toBe(true);
        expect(inside(rail, bay)).toBe(true);
        expect(inside(bed, bay)).toBe(true);
        if (curtain) expect(inside(curtain, bay)).toBe(true);
        const placed = scene.placements[`r${i}`];
        if (i < n) {
          expect(placed).toBeDefined();
          const bounds = stack(placed!);
          expect(inside(bounds, bay)).toBe(true);
          expect(overlaps(bounds, rail)).toBe(false);
          if (curtain) expect(overlaps(bounds, curtain)).toBe(false);
        } else {
          expect(placed).toBeUndefined();
        }
        for (const other of bays.slice(i + 1)) expect(overlaps(bay, other.bay)).toBe(false);
      });
      checkScene(scene, `보건실 ${n}마리`);
    }
  });

  it('다른 봇이 방전되더라도 기존 Body의 책상은 이동하지 않는다', () => {
    const input = bots(3, () => 'island');
    const working = computeOfficeScene('startup', input);
    const exhausted = computeOfficeScene('startup', [{ ...input[0]!, zone: 'clinic', deskZone: 'island' }, ...input.slice(1)]);
    expect(exhausted.desks[1]?.botKey).toBeNull();
    expect(exhausted.placements['r1']).toEqual(working.placements['r1']);
    expect(exhausted.placements['r2']).toEqual(working.placements['r2']);
  });
});

describe('TASK-314 2F/1F 균일 분산 배치 & 좌우 대칭 · 호실 이름표 축소', () => {
  const floorDesks = (scene: OfficeScene, area: Rect) =>
    scene.desks.filter((d) => d.y >= area.y && d.y < area.y + area.h);

  const expectSymmetricMargins = (desks: readonly Rect[], area: Rect, label: string) => {
    expect(desks.length, label).toBeGreaterThan(0);
    const sorted = [...desks].sort((a, b) => a.x - b.x);
    const leftMargin = sorted[0]!.x - area.x;
    const last = sorted[sorted.length - 1]!;
    const rightMargin = area.x + area.w - (last.x + last.w);
    expect(Math.abs(leftMargin - rightMargin), `${label}: 좌(${leftMargin}) vs 우(${rightMargin})`).toBeLessThanOrEqual(2);
  };

  it('Body 7명은 2F 4명 + 1F 3명으로 분산되고 좌우 여백 대칭(≤ 2px) · 겹침 0이다', () => {
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      ...bots(7, () => 'island'),
    ]);
    const f2 = floorDesks(scene, scene.office2F);
    const f1 = floorDesks(scene, scene.office1F);
    expect(f2).toHaveLength(4);
    expect(f1).toHaveLength(3);
    expectSymmetricMargins(f2, scene.office2F, '7명 2F');
    expectSymmetricMargins(f1, scene.office1F, '7명 1F');
    checkScene(scene, 'TASK-314 Body 7명');
  });

  it('Body 5~12명(C3)은 상하 균등 배분되고 12명도 2F 6 + 1F 6 좌우 대칭 · 겹침 0을 유지한다', () => {
    const cases: ReadonlyArray<readonly [total: number, f2: number, f1: number]> = [
      [5, 3, 2],
      [6, 3, 3],
      [7, 4, 3],
      [8, 4, 4],
      [10, 5, 5],
      [12, 6, 6],
    ];
    for (const [total, expectedF2, expectedF1] of cases) {
      const scene = computeOfficeScene(total <= 8 ? 'open-tech' : 'multi-floor', [
        { key: 'head', zone: 'war-room', working: true, active: true },
        ...bots(total, () => 'island'),
      ]);
      expect(scene.layoutKind, `Body ${total}명 layoutKind`).toBe('c3');
      const f2 = floorDesks(scene, scene.office2F);
      const f1 = floorDesks(scene, scene.office1F);
      expect(f2, `Body ${total}명 2F`).toHaveLength(expectedF2);
      expect(f1, `Body ${total}명 1F`).toHaveLength(expectedF1);
      expectSymmetricMargins(f2, scene.office2F, `Body ${total}명 2F`);
      if (expectedF1 > 0) expectSymmetricMargins(f1, scene.office1F, `Body ${total}명 1F`);
      checkScene(scene, `TASK-314 Body ${total}명`);
    }
  });

  it('zoneLabelRects는 창문을 가리지 않는 콤팩트 크기(h <= 8, office2F.w <= 46)를 반환한다 (C3)', () => {
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      ...bots(5, () => 'island'),
    ]);
    const tags = zoneLabelRects(scene);
    for (const [key, rect] of Object.entries(tags)) {
      expect(rect.h, key).toBeLessThanOrEqual(8);
    }
    expect(tags.office2F.w).toBeLessThanOrEqual(46);
    expect(tags.office1F.w).toBeLessThanOrEqual(46);
    expect(tags).toEqual({
      warRoom: { x: scene.warRoom.x + 2, y: scene.warRoom.y + 2, w: 32, h: 7.5 },
      confirmBoard: { x: scene.confirmBoard.x + 2, y: scene.confirmBoard.y + 2, w: 48, h: 7.5 },
      office2F: { x: scene.office2F.x + 2, y: scene.office2F.y + 2, w: 40, h: 7.5 },
      office1F: { x: scene.office1F.x + 2, y: scene.office1F.y + 2, w: 40, h: 7.5 },
      clinic: { x: scene.clinic.x + 2, y: scene.clinic.y + 2, w: 32, h: 7.5 },
      grave: { x: scene.grave.x + 2, y: scene.grave.y + 2, w: 32, h: 7.5 },
    });
  });

  it('TASK-341(DEC-498): OFFICE_VIEWPORT 클로즈업 뷰포트가 사옥·루프탑·묘지·봇 12명을 잘림 없이 감싸고 봇 배율이 확대된다', () => {
    const scene = computeOfficeScene('multi-floor', [
      { key: 'head', zone: 'war-room', working: true, active: true },
      ...bots(12, () => 'island'),
    ]);
    expect(scene.viewport).toEqual(OFFICE_VIEWPORT);
    expect(OFFICE_VIEWPORT).toEqual({ x: 9, y: 10, w: 408, h: 240 });
    expect(OFFICE_VIEWPORT.w / OFFICE_VIEWPORT.h).toBeCloseTo(1.7, 4);
    // 사옥 외벽(±3, ±2) · 루프탑 간판(y=30) · 크리스마스 트리 별(y=18) · 태극기 꼭대기(y=13) · 야외 묘지 울타리(x=415) 모두 포함
    expect(inside({ x: scene.building.x - 3, y: 13, w: scene.building.w + 6, h: scene.building.y + scene.building.h + 2 - 13 }, scene.viewport)).toBe(true);
    expect(inside({ x: scene.grave.x - 1, y: scene.grave.y - 4, w: scene.grave.w + 2, h: scene.grave.h + 4 }, scene.viewport)).toBe(true);
    expect(inside(scene.rooftop, scene.viewport)).toBe(true);
    // 클로즈업 봇 배율(Head 0.7 · Body 0.7) + 겹침 0
    expect(scene.placements.head?.scale).toBeCloseTo(0.7, 2);
    for (let i = 0; i < 12; i += 1) {
      expect(scene.placements[`r${i}`]?.scale).toBeCloseTo(0.7, 2);
    }
    checkScene(scene, 'TASK-341 클로즈업 12명');
  });
});
