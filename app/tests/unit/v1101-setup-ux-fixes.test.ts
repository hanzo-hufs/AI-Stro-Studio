/**
 * TASK-418 (`v1.10.1` 핫픽스): 실기 평가(TASK-411-R3)에서 발견된 온보딩·UI 버그 3종 회귀 테스트.
 * - REQ-1: `.setup-view` 스크롤 허용 + `applyAnswerToPlan` 다문장 축별 분리 추출(단문장 100% 호환)
 * - REQ-2: `Studio.tsx` Set-UP 진행 중 타 메뉴 전환 + `[Set-UP으로 돌아가기]` 슬림 바
 * - REQ-3: `Studio.tsx` Set-UP 진행 중 자리비움 배너 `[화면보호기 보기]` 수동 오픈(자동 전환 비방해 유지)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseStatePayload } from '../../contracts/ipc-channels';
import { applyAnswerToPlan, emptyAxes, emptyPlanSummary } from '../../src/main/setup-session/interview';
import {
  ComputerUseGrantModal,
  computerUseRequestKey,
  shouldShowComputerUseGrantModal,
} from '../../src/renderer/components/shell/ComputerUseGrantModal';

const APP_ROOT = join(__dirname, '..', '..');
const CSS_PATH = join(APP_ROOT, 'src', 'renderer', 'styles', 'setup-session.css');
const STUDIO_PATH = join(APP_ROOT, 'src', 'renderer', 'components', 'shell', 'Studio.tsx');

describe('TASK-418 REQ-1: applyAnswerToPlan 다문장 분리 추출 및 단문장 호환', () => {
  it('다문장 입력 시 4칸 원문 중복 없이 각 축 문장만 선별 배치한다', () => {
    const input = [
      '팀 내부 운영자를 위한 일정 관리 웹 대시보드를 만들고 싶어요.',
      '핵심 기능은 로그인, 일정 보드, 알림입니다.',
      '스택은 Next.js와 SQLite를 사용합니다.',
      '네이티브 앱은 제외합니다.',
    ].join(' ');

    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());

    expect(result.topic).toBe('팀 내부 운영자를 위한 일정 관리 웹 대시보드를 만들고 싶어요');
    expect(result.goal).toBe('팀 내부 운영자를 위한 일정 관리 웹 대시보드를 만들고 싶어요');
    expect(result.audience).toBe('팀 내부 운영자를 위한 일정 관리 웹 대시보드를 만들고 싶어요');
    expect(result.audience).not.toContain('SQLite');
    expect(result.mvpFeatures).toContain('로그인');
    expect(result.mvpFeatures).toContain('일정 보드');
    expect(result.mvpFeatures.every((item) => !item.includes('SQLite'))).toBe(true);
    expect(result.stackAndConstraints).toContain('Next.js와 SQLite를 사용합니다');
    expect(result.stackAndConstraints).not.toContain('로그인, 일정 보드');
    expect(result.outOfScope).toBe('네이티브 앱은 제외합니다');
  });

  it('첫 문장이 100자를 넘으면 topic을 최대 100자(… 포함)로 자른다', () => {
    const longFirst = `팀 내부 사용자가 쓰는 ${'매우긴설명'.repeat(25)} 대시보드입니다.`;
    const input = `${longFirst} 스택은 React입니다.`;
    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());
    expect(result.topic.length).toBeLessThanOrEqual(100);
    expect(result.topic.endsWith('…')).toBe(true);
  });

  it('다문장 mvpFeatures 추출은 최대 8항목으로 제한한다', () => {
    const features = Array.from({ length: 12 }, (_, i) => `항목${i + 1}`).join(', ');
    const input = `팀 대시보드 프로젝트입니다. 핵심 기능은 ${features}입니다.`;
    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());
    expect(result.mvpFeatures.length).toBeLessThanOrEqual(8);
  });

  it('단문장 입력은 기존과 동일하게 동작한다', () => {
    const single = '대상은 팀 내부 운영자와 관리자입니다.';
    const result = applyAnswerToPlan(emptyPlanSummary('일정 관리 SaaS'), single, {
      goal: true,
      audience: false,
      mvpFeatures: false,
      stackAndConstraints: false,
    });
    expect(result.topic).toBe('일정 관리 SaaS');
    expect(result.audience).toBe(single);
  });
});

describe('TASK-418 REQ-1: setup-session.css 스크롤 및 DEC-33 검증', () => {
  const css = readFileSync(CSS_PATH, 'utf8');

  it('.setup-view는 flex 컨테이너 내부에서 세로 스크롤이 가능하다', () => {
    const blockMatch = css.match(/\.setup-view\s*\{([^}]+)\}/);
    expect(blockMatch).not.toBeNull();
    const block = blockMatch![1]!;
    expect(block).toContain('flex: 1 1 auto;');
    expect(block).toContain('min-height: 0;');
    expect(block).toContain('height: 100%;');
    expect(block).toContain('overflow-y: auto;');
    expect(block).toContain('overscroll-behavior: contain;');
  });

  it('.setup-resume-bar 스타일이 정의되고 HEX 리터럴이 0건이다', () => {
    expect(css).toContain('.setup-resume-bar');
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
});

describe('TASK-418 REQ-2·REQ-3: Studio.tsx Set-UP 내비게이션 전환 및 화면보호기 수동 오픈', () => {
  const studio = readFileSync(STUDIO_PATH, 'utf8');

  it('Set-UP 화면은 setupLocked이거나 view === "session"일 때 점유하고 잠금 해제 타 뷰에서 복귀 바를 제공한다', () => {
    expect(studio).toContain("const setupStageActive = setupLocked || (showSetupSession && view === 'session');");
    expect(studio).toContain('{setupStageActive && (');
    expect(studio).toContain('{!setupStageActive && (<>');
    expect(studio).toContain('showSetupSession && !setupStageActive');
    expect(studio).toContain('className="setup-resume-bar"');
    expect(studio).toContain('Set-UP으로 돌아가기');
    expect(studio).toContain("onClick={() => setView('session')}");
  });

  it('Set-UP 최초 진입 시 session 뷰로 자동 전환한다', () => {
    expect(studio).toContain('prevSetupEntryRef');
    expect(studio).toContain("setView('session');");
  });

  it('자리비움 화면보호기는 자동 오픈 시 Set-UP을 덮지 않되 수동 클릭 시 열린다', () => {
    expect(studio).toContain('manualOpen = false');
    expect(studio).toContain('return awayActive && hasProject && (manualOpen || !showSetupSession) && !dismissedTemporarily;');
    expect(studio).toContain('const [awayScreensaverManualOpen, setAwayScreensaverManualOpen] = useState(false);');
    expect(studio).toContain('setAwayScreensaverManualOpen(true);');
    expect(studio).toContain(
      'shouldShowAwayScreensaverLocal(away.active, Boolean(project), showSetupSession, awayScreensaverDismissed, awayScreensaverManualOpen)',
    );
  });

  it('DEC-33 준수: Studio.tsx 내 인라인 style=과 HEX 리터럴이 추가되지 않았다', () => {
    expect(studio).not.toMatch(/style\s*=\s*\{\{/);
    expect(studio.match(/#[0-9a-fA-F]{6}\b/g)).toBeNull();
  });
});

describe('TASK-419: 자리비움 화면보호기 타이틀바·Computer Use 배너 겹침 제거', () => {
  const awayCss = readFileSync(join(APP_ROOT, 'src', 'renderer', 'styles', 'v19-away-screensaver.css'), 'utf8');
  const studio = readFileSync(STUDIO_PATH, 'utf8');

  it('v19-away-screensaver.css의 .away-ss-root는 타이틀바 높이를 제외하고 .away-ss-cu-wrap과 HEX 리터럴이 없다', () => {
    const rootMatch = awayCss.match(/\.away-ss-root\s*\{([^}]+)\}/);
    expect(rootMatch).not.toBeNull();
    expect(rootMatch![1]!).toContain('inset: var(--titlebar-height, 36px) 0 0 0;');
    expect(awayCss).not.toContain('.away-ss-cu-wrap');
    expect(awayCss.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });

  it('Studio.tsx에서 화면보호기 위 away-ss-cu-wrap 오버레이가 제거되고 일반 화면 배너는 유지된다', () => {
    expect(studio).not.toContain('away-ss-cu-wrap');
    expect(studio).not.toContain('isComputerUseBannerVisible');
    expect(studio).toContain('{!screensaverActive && computerUseBannerNode}');
  });
});

describe('TASK-420: PreviewPane 네이티브 WebContentsView 화면 가림 방어', () => {
  const studio = readFileSync(STUDIO_PATH, 'utf8');
  const previewPane = readFileSync(join(APP_ROOT, 'src', 'renderer', 'components', 'preview', 'PreviewPane.tsx'), 'utf8');

  it('Studio.tsx의 previewSuspended가 모달·화면보호기·inert·Set-UP을 모두 포함한다', () => {
    expect(studio).toContain('const previewSuspended = anyModalOpen || screensaverActive || Boolean(inert) || setupStageActive;');
    expect(studio).toContain('suspended={previewSuspended}');
  });

  it('Studio.tsx의 타 화면 전환(onView·onSettings·openApprovals)이 열린 프리뷰어를 닫는다', () => {
    const openApprovalsBlock = studio.slice(studio.indexOf('const openApprovals ='), studio.indexOf('const openApprovals =') + 180);
    expect(openApprovalsBlock).toContain('setPreview(null);');
    const openSettingsBlock = studio.slice(studio.indexOf('const openSettings ='), studio.indexOf('}, [project?.id, setupLocked]);'));
    expect(openSettingsBlock).toContain('setPreview(null);');
    expect(openSettingsBlock).toContain("setView('settings');");
    expect(studio).toContain("if (v !== 'session') setPreview(null);");
  });

  it('PreviewPane.tsx가 visibilitychange 및 호스트 최소 크기(< 2px) 방어를 갖추고 DEC-33을 준수한다', () => {
    expect(previewPane).toContain("document.visibilityState === 'hidden'");
    expect(previewPane).toContain("document.addEventListener('visibilitychange', onVisibilityChange);");
    expect(previewPane).toContain('const effectiveSuspended = suspended || docHidden;');
    expect(previewPane).toContain('if (rect.width < 2 || rect.height < 2)');
    expect(previewPane).toContain('void controller.close();');
    expect(previewPane).toContain('void controller.reload();');
    expect(previewPane).not.toMatch(/style\s*=\s*\{\{/);
    expect(previewPane.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
});

describe('TASK-422: Computer Use 전 화면 중앙 허가 요청 팝업 회귀 테스트', () => {
  const studio = readFileSync(STUDIO_PATH, 'utf8');
  const v17Css = readFileSync(join(APP_ROOT, 'src', 'renderer', 'styles', 'v17-ui.css'), 'utf8');
  const modalSrc = readFileSync(join(APP_ROOT, 'src', 'renderer', 'components', 'shell', 'ComputerUseGrantModal.tsx'), 'utf8');
  const pendingState: ComputerUseStatePayload = {
    active: true,
    holder: {
      sessionId: 'sess-422',
      projectId: 'proj-422',
      roleKey: 'role-2',
      dept: '백엔드팀',
      cli: 'codex',
      acquiredAt: '2026-12-20T07:36:00.000Z',
      lastTool: 'desktop_type',
    },
    grant: null,
  };

  it('shouldShowComputerUseGrantModal이 active·grant·estop·dismissedKey 조건을 정확히 판별한다', () => {
    const key = computerUseRequestKey(pendingState);
    expect(key).toBe('sess-422:2026-12-20T07:36:00.000Z');
    expect(shouldShowComputerUseGrantModal(pendingState, false, null)).toBe(true);
    expect(shouldShowComputerUseGrantModal(pendingState, false, key)).toBe(false);
    expect(shouldShowComputerUseGrantModal(pendingState, false, 'other:ts')).toBe(true);
    expect(shouldShowComputerUseGrantModal(pendingState, true, null)).toBe(false);
    expect(shouldShowComputerUseGrantModal({ ...pendingState, holder: null }, false, null)).toBe(false);
  });

  it('ComputerUseGrantModal SSR 마크업과 DEC-33 불변식을 만족한다', () => {
    const html = renderToStaticMarkup(
      createElement(ComputerUseGrantModal, {
        state: pendingState,
        estopActive: false,
        onGrant: vi.fn(),
        onDismiss: vi.fn(),
        onEmergencyStop: vi.fn(),
      }),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('id="cu-grant-modal-title"');
    expect(html).toContain('화면 제어 허가 요청');
    expect(html).toContain('백엔드팀');
    expect(html).toContain('desktop_type');
    expect(html).toContain('1회 화면 제어 허가');
    expect(html).toContain('지금은 거절');
    expect(html).toContain('긴급 정지 (E-STOP)');
    expect(modalSrc).not.toMatch(/\sstyle=/);
    expect(modalSrc.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });

  it('Studio.tsx가 최상위 레이어에 팝업을 마운트하고 anyModalOpen·holder.roleKey 우선 규약·제어 중 배너 분리를 지킨다', () => {
    expect(studio).toContain('const [dismissedCuReqKey, setDismissedCuReqKey] = useState<string | null>(null);');
    expect(studio).toContain('const cuGrantModalOpen = shouldShowComputerUseGrantModal(data.computerUseState, data.estop, dismissedCuReqKey);');
    expect(studio).toMatch(/const anyModalOpen = [^;]*cuGrantModalOpen/);
    expect(studio).toContain('if (holder.roleKey) return holder.roleKey;');
    expect(studio).toContain("return data.sessions.find((s) => s.sessionId === holder.sessionId)?.key ?? null;");
    expect(studio.indexOf('<ComputerUseGrantModal')).toBeGreaterThan(studio.indexOf('<AwayScreensaverShell'));
    expect(studio).toContain('data.computerUseState.grant !== null ? (');
  });

  it('v17-ui.css의 .v17-cu-modal-backdrop이 화면보호기보다 높은 z-index: 95를 쓰고 HEX=0을 지킨다', () => {
    const backdropMatch = v17Css.match(/\.v17-cu-modal-backdrop\s*\{([^}]+)\}/);
    expect(backdropMatch).not.toBeNull();
    expect(backdropMatch![1]!).toContain('position: fixed;');
    expect(backdropMatch![1]!).toContain('inset: var(--titlebar-height, 36px) 0 0 0;');
    expect(backdropMatch![1]!).toContain('z-index: 95;');
    expect(v17Css.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
});
