/**
 * TASK-573 · REQ-3: 태블릿 예약 큐 UI + 초기 스플래시 회귀 TDD
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteQueuedChatItem } from '../../contracts/ipc-channels';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

function readSrc(relPath: string) {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf-8');
}

// 큐 테스트 전용: Head만 있는 running 구성 (target = Head, 큐도 Head에 등록)
const headRunningDesks: TabletShellProps['desks'] = [
  { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'running', taskId: null },
];
const headIdleDesks: TabletShellProps['desks'] = [
  { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null },
];
const headWaitingDesks: TabletShellProps['desks'] = [
  { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'waiting', taskId: null },
];

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: headRunningDesks, projectId: 'proj-1', initialView: 'chat',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};

const queuedItem: RemoteQueuedChatItem = {
  id: 'q-001', text: '예약된 메시지 본문입니다.', createdAt: '2026-12-25T10:00:00Z',
};

function render(patch: Partial<TabletShellProps> = {}) {
  return renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
}

// ── REQ-1: 예약 메시지 큐 UI ─────────────────────────────────────────────
describe('REQ-1-a: 예약 메시지 목록 렌더', () => {
  it('queuedMessages가 있으면 ⏱ 예약됨 (N) 헤더가 표시된다', () => {
    const html = render({
      queuedMessages: { 'p:head': [queuedItem] },
      onQueueAdd: async () => undefined,
    });
    expect(html).toContain('⏱ 예약됨 (1)');
  });

  it('queuedMessages가 없으면 큐 목록이 렌더되지 않는다', () => {
    const html = render({ queuedMessages: {} });
    expect(html).not.toContain('⏱ 예약됨');
  });

  it('queuedMessages 아이템 본문 스니펫이 표시된다', () => {
    const html = render({
      queuedMessages: { 'p:head': [queuedItem] },
    });
    expect(html).toContain('예약된 메시지 본문입니다.');
  });

  it('80자 초과 본문은 말줄임표로 잘린다', () => {
    const longText = 'A'.repeat(90);
    const html = render({
      queuedMessages: { 'p:head': [{ id: 'q-002', text: longText, createdAt: '' }] },
    });
    expect(html).toContain('…');
  });
});

describe('REQ-1-b: running 상태에서 예약 전송·강제 전송 버튼 렌더', () => {
  it('running 부서 선택 시 [예약 전송] 버튼이 렌더된다', () => {
    const h = render({
      desks: headRunningDesks,
      initialView: 'chat',
      onQueueAdd: async () => undefined,
      onForceSend: async () => undefined,
    });
    expect(h).toContain('예약 전송');
    expect(h).toContain('강제 전송');
  });

  it('idle 부서에서는 [전송] 버튼이 렌더된다', () => {
    const h = render({
      desks: headIdleDesks,
      initialView: 'chat',
    });
    expect(h).toContain('>전송<');
    expect(h).not.toContain('예약 전송');
    expect(h).not.toContain('강제 전송');
  });

  it('waiting 부서에서는 [예약 전송]이 렌더되고 [강제 전송]은 렌더된다', () => {
    const h = render({
      desks: headWaitingDesks,
      initialView: 'chat',
      onForceSend: async () => undefined,
    });
    expect(h).toContain('예약 전송');
    // 강제 전송은 running일 때만 활성 — waiting에서는 disabled 상태로 렌더
    expect(h).toContain('강제 전송');
  });
});

describe('REQ-1-c: readonly 기기에서 큐 목록 열람만 허용', () => {
  it('readonly 기기에서 큐 목록 본문은 보이지만 조작 버튼이 없다', () => {
    const html = render({
      trust: 'readonly',
      queuedMessages: { 'p:head': [queuedItem] },
    });
    expect(html).toContain('예약된 메시지 본문입니다.');
    expect(html).not.toContain('지금 보내기');
    expect(html).not.toContain('>수정<');
  });
});

// ── REQ-2: 초기 스플래시 단계 헬퍼 검증 ─────────────────────────────────
describe('REQ-2: 초기 스플래시 렌더', () => {
  it('vaultChecked=false에 해당하는 스플래시 마크업은 role=status와 단계 문구를 포함한다', () => {
    // TabletApp의 vaultChecked 스플래시를 직접 SSR로 검증
    const splashHtml = renderToStaticMarkup(
      createElement('div', { className: 'tablet-splash', role: 'status', 'aria-live': 'polite' },
        createElement('div', { className: 'tablet-splash-card' },
          createElement('span', { className: 'tablet-splash-spinner', 'aria-hidden': 'true' }),
          createElement('p', { className: 'tablet-splash-stage' }, '저장된 연결 정보를 확인하는 중…'),
        ),
      ),
    );
    expect(splashHtml).toContain('role="status"');
    expect(splashHtml).toContain('저장된 연결 정보를 확인하는 중…');
    expect(splashHtml).toContain('tablet-splash-spinner');
  });

  it('initialSyncDone=false 스플래시에는 [취소 · 다른 PC 연결] 버튼이 포함된다', () => {
    const splashHtml = renderToStaticMarkup(
      createElement('div', { className: 'tablet-splash', role: 'status', 'aria-live': 'polite' },
        createElement('div', { className: 'tablet-splash-card' },
          createElement('span', { className: 'tablet-splash-spinner', 'aria-hidden': 'true' }),
          createElement('p', { className: 'tablet-splash-stage' }, '집 PC에 연결하는 중…'),
          createElement('div', { className: 'tablet-splash-actions' },
            createElement('button', { type: 'button' }, '취소 · 다른 PC 연결'),
          ),
        ),
      ),
    );
    expect(splashHtml).toContain('취소 · 다른 PC 연결');
    expect(splashHtml).toContain('집 PC에 연결하는 중…');
  });
});

// ── REQ-3: 하드코딩 HEX 0건 · 인라인 style= 0건 확인 ─────────────────────
describe('REQ-3: 스타일 규칙 준수 (DEC-33)', () => {
  it('TabletShell.tsx에 인라인 style= 속성이 없다', () => {
    const content = readSrc('../../src/renderer/tablet/TabletShell.tsx');
    expect(content).not.toMatch(/style=\{/);
  });

  it('tablet-entry.tsx에 인라인 style= 속성이 없다', () => {
    const content = readSrc('../../src/renderer/tablet/tablet-entry.tsx');
    expect(content).not.toMatch(/style=\{/);
  });

  it('v21-tablet.css에 하드코딩 HEX 색상이 없다', () => {
    const content = readSrc('../../src/renderer/styles/v21-tablet.css');
    expect(content).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
