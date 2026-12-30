import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CliQuotaPayload, GlobalAppSettings } from '../../../contracts/ipc-channels';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { GuideView } from '../../../src/renderer/components/views/GuideView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import { pctBucket, pctClass } from '../../../src/renderer/logic/gauge';
import { applyOverrides, effectivePlan, needsFallback, planBadge, planIdFor, prefillPlans, quotaStatus, withOverride, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import {
  DEFAULT_GLOBAL_SETTINGS,
  SETTINGS_TABS,
  TERMINAL_FONT_RANGE,
  clampFontSize,
  mergeSettings,
  normalizeThresholds,
} from '../../../src/renderer/logic/settings';
import { DEFAULT_PLANS } from '../../../src/renderer/logic/wizard';

function quota(partial: Partial<CliQuotaPayload>): CliQuotaPayload {
  return {
    cli: 'claude',
    detectedAt: '2026-12-14T07:00:00Z',
    installed: true,
    loggedIn: true,
    detectedPlan: null,
    rawPlanLabel: null,
    fiveHour: null,
    weekly: null,
    condition: 'fresh',
    source: 'cli-live',
    error: null,
    ...partial,
  };
}

describe('앱 전역 설정 — 전역 12개 카테고리(TASK-258 · TASK-298 · TASK-461 · TASK-503 · TASK-672 · TASK-676 · TASK-696) · 기본값(DEC-44)', () => {
  it('전역 12개 카테고리 순서·ID·힌트(1번째 helper, 9번째 remote-pc, 11번째 labs, 12번째 guide)', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(['helper', 'quota', 'dispatch', 'security', 'away', 'display', 'system', 'remote-host', 'remote-pc', 'plugins', 'labs', 'guide']);
    expect(SETTINGS_TABS.map((t) => t.label)).toEqual([
      '설정 도우미',
      'AI 요금제 · API',
      '배정 · 권한대행',
      '보안 · 기본 권한',
      '자리비움',
      '화면 · 오피스 · 알림',
      '시스템 · CLI · 업데이트',
      '원격 호스트 · 모바일',
      '다른 PC 연결 (PC ↔ PC)',
      '플러그인 관리',
      '실험실',
      '사용 가이드',
    ]);
    expect(SETTINGS_TABS.map((t) => t.hint)).toEqual([
      'CLI 설치 · 로그인 · API 키 · 초기 안내',
      '6-AI 구독 · 한도 감지 · API 토큰',
      '자동 배정 · 모델 추천 · 딥리서치 · 권한대행',
      '기본 편집 권한 · AI 안전 심사 · 조작 · 개발자 모드',
      '화면보호기·잠금 자동 감지 · 유휴 대기',
      '테마 · 글꼴 · 2D 오피스 · 알림',
      'CLI 진단 · 기본 폴더 · 업데이트 · 로컬 AI',
      'Cloudflare 터널 · QR 페어링 · Android 화면',
      '노트북·보조 PC에서 집 메인 PC 접속 · 연결 해제',
      '전역 플러그인 다운로드 · PC 불러오기 · ON/OFF',
      '커스텀 테마 · 용어 도우미 · 드라이브 백업 · Claude Code Mode',
      '시작 가이드 · 제품 사용설명서',
    ]);
  });

  it('SettingsView guide 탭은 지연 로딩된 GuideView를 Suspense로 감싸고, GuideView는 embedded로 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global: {
          settings: DEFAULT_GLOBAL_SETTINGS,
          quota: DEMO_QUOTA,
          probedAt: null,
          probing: false,
          error: null,
          bgStatusMap: {},
          refreshBgStatus: () => undefined,
          updateSettings: () => Promise.resolve(null),
          shutdownProgress: null,
          startShutdown: () => Promise.resolve(false),
          cancelShutdown: () => Promise.resolve(false),
          probe: () => Promise.resolve(true),
        },
        projectId: 'demo',
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
        initialTab: 'guide',
      }),
    );
    // lazy GuideView는 동기 SSR(renderToStaticMarkup)에서 Suspense 폴백을 렌더한다.
    expect(html).toContain('사용 가이드를 불러오는 중입니다.');
    const guideHtml = renderToStaticMarkup(createElement(GuideView, { embedded: true }));
    expect(guideHtml).toContain('class="page guide-page is-embedded"');
    expect(guideHtml).toContain('data-guide-section="chapter-1"');
  });

  it('기본값: 오피스 시작, 자동 시간대, 2fps, 피곤 30 · 고열 15, 초고비용 자동 추천 차단', () => {
    expect(DEFAULT_GLOBAL_SETTINGS).toMatchObject({
      defaultStartView: 'office',
      officeTimeMode: 'auto',
      officeAnimation: '2fps',
      quotaTiredMaxPct: 30,
      quotaOverheatedMaxPct: 15,
      allowAutoRecommendHighCost: false,
      notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
    });
  });

  it('DEC-60: 기본 편집 권한 모드는 능동적 처리, 권한대행 설정은 완전한 객체로 저장되고 부분 변경이 다른 설정을 지우지 않는다', () => {
    expect(DEFAULT_GLOBAL_SETTINGS.defaultPermissionMode).toBe('proactive');
    const next = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { defaultPermissionMode: 'proactive', headFailover: { ...DEFAULT_GLOBAL_SETTINGS.headFailover!, takeoverMode: 'manual', handoverRecentTurns: 5 } });
    expect(next.defaultPermissionMode).toBe('proactive');
    expect(next.headFailover).toMatchObject({ enabled: true, takeoverMode: 'manual', autoReturnOnRecovery: true, handoverRecentTurns: 5 });
    expect(next.headFailover?.candidatePriority).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    // 다른 키만 바꾸면 권한 설정은 그대로다.
    expect(mergeSettings(next, { officeAnimation: 'static' }).defaultPermissionMode).toBe('proactive');
  });

  it('부분 변경은 알림 설정까지 얕게 합친다', () => {
    const next = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { notifications: { ...DEFAULT_GLOBAL_SETTINGS.notifications, onQuotaAlert: false }, officeAnimation: 'static' });
    expect(next.notifications).toEqual({ onApproval: true, onReportComplete: true, onQuotaAlert: false });
    expect(next.officeAnimation).toBe('static');
    expect(next.quotaTiredMaxPct).toBe(30);
  });

  it('임계값은 정수로 맞추고 1 ≤ 고열 < 피곤 ≤ 99 를 지키지 않으면 거부한다', () => {
    expect(normalizeThresholds(40.6, 10.2)).toEqual({ ok: true, quotaTiredMaxPct: 41, quotaOverheatedMaxPct: 10 });
    expect(normalizeThresholds(15, 15).ok).toBe(false);
    expect(normalizeThresholds(10, 20).ok).toBe(false);
    expect(normalizeThresholds(100, 10).ok).toBe(false);
    expect(normalizeThresholds(30, 0).ok).toBe(false);
    expect(normalizeThresholds(Number.NaN, 10).ok).toBe(false);
  });

  it('비상 터미널 글자 크기는 범위 안으로 자른다', () => {
    expect(TERMINAL_FONT_RANGE).toEqual({ min: 10, max: 24 });
    expect(clampFontSize(8)).toBe(10);
    expect(clampFontSize(30)).toBe(24);
    expect(clampFontSize(13.4)).toBe(13);
  });
});

