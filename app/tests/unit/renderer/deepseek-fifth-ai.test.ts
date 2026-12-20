/**
 * TASK-139 REQ-3·4·5·6: 5번째 AI 딥시크의 렌더러 — 마법사(종량제 · Body 전용), 한도 한 줄(막대 없음)·키 감지 표시·보건실 판정·배지,
 * 고래 픽셀봇(16행×16열 도안 · 몸/눈/꼬리/물줄기 별도 그룹 · 상태 6종 · 8×8 미니 · 모션 규칙 · HEX/인라인 style 없음).
 * 키 값은 어느 화면에도 없다(키 감지 여부 boolean만).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotConditionTier, CliQuotaPayload, PersonalPlansConfig, SetupDiagnoseResult } from '../../../contracts/ipc-channels';
import { FirstRunSetup } from '../../../src/renderer/components/setup/FirstRunSetup';
import { DEEPSEEK_MINI_ROWS, DEEPSEEK_ROWS, MiniBot, PixelBot, maskRows } from '../../../src/renderer/components/office/PixelBot';
import { CLI_GLYPH, CLI_LABEL } from '../../../src/renderer/data/bridge';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import { conditionOf, deepseekBadge, restKindOf } from '../../../src/renderer/logic/office';
import { deepseekLine, effectivePlan, mergeQuotaSnapshots, planBadge, prefillPlans, quotaStatus, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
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

const KEY = 'sk-test-official-0123456789abcdef';
const seq = (): (() => string) => { let n = 0; return () => `r${++n}`; };
const quota = (partial: Partial<CliQuotaPayload>): CliQuotaPayload => ({
  cli: 'deepseek', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: 'pay-as-you-go', rawPlanLabel: '잔액 약 $3.40',
  fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...partial,
});

describe('마법사: 종량제 · Body 전용(REQ-4)', () => {
  const on: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go' };

  it('카탈로그: 종량제 한 가지 + 비활성, 기본 모델은 deepseek-flash, 무료 CLI 아님, 기본값은 꺼짐', () => {
    expect(AI_KEYS).toContain('deepseek');
    expect(aiToCli('deepseek')).toBe('deepseek');
    expect(cliToAi('deepseek')).toBe('deepseek');
    expect(PLAN_CATALOG.deepseek.freeCli).toBe(false);
    expect(PLAN_CATALOG.deepseek.plans.map((p) => p.id)).toEqual(['pay-as-you-go', 'disabled']);
    expect(PLAN_CATALOG.deepseek.plans[0]!.label).toContain('종량제');
    expect(modelsFor('deepseek', on)[0]).toBe('deepseek-flash');
    expect(modelsFor('deepseek', on)).toContain('deepseek-v4-pro');
    expect(DEFAULT_PLANS.deepseek).toBe('disabled');
    expect(CLI_LABEL.deepseek).toBe('DeepSeek');
    expect(CLI_GLYPH.deepseek).toBe('D≈');
  });

  it('켜져 있으면 조직도에 Body 한 팀이 더해지고, Head는 딥시크가 아니다', () => {
    const roles = buildRolesForOrg('A', on, seq());
    expect(roles.filter((r) => r.rank === 'Head').map((r) => r.cli)).not.toContain('deepseek');
    expect(roles.at(-1)).toMatchObject({ rank: 'Body', cli: 'deepseek', model: 'deepseek-flash', effort: 'medium', dept: '코드 보조팀 (DeepSeek)' });
    expect(validateRoles(roles)).toEqual([]);
    // 꺼져 있으면 끼어들지 않는다.
    expect(buildRolesForOrg('A', { ...on, deepseek: 'disabled' }, seq()).map((r) => r.cli)).not.toContain('deepseek');
  });

  it('딥시크만 켜면 Head를 정할 수 없어 다음 단계로 못 간다(조직도 비어 있음)', () => {
    const only: PersonalPlansConfig = { claude: 'disabled', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'pay-as-you-go' };
    expect(activeAis(only)).toEqual(['deepseek']);
    expect(headCapableAis(only)).toEqual([]);
    expect(buildRolesForOrg('A', only, seq())).toEqual([]);
    expect(canAdvance(2, { name: 'a', dirPath: 'b', plans: only, topic: '', roles: [] })).toBe(false);
    expect(canAdvance(2, { name: 'a', dirPath: 'b', plans: on, topic: '', roles: [] })).toBe(true);
    expect(canLeadAs('deepseek', 'Head')).toBe(false);
    expect(canLeadAs('deepseek', 'Body')).toBe(true);
  });

  it('Head를 딥시크로 바꾸거나 딥시크를 Head로 올리는 요청은 무시되고, 검증이 Head 딥시크를 막는다', () => {
    const roles = buildRolesForOrg('A', on, seq());
    const head = roles.find((r) => r.rank === 'Head')!;
    expect(changeRoleAi(roles, head.id, 'deepseek', on)).toEqual(roles);
    const ds = roles.find((r) => r.cli === 'deepseek')!;
    expect(setRoleRank(roles, ds.id, 'Head')).toEqual(roles);
    const forced: WizardRole[] = roles.map((r) => (r.id === head.id ? { ...r, cli: 'deepseek' } : r));
    expect(validateRoles(forced).join(' ')).toContain('딥시크는 Head');
    // 요금제 정리: Head 딥시크는 Head를 맡을 수 있는 AI로 바뀐다.
    expect(sanitizeRoles(forced, on).find((r) => r.id === head.id)?.cli).not.toBe('deepseek');
    expect(addRole([], on, seq())[0]).toMatchObject({ rank: 'Head' });
    expect(addRole([], on, seq())[0]!.cli).not.toBe('deepseek');
  });

  it('토큰 배분에 딥시크 몫이 생기고 합은 100이다', () => {
    const alloc = tokenAllocation(on);
    expect(alloc.deepseek).toBeGreaterThan(0);
    expect(Object.values(alloc).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('한도 표시(REQ-3): 막대 대신 한 줄 · 컨디션 · 보건실', () => {
  it('한 줄: 잔액 · 키 없음 · 확인 불가 · 감지 전. 키 값은 없다', () => {
    expect(deepseekLine(quota({}))).toBe('종량제 · $3.40 (11% / $30)'); // TASK-145: $30 충전 기준 퍼센트
    expect(deepseekLine(quota({ rawPlanLabel: 'Deploy.com 연결됨' }))).toBe('종량제 · Deploy.com 연결됨');
    expect(deepseekLine(quota({ loggedIn: false, condition: 'exhausted', source: 'unavailable', detectedPlan: null }))).toBe('종량제 · API 키 없음');
    expect(deepseekLine(quota({ loggedIn: null, source: 'unavailable', rawPlanLabel: null }))).toBe('종량제 · 잔액 확인 불가');
    expect(deepseekLine(undefined)).toBe('종량제 · 감지 전');
    expect(deepseekLine(quota({}))).not.toContain(KEY);
  });

  it('상태 문구: 키 감지됨 / 키 없음 / 잔액 확인 불가', () => {
    expect(quotaStatus(quota({}))).toEqual({ label: '키 감지됨', tone: 'done' });
    expect(quotaStatus(quota({ loggedIn: false, condition: 'exhausted', source: 'unavailable' })).label).toBe('키 없음');
    expect(quotaStatus(quota({ loggedIn: null, source: 'unavailable' })).label).toBe('키 감지됨 · 잔액 확인 불가');
    expect(planBadge(quota({ loggedIn: false }), false)).toMatchObject({ kind: 'login', label: '키 없음' });
  });

  it('와이어의 deepseek 필드를 snapshots 한 객체로 합친다(없으면 그대로)', () => {
    const four = { claude: DEMO_QUOTA.claude, codex: DEMO_QUOTA.codex, agy: DEMO_QUOTA.agy, copilot: DEMO_QUOTA.copilot };
    expect(Object.keys(mergeQuotaSnapshots(four)).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
    const merged = mergeQuotaSnapshots(four, quota({}) as never);
    expect(merged.deepseek?.rawPlanLabel).toBe('잔액 약 $3.40');
    expect(Object.keys(four)).not.toContain('deepseek'); // 원본은 건드리지 않는다
  });

  it('컨디션: 잔액 $1.00 미만 = 피곤, $0.20 미만·키 없음 = 방전이고 묘지가 아니라 보건실(five-hour)로 간다', () => {
    const t = { tiredMaxPct: 30, overheatedMaxPct: 15 };
    expect(conditionOf(quota({}), t)).toBe('fresh');
    expect(conditionOf(quota({ condition: 'tired' }), t)).toBe('tired');
    const low = quota({ condition: 'exhausted' });
    expect(conditionOf(low, t)).toBe('exhausted');
    expect(restKindOf(low)).toBe('five-hour');
    const noKey = quota({ loggedIn: false, condition: 'exhausted', source: 'unavailable', detectedPlan: null });
    expect(restKindOf(noKey)).toBe('five-hour');
    expect(restKindOf(quota({}))).toBe('none');
  });

  it('이름표 배지: 남은 %·시각이 없어 잔액 문구만', () => {
    expect(deepseekBadge('fresh')).toBe('');
    expect(deepseekBadge('tired')).toBe('💧 잔액 적음');
    expect(deepseekBadge('exhausted')).toBe('🪫 잔액 부족');
  });

  it('요금제 자동 감지는 딥시크를 켜지 않는다(키·claude가 있어도 사용자가 종량제를 직접 고른다)', () => {
    const snapshots: QuotaSnapshots = { claude: DEMO_QUOTA.claude, codex: DEMO_QUOTA.codex, agy: DEMO_QUOTA.agy, copilot: DEMO_QUOTA.copilot, deepseek: quota({}) };
    const r = prefillPlans(DEFAULT_PLANS, snapshots);
    expect(r.plans.deepseek).toBe('disabled');
    expect(r.detected).not.toContain('deepseek');
    expect(effectivePlan('deepseek', snapshots, { planOverrides: undefined, fallbackPlans: { ...DEFAULT_PLANS, deepseek: 'pay-as-you-go' } })).toEqual({ planId: 'pay-as-you-go', source: 'fallback' });
    // claude 실행 파일이 없으면(= 딥시크도 못 돌림) 꺼짐으로 정리된다.
    expect(prefillPlans({ ...DEFAULT_PLANS, deepseek: 'pay-as-you-go' }, { ...snapshots, deepseek: quota({ installed: false }) }).plans.deepseek).toBe('disabled');
  });
});

describe('첫 실행 진단 화면: 키 감지 여부만(REQ-4)', () => {
  const render = (deepseek: SetupDiagnoseResult['deepseek']) => renderToStaticMarkup(createElement(FirstRunSetup, {
    initial: { ...DEMO_DIAGNOSE, ...(deepseek === undefined ? {} : { deepseek }) }, onDiagnosed: () => undefined, onEnter: () => undefined,
  }));

  it('키 감지됨 / 키 없음 / Claude Code 필요 표시, 항목이 없으면 줄 자체가 없다. 키 값은 없다', () => {
    const detected = render({ claudeInstalled: true, keyDetected: true });
    expect(detected).toContain('data-testid="deepseek-setup-row"');
    expect(detected).toContain('키 감지됨');
    expect(detected).toContain('DeepSeek 서버로 전송됩니다');
    expect(detected).not.toContain('Claude Code 필요');
    const missing = render({ claudeInstalled: false, keyDetected: false });
    expect(missing).toContain('키 없음');
    expect(missing).toContain('Claude Code 필요');
    expect(missing).toContain('DEEPSEEK_API_KEY');
    expect(missing).toContain('앱은 키를 입력받거나 저장하지 않습니다');
    expect(render(undefined)).not.toContain('deepseek-setup-row');
    for (const html of [detected, missing]) expect(html).not.toMatch(/sk-[A-Za-z0-9]{6,}/);
  });
});

describe('고래 픽셀봇(REQ-5)', () => {
  const css = readFileSync(path.resolve(__dirname, '../../../src/renderer/styles/office.css'), 'utf8');
  const svg = (tier: BotConditionTier, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(PixelBot, { cli: 'deepseek', tier, working: false, animated: true, label: '딥시크 봇', ...extra }));

  it('도안은 시안 2안 그대로 16행×16열이고 팔레트 문자가 모두 클래스로 칠해진다(몸·눈·꼬리·물줄기·그림자)', () => {
    expect(DEEPSEEK_ROWS).toHaveLength(16);
    for (const row of DEEPSEEK_ROWS) expect(row).toHaveLength(16);
    expect(DEEPSEEK_ROWS[1]).toBe('.......cc.......'); // 물줄기
    expect(DEEPSEEK_ROWS[8]).toBe('....dHHHHHHdttt.'); // 꼬리
    expect(DEEPSEEK_ROWS[5]).toBe('....HEHHHHEH....'); // 눈
    expect(new Set(DEEPSEEK_ROWS.join('').replaceAll('.', ''))).toEqual(new Set(['c', 'd', 'H', 'h', 'W', 't', 'E', 'S']));
    // 그룹 나누기: 네 그룹을 합치면 그림자(S)를 뺀 원본이 된다.
    const parts = ['HhdW', 'E', 't', 'c'].map((keep) => maskRows(DEEPSEEK_ROWS, keep));
    const merged = DEEPSEEK_ROWS.map((_, y) => [...DEEPSEEK_ROWS[y]!].map((_ch, x) => parts.map((p) => p[y]![x]!).find((c) => c !== '.') ?? '.').join(''));
    expect(merged).toEqual(DEEPSEEK_ROWS.map((row) => row.replaceAll('S', '.')));
  });

  it('쌩쌩: 몸·눈·꼬리·물줄기가 별도 그룹이고 고래 팔레트 클래스를 쓴다', () => {
    const html = svg('fresh');
    for (const cls of ['bot-deepseek', 'tier-fresh', 'px-ds-all', 'px-ds-body', 'px-ds-eyes', 'px-ds-tail-g', 'px-ds-spout-g', 'px-ds-head', 'px-ds-head-lt', 'px-ds-dark', 'px-ds-belly', 'px-ds-spout', 'px-ds-tail', 'px-k-E']) {
      expect(html, cls).toContain(cls);
    }
    // 꼬리 그룹 안에는 꼬리 색만, 물줄기 그룹 안에는 물줄기 색만.
    expect(html.match(/<g class="px-ds-tail-g">(.*?)<\/g>/)?.[1]).not.toMatch(/px-ds-(head|belly|spout)/);
    expect(html.match(/<g class="px-ds-spout-g">(.*?)<\/g>/)?.[1]).not.toMatch(/px-ds-(head|belly|tail)/);
    expect(html).toContain('viewBox="0 0 16 16"');
    expect(html).not.toMatch(/ style=|#[0-9a-fA-F]{3,8}\b/); // 인라인 style·HEX 금지(DEC-33)
  });

  it('상태 6종이 모두 그려지고 기존 겹침 효과·보건실·묘지를 재사용하거나 딥시크 전용 도안을 쓴다', () => {
    expect(svg('tired')).toContain('px-cup'); // 피곤: 땀·컵
    expect(svg('overheated')).toContain('px-mask'); // 고열: 수건·마스크
    const clinic = svg('exhausted', { restKind: 'five-hour' });
    expect(clinic).toContain('rest-clinic');
    for (const cls of ['px-bed', 'px-iv-bag', 'px-zz-group']) expect(clinic, cls).toContain(cls); // 보건실 침대·링거 재사용
    const grave = svg('exhausted', { restKind: 'weekly' });
    expect(grave).toContain('rest-grave');
    for (const cls of ['px-anim-tomb', 'px-anim-ghost', 'px-anim-halo', 'px-tomb-stone', 'px-tomb-ink', 'px-spirit', 'px-ds-spout']) expect(grave, cls).toContain(cls); // 고래 문양 묘비·유령·후광
    for (const html of [svg('tired'), svg('overheated'), clinic, grave]) expect(html).not.toMatch(/ style=|#[0-9a-fA-F]{3,8}\b/);
  });

  it('animated=false면 정지 클래스가 붙고, 작업 중이면 working 클래스가 붙는다', () => {
    expect(svg('fresh', { animated: false })).toContain('anim-static');
    expect(svg('fresh', { working: true })).toContain('working');
    expect(svg('fresh')).not.toContain('anim-static');
  });

  it('8×8 미니 고래 도안(물줄기·꼬리·흰 배)', () => {
    expect(DEEPSEEK_MINI_ROWS).toHaveLength(8);
    for (const row of DEEPSEEK_MINI_ROWS) expect(row).toHaveLength(8);
    const html = renderToStaticMarkup(createElement(MiniBot, { cli: 'deepseek', running: true, animated: true, label: '하위 세션' }));
    for (const cls of ['bot-deepseek', 'px-ds-spout', 'px-ds-tail', 'px-ds-belly', 'px-ds-head', 'px-mini-eye']) expect(html, cls).toContain(cls);
    expect(html).toContain('viewBox="0 0 8 8"');
    expect(html).not.toMatch(/ style=|#[0-9a-fA-F]{3,8}\b/);
  });

  it('CSS: 파도 출렁 모션(대기 2초 4단계·작업 점프 −2칸 0.6초·꼬리 0.5초)이 steps()로 있고, 정지·감소 모션 규칙이 모두 덮는다. HEX 없음', () => {
    for (const rule of [
      /\.bot-deepseek\.tier-fresh:not\(\.working\) \.px-ds-all \{ animation: bot-ds-wave 2s steps\(4, end\) infinite; \}/,
      /\.bot-deepseek\.tier-fresh:not\(\.working\) \.px-ds-tail-g \{ animation: bot-ds-swing 2s steps\(4, end\) infinite; \}/,
      /\.bot-deepseek\.tier-fresh\.working \.px-ds-all \{ animation: bot-ds-hop 0\.6s steps\(2, end\) infinite; \}/,
      /\.bot-deepseek\.tier-fresh\.working \.px-ds-tail-g \{ animation: bot-ds-swing 0\.5s steps\(4, end\) infinite; \}/,
      /\.bot-deepseek\.tier-fresh\.working \.px-ds-spout-g \{ animation: bot-ds-rise 0\.5s steps\(2, end\) infinite; \}/,
      /@keyframes bot-ds-hop \{\s*50% \{ transform: translateY\(-2px\); \}/,
      /\.pixelbot\.anim-static \* \{ animation: none !important; \}/,
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.pixelbot \* \{ animation: none !important; \}/,
    ]) expect(css).toMatch(rule);
    const added = css.split('\n').filter((line) => /px-ds-|bot-deepseek|bot-ds-/.test(line)).join('\n');
    expect(added.length).toBeGreaterThan(200);
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(added).toMatch(/rgb\(77, 107, 254\)/);
  });
});
