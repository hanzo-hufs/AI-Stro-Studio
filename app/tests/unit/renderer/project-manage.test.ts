import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectSummary } from '../../../contracts/ipc-channels';
import {
  DEFAULT_DELETE_MODE,
  DELETE_MODES,
  PROJECT_MANAGE_TABS,
  RULE_FILES,
  buildDeleteRequest,
  canConfirmDelete,
  commonRulesRequest,
  effectivePlans,
  plansUpdateRequest,
  sessionSummary,
  singleRuleRequest,
} from '../../../src/renderer/logic/project-manage';

const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro' };
const GLOBAL: PersonalPlansConfig = { claude: 'pro', codex: 'free', gemini: 'free' };

const project: ProjectSummary = {
  id: 'p1',
  name: 'PNP_FINANCE',
  initials: 'PNP',
  dirPath: 'C:\\Dev\\PNP_FINANCE',
  kitVersion: 'v1.0',
  orgPreset: 'B',
  plans: PLANS,
  roles: [
    { rank: 'Head', dept: 'PM', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: '구현', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: 'QA', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
  ],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-14T00:00:00Z',
};

describe('프로젝트 관리 팝업 — 4탭 · 규칙', () => {
  it('개요 요약 · 조직·부서 · 프로젝트 규칙 · 적용 요금제 · 위험 구역 5탭', () => {
    expect(PROJECT_MANAGE_TABS.map((t) => t.label)).toEqual(['개요 요약', '조직·부서', '프로젝트 규칙', '적용 요금제', '위험 구역']);
  });

  it('개별 편집 대상은 START.md · GEMINI.md · CLAUDE.md · GPT.md · DEEPSEEK.md · GROK.md 6종', () => {
    expect(RULE_FILES).toEqual(['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md']);
  });

  it('공통 규칙 1칸은 mode common, 개별 파일은 mode single 요청이 된다', () => {
    expect(commonRulesRequest('p1', '항상 한국어')).toEqual({ projectId: 'p1', mode: 'common', commonRules: '항상 한국어' });
    expect(singleRuleRequest('p1', 'CLAUDE.md', '# 지침')).toEqual({ projectId: 'p1', mode: 'single', fileName: 'CLAUDE.md', content: '# 지침' });
  });

  it('세션 요약은 Head·Body 수와 CLI별 수를 센다', () => {
    expect(sessionSummary(project.roles)).toEqual({ head: 1, body: 2, byCli: { claude: 2, codex: 1, agy: 0, copilot: 0, deepseek: 0, grok: 0 } });
  });
});

describe('프로젝트 관리 팝업 — 요금제 전역 단일 원천(DEC-217, DEC-44 A안 대체)', () => {
  it('프로젝트 덮어쓰기 표시가 있어도 항상 전역 요금제를 따른다', () => {
    expect(effectivePlans(project, GLOBAL)).toEqual({ plans: GLOBAL, source: 'global' });
    expect(effectivePlans({ ...project, customPlansOverride: true }, GLOBAL)).toEqual({ plans: GLOBAL, source: 'global' });
  });

  it('전역 추종으로 되돌리면 plans: null, 개별 설정이면 그 요금제를 보낸다', () => {
    expect(plansUpdateRequest('p1', true, PLANS)).toEqual({ projectId: 'p1', plans: null });
    expect(plansUpdateRequest('p1', false, PLANS)).toEqual({ projectId: 'p1', plans: PLANS });
  });
});

describe('프로젝트 관리 팝업 — 위험 구역 2중 삭제 가드(DEC-41)', () => {
  it('기본 모드는 목록에서만 제거, 선택지는 2개', () => {
    expect(DEFAULT_DELETE_MODE).toBe('unlist');
    expect(DELETE_MODES.map((m) => [m.id, m.label])).toEqual([
      ['unlist', '목록에서만 제거'],
      ['trash', 'Windows 휴지통으로 폴더 이동'],
    ]);
  });

  it('프로젝트 이름을 정확히(대소문자·공백 포함) 입력해야만 삭제 버튼이 열린다', () => {
    expect(canConfirmDelete('PNP_FINANCE', 'PNP_FINANCE')).toBe(true);
    expect(canConfirmDelete('PNP_FINANCE', 'pnp_finance')).toBe(false);
    expect(canConfirmDelete('PNP_FINANCE', ' PNP_FINANCE')).toBe(false);
    expect(canConfirmDelete('PNP_FINANCE', 'PNP_FINANC')).toBe(false);
    expect(canConfirmDelete('PNP_FINANCE', '')).toBe(false);
    expect(canConfirmDelete('', '')).toBe(false);
  });

  it('가드를 통과하지 못하면 삭제 요청 자체를 만들지 않는다', () => {
    expect(buildDeleteRequest(project, 'trash', 'PNP')).toBeNull();
    expect(buildDeleteRequest(project, 'trash', 'PNP_FINANCE')).toEqual({ projectId: 'p1', mode: 'trash', confirmName: 'PNP_FINANCE' });
    expect(buildDeleteRequest(project, 'unlist', 'PNP_FINANCE')?.mode).toBe('unlist');
  });
});
