/**
 * TASK-596: 태블릿 마크다운 표 스타일 · 6-AI 잔여 한도 · Q-413 용어 통일 · 설정 화면 회귀 TDD.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';
import { collectQuotaList } from '../../src/renderer/tablet/tablet-entry';

const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');
const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const queueSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/mobile/MobileDeptChatSheet.tsx'), 'utf8');

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨', connectionDetail: '연결 경로 · LAN',
  desks: [
    { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null },
    { id: 'p:body-1', name: 'Body', role: 'Body', department: '실무', cli: 'claude', cliLabel: 'Claude', status: 'running', taskId: null },
  ],
  projectId: 'proj-1',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

describe('REQ-1: 마크다운 표 스타일', () => {
  it('채팅·프리뷰 .md 표가 스크롤 가능한 block 테이블로 정의된다', () => {
    expect(css).toMatch(/\.tablet-chat-ai-body \.md table[\s\S]*?display: block[\s\S]*?overflow-x: auto/);
    expect(css).toContain('.tablet-preview-md .md table');
    expect(css).toMatch(/\.md th, \.tablet-chat-ai-body \.md td/);
    expect(css).toMatch(/white-space: normal; overflow-wrap: anywhere/);
  });
  it('신규 마크다운 블록에 하드코딩 HEX가 없다', () => {
    const block = css.slice(css.indexOf('마크다운 정본 스타일'));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('REQ-2: 6-AI 잔여 한도', () => {
  const snap = (cli: string) => ({ cli, installed: true }) as never;
  it('collectQuotaList가 snapshots 4종 + deepseek + grok을 병합한다', () => {
    const list = collectQuotaList({
      snapshots: { claude: snap('claude'), codex: snap('codex'), gemini: snap('gemini'), copilot: snap('copilot') },
      deepseek: snap('deepseek'), grok: snap('grok'),
    });
    expect(list.map((q) => q.cli)).toEqual(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);
  });
  it('선택 필드가 없으면 4종만 반환한다', () => {
    expect(collectQuotaList({ snapshots: { claude: snap('claude') } })).toHaveLength(1);
  });
  it('사이드바가 잘리지 않도록 레이아웃 CSS가 지정된다', () => {
    expect(css).toMatch(/\.tablet-layout \{[^}]*grid-template-rows: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.tablet-sidebar \{ min-height: 0; overflow-y: auto/);
    expect(css).toMatch(/\.tablet-sidebar footer \{[^}]*flex-shrink: 0/);
  });
});

describe('REQ-3: Q-413 용어 통일', () => {
  it('사이드바·인스펙터 용어가 통일된다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('지휘실 (Head)');
    expect(html).toContain('실무 부서 (Body)');
    expect(html).toContain('>채팅창 열기<');
    expect(html).toContain('>승인함 열기<');
    expect(html).not.toContain('승인함 보기');
  });
  it('구 용어가 소스에서 제거되었다', () => {
    expect(shellSrc).not.toMatch(/모델 적용|이미지 전송<|'이미지 전송'/);
    expect(`${shellSrc}\n${queueSrc}`).toContain('예약 취소');
  });
  it('응답 중에는 예약 전송, 대기 중에는 전송', () => {
    expect(render({ initialView: 'chat' })).toContain('>전송<');
    const running = render({ initialView: 'chat', desks: [{ ...baseProps.desks![0]!, status: 'running' }] });
    expect(running).toContain('예약 전송');
    expect(running).not.toContain('이미지 전송');
  });
});

describe('REQ-4: 설정 화면', () => {
  it('운영 · 관리 네비게이션에 설정이 있다', () => {
    expect(render()).toContain('운영 · 관리');
    expect(render()).toContain('>설정<');
  });
  it('설정 화면에 클라이언트 설정 항목이 렌더된다', () => {
    const html = render({ initialView: 'settings' });
    for (const text of ['Nocturne 다크', 'Paper 라이트', '새 메시지 자동 스크롤', '다시 연결', '로그아웃 · 다른 PC 연결', 'v2.6.1', '집 PC 연결됨', 'standard']) {
      expect(html).toContain(text);
    }
  });
  it('pcSettingsSlot이 있으면 렌더하고 없으면 생략한다', () => {
    const withSlot = render({ initialView: 'settings', pcSettingsSlot: createElement('div', { id: 'pc-slot' }, 'PC 설정') });
    expect(withSlot).toContain('id="pc-slot"');
    expect(render({ initialView: 'settings' })).not.toContain('tablet-settings-pc');
  });
});
