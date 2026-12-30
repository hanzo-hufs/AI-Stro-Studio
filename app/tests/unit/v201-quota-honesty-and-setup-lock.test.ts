/**
 * TASK-524 (`Beta 2.0.1` Phase 2 UI ①):
 * - REQ-1 (`DEC-579`): AI 잔여 한도 정직 표기(가짜 % / 요금제 비중 폴백 막대 전면 제거)
 * - REQ-2 (`DEC-574`): 새 프로젝트 Set-UP 전용 화면 잠금(프로젝트 전환·삭제·E-STOP 예외)
 * - REQ-3 (`DEC-575`): 실시간 모델 최상단 정본 반영 · `Opus 5.6` · 수동 새로고침 버튼 제거(`TASK-534`) · `DEC-33` 0위반
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, PersonalPlansConfig, ProjectSummary } from '../../contracts/ipc-channels';
import { ModelSwitcher } from '../../src/renderer/components/session/ModelSwitcher';
import { OrgSidebar } from '../../src/renderer/components/shell/OrgSidebar';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE } from '../../src/renderer/data/demo';
import type { StudioSession } from '../../src/renderer/data/useStudio';
import { formatRendererModelDisplayName, mergeDynamicModelOptions } from '../../src/renderer/logic/dynamic-models';
import type { QuotaSnapshots } from '../../src/renderer/logic/quota';
import { balanceRemainingPct, balanceWindowBars, quotaPopoverSummary } from '../../src/renderer/logic/quota-popover';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';
import { PLAN_CATALOG, setupModelScore } from '../../src/renderer/logic/wizard';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'disabled',
  grok: 'disabled',
};

const PROJECT: ProjectSummary = {
  id: 'proj-v201',
  name: 'Beta201',
  initials: 'B2',
  dirPath: 'C:\\Dev\\Beta201',
  kitVersion: 'v2.0',
  orgPreset: 'B',
  plans: PLANS,
  roles: [
    { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
    { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'Opus 5.6', effort: 'high' },
  ],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-23T00:00:00Z',
  setupPending: true,
};

const SESSIONS: readonly StudioSession[] = [
  { key: 'role-0', title: '지휘실 · AGY', role: PROJECT.roles[0]!, sessionId: 's-0' },
  { key: 'role-1', title: '코어 개발팀 · Claude', role: PROJECT.roles[1]!, sessionId: 's-1' },
];

function makeQuota(over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli: 'claude',
    detectedAt: '2026-12-23T00:00:00.000Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'max',
    rawPlanLabel: null,
    fiveHour: null,
    weekly: null,
    condition: 'fresh',
    source: 'cli-plan-only',
    error: null,
    ...over,
  };
}

describe('REQ-1 (DEC-579): AI 잔여 한도 정직 표기 — 가짜 % 및 요금제 비중 폴백 막대 제거', () => {
  it('OrgSidebar SSR: Claude fiveHour/weekly === null일 때 가짜 %와 is-fallback 막대가 0건이고 한도 정보 없음이 출력된다', () => {
    const quota: QuotaSnapshots = {
      claude: makeQuota({ cli: 'claude', source: 'cli-plan-only', fiveHour: null, weekly: null }),
      codex: makeQuota({
        cli: 'codex',
        source: 'cli-live',
        fiveHour: { windowLabel: '5h', usedPct: 20, remainingPct: 80, resetsAt: null },
        weekly: { windowLabel: 'weekly', usedPct: 30, remainingPct: 70, resetsAt: null },
      }),
      agy: makeQuota({ cli: 'agy', source: 'unavailable', fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null }, weekly: null }),
      copilot: makeQuota({ cli: 'copilot', installed: false, source: 'unavailable' }),
    };

    const html = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: {
          ...PROJECT,
          roles: [
            ...PROJECT.roles,
            { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
          ],
        },
        sessions: SESSIONS,
        states: {},
        quota,
        settings: { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: PLANS },
        activeKey: 'role-0',
        view: 'office',
        pendingCount: 0,
        previewCount: 1,
        estop: false,
        dryRun: true,
        onSession: noop,
        onView: noop,
        onApprovals: noop,
        onPreview: noop,
        onEstop: noop,
      }),
    );

    expect(html).not.toContain('is-fallback');
    expect(html).not.toContain('요금제 비중');
    expect(html).toContain('title="Claude 한도 정보 없음"');
    expect(html).toContain('title="Gemini 한도 정보 없음"');
    expect(html).toContain('>한도 정보 없음</span>');
    // unavailable의 잘못된 0% 막대가 그려지지 않아야 한다.
    expect(html).not.toContain('title="Gemini 5시간 0%"');
    // 실측이 있는 Codex는 정상 막대와 %를 표시한다.
    expect(html).toContain('title="Codex 5시간 80% · 주간 70%"');
  });

  it('OrgSidebar SSR: 미감지/미설치/미로그인 상태를 정직하게 구분해 표시한다', () => {
    const quota: QuotaSnapshots = {
      claude: makeQuota({ cli: 'claude', loggedIn: false, source: 'unavailable' }),
      codex: makeQuota({ cli: 'codex', installed: false, source: 'unavailable' }),
      agy: makeQuota({ cli: 'agy', source: 'cli-plan-only' }),
      copilot: makeQuota({ cli: 'copilot', installed: false, source: 'unavailable' }),
    };

    const html = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: PROJECT,
        sessions: SESSIONS,
        states: {},
        quota,
        settings: { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: PLANS },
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

    expect(html).toContain('title="Claude 로그인 필요"');
    expect(html).toContain('>로그인 필요</span>');
    expect(html).toContain('title="Gemini 한도 정보 없음"');

    const beforeProbeHtml = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: PROJECT,
        sessions: SESSIONS,
        states: {},
        quota: null,
        settings: { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: PLANS },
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
    expect(beforeProbeHtml).toContain('title="Claude 감지 전"');
    expect(beforeProbeHtml).toContain('>감지 전</span>');
    expect(beforeProbeHtml).not.toContain('is-fallback');
  });

  it('balanceWindowBars · balanceRemainingPct · quotaPopoverSummary: unavailable/미로그인은 빈 창·한도 정보 없음, cli-live 0%는 정상 표시', () => {
    const unavailableWithZero = makeQuota({
      source: 'unavailable',
      fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null },
    });
    expect(balanceWindowBars(unavailableWithZero)).toEqual([]);
    expect(balanceRemainingPct(unavailableWithZero)).toBeNull();

    const loggedOut = makeQuota({
      loggedIn: false,
      source: 'cli-live',
      fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null },
    });
    expect(balanceWindowBars(loggedOut)).toEqual([]);
    expect(balanceRemainingPct(loggedOut)).toBeNull();

    const liveZero = makeQuota({
      source: 'cli-live',
      fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null },
    });
    expect(balanceWindowBars(liveZero)).toEqual([{ key: '5h', label: '5시간', pct: 0 }]);
    expect(balanceRemainingPct(liveZero)).toBe(0);

    const summaryPlanOnly = quotaPopoverSummary('claude', makeQuota({ source: 'cli-plan-only' }), null, DEFAULT_GLOBAL_SETTINGS, [], {});
    expect(summaryPlanOnly.source).toBe('한도 정보 없음');

    const summaryLiveEmpty = quotaPopoverSummary('claude', makeQuota({ source: 'cli-live', fiveHour: null, weekly: null }), null, DEFAULT_GLOBAL_SETTINGS, [], {});
    expect(summaryLiveEmpty.source).toBe('한도 정보 없음');

    const summaryLive = quotaPopoverSummary('claude', liveZero, null, DEFAULT_GLOBAL_SETTINGS, [], {});
    expect(summaryLive.source).toBe('실측');
  });

  it('SettingsView SSR: 실측 창이 없거나 unavailable인 AI는 한도 정보 없음으로 통일 표시한다', () => {
    const quota: QuotaSnapshots = {
      claude: makeQuota({ cli: 'claude', source: 'cli-plan-only', fiveHour: null, weekly: null }),
      codex: makeQuota({
        cli: 'codex',
        source: 'unavailable',
        fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null },
      }),
      agy: makeQuota({ cli: 'agy', source: 'cli-live', fiveHour: { windowLabel: '5h', usedPct: 10, remainingPct: 90, resetsAt: null } }),
      copilot: makeQuota({ cli: 'copilot', source: 'unavailable', fiveHour: null, weekly: null }),
    };

    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global: {
          settings: DEFAULT_GLOBAL_SETTINGS,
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
        },
        projectId: 'proj-v201',
        initialTab: 'quota',
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }),
    );

    expect(html).toContain('한도 정보 없음');
    expect(html).not.toContain('남음 0%');
    expect(html).toContain('5시간 남음 90%');
  });
});

describe('REQ-2 (DEC-574): 새 프로젝트 Set-UP 전용 화면 잠금', () => {
  it('OrgSidebar SSR(setupLocked=true): 안내 배지를 표시하고 내비게이션 버튼은 disabled, E-STOP은 활성 유지한다', () => {
    const html = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: PROJECT,
        sessions: SESSIONS,
        states: {},
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        activeKey: 'role-0',
        view: 'session',
        pendingCount: 2,
        previewCount: 1,
        estop: false,
        dryRun: true,
        setupLocked: true,
        onSession: noop,
        onView: noop,
        onApprovals: noop,
        onPreview: noop,
        onEstop: noop,
        onAddRole: noop,
      }),
    );

    expect(html).toContain('초기 Set-UP을 완료하면 모든 화면이 열립니다');
    expect(html).toMatch(/<button type="button" class="nav-item nav-office[^"]*"[^>]*disabled=""/);
    expect(html).toMatch(/<button type="button" class="nav-item nav-worktree[^"]*"[^>]*disabled=""/);
    expect(html).toMatch(/<button type="button" class="nav-item nav-channel[^"]*"[^>]*disabled=""/);
    // E-STOP 버튼은 잠금 상태에서도 절대 disabled가 아니다.
    const estopMatch = html.match(/<button type="button" class="btn btn-danger estop-full[^"]*"[^>]*>/);
    expect(estopMatch).not.toBeNull();
    expect(estopMatch![0]).not.toContain('disabled');
  });

  it('OrgSidebar 접힘 스트립(collapsed=true, setupLocked=true)도 내비게이션을 잠그고 E-STOP은 허용한다', () => {
    const html = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: PROJECT,
        sessions: SESSIONS,
        states: {},
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        activeKey: 'role-0',
        view: 'session',
        pendingCount: 0,
        previewCount: 0,
        estop: false,
        dryRun: true,
        collapsed: true,
        setupLocked: true,
        onSession: noop,
        onView: noop,
        onApprovals: noop,
        onPreview: noop,
        onEstop: noop,
      }),
    );

    expect(html).toMatch(/aria-label="2D 오피스"[^>]*disabled=""/);
    const stripEstop = html.match(/<button type="button" class="org-strip-btn org-strip-estop[^"]*"[^>]*>/);
    expect(stripEstop).not.toBeNull();
    expect(stripEstop![0]).not.toContain('disabled');
  });

  it('Studio.tsx는 setupLocked 시 SetupSessionView만 강제 렌더링하고 뷰 전환·단축키를 차단하며 프로젝트 레일·E-STOP은 예외 유지한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('const setupLocked = project !== null && !data.demo && project.setupPending === true && !data.setupDeferred;');
    expect(studio).toContain("const setupStageActive = setupLocked || (showSetupSession && view === 'session');");
    expect(studio).toContain('setupLocked={setupLocked}');
    // openSettings / openApprovals / selectSession / Ctrl+, 단축키 차단 확인
    expect(studio.match(/if \(setupLocked\) return;/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    // ProjectRail의 onSelect / onManage 및 OrgSidebar의 onEstop은 setupLocked 차단 없이 유지
    expect(studio).toContain('onSelect={onSelectProject}');
    expect(studio).toContain('onManage={(id, tab) => setManage({ id, tab })}');
    expect(studio).toContain('onEstop={data.setEstop}');
  });
});

describe('REQ-3 (DEC-575): 실시간 모델 최상단 정본 · Opus 5.6 · 수동 새로고침 버튼 제거 · DEC-33', () => {
  it('mergeDynamicModelOptions: dynamicModels 존재 시 최상단 우선 배치하고 비어 있으면 baseModels 유지', () => {
    expect(
      mergeDynamicModelOptions(
        ['Opus 5.5', 'Sonnet 5.5'],
        ['claude-opus-5-6', 'Opus 5.5'],
        'Sonnet 5.5',
      ),
    ).toEqual(['Sonnet 5.5', 'claude-opus-5-6', 'Opus 5.5']);

    expect(mergeDynamicModelOptions(['Opus 5.6', 'Opus 5.5'], [], 'Opus 5.5')).toEqual(['Opus 5.5', 'Opus 5.6']);
  });

  it('formatRendererModelDisplayName: 주요 미래 버전 모델 ID와 officialName을 깔끔하게 변환한다', () => {
    expect(formatRendererModelDisplayName('claude-opus-5-6')).toBe('Claude Opus 5.6');
    expect(formatRendererModelDisplayName('gpt-6.5-codex')).toBe('GPT-6.5 Codex');
    expect(formatRendererModelDisplayName('gemini-5-pro')).toBe('Gemini 5 Pro');
    expect(formatRendererModelDisplayName('grok-5')).toBe('Grok 5');
    expect(formatRendererModelDisplayName('claude-opus-5-6', 'Anthropic Opus 5.6 Official')).toBe('Anthropic Opus 5.6 Official');
    expect(formatRendererModelDisplayName('Opus 5.6')).toBe('Opus 5.6');
    expect(formatRendererModelDisplayName('auto')).toBe('auto');
  });

  it('wizard.ts: CLAUDE_TOP 최상단에 Opus 5.6·Sonnet 5.6이 배치되고 점수표도 5.5보다 높다', () => {
    expect(PLAN_CATALOG.claude.plans[0]!.models).toEqual(['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5']);
    expect(setupModelScore('Opus 5.6')).toBeGreaterThan(setupModelScore('Opus 5.5'));
    expect(setupModelScore('Sonnet 5.6')).toBeGreaterThan(setupModelScore('Sonnet 5.5'));
  });

  it('ModelSwitcher: 동적 모델의 포맷된 라벨을 표시하고 수동 [🔄 최신 모델] 버튼은 없다(TASK-534 자동 갱신)', () => {
    const html = renderToStaticMarkup(
      createElement(ModelSwitcher, {
        cli: 'claude',
        model: 'Opus 5.6',
        effort: 'high',
        plans: PLANS,
        disabled: false,
        dynamicModels: ['claude-opus-5-6'],
        onRequest: async () => true,
      }),
    );
    expect(html).not.toContain('최신 모델');
    expect(html).toContain('value="claude-opus-5-6">Claude Opus 5.6</option>');
  });

  it('DEC-33 준수: 수정된 모든 렌더러 파일에 인라인 style={{}} 및 하드코딩 HEX가 0건이다', () => {
    for (const rel of [
      'components/shell/OrgSidebar.tsx',
      'components/shell/Studio.tsx',
      'components/views/SettingsView.tsx',
      'components/session/ModelSwitcher.tsx',
      'logic/quota-popover.ts',
      'logic/dynamic-models.ts',
      'logic/wizard.ts',
    ]) {
      const text = src(rel);
      expect(text, `${rel} style={{`).not.toMatch(/style\s*=\s*\{\{/);
      expect(text, `${rel} HEX`).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    }
  });
});
