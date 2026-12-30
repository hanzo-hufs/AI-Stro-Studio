/**
 * TASK-321 — v1.7.0 렌더러 핵심 UI 통합 배선 단위·SSR·정적 검증 테스트.
 * - REQ-1: `/` 슬래시 자동완성 실연결 · `commands.updated` · `context.compacted` · `[컨텍스트 압축]` BUSY 비활성
 * - REQ-2: `ComputerUseBanner` 활성/1회 허가/비활성 SSR + `Studio`/`useStudio` 배선
 * - REQ-3: `FullAccessConfirmModal` 2단계 동의 게이트 · 상단 경고 배지(자리비움 OFF/ON 분기) · `anyModalOpen`
 * - DEC-33: `v17-ui.css` HEX 0건 · 신규/수정 TSX JSX 인라인 `style=` 0건
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ComputerUseStatePayload, PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  applyChatEvents,
  emptyChatView,
  formatContextCompactedNotice,
  isCompactedDividerNotice,
  type ChatView,
} from '../../../src/renderer/logic/chat-stream';
import { resolveSubmittedAppSlashCommand } from '../../../src/renderer/components/session/Composer';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import {
  SessionStage,
  resolveSessionPermissionMode,
} from '../../../src/renderer/components/session/SessionStage';
import {
  ComputerUseBanner,
  isComputerUseBannerVisible,
} from '../../../src/renderer/components/shell/ComputerUseBanner';
import {
  FullAccessConfirmModal,
  canConfirmFullAccess,
} from '../../../src/renderer/components/shell/FullAccessConfirmModal';
import { ProjectHeaderBar } from '../../../src/renderer/components/shell/Studio';
import { EMPTY_COMPUTER_USE_STATE } from '../../../src/renderer/data/useStudio';

const noop = () => undefined;
const noopBool = () => true;
const noopAsync = async () => null;
const AT = '2026-12-19T10:00:00.000Z';

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const SAMPLE_PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro_student',
};

describe('REQ-1: chat-stream commands.updated · context.compacted & [컨텍스트 압축] BUSY 비활성', () => {
  it('commands.updated 수신 시 availableCommands를 갱신하고 이후 이벤트에서도 유지한다', () => {
    const start = emptyChatView('IDLE_PROMPT');
    const afterCmd = applyChatEvents(start, [
      {
        sessionId: 's1',
        seq: 1,
        at: AT,
        type: 'commands.updated',
        commands: [
          { name: 'review', description: '코드 리뷰 실행', argHint: '[파일]' },
          { name: 'plan', description: '계획 모드 전환' },
        ],
      },
    ]);
    expect(afterCmd.availableCommands).toHaveLength(2);
    expect(afterCmd.availableCommands?.[0]?.name).toBe('review');

    const afterNotice = applyChatEvents(afterCmd, [
      { sessionId: 's1', seq: 2, at: AT, type: 'session.notice', level: 'info', code: 'other', text: '안내', gateRule: null },
    ]);
    expect(afterNotice.availableCommands).toEqual(afterCmd.availableCommands);
  });

  it('context.compacted 수신 시 기존 notice 구분선 항목으로 반영하고 NativeChatView가 separator로 렌더한다', () => {
    const view = applyChatEvents(emptyChatView('IDLE_PROMPT'), [
      {
        sessionId: 's1',
        seq: 5,
        at: AT,
        type: 'context.compacted',
        trigger: 'manual',
        preTokens: 120000,
        postTokens: 32000,
        detail: '핵심 결정 보존',
      },
    ]);
    expect(view.items).toHaveLength(1);
    const notice = view.items[0]!;
    expect(notice.kind).toBe('notice');
    if (notice.kind === 'notice') {
      expect(notice.level).toBe('info');
      expect(isCompactedDividerNotice(notice.text)).toBe(true);
      expect(notice.text).toContain('수동');
      expect(notice.text).toContain('120,000 → 32,000 토큰');
      expect(notice.text).toContain('핵심 결정 보존');
    }

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: '지휘실 · Claude',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 'role-0',
      }),
    );
    expect(html).toContain('role="separator"');
    expect(html).toContain('failover-divider');
    expect(html).toContain('문맥 압축 완료(수동)');
  });

  it('formatContextCompactedNotice는 토큰 미제공/자동 압축 케이스도 안전하게 포맷한다', () => {
    expect(formatContextCompactedNotice({ trigger: 'auto', preTokens: null, postTokens: null })).toBe('🗜 문맥 압축 완료(자동)');
    expect(formatContextCompactedNotice({ trigger: 'manual', preTokens: null, postTokens: 5000 })).toContain('압축 후 5,000 토큰');
  });

  it('NativeChatView 75% 경보 배너의 [컨텍스트 압축] 버튼은 IDLE_PROMPT에서만 활성이고 BUSY 중에는 disabled이다', () => {
    const baseItems: ChatView['items'] = [
      { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown: '응답', streaming: false },
    ];
    const idleHtml = renderToStaticMarkup(
      createElement(NativeChatView, {
        view: { ...emptyChatView('IDLE_PROMPT'), items: baseItems },
        aiName: '지휘실 · Claude',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 'role-0',
        contextUsedPct: 82,
        manualCompactionAvailable: true,
        onCompactContext: noop,
      }),
    );
    expect(idleHtml).toContain('class="btn btn-sm btn-accent chat-context-compact"');
    expect(idleHtml).not.toMatch(/class="btn btn-sm btn-accent chat-context-compact"[^>]*disabled/);

    const busyHtml = renderToStaticMarkup(
      createElement(NativeChatView, {
        view: { ...emptyChatView('BUSY'), items: baseItems },
        aiName: '지휘실 · Claude',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 'role-0',
        contextUsedPct: 82,
        manualCompactionAvailable: true,
        onCompactContext: noop,
      }),
    );
    expect(busyHtml).toMatch(/class="btn btn-sm btn-accent chat-context-compact"[^>]*disabled=""/);
  });

  it('resolveSubmittedAppSlashCommand는 /new·/stop·/compact만 앱 공통 액션으로 판별하고 CLI 명령은 일반 전송으로 넘긴다', () => {
    expect(resolveSubmittedAppSlashCommand('/new', true)).toEqual({ name: 'new', args: '' });
    expect(resolveSubmittedAppSlashCommand('  /STOP ', true)).toEqual({ name: 'stop', args: '' });
    expect(resolveSubmittedAppSlashCommand('/compact 에러 로그 보존', true)).toEqual({ name: 'compact', args: '에러 로그 보존' });
    expect(resolveSubmittedAppSlashCommand('/compact', false)).toBeNull();
    expect(resolveSubmittedAppSlashCommand('/review src/app.ts', true)).toBeNull();
    expect(resolveSubmittedAppSlashCommand('일반 메시지 /new', true)).toBeNull();
  });

  it('Composer·useStudio·index.css 통합 배선이 정확히 연결되어 있다', () => {
    const composer = readRenderer('components/session/Composer.tsx');
    expect(composer).toContain('<SlashCommandPopover');
    expect(composer).toContain('detectActiveSlashCommand');
    expect(composer).toContain('filterSlashCommands');
    expect(composer).toContain('applySlashCommand');
    expect(composer).toContain('resolveSubmittedAppSlashCommand');
    expect(composer).toContain('{slash === null && mention !== null');

    const hook = readRenderer('data/useStudio.ts');
    expect(hook).toContain("ipc.invoke('chat:commands'");
    expect(hook).toContain("ipc.invoke('chat:compact'");
    expect(hook).toContain("ipc?.on('computer-use:state'");
    expect(hook).toContain("ipc.invoke('computer-use:grant'");

    const indexCss = readRenderer('styles/index.css');
    expect(indexCss).toContain("@import './slash-commands.css';");
    expect(indexCss).toContain("@import './v17-ui.css';");
  });
});

describe('REQ-2: ComputerUseBanner SSR 및 Studio 배선', () => {
  it('비활성(!active && !grant)이면 null(빈 문자열)을 반환해 화면 공간을 차지하지 않는다', () => {
    expect(isComputerUseBannerVisible(EMPTY_COMPUTER_USE_STATE)).toBe(false);
    expect(isComputerUseBannerVisible(null)).toBe(false);
    const html = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state: EMPTY_COMPUTER_USE_STATE,
        onRevokeGrant: noop,
        onEmergencyStop: noop,
      }),
    );
    expect(html).toBe('');
  });

  it('active=true일 때 경고 문구·부서/AI명·최근 도구·E-STOP 버튼을 렌더하고 grant=null이면 허가 회수 버튼은 숨긴다', () => {
    const state: ComputerUseStatePayload = {
      active: true,
      holder: {
        sessionId: 'sess-1',
        projectId: 'proj-1',
        roleKey: 'role-1',
        dept: 'QA 자동화팀',
        cli: 'claude',
        acquiredAt: AT,
        lastTool: 'mouse_click(640, 320)',
      },
      grant: null,
    };
    const html = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state,
        onRevokeGrant: noop,
        onEmergencyStop: noop,
      }),
    );
    expect(html).toContain('v17-cu-banner');
    expect(html).toContain('role="alert"');
    expect(html).toContain('AI가 화면 제어 허가를 대기 중입니다');
    expect(html).toContain('QA 자동화팀');
    expect(html).toContain('Claude');
    expect(html).toContain('mouse_click(640, 320)');
    expect(html).toContain('즉시 긴급 정지 (E-STOP)');
    expect(html).not.toContain('허가 회수');
  });

  it('grant가 활성일 때 [허가 회수] 버튼과 작업 ID 배지를 함께 렌더한다', () => {
    const state: ComputerUseStatePayload = {
      active: false,
      holder: null,
      grant: {
        sessionId: 'sess-2',
        projectId: 'proj-1',
        roleKey: 'role-2',
        dept: '프론트엔드팀',
        cli: 'codex',
        taskId: 'TASK-321',
        grantedAt: AT,
      },
    };
    expect(isComputerUseBannerVisible(state)).toBe(true);
    const html = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state,
        onRevokeGrant: noop,
        onEmergencyStop: noop,
      }),
    );
    expect(html).toContain('AI가 화면을 제어 중입니다');
    expect(html).toContain('프론트엔드팀');
    expect(html).toContain('1회 허가 활성 · TASK-321');
    expect(html).toContain('허가 회수');
    expect(html).toContain('즉시 긴급 정지 (E-STOP)');
  });

  it('Studio.tsx가 ComputerUseBanner를 최상단에 마운트하고 회수·E-STOP을 연결한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain('<ComputerUseBanner');
    expect(studio).toContain('state={data.computerUseState}');
    expect(studio).toContain('onRevokeGrant={() => void data.revokeComputerUseGrant()}');
    expect(studio).toContain('onEmergencyStop={() => data.setEstop(true)}');
  });
});

describe('REQ-3: FullAccessConfirmModal 2단계 동의 · 상단 경고 배지(자리비움 OFF/ON)', () => {
  it('canConfirmFullAccess는 두 체크박스가 모두 true일 때만 true를 반환한다', () => {
    expect(canConfirmFullAccess(false, false)).toBe(false);
    expect(canConfirmFullAccess(true, false)).toBe(false);
    expect(canConfirmFullAccess(false, true)).toBe(false);
    expect(canConfirmFullAccess(true, true)).toBe(true);
  });

  it('FullAccessConfirmModal은 쉬운 한국어 위험 고지와 체크 2개 미완료 시 비활성·모두 동의 시 활성 버튼을 렌더한다', () => {
    const uncheckedHtml = renderToStaticMarkup(
      createElement(FullAccessConfirmModal, {
        targetLabel: '구현팀 · Claude',
        onConfirm: noop,
        onCancel: noop,
      }),
    );
    expect(uncheckedHtml).toContain('role="dialog"');
    expect(uncheckedHtml).toContain('aria-modal="true"');
    expect(uncheckedHtml).toContain('모든 명령·파일·Git 자동 실행');
    expect(uncheckedHtml).toContain('자리비움 중에도 전체 권한이 유지되며, E-STOP 긴급정지와 지시서 발행 전 사전 설명 원칙만 유지됩니다');
    expect(uncheckedHtml).not.toContain('자리비움 ON 시 자동으로');
    expect(uncheckedHtml).toContain('Head 사전 브리핑 제공');
    expect(uncheckedHtml).toMatch(/class="btn btn-sm btn-danger v17-fa-confirm-btn"[^>]*disabled=""/);

    const partialHtml = renderToStaticMarkup(
      createElement(FullAccessConfirmModal, {
        targetLabel: '구현팀 · Claude',
        onConfirm: noop,
        onCancel: noop,
        initialChecked: [true, false],
      }),
    );
    expect(partialHtml).toMatch(/class="btn btn-sm btn-danger v17-fa-confirm-btn"[^>]*disabled=""/);

    const bothHtml = renderToStaticMarkup(
      createElement(FullAccessConfirmModal, {
        targetLabel: '구현팀 · Claude',
        onConfirm: noop,
        onCancel: noop,
        initialChecked: [true, true],
      }),
    );
    expect(bothHtml).toContain('전체 권한 켜기');
    expect(bothHtml).not.toMatch(/class="btn btn-sm btn-danger v17-fa-confirm-btn"[^>]*disabled/);
  });

  it('resolveSessionPermissionMode는 full-access를 세션·프로젝트 수준에서 정확히 유지한다', () => {
    expect(resolveSessionPermissionMode('full-access', 'proactive', 'ask')).toEqual({ mode: 'full-access', source: 'session' });
    expect(resolveSessionPermissionMode(null, 'full-access', 'ask')).toEqual({ mode: 'full-access', source: 'project' });
    expect(resolveSessionPermissionMode(null, null, 'proactive')).toEqual({ mode: 'proactive', source: 'global' });
  });

  it('ProjectHeaderBar는 full-access 활성 시 자리비움 OFF/ON 모두 전체 권한 배지(DEC-497)를 유지하고 SessionStage에는 개별 권한 드롭다운이 없다', () => {
    const awayOffHtml = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        viewLabel: '채팅',
        effectiveProjectPermissionMode: 'full-access',
        defaultPermissionMode: 'proactive',
        hasFullAccess: true,
        awayActive: false,
        onSelectMode: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );
    expect(awayOffHtml).toContain('permission-mode-dropdown');
    expect(awayOffHtml).toContain('aria-label="권한 모드: 전체 권한 (위험)"');
    expect(awayOffHtml).toContain('전체 권한 (위험)');
    expect(awayOffHtml).toContain('v17-fa-badge--danger');
    expect(awayOffHtml).toContain('⚠ 전체 권한');
    expect(awayOffHtml).not.toContain('자리비움 중 · AI 안전 심사로 보호 중');

    const awayOnHtml = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        viewLabel: '채팅',
        effectiveProjectPermissionMode: 'full-access',
        defaultPermissionMode: 'proactive',
        hasFullAccess: true,
        awayActive: true,
        onSelectMode: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );
    expect(awayOnHtml).toContain('v17-fa-badge--danger');
    expect(awayOnHtml).toContain('⚠ 전체 권한 · 자리비움 유지');
    expect(awayOnHtml).not.toContain('AI 안전 심사로 보호 중');
    expect(awayOnHtml).not.toContain('v17-fa-badge--away');
    expect(awayOnHtml).toContain('안전 심사로 내리기');

    const normalHtml = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        viewLabel: '오피스',
        effectiveProjectPermissionMode: 'proactive',
        defaultPermissionMode: 'proactive',
        hasFullAccess: false,
        awayActive: false,
        onSelectMode: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );
    expect(normalHtml).not.toContain('v17-fa-badge');

    const stageHtml = renderToStaticMarkup(
      createElement(SessionStage, {
        projectId: 'p1',
        projectName: 'AI-Stro',
        session: {
          key: 'role-0',
          title: '지휘실 · Gemini',
          role: { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-helium', effort: 'medium' },
          sessionId: 'sess-0',
        },
        view: { ...emptyChatView('IDLE_PROMPT'), permissionMode: 'full-access' },
        surface: 'chat',
        terminalId: null,
        state: 'IDLE_PROMPT',
        loadingMore: false,
        plans: SAMPLE_PLANS,
        ipc: null,
        theme: 'nocturne',
        selectedPreviewPath: null,
        demo: true,
        onSend: noopBool,
        onStart: noop,
        onInterrupt: noop,
        onClose: noop,
        onNewChat: noop,
        onPermissionMode: noop,
        onSwitchSurface: noop,
        onDecide: noop,
        onLoadMore: noop,
        onModelSwitch: noopAsync,
        onOpenMedia: noop,
      }),
    );
    const topbarEnd = stageHtml.indexOf('<div class="stream"');
    const stageTopbarHtml = topbarEnd > 0 ? stageHtml.slice(0, topbarEnd) : stageHtml;
    expect(stageTopbarHtml).not.toContain('<select');
    expect(stageHtml).not.toContain('id="perm-role-0"');
    expect(stageHtml).not.toContain('전체 권한 (위험)');
  });

  it('Studio.tsx가 FullAccessConfirmModal을 anyModalOpen에 포함하고 모달 확정 시에만 full-access로 전환한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain('const fullAccessModalOpen = fullAccessPending !== null;');
    expect(studio).toContain('fullAccessModalOpen ||');
    expect(studio).toContain('<FullAccessConfirmModal');
    expect(studio).toContain("data.setProjectPermissionMode('full-access')");
  });
});

describe('DEC-33 정적 검사 (HEX=0 · JSX 인라인 style=0)', () => {
  it('v17-ui.css와 index.css에 HEX 색상 리터럴이 0건이고 tokens.css 변수를 사용한다', () => {
    const v17Css = stripComments(readRenderer('styles/v17-ui.css'));
    expect(v17Css).not.toMatch(HEX);
    expect(v17Css).toContain('var(--sem-danger)');
    expect(v17Css).toContain('var(--sem-caution)');
    expect(v17Css).toContain('var(--bg-elevated)');

    const indexCss = stripComments(readRenderer('styles/index.css'));
    expect(indexCss).not.toMatch(HEX);
  });

  it('신규·수정 TSX 파일에 JSX 인라인 style= 속성이 0건이다', () => {
    const files = [
      'components/shell/ComputerUseBanner.tsx',
      'components/shell/FullAccessConfirmModal.tsx',
      'components/session/SessionStage.tsx',
      'components/session/NativeChatView.tsx',
      'components/shell/Studio.tsx',
    ];
    for (const file of files) {
      expect(stripComments(readRenderer(file)), file).not.toMatch(/\sstyle=\{/);
    }
  });
});
