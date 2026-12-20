/**
 * TASK-355 (DEC-503 · Q-325: 1안):
 * - progress-report.ts 순수 요청 생성 · 마커 파서 · Head 중계 포매터 단위 테스트
 * - SessionStage SSR 회귀 테스트(Body BUSY 시 [중간보고] 표시 / Head·IDLE·해체잠금·터미널 미표시)
 * - Studio.tsx 배선 및 DEC-33 인라인 style= 0건 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { SessionStage } from '../../../src/renderer/components/session/SessionStage';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import {
  buildProgressReportRequest,
  formatProgressReportForHead,
  parseProgressReportMarker,
} from '../../../src/renderer/logic/progress-report';

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

const SAMPLE_PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro_student',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

function makeSession(rank: 'Head' | 'Body'): StudioSession {
  return {
    key: 'role-1',
    title: rank === 'Head' ? '기획팀 (Head)' : '프론트엔드팀',
    sessionId: 'sess-1',
    role: {
      rank,
      dept: rank === 'Head' ? '기획팀' : '프론트엔드팀',
      cli: 'agy',
      model: 'gemini-helium',
      effort: 'medium',
      tier: 'standard',
    } as StudioSession['role'],
  };
}

function makeChatView(state: ChatView['state']): ChatView {
  return {
    ...emptyChatView(),
    state,
    exited: false,
  };
}

function renderStage(overrides: {
  readonly rank?: 'Head' | 'Body';
  readonly state?: ChatView['state'];
  readonly surface?: 'chat' | 'terminal';
  readonly retirementPhase?: 'reporting';
  readonly withHandler?: boolean;
} = {}): string {
  const rank = overrides.rank ?? 'Body';
  const state = overrides.state ?? 'BUSY';
  const surface = overrides.surface ?? 'chat';
  return renderToStaticMarkup(
    createElement(SessionStage, {
      projectName: 'AI-Stro',
      session: makeSession(rank),
      view: makeChatView(state),
      surface,
      terminalId: null,
      state,
      loadingMore: false,
      plans: SAMPLE_PLANS,
      ipc: null,
      theme: 'dark',
      selectedPreviewPath: null,
      demo: true,
      retirementPhase: overrides.retirementPhase,
      onSend: vi.fn(() => true),
      onStart: vi.fn(),
      onInterrupt: vi.fn(),
      onClose: vi.fn(),
      onNewChat: vi.fn(),
      onSwitchSurface: vi.fn(),
      onDecide: vi.fn(),
      onLoadMore: vi.fn(),
      onModelSwitch: vi.fn(async () => true),
      onOpenMedia: vi.fn(),
      onRequestProgressReport: overrides.withHandler === false ? undefined : vi.fn(),
    }),
  );
}

describe('REQ-1 progress-report 순수 모듈', () => {
  it('buildProgressReportRequest는 작업 ID, 마커 형식, 즉시 작업 재개 지침을 포함한다', () => {
    const withTask = buildProgressReportRequest('TASK-355');
    expect(withTask).toContain('TASK-355');
    expect(withTask).toContain('<!-- PROGRESS-REPORT:');
    expect(withTask).toContain('코드펜스');
    expect(withTask).toContain('같은 턴');
    expect(withTask).toContain('즉시 이어서 진행');

    const withoutTask = buildProgressReportRequest(null);
    expect(withoutTask).toContain('"taskId":""');
    expect(withoutTask).toContain('즉시 이어서 진행');
  });

  it('parseProgressReportMarker는 유효한 마지막 마커를 파싱하고 제어문자를 제거한다', () => {
    const text = [
      '중간 진행 보고입니다.',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-350","stage":"초기 분석","editedFiles":["a.ts"],"remaining":"구현","blocked":false} -->',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-355","stage":"UI 연결\\u0007 완료","editedFiles":["a.ts","b.ts"],"remaining":"테스트 실행","blocked":true,"blockerReason":"환경 확인 필요"} -->',
    ].join('\n');

    expect(parseProgressReportMarker(text)).toEqual({
      taskId: 'TASK-355',
      stage: 'UI 연결 완료',
      editedFiles: ['a.ts', 'b.ts'],
      remaining: '테스트 실행',
      blocked: true,
      blockerReason: '환경 확인 필요',
    });
  });

  it('parseProgressReportMarker는 코드펜스 내부 예시를 반드시 무시한다', () => {
    const fencedOnly = [
      '예시는 아래와 같습니다:',
      '```markdown',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-999","stage":"예시","editedFiles":[],"remaining":"없음","blocked":false} -->',
      '```',
      '~~~html',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-888","stage":"예시2","editedFiles":[],"remaining":"없음","blocked":false} -->',
      '~~~',
    ].join('\n');

    expect(parseProgressReportMarker(fencedOnly)).toBeNull();
  });

  it('parseProgressReportMarker는 깨진 JSON·비객체·빈 stage를 null로 반환한다', () => {
    const badInputs = [
      '',
      '마커 없음',
      '<!-- PROGRESS-REPORT: {broken json} -->',
      '<!-- PROGRESS-REPORT: [1,2,3] -->',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-1","stage":"   ","editedFiles":[],"remaining":"x","blocked":false} -->',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-1","editedFiles":[],"remaining":"x","blocked":false} -->',
    ];
    for (const input of badInputs) {
      expect(parseProgressReportMarker(input)).toBeNull();
    }
  });

  it('parseProgressReportMarker는 stage·remaining 길이 상한(200자)과 editedFiles 상한(20개)을 적용한다', () => {
    const longStage = '가'.repeat(250);
    const longRemaining = '나'.repeat(250);
    const manyFiles = Array.from({ length: 25 }, (_, i) => `file-${i}.ts`);
    const payload = JSON.stringify({
      taskId: 'TASK-355',
      stage: longStage,
      editedFiles: manyFiles,
      remaining: longRemaining,
      blocked: false,
    });

    const parsed = parseProgressReportMarker(`<!-- PROGRESS-REPORT: ${payload} -->`);
    expect(parsed).not.toBeNull();
    expect(parsed?.stage.length).toBe(200);
    expect(parsed?.remaining.length).toBe(200);
    expect(parsed?.editedFiles.length).toBe(20);
  });

  it('formatProgressReportForHead는 Head 브리핑용 구조화 문구를 생성한다', () => {
    const formatted = formatProgressReportForHead({
      dept: '프론트엔드팀',
      cli: 'gemini',
      report: {
        taskId: 'TASK-355',
        stage: '버튼 구현 완료',
        editedFiles: ['SessionStage.tsx', 'Studio.tsx'],
        remaining: '단위 테스트 실행',
        blocked: false,
      },
    });
    expect(formatted).toContain('프론트엔드팀 (gemini)');
    expect(formatted).toContain('TASK-355');
    expect(formatted).toContain('버튼 구현 완료');
    expect(formatted).toContain('SessionStage.tsx, Studio.tsx');
    expect(formatted).toContain('단위 테스트 실행');
    expect(formatted).toContain('막힘 없음');

    const blocked = formatProgressReportForHead({
      dept: '백엔드팀',
      report: {
        taskId: 'TASK-356',
        stage: '빌드 검증',
        editedFiles: [],
        remaining: '오류 수정',
        blocked: true,
        blockerReason: '외부 권한 필요',
      },
    });
    expect(blocked).toContain('막힘 있음 (외부 권한 필요)');
    expect(blocked).toContain('수정 파일: 없음');
  });
});

describe('REQ-2 SessionStage SSR & Studio 배선 회귀 검증', () => {
  it('Body가 BUSY이고 핸들러가 있을 때만 [중간보고] 버튼을 표시한다', () => {
    const html = renderStage({ rank: 'Body', state: 'BUSY' });
    expect(html).toContain('btn-progress-checkin');
    expect(html).toContain('aria-label="중간보고 요청"');
    expect(html).toContain('>중간보고</button>');
  });

  it('Head, IDLE_PROMPT, 핸들러 없음, 해체 잠금, 터미널 면에서는 [중간보고] 버튼을 표시하지 않는다', () => {
    expect(renderStage({ rank: 'Head', state: 'BUSY' })).not.toContain('btn-progress-checkin');
    expect(renderStage({ rank: 'Body', state: 'IDLE_PROMPT' })).not.toContain('btn-progress-checkin');
    expect(renderStage({ rank: 'Body', state: 'BUSY', withHandler: false })).not.toContain('btn-progress-checkin');
    expect(renderStage({ rank: 'Body', state: 'BUSY', retirementPhase: 'reporting' })).not.toContain('btn-progress-checkin');
    expect(renderStage({ rank: 'Body', state: 'BUSY', surface: 'terminal' })).not.toContain('btn-progress-checkin');
  });

  it('Studio.tsx가 Body 세션의 taskLifecycle과 steerChat으로 buildProgressReportRequest를 배선한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain("import { buildProgressReportRequest } from '../../logic/progress-report';");
    expect(studio).toContain('onRequestProgressReport={');
    expect(studio).toContain('data.taskLifecycle[key]?.taskId');
    expect(studio).toContain('data.steerChat(key, buildProgressReportRequest(activeTaskId))');
  });

  it('DEC-33 준수: 수정/신규 파일에 인라인 style= 이 0건이다', () => {
    for (const rel of [
      'logic/progress-report.ts',
      'components/session/SessionStage.tsx',
      'components/shell/Studio.tsx',
    ]) {
      expect(readRenderer(rel), rel).not.toMatch(/style=/);
    }
  });
});
