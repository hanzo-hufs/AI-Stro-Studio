/**
 * TASK-375(DEC-513): 자리비움 전체화면 2D 오피스 화면보호기 셸 단위·SSR·정적 규율 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AwayScreensaverShell,
  formatAwayElapsed,
  formatClockHHMM,
  resolveAmbientTimeBucket,
  shouldShowAwayScreensaver,
  type AwayScreensaverBotPopupData,
} from '../../../src/renderer/components/office/AwayScreensaverShell';

const noop = () => undefined;
const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX_LITERAL = /#[0-9a-fA-F]{3,8}\b/g;
const INLINE_STYLE = /\bstyle=/g;

describe('REQ-1 AwayScreensaverShell 순수 헬퍼', () => {
  it('formatClockHHMM: 로컬 HH:MM 2자리 0채움과 유효하지 않은 날짜 처리', () => {
    expect(formatClockHHMM(new Date(2026, 11, 20, 3, 5, 9))).toBe('03:05');
    expect(formatClockHHMM(new Date(2026, 11, 20, 19, 42, 0))).toBe('19:42');
    expect(formatClockHHMM(new Date('invalid'))).toBe('00:00');
  });

  it('formatAwayElapsed: 0초 · 분초 · 1시간 이상 · 잘못된 입력 · 음수 경과 처리', () => {
    const base = Date.parse('2026-12-20T00:00:00.000Z');
    expect(formatAwayElapsed('2026-12-20T00:00:00.000Z', base)).toBe('00:00');
    expect(formatAwayElapsed('2026-12-20T00:00:00.000Z', base + 125_000)).toBe('02:05');
    expect(formatAwayElapsed('2026-12-20T00:00:00.000Z', base + 3_723_000)).toBe('1:02:03');
    expect(formatAwayElapsed('2026-12-20T00:00:00.000Z', base - 10_000)).toBe('00:00');
    expect(formatAwayElapsed(null, base)).toBe('00:00');
    expect(formatAwayElapsed(undefined, base)).toBe('00:00');
    expect(formatAwayElapsed('invalid-date', base)).toBe('00:00');
    expect(formatAwayElapsed('2026-12-20T00:00:00.000Z', Number.NaN)).toBe('00:00');
  });

  it('resolveAmbientTimeBucket: 낮(7~16) · 노을(17~19) · 밤(그 외) 경계 판정', () => {
    expect(resolveAmbientTimeBucket(6)).toBe('night');
    expect(resolveAmbientTimeBucket(7)).toBe('day');
    expect(resolveAmbientTimeBucket(16)).toBe('day');
    expect(resolveAmbientTimeBucket(17)).toBe('sunset');
    expect(resolveAmbientTimeBucket(19)).toBe('sunset');
    expect(resolveAmbientTimeBucket(20)).toBe('night');
    expect(resolveAmbientTimeBucket(0)).toBe('night');
  });

  it('shouldShowAwayScreensaver: 4개 불리언 조합 판정', () => {
    expect(shouldShowAwayScreensaver(true, true, false, false)).toBe(true);
    expect(shouldShowAwayScreensaver(false, true, false, false)).toBe(false);
    expect(shouldShowAwayScreensaver(true, false, false, false)).toBe(false);
    expect(shouldShowAwayScreensaver(true, true, true, false)).toBe(false);
    expect(shouldShowAwayScreensaver(true, true, false, true)).toBe(false);
  });
});

describe('REQ-1 AwayScreensaverShell SSR 렌더 검증', () => {
  it('기본 접힘 상태: 엣지 탭, HUD, 4종 빠른 제어 버튼, 오피스 슬롯이 모두 렌더된다', () => {
    const html = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      projectName: 'AI-Stro',
      awayStartedAt: new Date(Date.now() - 90_000).toISOString(),
      busyCount: 2,
      totalCount: 5,
      estop: false,
      officeContent: createElement('div', { 'data-testid': 'office-slot' }, 'OFFICE-LIVE'),
      headChatContent: createElement('div', { 'data-testid': 'head-slot' }, 'HEAD-CHAT-LIVE'),
      onTemporaryExit: noop,
      onExitAway: noop,
      onToggleEstop: noop,
    }));

    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="자리비움 오피스 화면보호기"');
    expect(html).toContain('data-head-open="false"');
    expect(html).toContain('data-head-pinned="true"');
    expect(html).toContain('data-dimmed="false"');
    expect(html).toContain('away-ss-edge-tab');
    expect(html).toContain('지휘실');
    expect(html).toContain('AI-Stro');
    expect(html).toContain('작업 중 2/5팀');
    expect(html).toContain('야간 디밍');
    expect(html).toContain('일반 화면');
    expect(html).toContain('자리비움 해제');
    expect(html).toContain('E-STOP');
    expect(html).toContain('OFFICE-LIVE');
    expect(html).toContain('HEAD-CHAT-LIVE');
    expect(html).not.toContain('away-ss-edge-unread');
  });

  it('펼침 상태 · 미확인 배지 · E-STOP 활성 · 오버레이 · 디밍 · 빈 Head 안내가 정상 반영된다', () => {
    const html = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      projectName: 'DEMO',
      awayStartedAt: null,
      busyCount: 0,
      totalCount: 3,
      estop: true,
      headLabel: '총괄 지휘실',
      headStatusLabel: '응답 중',
      headThinking: true,
      headUnreadCount: 4,
      defaultHeadOpen: true,
      defaultHeadPinned: false,
      defaultDimmed: true,
      officeContent: createElement('div', null, 'OFFICE'),
      headChatContent: null,
      onTemporaryExit: noop,
      onExitAway: noop,
      onToggleEstop: noop,
    }));

    expect(html).toContain('data-head-open="true"');
    expect(html).toContain('data-head-pinned="false"');
    expect(html).toContain('data-dimmed="true"');
    expect(html).toContain('away-ss-edge-unread');
    expect(html).toContain('미확인 4건');
    expect(html).toContain('is-thinking');
    expect(html).toContain('is-stopped');
    expect(html).toContain('E-STOP 해제');
    expect(html).toContain('오버레이');
    expect(html).toContain('총괄 지휘실');
    expect(html).toContain('응답 중');
    expect(html).toContain('활성 Head 세션이 없어 미니 대화창을 표시할 수 없습니다.');
  });
});

describe('TASK-598 통합 컨펌함 팝업 모달', () => {
  const base = {
    projectName: 'AI-Stro',
    awayStartedAt: null,
    busyCount: 0,
    totalCount: 1,
    estop: false,
    officeContent: createElement('div', null, 'OFFICE'),
    onTemporaryExit: noop,
    onExitAway: noop,
    onToggleEstop: noop,
  };

  it('approvalModalOpen=true면 dialog·헤더·건수 배지·본문·닫기 버튼이 렌더되고 false면 미렌더', () => {
    const open = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      approvalModalOpen: true,
      approvalCount: 3,
      approvalContent: createElement('div', null, 'APPROVAL-BODY'),
      onCloseApprovalModal: noop,
    }));
    expect(open).toContain('role="dialog"');
    expect(open).toContain('aria-modal="true"');
    expect(open).toContain('aria-label="통합 컨펌함 팝업"');
    expect(open).toContain('통합 컨펌함');
    expect(open).toContain('away-ss-approval-count');
    expect(open).toContain('APPROVAL-BODY');
    expect(open).toContain('닫기');

    const closed = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      approvalModalOpen: false,
      approvalCount: 3,
      approvalContent: createElement('div', null, 'APPROVAL-BODY'),
    }));
    expect(closed).not.toContain('away-ss-approval-backdrop');
    expect(closed).not.toContain('APPROVAL-BODY');

    const zero = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      approvalModalOpen: true,
      approvalCount: 0,
      approvalContent: createElement('div', null, 'X'),
    }));
    expect(zero).not.toContain('away-ss-approval-count');
  });

  it('Studio.tsx: 화면보호기 모드 컨펌 보드 클릭이 팝업을 열고 ApprovalCenterView를 재사용한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain('isScreensaver ? () => setAwayApprovalOpen(true) : openApprovals');
    expect(studio).toContain('renderOfficeViewNode(true, true)');
    expect(studio).toContain('approvalModalOpen={awayApprovalOpen}');
    expect(studio).toContain('onCloseApprovalModal={() => setAwayApprovalOpen(false)}');
    expect(studio).toContain('if (!screensaverActive) setAwayApprovalOpen(false);');
    expect(studio.match(/<ApprovalCenterView/g) ?? []).toHaveLength(1);
  });

  it('DEC-33: 신규 컨펌 팝업 CSS 규칙에 HEX 0건', () => {
    const css = readRenderer('styles/v19-away-screensaver.css');
    const block = css.slice(css.indexOf('TASK-598'));
    expect(block.length).toBeGreaterThan(0);
    expect(block.match(HEX_LITERAL) ?? []).toHaveLength(0);
  });
});

describe('TASK-613 화면보호기 봇 클릭 간략 정보 팝업', () => {
  const base = {
    projectName: 'AI-Stro',
    awayStartedAt: null,
    busyCount: 1,
    totalCount: 3,
    estop: false,
    officeContent: createElement('div', null, 'OFFICE'),
    onTemporaryExit: noop,
    onExitAway: noop,
    onToggleEstop: noop,
  };

  const samplePopup: AwayScreensaverBotPopupData = {
    key: 'bot-ui',
    dept: 'UI·프론트엔드팀',
    rankLabel: 'Body',
    cliLabel: 'Gemini',
    modelLabel: 'gemini-4-neon + medium',
    statusLabel: '작업 중',
    statusTone: 'work',
    taskSummary: 'TASK-613 · 화면보호기 봇 팝업 구현 처리 중',
    quotaSummary: '84%',
    actingLabel: '대행 중: Claude',
  };

  it('botPopup이 전달되면 dialog·부서명·AI·모델·상태 배지·작업 요약·한도 요약·대행 배지·버튼이 렌더된다', () => {
    const html = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      botPopup: samplePopup,
      onCloseBotPopup: noop,
      onOpenBotChat: noop,
    }));

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="봇 간략 정보"');
    expect(html).toContain('UI·프론트엔드팀');
    expect(html).toContain('Body · Gemini');
    expect(html).toContain('gemini-4-neon + medium');
    expect(html).toContain('away-ss-bot-status tone-work');
    expect(html).toContain('작업 중');
    expect(html).toContain('TASK-613 · 화면보호기 봇 팝업 구현 처리 중');
    expect(html).toContain('84%');
    expect(html).toContain('대행 중: Claude');
    expect(html).toContain('💬 채팅 열기');
    expect(html).toContain('닫기');
  });

  it('botPopup이 null/미전달이면 팝업이 렌더되지 않으며 taskSummary/quotaSummary 미전달 시 기본 상태만 표시된다', () => {
    const emptyNull = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      botPopup: null,
    }));
    expect(emptyNull).not.toContain('away-ss-bot-backdrop');
    expect(emptyNull).not.toContain('aria-label="봇 간략 정보"');

    const emptyOmitted = renderToStaticMarkup(createElement(AwayScreensaverShell, base));
    expect(emptyOmitted).not.toContain('away-ss-bot-backdrop');

    const minimal = renderToStaticMarkup(createElement(AwayScreensaverShell, {
      ...base,
      botPopup: {
        key: 'bot-idle',
        dept: '백엔드팀',
        rankLabel: 'Head',
        cliLabel: 'Claude',
        modelLabel: 'claude-opus-4',
        statusLabel: '입력 대기',
        statusTone: 'ready',
      },
    }));
    expect(minimal).toContain('대기 중');
    expect(minimal).not.toContain('남은 한도');
    expect(minimal).not.toContain('away-ss-bot-acting');
  });

  it('Studio.tsx 소스 가드: awayBotKey, isScreensaver 시 setAwayBotKey, onOpenBotChat 배선이 존재한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain('const [awayBotKey, setAwayBotKey] = useState<string | null>(null);');
    expect(studio).toContain('if (isScreensaver) {');
    expect(studio).toContain('setAwayBotKey(k);');
    expect(studio).toContain('botPopup={awayBotPopup}');
    expect(studio).toContain('onCloseBotPopup={() => setAwayBotKey(null)}');
    expect(studio).toContain('onOpenBotChat={(k) => {');
  });

  it('DEC-33 정적 가드: TASK-613 팝업 CSS 블록에 HEX 리터럴이 0건이다', () => {
    const css = readRenderer('styles/v19-away-screensaver.css');
    const block = css.slice(css.indexOf('TASK-613'));
    expect(block.length).toBeGreaterThan(0);
    expect(block.match(HEX_LITERAL) ?? []).toHaveLength(0);
  });
});

describe('REQ-2·REQ-4 DEC-33 정적 규율 회귀 검증', () => {
  it('AwayScreensaverShell.tsx와 Studio.tsx에 인라인 style= 속성(주석 포함)이 0건이다', () => {
    expect(readRenderer('components/office/AwayScreensaverShell.tsx').match(INLINE_STYLE) ?? []).toHaveLength(0);
    expect(readRenderer('components/shell/Studio.tsx').match(INLINE_STYLE) ?? []).toHaveLength(0);
  });

  it('v19-away-screensaver.css에 HEX 리터럴(주석 포함)이 0건이며 index.css에 @import 되어 있다', () => {
    expect(readRenderer('styles/v19-away-screensaver.css').match(HEX_LITERAL) ?? []).toHaveLength(0);
    expect(readRenderer('styles/index.css')).toContain("@import './v19-away-screensaver.css';");
  });
});
