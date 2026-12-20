/**
 * TASK-303 REQ-1/4: Set-UP P0 8건 AI티 제거 · v5 1~5단계 슬라이더 · DEC-33.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  SETUP_EFFICIENCY_STAGE_META,
  SETUP_EMPTY_VALUE,
  SetupSessionView,
  efficiencyRangeValue,
  efficiencyStageFromRange,
  efficiencyStageOf,
  type SetupViewInterviewState,
  type SetupViewOrgState,
  type SetupViewState,
} from '../../../src/renderer/components/setup/SetupSessionView';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const DECORATIVE = /[🛠💬👥⚙🎉🚀✨📋📄⚡🪙🔒⛔⚠]/u;
const RATIO = /\b\d+:\d+\b/;

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실 (기획/검수)', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
  { rank: 'Body', dept: '코어 구현팀', cli: 'claude', model: 'opus-5.5', effort: 'high', scope: '백엔드 · API' },
];

function makeState(
  over: Partial<SetupViewState> = {},
  interviewOver: Partial<SetupViewInterviewState> = {},
  orgOver: Partial<SetupViewOrgState> = {},
): SetupViewState {
  return {
    step: 1,
    phase: 'interviewing',
    locked: false,
    active: true,
    retired: false,
    projectName: 'MySaaS',
    plans: PLANS,
    interview: {
      round: 1,
      clarityPct: 40,
      axes: { goal: false, audience: false, mvpFeatures: false, stackAndConstraints: false },
      planDraft: { topic: '', goal: '', audience: '', mvpFeatures: [], stackAndConstraints: '', outOfScope: '' },
      revisionCount: 0,
      lastQuestion: '목표가 무엇인가요?',
      ...interviewOver,
    },
    org: {
      mode: 'recommended',
      tradeoffsNote: '',
      roles: [],
      noticeAcknowledged: false,
      ...orgOver,
    },
    applySteps: [],
    handoverPrompt: '',
    lastError: null,
    ...over,
  };
}

const render = (state: SetupViewState, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(SetupSessionView, { state, ...extra }));

describe('TASK-303 P0 — AI티 제거 · 레일 · 빈 값', () => {
  it('장식 이모지·버튼 끝 화살표가 없고 빈 값은 아직 없음으로 통일된다', () => {
    const html = render(makeState());
    expect(html).not.toMatch(DECORATIVE);
    expect(html).not.toContain('입장 →');
    expect(html).toContain(SETUP_EMPTY_VALUE);
    expect(html).not.toContain('(미기재)');
    expect(html).not.toContain('(아직 정리되지 않음)');
  });

  it('헤더는 프로젝트명 + Set-UP 세션 보조줄이고 임시 칩이 없다', () => {
    const html = render(makeState(), { selectedModelLabel: 'Gemini 4 Neon' });
    expect(html).toContain('setup-header-sub');
    expect(html).toContain('Set-UP 세션 · Gemini 4 Neon');
    expect(html).not.toContain('임시 Set-UP');
  });

  it('스텝퍼는 24px 레일(data-step · aria-current)이고 현재 설명은 setup-pane-sub에 있다', () => {
    const html = render(makeState({ step: 2, phase: 'org-design' }));
    expect(html).toMatch(/class="setup-step-rail is-active" data-step="2" aria-current="step"/);
    expect(html).toContain('class="setup-pane-sub"');
    expect(html).toContain('작업 속도와 토큰 절약');
  });
});

describe('TASK-303 P0-6 — v5 1~5단계 슬라이더', () => {
  it('range 0~4 ↔ 단계 1~5 헬퍼', () => {
    expect(efficiencyRangeValue(1)).toBe(0);
    expect(efficiencyRangeValue(5)).toBe(4);
    expect(efficiencyStageFromRange(0)).toBe(1);
    expect(efficiencyStageFromRange(4)).toBe(5);
    expect(efficiencyStageOf({ recommendedEfficiencyStage: 4 })).toBe(4);
    expect(efficiencyStageOf({ efficiencyStage: 2, recommendedEfficiencyStage: 4 })).toBe(2);
    expect(efficiencyStageOf({})).toBe(3);
  });

  it('진짜 input type=range · 눈금 5개 · 추천 · 3칸 지표 · 비율 숫자 0건', () => {
    const html = render(
      makeState(
        { step: 2, phase: 'org-design' },
        {},
        {
          roles: ROLES,
          efficiencyStage: 2,
          recommendedEfficiencyStage: 3,
          recommendedEfficiencyReason: '중형 기획이라 균형을 추천합니다.',
        },
      ),
      { onSelectEfficiencyStage: () => undefined, onSelectOrgMode: () => undefined },
    );
    expect(html).toContain('type="range"');
    expect(html).toContain('class="setup-eff-range"');
    expect(html).toContain('min="0"');
    expect(html).toContain('max="4"');
    expect(html).toContain('value="1"');
    expect(html).toContain('작업 속도');
    expect(html).toContain('토큰 절약');
    expect(html).toContain('1 최고 속도');
    expect(html).toContain('2 속도 우선');
    expect(html).toContain('3 균형');
    expect(html).toContain('4 효율 우선');
    expect(html).toContain('5 최대 절약');
    expect(html).toContain('>추천</span>');
    expect(html).toContain('추천으로 되돌리기');
    expect(html).toContain('예상 속도');
    expect(html).toContain('토큰·한도');
    expect(html).toContain('편성 세션');
    expect(html).toContain('2개');
    expect(html).toContain('부서 직접 편집');
    expect(html).not.toMatch(RATIO);
    expect(SETUP_EFFICIENCY_STAGE_META).toHaveLength(5);
  });

  it('화면당 btn-accent는 시작 버튼 1개다', () => {
    const html = render(
      makeState({ step: 2, phase: 'org-design' }, {}, { roles: ROLES, noticeAcknowledged: true }),
    );
    expect((html.match(/btn-accent/g) ?? []).length).toBe(1);
    expect(html).toContain('잠금 자동 셋업 시작');
  });
});

describe('TASK-303 DEC-33', () => {
  it('TSX 인라인 style= 0 · HEX 0 · range opacity:0 금지 · --i 눈금 정렬', () => {
    const tsx = src('components/setup/SetupSessionView.tsx');
    expect(tsx).not.toMatch(/\sstyle=\{/);
    expect(tsx).not.toMatch(/\sstyle="/);
    expect(tsx).not.toMatch(HEX);
    const css = src('styles/setup-session.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.setup-eff-range');
    expect(css).not.toMatch(/\.setup-eff-range[^{]*\{[^}]*opacity:\s*0\b/);
    expect(css).toContain('calc(9px + (100% - 18px) * var(--i) / 4)');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('--fs-body');
    expect(css).toContain('--fs-sm');
    expect(css).toContain('--line-strong');
  });
});
