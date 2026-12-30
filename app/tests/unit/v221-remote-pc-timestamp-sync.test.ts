/**
 * 모바일·태블릿 채팅 타임스탬프 PC 기준 시각 통일 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  calibratePcClockFromEventIso,
  formatPcChatTime,
  getPcClockSyncState,
  nowPcIso,
  resetPcClockForTest,
  updatePcClockSync,
} from '../../src/renderer/remote/pc-clock';
import { MobileDeptChatSheet } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { loadDeskChat, mergeMobileMessages } from '../../src/renderer/mobile/mobile-entry';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

afterEach(() => {
  resetPcClockForTest();
});

describe('pc-clock 동기화 및 PC 기준 HH:MM:SS 포맷', () => {
  it('PC 시각 오프셋과 PC 시간대(KST -540)를 반영해 송수신 타임스탬프를 24시간 HH:MM:SS로 통일한다', () => {
    const clientNow = Date.parse('2026-12-26T08:40:00.000Z');
    const pcNow = Date.parse('2026-12-26T08:48:40.000Z'); // PC가 8분 40초 앞선 상황
    updatePcClockSync({ serverTimeMs: pcNow, serverTzOffsetMin: -540, clientNowMs: clientNow });

    expect(getPcClockSyncState()).toEqual({ offsetMs: 520_000, tzOffsetMin: -540, synced: true });
    // 로컬 송신 메시지가 PC 시각 기준으로 찍힌다
    const stamped = nowPcIso(clientNow);
    expect(stamped).toBe('2026-12-26T08:48:40.000Z');
    // 모바일·태블릿 기기 시간대와 무관하게 PC 시간대(KST UTC+9) 17:48:40으로 표기된다
    expect(formatPcChatTime(stamped)).toBe('17:48:40');
    // UTC-5(미국 동부) PC 기준이면 03:48:40
    expect(formatPcChatTime(stamped, 300)).toBe('03:48:40');
  });

  it('이미 포맷된 HH:MM 또는 HH:MM:SS 문자열은 원문을 보존하고, 미동기화 시 실시간 이벤트 시각으로 폴백 보정한다', () => {
    expect(formatPcChatTime('14:20')).toBe('14:20');
    expect(formatPcChatTime('09:05:11')).toBe('09:05:11');
    expect(formatPcChatTime(undefined)).toBe('');

    const clientNow = Date.parse('2026-12-26T08:00:00.000Z');
    calibratePcClockFromEventIso('2026-12-26T08:02:30.000Z', clientNow);
    expect(getPcClockSyncState().synced).toBe(true);
    expect(nowPcIso(clientNow)).toBe('2026-12-26T08:02:30.000Z');
  });
});

describe('모바일·태블릿 SSR 채팅 타임스탬프 통일 렌더링', () => {
  it('MobileDeptChatSheet와 TabletShell 모두 ISO UTC 원문 대신 동일한 PC 기준 HH:MM:SS를 표시한다', () => {
    updatePcClockSync({ serverTimeMs: Date.parse('2026-12-26T08:48:40.000Z'), serverTzOffsetMin: -540 });
    const iso = '2026-12-26T08:48:40.123Z';

    const mobileHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: { id: 'p:head', name: '지휘실', department: '지휘실', status: 'idle' },
        messages: [
          { id: 'u1', role: 'user', text: '보낸 메시지', ts: iso },
          { id: 'a1', role: 'assistant', text: '받은 응답', ts: iso },
        ],
        onClose: vi.fn(),
      }),
    );
    expect(mobileHtml).toContain('>17:48:40</time>');
    expect(mobileHtml).not.toContain(`>${iso}</time>`);

    const tabletProps: TabletShellProps = {
      theme: 'nocturne',
      trust: 'standard',
      connected: true,
      connectionLabel: '집 PC 온라인',
      initialView: 'chat',
      desks: [{ id: 'p:head', name: '지휘실', department: '지휘실', role: 'Head', status: 'idle' }],
      messages: {
        'p:head': [
          { id: 'u1', role: 'user', text: '보낸 메시지', ts: iso },
          { id: 'a1', role: 'assistant', text: '받은 응답', ts: iso },
        ],
      },
      onTheme: vi.fn(),
      onProject: vi.fn(),
      onChat: async () => undefined,
      onInterrupt: async () => undefined,
      onApproval: vi.fn(),
      onEstop: vi.fn(),
      onPreview: vi.fn(),
      onEmulator: vi.fn(),
      onDisconnect: vi.fn(),
    };
    const tabletHtml = renderToStaticMarkup(createElement(TabletShell, tabletProps));
    expect(tabletHtml).toContain('class="tablet-ts">17:48:40</span>');
    expect(tabletHtml).not.toContain('오후');
  });

  it('원격 호스트 서버와 브리지가 PC 시각·시간대 헤더와 pong 필드를 송수신한다', () => {
    const serverSrc = readFileSync(resolve(__dirname, '../../src/main/remote-host/server.ts'), 'utf8');
    const bridgeSrc = readFileSync(resolve(__dirname, '../../src/renderer/remote/remote-bridge.ts'), 'utf8');
    expect(serverSrc).toContain('X-AIStro-Server-Time');
    expect(serverSrc).toContain('X-AIStro-Server-Tz-Offset');
    expect(serverSrc).toContain('serverTimeMs: Date.now()');
    expect(bridgeSrc).toContain('updatePcClockSync');
    expect(bridgeSrc).toContain('calibratePcClockFromEventIso');
  });

  it('원격 대화 기록은 chat:open 응답(opened.items)에서 즉시 복원하고, 이전 대화 더 보기 시 120건 초과 기록을 자르지 않는다', async () => {
    const mobileEntrySrc = readFileSync(resolve(__dirname, '../../src/renderer/mobile/mobile-entry.tsx'), 'utf8');
    expect(mobileEntrySrc).toContain('hydrateInitialHistory');

    const history = Array.from({ length: 140 }, (_, i) => ({
      id: `h-${i}`,
      role: 'assistant' as const,
      text: `이전 메시지 ${i}`,
      ts: `2026-12-26T08:00:${String(i % 60).padStart(2, '0')}.000Z`,
    }));
    const merged = mergeMobileMessages(history, [{ id: 'live-1', role: 'user', text: '최신', ts: '2026-12-26T09:00:00.000Z' }]);
    expect(merged.length).toBe(141);
    expect(merged[0]?.id).toBe('h-0');

    const invoke = vi.fn(async () => ({
      items: [
        { kind: 'thinking', id: 'raw-think-1', at: '2026-12-26T08:00:00.000Z', text: '생각' },
        { kind: 'assistant', id: 'raw-asst-2', at: '2026-12-26T08:00:01.000Z', markdown: '응답' },
      ],
      hasMore: true,
    }));
    const loaded = await loadDeskChat({ invoke } as never, 'proj-1', 'role-0');
    expect(loaded?.oldestId).toBe('raw-think-1');
    expect(loaded?.hasMore).toBe(true);
  });
});
