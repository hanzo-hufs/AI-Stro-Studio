/**
 * TASK-491 (DEC-558 Beta 2.0.0 Phase 3 모바일 UI & 원격 스타일) 회귀 TDD:
 * 1. MobileShell SSR 렌더: 4탭 라벨 · 대기 승인 배지 카운트 · 상단 RemoteStatusBanner + E-STOP · 탭 슬롯 전환.
 * 2. MobileApprovalSheet SSR 렌더: 일반 1탭 승인 카드 vs requiresTotp Google OTP 6자리 입력 시트 분기 + 빈 대기함 안내.
 * 3. DEC-33 정적 가드: MobileShell.tsx · MobileApprovalSheet.tsx 인라인 style=/문자열 이벤트 0건,
 *    v20-remote-mobile.css 하드코딩 HEX 0건 · tokens.css 실제 변수만 사용 · index.css import 확인.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MobileApprovalSheet,
  isValidTotpCode,
  sanitizeTotpCode,
  type MobileApprovalItem,
} from '../../src/renderer/components/mobile/MobileApprovalSheet';
import { MobileShell } from '../../src/renderer/components/mobile/MobileShell';
import {
  MAX_RECENT_PUSH_ENTRIES,
  createMobilePushRouter,
  redactPushText,
} from '../../src/renderer/mobile/push-notifications';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';

const CONNECTED_LAN_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { url: 'https://192.168.0.24:48712', mode: 'lan', latencyMs: 4 },
  lastSeq: 12,
  reconnectAttempt: 0,
  lastError: null,
};

describe('TASK-491 REQ-1 — MobileShell 5탭 반응형 셸 SSR 렌더', () => {
  it('5탭 라벨, 대기 승인 배지 카운트, 상단 연결 상태 및 E-STOP 버튼을 노출한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        hostLabel: 'Main-PC',
        estopActive: false,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        activeTab: 'chat',
        pendingApprovalCount: 3,
        chatSlot: createElement('div', null, '채팅 슬롯 콘텐츠'),
        officeTreeSlot: createElement('div', null, '오피스 트리 슬롯'),
        approvalsSlot: createElement('div', null, '승인 슬롯'),
        previewSlot: createElement('div', null, '프리뷰 슬롯'),
      }),
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('지휘');
    expect(html).toContain('현황');
    expect(html).toContain('승인');
    expect(html).toContain('프리뷰');
    expect(html).toContain('설정');
    expect(html).toContain('LAN 직결 (4ms)');
    expect(html).toContain('Main-PC');
    expect(html).toContain('E-STOP');
    expect(html).toContain('mobile-tabbar-badge');
    expect(html).toContain('>3<');
    expect(html).toContain('채팅 슬롯 콘텐츠');
    expect(html).not.toContain('오피스 트리 슬롯');
  });

  it('activeTab 전환, estopActive 토글, 대기 승인 0건/99+ 배지 분기를 정확히 렌더한다', () => {
    const officeHtml = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        estopActive: true,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        activeTab: 'office',
        deptCardDisplayMode: 'cards',
        pendingApprovalCount: 0,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'OFFICE_TREE_VIEW'),
        approvalsSlot: createElement('div', null, 'APPROVALS_VIEW'),
        previewSlot: createElement('div', null, 'PREVIEW_VIEW'),
      }),
    );

    expect(officeHtml).toContain('E-STOP 발동됨');
    expect(officeHtml).toContain('OFFICE_TREE_VIEW');
    expect(officeHtml).not.toContain('mobile-tabbar-badge');

    const overflowHtml = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        activeTab: 'preview',
        pendingApprovalCount: 120,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'OFFICE'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW_ACTIVE'),
      }),
    );

    expect(overflowHtml).toContain('PREVIEW_ACTIVE');
    expect(overflowHtml).toContain('>99+<');
  });

  it('initialOpenDeptId 지정 시 MobileDeptChatSheet 오버레이를 노출하고 기존 필수 props와 하위 호환된다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        activeTab: 'office',
        officeDesks: [
          {
            id: 'dept-1',
            name: 'Claude',
            role: 'Body',
            department: '설계팀',
            cli: 'claude',
            status: 'running',
            taskId: 'TASK-511',
          },
        ],
        initialOpenDeptId: 'dept-1',
        deptMessagesById: {
          'dept-1': [{ id: 'm-1', role: 'assistant', text: '모바일 오피스 작업 중', ts: '06:45' }],
        },
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'OFFICE'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW'),
      }),
    );

    expect(html).toContain('mobile-dept-chat-sheet');
    expect(html).toContain('모바일 오피스 작업 중');
    expect(html).toContain('← 오피스로');
  });
});

describe('TASK-491 REQ-1 — MobileApprovalSheet 통합 승인/TOTP 시트 SSR 렌더', () => {
  it('빈 대기함일 때 안내 문구와 0건 카운트를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [],
        onDecide: () => undefined,
      }),
    );

    expect(html).toContain('승인 대기함');
    expect(html).toContain('0건');
    expect(html).toContain('대기 중인 승인 요청이 없습니다.');
  });

  it('일반 1탭 승인 카드와 requiresTotp: true Google OTP 6자리 입력 시트를 분기 렌더한다', () => {
    const normalItem: MobileApprovalItem = {
      id: 'req-normal-1',
      title: '테스트 스크립트 실행',
      detail: 'vitest 단위 테스트를 실행합니다.',
      requiresTotp: false,
      kind: '일반 승인',
      createdAt: '2026-12-21 05:00',
    };
    const totpItem: MobileApprovalItem = {
      id: 'req-totp-2',
      title: '프로덕션 외부 배포',
      detail: '릴리스 브랜치를 외부 서버에 배포합니다.',
      requiresTotp: true,
      kind: '고위험 승인',
      createdAt: '2026-12-21 05:01',
    };

    const normalHtml = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [normalItem],
        onDecide: () => undefined,
      }),
    );
    expect(normalHtml).toContain('테스트 스크립트 실행');
    expect(normalHtml).toContain('허용');
    expect(normalHtml).toContain('거절');
    expect(normalHtml).not.toContain('inputMode="numeric"');
    expect(normalHtml).not.toContain('Google OTP 필수');

    const totpHtml = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [totpItem],
        onDecide: () => undefined,
      }),
    );
    expect(totpHtml).toContain('프로덕션 외부 배포');
    expect(totpHtml).toContain('Google OTP 필수');
    expect(totpHtml).toContain('inputMode="numeric"');
    expect(totpHtml).toContain('maxLength="6"');
    expect(totpHtml).toContain('허용');
    expect(totpHtml).toContain('거절');
  });

  it('OTP 숫자 정제 및 6자리 검증 헬퍼가 정확히 동작한다', () => {
    expect(sanitizeTotpCode('12ab34-5678')).toBe('123456');
    expect(isValidTotpCode('123456')).toBe(true);
    expect(isValidTotpCode('12345')).toBe(false);
    expect(isValidTotpCode('12345a')).toBe(false);
  });
});

describe('TASK-491 REQ-2 · REQ-3 — DEC-33 정적 가드 및 스타일시트 토큰 검증', () => {
  it('MobileShell.tsx와 MobileApprovalSheet.tsx에 인라인 style=과 문자열 이벤트가 0건이다', () => {
    const shellSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/mobile/MobileShell.tsx'),
      'utf8',
    );
    const sheetSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/mobile/MobileApprovalSheet.tsx'),
      'utf8',
    );
    const deptSheetSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/mobile/MobileDeptChatSheet.tsx'),
      'utf8',
    );
    const officeSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/mobile/MobileOfficeView.tsx'),
      'utf8',
    );

    for (const src of [shellSrc, sheetSrc, deptSheetSrc, officeSrc]) {
      expect(src).not.toMatch(/\sstyle=\{/);
      expect(src).not.toMatch(/\sstyle="/);
      expect(src).not.toMatch(/\son[a-z]+="/i);
    }
  });

  it('v20-remote-mobile.css는 하드코딩 HEX 0건, tokens.css 실제 변수만 사용, 반응형·터치타겟·안전여백 및 index.css import를 만족한다', () => {
    const cssSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/v20-remote-mobile.css'),
      'utf8',
    );
    const tokensSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/tokens.css'),
      'utf8',
    );
    const indexCssSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/index.css'),
      'utf8',
    );

    // 하드코딩 HEX 컬러 0건
    expect(cssSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    // tokens.css 실제 정의 변수만 참조하는지 검증
    const definedVars = new Set(
      Array.from(tokensSrc.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]),
    );
    const usedVars = Array.from(cssSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]);
    expect(usedVars.length).toBeGreaterThan(0);
    for (const variableName of usedVars) {
      expect(definedVars.has(variableName)).toBe(true);
    }

    // 핵심 선택자 · 반응형 · 44px 터치 타겟 · safe-area-inset-bottom · index.css import 확인
    expect(cssSrc).toContain('.remote-connect-modal');
    expect(cssSrc).toContain('.remote-status-banner');
    expect(cssSrc).toContain('.mobile-shell');
    expect(cssSrc).toContain('.mobile-tabbar');
    expect(cssSrc).toContain('.mobile-approval-sheet');
    expect(cssSrc).toContain('@media (max-width: 768px)');
    expect(cssSrc).toContain('44px');
    expect(cssSrc).toContain('env(safe-area-inset-bottom)');
    expect(indexCssSrc).toContain("@import './v20-remote-mobile.css';");
  });

  it('V2-FE-12/13/14: 푸시 마스킹(카멜케이스·토큰 형식), 쿨다운 상한/hostId 스코프, OTP 상태 즉시 삭제를 검증한다', async () => {
    const sample =
      'deviceSecret=abc123 pairSecret="psec" gistEncKey=k999 namedTunnelToken=tok_1 ' +
      'sk_live_AbCdEf123456 xoxb-1234-5678 AKIAIOSFODNN7EXAMPLE glpat-AbCd123456 ' +
      'SG.abcdefghijklmnop.qrstuvwxyz';
    const masked = redactPushText(sample);
    expect(masked).not.toContain('abc123');
    expect(masked).not.toContain('psec');
    expect(masked).not.toContain('k999');
    expect(masked).not.toContain('tok_1');
    expect(masked).not.toContain('sk_live_AbCdEf123456');
    expect(masked).not.toContain('xoxb-1234-5678');
    expect(masked).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(masked).not.toContain('glpat-AbCd123456');
    expect(masked).not.toContain('SG.abcdefghijklmnop');

    expect(MAX_RECENT_PUSH_ENTRIES).toBe(256);

    const shown: Array<{ title: string; tag?: string }> = [];
    let currentTime = 1_000;
    const router = createMobilePushRouter({
      now: () => currentTime,
      cooldownMs: 15_000,
      maxRecentEntries: 2,
      showWebNotification: (title, opts) => {
        shown.push({ title, tag: opts.tag });
        return true;
      },
    });

    // 동일 seq라도 hostId가 다르면 억제되지 않는다.
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 1, hostId: 'host-A' })).toBe(true);
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 1, hostId: 'host-A' })).toBe(false);
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 1, hostId: 'host-B' })).toBe(true);

    // maxRecentEntries(2) 초과 시 가장 오래된 엔트리(host-A, seq 1)가 축출된다.
    currentTime += 100;
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 2, hostId: 'host-C' })).toBe(true);
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 1, hostId: 'host-A' })).toBe(true);
    expect(shown).toHaveLength(4);

    // V2-FE-14: MobileApprovalSheet가 전송 직전/직후 OTP 상태를 즉시 삭제한다.
    const sheetSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/mobile/MobileApprovalSheet.tsx'),
      'utf8',
    );
    expect(sheetSrc).toContain('clearTotpForItem(item.id)');
  });
});
