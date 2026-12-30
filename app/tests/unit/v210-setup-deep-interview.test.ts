/**
 * TASK-540 (`DEC-584`): Beta 2.1.0 Set-UP 세션 2단 의사결정 트리 인터뷰 백엔드 코어 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import {
  SETUP_INTERVIEW_DEPTH_LABELS,
  SETUP_INTERVIEW_MAX_ROUNDS,
  detectResolvedDecisionIds,
  emptyAxes,
  emptyPlanSummary,
  selectNextDecisionNode,
} from '../../src/main/setup-session/interview';
import { createSetupSession } from '../../src/main/setup-session/session';
import { SETUP_CLARITY_THRESHOLD, type SetupAttachmentSummary, type SetupDecisionNode } from '../../src/main/setup-session/types';

const plans: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'disabled',
};

const TECH_STACK_FORCED_RE = /기술\s*스택|프레임워크|프로그래밍\s*언어|어떤\s*언어|React|Next\.js|Vue|Svelte|Python|TypeScript|Postgres|MySQL|Supabase|Firebase/i;

function assertValidDecisionNode(node: SetupDecisionNode): void {
  expect(node.question.trim().length).toBeGreaterThan(5);
  expect(node.options.length).toBeGreaterThanOrEqual(2);
  expect(node.options.length).toBeLessThanOrEqual(3);
  const recommended = node.options.filter((option) => option.recommended === true);
  expect(recommended).toHaveLength(1);
  expect(recommended[0]!.id).toBe(node.recommendedOptionId);
  expect(node.question).not.toMatch(TECH_STACK_FORCED_RE);
  for (const option of node.options) {
    expect(option.label).not.toMatch(TECH_STACK_FORCED_RE);
    expect(option.value).not.toMatch(TECH_STACK_FORCED_RE);
  }
}

describe('TASK-540 Set-UP 2단 의사결정 트리 인터뷰 백엔드 코어', () => {
  it('quick 기본 모드는 기존 호환성을 유지하며 필수 무엇 축 충족 시 즉시 plan-review로 전환된다', () => {
    expect(SETUP_INTERVIEW_DEPTH_LABELS).toEqual({
      quick: '빠른 다듬기',
      deep: '심층 기획 인터뷰',
    });
    expect(SETUP_INTERVIEW_MAX_ROUNDS).toEqual({ quick: 3, deep: 8 });

    const session = createSetupSession({ projectName: 'QuickApp', plans, topic: '팀 일정 관리 서비스' });
    const initial = session.getState();
    expect(initial.phase).toBe('interviewing');
    expect(initial.interview.depth).toBe('quick');
    expect(initial.interview.maxRounds).toBe(3);
    expect(initial.interview.canFinishEarly).toBe(false);
    expect(initial.interview.currentNode?.branch).toBe('core-flow');
    assertValidDecisionNode(initial.interview.currentNode!);

    const recOption = initial.interview.currentNode!.options.find((opt) => opt.recommended)!;
    const afterCore = session.recordInterviewAnswer(recOption.value);
    expect(afterCore.ok).toBe(true);
    expect(afterCore.state.phase).toBe('plan-review');
    expect(afterCore.state.interview.clarityPct).toBeGreaterThanOrEqual(SETUP_CLARITY_THRESHOLD);
    expect(afterCore.state.interview.round).toBeLessThanOrEqual(3);
    expect(afterCore.state.interview.currentNode).toBeNull();
    expect(afterCore.state.interview.canFinishEarly).toBe(true);
  });

  it('deep(심층 기획 인터뷰) 모드는 한 라운드 1질문·1클릭 추천안·기술 스택 비강제로 6~8라운드 진행 후 plan-review로 전환된다', () => {
    const session = createSetupSession({ projectName: 'DeepApp', plans });
    const switched = session.setInterviewDepth('deep');
    expect(switched.ok).toBe(true);
    expect(switched.state.interview.depth).toBe('deep');
    expect(switched.state.interview.maxRounds).toBe(8);
    expect(switched.state.interview.currentNode?.branch).toBe('goal');

    const visitedBranches: string[] = [];
    let guard = 0;
    while (session.getState().phase === 'interviewing' && guard < 10) {
      guard += 1;
      const node = session.getState().interview.currentNode;
      expect(node).not.toBeNull();
      assertValidDecisionNode(node!);
      visitedBranches.push(node!.branch);

      // 선택지 ID 또는 value를 번갈아 전달해도 정상 해소되는지 검증
      const rec = node!.options.find((opt) => opt.id === node!.recommendedOptionId)!;
      const input = guard % 2 === 0 ? rec.id : rec.value;
      const stepRes = session.recordInterviewAnswer(input);
      expect(stepRes.ok).toBe(true);
      if (visitedBranches.length >= 2) {
        expect(stepRes.state.interview.canFinishEarly).toBe(true);
      }
    }

    const finalState = session.getState();
    expect(finalState.phase).toBe('plan-review');
    expect(finalState.interview.clarityPct).toBeGreaterThanOrEqual(SETUP_CLARITY_THRESHOLD);
    expect(finalState.interview.round).toBeGreaterThanOrEqual(6);
    expect(finalState.interview.round).toBeLessThanOrEqual(8);
    expect(finalState.interview.currentNode).toBeNull();
    expect(visitedBranches).toEqual([
      'goal',
      'core-flow',
      'user-scenario',
      'scope-cut',
      'data-state',
      'edge-failure',
      'ux-polish',
    ]);
  });

  it('첨부 파일과 긴 프롬프트에 이미 언급된 분기는 resolvedDecisionIds에 자동 반영되어 중복 질문을 생략한다', () => {
    const attachments: SetupAttachmentSummary[] = [
      {
        relativePath: 'docs/references/spec.md',
        size: 512,
        kind: 'text',
        extractedText: [
          '목표: 소규모 디자인 팀의 시안 피드백 도구',
          '대상 사용자: 팀 내부 디자이너와 기획자',
          '핵심 기능: 시안 업로드, 코멘트 기록, 상태 변경 알림',
          '제외 범위: 유료 결제와 모바일 앱은 제외합니다.',
          '작업 내용은 자동 저장되며 다시 열면 이어서 작업합니다.',
        ].join('\n'),
      },
    ];

    const session = createSetupSession({
      projectName: 'AttachApp',
      plans,
      depth: 'deep',
      attachments,
    });
    const state = session.getState();
    expect(state.phase).toBe('interviewing');
    expect(state.interview.canFinishEarly).toBe(true);
    expect(state.interview.resolvedDecisionIds).toEqual(
      expect.arrayContaining(['goal', 'core-flow', 'user-scenario', 'scope-cut', 'data-state']),
    );
    // 이미 해소된 5개 분기를 건너뛰고 첫 미결정 분기인 edge-failure부터 질문
    expect(state.interview.currentNode?.branch).toBe('edge-failure');

    const afterEdge = session.recordInterviewAnswer('오류 발생 시 자동 임시 저장 후 재시도 안내');
    expect(afterEdge.ok).toBe(true);
    expect(afterEdge.state.interview.currentNode?.branch).toBe('ux-polish');

    const afterUx = session.recordInterviewAnswer('간결한 카드형 대시보드');
    expect(afterUx.ok).toBe(true);
    expect(afterUx.state.phase).toBe('plan-review');

    // 순수 함수 selectNextDecisionNode 단위 검증
    const detected = detectResolvedDecisionIds(emptyPlanSummary('메모 앱'), emptyAxes(), [], [
      '오류 시 재시도 안내와 자동 저장을 지원하며 간결한 카드형 레이아웃으로 구성한다.',
    ]);
    expect(detected).toEqual(expect.arrayContaining(['goal', 'data-state', 'edge-failure', 'ux-polish']));
    const next = selectNextDecisionNode(emptyPlanSummary('메모 앱'), { ...emptyAxes(), goal: true }, 'deep', [], [
      '오류 시 재시도 안내와 자동 저장을 지원한다.',
    ]);
    expect(next?.branch).toBe('core-flow');
  });

  it('finishInterviewEarly는 필수 무엇 축 미충족 시 거부하고, 충족 시 즉시 plan-review로 조기 탈출한다', () => {
    const session = createSetupSession({ projectName: 'EarlyApp', plans, topic: '독서 기록 앱', depth: 'deep' });
    expect(session.getState().interview.canFinishEarly).toBe(false);

    const denied = session.finishInterviewEarly();
    expect(denied.ok).toBe(false);
    expect(denied.state.phase).toBe('interviewing');
    if (!denied.ok) {
      expect(denied.reason).toContain('필수 기획 축');
    }

    const filledCore = session.recordInterviewAnswer('핵심 기능: 책 등록, 독서 메모 작성, 월별 통계 조회');
    expect(filledCore.ok).toBe(true);
    expect(filledCore.state.phase).toBe('interviewing');
    expect(filledCore.state.interview.canFinishEarly).toBe(true);
    expect(filledCore.state.interview.currentNode?.branch).toBe('user-scenario');

    const finished = session.finishInterviewEarly();
    expect(finished.ok).toBe(true);
    expect(finished.state.phase).toBe('plan-review');
    expect(finished.state.interview.clarityPct).toBeGreaterThanOrEqual(SETUP_CLARITY_THRESHOLD);
    expect(finished.state.interview.currentNode).toBeNull();

    // 이미 plan-review에 진입한 뒤 재호출 시 거부
    const again = session.finishInterviewEarly();
    expect(again.ok).toBe(false);
  });

  it('백엔드 코어 파일과 모든 라벨·질문·선택지에 금지된 문구가 노출되지 않는다', () => {
    const forbidden = new RegExp(['grill', 'me'].join(''), 'i');
    const files = ['types.ts', 'interview.ts', 'session.ts'];
    for (const file of files) {
      const content = readFileSync(path.resolve(__dirname, '../../src/main/setup-session', file), 'utf8');
      expect(content).not.toMatch(forbidden);
    }
    for (const label of Object.values(SETUP_INTERVIEW_DEPTH_LABELS)) {
      expect(label).not.toMatch(forbidden);
    }
  });
});
