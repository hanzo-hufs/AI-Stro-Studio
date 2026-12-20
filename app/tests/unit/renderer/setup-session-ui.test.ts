/**
 * TASK-265 (DEC-423 · DEC-440 · DEC-443 · Q-286:1): 1.5.0 Set-UP 4단계 순차 스텝 가이드 UI 테스트(LIGHT).
 * ① REQ-1: 렌더러 측 타입 export · 상단 헤더/4단계 스텝퍼 · 2단 레이아웃 · 우측 설계도(<progress> · 4축 칩 · 파일 5종)
 * ② REQ-2: Step 1 interviewing/plan-review · Step 2 org-design/notice-pending · Step 3 applying(E-STOP) ·
 *          Step 4 completed + 예외 aborted/error
 * ③ REQ-3: 순수 헬퍼(setupStepLabel · applyStepLabel · canStartSetupApply) + DEC-33 정적 가드(HEX 0 · style= 0)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  SETUP_PLANNED_FILES,
  SETUP_VIEW_APPLY_STEP_IDS,
  SETUP_VIEW_CLARITY_THRESHOLD,
  SETUP_VIEW_NOTICE_ITEMS,
  SETUP_VIEW_ORG_MODES,
  SetupSessionView,
  applyStepLabel,
  applyStepStatusLabel,
  applyStepStatusOf,
  canConfirmPlan,
  canStartSetupApply,
  missingAxisLabels,
  plannedFileStatusLabel,
  setupStepLabel,
  type SetupTranscriptTurn,
  type SetupViewApplyStep,
  type SetupViewApplyStepId,
  type SetupViewInterviewState,
  type SetupViewOrgState,
  type SetupViewState,
} from '../../../src/renderer/components/setup/SetupSessionView';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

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

const TRADEOFFS = [
  '세션 분할(멀티 세션): 장점 — 부서 작업을 동시에 병렬 진행해 전체 속도가 빨라집니다. 단점 — 세션마다 문맥을 따로 읽어 토큰 소모가 늘어날 수 있습니다.',
  '단일 세션 통합: 장점 — 한 세션이 문맥을 재사용해 토큰을 아낄 수 있습니다. 단점 — 작업이 순차 진행되어 병렬 속도는 낮아집니다.',
].join('\n');

const TRANSCRIPT: readonly SetupTranscriptTurn[] = [
  { role: 'ai', text: '안녕하세요! MySaaS 프로젝트 초기 셋업을 맡은 임시 Set-UP 세션입니다.', meta: 'Set-UP 가이드 · Gemini 4 Neon' },
  { role: 'user', text: '팀 일정과 AI 작업 현황을 모바일에서 보는 웹 대시보드를 만들고 싶어.' },
];

const pendingSteps = (): SetupViewApplyStep[] =>
  SETUP_VIEW_APPLY_STEP_IDS.map((id) => ({ id, status: 'pending' as const }));

const stepsOf = (map: Partial<Record<SetupViewApplyStepId, SetupViewApplyStep['status']>>): SetupViewApplyStep[] =>
  SETUP_VIEW_APPLY_STEP_IDS.map((id) => ({ id, status: map[id] ?? 'pending' }));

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
      round: 2,
      clarityPct: 50,
      axes: { goal: true, audience: true, mvpFeatures: false, stackAndConstraints: false },
      planDraft: {
        topic: 'MySaaS',
        goal: '팀 일정·AI 작업 현황 모바일 웹 대시보드',
        audience: '팀 내부 운영자',
        mvpFeatures: ['일정 보드', '실시간 상태', '로그인', '푸시 알림'],
        stackAndConstraints: 'Next.js · TypeScript · Supabase',
        outOfScope: '네이티브 앱 제외',
      },
      revisionCount: 0,
      lastQuestion: '처음 출시할 때 꼭 들어가야 하는 핵심 기능 2~3가지는 무엇인가요?',
      ...interviewOver,
    },
    org: {
      mode: 'recommended',
      tradeoffsNote: '',
      roles: [],
      noticeAcknowledged: false,
      ...orgOver,
    },
    applySteps: pendingSteps(),
    handoverPrompt: '',
    lastError: null,
    ...over,
  };
}

const render = (state: SetupViewState, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(SetupSessionView, { state, ...extra }));

/* ───────────────────────── REQ-1 ───────────────────────── */

