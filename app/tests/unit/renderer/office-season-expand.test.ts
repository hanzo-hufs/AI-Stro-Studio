/**
 * TASK-221(DEC-324 · Q-229): 오피스 시즌 확장 1단계 — 설정·계약·이름표 숨김.
 * ① 새 시즌 3값이 스키마를 통과하고 모르는 값은 거부
 * ② 이름표 숨김 필드 없는 옛 설정이 false로 읽힘
 * ③ 날짜별 자동 시즌(8/14·8/17, 10/9, 설날 전날·당일·3일째·4일째, 음력 판별 실패 시 설날 건너뜀)
 * ④ 체크박스 켜고 끄기가 설정에 저장 · ⑤ 이름표 숨김 시 이름 글귀만 사라지고 말풍선·배지·숫자·접근성 이름은 남음 · ⑥ 기존 시즌 회귀·DEC-33
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// TASK-221: SSR에서 SettingsView의 '화면 · 2D 오피스 · 알림' 탭(tab 초기값 'quota' → 'display')을 열어 이름표 숨김 체크박스 2종을 확인한다.
// 그 밖의 훅은 원래대로 실행한다(기존 remote-approval.test.ts와 같은 방식).
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => react.useState(initial === 'quota' ? 'display' : initial),
  };
});
import type { GlobalAppSettings, OfficeSeasonMode } from '../../../contracts/ipc-channels';
import { IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import { drawOfficeSeason } from '../../../src/renderer/components/office/OfficeCanvas';
import { resolveSeason, seasonOfDate, seasonOptions, SEASON_LABEL, type ResolvedSeason } from '../../../src/renderer/logic/office-season';
import { computeOfficeScene } from '../../../src/renderer/logic/office-scene';
import { DEFAULT_GLOBAL_SETTINGS, mergeSettings, resolveOfficeLabelVisibility } from '../../../src/renderer/logic/settings';
import { GLOBAL_SETTINGS_SCHEMA, INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';
import { createGlobalSettings } from '../../../src/main/projects/global-settings';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const noop = () => undefined;
const on = (month: number, day: number, year = 2026) => new Date(year, month - 1, day, 12, 0, 0);
const auto = (month: number, day: number, year?: number) => resolveSeason(on(month, day, year), 'auto');

describe('TASK-221 REQ-1·REQ-2 계약 가산 · 메인 스키마', () => {
  const BASE = {
    theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
    quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
    fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
    notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
    defaultProjectsDir: '', terminalFontSize: 14,
  } as const;

  it('계약 2.22.0 이상 · 헤더에 TASK-221·DEC-324 가산 기록, 채널 수 변화 없음(이후 가산 버전 허용)', () => {
    // C-02는 가산 개정으로 버전이 계속 올라간다 — 2.22.0 이상의 의미체계(semver)면 통과하고, 2.22.0 변경 기록·타입 가산은 유지돼야 한다.
    const [major, minor, patch] = IPC_CONTRACT_VERSION.split('.').map(Number);
    // C-02 3.0.0(TASK-255 시점)처럼 주 버전이 올라가도 2.22.0 이상 계열이면 통과한다.
    expect(major! > 2 || (major === 2 && minor! >= 22)).toBe(true);
    expect(patch).toBeGreaterThanOrEqual(0);
    const contract = readFileSync(resolve(__dirname, '../../../contracts/ipc-channels.ts'), 'utf8');
    expect(contract).toMatch(/버전: \d+\.\d+\.\d+/);
    expect(contract).toMatch(/2\.22\.0 주요 변경 \(`DEC-324`/);
    expect(contract).toContain('TASK-221');
    expect(contract).toContain("officeHideBotNames?: boolean");
    expect(contract).toContain("officeHideRoomNames?: boolean");
    expect(contract).toContain("'liberation' | 'hangul' | 'seollal'");
    // UTF-8 무 BOM · LF
    const bytes = readFileSync(resolve(__dirname, '../../../contracts/ipc-channels.ts'));
    expect(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf).toBe(false);
    expect(bytes.includes(0x0d)).toBe(false);
  });

  it('새 시즌 3값(liberation·hangul·seollal)이 스키마를 통과하고 모르는 값은 거부', () => {
    for (const mode of ['liberation', 'hangul', 'seollal']) {
      expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ ...BASE, officeSeasonMode: mode }).success, mode).toBe(true);
      expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeSeasonMode: mode } }).success, mode).toBe(true);
    }
    expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ ...BASE, officeSeasonMode: 'monsoon' }).success).toBe(false);
    expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeSeasonMode: 'munhwa' } }).success).toBe(false);
  });

  it('이름표 숨김 2필드: 선택 불리언, 생략 시 false로 읽힘, 잘못된 타입 거부', () => {
    const parsed = GLOBAL_SETTINGS_SCHEMA.parse(BASE);
    expect(parsed.officeHideBotNames).toBe(false);
    expect(parsed.officeHideRoomNames).toBe(false);
    for (const next of [true, false]) {
      const ok = GLOBAL_SETTINGS_SCHEMA.parse({ ...BASE, officeHideBotNames: next, officeHideRoomNames: next });
      expect(ok.officeHideBotNames).toBe(next);
      expect(ok.officeHideRoomNames).toBe(next);
      expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeHideBotNames: next } }).success).toBe(true);
      expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeHideRoomNames: next } }).success).toBe(true);
    }
    for (const bad of ['true', 1, null]) {
      expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeHideBotNames: bad } }).success).toBe(false);
      expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { officeHideRoomNames: bad } }).success).toBe(false);
    }
  });

  it('렌더러 기본 설정·해석: 둘 다 false(표시), 비불리언·생략은 false', () => {
    expect(DEFAULT_GLOBAL_SETTINGS.officeHideBotNames).toBe(false);
    expect(DEFAULT_GLOBAL_SETTINGS.officeHideRoomNames).toBe(false);
    expect(resolveOfficeLabelVisibility(undefined)).toEqual({ botNames: false, roomNames: false });
    expect(resolveOfficeLabelVisibility({})).toEqual({ botNames: false, roomNames: false });
    expect(resolveOfficeLabelVisibility({ officeHideBotNames: true })).toEqual({ botNames: true, roomNames: false });
    expect(resolveOfficeLabelVisibility({ officeHideRoomNames: true })).toEqual({ botNames: false, roomNames: true });
    expect(mergeSettings(DEFAULT_GLOBAL_SETTINGS, { officeHideBotNames: true }).officeHideRoomNames).toBe(false);
    expect(mergeSettings(DEFAULT_GLOBAL_SETTINGS, { officeHideRoomNames: true }).officeHideRoomNames).toBe(true);
  });

  let dir: string | null = null;
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it('main global-settings: 새 필드 없는 옛 저장 파일을 false로 읽고, 체크박스 변경을 저장·재시작 후 유지', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'ai-stro-221-'));
    const store = createGlobalSettings({ userDataDir: dir });
    const initial = (await store.read()).settings;
    expect(initial.officeHideBotNames).toBe(false);
    expect(initial.officeHideRoomNames).toBe(false);

    // 옛 저장 파일(새 필드 없음) — 직접 JSON을 써서 읽는다.
    const { officeHideBotNames: _b, officeHideRoomNames: _r, ...legacy } = initial;
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ ...legacy, theme: 'paper' }));
    const readLegacy = await store.read();
    expect(readLegacy.settings.theme).toBe('paper');
    expect(readLegacy.settings.officeHideBotNames).toBe(false);
    expect(readLegacy.settings.officeHideRoomNames).toBe(false);

    // 켜고 끄기 저장.
    expect((await store.update({ patch: { officeHideBotNames: true } })).ok).toBe(true);
    expect((await store.update({ patch: { officeHideRoomNames: true } })).ok).toBe(true);
    const reopened = createGlobalSettings({ userDataDir: dir });
    expect((await reopened.read()).settings).toMatchObject({ theme: 'paper', officeHideBotNames: true, officeHideRoomNames: true });
    expect((await reopened.update({ patch: { officeHideBotNames: false } })).ok).toBe(true);
    expect((await reopened.read()).settings.officeHideBotNames).toBe(false);
    expect((await reopened.read()).settings.officeHideRoomNames).toBe(true);

    // 새 시즌 저장·유지.
    for (const mode of ['liberation', 'hangul', 'seollal'] as const) {
      expect((await reopened.update({ patch: { officeSeasonMode: mode } })).ok, mode).toBe(true);
      expect((await createGlobalSettings({ userDataDir: dir }).read()).settings.officeSeasonMode).toBe(mode);
    }
  });
});

describe('TASK-221 REQ-3 시즌 판별 확장', () => {
  it('라벨: 광복절 🇰🇷 · 한글날 🔤 · 설날 🧧', () => {
    expect(SEASON_LABEL.liberation).toBe('🇰🇷 광복절');
    expect(SEASON_LABEL.hangul).toBe('🔤 한글날');
    expect(SEASON_LABEL.seollal).toBe('🧧 설날');
  });

  it.each([
    [8, 13, 'summer'],
    [8, 14, 'liberation'],
    [8, 15, 'liberation'],
    [8, 16, 'liberation'],
    [8, 17, 'summer'],
    [10, 7, 'autumn'],
    [10, 8, 'hangul'],
    [10, 9, 'hangul'],
    [10, 10, 'hangul'],
    [10, 11, 'autumn'],
    [10, 19, 'autumn'],
    [10, 20, 'halloween'],
  ] as const)('광복절·한글날 경계 %i/%i → %s', (month, day, season) => {
    expect(auto(month, day)).toBe(season as ResolvedSeason);
  });

  it('설날(2026 음력 설 2/17): 전날(2/16)·당일(2/17)·2일째·3일째(2/19)는 설날, 4일째(2/20)는 겨울', () => {
    expect(auto(2, 15)).toBe('winter');
    expect(auto(2, 16)).toBe('seollal'); // 음력 12/29(설날 전날)
    expect(auto(2, 17)).toBe('seollal'); // 음력 1/1
    expect(auto(2, 18)).toBe('seollal'); // 음력 1/2
    expect(auto(2, 19)).toBe('seollal'); // 음력 1/3
    expect(auto(2, 20)).toBe('winter'); // 음력 1/4
  });

  it('설날(2025 음력 설 1/29): 전날(1/28)·당일·3일째(1/31)는 설날, 4일째(2/1)는 겨울', () => {
    expect(auto(1, 27, 2025)).toBe('winter');
    expect(auto(1, 28, 2025)).toBe('seollal');
    expect(auto(1, 29, 2025)).toBe('seollal');
    expect(auto(1, 31, 2025)).toBe('seollal');
    expect(auto(2, 1, 2025)).toBe('winter');
  });

  it('우선순위: 설날은 새해·겨울보다 앞선다 — 설날 기간의 1월 초·2월 기존 시즌 판별을 덮는다', () => {
    // 2025 설날(1/29)은 1/28~1/31 — 새해 기간(≤1/5)이 아니므로 다른 시즌과 겹치지 않는 대표 사례.
    expect(resolveSeason(on(1, 29, 2025), 'auto')).toBe('seollal');
    expect(resolveSeason(on(1, 29, 2025), 'newyear')).toBe('newyear'); // 수동 선택은 그대로
  });

  it('auto 라벨은 오늘 적용될 새 시즌을 정확히 표시한다', () => {
    expect(seasonOptions(on(8, 15))[0]).toEqual({ value: 'auto', label: '↻ 시즌 자동 (🇰🇷 광복절)' });
    expect(seasonOptions(on(10, 9))[0]).toEqual({ value: 'auto', label: '↻ 시즌 자동 (🔤 한글날)' });
    expect(seasonOptions(on(2, 17))[0]).toEqual({ value: 'auto', label: '↻ 시즌 자동 (🧧 설날)' });
  });

  it('음력 판별 실패 시 설날만 건너뛰고 다른 시즌 판별은 그대로(폴백)', () => {
    // 음력 판별 주입점(seasonOfDate)으로 실패(null)를 주면 설날만 건너뛴다.
    const failing = () => null;
    expect(() => seasonOfDate(on(2, 17), failing)).not.toThrow();
    expect(seasonOfDate(on(2, 17), failing)).toBe('winter'); // 설날 건너뜀 → 기존 겨울
    expect(seasonOfDate(on(2, 16), failing)).toBe('winter'); // 전날도 설날 아님
    expect(seasonOfDate(on(8, 15), failing)).toBe('liberation'); // 양력 시즌은 그대로
    expect(seasonOfDate(on(10, 9), failing)).toBe('hangul');
    expect(seasonOfDate(on(12, 14), failing)).toBe('christmas');
    expect(seasonOfDate(on(1, 1), failing)).toBe('newyear');
    // 주입점 null(Intl 사용 불가 가정)도 같은 폴백.
    expect(seasonOfDate(on(2, 17), null)).toBe('winter');
    expect(seasonOfDate(on(8, 15), null)).toBe('liberation');
    // 정상 주입점(기본 lunarOf)은 설날을 판별한다.
    expect(seasonOfDate(on(2, 17))).toBe('seollal');
  });

  it('기존 시즌 회귀: 기존 기간·동작 불변(수동 선택 고정 포함)', () => {
    for (const [m, d, s] of [[12, 30, 'newyear'], [1, 5, 'newyear'], [1, 6, 'winter'], [3, 1, 'spring'], [6, 1, 'summer'], [9, 1, 'autumn'], [10, 20, 'halloween'], [11, 2, 'halloween'], [11, 3, 'autumn'], [12, 10, 'christmas'], [12, 28, 'christmas'], [12, 29, 'winter']] as const) {
      expect(auto(m, d), `${m}/${d}`).toBe(s);
    }
    const manual: ResolvedSeason[] = ['default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal'];
    for (const mode of manual) expect(resolveSeason(on(12, 14), mode)).toBe(mode);
  });
});

describe('TASK-221 REQ-4 새 시즌 빈 자리', () => {
  const scene = computeOfficeScene('startup', [{ key: 'h', zone: 'war-room', working: true, active: true }]);
  const colorsOf = (season: ResolvedSeason) => {
    const colors: string[] = [];
    drawOfficeSeason((x, y, w, h, c) => colors.push(c), season, scene);
    return colors;
  };

  it('새 시즌 3종(광복절·한글날·설날)은 C3 정본 장식을 rgb/rgba로 그린다', () => {
    for (const season of ['liberation', 'hangul', 'seollal'] as const) {
      expect(() => colorsOf(season), season).not.toThrow();
      const colors = colorsOf(season);
      expect(colors.length, season).toBeGreaterThan(20);
      for (const c of colors) expect(c).toMatch(/^rgba?\(/);
    }
  });

  it('기존 시즌 7종 장식은 그대로 그린다', () => {
    for (const season of ['spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear'] as const) {
      expect(colorsOf(season).length, season).toBeGreaterThan(30);
    }
  });
});

describe('TASK-221 REQ-5 이름표 숨김 체크박스·동작', () => {
  const settings = (over: Partial<GlobalAppSettings> = {}): GlobalAppSettings => ({ ...DEFAULT_GLOBAL_SETTINGS, ...over });
  const role = (rank: 'Head' | 'Body', dept: string) => ({ rank, dept, cli: 'codex' as const, model: 'm', effort: 'high' as const });
  const sessions = [
    { key: 'role-0', title: '지휘실 · Codex', sessionId: 's-0', role: role('Head', '지휘실') },
    { key: 'role-1', title: 'QA팀 · Codex', sessionId: 's-1', role: role('Body', 'QA팀') },
  ];
  const renderOffice = (over: Partial<GlobalAppSettings> = {}, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(OfficeView, {
    sessions,
    chats: {},
    states: { 'role-0': 'AWAITING_USER_TUI', 'role-1': 'IDLE_PROMPT' },
    quota: DEMO_QUOTA,
    settings: settings(over),
    theme: 'nocturne',
    selectedKey: null,
    onSelect: noop,
    ...extra,
  }));

  it('기본(꺼짐): 캐릭터 이름표와 호실 이름표·컨펌 보드 글귀가 보인다', () => {
    const html = renderOffice();
    expect(html).toContain('class="svg-name-text"');
    expect(html).toContain('>QA팀</text>');
    expect(html).toContain('>지휘실</text>');
    expect(html).toContain('>아틀리에 스튜디오</text>');
    expect(html).toContain('>보건 코너</text>');
    expect(html).toContain('>충전 정원</text>');
    expect(html).toContain('>📋 컨펌 보드</text>');
  });

  it('캐릭터 이름표 숨김: 이름 글귀(svg-name-text·이름표)만 사라지고 상태 말풍선·접근성 이름(aria-label)은 남는다', () => {
    const html = renderOffice({ officeHideBotNames: true });
    expect(html).not.toContain('svg-name-text');
    expect(html).not.toContain('svg-name-bg');
    expect(html).not.toContain('>QA팀</text>');
    // 상태 말풍선(승인 대기)과 접근성 이름은 그대로 — 이름표는 aria-label 안에 남는다.
    expect(html).toContain('💬 승인?');
    expect(html).toMatch(/aria-label="QA팀 · Codex[^"]*"/);
    expect(html).toMatch(/aria-label="[^"]*승인 대기[^"]*"/);
    // 호실 이름표·컨펌 보드 숫자·글귀는 그대로.
    expect(html).toContain('>아틀리에 스튜디오</text>');
    expect(html).toContain('svg-board-num');
  });

  it('호실 이름표 숨김: 지휘실·사무실·보건실·묘지·컨펌 보드 글귀만 사라지고 캐릭터 이름표·컨펌 보드 숫자·접근성 라벨은 남는다', () => {
    const html = renderOffice({ officeHideRoomNames: true });
    // 호실·컨펌 보드 글귀(svg-tag-text)만 사라진다. (캐릭터 이름표 '지휘실'은 Head 부서명이라 svg-name-text로 남는다.)
    expect(html).not.toContain('svg-tag-text');
    expect(html).not.toContain('>2F 개발 1팀</text>');
    expect(html).not.toContain('>3F 보건실</text>');
    expect(html).not.toContain('>충전 정원</text>');
    expect(html).not.toContain('>📋 컨펌 보드</text>');
    // 캐릭터 이름표·말풍선·컨펌 보드 숫자·접근성 이름은 그대로.
    expect(html).toContain('svg-name-text');
    expect(html).toContain('>QA팀</text>');
    expect(html).toContain('>지휘실</text>'); // Head 캐릭터 이름표는 유지
    expect(html).toContain('💬 승인?');
    expect(html).toContain('svg-board-num');
    expect(html).toContain('class="svg-confirm-board" role="button" tabindex="0" aria-label="컨펌함 열기"');
    // 방 태그 래퍼(svg-zone-tag)는 남아 좌표 계산은 유지되나 글귀는 없다.
    expect(html).not.toContain('svg-tag-bg');
  });

  it('캐릭터 이름표를 숨겨도 상태 배지(한도·컨디션)·완료/승인 말풍선은 남는다', () => {
    const html = renderOffice({ officeHideBotNames: true, officeHideRoomNames: true });
    expect(html).toContain('svg-cond-bg');
    expect(html).toContain('💬 승인?');
    // 이름 글귀 없음.
    expect(html).not.toContain('svg-name-text');
    expect(html).not.toContain('svg-tag-text');
  });

  it('오피스 분위기 창(OfficeView)에 체크박스 2개가 있고, 체크 변경 시 설정을 저장한다(settings:global-update)', () => {
    const source = src('components/office/OfficeView.tsx');
    expect(source).toContain('캐릭터 이름표 숨기기');
    expect(source).toContain('호실 이름표 숨기기');
    expect(source).toContain('toggleHideBotNames(e.target.checked)');
    expect(source).toContain('toggleHideRoomNames(e.target.checked)');
    expect(source).toContain('officeHideBotNames: checked');
    expect(source).toContain('officeHideRoomNames: checked');
    expect(source).toContain("ipc.invoke('settings:global-update', { patch })");
    // 팝오버가 열렸을 때만 렌더된다(기존 phase2 테스트와 동일 구조). 닫힌 초기 SSR에는 체크박스가 없다.
    expect(renderOffice()).not.toContain('캐릭터 이름표 숨기기');
  });

  it('설정 ③(SettingsView)에 체크박스 2개 — 화면 탭 SSR(기본 꺼짐 · 켜짐 시 checked), save({...})로 저장', () => {
    const renderSettings = (over: Partial<GlobalAppSettings> = {}) => {
      const global: GlobalData = {
        settings: settings(over), quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
        refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
        shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
      };
      return renderToStaticMarkup(createElement(SettingsView, {
        policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global, projectId: 'demo', initialTab: 'display', onTheme: noop, onPolicy: noop, onOpenSetup: noop,
      }));
    };
    const off = renderSettings();
    expect(off).toContain('캐릭터 이름표 숨기기');
    expect(off).toContain('호실 이름표 숨기기');
    // 기본 꺼짐: 두 체크박스가 unchecked로 렌더된다. 라벨 문구 뒤에 이어지는 <input>까지 잘라 확인한다.
    const box = (html: string, label: string) => {
      const at = html.indexOf(label);
      return at < 0 ? '' : html.slice(at, at + 500);
    };
    expect(box(off, '캐릭터 이름표 숨기기')).toContain('type="checkbox"');
    expect(box(off, '캐릭터 이름표 숨기기')).not.toContain('checked=""');
    expect(box(off, '호실 이름표 숨기기')).toContain('type="checkbox"');
    expect(box(off, '호실 이름표 숨기기')).not.toContain('checked=""');
    const onHtml = renderSettings({ officeHideBotNames: true, officeHideRoomNames: true });
    expect(box(onHtml, '캐릭터 이름표 숨기기')).toContain('checked=""');
    expect(box(onHtml, '호실 이름표 숨기기')).toContain('checked=""');
    const source = src('components/views/SettingsView.tsx');
    expect(source).toContain('save({ officeHideBotNames: e.target.checked })');
    expect(source).toContain('save({ officeHideRoomNames: e.target.checked })');
  });

  it('새 시즌 3종 select 옵션이 오피스 분위기 창·설정에 나온다(seasonOptions)', () => {
    const labels = seasonOptions(on(8, 15)).map((o) => o.label);
    for (const label of ['🇰🇷 광복절', '🔤 한글날', '🧧 설날']) expect(labels).toContain(label);
  });
});

describe('TASK-221 DEC-33', () => {
  it('office.css 추가분 HEX 0건, 수정 TSX/TS 인라인 style= 0건', () => {
    const css = src('styles/office.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.office-theme-check');
    expect(css).toContain('.office-label-settings');
    for (const file of ['components/office/OfficeView.tsx', 'components/views/SettingsView.tsx', 'logic/office-season.ts', 'logic/settings.ts', 'components/office/season-art.ts']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
      expect(src(file), file).not.toMatch(/\sstyle=\{\{/);
    }
  });
});
