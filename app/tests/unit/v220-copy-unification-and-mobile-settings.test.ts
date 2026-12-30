/**
 * TASK-597 회귀 TDD:
 * 1. Q-413 1안 PC·모바일 용어 통일 (i18n.ts · SessionStage.tsx · MobileShell.tsx · MobileDeptChatSheet.tsx)
 * 2. Q-414 2안 모바일 설정 탭 클라이언트 설정(앱 버전 v2.2.1 · 새 메시지 자동 스크롤) 및 PC 원격 설정 슬롯(pcSettingsSlot)
 * 3. DEC-33 인라인 style= · 하드코딩 HEX 0건 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { t } from '../../src/renderer/logic/i18n';
import {
  MOBILE_SHELL_TABS,
  MobileShell,
} from '../../src/renderer/components/mobile/MobileShell';
import {
  MobileDeptChatSheet,
  type MobileDeptChatDepartment,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import {
  MOBILE_APP_VERSION,
  MobileSettingsTab,
} from '../../src/renderer/components/mobile/MobileSettingsTab';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (relPath: string) => readFileSync(resolve(APP_ROOT, relPath), 'utf8');

const CONNECTED_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { mode: 'lan', url: 'https://192.168.0.10:3456', latencyMs: 12 },
  lastSeq: 1,
  reconnectAttempt: 0,
  lastError: null,
};

const SAMPLE_DEPT: MobileDeptChatDepartment = {
  id: 'proj-1:body-1',
  name: 'UI·프론트엔드팀',
  department: 'UI·프론트엔드팀',
  status: 'running',
  taskId: 'TASK-597',
  cli: 'agy',
};

describe('TASK-597 REQ-1 — PC 용어 통일 (i18n.ts · SessionStage.tsx)', () => {
  it('i18n.ts 한국어 사전의 사이드바 용어가 Q-413 1안으로 통일되고 유지 항목은 보존된다', () => {
    expect(t('ko', 'sidebar.office')).toBe('2D 오피스');
    expect(t('ko', 'sidebar.officeShort')).toBe('2D 오피스');
    expect(t('ko', 'sidebar.group.head')).toBe('지휘실 (Head)');
    expect(t('ko', 'sidebar.library')).toBe('라이브러리');
    expect(t('ko', 'sidebar.group.body')).toBe('실무 부서 (Body)');
  });

  it('SessionStage.tsx 응답 멈춤 버튼이 "■ 응답 중단"으로 통일된다', () => {
    const src = readApp('src/renderer/components/session/SessionStage.tsx');
    expect(src).toContain("interrupting ? '■ 중단 중…' : '■ 응답 중단'");
    expect(src).not.toContain("interrupting ? '■ 중단 중…' : '■ 중단'");
  });
});

describe('TASK-597 REQ-2 — 모바일 용어 통일 (MobileShell.tsx · MobileDeptChatSheet.tsx)', () => {
  it('MobileShell 현황 서브탭은 "부서 카드"·"🌳 작업 트리" 2탭이며 기본은 2D 오피스를 표시한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_STATE,
        hostLabel: 'Main-PC',
        activeTab: 'office',
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'chat'),
        officeTreeSlot: createElement('div', null, 'CARD_TREE_SLOT'),
        officeViewSlot: createElement('div', null, 'OFFICE_2D_SLOT'),
        approvalsSlot: createElement('div', null, 'approvals'),
        previewSlot: createElement('div', null, 'preview'),
      }),
    );

    const switchBlock = html.slice(html.indexOf('aria-label="현황 보기 전환"'), html.indexOf('OFFICE_2D_SLOT'));
    expect(switchBlock).toContain('>부서 카드<');
    expect(switchBlock).toContain('>🌳 작업 트리<');
    expect(switchBlock).not.toContain('🏢 2D 오피스');
    expect(html).toContain('OFFICE_2D_SLOT');
    expect(html).not.toContain('CARD_TREE_SLOT');
    expect(html).toContain('E-STOP');
    expect(MOBILE_SHELL_TABS.find((tab) => tab.id === 'office')?.label).toBe('현황');
    expect(MOBILE_SHELL_TABS.find((tab) => tab.id === 'preview')?.label).toBe('프리뷰');

    const cardModeHtml = renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState: CONNECTED_STATE,
        hostLabel: 'Main-PC',
        activeTab: 'office',
        deptCardDisplayMode: 'cards',
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        chatSlot: createElement('div', null, 'chat'),
        officeTreeSlot: createElement('div', null, 'CARD_TREE_SLOT'),
        officeViewSlot: createElement('div', null, 'OFFICE_2D_SLOT'),
        approvalsSlot: createElement('div', null, 'approvals'),
        previewSlot: createElement('div', null, 'preview'),
      }),
    );
    expect(cardModeHtml).toContain('CARD_TREE_SLOT');
    expect(cardModeHtml).not.toContain('OFFICE_2D_SLOT');
  });

  it('MobileDeptChatSheet 상단 중단 버튼은 "⏹ 응답 중단"을 표시한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: SAMPLE_DEPT,
        messages: [],
        onClose: () => undefined,
      }),
    );

    expect(html).toContain('⏹ 응답 중단');
    expect(html).not.toContain('⏹ 턴 중단');
  });
});

describe('TASK-597 REQ-3 — 모바일 설정 탭 클라이언트 설정 · pcSettingsSlot · DEC-33', () => {
  it('MobileSettingsTab은 앱 버전(v2.6.1)과 새 메시지 자동 스크롤 기본 ON(true)을 렌더하고 pcSettingsSlot 미전달 시 빈 블록을 렌더하지 않는다', () => {
    expect(MOBILE_APP_VERSION).toBe('v1.1.0');
    const html = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: CONNECTED_STATE,
        hostLabel: 'Main-PC',
        onDisconnectHost: () => undefined,
      }),
    );

    expect(html).toContain('클라이언트 설정');
    expect(html).toContain('앱 버전');
    expect(html).toContain('v2.6.1');
    expect(html).toContain('새 메시지 자동 스크롤');
    expect(html).toContain('부서 카드 표시 방식');
    expect(html).toMatch(/aria-pressed="true"[^>]*>2D 오피스</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>부서 카드</);
    expect(html).toMatch(/aria-checked="true"[^>]*>켜짐</);
    expect(html).not.toContain('mobile-settings-pc-slot');
  });

  it('MobileSettingsTab은 autoScroll=false와 pcSettingsSlot 전달 시 정확히 반영한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: CONNECTED_STATE,
        hostLabel: 'Main-PC',
        autoScroll: false,
        pcSettingsSlot: createElement('article', { className: 'mobile-settings-card' }, '메인 PC 원격 설정 섹션'),
        onDisconnectHost: () => undefined,
      }),
    );

    expect(html).toMatch(/aria-checked="false"[^>]*>꺼짐</);
    expect(html).toContain('mobile-settings-pc-slot');
    expect(html).toContain('메인 PC 원격 설정 섹션');
  });

  it('mobile-entry.tsx는 autoScroll·deptCardDisplayMode 상태를 localStorage에 저장·복원해 MobileShell에 연결한다', () => {
    const entrySrc = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entrySrc).toContain('aistro.mobile.autoScroll');
    expect(entrySrc).toContain('autoScroll={autoScroll}');
    expect(entrySrc).toContain('onAutoScrollChange={handleAutoScrollChange}');
    expect(entrySrc).toContain('aistro.mobile.deptCardDisplayMode');
    expect(entrySrc).toContain('deptCardDisplayMode={deptCardDisplayMode}');
    expect(entrySrc).toContain('onDeptCardDisplayModeChange={handleDeptCardDisplayModeChange}');
  });

  it('수정 대상 모바일 컴포넌트와 CSS는 DEC-33 인라인 style= 및 하드코딩 HEX가 0건이다', () => {
    for (const relPath of [
      'src/renderer/components/mobile/MobileSettingsTab.tsx',
      'src/renderer/components/mobile/MobileShell.tsx',
      'src/renderer/components/mobile/MobileDeptChatSheet.tsx',
    ]) {
      const src = readApp(relPath);
      expect(src).not.toMatch(/\bstyle\s*=/);
      expect(src).not.toContain('dangerouslySetInnerHTML');
    }

    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    expect(css).toContain('.mobile-settings-version');
    expect(css).toContain('.mobile-settings-pc-slot');
    expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  });
});
