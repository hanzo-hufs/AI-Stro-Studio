/**
 * TASK-611: 태블릿 좌측 사이드바 PC `OrgSidebar` 1:1 개편 + 원격 실배선 회귀 가드.
 * node 환경(DOM 없음)이라 정적 마크업 + 소스 가드로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RoleFailoverStatePayload } from '../../contracts/ipc-channels';
import type { MobileOfficeDesk } from '../../src/renderer/components/mobile/MobileOfficeView';
import type { QuotaSnapshots } from '../../src/renderer/logic/quota';
import {
  TabletShell,
  TABLET_DOCK_DEFAULT_WIDTH,
  TABLET_DOCK_MIN_WIDTH,
  TABLET_DOCK_MAX_WIDTH,
  clampTabletDockWidth,
  type TabletShellProps,
} from '../../src/renderer/tablet/TabletShell';

const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const entrySrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/tablet-entry.tsx'), 'utf8');
const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');

const head: MobileOfficeDesk = { id: 'p:head', name: '지휘실', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null };
const body: MobileOfficeDesk = { id: 'p:body-1', name: '개발', role: 'Body', department: '개발', cli: 'claude', cliLabel: 'Claude', status: 'running', taskId: null };

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [head, body], projectId: 'proj-1', initialView: 'office',
  projectMeta: { name: 'AI_Stro', orgPreset: 'B', kitVersion: 'v1.0', hasGit: true },
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

const offline = { installed: false, loggedIn: false, source: 'unavailable', detectedPlan: null, rawPlanLabel: null, detectedAt: null, fiveHour: null, weekly: null };
const rawQuota = {
  claude: { cli: 'claude', installed: true, loggedIn: true, source: 'cli-live', detectedPlan: 'pro', rawPlanLabel: 'Pro', detectedAt: '2026-01-01T00:00:00Z',
    fiveHour: { windowLabel: '5h', remainingPct: 75, usedPct: 25, resetsAt: null }, weekly: null },
  codex: { cli: 'codex', ...offline }, agy: { cli: 'agy', ...offline }, copilot: { cli: 'copilot', ...offline },
} as unknown as QuotaSnapshots;

const acting = {
  projectId: 'proj-1', scope: 'head', roleKey: 'role-0', status: 'acting', originalCli: 'agy', originalModel: null,
  actingCli: 'claude', actingModel: null, actingProviderSessionKey: null, hotSwapped: true, reason: null,
  originalResetsAt: null, startedAt: null, updatedAt: '2026-01-01T00:00:00Z',
} as unknown as RoleFailoverStatePayload;

describe('REQ-1: 프로젝트 헤더 · 3단 프레임', () => {
  it('상단 헤더에 프로젝트명 · 프리셋 · git 태그 · 접기 버튼이 있다', () => {
    const html = render();
    expect(html).toContain('AI_Stro');
    expect(html).toContain('프리셋 B · v1.0');
    expect(html).toContain('>git<');
    expect(html).toMatch(/aria-label="사이드바 접기"[^>]*>‹</);
  });
  it('meta가 없으면 선택 프로젝트 이름, 그것도 없으면 AI-Stro', () => {
    expect(render({ projectMeta: undefined, projects: [{ id: 'proj-1', name: '선택됨', initials: 'SE' } as never] })).toContain('선택됨');
    expect(render({ projectMeta: undefined })).toContain('AI-Stro</span>');
  });
  it('헤더 · 스크롤 · 하단 독 순서로 배치된다', () => {
    const html = render();
    const a = html.indexOf('tablet-ws-head"');
    const b = html.indexOf('tablet-nav-scroll');
    const c = html.indexOf('tablet-conductor-dock');
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });
  it('초기 접힘이면 40px 아이콘 스트립을 그린다', () => {
    const html = render({ initialSidebarCollapsed: true });
    expect(html).toContain('data-sidebar-collapsed="true"');
    expect(html).toContain('aria-label="사이드바 펼치기"');
    expect(html).toContain('tablet-strip-expand');
    expect(html).toContain('tablet-strip-estop');
    expect(html).not.toContain('tablet-ws-head');
    expect(html).not.toContain('tablet-conductor-dock');
  });
});

describe('REQ-1: 중앙 스크롤 영역', () => {
  const html = render();
  it('🏢 2D 오피스 + N명 일함 알약, 🌳 작업 트리', () => {
    expect(html).toContain('🏢 2D 오피스');
    expect(html).toContain('1명 일함');
    expect(html).toContain('🌳 작업 트리');
    expect(html).not.toContain('>관제 뷰</span>');
  });
  it('지휘실 (Head) · 수동 권한대행 전환 · 세션 줄 약칭', () => {
    expect(html).not.toContain('수동 권한대행 전환');
    const withTakeover = render({ onTakeover: vi.fn() });
    expect(withTakeover).toContain('지휘실 (Head)');
    expect(withTakeover).toContain('수동 권한대행 전환');
    expect(withTakeover).toContain('>Cx<');
    expect(withTakeover).toContain('>Cl<');
  });
  it('대행 중이면 배지 + 원래 AI로 복귀, 전환 버튼은 숨긴다', () => {
    const acted = render({ headFailover: acting, onTakeover: vi.fn(), onReturnOriginalRole: vi.fn() });
    expect(acted).toContain('대행 중: ');
    expect(acted).toContain('원래 AI로 복귀');
    expect(acted).not.toContain('수동 권한대행 전환');
  });
  it('실무 부서 (Body) 라벨 옆에 부서 수가 있다', () => {
    expect(html).toMatch(/실무 부서 \(Body\)<\/span><span class="tablet-nav-count">1<\/span>/);
  });
  it('운영 · 관리에 SVG 아이콘과 숫자 알약 3종이 있다', () => {
    const ops = html.slice(html.indexOf('aria-label="운영 관리"'), html.indexOf('tablet-conductor-dock'));
    expect(html).toContain('운영 · 관리');
    expect(ops.match(/<svg/g)?.length).toBe(3);
    expect(ops).toMatch(/통합 컨펌함<\/span><span class="tablet-pill" data-tone="muted">0</);
    expect(ops).toMatch(/라이브러리<\/span><span class="tablet-pill" data-tone="muted">0</);
    expect(ops).toContain('설정');
  });
});

describe('REQ-1: 하단 고정 독', () => {
  it('AI 잔여 한도는 기본 접힘이고 N-AI · 경과 · 새로고침이 있다', () => {
    const html = render({ rawQuota });
    expect(html).toContain('<span aria-hidden="true">▸</span> AI 잔여 한도');
    expect(html).toMatch(/\d+-AI · /);
    expect(html).toContain('aria-label="AI 한도 새로고침"');
    expect(html).not.toContain('tablet-balance-rows');
  });
  it('펼치면 6-AI 막대 영역을 보여 준다', () => {
    const html = render({ rawQuota, initialQuotaCollapsed: false });
    expect(html).toContain('<span aria-hidden="true">▾</span> AI 잔여 한도');
    expect(html).toContain('tablet-balance-rows');
    expect(html).toMatch(/pct-\d+/);
  });
  it('새로고침은 한도 조회 중이거나 연결이 없으면 잠긴다', () => {
    expect(render({ onRefreshQuota: vi.fn() })).toMatch(/aria-label="AI 한도 새로고침"[^>]*>↻/);
    expect(render({ onRefreshQuota: vi.fn(), quotaProbing: true })).toMatch(/disabled=""[^>]*aria-label="AI 한도 새로고침"|aria-label="AI 한도 새로고침"[^>]*disabled=""/);
  });
  it('자리비움 모드 스위치 OFF/ON', () => {
    const off = render({ onAwayMode: vi.fn() });
    expect(off).toContain('🌙 자리비움 모드');
    expect(off).toContain('화면보호기 자동 감지 켜짐');
    expect(off).toMatch(/role="switch" aria-checked="false" aria-label="자리비움 모드"/);
    expect(off).toContain('>OFF<');
    const on = render({ onAwayMode: vi.fn(), awayMode: { active: true, source: 'manual', expiresAt: null, autoOnScreenLock: true, autoOnLidClose: true, updatedAt: '' } });
    expect(on).toContain('🌙 자리비움 중');
    expect(on).toContain('직접 끌 때까지 유지');
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain('>ON<');
    expect(on).toContain('자리비움 종료 타이머');
  });
  it('E-STOP은 사이드바 하단 전체 너비 버튼이고 상단 바 중복은 없다', () => {
    const html = render();
    expect(html).toContain('tablet-estop-full');
    expect(html).toContain('■ 긴급 정지 (E-STOP)');
    expect(html).not.toContain('🛑 E-STOP');
    expect(html.slice(0, html.indexOf('tablet-layout'))).not.toContain('E-STOP');
    expect(render({ estopActive: true })).toContain('■ 긴급 정지 해제 (E-STOP)');
  });
});

describe('REQ-2: tablet-entry 원격 실배선 소스 가드', () => {
  it.each([
    'away:changed', 'settings:global-read', 'settings:global-update', 'role:failover-state', 'role:failover-trigger',
    'role:failover-return', 'role:failover-changed', 'chain:estop\', { active }', 'quota:probe',
  ])('%s', (token) => {
    expect(entrySrc).toContain(token);
  });
  it('probedAt · projectMeta를 셸에 전달한다', () => {
    expect(entrySrc).toContain('probedAt={probedAt}');
    expect(entrySrc).toContain('projectMeta={');
    expect(entrySrc).toContain("setProbedAt(payload.updatedAt)");
  });
});

describe('DEC-33 가드', () => {
  it('TabletShell.tsx에 인라인 style= 이 없다', () => {
    expect(shellSrc).not.toMatch(/\bstyle=\{/);
    expect(shellSrc).not.toMatch(/\bstyle="/);
  });
  it('v21-tablet.css에 하드코딩 HEX 색이 없다', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
  it('접힘 시 사이드바 열 너비를 44px로 줄이고 세션 관제 기본 너비를 248px 변수로 둔다', () => {
    expect(css).toMatch(/data-sidebar-collapsed="true"\] \.tablet-layout \{ grid-template-columns: 62px 44px minmax\(0, 1fr\) var\(--tablet-dock-width, 248px\); \}/);
    expect(css).toContain('grid-template-columns: 62px 244px minmax(0, 1fr) var(--tablet-dock-width, 248px);');
    expect(css).toContain('.tablet-dock-resizer');
  });
});

describe('세션 관제 유동 크기 조절 및 타이트 기본폭', () => {
  it('기본 너비는 248px이고 최소·최대 및 뷰포트 비율 내로 안전하게 클램프한다', () => {
    expect(TABLET_DOCK_DEFAULT_WIDTH).toBe(248);
    expect(clampTabletDockWidth(100)).toBe(TABLET_DOCK_MIN_WIDTH);
    expect(clampTabletDockWidth(900)).toBe(TABLET_DOCK_MAX_WIDTH);
    expect(clampTabletDockWidth(500, 800)).toBe(416);
    expect(clampTabletDockWidth(Number.NaN)).toBe(TABLET_DOCK_DEFAULT_WIDTH);
  });

  it('세션 관제 패널 좌측에 role="separator" 드래그 리사이저가 렌더된다', () => {
    const html = render();
    expect(html).toContain('class="tablet-dock-resizer"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain(`aria-valuenow="${TABLET_DOCK_DEFAULT_WIDTH}"`);
  });
});
