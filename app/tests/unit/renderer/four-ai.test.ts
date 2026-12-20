/**
 * DEC-47(TASK-034): 4번째 공식 AI `copilot` — 요금제 카탈로그·3-AI 저장 데이터 호환·4사 자동 감지·표시 문구.
 */
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { CLI_GLYPH, CLI_LABEL } from '../../../src/renderer/data/bridge';
import { sessionSummary } from '../../../src/renderer/logic/project-manage';
import { applyDetection, planBadge, planIdFor, prefillPlans, quotaWindows, resetDate, windowName, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import { cliChoices } from '../../../src/renderer/logic/roles';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import {
  AI_KEYS,
  DEFAULT_PLANS,
  PLAN_CATALOG,
  activeAis,
  addRole,
  aiToCli,
  buildRolesForOrg,
  cliToAi,
  modelsFor,
  planIdOf,
  sanitizeRoles,
  tokenAllocation,
} from '../../../src/renderer/logic/wizard';

const LEGACY: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro' };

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

function seqId(): () => string {
  let n = 0;
  return () => `r${++n}`;
}

describe('REQ-1 4-AI 카탈로그', () => {
  it('copilot은 4번째 AI이고 CLI id가 같다', () => {
    expect(AI_KEYS).toEqual(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']); // TASK-139: 5번째 AI deepseek · TASK-156: 6번째 AI grok이 끝에 붙는다
    expect(aiToCli('copilot')).toBe('copilot');
    expect(cliToAi('copilot')).toBe('copilot');
    expect(PLAN_CATALOG.copilot.freeCli).toBe(true);
    expect(CLI_LABEL.copilot).toBe('Copilot');
    expect(CLI_GLYPH.copilot).toBe('P◇');
  });

  it('지시서의 요금제 5종 · 가중치 · 모델', () => {
    expect(PLAN_CATALOG.copilot.plans.map((p) => [p.id, p.weight, p.models])).toEqual([
      ['pro_plus', 85, ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6', 'claude-opus-4.6']],
      ['pro_student', 28, ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6']],
      ['pro', 28, ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6']],
      ['free', 6, ['auto', 'gpt-5-mini']],
      ['disabled', 0, []],
    ]);
    expect(PLAN_CATALOG.copilot.plans.map((p) => p.label)).toEqual([
      'GitHub Copilot Pro+ ($39/월 · 프리미엄 1,500회)',
      'GitHub Copilot Pro · 학생 무료 (프리미엄 200~300회)',
      'GitHub Copilot Pro ($10/월 · 프리미엄 300회)',
      'GitHub Copilot Free ($0 · 무료 · CLI 지원)',
      '비활성화 (사용 안 함)',
    ]);
  });

  it('기본 요금제와 전역 폴백은 copilot 비활성', () => {
    expect(DEFAULT_PLANS.copilot).toBe('disabled');
    expect(DEFAULT_GLOBAL_SETTINGS.fallbackPlans.copilot).toBe('disabled');
  });
});

describe('REQ-1 기존 3-AI 저장 데이터(copilot 미지정) 호환', () => {
  it('미지정은 disabled로 본다', () => {
    expect(planIdOf('copilot', LEGACY)).toBe('disabled');
    expect(activeAis(LEGACY)).toEqual(['claude', 'codex', 'gemini']);
    expect(modelsFor('copilot', LEGACY)).toEqual([]);
    expect(tokenAllocation(LEGACY)).toEqual({ claude: 66, codex: 17, gemini: 17, copilot: 0, deepseek: 0, grok: 0 });
    expect(cliChoices(LEGACY).find((c) => c.cli === 'copilot')).toEqual({ cli: 'copilot', label: 'Copilot', enabled: false });
  });

  it('조직도 구성·추가·정리에 copilot이 끼어들지 않고, 비활성 copilot 행은 활성 AI로 바뀐다', () => {
    expect(buildRolesForOrg('B', LEGACY, seqId()).map((r) => r.cli)).not.toContain('copilot');
    const fixed = sanitizeRoles([{ id: 'x', rank: 'Body', dept: '실무', cli: 'copilot', model: 'auto', effort: 'medium' }], LEGACY);
    expect(fixed[0]?.cli).toBe('claude');
    expect(sessionSummary([{ rank: 'Head', dept: 'a', cli: 'copilot', model: 'auto', effort: 'medium' }]).byCli).toEqual({ claude: 0, codex: 0, agy: 0, copilot: 1, deepseek: 0, grok: 0 });
  });

  it('copilot만 켜도 조직도를 만들 수 있다', () => {
    const only: PersonalPlansConfig = { claude: 'disabled', codex: 'disabled', gemini: 'disabled', copilot: 'free' };
    const roles = buildRolesForOrg('A', only, seqId());
    expect(roles.map((r) => r.cli)).toEqual(['copilot', 'copilot', 'copilot']);
    expect(roles[0]?.model).toBe('auto');
    expect(addRole(roles, only, seqId())).toHaveLength(4);
    expect(tokenAllocation(only)).toEqual({ claude: 0, codex: 0, gemini: 0, copilot: 100, deepseek: 0, grok: 0 });
  });
});

describe('REQ-2 4사 자동 감지', () => {
  const snapshots: QuotaSnapshots = {
    claude: quota({ cli: 'claude', installed: false, source: 'unavailable' }),
    codex: quota({ cli: 'codex', detectedPlan: 'go' }),
    agy: quota({ cli: 'agy', detectedPlan: null }),
    copilot: quota({ cli: 'copilot', detectedPlan: 'pro_student' }),
  };

  it('감지는 채우고, 미설치는 disabled + uninstalled, 요금제 미확인은 base 유지', () => {
    const base: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'plus', copilot: 'disabled' };
    const r = prefillPlans(base, snapshots);
    expect(r.plans).toEqual({ claude: 'disabled', codex: 'go', gemini: 'plus', copilot: 'pro_student', deepseek: 'disabled', grok: 'disabled' });
    expect(r.detected).toEqual(['codex', 'copilot']);
    expect(r.uninstalled).toEqual(['claude']);
  });

  it('스냅샷이 없거나 copilot 항목이 없으면 3-AI base를 disabled로 정규화한다', () => {
    expect(prefillPlans(LEGACY, null)).toEqual({ plans: { ...LEGACY, copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' }, detected: [], uninstalled: [] });
    const partial = { claude: quota({ detectedPlan: 'ultra' }) } as unknown as QuotaSnapshots;
    expect(prefillPlans(LEGACY, partial).plans).toEqual({ claude: 'ultra', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' });
  });

  it('copilot 요금제 id도 카탈로그에 있을 때만 받는다', () => {
    expect(planIdFor('copilot', 'pro_plus')).toBe('pro_plus');
    expect(planIdFor('copilot', 'enterprise')).toBeNull();
  });

  it('사용자가 고친 AI는 덮어쓰지 않는다', () => {
    const current: PersonalPlansConfig = { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'free' };
    const prefilled: PersonalPlansConfig = { claude: 'disabled', codex: 'go', gemini: 'pro', copilot: 'pro_student' };
    expect(applyDetection(current, prefilled, new Set(['codex', 'copilot'] as const))).toEqual({ claude: 'disabled', codex: 'free', gemini: 'pro', copilot: 'free', deepseek: 'disabled', grok: 'disabled' });
    expect(applyDetection(current, prefilled, new Set())).toEqual({ ...prefilled, deepseek: 'disabled', grok: 'disabled' });
  });

  it('카드 배지: 미설치 > 로그인 필요 > 자동 감지됨 > 수동 선택', () => {
    expect(planBadge(quota({ installed: false, loggedIn: false }), true).label).toBe('미설치');
    expect(planBadge(quota({ loggedIn: false }), true).label).toBe('로그인 필요');
    expect(planBadge(quota({}), true).label).toBe('자동 감지됨');
    expect(planBadge(quota({}), false).label).toBe('수동 선택');
    expect(planBadge(undefined, false).label).toBe('수동 선택');
  });

  it('화면 분기는 문구가 아니라 kind로 한다', () => {
    expect(planBadge(quota({ installed: false }), false).kind).toBe('uninstalled');
    expect(planBadge(quota({ loggedIn: false }), false).kind).toBe('login');
    expect(planBadge(quota({}), true).kind).toBe('auto');
    expect(planBadge(undefined, false).kind).toBe('manual');
  });

  it('설치됐지만 사용량만 줄 때(source unavailable)는 base를 유지하고 감지로 치지 않는다', () => {
    const r = prefillPlans(LEGACY, { claude: quota({ source: 'unavailable', detectedPlan: 'ultra' }) } as unknown as QuotaSnapshots);
    expect(r.plans.claude).toBe('max');
    expect(r.detected).toEqual([]);
    expect(r.uninstalled).toEqual([]);
  });

  it('로그인이 안 된 CLI라도 감지된 요금제가 있으면 채운다(배지는 로그인 필요)', () => {
    const r = prefillPlans(LEGACY, { copilot: quota({ cli: 'copilot', loggedIn: false, detectedPlan: 'pro' }) } as unknown as QuotaSnapshots);
    expect(r.plans.copilot).toBe('pro');
    expect(r.detected).toEqual(['copilot']);
  });

  it('감지된 id가 disabled여도 카탈로그에 있으면 그대로 받는다', () => {
    expect(planIdFor('copilot', 'disabled')).toBe('disabled');
    expect(prefillPlans(DEFAULT_PLANS, { copilot: quota({ cli: 'copilot', detectedPlan: 'disabled' }) } as unknown as QuotaSnapshots).plans.copilot).toBe('disabled');
  });

  it('3-AI 저장분(copilot 없음)을 current로 줘도 copilot은 disabled로 읽는다', () => {
    const prefilled: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' };
    expect(applyDetection(LEGACY, prefilled, new Set(['copilot'] as const)).copilot).toBe('disabled');
    expect(applyDetection(LEGACY, prefilled, new Set()).copilot).toBe('pro_student');
  });
});

describe('quotaWindows — 필드가 아니라 라벨로 구분한다', () => {
  const w = (windowLabel: '5h' | 'weekly' | 'monthly') => ({ windowLabel, remainingPct: 50, usedPct: 50, resetsAt: '2027-01-01T00:00:00Z' });

  it('월간 창이 weekly 필드에 와도, fiveHour 필드에 와도 찾는다', () => {
    expect(quotaWindows(quota({ weekly: w('monthly') })).map((x) => x.windowLabel)).toEqual(['monthly']);
    expect(quotaWindows(quota({ fiveHour: w('monthly') })).map((x) => x.windowLabel)).toEqual(['monthly']);
  });

  it('5h → weekly → monthly 순으로 정렬하고, 없으면 빈 배열', () => {
    expect(quotaWindows(quota({ fiveHour: w('weekly'), weekly: w('5h') })).map((x) => x.windowLabel)).toEqual(['5h', 'weekly']);
    expect(quotaWindows(quota({}))).toEqual([]);
    expect(quotaWindows(undefined)).toEqual([]);
  });
});

describe('REQ-3 · REQ-4 한도 창 이름과 초기화 날짜', () => {
  it('windowLabel을 그대로 한국어로 옮긴다', () => {
    expect(windowName('5h')).toBe('5시간');
    expect(windowName('weekly')).toBe('주간');
    expect(windowName('monthly')).toBe('월간');
  });

  it('월간 초기화일은 UTC 날짜로 보이고, 잘못된 값은 빈 문자열', () => {
    expect(resetDate('2027-01-01T00:00:00Z')).toBe('2027-01-01');
    expect(resetDate(null)).toBe('');
    expect(resetDate('not-a-date')).toBe('');
  });
});
