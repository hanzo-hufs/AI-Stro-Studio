import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload } from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { botInfo, OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { EMPTY_BUBBLES, REPORT_BUBBLE_TTL_MS, expireBubbles, nextExpiry, receiveForProject, receiveReport,targetBotKey, type ReportBubble } from '../../../src/renderer/logic/office-bubbles';
import { computeOfficeScene } from '../../../src/renderer/logic/office-scene';
import type { ConfirmBoardItem } from '../../../src/renderer/logic/office-confirm-board';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import {
  DEFAULT_THRESHOLDS,
  FLOOR_LABELS,
  ZONE_LABEL,
  assignFloors,
  conditionBadge,
  conditionOf,
  conditionTier,
  formatResetLabel,

  officeLayout,
  remainingPctOf,
  resetsAtOf,
  restKindOf,
  subSessionSplit,
  timeOfDay,
  workingCount,
  zoneOf,
} from '../../../src/renderer/logic/office';

function quota(partial: Partial<CliQuotaPayload>): CliQuotaPayload {
  return {
    cli: 'codex',
    detectedAt: '2026-12-14T07:00:00Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'plus',
    rawPlanLabel: null,
    fiveHour: null,
    weekly: null,
    condition: 'fresh',
    source: 'cli-live',
    error: null,
    ...partial,
  };
}

describe('2D 오피스 — 완료·승인 말풍선(DEC-48 B-3)', () => {
  const targets = [
    { key: 'head', rank: 'Head' as const, cli: 'claude' as const, dept: 'PM' },
    { key: 'core', rank: 'Body' as const, cli: 'claude' as const, dept: '코어' },
    { key: 'qa', rank: 'Body' as const, cli: 'codex' as const, dept: 'QA' },
  ];
  const signal = (cli: 'claude' | 'codex' | 'agy', dept: string | null = null, taskId: string | null = 'TASK-001') => ({ cli, dept, taskId });

  it('대상 봇: 부서+AI 일치 → 같은 AI의 Body → 같은 AI, 없으면 없음', () => {
    expect(targetBotKey(signal('claude', 'PM'), targets)).toBe('head');
    expect(targetBotKey(signal('claude'), targets)).toBe('core');
    expect(targetBotKey(signal('claude'), [targets[0]!])).toBe('head');
    expect(targetBotKey(signal('agy'), targets)).toBeNull();
  });

  it('12초 뒤에 사라지고, 같은 보고서가 다시 와도 되살아나지 않는다', () => {
    const shown = receiveReport(EMPTY_BUBBLES, signal('codex'), targets, 1_000);
    expect(shown.bubbles).toMatchObject([{ botKey: 'qa', expiresAt: 1_000 + REPORT_BUBBLE_TTL_MS }]);
    expect(REPORT_BUBBLE_TTL_MS).toBe(12_000);
    expect(nextExpiry(shown)).toBe(13_000);
    expect(expireBubbles(shown, 12_999)).toBe(shown);
    const gone = expireBubbles(shown, 13_000);
    expect(gone.bubbles).toEqual([]);
    expect(receiveReport(gone, signal('codex'), targets, 20_000).bubbles).toEqual([]);
  });

  it('부서를 아는 두 번째 신호는 남은 시간을 유지한 채 정확한 봇으로 옮긴다', () => {
    const first = receiveReport(EMPTY_BUBBLES, signal('claude'), targets, 0);
    const moved = receiveReport(first, signal('claude', 'PM'), targets, 500);
    expect(moved.bubbles).toEqual([{ ...first.bubbles[0]!, botKey: 'head' }]);
  });

  it('프로젝트를 오가도 이미 띄운 보고서는 다시 뜨지 않고, 작업 번호가 같아도 프로젝트끼리 섞이지 않는다', () => {
    const a = receiveForProject({}, 'a', signal('codex'), targets, 0);
    const b = receiveForProject(a, 'b', signal('codex'), targets, 1_000);
    expect(b['b']!.bubbles).toHaveLength(1);
    const expired = { ...b, a: expireBubbles(b['a']!, 20_000) };
    expect(receiveForProject(expired, 'a', signal('codex'), targets, 30_000)).toBe(expired);
  });

  const session = (key: string, cli: 'claude' | 'codex', dept: string) => ({ key, title: dept, sessionId: `s-${key}`, role: { rank: 'Body' as const, dept, cli, model: 'm', effort: 'high' as const } });
  const render = (state: 'IDLE_PROMPT' | 'AWAITING_USER_TUI', reportBubbles: readonly ReportBubble[], confirmBoardItems?: readonly ConfirmBoardItem[], remoteApprovalEnabled = false) =>
    renderToStaticMarkup(
      createElement(OfficeView, { sessions: [session('qa', 'codex', 'QA')], chats: {}, states: { qa: state }, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, reportBubbles, confirmBoardItems, remoteApprovalEnabled, onSelect: () => undefined }),
    );
  const done: ReportBubble = { key: 'codex:TASK-001', botKey: 'qa', taskId: 'TASK-001', expiresAt: Number.MAX_SAFE_INTEGER };

  it('승인 대기 봇은 "💬 승인?" 말풍선(2fps), 완료 보고 봇은 "✅ 완료!"', () => {
    const waiting = render('AWAITING_USER_TUI', []);
    expect(waiting).toContain('💬 승인?');
    expect(waiting).not.toContain('!승인');
    expect(waiting).toContain('svg-bubble-approval is-animated');
    // 화면 낭독기는 봇의 aria-label만 읽으므로 말풍선 상태를 라벨에도 담는다.
    expect(waiting).toMatch(/aria-label="[^"]*승인 대기/);
    expect(render('IDLE_PROMPT', [done])).toMatch(/aria-label="[^"]*완료 보고/);
    expect(render('IDLE_PROMPT', [done])).toContain('✅ 완료! 🎉');
    expect(render('IDLE_PROMPT', [])).not.toContain('svg-bubble');
  });

  it('승인 대기가 완료 말풍선보다 먼저다', () => {
    const html = render('AWAITING_USER_TUI', [done]);
    expect(html).toContain('💬 승인?');
    expect(html).not.toContain('✅ 완료!');
  });

  it('다섯 방을 표시하고 컨펌보드와 봇을 키보드로 선택할 수 있게 노출한다', () => {
    const html = render('IDLE_PROMPT', []);
    for (const label of ['지휘실', '아틀리에 스튜디오', '보건 코너', '야외 묘지']) expect(html).toContain(`>${label}</text>`);
    expect(html).not.toContain('휴게실');
    // TASK-150(Q-123:2): 카드 목록 오버레이 대신 클릭 가능한 SVG 칠판 그룹(기본 0건).
    expect(html).toContain('class="svg-confirm-board" role="button" tabindex="0" aria-label="컨펌함 열기"');
    expect(html).toContain('>📋 컨펌 보드</text>');
    expect(html).toContain('3층 사옥 · 소규모 · 아틀리에 (1~4명)');
    expect(html).toContain('저전력 2fps');
    expect(html).not.toContain('CPU ~0%');
    expect(html).toContain('aria-label="오피스 표시 · 분위기 설정"');
    expect(html).toContain('우클릭: 부서 메뉴 · 컨펌 보드 클릭: 통합 컨펌함');
    expect(html).not.toContain('office-confirm-board');
    expect(html).not.toContain('office-confirm-card');
    expect(html).not.toContain('원격 승인');
    expect(html).toMatch(/class="svg-bot-seat" role="button" tabindex="0" aria-pressed="false" aria-label="QA/);
  });

  const confirmItems = (count: number): ConfirmBoardItem[] => Array.from({ length: count }, (_, i) => ({
    id: String(i), kind: 'critical', filter: 'gates', tagLabel: '게이트',
    summary: `QA · 요청 ${i}`, createdAtMs: Date.now() - 16 * 60_000, stale: true,
  }));
  const postits = (html: string) => (html.match(/class="svg-postit postit-\d"/g) ?? []).length;

  it('컨펌보드 칠판: 대기 0건은 숫자 0·"대기 없음"·포스트잇 0장(회색 톤)', () => {
    const html = render('IDLE_PROMPT', [], confirmItems(0));
    expect(html).toContain('class="svg-board-num">0</text>');
    expect(html).not.toContain('has-pending');
    expect(html).toContain('>대기 없음</text>');
    expect(html).toContain('>클릭하여 열기</text>');
    expect(postits(html)).toBe(0);
  });

  it('컨펌보드 칠판: 대기 3건은 "📋 컨펌 보드 (3)"·큰 숫자 3·"대기 중인 컨펌"·포스트잇 3장(노랑 톤)', () => {
    const html = render('IDLE_PROMPT', [], confirmItems(3));
    expect(html).toContain('>📋 컨펌 보드 (3)</text>');
    expect(html).toContain('class="svg-board-num has-pending">3</text>');
    expect(html).toContain('>대기 중인 컨펌</text>');
    expect(html).toContain('aria-label="컨펌함 열기 (3건)"');
    expect(html).not.toContain('>대기 없음</text>');
    expect(postits(html)).toBe(3);
  });

  it('컨펌보드 칠판: 대기 6건도 포스트잇은 상한 3장, 숫자는 6. 원격 승인은 툴팁에만 표시하고 카드·인라인 스타일은 없다', () => {
    const html = render('IDLE_PROMPT', [], confirmItems(6), true);
    expect(postits(html)).toBe(3);
    expect(html).toContain('class="svg-board-num has-pending">6</text>');
    expect(html).toContain('>📋 컨펌 보드 (6)</text>');
    expect(html).toContain('<title>컨펌함 열기 (6건) · 원격 승인 켜짐</title>');
    expect(html).not.toContain('office-confirm-card');
    expect(html).not.toContain('더 보기');
    expect(html).not.toContain('style=');
  });

  it('DEC-33: 컨펌보드 코드·CSS에 HEX 컬러·인라인 style={}이 없고, 옛 카드 오버레이 CSS는 정리됐으며 캔버스는 원목 이젤 + 녹색 칠판을 그린다', () => {
    const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
    const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const file of ['components/office/OfficeView.tsx', 'components/office/OfficeCanvas.tsx']) {
      expect(read(file)).not.toMatch(/style=\{/);
      expect(stripComments(read(file))).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    const css = read('styles/office.css');
    expect(stripComments(css)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toContain('.office-confirm-board');
    expect(css).not.toContain('.office-confirm-card');
    expect(css).toMatch(/\.svg-confirm-board:hover \.svg-confirm-hit/);
    const canvas = read('components/office/OfficeCanvas.tsx');
    for (const color of ['rgb(25, 50, 42)', 'rgb(33, 66, 55)', 'rgb(91, 64, 40)', 'rgb(138, 98, 58)', 'rgb(168, 124, 78)']) expect(canvas).toContain(color);
    expect(canvas).toContain('P.boardBorder, P.boardFloor');
    // PixelBot·보건실 커튼 파티션은 그대로다.
    expect(canvas).toContain('scene.clinicBays');
  });
});

describe('2D 오피스 — 한도 4단계 컨디션(DEC-43)', () => {
  it('기본 경계: 30% 초과 쌩쌩, 15% 초과~30% 피곤, 1~15% 고열, 0% 방전', () => {
    expect(DEFAULT_THRESHOLDS).toEqual({ tiredMaxPct: 30, overheatedMaxPct: 15 });
    expect(conditionTier(100)).toBe('fresh');
    expect(conditionTier(31)).toBe('fresh');
    expect(conditionTier(30)).toBe('tired');
    expect(conditionTier(16)).toBe('tired');
    expect(conditionTier(15)).toBe('overheated');
    expect(conditionTier(1)).toBe('overheated');
    expect(conditionTier(0.4)).toBe('overheated');
    expect(conditionTier(0)).toBe('exhausted');
    expect(conditionTier(-3)).toBe('exhausted');
  });

  it('사용자 설정 임계값을 따른다', () => {
    const t = { tiredMaxPct: 50, overheatedMaxPct: 20 };
    expect(conditionTier(45, t)).toBe('tired');
    expect(conditionTier(20, t)).toBe('overheated');
    expect(conditionTier(51, t)).toBe('fresh');
  });

  it('남은 한도를 모르면 쌩쌩으로 본다(정보 없음 = 경고하지 않음)', () => {
    expect(conditionTier(null)).toBe('fresh');
  });

  it('5시간 창이 있으면 피곤·고열은 5시간 창만으로 판정하고, 실시간 값이 없으면 메인이 준 condition을 쓴다(DEC-100 Q-12 2안)', () => {
    const q = quota({ fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: { windowLabel: 'weekly', remainingPct: 12, usedPct: 88, resetsAt: null } });
    expect(remainingPctOf(q)).toBe(12);
    expect(conditionOf(q, DEFAULT_THRESHOLDS)).toBe('fresh');
    expect(conditionOf(quota({ source: 'cli-plan-only', condition: 'tired' }), DEFAULT_THRESHOLDS)).toBe('tired');
    expect(conditionOf(undefined, DEFAULT_THRESHOLDS)).toBe('fresh');
    expect(remainingPctOf(undefined)).toBeNull();
  });

  it('컨디션 배지: 쌩쌩 없음, 피곤 💧, 고열 🤒, 방전 🪫 + 회복 시각', () => {
    expect(conditionBadge('fresh', 90, null)).toBe('');
    expect(conditionBadge('tired', 22.4, null)).toBe('💧 22%');
    expect(conditionBadge('overheated', 9, null)).toBe('🤒 9%');
    expect(conditionBadge('exhausted', 0, '2026-12-14T05:30:00Z', () => '14:30')).toBe('🪫 14:30');
    expect(conditionBadge('exhausted', 0, null)).toBe('🪫 --:--');
  });
});

describe('2D 오피스 — C3 3층 사옥 자동 확장 · 구역 탭', () => {
  it('1~4 세션 소규모, 5~8 표준, 9개 이상은 본관/별관 2개 구역', () => {
    expect(officeLayout(0)).toMatchObject({ tier: 'startup', floors: 1 });
    expect(officeLayout(4)).toMatchObject({ tier: 'startup', label: '3층 사옥 · 소규모', floors: 1 });
    expect(officeLayout(5)).toMatchObject({ tier: 'open-tech', label: '3층 사옥 · 표준', floors: 1 });
    expect(officeLayout(8)).toMatchObject({ tier: 'open-tech', floors: 1 });
    expect(officeLayout(9)).toMatchObject({ tier: 'multi-floor', label: '3층 사옥 · 본관/별관', floors: 2 });
    expect(FLOOR_LABELS).toEqual(['본관', '별관']);
  });

  it('9개 이상이면 Head는 모두 본관, Body는 앞쪽 절반이 본관·나머지가 별관', () => {
    const roles = [
      { key: 'h', rank: 'Head' as const },
      ...Array.from({ length: 9 }, (_, i) => ({ key: `b${i}`, rank: 'Body' as const })),
    ];
    const floors = assignFloors(roles);
    expect(floors).toHaveLength(2);
    expect(floors[0]?.map((r) => r.key)).toEqual(['h', 'b0', 'b1', 'b2', 'b3', 'b4']);
    expect(floors[1]?.map((r) => r.key)).toEqual(['b5', 'b6', 'b7', 'b8']);
  });

  it('8개 이하면 한 층에 모두 둔다', () => {
    const roles = Array.from({ length: 8 }, (_, i) => ({ key: `r${i}`, rank: (i === 0 ? 'Head' : 'Body') as 'Head' | 'Body' }));
    expect(assignFloors(roles)).toEqual([roles]);
  });
});

describe('2D 오피스 — 시간대 · 구역 · 하위 세션', () => {
  it('자동 모드: 06~16 낮, 17~19 노을, 20~05 야간', () => {
    expect(timeOfDay(6, 'auto')).toBe('day');
    expect(timeOfDay(16, 'auto')).toBe('day');
    expect(timeOfDay(17, 'auto')).toBe('sunset');
    expect(timeOfDay(19, 'auto')).toBe('sunset');
    expect(timeOfDay(20, 'auto')).toBe('night');
    expect(timeOfDay(0, 'auto')).toBe('night');
    expect(timeOfDay(5, 'auto')).toBe('night');
  });

  it('고정 모드는 시각과 상관없이 그 시간대를 쓴다', () => {
    expect(timeOfDay(12, 'night')).toBe('night');
    expect(timeOfDay(23, 'day')).toBe('day');
    expect(timeOfDay(3, 'sunset')).toBe('sunset');
  });

  it('하위 세션은 최대 2개만 미니 봇으로 그리고 나머지는 +N 배지', () => {
    expect(subSessionSplit(0)).toEqual({ shown: 0, extra: 0 });
    expect(subSessionSplit(2)).toEqual({ shown: 2, extra: 0 });
    expect(subSessionSplit(7)).toEqual({ shown: 2, extra: 5 });
  });

  it('승인 대기 중에도 방전된 Head와 Body는 보건실로 이동한다', () => {
    expect(zoneOf('Body', 'exhausted', true)).toBe('clinic');
    expect(zoneOf('Head', 'exhausted', true)).toBe('clinic');
    expect(zoneOf('Head', 'fresh', true)).toBe('war-room');
    expect(zoneOf('Body', 'fresh', true)).toBe('island');
    expect(zoneOf('Head', 'overheated', false)).toBe('war-room');
    expect(zoneOf('Body', 'tired', false)).toBe('island');
  });

  it('대기 봇은 자기 책상에 머물고 방전되면 보건실로 이동한다', () => {
    const standby = { key: 'original', title: '원래 Body', sessionId: null, role: { rank: 'Body' as const, dept: 'QA', cli: 'codex' as const, model: 'm', effort: 'high' as const } };
    expect(botInfo(standby, undefined, undefined, null, DEFAULT_GLOBAL_SETTINGS, true).zone).toBe('island');
    const exhausted = quota({ condition: 'exhausted' });
    const info = botInfo(standby, undefined, undefined, {
      codex: exhausted,
      claude: quota({ cli: 'claude' }),
      agy: quota({ cli: 'agy' }),
      copilot: quota({ cli: 'copilot' }),
    }, DEFAULT_GLOBAL_SETTINGS, true);
    expect(info.zone).toBe('clinic');
    expect(info.selectable).toBe(false);
  });



  it('작업 중 배지 수는 BUSY·승인 대기 세션만 센다', () => {
    expect(workingCount(['BUSY', 'AWAITING_USER_TUI', 'IDLE_PROMPT', null, undefined, 'EXITED', 'BUSY'])).toBe(3);
  });
});

describe('2D 오피스 — Head 권한대행 배치(DEC-50 · DEC-51)', () => {
  it('방전된 원래 Head는 보건실, 대행 Head는 1인실, Body는 사무실에 둔다', () => {
    const originalHead = zoneOf('Head', 'exhausted', false);
    const actingHead = zoneOf('Head', 'fresh', false);
    const body = zoneOf('Body', 'fresh', false);
    expect([originalHead, actingHead, body]).toEqual(['clinic', 'war-room', 'island']);

    const scene = computeOfficeScene(
      'open-tech',
      [
        { key: 'role-0', zone: originalHead, working: false, active: true },
        { key: 'acting:agy', zone: actingHead, working: true, active: true },
        { key: 'role-1', zone: body, working: true, active: true },
      ],

    );
    const place = scene.placements;
    expect(place['role-0']?.zone).toBe('clinic');
    expect(place['acting:agy']?.zone).toBe('war-room');
    const war = scene.warRoom;
    const a = place['acting:agy']!;
    expect(a.x).toBeGreaterThanOrEqual(war.x);
    expect(a.x).toBeLessThanOrEqual(war.x + war.w);
    expect(a.y).toBeGreaterThanOrEqual(war.y);
    expect(a.y).toBeLessThanOrEqual(war.y + war.h);
    const seated = place['role-1']!;
    expect(seated.x).toBeGreaterThanOrEqual(scene.office.x);
    expect(seated.x).toBeLessThanOrEqual(scene.office.x + scene.office.w);
    expect(seated.y).toBeGreaterThanOrEqual(scene.office.y);
    expect(place['role-1']).not.toEqual(place['acting:agy']);
  });

  it('원래 Head 한도가 복구되면(return-pending) 워룸 지휘 책상에 두 Head가 나란히 앉아도 겹치지 않는다', () => {
    const scene = computeOfficeScene(
      'open-tech',
      [
        { key: 'role-0', zone: 'war-room', working: false, active: true },
        { key: 'acting:agy', zone: 'war-room', working: true, active: true },
        ...Array.from({ length: 5 }, (_, i) => ({ key: `body-${i}`, zone: 'island' as const, working: false, active: true })),
      ],

    );
    const [a, b] = [scene.placements['role-0']!, scene.placements['acting:agy']!];
    expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(a.size);
  });
});

describe('2D 오피스 — 한도 창별 구역 판정(clinic/grave) · 책상 대기 · 위치/복구 라벨(TASK-130)', () => {
  const win = (windowLabel: '5h' | 'weekly' | 'monthly', remainingPct: number, resetsAt: string | null = null) => ({
    windowLabel,
    remainingPct,
    usedPct: Math.max(0, 100 - remainingPct),
    resetsAt,
  });

  const makeSnapshots = (override: Partial<Record<'claude' | 'codex' | 'agy' | 'copilot', CliQuotaPayload>>) => ({
    claude: quota({ cli: 'claude' }),
    codex: quota({ cli: 'codex' }),
    agy: quota({ cli: 'agy' }),
    copilot: quota({ cli: 'copilot' }),
    ...override,
  });

  it('ZONE_LABEL은 5개 구역 한글 라벨을 정확히 정의한다', () => {
    expect(ZONE_LABEL).toEqual({
      'war-room': '지휘실',
      island: '사무실',

      clinic: '보건실',
      grave: '묘지',
    });
  });

  it('5시간·주간 한도 조합표: 여유 / 5h 피곤·고열 / 5h 0%→clinic / 주간 0%→grave / 둘 다 0%→grave / 5h 없는 AI', () => {
    // 둘 다 여유
    const bothFresh = quota({ fiveHour: win('5h', 80), weekly: win('weekly', 90) });
    expect(restKindOf(bothFresh)).toBe('none');
    expect(conditionOf(bothFresh, DEFAULT_THRESHOLDS)).toBe('fresh');
    expect(zoneOf('Body', conditionOf(bothFresh, DEFAULT_THRESHOLDS), false, restKindOf(bothFresh))).toBe('island');
    expect(zoneOf('Head', conditionOf(bothFresh, DEFAULT_THRESHOLDS), false, restKindOf(bothFresh))).toBe('war-room');

    // 5h 피곤 · 주간 여유
    const fiveTired = quota({ fiveHour: win('5h', 25), weekly: win('weekly', 90) });
    expect(restKindOf(fiveTired)).toBe('none');
    expect(conditionOf(fiveTired, DEFAULT_THRESHOLDS)).toBe('tired');
    expect(zoneOf('Body', 'tired', false, 'none')).toBe('island');

    // 5h 고열 · 주간 여유
    const fiveOverheated = quota({ fiveHour: win('5h', 10), weekly: win('weekly', 90) });
    expect(restKindOf(fiveOverheated)).toBe('none');
    expect(conditionOf(fiveOverheated, DEFAULT_THRESHOLDS)).toBe('overheated');
    expect(zoneOf('Body', 'overheated', false, 'none')).toBe('island');

    // 5h 여유 · 주간 낮음(10%) → Q-12 2안: 피곤·고열은 5시간 창 기준(fresh)
    const weeklyLowOnly = quota({ fiveHour: win('5h', 75), weekly: win('weekly', 10) });
    expect(restKindOf(weeklyLowOnly)).toBe('none');
    expect(conditionOf(weeklyLowOnly, DEFAULT_THRESHOLDS)).toBe('fresh');

    // 5h 0% · 주간 여유 → clinic
    const fiveZero = quota({ fiveHour: win('5h', 0, '2026-12-17T05:30:00Z'), weekly: win('weekly', 60, '2026-12-21T22:00:00Z') });
    expect(restKindOf(fiveZero)).toBe('five-hour');
    expect(conditionOf(fiveZero, DEFAULT_THRESHOLDS)).toBe('exhausted');
    expect(resetsAtOf(fiveZero)).toBe('2026-12-17T05:30:00Z');
    expect(zoneOf('Body', 'exhausted', false, 'five-hour')).toBe('clinic');
    expect(zoneOf('Head', 'exhausted', true, 'five-hour')).toBe('clinic');

    // 주간 0% · 5h 여유 → grave
    const weeklyZero = quota({ fiveHour: win('5h', 80, '2026-12-17T05:30:00Z'), weekly: win('weekly', 0, '2026-12-21T22:00:00Z') });
    expect(restKindOf(weeklyZero)).toBe('weekly');
    expect(conditionOf(weeklyZero, DEFAULT_THRESHOLDS)).toBe('exhausted');
    expect(resetsAtOf(weeklyZero)).toBe('2026-12-21T22:00:00Z');
    expect(zoneOf('Body', 'exhausted', false, 'weekly')).toBe('grave');
    expect(zoneOf('Head', 'exhausted', true, 'weekly')).toBe('grave');

    // 둘 다 0% → 주간 최우선(grave) 및 주간 초기화 시각 우선
    const bothZero = quota({ fiveHour: win('5h', 0, '2026-12-17T05:30:00Z'), weekly: win('weekly', 0, '2026-12-21T22:00:00Z') });
    expect(restKindOf(bothZero)).toBe('weekly');
    expect(conditionOf(bothZero, DEFAULT_THRESHOLDS)).toBe('exhausted');
    expect(resetsAtOf(bothZero)).toBe('2026-12-21T22:00:00Z');
    expect(zoneOf('Body', 'exhausted', false, 'weekly')).toBe('grave');

    // 5h 창이 없는 AI(Copilot 월간 창): 피곤·고열·소진(grave) 모두 유일한 weekly 창 기준
    const copilotTired = quota({ cli: 'copilot', fiveHour: null, weekly: win('monthly', 20, '2027-01-01T00:00:00Z') });
    expect(restKindOf(copilotTired)).toBe('none');
    expect(conditionOf(copilotTired, DEFAULT_THRESHOLDS)).toBe('tired');

    const copilotZero = quota({ cli: 'copilot', fiveHour: null, weekly: win('monthly', 0, '2027-01-01T00:00:00Z') });
    expect(restKindOf(copilotZero)).toBe('weekly');
    expect(conditionOf(copilotZero, DEFAULT_THRESHOLDS)).toBe('exhausted');
    expect(zoneOf('Body', 'exhausted', false, 'weekly')).toBe('grave');

    // source !== 'cli-live' && condition === 'exhausted' && 창 값 없음 → five-hour(clinic)
    const nonLiveExhausted = quota({ source: 'cli-plan-only', condition: 'exhausted', fiveHour: null, weekly: null });
    expect(restKindOf(nonLiveExhausted)).toBe('five-hour');
    expect(conditionOf(nonLiveExhausted, DEFAULT_THRESHOLDS)).toBe('exhausted');
    expect(zoneOf('Body', 'exhausted', false, 'five-hour')).toBe('clinic');
  });

  it('작업 완료, 유휴, standby에서도 비방전 Body는 자기 책상에 머문다', () => {
    const bodySession = { key: 'qa', title: 'QA', sessionId: 's-qa', role: { rank: 'Body' as const, dept: 'QA', cli: 'codex' as const, model: 'm', effort: 'high' as const } };
    const headSession = { key: 'pm', title: 'PM', sessionId: 's-pm', role: { rank: 'Head' as const, dept: 'PM', cli: 'agy' as const, model: 'm', effort: 'high' as const } };

    expect(botInfo(bodySession, undefined, 'EXITED', null, DEFAULT_GLOBAL_SETTINGS).zone).toBe('island');
    expect(botInfo(bodySession, undefined, 'IDLE_PROMPT', null, DEFAULT_GLOBAL_SETTINGS).zone).toBe('island');
    expect(botInfo(bodySession, undefined, 'BUSY', null, DEFAULT_GLOBAL_SETTINGS).zone).toBe('island');
    expect(botInfo(bodySession, undefined, 'AWAITING_USER_TUI', null, DEFAULT_GLOBAL_SETTINGS).zone).toBe('island');

    // 비방전 Head는 유휴 상태에서도 지휘실에 머문다.
    expect(botInfo(headSession, undefined, 'IDLE_PROMPT', null, DEFAULT_GLOBAL_SETTINGS).zone).toBe('war-room');

    // standby에서도 한도에 따라 책상, 보건실, 묘지로 배치한다.
    const clinicSnap = makeSnapshots({ codex: quota({ fiveHour: win('5h', 0), weekly: win('weekly', 50) }) });
    const graveSnap = makeSnapshots({ codex: quota({ fiveHour: win('5h', 50), weekly: win('weekly', 0) }) });
    expect(botInfo(bodySession, undefined, undefined, null, DEFAULT_GLOBAL_SETTINGS, true).zone).toBe('island');
    expect(botInfo(bodySession, undefined, undefined, clinicSnap, DEFAULT_GLOBAL_SETTINGS, true).zone).toBe('clinic');
    expect(botInfo(bodySession, undefined, undefined, graveSnap, DEFAULT_GLOBAL_SETTINGS, true).zone).toBe('grave');
  });

  it('OfficeView 정적 렌더에서 5개 구역 배치와 툴팁/aria-label 구역명·복구 예정 시각을 노출한다', () => {
    const fiveResetIso = '2026-12-17T05:30:00Z';
    const weeklyResetIso = '2026-12-21T22:00:00Z';
    const expectedFive = formatResetLabel(fiveResetIso, 'five-hour')!;
    const expectedWeekly = formatResetLabel(weeklyResetIso, 'weekly')!;

    const sessions = [
      { key: 'pm', title: 'PM', sessionId: 's-pm', role: { rank: 'Head' as const, dept: 'PM', cli: 'agy' as const, model: 'm', effort: 'high' as const } },
      { key: 'dev', title: '코어', sessionId: 's-dev', role: { rank: 'Body' as const, dept: '코어', cli: 'claude' as const, model: 'm', effort: 'high' as const } },
      { key: 'qa', title: 'QA', sessionId: 's-qa', role: { rank: 'Body' as const, dept: 'QA', cli: 'codex' as const, model: 'm', effort: 'high' as const } },
      { key: 'doc', title: '문서', sessionId: 's-doc', role: { rank: 'Body' as const, dept: '문서', cli: 'copilot' as const, model: 'm', effort: 'medium' as const } },
    ];
    const snaps = makeSnapshots({
      agy: quota({ cli: 'agy', fiveHour: win('5h', 80), weekly: win('weekly', 90) }),
      claude: quota({ cli: 'claude', fiveHour: win('5h', 0, fiveResetIso), weekly: win('weekly', 40, weeklyResetIso) }),
      codex: quota({ cli: 'codex', fiveHour: win('5h', 70), weekly: win('weekly', 80) }),
      copilot: quota({ cli: 'copilot', fiveHour: null, weekly: win('monthly', 0, weeklyResetIso) }),
    });

    const html = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: {},
        states: { pm: 'IDLE_PROMPT', dev: 'IDLE_PROMPT', qa: 'IDLE_PROMPT', doc: 'IDLE_PROMPT' },
        quota: snaps,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: null,

        onSelect: () => undefined,
      }),
    );

    expect(html).toContain('aria-label="PM · 지휘실 · 쌩쌩"');
    expect(html).toContain(`aria-label="코어 · 보건실 · 방전 · 복구 예정 ${expectedFive}"`);
    expect(html).toContain('aria-label="QA · 사무실 · 쌩쌩"');
    expect(html).not.toContain('휴게실');
    expect(html).toMatch(/<text[^>]*>보건 코너<\/text>/);
    expect(html).toMatch(/<text[^>]*>야외 묘지<\/text>/);
    expect(html).toContain('class="svg-confirm-board" role="button" tabindex="0" aria-label="컨펌함 열기"');
    expect(html).toContain(`aria-label="문서 · 묘지 · 방전 · 복구 예정 ${expectedWeekly}"`);
    expect(html).toContain(`<title>코어 · 보건실 · 방전 · 복구 예정 ${expectedFive}</title>`);
    expect(html).toContain(`<title>문서 · 묘지 · 방전 · 복구 예정 ${expectedWeekly}</title>`);
    // TASK-131: 5시간 소진 봇은 보건실 침대(rest-clinic·Zz), 주간/월간 소진 봇은 묘지 유령(rest-grave·묘비·유령)으로 렌더된다.
    expect(html).toContain('bot-claude tier-exhausted rest-clinic');
    expect(html).toContain('px-bed');
    expect(html).toContain('px-zz');
    expect(html).toContain('bot-copilot tier-exhausted rest-grave');
    expect(html).toContain('px-anim-tomb');
    expect(html).toContain('px-anim-ghost');
    expect(html).not.toContain('style=');
  });

  it('BotInspector 프로필 영역에 현재 위치 라벨과 소진 시 복구 예정 시각을 노출한다', () => {
    const fiveResetIso = '2026-12-17T05:30:00Z';
    const weeklyResetIso = '2026-12-21T22:00:00Z';
    const expectedFive = formatResetLabel(fiveResetIso, 'five-hour')!;
    const expectedWeekly = formatResetLabel(weeklyResetIso, 'weekly')!;

    const baseSession = {
      key: 'core',
      title: '코어 · Claude',
      sessionId: 's-core',
      role: { rank: 'Body' as const, dept: '코어', cli: 'claude' as const, model: 'sonnet', effort: 'high' as const },
    };
    const renderInspector = (q: CliQuotaPayload | undefined, zone?: 'war-room' | 'island' | 'clinic' | 'grave') =>
      renderToStaticMarkup(
        createElement(BotInspector, {
          session: baseSession,
          view: undefined,
          state: 'IDLE_PROMPT',
          quota: q,
          settings: DEFAULT_GLOBAL_SETTINGS,
          plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
          zone,
          onOpenChat: () => undefined,
          onModelSwitch: () => Promise.resolve(null),
          onClose: () => undefined,
        }),
      );

    const officeHtml = renderInspector(quota({ cli: 'claude', fiveHour: win('5h', 80), weekly: win('weekly', 80) }));
    expect(officeHtml).toContain('위치: 사무실');
    expect(officeHtml).not.toContain('style=');



    const clinicHtml = renderInspector(quota({ cli: 'claude', fiveHour: win('5h', 0, fiveResetIso), weekly: win('weekly', 50, weeklyResetIso) }));
    expect(clinicHtml).toContain(`위치: 보건실 · 복구 예정 ${expectedFive}`);

    const graveHtml = renderInspector(quota({ cli: 'claude', fiveHour: win('5h', 80, fiveResetIso), weekly: win('weekly', 0, weeklyResetIso) }));
    expect(graveHtml).toContain(`위치: 묘지 · 복구 예정 ${expectedWeekly}`);
  });
});
