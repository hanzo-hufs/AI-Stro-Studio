/**
 * TASK-607: 태블릿 아이디어 메모 PC 동일 개편 · 에뮬레이터 상단 바 이동 · 로그아웃 설정 하단 이동 회귀 가드.
 * node 환경(DOM 없음)이라 정적 마크업 + 소스 가드로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-1', initialView: 'office',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

describe('REQ-1: 아이디어 메모 PC 동일 개편', () => {
  const html = render({ initialDock: 'inspector' });
  it('제목·입력칸·추가 버튼·빈 목록 안내가 렌더된다', () => {
    expect(html).toContain('아이디어 메모 (0)');
    expect(html).toContain('aria-label="새 아이디어 메모"');
    expect(html).toContain('떠오른 아이디어를 적어 두세요 (Shift+Enter 줄바꿈)');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>추가<\/button>/);
    expect(html).toContain('저장한 아이디어 메모가 없습니다.');
  });
  it('idea-memo.ts 순수 함수를 재사용하고 IME 조합 중 Enter를 막는다', () => {
    for (const fn of ['addIdeaMemo', 'editIdeaMemo', 'toggleIdeaMemo', 'deleteIdeaMemo', 'markIdeaMemoSent', 'updateProjectMemos']) {
      expect(shellSrc).toContain(fn);
    }
    expect(shellSrc).toContain('isComposing');
    expect(shellSrc).toContain('!e.shiftKey');
    expect(shellSrc).toContain('props.onChat(memoHead.id, text)');
    expect(shellSrc).toContain('aria-label="아이디어 메모 수정"');
    expect(shellSrc).toContain('전달됨');
  });
});

describe('REQ-2: 에뮬레이터 상단 바 이동 · 중앙 집중', () => {
  it('상단 바에 에뮬레이터·세션 관제 버튼이 있고 평상시 우측 패널 탭은 숨겨진다', () => {
    const html = render();
    expect(html).toMatch(/<header class="tablet-top">[\s\S]*📱 에뮬레이터[\s\S]*<\/header>/);
    expect(html).toMatch(/<header class="tablet-top">[\s\S]*세션 관제[\s\S]*<\/header>/);
    expect(html).not.toContain('우측 패널');
    expect(html).toContain('aria-pressed="false">📱 에뮬레이터');
    expect(html).not.toContain('aria-label="패널 탭"');
    expect(html).not.toContain('>프리뷰<');
  });
  it('집중 모드면 중앙에 에뮬레이터, 우측에 💬 채팅 2탭', () => {
    const html = render({ initialEmulatorFocus: true, emulatorRunning: true, emulatorMode: 'scrcpy', emulatorFrameUrl: 'data:image/png;base64,AAAA' });
    expect(html).toContain('data-view="emulator-focus"');
    expect(html).toContain('data-emulator-focus="true"');
    expect(html).toContain('aria-label="에뮬레이터 닫기"');
    expect(html).toContain('📱 Android 에뮬레이터');
    expect(html).toContain('aria-pressed="true">📱 에뮬레이터');
    expect(html).toContain('data-dock="chat"');
    expect(html).toContain('▶ 스트림 시작');
    expect(html).toContain('aria-label="에뮬레이터 조작"');
    const nav = html.slice(html.indexOf('aria-label="패널 탭"'), html.indexOf('tablet-dock-content'));
    expect(nav).not.toContain('>프리뷰<');
    const order = ['💬 채팅', '세션 관제'].map((t) => nav.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('initialDock=emulator 호환: 집중 모드로 열린다', () => {
    expect(render({ initialDock: 'emulator' })).toContain('data-view="emulator-focus"');
  });
  it('기본 화면에는 에뮬레이터 스테이지가 없다', () => {
    expect(render()).not.toContain('emulator-focus');
  });
});

describe('REQ-3: 로그아웃을 설정 맨 아래로', () => {
  it('인스펙터에는 연결/로그아웃 블록이 없다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).not.toContain('tablet-inspector-connection');
    expect(html).not.toContain('로그아웃 · 다른 PC 연결');
  });
  it('설정 화면 맨 아래 전용 카드에만 로그아웃이 있고 pcSettingsSlot 뒤에 온다', () => {
    const html = render({ initialView: 'settings', pcSettingsSlot: createElement('div', null, 'PC슬롯') });
    expect(html).toContain('aria-label="계정 및 연결 해제"');
    expect(html.split('로그아웃 · 다른 PC 연결').length - 1).toBe(1);
    expect(html.indexOf('PC슬롯')).toBeLessThan(html.indexOf('tablet-settings-logout'));
    expect(html.indexOf('tablet-settings-logout')).toBeLessThan(html.indexOf('로그아웃 · 다른 PC 연결'));
    expect(html).toContain('집 PC 연결을 다시 시도하거나, 저장된 연결 정보를 지우고 다른 PC로 다시 로그인합니다.');
    expect(html).toContain('>다시 연결<');
  });
});

describe('REQ-4: DEC-33', () => {
  it('인라인 style·하드코딩 HEX 0건', () => {
    expect(shellSrc).not.toMatch(/\sstyle=\{/);
    const added = css.slice(css.indexOf('TASK-607'));
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(added).toContain('.tablet-stage[data-view="emulator-focus"]');
    expect(added).toContain('.tablet-settings-logout');
  });
});
