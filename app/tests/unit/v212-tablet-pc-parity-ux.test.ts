import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge } from '../../contracts/ipc-channels';
import { loadDeskChat } from '../../src/renderer/mobile/mobile-entry';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

function ipcWith(handler: (channel: string, request: Record<string, unknown>) => unknown) {
  const invoke = vi.fn(async (channel: string, request: Record<string, unknown>) => handler(channel, request));
  return { ipc: { invoke } as unknown as AiStroIpcBridge, invoke };
}

const baseDesks: TabletShellProps['desks'] = [
  { id: 'p:head', name: '지휘실', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'running', taskId: 'TASK-001' },
  { id: 'p:body-1', name: 'UI팀', role: 'Body', department: 'UI', cli: 'claude', cliLabel: 'Claude', status: 'idle', taskId: null },
];

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: baseDesks,
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};

function render(patch: Partial<TabletShellProps> = {}) {
  return renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
}

describe('REQ-1: 대화 기록 UX (roleKey 매핑·페이지네이션)', () => {
  it('loadDeskChat이 messages·hasMore·oldestId 구조체를 반환한다', async () => {
    const items = [
      { id: 'i0', kind: 'user', at: '2024-01-01T10:00:00Z', text: '안녕' },
      { id: 'i1', kind: 'assistant', markdown: '반갑습니다' },
    ];
    const { ipc } = ipcWith(() => ({ items, hasMore: false }));
    const result = await loadDeskChat(ipc, 'p', 'role-0');
    expect(result).not.toBeNull();
    expect(result).toHaveProperty('messages');
    expect(result).toHaveProperty('hasMore');
    expect(result).toHaveProperty('oldestId');
    expect(result?.messages.map((m) => m.text)).toEqual(['안녕', '반갑습니다']);
    expect(result?.hasMore).toBe(false);
    expect(result?.oldestId).toBe('i0');
  });

  it('다음 페이지가 있으면 hasMore·oldestId가 올바르게 설정된다', async () => {
    const { ipc } = ipcWith((_ch, { beforeItemId }) => beforeItemId === null
      ? { items: [{ id: 'old', kind: 'user', text: '이전' }], hasMore: true }
      : { items: [{ id: 'older', kind: 'user', text: '더 이전' }], hasMore: false });
    const result = await loadDeskChat(ipc, 'p', 'role-0');
    expect(result?.hasMore).toBe(false);
    expect(result?.messages.length).toBe(2);
  });

  it('조회 오류는 여전히 null을 반환한다', async () => {
    const { ipc } = ipcWith(() => { throw new Error('offline'); });
    await expect(loadDeskChat(ipc, 'p', 'role-0')).resolves.toBeNull();
  });

  it('hasMoreMessages가 있으면 "이전 대화 더 보기" 버튼을 표시한다', () => {
    const html = render({
      initialView: 'chat',
      hasMoreMessages: { 'p:head': true },
      messages: { 'p:head': [{ id: 'm1', role: 'user', text: '안녕' }] },
    });
    expect(html).toContain('이전 대화 더 보기');
    expect(html).toContain('tablet-load-more');
  });

  it('hasMoreMessages가 없거나 false면 버튼을 숨긴다', () => {
    const html = render({ initialView: 'chat', messages: { 'p:head': [{ id: 'm1', role: 'user', text: '안녕' }] } });
    expect(html).not.toContain('이전 대화 더 보기');
  });

  it('채팅 메시지에 발신자 레이블(tablet-ai-label)을 표시한다', () => {
    const html = render({
      initialView: 'chat',
      messages: {
        'p:head': [
          { id: 'u1', role: 'user', text: '질문' },
          { id: 'a1', role: 'assistant', text: '답변' },
        ],
      },
    });
    expect(html).toContain('tablet-ai-label');
    expect(html).toContain('>나<');
  });

  it('타임스탬프가 있으면 tablet-ts 클래스로 표시한다', () => {
    const html = render({
      initialView: 'chat',
      messages: { 'p:head': [{ id: 'u1', role: 'user', text: '안녕', ts: '2024-01-01T10:00:00Z' }] },
    });
    expect(html).toContain('tablet-ts');
  });
});

