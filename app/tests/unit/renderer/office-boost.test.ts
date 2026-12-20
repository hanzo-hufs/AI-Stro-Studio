/**
 * TASK-158(DEC-233): 오피스 뷰 주황·앰버 3프레임 이글거리는 불꽃 부스트 v4 —
 * boostLevelOf 경계값 · countOpenTasksByAi · PixelBot SSR(불꽃·배지·클래스) · OfficeView 연결 · office.css HEX 0건·정지 규칙.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { BotConditionTier, QueueItem } from '../../../contracts/ipc-channels';
import { PixelBot } from '../../../src/renderer/components/office/PixelBot';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { boostLevelOf, countOpenTasksByAi } from '../../../src/renderer/logic/office';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import type { StudioSession } from '../../../src/renderer/data/useStudio';

const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const OFFICE_CSS = read('styles/office.css').replace(/\/\*[\s\S]*?\*\//g, '');
const PIXELBOT_SRC = read('components/office/PixelBot.tsx');
const OFFICE_VIEW_SRC = read('components/office/OfficeView.tsx');

const renderBot = (cli: CliId, opts: { working?: boolean; tier?: BotConditionTier; boostCount?: number; animated?: boolean } = {}) =>
  renderToStaticMarkup(
    createElement(PixelBot, {
      cli,
      tier: opts.tier ?? 'fresh',
      working: opts.working ?? true,
      animated: opts.animated ?? true,
      label: `${cli} bot`,
      ...(opts.boostCount === undefined ? {} : { boostCount: opts.boostCount }),
    }),
  );

describe('REQ-1 boostLevelOf 경계값', () => {
  it('0·1건은 비활성(1×, tier 0, count 0)이다', () => {
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 0 })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 1 })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
  });

  it('2건은 2× 부스트(tier 2, count 2)다', () => {
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 2 })).toEqual({ active: true, multiplier: 2, count: 2, tier: 2 });
  });

  it('3건 이상은 3× 상한(tier 3)이며 배속은 3 고정, count는 실제 건수를 유지한다', () => {
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 3 })).toEqual({ active: true, multiplier: 3, count: 3, tier: 3 });
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 5 })).toEqual({ active: true, multiplier: 3, count: 5, tier: 3 });
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: 12 })).toEqual({ active: true, multiplier: 3, count: 12, tier: 3 });
  });

  it('비작업·방전(보건실/묘지)은 건수가 아무리 많아도 꺼진다', () => {
    expect(boostLevelOf({ working: false, exhausted: false, taskCount: 5 })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
    expect(boostLevelOf({ working: true, exhausted: true, taskCount: 5 })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
    expect(boostLevelOf({ working: false, exhausted: true, taskCount: 9 })).toEqual({ active: false, multiplier: 1, count: 0, tier: 0 });
  });

  it('음수·비정상 taskCount는 0건으로 본다', () => {
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: -3 }).active).toBe(false);
    expect(boostLevelOf({ working: true, exhausted: false, taskCount: Number.NaN }).active).toBe(false);
  });
});

describe('REQ-2 countOpenTasksByAi (대기열 + 미완료 장부)', () => {
  const queueItem = (ai: QueueItem['ai'], taskId: string): QueueItem => ({ ai, taskId, status: '대기', recommendedModel: null, position: 0 });

  it('대기열 항목을 AI별로 세고 같은 taskId는 한 번만 센다', () => {
    const counts = countOpenTasksByAi({
      queue: [queueItem('claude', 'TASK-001'), queueItem('claude', 'TASK-001'), queueItem('claude', 'TASK-002'), queueItem('codex', 'TASK-003')],
      ledger: {},
    });
    expect(counts.claude).toBe(2);
    expect(counts.codex).toBe(1);
    expect(counts.gemini).toBe(0);
    expect(counts.copilot).toBe(0);
    expect(counts.deepseek).toBe(0);
  });

  it('대기열에 없고 보고 완료 증거가 없는 장부 작업도 AI별로 합산한다', () => {
    const counts = countOpenTasksByAi({
      queue: [queueItem('claude', 'TASK-001')],
      ledger: {
        'TASK-001': { ai: 'claude', report: 'IN_PROGRESS', status: null, firstSeenAt: 1, updatedAt: 1 },
        'TASK-002': { ai: 'claude', report: 'IN_PROGRESS', status: '진행중', firstSeenAt: 1, updatedAt: 1 },
        'TASK-003': { ai: 'claude', report: 'COMPLETE', status: null, firstSeenAt: 1, updatedAt: 1 },
        'TASK-004': { ai: 'codex', report: null, status: '검수완료', firstSeenAt: 1, updatedAt: 1 },
        'TASK-005': { ai: 'codex', report: null, status: '발행됨', firstSeenAt: 1, updatedAt: 1 },
      },
    });
    expect(counts.claude).toBe(2);
    expect(counts.codex).toBe(1);
  });

  it('status가 null이거나 과거 보고수신·보완필요·취소·대체된 역대 작업은 부스트 카운트에 포함하지 않는다', () => {
    const counts = countOpenTasksByAi({
      queue: [queueItem('claude', 'TASK-174')],
      ledger: {
        'TASK-010': { ai: 'claude', report: null, status: null, firstSeenAt: 1, updatedAt: 1 },
        'TASK-020': { ai: 'claude', report: null, status: '보고수신', firstSeenAt: 1, updatedAt: 1 },
        'TASK-030': { ai: 'claude', report: null, status: '보완필요', firstSeenAt: 1, updatedAt: 1 },
        'TASK-040': { ai: 'claude', report: null, status: '취소됨', firstSeenAt: 1, updatedAt: 1 },
        'TASK-050': { ai: 'claude', report: null, status: '대체됨', firstSeenAt: 1, updatedAt: 1 },
        'TASK-174': { ai: 'claude', report: null, status: '발행됨', firstSeenAt: 1, updatedAt: 1 },
      },
    });
    expect(counts.claude).toBe(1);
  });
});

describe('REQ-2 PixelBot SSR — 불꽃·배지·부스트 클래스', () => {
  it('boostCount 미전달·1건이면 기존 SVG 마크업과 완전히 동일하다', () => {
    const baseline = renderBot('claude');
    expect(renderBot('claude', { boostCount: 1 })).toBe(baseline);
    expect(renderBot('claude', { boostCount: 0 })).toBe(baseline);
    expect(baseline).not.toContain('bot-boost-');
    expect(baseline).not.toContain('bot-flame-wrap');
    expect(baseline).not.toContain('bot-boost-badge');
  });

  it('boostCount 2건이면 bot-boost-2 · 3프레임 불꽃 · 불티 · 🔥×2 배지', () => {
    const html = renderBot('claude', { boostCount: 2 });
    expect(html).toContain('bot-boost-2');
    expect(html).not.toContain('bot-boost-3');
    expect(html).toContain('bot-flame-wrap');
    expect(html).toContain('bot-flame-f1');
    expect(html).toContain('bot-flame-f2');
    expect(html).toContain('bot-flame-f3');
    expect(html).toContain('bot-flame-core');
    expect(html).toContain('bot-ember-a');
    expect(html).toContain('bot-ember-b');
    expect(html).toContain('🔥×2');
    expect(html).not.toMatch(/px-boost-w/);
  });

  it('boostCount 3건·5건이면 bot-boost-3 · 백열(px-boost-w) 코어 · 실제 건수 배지(🔥×3 / 🔥×5)', () => {
    const three = renderBot('codex', { boostCount: 3 });
    expect(three).toContain('bot-boost-3');
    expect(three).not.toContain('bot-boost-2');
    expect(three).toContain('px-boost-w');
    expect(three).toContain('🔥×3');
    const five = renderBot('agy', { boostCount: 5 });
    expect(five).toContain('bot-boost-3');
    expect(five).toContain('🔥×5');
    expect(five).not.toContain('🔥×3');
  });

  it('5개 AI 모두 부스트 클래스와 불꽃을 렌더한다', () => {
    for (const cli of ['claude', 'codex', 'agy', 'copilot', 'deepseek'] as const) {
      const html = renderBot(cli, { boostCount: 2 });
      expect(html, cli).toContain(`bot-${cli}`);
      expect(html, cli).toContain('bot-boost-2');
      expect(html, cli).toContain('bot-flame-wrap');
      expect(html, cli).toContain('px-boost-o');
    }
  });

  it('비작업(유휴)이면 boostCount가 커도 꺼진다', () => {
    const html = renderBot('claude', { working: false, boostCount: 4 });
    expect(html).not.toContain('bot-boost-');
    expect(html).not.toContain('bot-flame-wrap');
  });

  it('방전(보건실·묘지)이면 boostCount가 커도 꺼진다', () => {
    const clinic = renderToStaticMarkup(createElement(PixelBot, { cli: 'claude', tier: 'exhausted', working: true, animated: true, restKind: 'five-hour', boostCount: 4, label: 'clinic' }));
    const grave = renderToStaticMarkup(createElement(PixelBot, { cli: 'claude', tier: 'exhausted', working: true, animated: true, restKind: 'weekly', boostCount: 4, label: 'grave' }));
    for (const html of [clinic, grave]) {
      expect(html).not.toContain('bot-boost-');
      expect(html).not.toContain('bot-flame-wrap');
    }
  });

  it('정지 모드(animated=false)에서도 1프레임 불꽃과 배지는 정적으로 표시된다', () => {
    const html = renderBot('claude', { boostCount: 2, animated: false });
    expect(html).toContain('anim-static');
    expect(html).toContain('bot-boost-2');
    expect(html).toContain('bot-flame-f1');
    expect(html).toContain('🔥×2');
  });

  it('부스트 마크업도 인라인 style·HEX 컬러를 쓰지 않는다', () => {
    for (const count of [2, 3, 5]) {
      const html = renderBot('deepseek', { boostCount: count });
      expect(html).not.toMatch(/style=/);
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    expect(PIXELBOT_SRC).not.toMatch(/style=\{/);
    expect(PIXELBOT_SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('REQ-2 OfficeView — 부스트 건수 전달', () => {
  const session = (key: string, cli: CliId, dept: string): StudioSession => ({
    key, title: `${dept} · ${cli}`, sessionId: `s-${key}`, role: { rank: 'Body', dept, cli, model: 'm', effort: 'high' },
  });
  const render = (sessions: readonly StudioSession[], over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: {},
        states: {},
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: null,
        onSelect: () => undefined,
        ...over,
      }),
    );

  it('작업 중 비방전 봇의 AI 대기열 건수가 2건 이상이면 불꽃 부스트가 붙는다', () => {
    const sessions = [session('role-1', 'claude', '코어'), session('role-2', 'codex', 'QA')];
    const queue: QueueItem[] = [
      { ai: 'claude', taskId: 'TASK-010', status: '진행중', recommendedModel: null, position: 0 },
      { ai: 'claude', taskId: 'TASK-011', status: '대기', recommendedModel: null, position: 1 },
      { ai: 'codex', taskId: 'TASK-012', status: '대기', recommendedModel: null, position: 0 },
    ];
    const html = render(sessions, { states: { 'role-1': 'BUSY', 'role-2': 'BUSY' }, queue });
    expect(html).toContain('bot-boost-2');
    expect(html).toContain('🔥×2');
    expect(html).not.toContain('bot-boost-3');
  });

  it('유휴 봇·방전 봇은 건수가 많아도 부스트가 없다', () => {
    const sessions = [session('role-1', 'claude', '코어')];
    const queue: QueueItem[] = [0, 1, 2].map((i) => ({ ai: 'claude' as const, taskId: `TASK-02${i}`, status: '대기', recommendedModel: null, position: i }));
    expect(render(sessions, { states: { 'role-1': 'IDLE_PROMPT' }, queue })).not.toContain('bot-boost-');
    // 5시간 한도 소진(보건실)이면 방전 → 꺼짐
    const exhausted = {
      claude: {
        cli: 'claude' as const, detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null,
        fiveHour: { remainingPct: 0, resetsAt: null }, weekly: null, condition: 'exhausted' as const, source: 'cli-live' as const, error: null,
      },
    };
    const html = render(sessions, { states: { 'role-1': 'BUSY' }, queue, quota: exhausted });
    expect(html).not.toContain('bot-boost-');
  });

  it('OfficeView.tsx는 PixelBot에 boostCount를 전달한다', () => {
    expect(OFFICE_VIEW_SRC).toContain('boostCount={openTasksByAi[cliToAi(b.s.role.cli)] ?? 0}');
    expect(OFFICE_VIEW_SRC).toContain('countOpenTasksByAi({ queue, ledger })');
  });
});

describe('REQ-2 office.css — 팔레트·3프레임·배속·정지 규칙·HEX 0건', () => {
  it('정본 주황·앰버 5색 rgba가 모두 있다', () => {
    for (const color of ['rgba(234, 88, 12, 0.60)', 'rgba(249, 115, 22, 0.88)', 'rgba(251, 176, 36, 0.93)', 'rgba(253, 224, 71, 0.96)', 'rgba(254, 249, 195, 0.97)']) {
      expect(OFFICE_CSS).toContain(color);
    }
  });

  it('3프레임 교대: 2×는 0.36s, 3×는 0.18s이며 blazeMild·blazeFierce 키프레임이 있다', () => {
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-2 \.bot-flame-f1\s*\{\s*animation: bot-boost-frame1 0\.36s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-3 \.bot-flame-f1\s*\{\s*animation: bot-boost-frame1 0\.18s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-2 \.bot-flame-wrap\s*\{\s*animation: bot-boost-blaze-mild 0\.44s/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-3 \.bot-flame-wrap\s*\{\s*animation: bot-boost-blaze-fierce 0\.24s/);
    for (const name of ['bot-boost-frame1', 'bot-boost-frame2', 'bot-boost-frame3', 'bot-boost-blaze-mild', 'bot-boost-blaze-fierce', 'bot-boost-core-flash', 'bot-boost-ember-a', 'bot-boost-ember-b']) {
      expect(OFFICE_CSS).toContain(`@keyframes ${name}`);
    }
  });

  it('.bot-boost-2 / .bot-boost-3에서 기존 5-AI 작업 모션을 1/2·1/3 배속한다', () => {
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-2\.working \.px-anim-work\s*\{\s*animation-duration: 0\.35s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-3\.working \.px-anim-work\s*\{\s*animation-duration: 0\.2333s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-2\.bot-claude\.tier-fresh\.working[^{]*\{\s*animation-duration: 0\.2s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-3\.bot-claude\.tier-fresh\.working[^{]*\{\s*animation-duration: 0\.1333s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-2\.bot-deepseek\.tier-fresh\.working \.px-ds-all\s*\{\s*animation-duration: 0\.3s;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.bot-boost-3\.bot-deepseek\.tier-fresh\.working \.px-ds-all\s*\{\s*animation-duration: 0\.2s;/);
    for (const cli of ['codex', 'agy', 'copilot']) {
      expect(OFFICE_CSS, cli).toContain(`.pixelbot.bot-boost-2.bot-${cli}.tier-fresh.working`);
      expect(OFFICE_CSS, cli).toContain(`.pixelbot.bot-boost-3.bot-${cli}.tier-fresh.working`);
    }
  });

  it('정지 모드와 prefers-reduced-motion에서 모든 부스트 애니메이션이 멈춘다', () => {
    expect(OFFICE_CSS).toContain('.pixelbot.anim-static * { animation: none !important; }');
    expect(OFFICE_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.pixelbot \* \{ animation: none !important; \}/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.anim-static \.bot-flame-f1\s*\{\s*opacity: 1 !important;/);
    expect(OFFICE_CSS).toMatch(/\.pixelbot\.anim-static \.bot-flame-f2,\s*\.pixelbot\.anim-static \.bot-flame-f3\s*\{\s*opacity: 0 !important;/);
  });

  it('office.css 전체에 HEX 컬러가 없고, 부스트 규칙도 HEX를 쓰지 않는다', () => {
    expect(OFFICE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const boostBlock = OFFICE_CSS.slice(OFFICE_CSS.indexOf('TASK-158'.replace('TASK-158', '.px-boost-c')));
    expect(boostBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(read('components/office/OfficeView.tsx')).not.toMatch(/style=\{/);
    expect(read('logic/office.ts')).not.toMatch(/style=\{/);
  });
});
