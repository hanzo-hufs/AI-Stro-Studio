/**
 * TASK-203(DEC-272): 좌측 OrgSidebar · 우측 Inspector 40px 아이콘 스트립 접기/펼치기.
 * - 접힘 상태 localStorage 보존 순수 함수 · Ctrl+B / Ctrl+Shift+B 단축키 판별(입력창·모달·IME 제외).
 * - 접힌 좌측 스트립: 펼치기 ›, 오피스/작업 트리 아이콘, 부서 이니셜+상태 점, 통합 컨펌함 배지, 자리비움/E-STOP.
 * - 접힌 우측 스트립: 펼치기 ‹, 배정/승인 대기 숫자 배지, 메모/계약서 아이콘.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import type { SessionState } from '../../../contracts/hub-events';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { DEMO_PROJECTS } from '../../../src/renderer/data/demo';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import {
  INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY,
  PANEL_STRIP_WIDTH_PX,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  loadPanelCollapsed,
  matchPanelShortcut,
  parsePanelCollapsed,
  savePanelCollapsed,
  serializePanelCollapsed,
} from '../../../src/renderer/logic/panel-collapse';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const PROJECT = DEMO_PROJECTS[0]!;

function sessions(): StudioSession[] {
  return PROJECT.roles.map((role, i) => ({ key: `role-${i}`, title: `${role.dept} · ${role.cli}`, role, sessionId: `s-${i}` }));
}

describe('TASK-203 REQ-1 패널 접힘 상태 순수 로직', () => {
  it('저장값 해석: "1"·"true"만 접힘, 그 외·null·손상은 펼침', () => {
    expect(parsePanelCollapsed('1')).toBe(true);
    expect(parsePanelCollapsed('true')).toBe(true);
    expect(parsePanelCollapsed(' TRUE ')).toBe(true);
    expect(parsePanelCollapsed('0')).toBe(false);
    expect(parsePanelCollapsed('')).toBe(false);
    expect(parsePanelCollapsed(null)).toBe(false);
    expect(parsePanelCollapsed(undefined)).toBe(false);
    expect(serializePanelCollapsed(true)).toBe('1');
    expect(serializePanelCollapsed(false)).toBe('0');
  });

  it('loadPanelCollapsed·savePanelCollapsed: 저장소 라운드트립과 예외 안전', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    expect(loadPanelCollapsed(storage, SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(false);
    savePanelCollapsed(storage, SIDEBAR_COLLAPSED_STORAGE_KEY, true);
    expect(data.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('1');
    expect(loadPanelCollapsed(storage, SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(true);
    savePanelCollapsed(storage, SIDEBAR_COLLAPSED_STORAGE_KEY, false);
    expect(loadPanelCollapsed(storage, SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(false);
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadPanelCollapsed(throwing, SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(false);
    expect(() => savePanelCollapsed(throwing, SIDEBAR_COLLAPSED_STORAGE_KEY, true)).not.toThrow();
  });

  it('저장 키는 좌우가 분리돼 있고 스트립 폭 상수는 40px이다', () => {
    expect(SIDEBAR_COLLAPSED_STORAGE_KEY).not.toBe(INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY);
    expect(PANEL_STRIP_WIDTH_PX).toBe(40);
  });

  it('matchPanelShortcut: Ctrl+B=sidebar, Ctrl+Shift+B=inspector, 입력창·모달·IME·Alt/Meta 조합은 무시', () => {
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true })).toBe('sidebar');
    expect(matchPanelShortcut({ key: 'B', ctrlKey: true })).toBe('sidebar');
    expect(matchPanelShortcut({ key: 'B', ctrlKey: true, shiftKey: true })).toBe('inspector');
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true, shiftKey: true })).toBe('inspector');
    // 입력창에서 글자 쓰는 중에는 가로채지 않는다.
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true }, { targetInInput: true })).toBeNull();
    expect(matchPanelShortcut({ key: 'B', ctrlKey: true, shiftKey: true }, { targetInInput: true })).toBeNull();
    // 모달·IME·수식키 조합.
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true }, { modalOpen: true })).toBeNull();
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true, isComposing: true })).toBeNull();
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true, keyCode: 229 })).toBeNull();
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true, altKey: true })).toBeNull();
    expect(matchPanelShortcut({ key: 'b', ctrlKey: true, metaKey: true })).toBeNull();
    // Ctrl 없는 b·다른 키는 무시.
    expect(matchPanelShortcut({ key: 'b' })).toBeNull();
    expect(matchPanelShortcut({ key: 'x', ctrlKey: true })).toBeNull();
    expect(matchPanelShortcut({ key: 'l', ctrlKey: true })).toBeNull();
  });

  it('Studio는 두 접힘 상태를 localStorage에 보존하고 단축키를 등록한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('matchPanelShortcut');
    expect(studio).toContain('loadPanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY)');
    expect(studio).toContain('loadPanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY)');
    expect(studio).toContain('savePanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed)');
    expect(studio).toContain('savePanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY, inspectorCollapsed)');
    expect(studio).toContain('isEditableElement(event.target), modalOpen: shortcutHelpOpen || anyModalOpen');
    expect(studio).toContain('sidebarCollapsed ? \' sidebar-collapsed\' : \'\'');
    expect(studio).toContain('collapsed={sidebarCollapsed}');
    expect(studio).toContain('collapsed={inspectorCollapsed}');
  });
});

describe('TASK-203 REQ-1 좌측 OrgSidebar 40px 아이콘 스트립', () => {
  const renderSidebar = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(OrgSidebar, {
    project: PROJECT, sessions: sessions(), states: { 'role-0': 'BUSY', 'role-1': 'IDLE_PROMPT' } as Record<string, SessionState | undefined>, quota: null,
    settings: DEFAULT_GLOBAL_SETTINGS, activeKey: 'role-1', view: 'session', pendingCount: 3, previewCount: 0, estop: false, dryRun: true,
    onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop, ...over,
  }));

  it('펼침 상태: 좌측 접기 버튼(‹)이 있고 접힌 스트립은 없다', () => {
    const html = renderSidebar();
    expect(html).toContain('ws-collapse-btn');
    expect(html).toContain('aria-label="사이드바 접기"');
    expect(html).not.toContain('org-sidebar is-collapsed');
    expect(html).not.toContain('org-strip');
  });

  it('접힘 상태: 40px 스트립 — 펼치기 › · 오피스/작업 트리 · 부서 이니셜 6종+상태 점 · 컨펌함 배지 · 자리비움/E-STOP', () => {
    // 6-AI 모두 들어 있는 세션으로 이니셜 Ge·Cl·Cx·Cp·Ds·Gk를 확인한다.
    const allAis: StudioSession[] = (['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'] as const).map((cli, i) => ({
      key: `role-${i}`, title: `부서${i} · ${cli}`, sessionId: `s-${i}`,
      role: { rank: i === 0 ? 'Head' : 'Body', dept: `부서${i}`, cli, model: 'm', effort: 'medium' },
    }));
    const html = renderSidebar({ collapsed: true, sessions: allAis });
    expect(html).toContain('org-sidebar is-collapsed');
    expect(html).toContain('class="org-strip"');
    expect(html).toContain('org-strip-expand');
    expect(html).toContain('aria-label="사이드바 펼치기"');
    expect(html).toContain('>›</button>');
    expect(html).toContain('aria-label="오피스 뷰"');
    expect(html).toContain('aria-label="작업 트리"');
    // 부서 이니셜 6-AI: Ge·Cl·Cx·Cp·Ds·Gk + 상태 점(클릭 시 해당 부서 전환).
    for (const initial of ['Ge', 'Cl', 'Cx', 'Cp', 'Ds', 'Gk']) expect(html).toContain(`<span class="org-strip-initial mono">${initial}</span>`);
    expect((html.match(/org-strip-session/g) ?? []).length).toBe(6);
    expect(html).toContain('status-dot dot-idle');
    expect(html).toContain('org-strip-approvals');
    expect(html).toContain('aria-label="통합 컨펌함 3건"');
    expect(html).toContain('org-strip-badge mono">3<');
    expect(html).toContain('aria-label="자리비움 모드 OFF"');
    expect(html).toContain('org-strip-estop');
    expect(html).toContain('aria-label="긴급 정지"');
    // 접힌 상태에서는 펼친 본문 목록(오피스 라벨 긴 문구·AI 잔여 한도 행)이 렌더되지 않는다.
    expect(html).not.toContain('AI 잔여 한도');
    expect(html).not.toContain('🏢 오피스 뷰 (Live)');
    // 상태 점 색: 작업 중 세션은 dot-work.
    const busy = renderSidebar({ collapsed: true });
    expect(busy).toContain('status-dot dot-work');
    expect(busy).toContain('org-strip-session active');
  });

  it('접힘 상태에서 E-STOP·자리비움·컨펌함·부서 버튼이 각 콜백을 부른다(소스 배선 확인)', () => {
    const html = renderSidebar({ collapsed: true, estop: true });
    expect(html).toContain('org-strip-estop on');
    expect(html).toContain('aria-label="긴급 정지 해제"');
    const sidebar = src('components/shell/OrgSidebar.tsx');
    expect(sidebar).toContain('onClick={() => props.onSession(s.key)}');
    expect(sidebar).toContain('onClick={() => props.onView(\'office\')}');
    expect(sidebar).toContain('onClick={() => props.onView(\'worktree\')}');
    expect(sidebar).toContain('onClick={props.onApprovals}');
    expect(sidebar).toContain('onClick={() => props.onEstop(!estop)}');
    expect(sidebar).toContain('onClick={toggleCollapsed}');
  });

  it('접힘 상태는 collapsed prop으로 제어되고, 생략 시 localStorage 초기값을 쓴다', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    expect(sidebar).toContain('const collapsed = props.collapsed ?? selfCollapsed;');
    expect(sidebar).toContain('loadPanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY)');
    // 펼침 상태에서도 접기 버튼이 토글 핸들러를 부른다(소스 확인).
    const html = renderSidebar();
    expect(html).toContain('ws-collapse-btn');
    expect(src('components/shell/OrgSidebar.tsx')).toContain('onClick={toggleCollapsed}');
  });
});

describe('TASK-203 REQ-1 우측 Inspector 40px 아이콘 스트립', () => {
  const renderInspector = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Inspector, {
    session: null, queue: [], queueCap: 0, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(),
    dispatch: { issued: [], roles: [], plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' }, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' }, allowAutoHighCost: false, quota: null, onConfirm: async () => ({ ok: true, error: null }), onDismiss: noop },
    onApprovals: noop, onPreview: noop, ...over,
  }));

  it('펼침 상태: 우측 접기 버튼(›)이 있고 접힌 스트립은 없다', () => {
    const html = renderInspector();
    expect(html).toContain('insp-collapse-btn');
    expect(html).toContain('aria-label="인스펙터 접기"');
    expect(html).not.toContain('inspector is-collapsed');
    expect(html).not.toContain('class="insp-strip"');
  });

  it('접힘 상태: 40px 스트립 — 펼치기 ‹ · 배정/승인 대기 숫자 배지 · 메모/계약서 아이콘', () => {
    const html = renderInspector({ collapsed: true, gates: [{ gateId: 'g1' }, { gateId: 'g2' }] as never[] });
    expect(html).toContain('inspector is-collapsed');
    expect(html).toContain('class="insp-strip"');
    expect(html).toContain('insp-strip-expand');
    expect(html).toContain('aria-label="인스펙터 펼치기"');
    expect(html).toContain('>‹</button>');
    expect(html).toContain('aria-label="배정·승인 대기 2건"');
    expect(html).toContain('insp-strip-badge mono">2<');
    expect(html).toContain('aria-label="아이디어 메모 0건"');
    expect(html).toContain('aria-label="계약서 감시 경고 0건"');
    // 접힘 상태에서는 펼친 본문 섹션이 렌더되지 않는다.
    expect(html).not.toContain('inspector-section-dispatch');
    expect(html).not.toContain('아이디어 메모 (0)');
  });

  it('접힘 상태에서 메모·계약서 아이콘은 인스펙터를 펼치고, 제어 prop이면 부모 토글을 부른다', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('const panelCollapsed = collapsedProp ?? selfCollapsed;');
    expect(inspector).toContain('onClick={expandPanel}');
    expect(inspector).toContain('loadPanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY)');
    expect(inspector).toContain('if (collapsedProp !== undefined) onToggleCollapsed?.();');
    expect(inspector).toContain('onClick={onApprovals}');
    expect(inspector).toContain('onClick={toggleCollapsed}');
  });
});

describe('TASK-203 REQ-1 CSS·DEC-33', () => {
  it('layout.css에 40px 스트립 규칙이 있고 HEX 0건, 수정 TSX에 인라인 style= 0건', () => {
    const css = stripComments(src('styles/layout.css'));
    expect(css).not.toMatch(HEX);
    for (const sel of ['.studio-shell.sidebar-collapsed', '.inset-canvas.inspector-collapsed', '.org-strip', '.insp-strip', '.org-strip-btn', '.insp-strip-btn', '.ws-collapse-btn', '.insp-collapse-btn']) {
      expect(css).toContain(sel);
    }
    expect(css).toMatch(/\.studio-shell\.sidebar-collapsed\s*\{[^}]*40px/);
    expect(css).toMatch(/\.inset-canvas\.inspector-collapsed\s*\{[^}]*40px/);
    expect(css).toMatch(/\.org-strip,\s*\.insp-strip\s*\{[^}]*width:\s*40px;/);
    for (const file of ['components/shell/OrgSidebar.tsx', 'components/shell/Inspector.tsx', 'components/shell/Studio.tsx', 'logic/panel-collapse.ts']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
  });
});
