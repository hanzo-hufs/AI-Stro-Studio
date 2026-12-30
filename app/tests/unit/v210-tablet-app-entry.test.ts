import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';
import { TabletApp } from '../../src/renderer/tablet/tablet-entry';

const sessionId = 'project:head';
const props: TabletShellProps = {
  theme: 'nocturne', trust: 'readonly', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [{ id: sessionId, name: '지휘실', role: 'Head', department: '지휘실', cli: 'codex',
    cliLabel: 'Codex', status: 'running', taskId: null }],
  approvals: [{ sessionId, approvalId: 'one', title: '승인 확인', detail: '대기', kind: '일반', createdAt: '' }],
  onTheme: vi.fn(), onProject: vi.fn(), onChat: vi.fn(async () => undefined),
  onInterrupt: vi.fn(async () => undefined), onApproval: vi.fn(), onEstop: vi.fn(),
  onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};

function render(patch: Partial<TabletShellProps> = {}) {
  return renderToStaticMarkup(createElement(TabletShell, { ...props, ...patch }));
}

describe('태블릿 진입점', () => {
  it('Nocturne 오피스에 16×16 PixelBot과 E-STOP 및 한도 안내를 표시한다', () => {
    const html = render({ initialQuotaCollapsed: false });
    expect(html).toContain('theme-nocturne');
    expect(html).toContain('data-view="office"');
    expect(html).toContain('viewBox="0 0 16 16"');
    expect(html).toContain('E-STOP');
    expect(html).toContain('한도 정보 없음');
  });

  it('Paper 채팅은 열람 전용 등급에서 입력을 잠근다', () => {
    const html = render({ theme: 'paper', initialView: 'chat' });
    expect(html).toContain('theme-paper');
    expect(html).toContain('data-view="chat"');
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  it('컨펌함은 신뢰 등급과 민감도를 적용한다', () => {
    expect(render({ initialView: 'confirm', trust: 'trusted' })).toContain('바로 승인');
    expect(render({ initialView: 'confirm', trust: 'standard' })).toContain('6자리 OTP');
    expect(render({ initialView: 'confirm', trust: 'readonly' })).toContain('열람 전용');
  });

  it('작업 트리에 호스트 작업을 표시한다', () => {
    const html = render({ initialView: 'tree', queue: [
      { ai: 'codex', taskId: 'TASK-123', title: '빌드 배정', status: '대기', recommendedModel: null, position: 1 },
    ] });
    expect(html).toContain('data-view="tree"');
    expect(html).toContain('빌드 배정');
  });

  it('미연결 화면에서 QR 페어링을 제공하고 연결 구성은 기존 모바일 원격 브리지를 사용한다', () => {
    const html = renderToStaticMarkup(createElement(TabletApp));
    expect(html).toContain('QR');
    const entry = readFileSync(new URL('../../src/renderer/tablet/tablet-entry.tsx', import.meta.url), 'utf8');
    expect(entry).toMatch(/<RemoteConnectModal[^>]+hideLocalModeButton/);
    expect(entry).toMatch(/setConnection\(createMobileRemoteConnection\(credentials,/);
    for (const channel of ['project:list', 'chat:event', 'chat:approval-decide',
      'queue:list', 'chain:estop', 'preview:list', 'quota:probe']) expect(entry).toContain(`'${channel}'`);
    // 채팅 전송·중단은 모바일과 공용인 useDeskSessions가 맡는다.
    expect(entry).toContain('useDeskSessions(');
    const shared = readFileSync(new URL('../../src/renderer/mobile/mobile-entry.tsx', import.meta.url), 'utf8');
    for (const channel of ['chat:send', 'chat:interrupt']) expect(shared).toContain(`'${channel}'`);
  });

  it('태블릿 전용 CSS와 JSX가 PC 토큰 사용 규칙을 지키고 LAN/원격 CSP connect-src를 허용한다', () => {
    const read = (file: string) => readFileSync(new URL(`../../src/renderer/${file}`, import.meta.url), 'utf8');
    const tabletHtml = readFileSync(new URL('../../tablet/index.html', import.meta.url), 'utf8');
    const desktopHtml = readFileSync(new URL('../../src/renderer/index.html', import.meta.url), 'utf8');
    expect(tabletHtml).toContain("connect-src 'self' https: wss: http: ws:");
    expect(desktopHtml).toContain("connect-src 'self' https: wss: http: ws:");
    expect(read('styles/v21-tablet.css')).not.toMatch(/#[\da-f]{3,8}\b/i);
    for (const path of ['tablet/TabletShell.tsx', 'tablet/tablet-entry.tsx']) {
      expect(read(path)).not.toMatch(/\bstyle\s*=/);
    }
  });
});