describe('REQ-2: OfficeView 통합 어댑터', () => {
  it('부서 선택 시 inspector dock과 PixelBot 프로필을 표시한다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('tablet-inspector-profile');
    expect(html).toContain('viewBox="0 0 16 16"');
    expect(html).toContain('지휘실');
  });

  it('작업 ID가 있으면 tablet-task-id로 표시한다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('tablet-task-id');
    expect(html).toContain('TASK-001');
  });

  it('데스크가 없으면 inspector에 안내 문구를 표시한다', () => {
    const html = render({ desks: [], initialDock: 'inspector' });
    expect(html).toContain('부서를 선택하면 세부 정보가 표시됩니다.');
    expect(html).not.toContain('tablet-inspector-profile');
  });

  it('running 상태 데스크는 작업 중 배지를 표시한다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('작업 중');
  });

  it('exhausted 상태 데스크는 방전 배지를 표시한다', () => {
    const desks: TabletShellProps['desks'] = [
      { ...baseDesks[0]!, status: 'exhausted' },
    ];
    const html = render({ desks, initialDock: 'inspector' });
    expect(html).toContain('방전');
  });
});

describe('REQ-3: 사이드바 카테고리 · 도킹 패널', () => {
  it('사이드바에 4개 카테고리 헤딩이 모두 표시된다', () => {
    const html = render();
    expect(html).toContain('관제 뷰');
    expect(html).toContain('지휘실 (Head)');
    expect(html).toContain('실무 부서 (Body)');
    expect(html).toContain('AI 잔여 한도');
  });

  it('Head와 Body 데스크를 각 카테고리로 분리한다', () => {
    const html = render();
    const headPos = html.indexOf('지휘실 (Head)');
    const bodyPos = html.indexOf('실무 부서 (Body)');
    const quotaPos = html.indexOf('AI 잔여 한도');
    expect(headPos).toBeGreaterThan(-1);
    expect(bodyPos).toBeGreaterThan(headPos);
    expect(quotaPos).toBeGreaterThan(bodyPos);
  });

  it('데스크가 없으면 Head·Body 카테고리는 렌더하지 않는다', () => {
    const html = render({ desks: [] });
    expect(html).not.toContain('지휘실 (Head)');
    expect(html).not.toContain('실무 부서 (Body)');
    expect(html).toContain('관제 뷰');
  });

  it('기본 도크가 inspector다', () => {
    const html = render();
    expect(html).toContain('data-dock="inspector"');
  });

  it('initialDock으로 도크를 지정할 수 있다', () => {
    expect(render({ initialDock: 'preview' })).toContain('data-view="library"');
    expect(render({ initialDock: 'emulator' })).toContain('data-view="emulator-focus"');
  });

  it('도킹 탭 버튼에 세션 관제만 있고(프리뷰는 📚 라이브러리로 이동) 에뮬레이터는 상단 바로 이동했다', () => {
    const html = render();
    expect(html).toContain('>세션 관제<');
    expect(html).not.toContain('>프리뷰<');
    expect(html).toContain('라이브러리');
    expect(html).not.toContain('>에뮬레이터<');
    expect(html).toContain('📱 에뮬레이터');
  });

  it('inspector에는 연결 상태·로그아웃 중복 블록이 없다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).not.toContain('tablet-inspector-connection');
    expect(html).not.toContain('로그아웃 · 다른 PC 연결');
  });

  it('inspector에 채팅창 열기·응답 중단·승인함 열기 버튼이 있다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('>채팅창 열기<');
    expect(html).toContain('>응답 중단<');
    expect(html).toContain('>승인함 열기<');
  });
});

describe('REQ-4 DEC-33 정적 검사 · 배선 확인', () => {
  const read = (file: string) => readFileSync(new URL(`../../src/renderer/${file}`, import.meta.url), 'utf8');

  it('TabletShell.tsx와 tablet-entry.tsx에 인라인 style=이 없다', () => {
    for (const path of ['tablet/TabletShell.tsx', 'tablet/tablet-entry.tsx']) {
      expect(read(path), path).not.toMatch(/\bstyle\s*=/);
    }
  });

  it('v21-tablet.css에 HEX 색상이 없다', () => {
    expect(read('styles/v21-tablet.css')).not.toMatch(/#[\da-f]{3,8}\b/i);
  });

  it('useDeskSessions가 hasMoreByKey와 loadMore를 노출한다', () => {
    const src = read('mobile/mobile-entry.tsx');
    expect(src).toContain('hasMoreByKey');
    expect(src).toContain('loadMore');
    expect(src).toContain("'chat:history'");
  });

  it('tablet-entry가 rawQuota·hasMoreMessages·onLoadMoreMessages를 배선한다', () => {
    const src = read('tablet/tablet-entry.tsx');
    expect(src).toContain('rawQuota');
    expect(src).toContain('hasMoreMessages');
    expect(src).toContain('onLoadMoreMessages');
  });

  it('TabletShellProps에 hasMoreMessages와 onLoadMoreMessages가 선언되어 있다', () => {
    const src = read('tablet/TabletShell.tsx');
    expect(src).toContain('hasMoreMessages');
    expect(src).toContain('onLoadMoreMessages');
    expect(src).toContain('rawQuota');
  });
});
