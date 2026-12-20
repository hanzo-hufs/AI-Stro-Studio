/**
 * TASK-156 REQ-3·4·5: 6번째 AI Grok Build의 렌더러 — 마법사(Body 전용 · 자동 활성화 금지), 한도 병합(grok? 필드)·요금제 표시,
 * 첫 실행·설정 진단 줄(설치 여부만), `M3 · 다크 X 테크노킹` 픽셀봇(16행×16열 · 6상태 · 8×8 미니 · 부스트 v4 배속 · HEX/인라인 style 없음).
 * 인증 정보는 어느 화면에도 없다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotConditionTier, CliQuotaPayload, PersonalPlansConfig, SetupDiagnoseResult } from '../../../contracts/ipc-channels';
import { MiniBot, PixelBot, GROK_ROWS, maskRows } from '../../../src/renderer/components/office/PixelBot';
import { FirstRunSetup } from '../../../src/renderer/components/setup/FirstRunSetup';
import { CLI_GLYPH, CLI_LABEL } from '../../../src/renderer/data/bridge';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import { restKindOf } from '../../../src/renderer/logic/office';
import { mergeQuotaSnapshots, prefillPlans, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import {
  AI_KEYS,
  DEFAULT_PLANS,
  PLAN_CATALOG,
  activeAis,
  addRole,
  aiToCli,
  buildRolesForOrg,
  canAdvance,
  canLeadAs,
  changeRoleAi,
  cliToAi,
  headCapableAis,
  modelsFor,
  sanitizeRoles,
  setRoleRank,
  tokenAllocation,
  validateRoles,
  type WizardRole,
} from '../../../src/renderer/logic/wizard';

const seq = (): (() => string) => { let n = 0; return () => `r${++n}`; };
const quota = (partial: Partial<CliQuotaPayload>): CliQuotaPayload => ({
  cli: 'grok', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null,
  fiveHour: { remainingPct: 80, resetsAt: null }, weekly: { remainingPct: 60, resetsAt: null }, condition: 'fresh', source: 'cli-live', error: null, ...partial,
} as CliQuotaPayload);
const NO_STYLE_NO_HEX = /\sstyle=|#[0-9a-fA-F]{3,8}\b/;

describe('마법사: Body 전용 · 자동 활성화 금지(REQ-3)', () => {
  const on: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'pro' };

  it('카탈로그: 구독·종량제·비활성, 기본 모델 grok-4.6, 기본값은 꺼짐, 표시 이름·글리프', () => {
    expect(AI_KEYS).toContain('grok');
    expect(aiToCli('grok')).toBe('grok');
    expect(cliToAi('grok')).toBe('grok');
    expect(PLAN_CATALOG.grok.freeCli).toBe(false);
    expect(PLAN_CATALOG.grok.plans.map((p) => p.id)).toEqual(['pro', 'pay-as-you-go', 'disabled']);
    expect(modelsFor('grok', on)[0]).toBe('grok-4.6');
    expect(DEFAULT_PLANS.grok).toBe('disabled');
    expect(CLI_LABEL.grok).toBe('Grok');
    expect(CLI_GLYPH.grok).toBeTruthy();
  });

  it('켜져 있으면 조직도에 Body 한 팀이 더해지고 Head는 grok이 아니다. 꺼져 있으면 끼어들지 않는다', () => {
    const roles = buildRolesForOrg('A', on, seq());
    expect(roles.filter((r) => r.rank === 'Head').map((r) => r.cli)).not.toContain('grok');
    expect(roles.at(-1)).toMatchObject({ rank: 'Body', cli: 'grok', model: 'grok-4.6', effort: 'medium' });
    expect(validateRoles(roles)).toEqual([]);
    expect(buildRolesForOrg('A', { ...on, grok: 'disabled' }, seq()).map((r) => r.cli)).not.toContain('grok');
  });

  it('grok만 켜면 Head를 정할 수 없어 다음 단계로 못 간다', () => {
    const only: PersonalPlansConfig = { claude: 'disabled', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'pro' };
    expect(activeAis(only)).toEqual(['grok']);
    expect(headCapableAis(only)).toEqual([]);
    expect(buildRolesForOrg('A', only, seq())).toEqual([]);
    expect(canAdvance(2, { name: 'a', dirPath: 'b', plans: only, topic: '', roles: [] })).toBe(false);
    expect(canAdvance(2, { name: 'a', dirPath: 'b', plans: on, topic: '', roles: [] })).toBe(true);
    expect(canLeadAs('grok', 'Head')).toBe(false);
    expect(canLeadAs('grok', 'Body')).toBe(true);
  });

  it('Head를 grok으로 바꾸거나 grok을 Head로 올리는 요청은 무시되고, 검증·정리가 Head grok을 막는다', () => {
    const roles = buildRolesForOrg('A', on, seq());
    const head = roles.find((r) => r.rank === 'Head')!;
    expect(changeRoleAi(roles, head.id, 'grok', on)).toEqual(roles);
    const gk = roles.find((r) => r.cli === 'grok')!;
    expect(setRoleRank(roles, gk.id, 'Head')).toEqual(roles);
    const forced: WizardRole[] = roles.map((r) => (r.id === head.id ? { ...r, cli: 'grok' } : r));
    expect(validateRoles(forced).join(' ')).toContain('Grok은 Head');
    expect(validateRoles(forced).join(' ')).not.toContain('딥시크는 Head');
    expect(sanitizeRoles(forced, on).find((r) => r.id === head.id)?.cli).not.toBe('grok');
    expect(addRole([], on, seq())[0]!.cli).not.toBe('grok');
  });

  it('토큰 배분에 grok 몫이 생기고 합은 100이다', () => {
    const alloc = tokenAllocation(on);
    expect(alloc.grok).toBeGreaterThan(0);
    expect(Object.values(alloc).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('한도 병합 · 자동 감지(REQ-3)', () => {
  const four = { claude: DEMO_QUOTA.claude, codex: DEMO_QUOTA.codex, agy: DEMO_QUOTA.agy, copilot: DEMO_QUOTA.copilot };

  it('와이어의 grok 필드를 snapshots 한 객체로 합친다(없으면 그대로, deepseek와 함께여도 된다)', () => {
    expect(Object.keys(mergeQuotaSnapshots(four)).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
    const merged = mergeQuotaSnapshots(four, undefined, quota({}) as never);
    expect(merged.grok?.fiveHour?.remainingPct).toBe(80);
    expect(Object.keys(four)).not.toContain('grok'); // 원본은 건드리지 않는다
    const both = mergeQuotaSnapshots(four, { ...quota({}), cli: 'deepseek' } as never, quota({}) as never);
    expect(Object.keys(both).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
  });

  it('요금제 자동 감지는 grok을 켜지 않는다(로그인돼 있어도 사용자가 직접 고른다). 미설치로 감지되면 꺼짐으로 정리된다', () => {
    const snapshots: QuotaSnapshots = { ...four, grok: quota({}) };
    const r = prefillPlans(DEFAULT_PLANS, snapshots);
    expect(r.plans.grok).toBe('disabled');
    expect(r.detected).not.toContain('grok');
    expect(prefillPlans({ ...DEFAULT_PLANS, grok: 'pro' }, { ...four, grok: quota({ installed: false }) }).plans.grok).toBe('disabled');
  });

  it('소진은 5시간 창이면 보건실, 주간 창이면 묘지(구독형과 같은 규칙)', () => {
    expect(restKindOf(quota({ fiveHour: { windowLabel: '5h', usedPct: 100, remainingPct: 0, resetsAt: null } }))).toBe('five-hour');
    expect(restKindOf(quota({ weekly: { windowLabel: 'weekly', usedPct: 100, remainingPct: 0, resetsAt: null } }))).toBe('weekly');
    expect(restKindOf(quota({}))).toBe('none');
  });
});

describe('진단 화면: 설치 여부만(REQ-3)', () => {
  const render = (grok: SetupDiagnoseResult['grok']) => renderToStaticMarkup(createElement(FirstRunSetup, {
    initial: { ...DEMO_DIAGNOSE, ...(grok === undefined ? {} : { grok }) }, onDiagnosed: () => undefined, onEnter: () => undefined,
  }));

  it('설치됨(+버전) / 미설치 표시, 항목이 없으면 줄 자체가 없다. 인증 정보 입력란은 없다', () => {
    const installed = render({ installed: true, version: '0.9.1' });
    expect(installed).toContain('data-testid="grok-setup-row"');
    expect(installed).toContain('설치됨 · 0.9.1');
    expect(installed).toContain('실무(Body) · Head 대행 가능');
    const missing = render({ installed: false, version: null });
    expect(missing).toContain('미설치');
    expect(missing).toContain('공식 grok CLI');
    expect(render(undefined)).not.toContain('grok-setup-row');
    for (const html of [installed, missing]) expect(html).not.toMatch(/<input[^>]*(password|token|key)/i);
  });
});

describe('M3 · 다크 X 테크노킹 픽셀봇(REQ-4)', () => {
  const css = readFileSync(path.resolve(__dirname, '../../../src/renderer/styles/office.css'), 'utf8');
  const svg = (tier: BotConditionTier, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(PixelBot, { cli: 'grok', tier, working: false, animated: true, label: 'Grok 봇', ...extra }));

  it('도안은 시안 M3 그대로 16행×16열이고 팔레트 문자가 모두 클래스로 칠해진다', () => {
    expect(GROK_ROWS).toHaveLength(16);
    for (const row of GROK_ROWS) expect(row).toHaveLength(16);
    expect(GROK_ROWS[0]).toBe('.......WW.......'); // 안테나
    expect(GROK_ROWS[3]).toBe('...kKRRRRRRKk...'); // 붉은 레이저 선글라스
    expect(GROK_ROWS[8]).toBe('..OOKKKWWKKKOO..'); // 가슴 X 중앙 + 제트팩 불꽃
    expect(new Set(GROK_ROWS.join('').replaceAll('.', ''))).toEqual(new Set(['W', 'k', 'K', 'R', 'V', 'O', 'Y', 'S']));
    // 그룹 나누기: 네 그룹을 합치면 그림자(S)를 뺀 원본이 된다.
    const parts = ['Kk', 'RV', 'W', 'OY'].map((keep) => maskRows(GROK_ROWS, keep));
    const merged = GROK_ROWS.map((_, y) => [...GROK_ROWS[y]!].map((_ch, x) => parts.map((p) => p[y]![x]!).find((c) => c !== '.') ?? '.').join(''));
    expect(merged).toEqual(GROK_ROWS.map((row) => row.replaceAll('S', '.')));
  });

  it('쌩쌩: 수트·선글라스·X·불꽃이 별도 그룹이고 M3 팔레트 클래스를 쓴다', () => {
    const html = svg('fresh');
    for (const cls of ['bot-grok', 'tier-fresh', 'px-gk-all', 'px-gk-body', 'px-gk-visor-g', 'px-gk-x-g', 'px-gk-flame-g', 'px-gk-suit', 'px-gk-carbon', 'px-gk-visor', 'px-gk-x', 'px-gk-flame', 'px-gk-flame-core']) {
      expect(html, cls).toContain(cls);
    }
    expect(html.match(/<g class="px-gk-flame-g">(.*?)<\/g>/)?.[1]).not.toMatch(/px-gk-(suit|carbon|visor|x)\b/);
    expect(html).toContain('viewBox="0 0 16 16"');
    expect(html).not.toMatch(NO_STYLE_NO_HEX);
  });

  it('6상태(쌩쌩·작업 중·피곤·고열·보건실·묘지)가 모두 그려지고, 보건실은 침대·링거를 재사용하며 묘지는 X 문양 묘비·유령·불꽃 후광을 쓴다', () => {
    expect(svg('fresh', { working: true })).toContain('working');
    expect(svg('tired')).toContain('px-cup');
    expect(svg('tired')).toContain('px-gk-flame-g');
    expect(svg('overheated')).toContain('px-mask');
    const clinic = svg('exhausted', { restKind: 'five-hour' });
    expect(clinic).toContain('rest-clinic');
    for (const cls of ['px-bed', 'px-iv-bag', 'px-zz-group', 'px-gk-flame-g']) expect(clinic, cls).toContain(cls);
    const grave = svg('exhausted', { restKind: 'weekly' });
    expect(grave).toContain('rest-grave');
    for (const cls of ['px-anim-tomb', 'px-anim-ghost', 'px-anim-halo', 'px-tomb-stone', 'px-tomb-ink', 'px-spirit', 'px-gk-flame-core']) expect(grave, cls).toContain(cls);
    for (const html of [svg('fresh'), svg('tired'), svg('overheated'), clinic, grave]) expect(html).not.toMatch(NO_STYLE_NO_HEX);
  });

  it('animated=false면 정지 클래스가 붙고, 부스트가 켜지면 불꽃 배지가 붙는다', () => {
    expect(svg('fresh', { animated: false })).toContain('anim-static');
    expect(svg('fresh')).not.toContain('anim-static');
    const boosted = svg('fresh', { working: true, boostCount: 3 });
    expect(boosted).toContain('bot-boost-');
    expect(boosted).toContain('bot-boost-badge');
  });

  it('8×8 미니봇(안테나·선글라스·X·불꽃)', () => {
    const html = renderToStaticMarkup(createElement(MiniBot, { cli: 'grok', running: true, animated: true, label: '하위 세션' }));
    for (const cls of ['bot-grok', 'px-gk-suit', 'px-gk-carbon', 'px-gk-visor', 'px-gk-x', 'px-gk-flame']) expect(html, cls).toContain(cls);
    expect(html).toContain('viewBox="0 0 8 8"');
    expect(html).not.toMatch(NO_STYLE_NO_HEX);
  });

  it('기존 5-AI 봇 마크업은 그대로다(Grok 전용 그룹 클래스가 섞이지 않는다)', () => {
    for (const cli of ['claude', 'codex', 'agy', 'copilot', 'deepseek'] as const) {
      for (const tier of ['fresh', 'tired', 'overheated', 'exhausted'] as const) {
        const html = renderToStaticMarkup(createElement(PixelBot, { cli, tier, working: false, animated: true, label: 'x', restKind: tier === 'exhausted' ? 'weekly' : 'none' }));
        expect(html, `${cli}/${tier}`).not.toContain('px-gk-');
      }
    }
  });

  it('CSS: M3 팔레트가 rgb()로 있고, 6상태 모션(호버·스캔·불꽃)과 부스트 v4 배속(1/2·1/3)이 steps()로 있으며 정지·감소 모션 규칙이 덮는다. HEX 없음', () => {
    for (const rule of [
      /\.px-gk-suit \{ fill: rgb\(20, 22, 29\); \}/,
      /\.px-gk-visor \{ fill: rgb\(239, 68, 68\); \}/,
      /\.px-gk-flame \{ fill: rgb\(249, 115, 22\); \}/,
      /\.px-gk-flame-core \{ fill: rgb\(253, 224, 71\); \}/,
      /\.bot-grok\.tier-fresh\.working \.px-gk-all \{ animation: bot-gk-hover 0\.6s steps\(2, end\) infinite; \}/,
      /\.bot-grok\.tier-fresh\.working \.px-gk-flame-g \{ animation: bot-gk-thrust 0\.3s steps\(2, end\) infinite; \}/,
      /\.pixelbot\.bot-boost-2\.bot-grok\.tier-fresh\.working \.px-gk-all \{ animation-duration: 0\.3s; \}/,
      /\.pixelbot\.bot-boost-3\.bot-grok\.tier-fresh\.working \.px-gk-all \{ animation-duration: 0\.2s; \}/,
      /\.pixelbot\.bot-boost-2\.bot-grok\.tier-fresh\.working \.px-gk-flame-g \{ animation-duration: 0\.15s; \}/,
      /\.pixelbot\.bot-boost-3\.bot-grok\.tier-fresh\.working \.px-gk-flame-g \{ animation-duration: 0\.1s; \}/,
      /\.pixelbot\.anim-static \* \{ animation: none !important; \}/,
    ]) expect(css).toMatch(rule);
    const added = css.split('\n').filter((line) => /px-gk-|bot-grok|bot-gk-/.test(line)).join('\n');
    expect(added.length).toBeGreaterThan(400);
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
