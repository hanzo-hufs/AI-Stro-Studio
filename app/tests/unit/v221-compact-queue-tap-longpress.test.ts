/**
 * TASK-608 회귀 TDD: 예약 메시지 간략 표기 + 탭 1회 지금 보내기 + 롱프레스 팝업 메뉴 (모바일·태블릿 공용)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteQueuedChatItem } from '../../contracts/ipc-channels';
import {
  MobileQueuedMessageList,
  QUEUE_LONG_PRESS_MOVE_PX,
  QUEUE_LONG_PRESS_MS,
  formatCompactQueuedText,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf8');
const sheetSrc = read('src/renderer/components/mobile/MobileDeptChatSheet.tsx');
const tabletSrc = read('src/renderer/tablet/TabletShell.tsx');
const mobileCss = read('src/renderer/styles/v20-remote-mobile.css');
const tabletCss = read('src/renderer/styles/v21-tablet.css');

const ITEMS: readonly RemoteQueuedChatItem[] = [
  { id: 'q-1', text: '다음 단계로\n단위 테스트를   실행해 주세요', createdAt: '2026-12-26T03:01:00.000Z' },
  { id: 'q-2', text: '빌드 결과 요약', createdAt: '2026-12-26T03:02:00.000Z' },
];
const noop = () => undefined;
const render = (props: Partial<Parameters<typeof MobileQueuedMessageList>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(MobileQueuedMessageList, { items: ITEMS, onSendNow: noop, onEdit: noop, onRemove: noop, ...props }),
  );

describe('REQ-1 formatCompactQueuedText · 상수', () => {
  it('공백·줄바꿈을 한 칸으로 정리한다', () => {
    expect(formatCompactQueuedText('가\n나   다')).toBe('가 나 다');
  });
  it('길면 …로 축약한다', () => {
    expect(formatCompactQueuedText('a'.repeat(100), 10)).toBe(`${'a'.repeat(10)}…`);
    expect(formatCompactQueuedText('a'.repeat(60))).toBe('a'.repeat(60));
  });
  it('롱프레스 상수가 지시값이다', () => {
    expect(QUEUE_LONG_PRESS_MS).toBe(450);
    expect(QUEUE_LONG_PRESS_MOVE_PX).toBe(10);
  });
});

describe('REQ-1 간략 목록 · 팝업', () => {
  it('기본 목록은 문구만 표시하고 인라인 버튼이 없다', () => {
    const html = render();
    expect(html).toContain('⏱ 예약됨 (2)');
    expect(html).toContain('다음 단계로 단위 테스트를 실행해 주세요');
    expect(html).toContain('mobile-queue-chip');
    for (const label of ['지금 보내기', '수정', '예약 취소']) expect(html).not.toContain(`>${label}<`);
    expect(html).not.toContain('role="dialog"');
  });
  it('팝업 상태에서 4개 버튼이 렌더된다', () => {
    const html = render({ initialMenuItemId: 'q-1' });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="예약 메시지 메뉴"');
    for (const label of ['지금 보내기', '수정', '예약 취소', '닫기']) expect(html).toContain(`>${label}<`);
  });
  it('편집 상태에서 입력칸과 저장/취소가 렌더된다', () => {
    const html = render({ initialMenuItemId: 'q-2', initialEditing: true });
    expect(html).toContain('aria-label="예약 메시지 수정"');
    expect(html).toContain('>저장<');
    expect(html).toContain('>취소<');
    expect(html).toContain('빌드 결과 요약');
  });
  it('readOnly면 팝업이 없고 항목이 잠긴다', () => {
    const html = render({ readOnly: true, initialMenuItemId: 'q-1' });
    expect(html).not.toContain('role="dialog"');
    expect(html).toMatch(/class="mobile-queue-chip"[^>]*disabled/);
  });
  it('0건이면 렌더하지 않는다', () => {
    expect(render({ items: [] })).toBe('');
  });
});

describe('REQ-2 TabletShell 공용 목록', () => {
  const props: TabletShellProps = {
    theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '연결됨',
    desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'running', taskId: null }],
    projectId: 'proj-1', initialView: 'chat',
    queuedMessages: { 'p:head': ITEMS },
    onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
    onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
  };
  it('태블릿에서도 간략 예약 목록이 렌더된다', () => {
    const html = renderToStaticMarkup(createElement(TabletShell, props));
    expect(html).toContain('⏱ 예약됨 (2)');
    expect(html).toContain('mobile-queue-chip');
    expect(html).not.toContain('tablet-queue-item');
  });
  it('중복 인라인 렌더 제거 및 공용 컴포넌트 사용', () => {
    expect(tabletSrc).toContain('<MobileQueuedMessageList');
    expect(tabletSrc).not.toContain('tablet-queue-list');
    expect(tabletSrc).not.toContain('setEditText');
  });
});

describe('REQ-3 소스 가드 · DEC-33', () => {
  it('단일 클릭·롱프레스·우클릭 모두 팝업 메뉴를 열고 즉시 오발송하지 않는다', () => {
    for (const token of ['onPointerDown', 'onPointerMove', 'onPointerCancel', 'onContextMenu', 'longPressFiredRef', 'preventDefault']) {
      expect(sheetSrc).toContain(token);
    }
    expect(sheetSrc).toMatch(/longPressFiredRef\.current\) \{\s*longPressFiredRef\.current = false;\s*return;\s*\}\s*openMenu\(item\.id\);/);
  });
  it('인라인 style= 0건, CSS HEX 0건, 두 CSS에 공용 클래스·높이 제한(모바일 1.5개/태블릿 2개)·반투명 세로 메뉴가 존재한다', () => {
    for (const src of [sheetSrc, tabletSrc]) expect(src).not.toMatch(/\bstyle\s*=\s*\{/);
    for (const css of [mobileCss, tabletCss]) {
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      for (const cls of [
        '.mobile-queue-items',
        '.mobile-queue-chip',
        '.mobile-queue-dialog-backdrop',
        '.mobile-queue-dialog ',
        '.mobile-queue-menu-actions',
        '.mobile-queue-btn',
      ]) {
        expect(css).toContain(cls);
      }
      expect(css).toContain('max-width: 248px');
      expect(css).toContain('color-mix(in srgb, var(--bg-shell) 28%, transparent)');
      expect(css).toContain('-webkit-touch-callout: none');
    }
    expect(mobileCss).toContain('max-height: 66px');
    expect(tabletCss).toContain('max-height: 86px');
  });
});