describe('요금제 · 한도 자동 감지 상태(탭 1)', () => {
  it('설치·로그인·감지 출처에 따라 상태 문구를 정한다', () => {
    expect(quotaStatus(undefined).label).toBe('감지 전');
    expect(quotaStatus(quota({ installed: false, source: 'unavailable' }))).toEqual({ label: '미설치', tone: 'muted' });
    expect(quotaStatus(quota({ loggedIn: false, source: 'unavailable' }))).toEqual({ label: '로그인 필요', tone: 'warn' });
    expect(quotaStatus(quota({ source: 'unavailable', error: 'timeout' }))).toEqual({ label: '감지 불가', tone: 'err' });
    expect(quotaStatus(quota({ source: 'cli-plan-only', detectedPlan: 'max' }))).toEqual({ label: '요금제만 감지', tone: 'run' });
    expect(quotaStatus(quota({ source: 'cli-live', detectedPlan: 'max' }))).toEqual({ label: '실시간 감지', tone: 'done' });
  });

  it('미설치 · 감지 불가 · 요금제 미확인이면 폴백 드롭다운을 보인다', () => {
    expect(needsFallback(undefined)).toBe(true);
    expect(needsFallback(quota({ installed: false }))).toBe(true);
    expect(needsFallback(quota({ source: 'unavailable' }))).toBe(true);
    expect(needsFallback(quota({ detectedPlan: null }))).toBe(true);
    expect(needsFallback(quota({ detectedPlan: 'max' }))).toBe(false);
  });

  it('감지한 요금제 id가 카탈로그에 있을 때만 받아들인다', () => {
    expect(planIdFor('claude', 'max')).toBe('max');
    expect(planIdFor('codex', 'pro_200')).toBe('pro_200');
    expect(planIdFor('gemini', 'ultra_20x')).toBe('ultra_20x');
    expect(planIdFor('claude', 'enterprise')).toBeNull();
    expect(planIdFor('codex', null)).toBeNull();
  });

  it('마법사 2단계 요금제를 감지 결과로 미리 채운다(agy → gemini)', () => {
    const r = prefillPlans(DEFAULT_PLANS, {
      claude: quota({ cli: 'claude', detectedPlan: 'ultra' }),
      codex: quota({ cli: 'codex', detectedPlan: 'unknown-tier' }),
      agy: quota({ cli: 'agy', detectedPlan: 'free' }),
      copilot: quota({ cli: 'copilot', detectedPlan: null }),
    });
    expect(r.plans).toEqual({ claude: 'ultra', codex: DEFAULT_PLANS.codex, gemini: 'free', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' });
    expect(r.detected).toEqual(['claude', 'gemini']);
    expect(prefillPlans(DEFAULT_PLANS, null)).toEqual({ plans: DEFAULT_PLANS, detected: [], uninstalled: [] });
  });
});

describe('DEC-48 A-2 요금제 수동 보정(planOverrides)', () => {
  const settings = (planOverrides: GlobalAppSettings['planOverrides']): GlobalAppSettings => ({ ...DEFAULT_GLOBAL_SETTINGS, planOverrides });
  const stale = { claude: quota({ cli: 'claude', detectedPlan: 'pro' }) } as unknown as QuotaSnapshots;

  it('우선순위: 수동 보정 > 자동 감지 > 전역 폴백', () => {
    expect(effectivePlan('claude', stale, settings({ claude: 'max' }))).toEqual({ planId: 'max', source: 'override' });
    expect(effectivePlan('claude', stale, settings({}))).toEqual({ planId: 'pro', source: 'auto' });
    expect(effectivePlan('codex', stale, settings(undefined))).toEqual({ planId: DEFAULT_PLANS.codex, source: 'fallback' });
    expect(effectivePlan('claude', null, settings(undefined))).toEqual({ planId: DEFAULT_PLANS.claude, source: 'fallback' });
  });

  it('카탈로그에 없는 보정값은 무시하고, 미설치는 disabled(보정이 있으면 보정이 우선)', () => {
    expect(effectivePlan('claude', stale, settings({ claude: 'enterprise' as never }))).toEqual({ planId: 'pro', source: 'auto' });
    const missing = { claude: quota({ installed: false, source: 'unavailable' }) } as unknown as QuotaSnapshots;
    expect(effectivePlan('claude', missing, settings(undefined))).toEqual({ planId: 'disabled', source: 'auto' });
    expect(effectivePlan('claude', missing, settings({ claude: 'max' }))).toEqual({ planId: 'max', source: 'override' });
  });

  it('자동 감지 따름: 해당 AI의 보정 키를 지운다', () => {
    const next = withOverride({ claude: 'max', codex: 'go' }, 'claude', null);
    expect(next).toEqual({ codex: 'go' });
    expect('claude' in next).toBe(false);
    expect(withOverride(undefined, 'copilot', 'pro')).toEqual({ copilot: 'pro' });
  });

  it('applyOverrides는 유효한 보정만 덮어쓴다', () => {
    expect(applyOverrides(DEFAULT_PLANS, { claude: 'ultra', codex: 'nope' as never })).toEqual({ ...DEFAULT_PLANS, claude: 'ultra' });
    expect(applyOverrides(DEFAULT_PLANS, undefined)).toEqual(DEFAULT_PLANS);
  });

  it('마법사 미리 채우기는 낡은 CLI 캐시 대신 보정값을 쓰고, 감지 목록에서 뺀다', () => {
    const r = prefillPlans(DEFAULT_PLANS, stale, { claude: 'ultra' });
    expect(r.plans.claude).toBe('ultra');
    expect(r.detected).toEqual([]);
    expect(prefillPlans(DEFAULT_PLANS, null, { copilot: 'pro' }).plans.copilot).toBe('pro');
  });

  it('카드 배지: 직접 고르지 않은 보정 AI는 "수동 보정"', () => {
    expect(planBadge(quota({}), false, true)).toMatchObject({ kind: 'override', label: '수동 보정' });
    expect(planBadge(quota({ installed: false }), false, true).kind).toBe('uninstalled');
  });
});

describe('DEC-48 A-2 · DEC-217 설정 탭 1 — AI당 요금제 드롭다운 1개', () => {
  const render = (planOverrides: GlobalAppSettings['planOverrides']) =>
    renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global: {
          settings: { ...DEFAULT_GLOBAL_SETTINGS, planOverrides },
          quota: DEMO_QUOTA,
          probedAt: null,
          probing: false,
          error: null,
          bgStatusMap: {},
          refreshBgStatus: () => undefined,
          updateSettings: () => Promise.resolve(null),
          shutdownProgress: null,
          startShutdown: () => Promise.resolve(false),
          cancelShutdown: () => Promise.resolve(false),
          probe: () => Promise.resolve(true),
        },
        projectId: 'demo',
        initialTab: 'quota',
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
      }),
    );

  it('자동 감지가 정상이어도 5개 AI 모두 요금제 드롭다운이 1개씩만 있고, 구독형 4종만 "자동 감지 따름"이 있다(딥시크 = 종량제는 자동 활성화 금지)', () => {
    const html = render(undefined);
    expect(html.match(/<select id="[^"]*-plan-(claude|codex|gemini|copilot|deepseek|grok)"/g)).toHaveLength(6);
    expect(html.match(/자동 감지 따름/g)).toHaveLength(4);
    expect(html).toContain('<th>요금제 설정</th>');
    expect(html).not.toContain('폴백 요금제(감지 불가 시)'); // 이중 드롭다운(수동 보정 + 폴백) 제거
    expect(html).not.toContain('요금제 수동 보정');
    expect(html).not.toContain('>수동 보정</span>');
  });

  it('딥시크 드롭다운은 종량제/비활성화만 보이고 현재 적용값이 선택된다', () => {
    const on = renderToStaticMarkup(createElement(SettingsView, {
      policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne',
      global: { settings: { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: { ...DEFAULT_GLOBAL_SETTINGS.fallbackPlans, deepseek: 'pay-as-you-go' } }, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {}, refreshBgStatus: () => undefined, updateSettings: () => Promise.resolve(null), shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true) },
      projectId: 'demo', initialTab: 'quota', onTheme: () => undefined, onPolicy: () => undefined, onOpenSetup: () => undefined,
    }));
    const select = /<select id="[^"]*-plan-deepseek"[^>]*>([\s\S]*?)<\/select>/.exec(on)?.[1] ?? '';
    expect(select.match(/<option /g)).toHaveLength(2);
    expect(select).not.toContain('자동 감지 따름');
    expect(select).toMatch(/<option value="pay-as-you-go" selected[^>]*>DeepSeek 종량제/);
    const off = render(undefined);
    expect(/<select id="[^"]*-plan-deepseek"[^>]*>([\s\S]*?)<\/select>/.exec(off)?.[1]).toMatch(/<option value="disabled" selected/);
  });

  it('요금제 칸은 effectivePlan 결과를 보인다(감지 불가 → 폴백 요금제 + "폴백 적용")', () => {
    const html = render(undefined);
    // DEMO_QUOTA는 4사 모두 감지되므로 폴백 표시가 없다.
    expect(html).not.toContain('폴백 적용');
    const blind = renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global: { settings: DEFAULT_GLOBAL_SETTINGS, quota: null, probedAt: null, probing: false, error: null, bgStatusMap: {}, refreshBgStatus: () => undefined, updateSettings: () => Promise.resolve(null), shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true) },
        projectId: 'demo',
        initialTab: 'quota',
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
      }),
    );
    expect(blind.match(/폴백 적용/g)).toHaveLength(4);
  });

  it('보정한 AI는 보정값이 선택되고 "수동 보정" 배지가 붙는다', () => {
    const html = render({ claude: 'ultra' });
    expect(html).toContain('>수동 보정</span>');
    expect(html).toMatch(/<option value="ultra" selected[^>]*>Claude Ultra/);
  });
});