describe('TASK-265 REQ-1 — 상단 헤더 · 4단계 스텝퍼 · 2단 레이아웃 · 실시간 설계도', () => {
  it('헤더: 프로젝트명 · Set-UP 세션 보조줄 · 선택 담당 모델', () => {
    const html = render(makeState(), { selectedModelLabel: 'Gemini 4 Neon (추천 선택)' });
    expect(html).toContain('<h1 class="setup-project-name">MySaaS</h1>');
    expect(html).toContain('Set-UP 세션 · Gemini 4 Neon (추천 선택)');
    expect(html).not.toContain('임시 Set-UP 세션');
    expect(render(makeState())).toContain('Set-UP 세션');
    expect(render(makeState())).not.toContain('Set-UP 세션 ·');
  });

  it('4단계 진행 레일: 1 — 2 — 3 — 4 + aria-current="step"', () => {
    const html = render(makeState());
    expect(html).toContain('aria-label="Set-UP 진행 단계"');
    expect(html).toContain('setup-step-rail is-active');
    expect(html).toContain('data-step="1"');
    expect(html).toContain('data-step="4"');
    expect((html.match(/aria-current="step"/g) ?? []).length).toBe(1);
    expect(html).toMatch(/class="setup-step-rail is-active" data-step="1" aria-current="step"/);
    expect((html.match(/setup-step-rail is-pending/g) ?? []).length).toBe(3);
    expect((html.match(/setup-step-conn/g) ?? []).length).toBe(3);
  });

  it('2단 레이아웃(.setup-grid): 좌측 단계별 가이드 + 우측 셋업 설계도', () => {
    const html = render(makeState());
    expect(html).toContain('class="setup-grid"');
    expect(html).toContain('aria-label="Set-UP 단계별 가이드"');
    expect(html).toContain('aria-label="실시간 셋업 설계도"');
    expect(html).toContain('셋업 설계도');
    expect(html).toContain('1단계 · 기획 파악');
    expect(html).toContain('setup-pane-sub');
    expect(html.indexOf('setup-guide-pane')).toBeLessThan(html.indexOf('setup-blueprint-pane'));
  });

  it('우측 설계도: <progress> 이해도 · 4축 체크 칩 · 기획 요약 미리보기 · 역할·생성 예정 파일 5종 상태', () => {
    const html = render(makeState({}, {}, { roles: ROLES, tradeoffsNote: TRADEOFFS }));
    // 인라인 style 없이 네이티브 <progress>로 이해도 표현
    expect(html).toContain('<progress class="setup-clarity-bar" value="50" max="100" aria-label="기획 이해도"></progress>');
    expect(html).toContain('현재 기획 이해도');
    // 4축 체크 칩: goal·audience 확인, mvpFeatures·stackAndConstraints 부족
    expect((html.match(/setup-axis-chip is-done/g) ?? []).length).toBe(2);
    expect((html.match(/setup-axis-chip is-missing/g) ?? []).length).toBe(2);
    expect(html).toContain('aria-label="목표 확인됨"');
    expect(html).toContain('aria-label="핵심 MVP 기능 부족"');
    expect(html).toContain('aria-label="기술 스택 · 제약 부족"');
    // 기획 요약 미리보기
    expect(html).toContain('팀 일정·AI 작업 현황 모바일 웹 대시보드');
    expect(html).toContain('Next.js · TypeScript · Supabase');
    // 역할 목록
    expect(html).toContain('2개 역할');
    expect(html).toContain('지휘실 (기획/검수)');
    // 생성 예정 파일 5종
    expect(SETUP_PLANNED_FILES).toHaveLength(5);
    expect((html.match(/class="setup-file-item is-pending"/g) ?? []).length).toBe(5);
    expect(html).toContain('_ai_hub/00_plan/SETUP_TRANSCRIPT.md');
  });

  it('이해도 100%면 <progress value="100">로 렌더한다', () => {
    const html = render(makeState(
      { phase: 'plan-review' },
      { clarityPct: 100, axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true }, lastQuestion: null },
    ));
    expect(html).toContain('value="100" max="100"');
    expect((html.match(/setup-axis-chip is-done/g) ?? []).length).toBe(4);
    expect((html.match(/setup-axis-chip is-missing/g) ?? []).length).toBe(0);
  });
});

/* ───────────────────────── REQ-2 Step 1 ───────────────────────── */

