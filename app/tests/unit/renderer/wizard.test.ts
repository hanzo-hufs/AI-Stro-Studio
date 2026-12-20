import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  DEFAULT_PLANS,
  PLAN_CATALOG,
  activeAis,
  addRole,
  analyzeTopic,
  buildCreateRequest,
  buildRolesForOrg,
  canAdvance,
  changeRoleAi,
  cliToAi,
  detectCloudPath,
  effortsFor,
  isHighCostSelection,
  modelsFor,
  removeRole,
  sanitizeRoles,
  setRoleRank,
  tokenAllocation,
  validateRoles,
  type WizardRole,
} from '../../../src/renderer/logic/wizard';

function seqId(): () => string {
  let n = 0;
  return () => `r${++n}`;
}

const ALL_ON: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro' };

describe('5단계 마법사 — AI · 개인 요금제', () => {
  it('개인 요금제 선택지만 노출한다(Claude 3+비활성, Codex 6+비활성, Gemini 5+비활성)', () => {
    expect(PLAN_CATALOG.claude.plans.map((p) => p.id)).toEqual(['ultra', 'max', 'pro', 'disabled']);
    expect(PLAN_CATALOG.codex.plans.map((p) => p.id)).toEqual(['pro_500', 'pro_200', 'pro_100', 'plus', 'go', 'free', 'disabled']);
    expect(PLAN_CATALOG.gemini.plans.map((p) => p.id)).toEqual(['ultra_20x', 'ultra_5x', 'pro', 'plus', 'free', 'disabled']);
  });

  it('비활성 AI를 제외한 활성 목록을 만든다', () => {
    expect(activeAis(ALL_ON)).toEqual(['claude', 'codex', 'gemini']);
    expect(activeAis({ claude: 'disabled', codex: 'free', gemini: 'disabled' })).toEqual(['codex']);
  });

  it('토큰 배분은 요금제 가중치 비율이며 합이 항상 100이다', () => {
    const a = tokenAllocation(DEFAULT_PLANS);
    expect(a.claude + a.codex + a.gemini).toBe(100);
    expect(a.claude).toBeGreaterThan(a.codex);
    // max 95 / plus 24 / pro 24 → 66.4 / 16.8 / 16.8 → 최대 잔여 반올림 66 / 17 / 17
    expect(a).toEqual({ claude: 66, codex: 17, gemini: 17, copilot: 0, deepseek: 0, grok: 0 });
  });

  it('비활성 AI는 배분 0, 단독 활성 AI는 100, 모두 비활성이면 전부 0', () => {
    expect(tokenAllocation({ claude: 'disabled', codex: 'plus', gemini: 'pro' })).toEqual({ claude: 0, codex: 50, gemini: 50, copilot: 0, deepseek: 0, grok: 0 });
    expect(tokenAllocation({ claude: 'disabled', codex: 'disabled', gemini: 'free' })).toEqual({ claude: 0, codex: 0, gemini: 100, copilot: 0, deepseek: 0, grok: 0 });
    expect(tokenAllocation({ claude: 'disabled', codex: 'disabled', gemini: 'disabled' })).toEqual({ claude: 0, codex: 0, gemini: 0, copilot: 0, deepseek: 0, grok: 0 });
  });

  it('요금제별 모델 목록과 CLI별 추론 수준(C-01 SUPPORTED_EFFORTS)을 돌려준다', () => {
    expect(modelsFor('claude', ALL_ON)[0]).toBe('Opus 5.5');
    expect(modelsFor('gemini', { ...ALL_ON, gemini: 'free' })).toEqual(['gemini-4-hydrogen (무료)']);
    expect(modelsFor('codex', { ...ALL_ON, codex: 'disabled' })).toEqual([]);
    expect(effortsFor('claude')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(effortsFor('gemini')).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(cliToAi('agy')).toBe('gemini');
  });
});

describe('5단계 마법사 — 주제 분석 → 추천 조직도', () => {
  it('소프트웨어 키워드가 많으면 B안(IT 제품팀)', () => {
    const r = analyzeTopic('사내 재무 대시보드 웹앱과 API 백엔드 구축');
    expect(r.recommended).toBe('B');
    expect(r.itHits.length).toBeGreaterThan(0);
  });

  it('시각·미디어 키워드가 더 많으면 C안(크리에이티브)', () => {
    expect(analyzeTopic('3D 제품 쇼케이스 + 홍보 이미지').recommended).toBe('C');
  });

  it('특정 성격이 없거나 비어 있으면 A안(표준 5부서)', () => {
    expect(analyzeTopic('신사업 런칭 전략·운영 통합').recommended).toBe('A');
    expect(analyzeTopic('   ').recommended).toBe('A');
  });

  it('대소문자를 가리지 않고 중복 키워드는 한 번만 근거로 쓴다', () => {
    const r = analyzeTopic('API api Api 서버');
    expect(r.recommended).toBe('B');
    expect(r.keywords).toEqual(['api', '서버']);
  });
});

describe('5단계 마법사 — 조직도 · 모델 편집', () => {
  it('B안은 Head 1 + Body 2이며 활성 AI 선호 순서로 배정한다', () => {
    const roles = buildRolesForOrg('B', ALL_ON, seqId());
    expect(roles.map((r) => r.rank)).toEqual(['Head', 'Body', 'Body']);
    expect(roles.map((r) => r.cli)).toEqual(['agy', 'claude', 'codex']);
    expect(roles[0]?.id).toBe('r1');
  });

  it('비활성 AI는 조직도에서 자동 제외된다', () => {
    const roles = buildRolesForOrg('A', { claude: 'pro', codex: 'disabled', gemini: 'disabled' }, seqId());
    expect(roles.every((r) => r.cli === 'claude')).toBe(true);
  });

  it('무료 요금제는 기본 추론 수준을 medium으로 낮춘다', () => {
    const roles = buildRolesForOrg('B', { claude: 'disabled', codex: 'free', gemini: 'free' }, seqId());
    expect(roles.every((r) => r.effort === 'medium')).toBe(true);
  });

  it('활성 AI가 없으면 빈 조직도', () => {
    expect(buildRolesForOrg('A', { claude: 'disabled', codex: 'disabled', gemini: 'disabled' }, seqId())).toEqual([]);
  });

  it('D안 커스텀: 부서 추가는 Body 행을 덧붙인다', () => {
    const gen = seqId();
    const roles = addRole(buildRolesForOrg('D', ALL_ON, gen), ALL_ON, gen);
    expect(roles).toHaveLength(3);
    expect(roles[2]?.rank).toBe('Body');
    expect(roles[2]?.dept).toBe('커스텀 실무팀 2');
  });

  it('D안 커스텀: 삭제는 최소 1행을 남기고, Head를 지우면 첫 행이 Head가 된다', () => {
    const gen = seqId();
    const roles = buildRolesForOrg('D', ALL_ON, gen);
    const afterHeadRemoved = removeRole(roles, 'r1');
    expect(afterHeadRemoved).toHaveLength(1);
    expect(afterHeadRemoved[0]?.rank).toBe('Head');
    expect(removeRole(afterHeadRemoved, afterHeadRemoved[0]?.id ?? '')).toHaveLength(1);
  });

  it('D안 커스텀: Head는 하나만 — 다른 행을 Head로 바꾸면 기존 Head는 Body', () => {
    const roles = setRoleRank(buildRolesForOrg('B', ALL_ON, seqId()), 'r3', 'Head');
    expect(roles.filter((r) => r.rank === 'Head').map((r) => r.id)).toEqual(['r3']);
  });

  it('담당 AI를 바꾸면 그 AI의 요금제 기본 모델·추론 수준으로 재설정한다', () => {
    const roles = changeRoleAi(buildRolesForOrg('B', ALL_ON, seqId()), 'r2', 'codex', ALL_ON);
    const row = roles.find((r) => r.id === 'r2');
    expect(row?.cli).toBe('codex');
    expect(row?.model).toBe(PLAN_CATALOG.codex.plans.find((p) => p.id === 'plus')?.models[0]);
  });

  it('요금제를 비활성화하면 그 AI 행은 남은 활성 AI로, 허용 밖 모델은 첫 모델로 정리된다', () => {
    const roles = buildRolesForOrg('B', ALL_ON, seqId());
    const plans: PersonalPlansConfig = { claude: 'disabled', codex: 'plus', gemini: 'free' };
    const fixed = sanitizeRoles(roles, plans);
    expect(fixed.some((r) => r.cli === 'claude')).toBe(false);
    for (const r of fixed) expect(modelsFor(cliToAi(r.cli), plans)).toContain(r.model);
  });

  it('검증: Head 0개·2개, 빈 부서명, 빈 조직도를 오류로 알린다', () => {
    const base = buildRolesForOrg('B', ALL_ON, seqId());
    expect(validateRoles(base)).toEqual([]);
    expect(validateRoles([])).not.toEqual([]);
    const twoHeads: WizardRole[] = base.map((r) => ({ ...r, rank: 'Head' }));
    expect(validateRoles(twoHeads).join(' ')).toContain('Head');
    const blank: WizardRole[] = base.map((r, i) => (i === 1 ? { ...r, dept: '  ' } : r));
    expect(validateRoles(blank).length).toBeGreaterThan(0);
  });
});

describe('G-19 초고비용 판정 (C-01 HIGH_COST_RULES)', () => {
  it('xhigh 이상 추론 수준은 초고비용', () => {
    expect(isHighCostSelection('claude', 'Opus 5.5', 'xhigh')).toBe(true);
    expect(isHighCostSelection('claude', 'Opus 5.5', 'max')).toBe(true);
    expect(isHighCostSelection('codex', 'GPT-6.2 Sol', 'xhigh')).toBe(true);
    expect(isHighCostSelection('agy', 'gemini-4-neon', 'max')).toBe(true);
  });

  it('high 이하는 일반, 단 Claude Fable 모델은 수준과 무관하게 초고비용', () => {
    expect(isHighCostSelection('claude', 'Opus 5.5', 'high')).toBe(false);
    expect(isHighCostSelection('codex', 'GPT-6.2 Sol', 'high')).toBe(false);
    expect(isHighCostSelection('claude', 'Fable 5.2', 'low')).toBe(true);
  });

  it('지원 목록에 없는 추론 수준은 초고비용으로 오판하지 않는다', () => {
    expect(isHighCostSelection('claude', 'Opus 5.5', 'minimal')).toBe(false);
  });
});

describe('1단계 위치 · 5단계 생성 요청', () => {
  it('OneDrive·Dropbox·Google Drive·iCloud 경로를 감지한다', () => {
    expect(detectCloudPath('C:\\Users\\a\\OneDrive\\Desktop\\x')).toBe('onedrive');
    expect(detectCloudPath('C:\\Users\\a\\OneDrive - Contoso\\x')).toBe('onedrive');
    expect(detectCloudPath('D:\\Dropbox\\proj')).toBe('dropbox');
    expect(detectCloudPath('G:\\My Drive\\proj')).toBe('google-drive');
    expect(detectCloudPath('C:\\Users\\a\\iCloudDrive\\p')).toBe('icloud');
    expect(detectCloudPath('C:\\Dev\\PNP_FINANCE')).toBeNull();
  });

  it('단계 이동 조건: 1=이름·경로, 2=활성 AI 1개 이상, 4=조직도 유효', () => {
    const roles = buildRolesForOrg('B', ALL_ON, seqId());
    const state = { name: 'PNP', dirPath: 'C:\\Dev\\PNP', plans: ALL_ON, topic: '', roles };
    expect(canAdvance(1, state)).toBe(true);
    expect(canAdvance(1, { ...state, name: ' ' })).toBe(false);
    expect(canAdvance(2, { ...state, plans: { claude: 'disabled', codex: 'disabled', gemini: 'disabled' } })).toBe(false);
    expect(canAdvance(3, state)).toBe(true);
    expect(canAdvance(4, { ...state, roles: [] })).toBe(false);
  });

  it('project:create 요청은 계약 형태(ProjectCreateRequest)이며 행 id는 빼고 보낸다', () => {
    const roles = buildRolesForOrg('C', ALL_ON, seqId());
    const req = buildCreateRequest({
      mode: 'new',
      name: '  PNP_FINANCE ',
      dirPath: 'C:\\Dev\\PNP_FINANCE',
      initGit: true,
      kitVersion: 'v1.0',
      plans: ALL_ON,
      topic: '3D 쇼케이스',
      orgPreset: 'C',
      roles,
    });
    expect(req.name).toBe('PNP_FINANCE');
    expect(req.orgPreset).toBe('C');
    expect(req.roles[0]).toEqual({ rank: 'Head', dept: roles[0]?.dept, cli: roles[0]?.cli, model: roles[0]?.model, effort: roles[0]?.effort });
    expect(Object.keys(req.roles[0] ?? {})).not.toContain('id');
  });
});
