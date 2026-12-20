/**
 * TASK-315(DEC-479 · DEC-480): 구독형 3-AI(claude·codex·grok) API 토큰 사용 중
 * `🧟 API 사용중` 한도 표시 + 오피스 뷰 `Z1` 민트 좀비 · 띠링띠링 코인 · `F1` 독기 라임 불꽃 & 2×/3× 배속 검증.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type {
  ApiTokenModesConfig,
  BotConditionTier,
  CliQuotaPayload,
  GlobalAppSettings,
  ProjectSummary,
  QueueItem,
} from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { OfficeView, botInfo } from '../../../src/renderer/components/office/OfficeView';
import { PixelBot } from '../../../src/renderer/components/office/PixelBot';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { QuotaPopover } from '../../../src/renderer/components/shell/QuotaPopover';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import {
  API_ZOMBIE_CLIS,
  boostLevelOf,
  isApiTokenCli,
  isApiZombieActive,
  zoneOf,
} from '../../../src/renderer/logic/office';
import type { QuotaSnapshots } from '../../../src/renderer/logic/quota';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const OFFICE_CSS = stripComments(readRenderer('styles/office.css'));
const LAYOUT_CSS = stripComments(readRenderer('styles/layout.css'));

function makeQuota(cli: CliId, over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli,
    detectedAt: '2026-12-19T09:00:00.000Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'max',
    rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: '2026-12-19T14:00:00.000Z' },
    weekly: { windowLabel: 'weekly', remainingPct: 60, usedPct: 40, resetsAt: '2026-12-22T00:00:00.000Z' },
    condition: 'fresh',
    source: 'cli-live',
    error: null,
    ...over,
  };
}

function exhaustedQuota(cli: CliId, kind: 'five-hour' | 'weekly' = 'five-hour'): CliQuotaPayload {
  return makeQuota(cli, {
    fiveHour: { windowLabel: '5h', remainingPct: kind === 'five-hour' ? 0 : 40, usedPct: kind === 'five-hour' ? 100 : 60, resetsAt: '2026-12-19T14:00:00.000Z' },
    weekly: { windowLabel: 'weekly', remainingPct: kind === 'weekly' ? 0 : 50, usedPct: kind === 'weekly' ? 100 : 50, resetsAt: '2026-12-22T00:00:00.000Z' },
    condition: 'exhausted',
  });
}

function makeSettings(apiTokenModes?: ApiTokenModesConfig): GlobalAppSettings {
  return { ...DEFAULT_GLOBAL_SETTINGS, ...(apiTokenModes ? { apiTokenModes } : {}) };
}

function makeSession(key: string, cli: CliId, dept: string, rank: 'Head' | 'Body' = 'Body'): StudioSession {
  return {
    key,
    title: `${dept} · ${cli}`,
    sessionId: `sess-${key}`,
    role: { rank, dept, cli, model: 'model-x', effort: 'medium' },
  };
}

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-zombie',
  name: 'Zombie Test',
  initials: 'ZT',
  dirPath: 'C:/tmp/zombie',
  kitVersion: 'v2.1',
  orgPreset: 'B',
  plans: {
    claude: 'max',
    codex: 'plus',
    gemini: 'pro',
    copilot: 'pro_student',
    deepseek: 'pay-as-you-go',
    grok: 'pro',
  },
  roles: [],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-19T09:00:00.000Z',
};

describe('REQ-1: isApiTokenCli · isApiZombieActive · zoneOf · boostLevelOf', () => {
  it('API_ZOMBIE_CLIS와 isApiTokenCli는 claude·codex·grok 3종만 true, deepseek·agy·copilot은 false다', () => {
    expect(API_ZOMBIE_CLIS).toEqual(['claude', 'codex', 'grok']);
    for (const cli of ['claude', 'codex', 'grok'] as const) {
      expect(isApiTokenCli(cli)).toBe(true);
    }
    for (const cli of ['deepseek', 'agy', 'copilot'] as const) {
      expect(isApiTokenCli(cli)).toBe(false);
    }
  });

  it('isApiZombieActive는 구독형 3-AI의 off / on-exhausted / always 경계값을 정확히 판정한다', () => {
    for (const cli of ['claude', 'codex', 'grok'] as const) {
      const fresh = makeQuota(cli);
      const ex5h = exhaustedQuota(cli, 'five-hour');
      const exWk = exhaustedQuota(cli, 'weekly');
      const exCondOnly = makeQuota(cli, { fiveHour: null, weekly: null, source: 'cli-plan-only', condition: 'exhausted' });

      expect(isApiZombieActive(cli, ex5h, undefined)).toBe(false);
      expect(isApiZombieActive(cli, ex5h, { [cli]: 'off' })).toBe(false);

      expect(isApiZombieActive(cli, fresh, { [cli]: 'on-exhausted' })).toBe(false);
      expect(isApiZombieActive(cli, undefined, { [cli]: 'on-exhausted' })).toBe(false);
      expect(isApiZombieActive(cli, ex5h, { [cli]: 'on-exhausted' })).toBe(true);
      expect(isApiZombieActive(cli, exWk, { [cli]: 'on-exhausted' })).toBe(true);
      expect(isApiZombieActive(cli, exCondOnly, { [cli]: 'on-exhausted' })).toBe(true);

      expect(isApiZombieActive(cli, fresh, { [cli]: 'always' })).toBe(true);
      expect(isApiZombieActive(cli, undefined, { [cli]: 'always' })).toBe(true);
      expect(isApiZombieActive(cli, exWk, { [cli]: 'always' })).toBe(true);
    }
  });

  it('deepseek·agy·copilot은 어떤 apiTokenModes·방전 상태에서도 항상 false다', () => {
    const allAlways = { claude: 'always', codex: 'always', grok: 'always', deepseek: 'always', agy: 'always', copilot: 'always' } as unknown as ApiTokenModesConfig;
    for (const cli of ['deepseek', 'agy', 'copilot'] as const) {
      expect(isApiZombieActive(cli, exhaustedQuota(cli, 'weekly'), allAlways)).toBe(false);
      expect(isApiZombieActive(cli, makeQuota(cli), allAlways)).toBe(false);
      expect(isApiZombieActive(cli, exhaustedQuota(cli, 'weekly'), allAlways, true)).toBe(false);
      expect(isApiZombieActive(cli, exhaustedQuota(cli, 'weekly'), allAlways, false)).toBe(false);
    }
  });

  it('TASK-341: claude는 apiKeyDetected=false여도 Extra Usage(on-exhausted 소진 · always)로 true이고 codex·grok은 키 필수다', () => {
    expect(isApiZombieActive('claude', exhaustedQuota('claude', 'five-hour'), { claude: 'on-exhausted' }, false)).toBe(true);
    expect(isApiZombieActive('claude', exhaustedQuota('claude', 'weekly'), { claude: 'on-exhausted' }, false)).toBe(true);
    expect(isApiZombieActive('claude', makeQuota('claude'), { claude: 'always' }, false)).toBe(true);
    expect(isApiZombieActive('claude', makeQuota('claude'), { claude: 'on-exhausted' }, false)).toBe(false);
    expect(isApiZombieActive('claude', exhaustedQuota('claude', 'five-hour'), { claude: 'off' }, false)).toBe(false);

    for (const cli of ['codex', 'grok'] as const) {
      expect(isApiZombieActive(cli, exhaustedQuota(cli, 'five-hour'), { [cli]: 'on-exhausted' }, false)).toBe(false);
      expect(isApiZombieActive(cli, makeQuota(cli), { [cli]: 'always' }, false)).toBe(false);
      expect(isApiZombieActive(cli, exhaustedQuota(cli, 'five-hour'), { [cli]: 'on-exhausted' }, true)).toBe(true);
      expect(isApiZombieActive(cli, makeQuota(cli), { [cli]: 'always' }, true)).toBe(true);
    }
  });

  it('zoneOf는 apiZombie=true일 때 방전(weekly/five-hour/exhausted)이어도 자기 책상(war-room/island)을 유지한다', () => {
    expect(zoneOf('Head', 'exhausted', false, 'weekly', true)).toBe('war-room');
    expect(zoneOf('Head', 'exhausted', false, 'five-hour', true)).toBe('war-room');
    expect(zoneOf('Body', 'exhausted', false, 'weekly', true)).toBe('island');
    expect(zoneOf('Body', 'exhausted', false, 'five-hour', true)).toBe('island');
    expect(zoneOf('Body', 'exhausted', false, 'none', true)).toBe('island');
    // 하위 호환: apiZombie 생략/false면 기존 보건실/묘지 유지
    expect(zoneOf('Body', 'exhausted', false, 'weekly')).toBe('grave');
    expect(zoneOf('Body', 'exhausted', false, 'five-hour', false)).toBe('clinic');
  });

  it('boostLevelOf는 apiZombie=true일 때 exhausted=true여도 작업 중 2건/3건+에서 2×/3× 부스트를 점화한다', () => {
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 1, apiZombie: true })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 2, apiZombie: true })).toEqual({ active: true, multiplier: 2, count: 2, tier: 2 });
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 3, apiZombie: true })).toEqual({ active: true, multiplier: 3, count: 3, tier: 3 });
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 5, apiZombie: true })).toEqual({ active: true, multiplier: 3, count: 5, tier: 3 });
    expect(boostLevelOf({ working: false, exhausted: true, taskCount: 5, apiZombie: true })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
    // 비좀비 방전은 기존처럼 비활성
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 5, apiZombie: false })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
  });
});

describe('REQ-3: PixelBot SSR — Z1 민트 좀비 + 띠링띠링 코인 + F1 독기 라임 불꽃', () => {
  const renderBot = (
    cli: CliId,
    opts: { tier?: BotConditionTier; working?: boolean; animated?: boolean; restKind?: 'none' | 'five-hour' | 'weekly'; boostCount?: number; apiZombie?: boolean } = {},
  ) =>
    renderToStaticMarkup(
      createElement(PixelBot, {
        cli,
        tier: opts.tier ?? 'exhausted',
        working: opts.working ?? true,
        animated: opts.animated ?? true,
        restKind: opts.restKind ?? 'weekly',
        boostCount: opts.boostCount ?? 0,
        apiZombie: opts.apiZombie ?? true,
        label: `${cli} zombie`,
      }),
    );

  it('claude·codex·grok에 apiZombie=true면 Z1 민트 좀비(붕대·붉은 눈·스파크)와 기본 코인 1개를 렌더하고 rest-grave/rest-clinic을 생략한다', () => {
    for (const cli of ['claude', 'codex', 'grok'] as const) {
      const html = renderBot(cli);
      expect(html, cli).toContain('is-api-zombie');
      expect(html, cli).toContain('px-zombie-all');
      expect(html, cli).toContain('px-z-skin');
      expect(html, cli).toContain('px-z-band');
      expect(html, cli).toContain('px-z-eye');
      expect(html, cli).toContain('px-zombie-spark');
      expect(html, cli).toContain('px-z-coin-1');
      expect(html, cli).not.toContain('px-z-coin-2');
      expect(html, cli).not.toContain('px-z-coin-3');
      expect(html, cli).not.toContain('rest-grave');
      expect(html, cli).not.toContain('rest-clinic');
      expect(html, cli).not.toContain('bot-boost-');
    }
  });

  it('deepseek·agy·copilot은 apiZombie=true를 넘겨도 무시하고 기존 SVG를 그대로 유지한다', () => {
    for (const cli of ['deepseek', 'agy', 'copilot'] as const) {
      const withFlag = renderBot(cli, { tier: 'fresh', restKind: 'none', apiZombie: true });
      const withoutFlag = renderBot(cli, { tier: 'fresh', restKind: 'none', apiZombie: false });
      expect(withFlag, cli).toBe(withoutFlag);
      expect(withFlag, cli).not.toContain('is-api-zombie');
      expect(withFlag, cli).not.toContain('px-zombie-all');
      expect(withFlag, cli).not.toContain('px-z-coin-1');
    }
  });

  it('좀비 봇 작업 중 2건이면 bot-boost-2 · is-zombie-flame · 🔥⚡×2 · 코인 2개, 3건+이면 bot-boost-3 · 🔥⚡×N · 코인 3개', () => {
    const lv2 = renderBot('claude', { boostCount: 2 });
    expect(lv2).toContain('is-api-zombie');
    expect(lv2).toContain('bot-boost-2');
    expect(lv2).toContain('is-zombie-flame');
    expect(lv2).toContain('🔥⚡×2');
    expect(lv2).toContain('px-z-coin-1');
    expect(lv2).toContain('px-z-coin-2');
    expect(lv2).not.toContain('px-z-coin-3');

    const lv3 = renderBot('grok', { boostCount: 4 });
    expect(lv3).toContain('is-api-zombie');
    expect(lv3).toContain('bot-boost-3');
    expect(lv3).toContain('is-zombie-flame');
    expect(lv3).toContain('🔥⚡×4');
    expect(lv3).toContain('px-z-coin-1');
    expect(lv3).toContain('px-z-coin-2');
    expect(lv3).toContain('px-z-coin-3');
  });

  it('정지 모드(animated=false)에서도 anim-static · 좀비 본체 · 코인 1번 · 불꽃 1프레임이 정적으로 렌더된다', () => {
    const html = renderBot('codex', { animated: false, boostCount: 2 });
    expect(html).toContain('anim-static');
    expect(html).toContain('is-api-zombie');
    expect(html).toContain('px-zombie-all');
    expect(html).toContain('px-z-coin-1');
    expect(html).toContain('bot-flame-f1');
  });
});

describe('REQ-2 & REQ-3: OfficeView · OrgSidebar · QuotaPopover · BotInspector SSR 정합', () => {
  it('OfficeView: API 토큰 사용 중 방전 봇은 책상(island)에 남아 🧟 API 배지·좀비 봇·F1 부스트를 표시하고 deepseek은 영향받지 않는다', () => {
    const settings = makeSettings({ claude: 'on-exhausted', grok: 'always' });
    const quota: QuotaSnapshots = {
      agy: makeQuota('agy'),
      copilot: makeQuota('copilot'),
      claude: exhaustedQuota('claude', 'weekly'),
      codex: makeQuota('codex'),
      grok: makeQuota('grok'),
      deepseek: makeQuota('deepseek', { fiveHour: null, weekly: null, condition: 'fresh' }),
    };
    const sessions = [
      makeSession('role-1', 'claude', '코어'),
      makeSession('role-2', 'grok', '보안'),
      makeSession('role-3', 'deepseek', '고속'),
    ];
    const claudeInfo = botInfo(sessions[0]!, undefined, 'BUSY', quota, settings, false, false);
    expect(claudeInfo.apiZombie).toBe(true);
    expect(claudeInfo.zone).toBe('island');
    expect(claudeInfo.badge).toBe('🧟 API');

    const dsInfo = botInfo(sessions[2]!, undefined, 'BUSY', quota, settings);
    expect(dsInfo.apiZombie).toBe(false);

    const queue: QueueItem[] = [
      { ai: 'claude', taskId: 'TASK-315', status: '진행중', recommendedModel: null, position: 0 },
      { ai: 'claude', taskId: 'TASK-316', status: '대기', recommendedModel: null, position: 1 },
    ];
    const html = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: {},
        states: { 'role-1': 'BUSY', 'role-2': 'IDLE_PROMPT', 'role-3': 'BUSY' },
        queue,
        quota,
        settings,
        apiKeysDetected: { claude: false, grok: true },
        theme: 'nocturne',
        selectedKey: null,
        onSelect: () => undefined,
      }),
    );
    expect(html).toContain('🧟 API');
    expect(html).toContain('is-api-zombie');
    expect(html).toContain('· API 토큰 사용 중');
    expect(html).toContain('🔥⚡×2');
    expect(html).not.toContain('rest-grave');
  });

  it('OrgSidebar: API 사용중 AI 행에 🧟 API 사용중 배지·라임 트랙·안내 툴팁을 표시하고 deepseek은 미노출한다', () => {
    const settings = makeSettings({ claude: 'always', codex: 'on-exhausted' });
    const quota: QuotaSnapshots = {
      agy: makeQuota('agy'),
      copilot: makeQuota('copilot'),
      claude: makeQuota('claude'),
      codex: exhaustedQuota('codex', 'five-hour'),
      deepseek: makeQuota('deepseek', { fiveHour: null, weekly: null, condition: 'fresh' }),
    };
    const html = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: SAMPLE_PROJECT,
        sessions: [makeSession('role-0', 'agy', '기획', 'Head'), makeSession('role-1', 'claude', '코어')],
        states: {},
        quota,
        settings,
        activeKey: null,
        view: 'office',
        pendingCount: 0,
        previewCount: 0,
        estop: false,
        dryRun: false,
        onSession: () => undefined,
        onView: () => undefined,
        onApprovals: () => undefined,
        onPreview: () => undefined,
        onEstop: () => undefined,
      }),
    );
    expect(html).toContain('balance-row is-api-zombie');
    expect(html).toContain('balance-api-pill');
    expect(html).toContain('🧟 API 사용중');
    expect(html).toContain('balance-track is-api-zombie');
    expect(html).toContain('fill-api-zombie pct-100');
    expect(html).toContain('API 토큰 사용 중 (항상 API)');
    expect(html).toContain('API 토큰 사용 중 (한도 소진 시 자동 전환)');
    // deepseek 행은 API 좀비로 바뀌지 않음
    expect(html).not.toMatch(/DeepSeek[\s\S]{0,120}fill-api-zombie/);
  });

  it('QuotaPopover: always / on-exhausted 각각 종량 과금 전환 안내 배너와 🧟 API 사용중 배지를 렌더하고 deepseek은 미노출한다', () => {
    const alwaysHtml = renderToStaticMarkup(
      createElement(QuotaPopover, {
        cli: 'claude',
        snapshot: makeQuota('claude'),
        quota: null,
        settings: makeSettings({ claude: 'always' }),
        sessions: [],
        chats: {},
      }),
    );
    expect(alwaysHtml).toContain('quota-api-pill');
    expect(alwaysHtml).toContain('🧟 API 사용중');
    expect(alwaysHtml).toContain('quota-popover-api-banner');
    expect(alwaysHtml).toContain('⚡ API 토큰 종량 과금 사용 중 · 설정: 항상 API 사용');

    const exhaustedHtml = renderToStaticMarkup(
      createElement(QuotaPopover, {
        cli: 'codex',
        snapshot: exhaustedQuota('codex', 'five-hour'),
        quota: null,
        settings: makeSettings({ codex: 'on-exhausted' }),
        sessions: [],
        chats: {},
      }),
    );
    expect(exhaustedHtml).toContain('⚡ API 토큰 종량 과금 사용 중 · 구독 한도 소진으로 자동 전환');

    const dsHtml = renderToStaticMarkup(
      createElement(QuotaPopover, {
        cli: 'deepseek',
        snapshot: makeQuota('deepseek', { fiveHour: null, weekly: null, condition: 'exhausted' }),
        quota: null,
        settings: makeSettings({ claude: 'always', codex: 'always', grok: 'always' }),
        sessions: [],
        chats: {},
      }),
    );
    expect(dsHtml).not.toContain('quota-popover-api-banner');
    expect(dsHtml).not.toContain('quota-api-pill');
  });

  it('BotInspector: API 좀비 방전 봇의 아바타·위치(사무실)·🧟 API 사용중 배지가 정합한다', () => {
    const settings = makeSettings({ claude: 'on-exhausted' });
    const html = renderToStaticMarkup(
      createElement(BotInspector, {
        session: makeSession('role-1', 'claude', '코어', 'Body'),
        view: undefined,
        state: 'BUSY',
        quota: exhaustedQuota('claude', 'weekly'),
        settings,
        plans: SAMPLE_PROJECT.plans,
        onOpenChat: () => undefined,
        onModelSwitch: async () => null,
        onClose: () => undefined,
      }),
    );
    expect(html).toContain('is-api-zombie');
    expect(html).toContain('px-zombie-all');
    expect(html).toContain('위치: 사무실');
    expect(html).not.toContain('위치: 묘지');
    expect(html).toContain('🧟 API 사용중');
  });
});

describe('REQ-4: DEC-33 정적 검사 — HEX 0건 · 인라인 style= 0건 · 2×/3× 배속 규칙', () => {
  it('office.css와 layout.css에 HEX 컬러(#...)가 0건이다', () => {
    expect(OFFICE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(LAYOUT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('수정한 TSX 5종에 JSX 인라인 style={...}가 0건이다', () => {
    for (const rel of [
      'components/office/PixelBot.tsx',
      'components/office/OfficeView.tsx',
      'components/office/BotInspector.tsx',
      'components/shell/OrgSidebar.tsx',
      'components/shell/QuotaPopover.tsx',
    ]) {
      expect(readRenderer(rel), rel).not.toMatch(/style=\{/);
    }
  });

  it('office.css에 좀비 본체·스파크·코인 2×(1/2 주기) / 3×(1/3 주기) 배속 및 정지 규칙이 존재한다', () => {
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.working \.px-zombie-all\s*\{\s*animation: bot-zombie-work 0\.6s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-2\.working \.px-zombie-all\s*\{\s*animation-duration: 0\.3s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-3\.working \.px-zombie-all\s*\{\s*animation-duration: 0\.2s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-2 \.px-zombie-spark\s*\{\s*animation-duration: 0\.4s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-3 \.px-zombie-spark\s*\{\s*animation-duration: 0\.2667s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-2 \.px-z-coin-1\s*\{\s*animation: bot-zombie-coin 0\.6s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.is-api-zombie\.bot-boost-3 \.px-z-coin-1\s*\{\s*animation: bot-zombie-coin 0\.4s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.anim-static \.px-z-coin-1\s*\{\s*opacity: 1 !important;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.anim-static \.px-z-coin-2,\s*\.pixelbot\.anim-static \.px-z-coin-3\s*\{\s*opacity: 0 !important;/);
  });
});
