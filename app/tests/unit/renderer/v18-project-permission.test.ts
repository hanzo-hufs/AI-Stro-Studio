/**
 * TASK-337 (`DEC-495` · `Q-320: 1안` · `C-02 3.6.0`) — 프로젝트 최상단 헤더 단일 권한 드롭다운 통합 & 전 세션 일괄 동기화 테스트.
 * - REQ-1: `syncProjectChatsPermissionMode` 프로젝트 전 세션 동기화(타 프로젝트 격리 · 0세션 동작) · `useStudio` IPC 배선 및 구형 위임
 * - REQ-2: `Studio.tsx` `ProjectHeaderBar` 5종 드롭다운 · `resolveSessionPermissionMode` 표시 해석 · `FullAccessConfirmModal` 프로젝트 일괄 고지 · `hasFullAccess` 배지(자리비움 OFF/ON) 및 `[안전 심사로 내리기]`
 * - REQ-3: `SessionStage.tsx` 개별 세션 `<select>` 권한 드롭다운 제거 & 하위 호환 props 유지
 * - REQ-4: `v17-ui.css` HEX 0건 · 수정 TSX `style=` 0건(주석 포함)
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import { SESSION_PERMISSION_MODE_OPTIONS } from '../../../src/renderer/logic/settings';
import { syncProjectChatsPermissionMode } from '../../../src/renderer/data/useStudio';
import { SessionStage, resolveSessionPermissionMode } from '../../../src/renderer/components/session/SessionStage';
import { FullAccessConfirmModal } from '../../../src/renderer/components/shell/FullAccessConfirmModal';
import { ProjectHeaderBar } from '../../../src/renderer/components/shell/Studio';

const noop = () => undefined;
const noopBool = () => true;
const noopAsync = async () => null;

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const SAMPLE_PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro_student',
};

describe('REQ-1: useStudio 프로젝트 단위 권한 일괄 동기화', () => {
  it('syncProjectChatsPermissionMode는 대상 프로젝트의 모든 세션 키만 일괄 갱신하고 타 프로젝트 키는 보존한다', () => {
    const otherView: ChatView = { ...emptyChatView('IDLE_PROMPT'), permissionMode: 'plan' };
    const prev: Readonly<Record<string, ChatView>> = {
      'proj-a:role-0': { ...emptyChatView('IDLE_PROMPT'), permissionMode: 'ask' },
      'proj-a:role-1': { ...emptyChatView('BUSY'), permissionMode: 'proactive' },
      'proj-b:role-0': otherView,
    };

    const next = syncProjectChatsPermissionMode(prev, 'proj-a', ['role-0', 'role-1', 'role-2'], 'full-access');

    expect(next['proj-a:role-0']?.permissionMode).toBe('full-access');
    expect(next['proj-a:role-0']?.state).toBe('IDLE_PROMPT');
    expect(next['proj-a:role-1']?.permissionMode).toBe('full-access');
    expect(next['proj-a:role-1']?.state).toBe('BUSY');
    expect(next['proj-a:role-2']?.permissionMode).toBe('full-access');
    expect(next['proj-b:role-0']).toBe(otherView);
    expect(next['proj-b:role-0']?.permissionMode).toBe('plan');
  });

  it('실행 중인 세션이 0개이거나 역할이 비어 있어도 안전하게 동기화한다', () => {
    const withRoles = syncProjectChatsPermissionMode({}, 'proj-empty', ['role-0', 'role-1'], 'accept-edits');
    expect(withRoles['proj-empty:role-0']?.permissionMode).toBe('accept-edits');
    expect(withRoles['proj-empty:role-1']?.permissionMode).toBe('accept-edits');

    const noRolesPrev: Readonly<Record<string, ChatView>> = {};
    const noRoles = syncProjectChatsPermissionMode(noRolesPrev, 'proj-empty', [], 'proactive');
    expect(noRoles).toBe(noRolesPrev);
  });

  it('useStudio.ts가 project:set-permission-mode IPC를 호출하고 기존 setPermissionMode를 위임한다', () => {
    const hook = readRenderer('data/useStudio.ts');
    expect(hook).toContain('setProjectPermissionMode(mode: ChatPermissionMode): Promise<boolean>;');
    expect(hook).toContain("ipc.invoke('project:set-permission-mode', { projectId: current.id, mode })");
    expect(hook).toContain('syncProjectChatsPermissionMode(');
    expect(hook).toContain('void setProjectPermissionMode(mode);');
    expect(hook).not.toContain("ipc.invoke('chat:set-permission-mode'");
  });
});

describe('REQ-2: Studio 최상단 헤더 프로젝트 권한 단일 드롭다운 & FullAccessConfirmModal', () => {
  it('ProjectHeaderBar는 프로젝트 권한 단일 <select>와 5종(full-access 포함) 옵션을 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        viewLabel: '오피스',
        effectiveProjectPermissionMode: 'accept-edits',
        defaultPermissionMode: 'proactive',
        hasFullAccess: false,
        awayActive: false,
        onSelectMode: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );

    expect(html).toContain('class="v18-project-header"');
    expect(html).toContain('id="project-permission-mode"');
    expect(html).toContain('프로젝트 권한');
    expect(html).toContain('AI-Stro');
    expect(html).toContain('오피스');
    expect(SESSION_PERMISSION_MODE_OPTIONS).toHaveLength(5);
    for (const opt of SESSION_PERMISSION_MODE_OPTIONS) {
      expect(html).toContain(`value="${opt.id}"`);
      expect(html).toContain(opt.label);
    }
    expect(html).toContain('value="full-access"');
    expect(html).toContain('전체 권한 (위험)');
    expect(html).not.toContain('v17-fa-badge');
    expect(html).not.toContain('안전 심사로 내리기');
  });

  it('프로젝트 저장값이 없으면 전역 기본값을 resolveSessionPermissionMode로 표시한다', () => {
    expect(resolveSessionPermissionMode(null, null, 'ask')).toEqual({ mode: 'ask', source: 'global' });
    expect(resolveSessionPermissionMode(null, 'plan', 'ask')).toEqual({ mode: 'plan', source: 'project' });
    expect(resolveSessionPermissionMode(null, 'full-access', 'proactive')).toEqual({ mode: 'full-access', source: 'project' });

    const html = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        effectiveProjectPermissionMode: null,
        defaultPermissionMode: 'ask',
        hasFullAccess: false,
        awayActive: false,
        onSelectMode: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );
    expect(html).toContain('title="전역 기본 권한 적용 중"');
    expect(html).toMatch(/<option[^>]*value="ask"[^>]*selected=""/);
  });

  it('hasFullAccess일 때 자리비움 OFF/ON 모두 전체 권한 배지(DEC-497)를 유지하며 [안전 심사로 내리기] 버튼을 제공한다', () => {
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
    expect(awayOffHtml).toContain('v17-fa-badge--danger');
    expect(awayOffHtml).toContain('⚠ 전체 권한');
    expect(awayOffHtml).not.toContain('자리비움 중 · AI 안전 심사로 보호 중');
    expect(awayOffHtml).toContain('안전 심사로 내리기');
    expect(awayOffHtml).toContain('v18-proj-perm-select--danger');

    const awayOnHtml = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: 'AI-Stro',
        viewLabel: '작업 트리',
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
  });

  it('FullAccessConfirmModal 문구가 프로젝트 모든 AI 세션(Head + 전 부서) 일괄 적용과 자리비움 중 전체 권한 유지(DEC-497)를 명시한다', () => {
    const html = renderToStaticMarkup(
      createElement(FullAccessConfirmModal, {
        targetLabel: 'AI-Stro',
        onConfirm: noop,
        onCancel: noop,
      }),
    );
    expect(html).toContain('이 프로젝트의 모든 AI 세션(Head + 전 부서)');
    expect(html).toContain('일괄 적용');
    expect(html).toContain('자리비움 중에도 전체 권한이 유지되며, E-STOP 긴급정지와 지시서 발행 전 사전 설명 원칙만 유지됩니다');
    expect(html).not.toContain('AI 안전 심사로 자동 전환');
    expect(html).toContain('안전 심사로 내리기');
  });

  it('Studio.tsx가 최상단 헤더에 ProjectHeaderBar를 배치하고 full-access 모달 확정 및 proactive 복귀를 프로젝트 단일 액션으로 연결한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain('<ProjectHeaderBar');
    expect(studio).toContain('resolveSessionPermissionMode(null, effectiveProjectPermissionMode, defaultPermissionMode)');
    expect(studio).toContain("onSelectMode={(mode) => void data.setProjectPermissionMode(mode)}");
    expect(studio).toContain("onDowngradeToProactive={() => void data.setProjectPermissionMode('proactive')}");
    expect(studio).toContain("void data.setProjectPermissionMode('full-access')");
    expect(studio).not.toContain('v17-fa-top-strip');
  });
});

describe('REQ-3: SessionStage 개별 세션 권한 드롭다운 제거', () => {
  it('SessionStage SSR 출력에 개별 세션 권한 <select>와 중복 배지가 없다(onPermissionMode 생략 호환 포함)', () => {
    const html = renderToStaticMarkup(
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
        projectPermissionMode: 'full-access',
        awayActive: false,
        onSend: noopBool,
        onStart: noop,
        onInterrupt: noop,
        onClose: noop,
        onNewChat: noop,
        onSwitchSurface: noop,
        onDecide: noop,
        onLoadMore: noop,
        onModelSwitch: noopAsync,
        onOpenMedia: noop,
      }),
    );

    const topbarEnd = html.indexOf('<div class="stream">');
    const topbarHtml = topbarEnd > 0 ? html.slice(0, topbarEnd) : html;
    expect(topbarHtml).toContain('class="chat-controls"');
    expect(topbarHtml).not.toContain('<select');
    expect(html).not.toContain('id="perm-role-0"');
    expect(html).not.toContain('권한 모드');
    expect(html).not.toContain('전체 권한 (위험)');
    expect(html).not.toContain('permission-kept');
    expect(html).not.toContain('v17-fa-badge');
  });

  it('SessionStage.tsx 소스에 개별 세션 권한 <select> 및 onPermissionMode 직접 호출이 없다', () => {
    const stage = readRenderer('components/session/SessionStage.tsx');
    expect(stage).not.toContain('<select');
    expect(stage).not.toContain('id={`perm-');
    expect(stage).not.toContain('props.onPermissionMode(');
    expect(stage).not.toContain('props.onRequestFullAccess');
  });
});

describe('REQ-4: DEC-33 정적 검사 (HEX 0건 · TSX style= 0건)', () => {
  it('v17-ui.css에 HEX 리터럴이 0건이고 프로젝트 헤더 클래스가 tokens.css 변수를 사용한다', () => {
    const css = stripComments(readRenderer('styles/v17-ui.css'));
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.v18-project-header');
    expect(css).toContain('.v18-proj-perm-select');
    expect(css).toContain('.v18-fa-downgrade-btn');
    expect(css).toContain('var(--bg-card)');
    expect(css).toContain('var(--sem-danger)');
  });

  it('수정한 TSX 파일에 JSX 인라인 style=가 주석 포함 0건이다', () => {
    const files = [
      'components/shell/Studio.tsx',
      'components/shell/FullAccessConfirmModal.tsx',
      'components/session/SessionStage.tsx',
    ];
    for (const file of files) {
      expect(readRenderer(file), file).not.toContain('style=');
    }
  });
});
