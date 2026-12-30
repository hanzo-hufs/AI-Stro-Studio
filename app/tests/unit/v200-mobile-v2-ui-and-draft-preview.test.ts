/**
 * TASK-506 (DEC-563 Beta 2.0.0 Phase 5 UI) 회귀 TDD:
 * 1. isDraftPreviewPath & parsePreviewLinks 초안(featured: true, automatic: false) vs 일반 산출물(featured: false) vs PREVIEW 마커(automatic: true)
 * 2. NativeChatView SSR: 초안 링크 상시 펼침(`초안` 배지) + 일반 산출물 `<details class="preview-links-fold">` 기본 접힘 유지
 * 3. MobileOfficeView 세로/가로 렌더 · MobileSettingsTab 연결/신뢰등급/테마/푸시 렌더 · MobileShell 5탭(`설정` 포함)
 * 4. MobileApprovalSheet 신뢰 등급(`trusted` OTP 면제 · `readonly` 잠금 · `standard` OTP 유지)
 * 5. 전 컴포넌트 DEC-33 0위반 및 v20-remote-mobile.css HEX 0건 · tokens.css 정의 변수 전용 · orientation 미디어 쿼리 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MobileApprovalSheet, type MobileApprovalItem } from '../../src/renderer/components/mobile/MobileApprovalSheet';
import {
  MobileDeptChatSheet,
  type MobileDeptChatMessage,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileOfficeView, type MobileOfficeDesk } from '../../src/renderer/components/mobile/MobileOfficeView';
import { MobileSettingsTab } from '../../src/renderer/components/mobile/MobileSettingsTab';
import { MOBILE_SHELL_TABS, MobileShell } from '../../src/renderer/components/mobile/MobileShell';
import { NativeChatView } from '../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatView } from '../../src/renderer/logic/chat-stream';
import { isDraftPreviewPath, parsePreviewLinks } from '../../src/renderer/logic/preview-links';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';

const CONNECTED_LAN_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { url: 'https://192.168.0.24:48712', mode: 'lan', latencyMs: 5 },
  lastSeq: 42,
  reconnectAttempt: 0,
  lastError: null,
};

const SAMPLE_DESKS: readonly MobileOfficeDesk[] = [
  {
    id: 'head-gemini',
    name: 'Gemini Head',
    role: 'Head',
    department: '기획·총괄',
    cliLabel: 'agy',
    status: 'running',
    taskId: 'TASK-506',
    taskSummary: 'Phase 5 모바일 UI 검수',
    remainingPct: 86,
  },
  {
    id: 'body-codex',
    name: 'Codex',
    role: 'Body',
    department: '백엔드',
    cliLabel: 'codex',
    status: 'running',
    taskId: 'TASK-505',
    taskSummary: '신뢰 등급 API 구현',
    remainingPct: 72,
  },
  {
    id: 'body-deepseek',
    name: 'DeepSeek',
    role: 'Body',
    department: '모바일 앱',
    cliLabel: 'deepseek',
    status: 'waiting',
    taskId: 'TASK-507',
    taskSummary: 'APK 패키징 대기',
    remainingPct: 45,
  },
];

const CRITICAL_APPROVAL: MobileApprovalItem = {
  id: 'crit-1',
  title: '운영 서버 배포 실행',
  detail: '외부 릴리스 서버로 프로덕션 빌드를 업로드합니다.',
  requiresTotp: true,
  kind: '치명 승인',
  createdAt: '2026-12-21 06:10',
};

describe('TASK-506 REQ-1 — 채팅 초안(draft) 링크 상시 펼침 + 일반 산출물 접힘 유지', () => {
  it('isDraftPreviewPath가 초안 패턴 및 docs/design 하위 HTML/SVG를 정확히 판별한다', () => {
    expect(isDraftPreviewPath('docs/design/v2.0/mobile-app-ui-draft.html')).toBe(true);
    expect(isDraftPreviewPath('mobile-app-ui-draft.html')).toBe(true);
    expect(isDraftPreviewPath('out/home_mockup.png')).toBe(true);
    expect(isDraftPreviewPath('out/wireframe-v2.svg')).toBe(true);
    expect(isDraftPreviewPath('out/prototype.html')).toBe(true);
    expect(isDraftPreviewPath('docs/design/v2.0/overview.html')).toBe(true);
    expect(isDraftPreviewPath('docs/design/v2.0/diagram.svg')).toBe(true);

    expect(isDraftPreviewPath('README.md')).toBe(false);
    expect(isDraftPreviewPath('app/src/store.ts')).toBe(false);
    expect(isDraftPreviewPath('docs/design/v2.0/SPEC.md')).toBe(false);
  });

  it('parsePreviewLinks가 초안(featured: true, automatic: false), 일반(featured: false), PREVIEW 마커(automatic: true)를 구분한다', () => {
    const md = [
      '<!-- PREVIEW: out/live-card.html -->',
      '시안: `docs/design/v2.0/mobile-app-ui-draft.html`',
      '일반 문서: `README.md` 및 `app/src/renderer/store.json`',
    ].join('\n');

    const parsed = parsePreviewLinks(md);
    const autoLink = parsed.links.find((l) => l.path === 'out/live-card.html');
    const draftLink = parsed.links.find((l) => l.path === 'docs/design/v2.0/mobile-app-ui-draft.html');
    const readmeLink = parsed.links.find((l) => l.path === 'README.md');
    const jsonLink = parsed.links.find((l) => l.path === 'app/src/renderer/store.json');

    expect(autoLink).toMatchObject({ automatic: true, featured: true });
    expect(draftLink).toMatchObject({ automatic: false, featured: true });
    expect(readmeLink).toMatchObject({ automatic: false, featured: false });
    expect(jsonLink).toMatchObject({ automatic: false, featured: false });
  });

  it('NativeChatView SSR에서 초안 링크는 fold 바깥 상단에 펼쳐지고 일반 산출물은 fold 내부에 접혀 유지된다', () => {
    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        {
          kind: 'assistant',
          id: 'ai-1',
          at: '2026-12-21T06:00:00.000Z',
          turnId: 'turn-1',
          streaming: false,
          markdown: [
            '<!-- PREVIEW: out/auto-demo.html -->',
            '모바일 시안을 확인하세요: `docs/design/v2.0/mobile-app-ui-draft.html`',
            '참고 문서: `README.md` `notes/changelog.txt`',
          ].join('\n'),
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: 'Gemini',
        loadingMore: false,
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
        onOpenPreviewLink: () => undefined,
        selectedPreviewPath: null,
      }),
    );

    const actionsStart = html.indexOf('<div class="preview-link-actions"');
    const foldStart = html.indexOf('<details class="preview-links-fold"');
    expect(actionsStart).toBeGreaterThan(-1);
    expect(foldStart).toBeGreaterThan(actionsStart);

    const unfoldedActions = html.slice(actionsStart, foldStart);
    const insideFold = html.slice(foldStart);

    // 초안 링크와 PREVIEW 마커는 fold 바깥 상단에 바로 펼쳐진다.
    expect(unfoldedActions).toContain('mobile-app-ui-draft.html');
    expect(unfoldedActions).toContain('>초안<');
    expect(unfoldedActions).toContain('auto-demo.html');
    expect(unfoldedActions).toContain('>PREVIEW<');
    expect(unfoldedActions).toContain('👁 프리뷰로 열기');

    // 일반 산출물은 fold 바깥 액션 카드에 나타나지 않고 fold 내부에 기본 접힘으로 유지된다.
    expect(unfoldedActions).not.toContain('README.md');
    expect(unfoldedActions).not.toContain('changelog.txt');
    expect(insideFold).toContain('README.md');
    expect(insideFold).toContain('changelog.txt');
    expect(insideFold).toContain('산출물·참고 파일 2건');
  });
});

describe('TASK-506 REQ-2 — Nocturne 5탭 MobileShell · MobileOfficeView · MobileSettingsTab · 신뢰 등급 승인', () => {
  it('MobileOfficeView가 세로(portrait)와 가로(landscape) 모드를 정확히 렌더한다', () => {
    const portraitHtml = renderToStaticMarkup(
      createElement(MobileOfficeView, {
        desks: SAMPLE_DESKS,
        selectedDeskId: 'body-codex',
        orientationMode: 'portrait',
      }),
    );
    expect(portraitHtml).toContain('is-orientation-portrait');
    expect(portraitHtml).toContain('↔ 가로 보기');
    expect(portraitHtml).toContain('Gemini Head');
    expect(portraitHtml).toContain('Codex');
    expect(portraitHtml).toContain('TASK-505');
    expect(portraitHtml).toContain('가동 2');
    expect(portraitHtml).toContain('승인 대기 1');

    const landscapeHtml = renderToStaticMarkup(
      createElement(MobileOfficeView, {
        desks: SAMPLE_DESKS,
        orientationMode: 'landscape',
      }),
    );
    expect(landscapeHtml).toContain('is-orientation-landscape');
    expect(landscapeHtml).toContain('↔ 세로 보기');
    expect(landscapeHtml).toContain('지휘실 (War Room)');
    expect(landscapeHtml).toContain('부서 워크스테이션 (2)');
  });

  it('MobileSettingsTab이 연결 경로, 신뢰 등급 3종 배지, 테마, 푸시 토글, 재연결/호스트 전환 버튼을 렌더한다', () => {
    const trustedHtml = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: CONNECTED_LAN_STATE,
        connectionRoute: 'cloudflare-named',
        hostLabel: 'Studio-Main',
        trustTier: 'trusted',
        theme: 'nocturne',
        onReconnect: () => undefined,
        onDisconnectHost: () => undefined,
      }),
    );
    expect(trustedHtml).toContain('Cloudflare Named');
    expect(trustedHtml).toContain('Studio-Main');
    expect(trustedHtml).toContain('⚡ 신뢰 기기 · OTP 면제');
    expect(trustedHtml).toContain('Nocturne 다크');
    expect(trustedHtml).toContain('Paper 라이트');
    expect(trustedHtml).toContain('다시 연결');
    expect(trustedHtml).toContain('연결 해제 / 호스트 전환');

    const readonlyHtml = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: CONNECTED_LAN_STATE,
        connectionRoute: 'lan',
        trustTier: 'readonly',
        onDisconnectHost: () => undefined,
      }),
    );
    expect(readonlyHtml).toContain('LAN');
    expect(readonlyHtml).toContain('관제 전용');

    const standardHtml = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: CONNECTED_LAN_STATE,
        connectionRoute: 'cloudflare-quick',
        trustTier: 'standard',
        onDisconnectHost: () => undefined,
      }),
    );
    expect(standardHtml).toContain('Cloudflare Quick');
    expect(standardHtml).toContain('표준 · 치명 OTP');
  });

  it('MobileShell이 5탭(지휘·현황·승인·프리뷰·설정), 현황 서브스위치, 기본 설정 탭을 렌더한다', () => {
    expect(MOBILE_SHELL_TABS.map((t) => t.id)).toEqual([
      'chat',
      'office',
      'approvals',
      'preview',
      'settings',
    ]);

    const statusHtml = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        hostLabel: 'Main-PC',
        activeProjectName: 'AI-Stro',
        activeTab: 'office',
        activeStatusSubView: 'office2d',
        officeDesks: SAMPLE_DESKS,
        pendingApprovalCount: 4,
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'CARDS'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW'),
      }),
    );

    expect(statusHtml).toContain('지휘');
    expect(statusHtml).toContain('현황');
    expect(statusHtml).toContain('승인');
    expect(statusHtml).toContain('프리뷰');
    expect(statusHtml).toContain('설정');
    expect(statusHtml).toContain('부서 카드');
    expect(statusHtml).toContain('모바일 2D 오피스');
    expect(statusHtml).toContain('🌳 작업 트리');
    expect(statusHtml).toContain('mobile-office-view');
    expect(statusHtml).toContain('>4<');

    const settingsHtml = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        hostLabel: 'Main-PC',
        trustTier: 'trusted',
        activeTab: 'settings',
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'CARDS'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW'),
      }),
    );

    expect(settingsHtml).toContain('mobile-settings-tab');
    expect(settingsHtml).toContain('⚡ 신뢰 기기 · OTP 면제');
    expect(settingsHtml).toContain('연결 해제 / 호스트 전환');
  });

  it('MobileApprovalSheet가 trusted OTP 면제, readonly 잠금, standard OTP 유지를 정확히 분기한다', () => {
    const trustedHtml = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [CRITICAL_APPROVAL],
        trustTier: 'trusted',
        onDecide: () => undefined,
      }),
    );
    expect(trustedHtml).toContain('⚡ 신뢰 기기 · OTP 면제');
    expect(trustedHtml).not.toContain('inputMode="numeric"');
    expect(trustedHtml).not.toContain('Google OTP 필수');

    const readonlyHtml = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [CRITICAL_APPROVAL],
        trustTier: 'readonly',
        onDecide: () => undefined,
      }),
    );
    expect(readonlyHtml).toContain('관제 전용 기기입니다 (메인 PC에서 등급 변경 가능)');
    expect(readonlyHtml).toContain('disabled=""');
    expect(readonlyHtml).not.toContain('inputMode="numeric"');

    const standardHtml = renderToStaticMarkup(
      createElement(MobileApprovalSheet, {
        items: [CRITICAL_APPROVAL],
        trustTier: 'standard',
        onDecide: () => undefined,
      }),
    );
    expect(standardHtml).toContain('Google OTP 필수');
    expect(standardHtml).toContain('inputMode="numeric"');
  });
});

describe('TASK-506 REQ-3 — DEC-33 정적 가드 및 CSS HEX 0건 검증', () => {
  it('신규·수정 모바일 컴포넌트와 NativeChatView에 인라인 style=과 문자열 이벤트가 0건이다', () => {
    const files = [
      '../../src/renderer/components/mobile/MobileOfficeView.tsx',
      '../../src/renderer/components/mobile/MobileDeptChatSheet.tsx',
      '../../src/renderer/components/mobile/MobileSettingsTab.tsx',
      '../../src/renderer/components/mobile/MobileShell.tsx',
      '../../src/renderer/components/mobile/MobileApprovalSheet.tsx',
      '../../src/renderer/components/session/NativeChatView.tsx',
    ];

    for (const rel of files) {
      const src = readFileSync(resolve(__dirname, rel), 'utf8');
      expect(src, rel).not.toMatch(/\sstyle=\{/);
      expect(src, rel).not.toMatch(/\sstyle="/);
      expect(src, rel).not.toMatch(/\son[a-z]+="/i);
    }
  });

  it('v20-remote-mobile.css가 하드코딩 HEX 0건, tokens.css 변수 전용, 가로/세로 미디어 쿼리를 만족한다', () => {
    const cssSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/v20-remote-mobile.css'),
      'utf8',
    );
    const tokensSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/tokens.css'),
      'utf8',
    );

    expect(cssSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const definedVars = new Set(
      Array.from(tokensSrc.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]),
    );
    const usedVars = Array.from(cssSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]);
    expect(usedVars.length).toBeGreaterThan(0);
    for (const variableName of usedVars) {
      expect(definedVars.has(variableName), `미정의 CSS 변수: ${variableName}`).toBe(true);
    }
    expect(cssSrc).toContain('@media (orientation: landscape)');
    expect(cssSrc).toContain('48px');
    expect(cssSrc).toContain('.mobile-office-pixel-room');
    expect(cssSrc).toContain('.mobile-office-pixel-svg');
    expect(cssSrc).toContain('.mobile-office-speech-bubble');
    expect(cssSrc).toContain('.mobile-dept-chat-sheet');
  });
});

describe('TASK-511 — 모바일 2D 오피스 PixelBot 재사용(DEC-565) & 부서 대화창 직접 개입(DEC-564)', () => {
  it('MobileOfficeView가 6-AI 실제 PixelBot SVG와 px-* 픽셀 클래스, 말풍선을 세로/가로 모두 렌더한다', () => {
    const sixAiDesks: readonly MobileOfficeDesk[] = [
      { id: 'd-agy', name: 'Gemini Head', role: 'Head', department: '지휘실', cli: 'agy', status: 'running', speechText: '지휘 중', boostCount: 2 },
      { id: 'd-claude', name: 'Claude', role: 'Body', department: '설계팀', cli: 'claude', status: 'running' },
      { id: 'd-codex', name: 'Codex', role: 'Body', department: '백엔드', cli: 'codex', status: 'waiting' },
      { id: 'd-copilot', name: 'Copilot', role: 'Body', department: 'QA팀', cli: 'copilot', status: 'idle' },
      { id: 'd-deepseek', name: 'DeepSeek', role: 'Body', department: '모바일팀', cli: 'deepseek', status: 'error' },
      { id: 'd-grok', name: 'Grok', role: 'Body', department: '리서치', cli: 'grok', status: 'exhausted' },
    ];

    const portraitHtml = renderToStaticMarkup(
      createElement(MobileOfficeView, { desks: sixAiDesks, orientationMode: 'portrait' }),
    );
    expect(portraitHtml).toContain('<svg');
    expect(portraitHtml).toContain('mobile-office-pixel-room');
    expect(portraitHtml).toContain('mobile-office-pixel-svg');
    expect(portraitHtml).toContain('pixelbot bot-agy tier-fresh working');
    expect(portraitHtml).toContain('pixelbot bot-claude tier-fresh working');
    expect(portraitHtml).toContain('pixelbot bot-codex tier-tired');
    expect(portraitHtml).toContain('pixelbot bot-copilot tier-fresh');
    expect(portraitHtml).toContain('pixelbot bot-deepseek tier-overheated');
    expect(portraitHtml).toContain('pixelbot bot-grok tier-exhausted');
    expect(portraitHtml).toContain('px-');
    expect(portraitHtml).toContain('지휘 중');
    expect(portraitHtml).toContain('승인 대기');
    expect(portraitHtml).toContain('주의!');

    const landscapeHtml = renderToStaticMarkup(
      createElement(MobileOfficeView, { desks: sixAiDesks, orientationMode: 'landscape' }),
    );
    expect(landscapeHtml).toContain('is-orientation-landscape');
    expect(landscapeHtml).toContain('pixelbot bot-deepseek tier-overheated');
    expect(landscapeHtml).toContain('pixelbot bot-grok tier-exhausted');
  });

  it('MobileDeptChatSheet가 대화 로그·헤더·직접 개입 입력창 및 readonly 잠금을 정확히 렌더한다', () => {
    const messages: readonly MobileDeptChatMessage[] = [
      { id: 'm1', role: 'assistant', text: 'TASK-505 테스트 실행 중입니다.', ts: '06:30' },
      { id: 'm2', role: 'user', text: '실패 케이스 먼저 확인해 주세요.', ts: '06:31' },
    ];

    const standardHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: {
          id: 'body-codex',
          name: 'Codex',
          department: '백엔드',
          status: 'running',
          taskId: 'TASK-505',
          cli: 'codex',
        },
        messages,
        trustTier: 'standard',
        onClose: () => undefined,
      }),
    );

    expect(standardHtml).toContain('mobile-dept-chat-sheet');
    expect(standardHtml).toContain('← 오피스로');
    expect(standardHtml).toContain('⏹ 응답 중단');
    expect(standardHtml).toContain('Codex');
    expect(standardHtml).toContain('TASK-505');
    expect(standardHtml).toContain('TASK-505 테스트 실행 중입니다.');
    expect(standardHtml).toContain('실패 케이스 먼저 확인해 주세요.');
    expect(standardHtml).toContain('이 부서에 직접 개입 지시 보내기…');
    expect(standardHtml).not.toContain('관제 전용 기기입니다 (열람만 가능)');

    const readonlyHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: {
          id: 'body-codex',
          name: 'Codex',
          department: '백엔드',
          status: 'running',
          taskId: 'TASK-505',
          cli: 'codex',
        },
        messages: [],
        trustTier: 'readonly',
        onClose: () => undefined,
      }),
    );

    expect(readonlyHtml).toContain('Codex 응답 준비 중');
    expect(readonlyHtml).toContain('관제 전용 기기입니다 (열람만 가능)');
    expect(readonlyHtml).toMatch(/mobile-dept-chat-stop-btn"[^>]*disabled=""/);
    expect(readonlyHtml).toMatch(/mobile-dept-chat-input"[^>]*disabled=""/);
    expect(readonlyHtml).toMatch(/mobile-dept-chat-send-btn"[^>]*disabled=""/);
  });

  it('MobileShell이 initialOpenDeptId 지정 시 부서 대화창 오버레이를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_LAN_STATE,
        hostLabel: 'Main-PC',
        activeTab: 'office',
        activeStatusSubView: 'office2d',
        officeDesks: SAMPLE_DESKS,
        initialOpenDeptId: 'body-codex',
        deptMessagesById: {
          'body-codex': [{ id: 'log-1', role: 'assistant', text: '신뢰 등급 API 검증 완료', ts: '06:40' }],
        },
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'CARDS'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW'),
      }),
    );

    expect(html).toContain('mobile-dept-chat-sheet');
    expect(html).toContain('← 오피스로');
    expect(html).toContain('⏹ 응답 중단');
    expect(html).toContain('신뢰 등급 API 검증 완료');
  });
});
