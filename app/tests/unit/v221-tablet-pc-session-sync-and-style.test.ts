// @vitest-environment node
/**
 * TASK-610: 태블릿 세션 실시간 상태 동기화(서버 `chat:open start:false` 조회 허용 · 병렬 조회) + PC 동일 세션 표기 회귀 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRemoteHostServer } from '../../src/main/remote-host/server';
import { createRemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';
import type { MobileOfficeDesk } from '../../src/renderer/components/mobile/MobileOfficeView';
import { applyChatEventsToSessionStatus } from '../../src/renderer/mobile/mobile-entry';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const read = (p: string) => readFileSync(resolve(__dirname, '../../src', p), 'utf8');
const secret = '42'.repeat(32);

describe('REQ-1: readonly 기기의 chat:open 조회', () => {
  let server: ReturnType<typeof createRemoteHostServer>;
  let baseUrl = '';
  const invoke = vi.fn();

  beforeEach(async () => {
    invoke.mockReset().mockReturnValue({ sessionId: 's1', state: 'BUSY' });
    server = createRemoteHostServer({
      hostId: 'host',
      resolveDeviceSecret: (id: string) => (id === 'reader' ? secret : undefined),
      resolveDeviceTrustTier: () => 'readonly' as const,
      verifyAccessToken: (t: string) => t === 'access',
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke,
      send: () => undefined,
    } as unknown as Parameters<typeof createRemoteHostServer>[0]);
    const address = await server.start();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => { await server.close(); });

  const client = () => createRemoteAistroBridge({
    getEndpoint: async () => ({ url: baseUrl, mode: 'lan', latencyMs: 0 }),
    deviceId: 'reader', deviceSecret: secret,
    getAccessToken: async () => 'access', onAuthExpired: async () => false, onTotpPrompt: async () => null,
  });
  const open = (start: boolean) => client().ipc.invoke('chat:open', {
    projectId: 'p', roleKey: 'role-0', cli: 'claude', role: 'Head',
    selection: { model: 'm', effort: null }, resumeMode: 'auto', start,
  } as never);

  it('start:false 는 통과하고 start:true 는 차단된다', async () => {
    await expect(open(false)).resolves.toMatchObject({ sessionId: 's1' });
    await expect(open(true)).rejects.toBeDefined();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-1: 소스·이벤트 가드', () => {
  const entry = read('renderer/mobile/mobile-entry.tsx');
  it('병렬 조회·visibilitychange·effort 정규화·링크 정리가 있다', () => {
    expect(entry).toContain('Promise.all(order.map');
    expect(entry).toContain("addEventListener('visibilitychange'");
    expect(entry).toContain('effort: role.effort ?? null');
  });
  it('session.bound/exited 를 상태로 반영한다', () => {
    expect(applyChatEventsToSessionStatus({}, {}, 's', [{ type: 'session.bound' }]).statusById.s).toBe('idle');
    expect(applyChatEventsToSessionStatus({}, {}, 's', [{ type: 'session.exited' }]).statusById.s).toBe('error');
  });
});

describe('REQ-2: PC 동일 세션 줄 표기', () => {
  const head: MobileOfficeDesk = { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'agy', cliLabel: 'Gemini', status: 'idle', taskId: null };
  const body: MobileOfficeDesk = { id: 'p:body-1', name: 'Dev', role: 'Body', department: '개발', cli: 'claude', cliLabel: 'Claude', status: 'idle', taskId: null };
  const props: TabletShellProps = {
    theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
    desks: [head, body], projectId: 'proj-1', initialView: 'chat', initialDock: 'inspector',
    sessionStates: { 'p:head': 'BUSY', 'p:body-1': null }, sessionIds: { 'p:head': 's1', 'p:body-1': null },
    onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
    onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
  };
  const html = renderToStaticMarkup(createElement(TabletShell, props));
  it('사이드바 줄은 점 + 부서명 + AI 약어 태그이며 title에 상태 문구가 있다', () => {
    expect(html).toContain('title="Head · 작업 중"');
    expect(html).toContain('title="Dev · 미시작"');
    expect(html).toMatch(/tablet-channel-tag">Ge</);
    expect(html).toMatch(/tablet-channel-tag">Cl</);
    expect(html).toContain('tablet-channel-name');
  });
  it('채팅 헤더·인스펙터에 PC 동일 문구가 보인다', () => {
    expect(html).toMatch(/class="tablet-chat-status"[^>]*>.*작업 중/);
    expect(html.slice(html.indexOf('tablet-inspector-profile'))).toContain('작업 중');
  });
  it('CSS는 DEC-33(인라인 style·HEX 0)을 지킨다', () => {
    const css = read('renderer/styles/v21-tablet.css');
    const added = css.slice(css.indexOf('PC OrgSidebar 동일 세션 줄'));
    expect(added).toContain('.tablet-channel-btn');
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(added).toContain('prefers-reduced-motion');
  });
});
