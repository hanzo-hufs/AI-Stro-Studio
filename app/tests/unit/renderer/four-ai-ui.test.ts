/**
 * DEC-47(TASK-034 REQ-2~4): 4-AI 화면 — 사이드바 밸런스 · 첫 실행 설치 · 설정 탭 1 · 봇 인스펙터를 서버 렌더로 확인한다.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, GlobalAppSettings, PersonalPlansConfig, ProjectSummary, SetupDiagnoseResult } from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { FirstRunSetup } from '../../../src/renderer/components/setup/FirstRunSetup';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import { recommendDispatchEffort, recommendDispatchModel, roleForTask } from '../../../src/renderer/logic/dispatch';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import type { QuotaSnapshots } from '../../../src/renderer/logic/quota';

const noop = () => undefined;

function snap(partial: Partial<CliQuotaPayload>): CliQuotaPayload {
  return { ...DEMO_QUOTA.claude, ...partial };
}

const PROJECT = (plans: PersonalPlansConfig): ProjectSummary => ({
  id: 'p1',
  name: 'DEMO',
  initials: 'DEM',
  dirPath: 'C:\\Dev\\DEMO',
  kitVersion: 'v1.0',
  orgPreset: 'B',
  plans,
  roles: [],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-14T00:00:00Z',
});

function sidebar(plans: PersonalPlansConfig, quota: QuotaSnapshots | null): string {
  return renderToStaticMarkup(
    createElement(OrgSidebar, {
      project: PROJECT(plans),
      sessions: [],
      states: {},
      quota,
      activeKey: null,
      view: 'office',
      pendingCount: 0,
      previewCount: 0,
      estop: false,
      dryRun: true,
      onSession: noop,
      onView: noop,
      onApprovals: noop,
      onPreview: noop,
      onEstop: noop,
    }),
  );
}

describe('REQ-3 사이드바 AI 잔여 한도(4-AI)', () => {
  it('오케스트레이션 항목은 통합 컨펌함 · 라이브러리 · 설정만 보인다', () => {
    const html = sidebar({ claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' }, DEMO_QUOTA);
    expect(html).toContain('통합 컨펌함');
    expect(html).toContain('라이브러리');
    expect(html).toContain('설정');
    expect(html).not.toContain('현황판 · 대기열');
    expect(html).not.toContain('활동 기록');
  });

  it('4개 AI 행을 모두 보이고, 꺼진 AI는 문구로 자리를 지킨다', () => {
    const html = sidebar({ claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' }, DEMO_QUOTA);
    for (const name of ['Claude', 'Codex', 'Gemini', 'Copilot']) expect(html).toContain(`>${name}</span>`);
    expect(html).toContain('4-AI');
    expect(html).toContain('fill-copilot');
    // 월간 한도 64% 남음이 그대로 표시된다.
    expect(html).toContain('64%');
  });

  it('3-AI 저장 프로젝트(copilot 미지정)는 Copilot이 "사용 안 함", 미설치면 "미설치"', () => {
    const legacy: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro' };
    const html = sidebar(legacy, null);
    expect(html).toContain('3-AI');
    expect(html).toContain('사용 안 함');
    expect(html).not.toContain('fill-copilot');
    const missing = sidebar(legacy, { ...DEMO_QUOTA, copilot: snap({ cli: 'copilot', installed: false, loggedIn: null, source: 'unavailable' }) });
    expect(missing).toContain('미설치');
  });
});

describe('REQ-2 첫 실행 설치 마법사 — 4번째 도구', () => {
  it('GitHub Copilot CLI 행과 로그인 버튼을 보인다', () => {
    const html = renderToStaticMarkup(createElement(FirstRunSetup, { initial: DEMO_DIAGNOSE, onDiagnosed: noop, onEnter: noop }));
    expect(html).toContain('GitHub Copilot CLI');
    expect(html).toContain('무료/학생 무료 시작 가능');
    // 데모 진단은 copilot이 설치 + 로그인된 상태라 "다시 열기" 문구다.
    expect(html).toContain('초기 동의 · 로그인 다시 열기');
    expect(html).toContain('1.0.125');
  });

  it('무료 시작 안내에 Copilot이 들어간다(C-02 v2.3.0 readyForFreeStart)', () => {
    const html = renderToStaticMarkup(createElement(FirstRunSetup, { initial: { ...DEMO_DIAGNOSE, readyForFreeStart: false }, onDiagnosed: noop, onEnter: noop }));
    expect(html).toContain('무료 CLI 1개(Gemini · Codex · Copilot 중 하나)');
    expect(html).toContain('Git과 Gemini · Codex · Copilot 중 하나가 필요합니다.');
  });

  it('미설치면 자동 설치 버튼이 나온다', () => {
    const diag: SetupDiagnoseResult = {
      ...DEMO_DIAGNOSE,
      tools: DEMO_DIAGNOSE.tools.map((t) => (t.id === 'copilot' ? { ...t, installed: false, version: null, loggedIn: null } : t)),
    };
    const html = renderToStaticMarkup(createElement(FirstRunSetup, { initial: diag, onDiagnosed: noop, onEnter: noop }));
    expect(html.match(/자동 설치/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

function globalData(quota: QuotaSnapshots | null, settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS): GlobalData {
  return {
    settings,
    quota,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
}

describe('REQ-4 설정 탭 1 — Copilot 행', () => {
  const render = (g: GlobalData) =>
    renderToStaticMarkup(createElement(SettingsView, { policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: g, projectId: 'demo', initialTab: 'quota', onTheme: noop, onPolicy: noop, onOpenSetup: noop }));

  it('감지된 요금제 · 월간 프리미엄 한도 · 초기화 날짜 · 폴백 드롭다운', () => {
    const html = render(globalData(DEMO_QUOTA));
    expect(html).toContain('AI 요금제');
    expect(html).toContain('Copilot');
    expect(html).toContain('GitHub Copilot Pro · 학생 무료');
    expect(html).toContain('월간 프리미엄 한도 남음 64%');
    expect(html).toContain('2027-01-01 초기화');
    expect(html).toContain('colSpan="2"');
  });

  it('미설치면 폴백 선택지를 보이고, 3-AI 저장 폴백(copilot 없음)은 비활성으로 선택돼 있다', () => {
    const legacyFallback: PersonalPlansConfig = { claude: 'pro', codex: 'free', gemini: 'free' };
    const q: QuotaSnapshots = { ...DEMO_QUOTA, copilot: snap({ cli: 'copilot', installed: false, loggedIn: null, source: 'unavailable', fiveHour: null, weekly: null }) };
    const html = render(globalData(q, { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: legacyFallback }));
    expect(html).toContain('GitHub Copilot Free');
    expect(html).toMatch(/<option value="disabled" selected[^>]*>비활성화 \(사용 안 함\)/);
  });
});

describe('REQ-3 봇 인스펙터 — copilot 엔진·월간 한도', () => {
  const session = { key: 'role-4', title: '리서치·문서팀 · Copilot', role: { rank: 'Body' as const, dept: '리서치·문서팀', cli: 'copilot' as const, model: 'auto', effort: 'medium' }, sessionId: null };
  const render = (quota: CliQuotaPayload | undefined) =>
    renderToStaticMarkup(
      createElement(BotInspector, {
        session,
        view: undefined,
        state: undefined,
        quota,
        settings: DEFAULT_GLOBAL_SETTINGS,
        plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
        onOpenChat: noop,
        onModelSwitch: () => Promise.resolve(null),
        onClose: noop,
      }),
    );

  it('엔진 copilot-acp · 라벤더 봇 · 월간 한도 한 줄', () => {
    const html = render(DEMO_QUOTA.copilot);
    expect(html).toContain('copilot-acp');
    expect(html).toContain('bot-copilot');
    expect(html).toContain('월간 한도');
    expect(html).toContain('2027-01-01');
    expect(html).not.toContain('5시간 한도');
    expect(html).not.toContain('주간 한도');
  });

  it('한도 정보가 없으면 월간 한도 "정보 없음" 한 줄만', () => {
    const html = render(undefined);
    expect(html).toContain('월간 한도');
    expect(html).not.toContain('5시간 한도');
  });
});

describe('REQ-4 배정 컨펌 — copilot', () => {
  const MODELS = ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6', 'claude-opus-4.6'];

  it('담당 역할을 찾고, opus는 자동 추천에서 빠지며 기본은 auto', () => {
    const roles = [
      { key: 'role-0', rank: 'Head' as const, cli: 'claude' as const, dept: '지휘실' },
      { key: 'role-1', rank: 'Body' as const, cli: 'copilot' as const, dept: '리서치' },
    ];
    expect(roleForTask(roles, 'copilot')?.key).toBe('role-1');
    expect(recommendDispatchModel('copilot', MODELS, null, false)).toBe('auto');
    expect(recommendDispatchModel('copilot', MODELS, 'claude-opus-4.6 + high', false)).toBe('auto');
    expect(recommendDispatchModel('copilot', MODELS, 'claude-opus-4.6 + high', true)).toBe('claude-opus-4.6');
    expect(recommendDispatchEffort('copilot', 'auto + xhigh', false)).toBe('high');
    expect(recommendDispatchEffort('copilot', 'auto + minimal', false)).toBe('minimal');
  });
});