describe('CSP 안전 게이지(style 속성 없이 5% 단위 클래스)', () => {
  it('0~100을 5 단위로 반올림하고 범위를 벗어나면 자른다', () => {
    expect(pctBucket(0)).toBe(0);
    expect(pctBucket(2.4)).toBe(0);
    expect(pctBucket(2.5)).toBe(5);
    expect(pctBucket(63)).toBe(65);
    expect(pctBucket(140)).toBe(100);
    expect(pctBucket(-5)).toBe(0);
    expect(pctBucket(Number.NaN)).toBe(0);
    expect(pctClass(47)).toBe('pct-45');
  });
});

const RENDERER_DIR = resolve(__dirname, '../../../src/renderer');

function listFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

describe('C-02 v2.0.0 · CSP(DEC-33) 정적 점검', () => {
  it('렌더러 어디에도 폐지된 readable:event 채널·ReadableTurnEvent가 남아 있지 않다', () => {
    const offenders = listFiles(RENDERER_DIR, ['.ts', '.tsx']).filter((f) => /readable:event|ReadableTurnEvent|ReadableLevel/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('JSX 인라인 style 속성을 쓰지 않는다(style-src-attr none)', () => {
    const offenders = listFiles(RENDERER_DIR, ['.tsx']).filter((f) => /\bstyle=\{/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('게이지 클래스 pct-0 ~ pct-100이 CSS에 모두 정의돼 있다', () => {
    const css = listFiles(RENDERER_DIR, ['.css']).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (let n = 0; n <= 100; n += 5) expect(css).toContain(`.pct-${n} `);
  });
});