describe('TASK-265 REQ-2 — Step 1 interviewing / plan-review', () => {
  it('interviewing(clarityPct 50): 대화 로그 · 다음 질문 강조 · 부족한 축 · 답변 입력창, 확정 버튼 미표시', () => {
    const html = render(makeState(), { transcript: TRANSCRIPT });
    expect(html).toContain('class="setup-transcript"');
    expect(html).toContain('안녕하세요! MySaaS 프로젝트 초기 셋업을 맡은 임시 Set-UP 세션입니다.');
    expect(html).toContain('팀 일정과 AI 작업 현황을 모바일에서 보는 웹 대시보드를 만들고 싶어.');
    expect(html).toContain('class="setup-msg ai"');
    expect(html).toContain('class="setup-msg user"');
    expect(html).toContain('Set-UP 가이드 · Gemini 4 Neon');
    // 다음 질문 강조 박스
    expect(html).toContain('aria-label="AI의 다음 인터뷰 질문"');
    expect(html).toContain('처음 출시할 때 꼭 들어가야 하는 핵심 기능 2~3가지는 무엇인가요?');
    expect(html).toContain('라운드 2');
    // 부족한 축 안내
    expect(html).toContain('아직 부족한 항목:');
    expect(html).toContain('핵심 MVP 기능');
    expect(html).toContain('기술 스택 · 제약');
    // 답변 입력 & 전송
    expect(html).toContain('id="setup-answer-input"');
    expect(html).toContain('>답변 보내기</button>');
    // 80% 미만이므로 요약 카드·확정 버튼이 없다(임의 건너뛰기 차단)
    expect(html).not.toContain('이해한 기획 요약 카드');
    expect(html).not.toContain('이대로 확정');
    expect(html).not.toContain('plan-review');
  });

  it('transcript가 비어 있으면 빈 안내를 표시한다', () => {
    const html = render(makeState());
    expect(html).toContain('setup-transcript-empty');
    expect(html).toContain('아직 기록된 대화가 없습니다');
  });

  it('plan-review(clarityPct 100): 5칸 기획 요약 카드 · 수정 차수 · 피드백 수정 요청 · 명시 컨펌 버튼', () => {
    const html = render(
      makeState(
        { phase: 'plan-review' },
        {
          clarityPct: 100,
          axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true },
          revisionCount: 2,
          lastQuestion: null,
        },
      ),
      { transcript: TRANSCRIPT },
    );
    expect(html).toContain('aria-label="이해한 기획 요약 카드"');
    expect(html).toContain('<h2 class="setup-plan-card-title">이해한 기획 요약 카드</h2>');
    expect(html).toContain('수정 2차');
    // 5칸: 목표 · 대상 사용자 · 핵심 MVP 기능(목록) · 기술 스택 · 제약 · 제외 범위
    expect((html.match(/class="setup-plan-cell/g) ?? []).length).toBe(5);
    for (const heading of ['<h3>목표</h3>', '<h3>대상 사용자</h3>', '<h3>핵심 MVP 기능</h3>', '<h3>기술 스택 · 제약</h3>', '<h3>제외 범위</h3>']) {
      expect(html).toContain(heading);
    }
    expect(html).toContain('일정 보드');
    expect(html).toContain('푸시 알림');
    expect(html).toContain('팀 내부 운영자');
    expect(html).toContain('Next.js · TypeScript · Supabase');
    expect(html).toContain('네이티브 앱 제외');
    // 피드백 수정 입력창 & [수정 요청]
    expect(html).toContain('id="setup-feedback-input"');
    expect(html).toContain('>수정 요청</button>');
    // [✓ 이대로 확정 · 2단계로] 활성
    expect(html).toMatch(/<button type="button" class="btn btn-accent">이대로 확정 · 2단계로<\/button>/);
    // interviewing 전용 입력창은 사라진다
    expect(html).not.toContain('setup-answer-input');
  });

  it('plan-review라도 이해도 80% 미만이면 확정 버튼이 비활성화된다', () => {
    const html = render(makeState({ phase: 'plan-review' }, { clarityPct: 75 }));
    expect(html).toContain('<button type="button" class="btn btn-accent" disabled="">이대로 확정 · 2단계로</button>');
    expect(html).toContain('이해도 75%');
  });
});

/* ───────────────────────── REQ-2 Step 2 ───────────────────────── */

describe('TASK-265 REQ-2 — Step 2 org-design / notice-pending', () => {
  const orgState = (over: Partial<SetupViewOrgState> = {}, phase: SetupViewState['phase'] = 'org-design') =>
    makeState(
      { step: 2, phase },
      { clarityPct: 100, axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true }, lastQuestion: null },
      { roles: ROLES, tradeoffsNote: TRADEOFFS, ...over },
    );

  it('org-design: 1~5단계 슬라이더 · 장단점 안내 · 역할 카드(Head/Body 배지 · 부서 · AI/모델 · 담당 범위)', () => {
    const html = render(orgState());
    expect(html).toContain('2단계 · 조직도 · 권한 공고');
    expect(html).toContain('class="setup-eff-range"');
    expect(html).toContain('작업 속도');
    expect(html).toContain('토큰 절약');
    expect(SETUP_VIEW_ORG_MODES.map((m) => m.label)).toEqual(['추천 구성', '단일 AI 멀티세션 분할', '단일 세션 통합', '완전 커스텀']);
    expect(html).toContain('부서 직접 편집');
    // 장단점 안내 박스(줄 단위 목록)
    expect(html).toContain('aria-label="조직 구성 장단점 안내"');
    expect(html).toContain('병렬 진행해 전체 속도가 빨라집니다');
    expect(html).toContain('토큰 소모가 늘어날 수 있습니다');
    expect(html).toContain('단일 세션 통합: 장점');
    expect((html.match(/<li>세션 분할\(멀티 세션\)/g) ?? []).length).toBe(1);
    // 역할 카드
    expect(html).toContain('2개 역할');
    expect(html).toContain('<strong>지휘실 (기획/검수)</strong>');
    expect(html).toContain('<strong>코어 구현팀</strong>');
    expect(html).toContain('Gemini · gemini-4-neon · high');
    expect(html).toContain('Claude · opus-5.5 · high');
    expect(html).toContain('담당 범위: 백엔드 · API');
    expect(html).toMatch(/class="setup-badge accent">Head<\/span>/);
    expect(html).toMatch(/class="setup-badge info">Body<\/span>/);
  });

  it('필수 공고 카드: 3대 공고(권한 부여 · 개입 불가 · E-STOP) + 미확인 시 [잠금 자동 셋업 시작] 비활성', () => {
    const html = render(orgState());
    expect(SETUP_VIEW_NOTICE_ITEMS.map((n) => n.title)).toEqual(['권한 부여', '진행 중 사용자 개입 불가', 'E-STOP 비상구']);
    expect(html).toContain('aria-label="3단계 자동 셋업 시작 전 필수 공고"');
    expect(html).toContain('<strong>권한 부여:</strong>');
    expect(html).toContain('<strong>진행 중 사용자 개입 불가:</strong>');
    expect(html).toContain('<strong>E-STOP 비상구:</strong>');
    expect(html).toContain('>위 권한 부여 및 개입 불가 사항 확인</button>');
    expect(html).not.toContain('✓ 필수 공고 확인 완료');
    // 공고 미확인 → 시작 버튼 disabled
    expect(html).toContain('<button type="button" class="btn btn-accent setup-start-btn" disabled="">잠금 자동 셋업 시작</button>');
  });

  it('notice-pending(공고 확인 완료): 확인 버튼 체크 상태 + [잠금 자동 셋업 시작] 활성', () => {
    const html = render(orgState({ noticeAcknowledged: true }, 'notice-pending'));
    expect(html).toContain('공고 확인 완료');
    expect(html).toContain('<button type="button" class="btn setup-ack-btn is-ack" aria-pressed="true" disabled="">✓ 필수 공고 확인 완료</button>');
    expect(html).not.toContain('>위 권한 부여 및 개입 불가 사항 확인</button>');
    expect(html).toContain('<button type="button" class="btn btn-accent setup-start-btn">잠금 자동 셋업 시작</button>');
    expect(html).not.toMatch(/setup-start-btn" disabled/);
  });

  it('완전 커스텀 모드 + onUpdateCustomRoles: 역할 삭제 버튼·추가 버튼, 콜백 미전달 시 숨김', () => {
    const withCb = render(orgState({ mode: 'custom' }), { onUpdateCustomRoles: () => undefined });
    expect(withCb).toMatch(/class="btn setup-custom-toggle is-active" aria-pressed="true"/);
    expect(withCb).toContain('+ 커스텀 역할 추가');
    expect((withCb.match(/>삭제<\/button>/g) ?? []).length).toBe(ROLES.length);
    const noCb = render(orgState({ mode: 'custom' }));
    expect(noCb).not.toContain('+ 커스텀 역할 추가');
    expect(noCb).not.toContain('>삭제</button>');
    // 추천 구성에서는 커스텀 편집 버튼이 없다
    const recommended = render(orgState({ mode: 'recommended' }), { onUpdateCustomRoles: () => undefined });
    expect(recommended).not.toContain('+ 커스텀 역할 추가');
    expect(recommended).not.toContain('>삭제</button>');
  });
});

/* ───────────────────────── REQ-2 Step 3 ───────────────────────── */

describe('TASK-265 REQ-2 — Step 3 applying(잠금 자동 셋업)', () => {
  const applyingState = () => makeState(
    { step: 3, phase: 'applying', locked: true, applySteps: stepsOf({ 'hub-structure': 'done', 'plan-doc': 'done', 'roster-and-rules': 'done', 'bind-sessions': 'running' }) },
    { clarityPct: 100, axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true }, lastQuestion: null },
    { mode: 'recommended', roles: ROLES, tradeoffsNote: TRADEOFFS, noticeAcknowledged: true },
  );

  it('잠금 배너 · 스텝 3 locked-active · 모든 입력 비활성', () => {
    const html = render(applyingState());
    expect(html).toContain('role="alert"');
    expect(html).toContain('자동 셋업 진행 중 — 사용자 입력이 잠겨 있습니다');
    expect(html).toContain('자동 셋업 실행 로그');
    expect((html.match(/setup-step-rail is-done/g) ?? []).length).toBe(2);
    expect(html).toMatch(/class="setup-step-rail is-locked-active" data-step="3" aria-current="step"/);
    // 읽기 전용 잠금 입력창
    expect(html).toContain('id="setup-locked-input"');
    expect(html).toMatch(/<input id="setup-locked-input"[^>]*disabled=""/);
    // Step 2 편집 버튼은 표시되지 않는다
    expect(html).not.toContain('setup-mode-btn');
    expect(html).not.toContain('이대로 확정');
  });

  it('5개 세부 단계 체크리스트: done 3 · running 1 · pending 1 + 라벨 5종', () => {
    const html = render(applyingState());
    expect(html).toContain('aria-label="자동 셋업 5단계 진행 목록"');
    expect((html.match(/data-apply-step="/g) ?? []).length).toBe(5);
    expect((html.match(/setup-prog-item is-done/g) ?? []).length).toBe(3);
    expect((html.match(/setup-prog-item is-running/g) ?? []).length).toBe(1);
    expect((html.match(/setup-prog-item is-pending/g) ?? []).length).toBe(1);
    expect(html).toMatch(/class="setup-prog-item is-running" data-apply-step="bind-sessions"/);
    for (const id of SETUP_VIEW_APPLY_STEP_IDS) {
      expect(html).toContain(`data-apply-step="${id}"`);
      expect(html).toContain(applyStepLabel(id));
    }
    expect(html).toMatch(/setup-prog-status[^>]*>진행 중<\/span>/);
    expect(html).toMatch(/setup-prog-status[^>]*>대기<\/span>/);
    // 우측 설계도 파일 상태: hub-structure/plan-doc/roster-and-rules(done 4종) 생성됨, archive-and-retire 예정
    expect((html.match(/>생성됨<\/span>/g) ?? []).length).toBe(4);
    expect((html.match(/class="setup-file-status">예정<\/span>/g) ?? []).length).toBe(1);
  });

  it('E-STOP 긴급 중단 버튼은 잠금 중에도 항상 활성(disabled 없음)', () => {
    const html = render(applyingState());
    expect(html).toContain('class="setup-estop-bar"');
    expect(html).toMatch(/<button type="button" class="btn btn-danger setup-estop-btn">E-STOP 긴급 중단<\/button>/);
    expect(html).not.toMatch(/setup-estop-btn"[^>]*disabled/);
    expect(render(applyingState())).toContain('E-STOP 긴급 중단');
  });
});

/* ───────────────────────── REQ-2 Step 4 + 예외 ───────────────────────── */

describe('TASK-265 REQ-2 — Step 4 completed · 예외 aborted / error', () => {
  const HANDOVER = [
    '[ MySaaS : Gemini / Head ] 자동 인계 첫 인사',
    '',
    '반갑습니다. 방금 Set-UP 세션으로부터 **MySaaS** 기획서(`PLAN.md`)와 조직도(`ROSTER.md`)를 인계받았습니다.',
  ].join('\n');

  it('completed(retired: true): 퇴장 완료 배너 · Head 첫 인사 인계 카드 · [공식 지휘실(Head)로 입장]', () => {
    const html = render(makeState(
      {
        step: 4,
        phase: 'completed',
        active: false,
        retired: true,
        applySteps: stepsOf({ 'hub-structure': 'done', 'plan-doc': 'done', 'roster-and-rules': 'done', 'bind-sessions': 'done', 'archive-and-retire': 'done' }),
        handoverPrompt: HANDOVER,
      },
      { clarityPct: 100, axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true }, lastQuestion: null },
      { roles: ROLES, tradeoffsNote: TRADEOFFS, noticeAcknowledged: true },
    ));
    expect(html).toContain('aria-label="Set-UP 세션 퇴장 완료"');
    expect(html).toContain('Set-UP 세션 퇴장 완료');
    expect(html).toContain('안전하게 퇴장');
    expect(html).toContain('_ai_hub/00_plan/SETUP_TRANSCRIPT.md');
    // 인계 카드에 handoverPrompt 원문 표시
    expect(html).toContain('aria-label="공식 Head 첫 인사 인계 카드"');
    expect(html).toContain('공식 Head 첫 인사 인계');
    expect(html).toContain('[ MySaaS : Gemini / Head ] 자동 인계 첫 인사');
    expect(html).toContain('인계받았습니다.');
    // 입장 버튼
    expect(html).toMatch(/<button type="button" class="btn btn-accent setup-enter-head">공식 지휘실\(Head\)로 입장<\/button>/);
    // 잠금 배너·E-STOP 없음, 스텝 4가 현재 단계
    expect(html).not.toContain('setup-lock-banner');
    expect(html).not.toContain('setup-estop-btn');
    expect((html.match(/aria-current="step"/g) ?? []).length).toBe(1);
    expect(html).toMatch(/class="setup-step-rail is-active" data-step="4" aria-current="step"/);
    expect((html.match(/setup-step-rail is-done/g) ?? []).length).toBe(3);
    // 파일 5종 모두 생성됨 + 완료 시 제목 분기
    expect(html).toContain('생성된 파일 5종');
    expect(html).not.toContain('생성 예정 파일 5종');
    expect((html.match(/>생성됨<\/span>/g) ?? []).length).toBe(5);
  });

  it('completed에서 handoverPrompt가 비어 있으면 대체 안내 문구를 표시한다', () => {
    const html = render(makeState({ step: 4, phase: 'completed', retired: true, handoverPrompt: '' }));
    expect(html).toContain('공식 Head 인계 인사가 준비되었습니다.');
  });

  it('aborted: E-STOP 안전 중단 안내(파일 보존) · 중단/완료 단계 표시 · [재시도 / 돌아가기]', () => {
    const html = render(
      makeState({
        step: 3,
        phase: 'aborted',
        locked: false,
        applySteps: stepsOf({ 'hub-structure': 'done', 'plan-doc': 'done', 'roster-and-rules': 'aborted', 'bind-sessions': 'aborted', 'archive-and-retire': 'aborted' }),
      }),
      { onRetry: () => undefined },
    );
    expect(html).toContain('E-STOP으로 안전 중단됨 (이미 생성된 파일은 보존)');
    expect(html).toContain('이미 만들어 둔 파일은 삭제하지 않았습니다.');
    expect(html).toContain('중단 시점의 세부 단계 상태');
    expect((html.match(/setup-prog-item is-done/g) ?? []).length).toBe(2);
    expect((html.match(/setup-prog-item is-aborted/g) ?? []).length).toBe(3);
    expect(html).toContain('중단됨');
    expect(html).toMatch(/<button type="button" class="btn btn-accent">재시도 \/ 돌아가기<\/button>/);
    expect(html).toMatch(/class="setup-step-rail is-aborted" data-step="3" aria-current="step"/);
    // 중단 후에는 잠금 배너·E-STOP 바가 사라진다
    expect(html).not.toContain('setup-lock-banner');
    expect(html).not.toContain('setup-estop-btn');
    // onRetry 미전달 시 재시도 버튼 비활성
    const noRetry = render(makeState({ step: 3, phase: 'aborted', applySteps: stepsOf({ 'hub-structure': 'done' }) }));
    expect(noRetry).toContain('<button type="button" class="btn btn-accent" disabled="">재시도 / 돌아가기</button>');
  });

  it('error: 쉬운 한국어 오류 안내(lastError) · [다시 시도] 버튼', () => {
    const html = render(
      makeState({ step: 3, phase: 'error', locked: false, lastError: '워크스페이스 밖 경로에는 쓸 수 없습니다.' }),
      { onRetry: () => undefined },
    );
    expect(html).toContain('셋업 중 오류가 발생했습니다');
    expect(html).toContain('워크스페이스 밖 경로에는 쓸 수 없습니다.');
    expect(html).toContain('이미 만든 파일은 그대로 남아 있습니다.');
    expect(html).toMatch(/<button type="button" class="btn btn-accent">다시 시도<\/button>/);
    expect(html).not.toContain('setup-estop-btn');
    // lastError가 없으면 대체 문구
    const fallback = render(makeState({ step: 3, phase: 'error', locked: false, lastError: null }));
    expect(fallback).toContain('알 수 없는 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    expect(fallback).toContain('<button type="button" class="btn btn-accent" disabled="">다시 시도</button>');
  });
});

/* ───────────────────────── REQ-3 헬퍼 ───────────────────────── */

describe('TASK-265 REQ-3 — 순수 헬퍼', () => {
  it('setupStepLabel: 4단계 한국어 라벨', () => {
    expect([1, 2, 3, 4].map((step) => setupStepLabel(step as 1 | 2 | 3 | 4))).toEqual([
      '기획 파악',
      '조직도 · 권한 공고',
      '잠금 자동 셋업',
      '완료 · Head 인계',
    ]);
  });

  it('applyStepLabel · applyStepStatusLabel: 5개 세부 단계·4개 상태 라벨', () => {
    expect(applyStepLabel('hub-structure')).toContain('_ai_hub/');
    expect(applyStepLabel('plan-doc')).toContain('PLAN.md');
    expect(applyStepLabel('roster-and-rules')).toContain('ROSTER.md');
    expect(applyStepLabel('bind-sessions')).toContain('부서 세션');
    expect(applyStepLabel('archive-and-retire')).toContain('SETUP_TRANSCRIPT.md');
    expect(SETUP_VIEW_APPLY_STEP_IDS.map(applyStepLabel)).toHaveLength(5);
    expect(SETUP_VIEW_APPLY_STEP_IDS.map((id) => applyStepLabel(id)).every((label) => label.length > 5)).toBe(true);
    expect(applyStepStatusLabel('pending')).toBe('대기');
    expect(applyStepStatusLabel('running')).toBe('진행 중');
    expect(applyStepStatusLabel('done')).toBe('완료');
    expect(applyStepStatusLabel('aborted')).toBe('중단됨');
  });

  it('canStartSetupApply: 공고 확인 + 역할 1개 이상일 때만 true', () => {
    expect(canStartSetupApply({ noticeAcknowledged: false, roles: ROLES })).toBe(false);
    expect(canStartSetupApply({ noticeAcknowledged: true, roles: [] })).toBe(false);
    expect(canStartSetupApply({ noticeAcknowledged: true, roles: ROLES })).toBe(true);
    // 공고 확인이 되어도 역할이 비면 시작 불가
    expect(canStartSetupApply({ noticeAcknowledged: true, roles: [ROLES[0]!] })).toBe(true);
  });

  it('canConfirmPlan: plan-review + 이해도 80% 이상 + 잠금 아님', () => {
    expect(SETUP_VIEW_CLARITY_THRESHOLD).toBe(80);
    const base = makeState({ phase: 'plan-review' }, { clarityPct: 80 });
    expect(canConfirmPlan(base)).toBe(true);
    expect(canConfirmPlan(makeState({ phase: 'plan-review' }, { clarityPct: 79 }))).toBe(false);
    expect(canConfirmPlan(makeState({ phase: 'interviewing' }, { clarityPct: 100 }))).toBe(false);
    expect(canConfirmPlan(makeState({ phase: 'plan-review', locked: true }, { clarityPct: 100 }))).toBe(false);
  });

  it('missingAxisLabels · applyStepStatusOf · plannedFileStatusLabel', () => {
    expect(missingAxisLabels({ goal: true, audience: false, mvpFeatures: true, stackAndConstraints: false })).toEqual([
      '대상 사용자',
      '기술 스택 · 제약',
    ]);
    expect(missingAxisLabels({ goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true })).toEqual([]);

    const steps = stepsOf({ 'hub-structure': 'done', 'plan-doc': 'running' });
    expect(applyStepStatusOf(steps, 'hub-structure')).toBe('done');
    expect(applyStepStatusOf(steps, 'plan-doc')).toBe('running');
    expect(applyStepStatusOf(steps, 'bind-sessions')).toBe('pending');
    expect(applyStepStatusOf([], 'archive-and-retire')).toBe('pending');

    const statusFile = SETUP_PLANNED_FILES.find((f) => f.path.endsWith('STATUS.md'))!;
    const planFile = SETUP_PLANNED_FILES.find((f) => f.path.endsWith('PLAN.md'))!;
    const transcriptFile = SETUP_PLANNED_FILES.find((f) => f.path.endsWith('SETUP_TRANSCRIPT.md'))!;
    expect(plannedFileStatusLabel(statusFile, steps)).toBe('생성됨');
    expect(plannedFileStatusLabel(planFile, steps)).toBe('생성 중');
    expect(plannedFileStatusLabel(transcriptFile, steps)).toBe('예정');
    expect(plannedFileStatusLabel(transcriptFile, stepsOf({ 'archive-and-retire': 'aborted' }))).toBe('중단됨');
  });
});

/* ───────────────────────── REQ-3 정적 가드 ───────────────────────── */

describe('TASK-265 REQ-3 — DEC-33 정적 가드(setup-session.css · SetupSessionView.tsx)', () => {
  it('setup-session.css: HEX 리터럴 0건 · var(--*) 토큰 사용 · <860px 1단 반응형 · 2단 그리드', () => {
    const css = stripCssComments(src('styles/setup-session.css'));
    expect(css.length).toBeGreaterThan(1000);
    expect(css).not.toMatch(HEX);
    expect(css).not.toMatch(/:\s*style\s*=/);
    // tokens.css 변수만 사용
    expect(css.match(/var\(--[a-z0-9-]+\)/g)?.length ?? 0).toBeGreaterThan(20);
    // 모든 필수 클래스 규칙 존재
    for (const cls of [
      '.setup-view', '.setup-header', '.setup-stepper', '.setup-step-rail', '.setup-lock-banner',
      '.setup-grid', '.setup-pane', '.setup-composer', '.setup-question-box', '.setup-plan-card',
      '.setup-plan-grid', '.setup-plan-cell', '.setup-mode-row', '.setup-tradeoffs', '.setup-role-card',
      '.setup-notice-card', '.setup-ack-btn', '.setup-start-btn', '.setup-progress-list', '.setup-prog-item',
      '.setup-estop-bar', '.setup-estop-btn', '.setup-handover-hero', '.setup-handover-card',
      '.setup-aborted-banner', '.setup-error-banner', '.setup-clarity-bar', '.setup-axis-chip',
      '.setup-bp-kv', '.setup-files-list', '.setup-file-item',
      '.setup-eff-range', '.setup-pane-sub', '.setup-header-sub',
    ]) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toMatch(/\.setup-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.25fr\)\s+minmax\(0,\s*0\.95fr\)/);
    expect(css).toContain('@media (max-width: 860px)');
    expect(css).toMatch(/@media \(max-width: 860px\)\s*\{[\s\S]*\.setup-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    // progress 네이티브 스타일링(webkit + moz)
    expect(css).toContain('::-webkit-progress-bar');
    expect(css).toContain('::-webkit-progress-value');
    expect(css).toContain('::-moz-progress-bar');
  });

  it('SetupSessionView.tsx: 인라인 style= 0건 · HEX 0건 · main/ 런타임 import 0건 · 렌더러 타입 export', () => {
    const tsx = src('components/setup/SetupSessionView.tsx');
    expect(tsx).not.toMatch(/\sstyle=\{/);
    expect(tsx).not.toMatch(/\sstyle="/);
    expect(tsx).not.toMatch(HEX);
    // main/ 또는 node 런타임 모듈 import 금지
    expect(tsx).not.toMatch(/from\s+['"][^'"]*\/main\//);
    expect(tsx).not.toMatch(/from\s+['"]node:/);
    // props-only: IPC·bridge 호출 없음
    expect(tsx).not.toContain('getIpc');
    // 요구된 렌더러 측 타입·헬퍼 export
    for (const name of [
      'SetupViewState', 'SetupViewStep', 'SetupViewPhase', 'SetupViewOrgMode', 'SetupViewApplyStep',
      'SetupViewPlanSummary', 'SetupTranscriptTurn',
    ]) {
      expect(tsx, name).toMatch(new RegExp(`export (type|interface) ${name}\\b`));
    }
    expect(tsx).toContain('export function setupStepLabel');
    expect(tsx).toContain('export function applyStepLabel');
    expect(tsx).toContain('export function canStartSetupApply');
    // 8개 phase 전수 처리
    for (const phase of ['interviewing', 'plan-review', 'org-design', 'notice-pending', 'applying', 'completed', 'aborted', 'error']) {
      expect(tsx, phase).toContain(`'${phase}'`);
    }
  });

  it('SSR 결과에도 인라인 style·HEX가 없고, 진행 바는 <progress> 네이티브 요소다', () => {
    const states: SetupViewState[] = [
      makeState(),
      makeState({ phase: 'plan-review' }, { clarityPct: 100 }),
      makeState({ step: 2, phase: 'org-design' }, {}, { roles: ROLES, tradeoffsNote: TRADEOFFS }),
      makeState({ step: 3, phase: 'applying', locked: true }),
      makeState({ step: 4, phase: 'completed', retired: true, handoverPrompt: '인사' }),
      makeState({ step: 3, phase: 'aborted' }),
      makeState({ step: 3, phase: 'error', lastError: '오류' }),
    ];
    for (const state of states) {
      const html = render(state);
      expect(html).not.toMatch(/\sstyle="/);
      expect(html).not.toMatch(HEX);
      expect(html).toContain('<progress class="setup-clarity-bar"');
    }
  });
});
