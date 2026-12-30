/**
 * TASK-599 회귀 TDD: 모바일 예약 메시지 실시간 조회·관리 + 예약 전송 · 강제 전송
 * 1. 예약 메시지가 있을 때 `⏱ 예약됨 (N)` 목록과 [지금 보내기] · [수정] · [예약 취소] 버튼 렌더, readonly 시 조회만 허용·버튼 숨김/차단
 * 2. 대상이 running일 때 [예약 전송] + [강제 전송] 활성, waiting일 때 [예약 전송] + [강제 전송] 비활성, idle일 때 기존 [전송]만 렌더
 * 3. MobileDeptChatSheet · MobileShell · Head 지휘 채팅(MobileAppRoot) 양쪽에서 예약 목록·예약/강제 전송 및 roleKey ↔ deskId 매핑 동작
 * 4. DEC-33 정적 가드: 인라인 style= 0건 · v20-remote-mobile.css 하드코딩 HEX 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectSummary, RemoteQueuedChatItem } from '../../contracts/ipc-channels';
import {
  MOBILE_COMPOSER_MAX_HEIGHT,
  MOBILE_COMPOSER_MIN_HEIGHT,
  MobileChatComposer,
  MobileDeptChatSheet,
  MobileQueuedMessageList,
  computeMobileTextareaHeight,
  type MobileDeptChatDepartment,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileShell } from '../../src/renderer/components/mobile/MobileShell';
import type { MobileOfficeDesk } from '../../src/renderer/components/mobile/MobileOfficeView';
import {
  MobileAppRoot,
  mapDeskIdToRoleKey,
  mapRoleKeyToDeskId,
  projectQueuedByRoleToDesks,
  type MobileRemoteConnection,
} from '../../src/renderer/mobile/mobile-entry';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (relPath: string) => readFileSync(resolve(APP_ROOT, relPath), 'utf8');

const CONNECTED_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { url: 'https://192.168.0.10:48712', mode: 'lan', latencyMs: 4 },
  lastSeq: 12,
  reconnectAttempt: 0,
  lastError: null,
};

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-599',
  dirPath: 'C:/workspace/ai-stro',
  name: 'AI-Stro Mobile Queue',
  initials: 'AQ',
  kitVersion: 'v1',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-26T03:00:00.000Z',
  roles: [
    { rank: 'Head', dept: 'Head 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
    { rank: 'Body', dept: 'UI·프론트엔드팀', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
    { rank: 'Body', dept: '백엔드팀', cli: 'codex', model: 'gpt-5', effort: 'medium' },
  ],
};

const SAMPLE_QUEUED: readonly RemoteQueuedChatItem[] = [
  { id: 'q-1', text: '다음 단계로 단위 테스트를 실행해 주세요', createdAt: '2026-12-26T03:01:00.000Z' },
  { id: 'q-2', text: '빌드 결과 요약도 함께 부탁드립니다', createdAt: '2026-12-26T03:02:00.000Z' },
];

const SAMPLE_DEPT: MobileDeptChatDepartment = {
  id: 'proj-599:body-1',
  name: 'UI·프론트엔드팀',
  department: 'UI·프론트엔드팀',
  status: 'running',
  taskId: 'TASK-599',
  cli: 'agy',
};

const SAMPLE_DESKS: readonly MobileOfficeDesk[] = [
  {
    id: 'proj-599:head',
    name: 'Head 지휘실',
    role: 'Head',
    department: 'Head 지휘실',
    cli: 'agy',
    cliLabel: 'Gemini · gemini-4-neon',
    status: 'running',
    taskId: 'TASK-599',
  },
  {
    id: 'proj-599:body-1',
    name: 'UI·프론트엔드팀',
    role: 'Body',
    department: 'UI·프론트엔드팀',
    cli: 'agy',
    cliLabel: 'Gemini · gemini-4-neon',
    status: 'running',
    taskId: 'TASK-599',
  },
];

function createStubConnection(trustTier: 'readonly' | 'standard' | 'trusted' = 'standard'): MobileRemoteConnection {
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'chat:queued-list') return { projectId: SAMPLE_PROJECT.id, byRole: {} };
    if (channel === 'chat:queued-mutate') return { ok: true };
    if (channel === 'project:list') return { projects: [SAMPLE_PROJECT] };
    if (channel === 'preview:list') return { entries: [] };
    return {};
  });
  const on = vi.fn(() => () => undefined);
  const send = vi.fn();
  return {
    credentials: {
      deviceId: 'dev-599',
      deviceSecret: 'secret',
      accessToken: 'token',
      refreshToken: 'refresh',
      hostId: 'Home-PC',
      baseUrl: 'https://192.168.0.10:48712',
      trustTier,
    },
    bridge: {
      ipc: { invoke, on, send } as unknown as MobileRemoteConnection['bridge']['ipc'],
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(),
      getConnectionState: () => CONNECTED_STATE,
      onConnectionStateChange: () => () => undefined,
    } as unknown as MobileRemoteConnection['bridge'],
    pushRouter: { handleEvent: vi.fn(async () => undefined) } as unknown as MobileRemoteConnection['pushRouter'],
    setResyncHandler: vi.fn(),
    setHostStatusHandler: vi.fn(),
    ensureNotificationPermission: vi.fn<MobileRemoteConnection['ensureNotificationPermission']>(async () => 'denied'),
    hostLabel: 'Home-PC',
    hostId: 'Home-PC',
  };
}

describe('TASK-599 REQ-1 — roleKey ↔ deskId 양방향 매핑 및 예약 큐 투영', () => {
  it('Head 및 전 Body 부서의 roleKey와 모바일 deskId를 누락 없이 양방향 변환한다', () => {
    expect(mapRoleKeyToDeskId(SAMPLE_PROJECT, 'role-0')).toBe('proj-599:head');
    expect(mapRoleKeyToDeskId(SAMPLE_PROJECT, 'role-1')).toBe('proj-599:body-1');
    expect(mapRoleKeyToDeskId(SAMPLE_PROJECT, 'role-2')).toBe('proj-599:body-2');

    expect(mapDeskIdToRoleKey(SAMPLE_PROJECT, 'proj-599:head')).toBe('role-0');
    expect(mapDeskIdToRoleKey(SAMPLE_PROJECT, 'proj-599:body-1')).toBe('role-1');
    expect(mapDeskIdToRoleKey(SAMPLE_PROJECT, 'proj-599:body-2')).toBe('role-2');

    const projected = projectQueuedByRoleToDesks(SAMPLE_PROJECT, {
      'role-0': [SAMPLE_QUEUED[0]!],
      'role-1': SAMPLE_QUEUED,
    });
    expect(projected['proj-599:head']).toEqual([SAMPLE_QUEUED[0]]);
    expect(projected['proj-599:body-1']).toEqual(SAMPLE_QUEUED);
  });
});

describe('TASK-599 REQ-2 — 예약 메시지 목록(⏱ 예약됨) 및 readonly 제어 차단', () => {
  it('예약 메시지가 있으면 ⏱ 예약됨 (N)과 간략 문구만 렌더하고, 팝업에서 3개 작업을 제공한다 (TASK-608)', () => {
    const html = renderToStaticMarkup(
      createElement(MobileQueuedMessageList, {
        items: SAMPLE_QUEUED,
        onSendNow: () => undefined,
        onEdit: () => undefined,
        onRemove: () => undefined,
      }),
    );

    expect(html).toContain('class="mobile-queue-list"');
    expect(html).toContain('⏱ 예약됨 (2)');
    expect(html).toContain('다음 단계로 단위 테스트를 실행해 주세요');
    expect(html).toContain('빌드 결과 요약도 함께 부탁드립니다');
    expect(html).not.toContain('>지금 보내기<');
    expect(html).not.toContain('>수정<');
    expect(html).not.toContain('>예약 취소<');
    expect(html).not.toContain('class="mobile-queue-actions"');

    const menuHtml = renderToStaticMarkup(
      createElement(MobileQueuedMessageList, {
        items: SAMPLE_QUEUED,
        initialMenuItemId: 'q-1',
        onSendNow: () => undefined,
        onEdit: () => undefined,
        onRemove: () => undefined,
      }),
    );
    expect(menuHtml).toContain('role="dialog"');
    expect(menuHtml).toContain('>지금 보내기<');
    expect(menuHtml).toContain('>수정<');
    expect(menuHtml).toContain('>예약 취소<');
    expect(menuHtml).toContain('mobile-queue-actions mobile-queue-menu-actions');
    expect(menuHtml).toContain('class="mobile-queue-items"');
  });

  it('readonly 기기에서는 예약 목록 조회만 표시하고 제어 버튼을 숨긴다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileQueuedMessageList, {
        items: SAMPLE_QUEUED,
        readOnly: true,
        onSendNow: () => undefined,
        onEdit: () => undefined,
        onRemove: () => undefined,
      }),
    );

    expect(html).toContain('⏱ 예약됨 (2)');
    expect(html).toContain('다음 단계로 단위 테스트를 실행해 주세요');
    expect(html).not.toContain('class="mobile-queue-actions"');
    expect(html).not.toContain('>지금 보내기<');
    expect(html).not.toContain('>수정<');
    expect(html).not.toContain('>예약 취소<');
  });

  it('예약 메시지가 0건이면 목록 패널을 렌더하지 않는다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileQueuedMessageList, { items: [] }),
    );
    expect(html).toBe('');
  });
});

describe('TASK-599 REQ-2 — 대상 상태별 [예약 전송] · [강제 전송] · [전송] 버튼 동작', () => {
  it('running 상태에서는 [예약 전송] + [강제 전송]이 모두 활성 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileChatComposer, {
        draft: '긴급 지시입니다',
        onDraftChange: () => undefined,
        disabled: false,
        placeholder: '입력',
        inputAriaLabel: '메시지',
        onSubmit: () => undefined,
        queueable: true,
        forceSendable: true,
        onQueueAdd: () => undefined,
        onForceSend: () => undefined,
      }),
    );

    expect(html).toContain('>예약 전송<');
    expect(html).toContain('class="mobile-force-btn"');
    expect(html).toContain('>강제 전송<');
    expect(html).not.toMatch(/class="mobile-dept-chat-send-btn"[^>]*disabled/);
    expect(html).not.toMatch(/class="mobile-force-btn"[^>]*disabled/);
  });

  it('waiting 상태에서는 [예약 전송]은 활성이고 [강제 전송]은 비활성이다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileChatComposer, {
        draft: '대기 중 예약 메시지',
        onDraftChange: () => undefined,
        disabled: false,
        placeholder: '입력',
        inputAriaLabel: '메시지',
        onSubmit: () => undefined,
        queueable: true,
        forceSendable: false,
        onQueueAdd: () => undefined,
        onForceSend: () => undefined,
      }),
    );

    expect(html).toContain('>예약 전송<');
    expect(html).toContain('>강제 전송<');
    expect(html).not.toMatch(/class="mobile-dept-chat-send-btn"[^>]*disabled/);
    expect(html).toMatch(/class="mobile-force-btn"[^>]*disabled/);
  });

  it('idle 상태에서는 기존 [전송] 버튼만 렌더되고 [강제 전송]은 렌더되지 않는다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileChatComposer, {
        draft: '일반 메시지',
        onDraftChange: () => undefined,
        disabled: false,
        placeholder: '입력',
        inputAriaLabel: '메시지',
        onSubmit: () => undefined,
        queueable: false,
        forceSendable: false,
      }),
    );

    expect(html).toContain('>전송<');
    expect(html).not.toContain('>예약 전송<');
    expect(html).not.toContain('mobile-force-btn');
    expect(html).not.toContain('>강제 전송<');
    expect(html).toContain('<textarea');
    expect(html).toContain('class="mobile-dept-chat-input"');
  });

  it('모바일 입력창 자동 높이 계산이 최소(48px)~최대(180px) 범위에서 유동적으로 동작한다', () => {
    expect(computeMobileTextareaHeight(0)).toBe(MOBILE_COMPOSER_MIN_HEIGHT);
    expect(computeMobileTextareaHeight(28)).toBe(MOBILE_COMPOSER_MIN_HEIGHT);
    expect(computeMobileTextareaHeight(96)).toBe(96);
    expect(computeMobileTextareaHeight(320)).toBe(MOBILE_COMPOSER_MAX_HEIGHT);
  });
});

describe('TASK-599 REQ-3 — MobileDeptChatSheet · MobileShell · Head 채팅 통합 검증', () => {
  it('MobileDeptChatSheet에서 예약 목록과 running/waiting/idle별 전송 버튼을 올바르게 렌더한다', () => {
    const runningHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: { ...SAMPLE_DEPT, status: 'running' },
        messages: [],
        queuedMessages: SAMPLE_QUEUED,
        onClose: () => undefined,
        onQueueAdd: () => undefined,
        onQueueEdit: () => undefined,
        onQueueRemove: () => undefined,
        onQueueSendNow: () => undefined,
        onForceSend: () => undefined,
      }),
    );
    expect(runningHtml).toContain('⏱ 예약됨 (2)');
    expect(runningHtml).toContain('>예약 전송<');
    expect(runningHtml).toContain('>강제 전송<');

    const idleHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: { ...SAMPLE_DEPT, status: 'idle' },
        messages: [],
        queuedMessages: [],
        onClose: () => undefined,
      }),
    );
    expect(idleHtml).toContain('>전송<');
    expect(idleHtml).not.toContain('mobile-force-btn');
    expect(idleHtml).not.toContain('mobile-queue-list');
  });

  it('MobileShell이 열린 부서 시트로 queuedMessagesById 및 예약/강제 전송 props를 전달한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_STATE,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'chat'),
        officeTreeSlot: createElement('div', null, 'tree'),
        approvalsSlot: createElement('div', null, 'approvals'),
        previewSlot: createElement('div', null, 'preview'),
        officeDesks: SAMPLE_DESKS,
        initialOpenDeptId: 'proj-599:body-1',
        queuedMessagesById: { 'proj-599:body-1': SAMPLE_QUEUED },
        onQueueAdd: () => undefined,
        onQueueEdit: () => undefined,
        onQueueRemove: () => undefined,
        onQueueSendNow: () => undefined,
        onForceSend: () => undefined,
      }),
    );

    expect(html).toContain('⏱ 예약됨 (2)');
    expect(html).toContain('mobile-queue-chip');
    expect(html).toContain('>예약 전송<');
    expect(html).toContain('>강제 전송<');
  });

  it('MobileAppRoot의 Head 지휘 채팅에서도 예약 목록이 표시되고 readonly 시 제어 버튼이 숨겨진다', () => {
    const standardHtml = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: createStubConnection('standard'),
        initialProjects: [SAMPLE_PROJECT],
        initialQueuedByDesk: { 'role-0': SAMPLE_QUEUED },
        initialTrustTier: 'standard',
        initialTab: 'chat',
      }),
    );
    expect(standardHtml).toContain('aria-label="Head 지휘 채팅"');
    expect(standardHtml).toContain('⏱ 예약됨 (2)');
    expect(standardHtml).toContain('mobile-queue-chip');

    const readonlyHtml = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: createStubConnection('readonly'),
        initialProjects: [SAMPLE_PROJECT],
        initialQueuedByDesk: { 'role-0': SAMPLE_QUEUED },
        initialTrustTier: 'readonly',
        initialTab: 'chat',
      }),
    );
    expect(readonlyHtml).toContain('⏱ 예약됨 (2)');
    expect(readonlyHtml).not.toContain('class="mobile-queue-actions"');
    expect(readonlyHtml).not.toContain('>예약 취소<');
    expect(readonlyHtml).toMatch(/class="mobile-queue-chip"[^>]*disabled/);
  });
});

describe('TASK-599 DEC-33 정적 가드 — 인라인 style= 0건 · CSS 하드코딩 HEX 0건', () => {
  it('수정 대상 TSX 3종에 인라인 style= 속성이 0건이다', () => {
    const files = [
      'src/renderer/mobile/mobile-entry.tsx',
      'src/renderer/components/mobile/MobileDeptChatSheet.tsx',
      'src/renderer/components/mobile/MobileShell.tsx',
    ];
    for (const rel of files) {
      const source = readApp(rel);
      expect(source, `${rel}에 인라인 style= 금지`).not.toMatch(/\bstyle\s*=\s*\{/);
    }
  });

  it('v20-remote-mobile.css에 예약/강제 전송 스타일이 정의되고 하드코딩 HEX가 0건이다', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    expect(css).toContain('.mobile-queue-list');
    expect(css).toContain('.mobile-queue-item');
    expect(css).toContain('.mobile-queue-actions');
    expect(css).toContain('.mobile-force-btn');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('모바일 Head 작업 중 상태 추적 및 busy 자동 예약 폴백', () => {
  it('session.state(BUSY/IDLE_PROMPT/AWAITING_USER_TUI) · user.message · tool.started · turn.ended를 정확히 반영한다', async () => {
    const { applyChatEventsToSessionStatus } = await import('../../src/renderer/mobile/mobile-entry');
    const busy = applyChatEventsToSessionStatus({}, {}, 's-head', [{ type: 'session.state', to: 'BUSY' }]);
    expect(busy.statusById['s-head']).toBe('running');
    const waiting = applyChatEventsToSessionStatus(busy.statusById, busy.taskById, 's-head', [{ type: 'session.state', to: 'AWAITING_USER_TUI' }]);
    expect(waiting.statusById['s-head']).toBe('waiting');
    const ended = applyChatEventsToSessionStatus(waiting.statusById, waiting.taskById, 's-head', [{ type: 'turn.ended' }]);
    expect(ended.statusById['s-head']).toBe('idle');
    const tool = applyChatEventsToSessionStatus(ended.statusById, ended.taskById, 's-head', [{ type: 'tool.started' }]);
    expect(tool.statusById['s-head']).toBe('running');
    const idle = applyChatEventsToSessionStatus(tool.statusById, tool.taskById, 's-head', [{ type: 'session.state', to: 'IDLE_PROMPT' }]);
    expect(idle.statusById['s-head']).toBe('idle');
  });

  it('mobile-entry.tsx는 chat:send가 busy/awaiting-approval로 거부되면 자동으로 예약 전송(handleQueueAdd)으로 폴백한다', () => {
    const src = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(src).toContain("reason === 'busy' || reason === 'awaiting-approval'");
    expect(src).toContain('await handleQueueAdd(deptId, trimmed);');
  });
});
