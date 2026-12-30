/**
 * TASK-604: 태블릿 채팅방 룰 동기화 회귀 TDD (맨 아래 안정화 · ↓ 맨 아래로 · 스크롤 보존 · 플러그인/자동 턴 접힘).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');
const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨', connectionDetail: '연결 경로 · LAN',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-1', initialView: 'chat',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
const withMessages = (msgs: unknown[]) =>
  render({ messages: { 'p:head': msgs } as unknown as TabletShellProps['messages'] });

describe('REQ-2: 플러그인 컨텍스트 숨김 · 자동 턴 접힘', () => {
  it('사용자 메시지의 플러그인 목록 블록이 숨겨지고 본문만 남는다', () => {
    const html = withMessages([{ id: 'u1', role: 'user', text: '[활성 AI-Stro 플러그인 목록 시작]\n- ecc\n[활성 AI-Stro 플러그인 목록 끝]\n안녕하세요 본문' }]);
    expect(html).toContain('안녕하세요 본문');
    expect(html).not.toContain('플러그인 목록 시작');
    expect(html).not.toContain('- ecc');
  });
  it('handover 턴은 기본 접힘 details로 렌더된다(open 속성 없음)', () => {
    const html = withMessages([{ id: 'u2', role: 'user', origin: 'handover', text: '# 인계 브리핑\n내용1\n내용2' }]);
    expect(html).toMatch(/<details class="tablet-folded-app-turn" data-origin="handover">/);
    expect(html).not.toMatch(/tablet-folded-app-turn"[^>]*\sopen/);
  });
  it('일반 사용자 메시지는 접히지 않는다', () => {
    const html = withMessages([{ id: 'u3', role: 'user', text: '그냥 질문' }]);
    expect(html).toContain('tablet-chat-user-bubble');
    expect(html).not.toContain('<details class="tablet-folded-app-turn"');
  });
});

describe('REQ-1: 스크롤 룰 정적 검증', () => {
  it('공용 자동 고정 컨트롤러로 바닥 추적(TASK-642: 상향 조작 즉시 해제 · 16px 재개)', () => {
    expect(shellSrc).toContain('createChatFollowController(setAutoScroll)');
    expect(shellSrc).toContain('follow.scrolled(event.currentTarget)');
  });
  it('↓ 맨 아래로 버튼', () => {
    expect(shellSrc).toContain('tablet-chat-jump-bottom');
    expect(shellSrc).toContain('aria-label="대화 맨 아래로 이동"');
    expect(shellSrc).toContain('↓ 맨 아래로');
  });
  it('이전 대화 더 보기 스크롤 보정', () => {
    expect(shellSrc).toMatch(/snap\.top \+ \(el\.scrollHeight - snap\.height\)/);
  });
  it('진입·전환 2프레임 안정화는 컨트롤러 resume에 맡긴다', () => {
    expect(shellSrc).toContain('follow.resume(chatLogRef.current)');
  });
});

describe('REQ-3: DEC-33 정적 가드', () => {
  it('TabletShell 인라인 style= 0건', () => {
    expect(shellSrc).not.toMatch(/\sstyle=\{?["{]/);
  });
  it('신규 CSS 블록 HEX 0건', () => {
    const block = css.slice(css.indexOf('PC 채팅방 룰 동기화 (TASK-604)'));
    expect(block).toContain('.tablet-folded-app-turn');
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
