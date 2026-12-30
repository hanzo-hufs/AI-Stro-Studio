/**
 * TASK-609: 태블릿 좌측 `운영 관리`(📚 라이브러리 · ⚙ 설정) 개편 + PC 동일 세션 상태 표기 회귀 가드.
 * node 환경(DOM 없음)이라 정적 마크업 + 순수 함수 + 소스 가드로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MobileOfficeDesk } from '../../src/renderer/components/mobile/MobileOfficeView';
import {
  projectRawStatesByKey, projectSessionIdsByDesk,
} from '../../src/renderer/mobile/mobile-entry';
import {
  TabletShell, resolveTabletSessionBadge, type TabletShellProps,
} from '../../src/renderer/tablet/TabletShell';

const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const entrySrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/tablet-entry.tsx'), 'utf8');
const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');

const head: MobileOfficeDesk = { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null };
const body: MobileOfficeDesk = { id: 'p:body-1', name: 'Dev', role: 'Body', department: '개발', cli: 'claude', cliLabel: 'Claude', status: 'idle', taskId: null };

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [head, body], projectId: 'proj-1', initialView: 'office',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

describe('REQ-1: 좌측 운영 관리 목차', () => {
  const html = render();
  it('운영 관리가 실무 부서 (Body) 아래, AI 잔여 한도 위에 있다', () => {
    const body = html.indexOf('실무 부서 (Body)');
    const ops = html.indexOf('>운영 · 관리<');
    const quota = html.indexOf('aria-label="AI 잔여 한도"');
    expect(body).toBeGreaterThan(-1);
    expect(ops).toBeGreaterThan(body);
    expect(quota).toBeGreaterThan(ops);
  });
  it('통합 컨펌함·라이브러리·설정은 운영 관리 안에, 관제 뷰에는 2개만 있다', () => {
    const control = html.slice(html.indexOf('aria-label="관제 뷰"'), html.indexOf('지휘실 (Head)'));
    expect(control).toContain('🏢 2D 오피스');
    expect(control).toContain('🌳 작업 트리');
    expect(control).not.toContain('통합 컨펌함');
    expect(control).not.toContain('설정');
    expect(control).not.toContain('라이브러리');
    const ops = html.slice(html.indexOf('aria-label="운영 관리"'), html.indexOf('aria-label="AI 잔여 한도"'));
    expect(ops).toContain('통합 컨펌함');
    expect(ops).toContain('라이브러리');
    expect(ops).toContain('설정');
  });
  it('라이브러리 건수 배지를 표시한다', () => {
    const previews = [{ source: { type: 'file', path: 'a/x.md', kind: 'markdown', sizeBytes: 1, mime: null }, sourceTaskId: null, detectedAt: '' }] as unknown as TabletShellProps['previews'];
    const ops = render({ previews });
    expect(ops.slice(ops.indexOf('aria-label="운영 관리"'))).toMatch(/라이브러리<\/span><span class="tablet-pill" data-tone="muted">1<\/span>/);
  });
  it('중앙 라이브러리 화면이 서식 필터와 목록을 보여 준다', () => {
    const previews = [
      { source: { type: 'file', path: 'a/x.md', kind: 'markdown', sizeBytes: 1, mime: null }, sourceTaskId: null, detectedAt: '' },
      { source: { type: 'file', path: 'b/y.png', kind: 'image', sizeBytes: 1, mime: null }, sourceTaskId: null, detectedAt: '' },
    ] as unknown as TabletShellProps['previews'];
    const lib = render({ initialView: 'library', previews });
    expect(lib).toContain('data-view="library"');
    expect(lib).toContain('tablet-library-view');
    expect(lib).toContain('산출물 파일 서식 필터');
    expect(lib).toContain('x.md');
    expect(lib).toContain('y.png');
  });
  it('initialDock=preview 하위 호환: 라이브러리 화면으로 열린다', () => {
    expect(render({ initialDock: 'preview' })).toContain('data-view="library"');
  });
  it('세션 관제 패널: 평상시 중복 탭바를 숨기고, 집중 모드엔 💬 채팅 | 세션 관제 2탭만 렌더한다', () => {
    const navOf = (h: string) => {
      const start = h.indexOf('aria-label="패널 탭"');
      return start < 0 ? '' : h.slice(start, h.indexOf('tablet-dock-content'));
    };
    expect(navOf(html)).toBe('');
    expect(html).toContain('aria-label="세션 관제"');
    expect(html).not.toContain('우측 패널');
    const focus = navOf(render({ initialPreviewFocus: true, previewPayload: { kind: 'markdown', content: '# 본문' } }));
    expect(focus).toContain('💬 채팅');
    expect(focus).toContain('>세션 관제<');
    expect(focus).not.toContain('프리뷰');
    expect(focus.match(/<button/g)?.length).toBe(2);
  });
  it('소스: 닫기·이탈 시 chat 도크를 inspector로 복귀, 라이브러리 진입은 openPreviewEntry(…, library)', () => {
    expect(shellSrc).toContain("openPreviewEntry(entry, 'library')");
    expect(shellSrc).toMatch(/dock === 'chat' \? 'inspector'/);
    expect(shellSrc).toMatch(/current === 'chat' \? restored\.dock : current/);
  });
});

describe('REQ-2: PC 동일 세션 상태 배지', () => {
  const some = (state: Parameters<typeof resolveTabletSessionBadge>[1], sid: string | null = 's1') =>
    resolveTabletSessionBadge(head, state, sid);
  it('SessionState 7종 + 세션 시작 전 = 8종을 정확히 해석한다', () => {
    expect(resolveTabletSessionBadge(head, null, null)).toEqual({ label: '미시작', tone: 'idle' });
    expect(some('STARTING')).toEqual({ label: '시작 중', tone: 'idle' });
    expect(some('IDLE_PROMPT')).toEqual({ label: '입력 대기', tone: 'ready' });
    expect(some('BUSY')).toEqual({ label: '작업 중', tone: 'work' });
    expect(some('AWAITING_USER_TUI')).toEqual({ label: '사용자 응답 필요', tone: 'warn' });
    expect(some('PAUSED')).toEqual({ label: '일시 정지', tone: 'idle' });
    expect(some('SWITCHING_MODEL')).toEqual({ label: '모델 전환 중', tone: 'accent' });
    expect(some('EXITED')).toEqual({ label: '종료됨', tone: 'err' });
  });
  it('rawState 미전달(undefined)이면 desk.status로 폴백한다', () => {
    const at = (status: MobileOfficeDesk['status']) => resolveTabletSessionBadge({ ...head, status }, undefined, undefined);
    expect(at('running')).toEqual({ label: '작업 중', tone: 'work' });
    expect(at('waiting')).toEqual({ label: '사용자 응답 필요', tone: 'warn' });
    expect(at('error')).toEqual({ label: '종료됨', tone: 'err' });
    expect(at('exhausted')).toEqual({ label: '방전', tone: 'err' });
    expect(at('idle')).toEqual({ label: '입력 대기', tone: 'ready' });
  });
  it('사이드바·채팅 헤더·인스펙터에 상태 점과 배지를 렌더한다', () => {
    const props: Partial<TabletShellProps> = {
      sessionStates: { 'p:head': 'BUSY', 'p:body-1': null },
      sessionIds: { 'p:head': 's1', 'p:body-1': null },
      initialView: 'chat', initialDock: 'inspector',
    };
    const html = render(props);
    const sidebar = html.slice(html.indexOf('aria-label="Head 지휘실"'), html.indexOf('aria-label="운영 관리"'));
    expect(sidebar).toContain('data-tone="work"');
    expect(sidebar).toContain('작업 중');
    expect(sidebar).toContain('미시작');
    expect(sidebar).toContain('tablet-status-dot');
    expect(html).toMatch(/class="tablet-chat-status"[^>]*>.*tablet-status-dot.*작업 중/);
    const inspector = html.slice(html.indexOf('tablet-inspector-profile'));
    expect(inspector).toContain('tablet-status-dot');
    expect(inspector).toContain('작업 중');
  });
  it('2D 오피스에 실제 sessionStates·sessionIds를 전달한다(소스 가드)', () => {
    expect(shellSrc).toContain('props.sessionIds');
    expect(shellSrc).toContain('props.sessionStates');
    expect(shellSrc).toContain('sessionId: sessionIds?.[desk.id] ?? null');
    expect(entrySrc).toContain('sessionStates={sessionStates} sessionIds={sessionIds}');
  });
  it('동작 중인 부서 수를 관제 뷰 2D 오피스에 배지로 표시한다', () => {
    const html = render({ sessionStates: { 'p:head': 'BUSY', 'p:body-1': 'BUSY' }, sessionIds: { 'p:head': 's1', 'p:body-1': 's2' } });
    expect(html).toContain('2명 일함');
  });
});

describe('REQ-2: useDeskSessions 투영 헬퍼', () => {
  const project = {
    id: 'p',
    roles: [{ rank: 'Head' }, { rank: 'Body' }],
  } as unknown as Parameters<typeof projectRawStatesByKey>[0];
  it('원본 상태가 없는 부서는 null(세션 시작 전)로 투영한다', () => {
    const states = projectRawStatesByKey(project, { 'p:role-0': 'BUSY' });
    expect(Object.values(states)).toEqual(['BUSY', null]);
  });
  it('세션 링크를 deskId 기준으로 투영한다', () => {
    const ids = projectSessionIdsByDesk(project, { 'p:role-1': 'sess-b' });
    expect(Object.values(ids)).toEqual([null, 'sess-b']);
  });
  it('project가 없으면 빈 맵', () => {
    expect(projectRawStatesByKey(null, {})).toEqual({});
    expect(projectSessionIdsByDesk(undefined, {})).toEqual({});
  });
});

describe('REQ-3: DEC-33 정적 가드', () => {
  it('TabletShell.tsx 인라인 style 0건 · v21-tablet.css HEX 0건(신규 규칙)', () => {
    expect(shellSrc).not.toMatch(/\sstyle=/);
    const added = css.slice(css.indexOf('.tablet-badge[data-tone="work"]'), css.indexOf('/* 중앙 📚 라이브러리 */') + 400);
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
  it('상태 점 6톤과 라이브러리 스타일이 존재한다', () => {
    for (const tone of ['work', 'ready', 'warn', 'err', 'accent', 'idle']) {
      expect(css).toContain(`.tablet-status-dot[data-tone="${tone}"]`);
    }
    expect(css).toContain('.tablet-library-view');
  });
});
