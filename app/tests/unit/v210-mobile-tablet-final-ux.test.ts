import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, ProjectSummary, RemoteEmulatorFrameDto } from '../../contracts/ipc-channels';
import { MobileSettingsTab } from '../../src/renderer/components/mobile/MobileSettingsTab';
import { formatRemoteStatusLabel } from '../../src/renderer/components/remote/RemoteStatusBanner';
import type { RemoteConnectionState, ResolvedEndpoint } from '../../src/renderer/remote';
import type { RemotePairedCredentials } from '../../src/renderer/remote/remote-session';
import {
  applyChatEventsToDeptMessages, createCredentialKeeper, createMobileRemoteConnection, loadDeskChat,
  mapChatHistoryToMobileMessages, mapSessionsToDesks, mergeMobileMessages, projectMessagesToDesks, sendDeskChat,
} from '../../src/renderer/mobile/mobile-entry';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';
import { createEmulatorFrameSink } from '../../src/renderer/tablet/tablet-entry';

const read = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8');
const connected = (mode: ResolvedEndpoint['mode']): RemoteConnectionState => ({
  status: 'connected', endpoint: { url: 'http://100.64.10.11:48712', mode, latencyMs: 11.6 },
  lastSeq: 0, reconnectAttempt: 0, lastError: null,
});
const credentials: RemotePairedCredentials = {
  hostId: 'host', deviceId: 'device', deviceSecret: 'a'.repeat(64), accessToken: 'old-access', refreshToken: 'old-refresh',
  baseUrl: 'http://192.168.0.10:48712', lanUrl: 'http://192.168.0.10:48712',
};
const project = {
  id: 'p', name: 'P', roles: [
    { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'm', effort: 'medium' },
    { rank: 'Body', dept: 'UI', cli: 'claude', model: 's', effort: 'high' },
  ],
} as unknown as ProjectSummary;

afterEach(() => vi.unstubAllGlobals());

describe('REQ-1 연결 표기 · 로그아웃', () => {
  it('Tailscale 연결을 Cloudflare 터널과 구분해 표기한다', () => {
    expect(formatRemoteStatusLabel(connected('tailscale'))).toBe('Tailscale VPN (12ms)');
    expect(formatRemoteStatusLabel(connected('lan'))).toBe('LAN 직결 (12ms)');
    expect(formatRemoteStatusLabel(connected('quick-tunnel'))).toBe('Cloudflare 터널 (12ms)');
  });

  it('모바일 설정에 로그아웃 버튼과 설명을 표시한다', () => {
    const html = renderToStaticMarkup(createElement(MobileSettingsTab, {
      connectionState: connected('lan'), onDisconnectHost: () => undefined,
    }));
    expect(html).toContain('로그아웃 · 다른 PC 연결</button>');
    expect(html).toContain('저장된 연결 정보를 지우고 다른 PC·다른 방식으로 다시 로그인합니다');
  });
});

describe('REQ-1 저장된 자격 증명 수명', () => {
  function memoryStore() {
    let value: RemotePairedCredentials | null = null;
    return {
      load: vi.fn(async () => value),
      save: vi.fn(async (next: RemotePairedCredentials) => { await Promise.resolve(); value = next; return true; }),
      clear: vi.fn(async () => { value = null; }),
    };
  }

  it('로그아웃 뒤 늦게 끝난 토큰 갱신이 자격 증명을 되살리지 않는다', async () => {
    const store = memoryStore();
    const keeper = createCredentialKeeper(store);
    const session = keeper.begin();
    const pending = keeper.save(session, credentials);
    const cleared = keeper.clear();
    await keeper.save(session, { ...credentials, accessToken: 'late' });
    await Promise.all([pending, cleared]);
    expect(await store.load()).toBeNull();
  });

  it('수동 페어링이 시작되면 부팅 복원은 현재 세션이 아니다', () => {
    const keeper = createCredentialKeeper(memoryStore());
    const boot = keeper.begin();
    const manual = keeper.begin();
    expect(keeper.isCurrent(boot)).toBe(false);
    expect(keeper.isCurrent(manual)).toBe(true);
  });

  it('저장 실패가 연결을 막지 않는다', async () => {
    const store = { ...memoryStore(), save: vi.fn(async () => { throw new Error('keystore'); }) };
    const keeper = createCredentialKeeper(store);
    await expect(keeper.save(keeper.begin(), credentials)).resolves.toBe(false);
  });

  function host(refreshStatus: number | 'offline') {
    let refreshes = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        refreshes += 1;
        if (refreshStatus === 'offline') throw new TypeError('Failed to fetch');
        return new Response(refreshStatus === 200
          ? JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' }) : '{}', { status: refreshStatus });
      }
      if (url.includes('/ipc/invoke/')) {
        const auth = (init?.headers as Record<string, string>).Authorization;
        return auth === 'Bearer new-access'
          ? new Response(JSON.stringify({ ok: true, data: { items: [] } })) : new Response('{}', { status: 401 });
      }
      return new Response('', { status: 404 });
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, refreshes: () => refreshes };
  }

  it('동시에 만료된 호출은 갱신 토큰을 한 번만 쓰고 교체된 토큰을 알린다', async () => {
    const pc = host(200);
    const onCredentialsUpdated = vi.fn();
    const { bridge } = createMobileRemoteConnection(credentials, { fetchImpl: pc.fetchImpl, onCredentialsUpdated });
    await Promise.all([bridge.ipc.invoke('queue:list', {}), bridge.ipc.invoke('queue:list', {})]);
    expect(pc.refreshes()).toBe(1);
    expect(onCredentialsUpdated).toHaveBeenCalledExactlyOnceWith(
      { ...credentials, accessToken: 'new-access', refreshToken: 'new-refresh' });
  });

  it.each([[401, 1], [404, 1], [423, 0], [502, 0], ['offline', 0]] as const)(
    '갱신 응답 %s이면 세션 폐기 알림은 %i회다', async (status, times) => {
      const onSessionRevoked = vi.fn();
      const { bridge } = createMobileRemoteConnection(credentials, { fetchImpl: host(status).fetchImpl, onSessionRevoked });
      await expect(bridge.ipc.invoke('queue:list', {})).rejects.toThrow();
      expect(onSessionRevoked).toHaveBeenCalledTimes(times);
    });
});

describe('REQ-2 기존 대화 내역', () => {
  const id = (seq: number) => JSON.stringify(['live', seq]);
  const items = [
    { kind: 'user', id: id(1), at: '2026-12-24T00:00:01Z', turnId: 't', text: '안녕', origin: 'user' },
    { kind: 'thinking', id: id(2), at: '2026-12-24T00:00:02Z', turnId: 't', text: '생각', summarized: false },
    { kind: 'assistant', id: id(3), at: '2026-12-24T00:00:03Z', turnId: 't', markdown: '답변\n<!-- PREVIEW: a.html -->' },
    { kind: 'assistant', id: id(4), at: '2026-12-24T00:00:04Z', turnId: 't', markdown: '<!-- PREVIEW: a.html -->' },
  ];

  it('사용자·AI·생각 항목을 변환하고 마커·빈 항목·중복 id를 제거한다', () => {
    const expected = [
      { id: id(1), role: 'user', text: '안녕', origin: 'user', ts: '2026-12-24T00:00:01Z' },
      { id: id(3), role: 'assistant', text: '답변', rawText: '답변\n<!-- PREVIEW: a.html -->', ts: '2026-12-24T00:00:03Z', thinkingText: '생각' },
    ];
    expect(mapChatHistoryToMobileMessages({ items: [...items, items[0]] })).toEqual(expected);
    expect(mapChatHistoryToMobileMessages(items)).toEqual(expected);
    expect(mapChatHistoryToMobileMessages(null)).toEqual([]);
    expect(mapChatHistoryToMobileMessages({ items: [null, 1, { kind: 'user' }] })).toEqual([]);
  });

  it('실시간 메시지를 id와 내용으로 중복 제거하되 반복 발화는 남긴다', () => {
    const history = mapChatHistoryToMobileMessages(items);
    const merged = mergeMobileMessages(history, [
      { id: id(3), role: 'assistant', text: '답변' },
      { id: 'local-1', role: 'user', text: '안녕' },
      { id: 'local-2', role: 'user', text: '안녕' },
      { id: 'old', role: 'user', text: '이전', ts: '2026-12-23T00:00:00Z' },
    ]);
    expect(merged.map((message) => message.id)).toEqual(['old', id(1), id(3), 'local-2']);
  });

  it('text.delta를 messageId별로 이어 붙이고 사고·도구 출력은 숨기며 기록과 같은 id를 쓴다', () => {
    const state = applyChatEventsToDeptMessages({}, 'live', [
      { type: 'user.message', sessionId: 'live', seq: 1, text: '안녕' },
      { type: 'thinking.delta', seq: 2, messageId: 'm0', turnId: 't', delta: '비공개' },
      { type: 'text.delta', seq: 3, messageId: 'm1', turnId: 't', delta: '답' },
      { type: 'tool.delta', seq: 4, turnId: 't', delta: 'stdout' },
      { type: 'text.delta', seq: 5, messageId: 'm1', turnId: 't', delta: ' ' },
      { type: 'text.delta', seq: 6, messageId: 'm1', turnId: 't', delta: '변' },
      { type: 'text.delta', seq: 7, messageId: 'm2', turnId: 't', delta: '다음' },
    ]);
    expect(state.live?.map(({ id: key, role, text }) => [key, role, text])).toEqual([
      [id(1), 'user', '안녕'], [id(3), 'assistant', '답 변'], [id(7), 'assistant', '다음'],
    ]);
  });

  it('호스트 세션 ID의 실시간 대화를 부서 카드 ID로 합친다', () => {
    const links = { 'p:role-1': 'live' };
    expect(mapSessionsToDesks([project], links)).toEqual({ live: 'p:body-1' });
    const view = projectMessagesToDesks(project, links,
      { 'p:role-1': [{ id: 'h', role: 'user', text: '기록' }] }, { live: [{ id: 'n', role: 'assistant', text: '새 답' }] });
    expect(view['p:body-1']?.map((message) => message.id)).toEqual(['h', 'n']);
  });

  function ipcWith(handler: (channel: string, request: Record<string, unknown>) => unknown) {
    const invoke = vi.fn(async (channel: string, request: Record<string, unknown>) => handler(channel, request));
    return { ipc: { invoke } as unknown as AiStroIpcBridge, invoke };
  }

  it('계약의 projectId·roleKey로 기록을 읽고 대화가 적으면 이전 쪽을 이어 읽는다', async () => {
    const { ipc, invoke } = ipcWith((_channel, { beforeItemId }) => beforeItemId === null
      ? { items: [items[1], items[2]], hasMore: true } : { items: [items[0]], hasMore: false });
    const result = await loadDeskChat(ipc, 'p', 'role-1');
    expect(result?.messages.map((message) => message.text)).toEqual(['안녕', '답변']);
    expect(invoke.mock.calls).toEqual([
      ['chat:history', { projectId: 'p', roleKey: 'role-1', beforeItemId: null, limit: 200 }],
      ['chat:history', { projectId: 'p', roleKey: 'role-1', beforeItemId: id(2), limit: 200 }],
    ]);
  });

  it('기록 조회 오류는 던지지 않고 null로 알려 기존 화면을 지우지 않게 한다', async () => {
    const { ipc } = ipcWith(() => { throw new Error('offline'); });
    await expect(loadDeskChat(ipc, 'p', 'role-0')).resolves.toBeNull();
  });

  it('살아 있는 세션으로 보내고, 세션이 끝났으면 같은 대화를 이어 연 뒤 한 번 다시 보낸다', async () => {
    const { ipc, invoke } = ipcWith((channel, request) => channel === 'chat:open'
      ? { sessionId: 'next', error: null, items: [] }
      : request.sessionId === 'next' ? { accepted: true, turnId: 't' } : { accepted: false, reason: 'exited' });
    const onSession = vi.fn();
    await sendDeskChat(ipc, project, 'p:body-1', 'dead', '계속', onSession);
    expect(onSession).toHaveBeenLastCalledWith('next');
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['chat:send', 'chat:open', 'chat:send']);
    expect(invoke.mock.calls[1]?.[1]).toEqual({
      projectId: 'p', roleKey: 'role-1', cli: 'claude', role: 'Body',
      selection: { model: 's', effort: 'high' }, resumeMode: 'auto', start: true,
    });
  });

  it('거부된 전송은 이유를 던지고 다시 보내지 않는다', async () => {
    const { ipc, invoke } = ipcWith(() => ({ accepted: false, reason: 'busy' }));
    await expect(sendDeskChat(ipc, project, 'p:head', 'live', 'x', vi.fn())).rejects.toThrow('busy');
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-2 태블릿 단독 제어 · 에뮬레이터', () => {
  const noop = vi.fn();
  const base: TabletShellProps = {
    theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '연결됨',
    onTheme: noop, onProject: noop, onChat: async () => undefined, onInterrupt: async () => undefined, onApproval: noop,
    onEstop: noop, onPreview: noop, onEmulator: noop, onDisconnect: noop,
    onToggleCommander: noop, onStartEmulatorMirror: noop, onStopEmulatorMirror: noop, onEmulatorKey: noop,
  };
  const render = (patch: Partial<TabletShellProps>) => renderToStaticMarkup(createElement(TabletShell, { ...base, ...patch }));
  const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? '';

  it('제어 모드 배지와 전환 버튼을 표시한다', () => {
    const shared = render({});
    expect(shared).toContain('>공동 제어</span>');
    expect(button(shared, '🔒 단독 제어')).not.toContain('disabled');
    const exclusive = render({ commanderMode: 'exclusive', commanderHolderLabel: '이 태블릿' });
    expect(exclusive).toContain('🔒 단독 제어 중 · 이 태블릿');
    expect(button(exclusive, '🤝 공동 제어로 전환')).not.toBe('');
  });

  it.each([{ trust: 'readonly' }, { connected: false }, { commanderBusy: true }, { onToggleCommander: undefined }] as const)(
    '%o이면 제어 전환을 잠근다', (patch) => {
      expect(button(render(patch), '🔒 단독 제어')).toContain('disabled');
    });

  const dock = { initialDock: 'emulator', emulatorRunning: true, emulatorMode: 'scrcpy' } as const;
  it('원격 프레임과 조작 버튼을 표시한다', () => {
    const html = render({ ...dock, emulatorFrameUrl: 'data:image/png;base64,AAAA' });
    expect(html).toMatch(/<img[^>]+src="data:image\/png;base64,AAAA"/);
    for (const label of ['뒤로', '홈', '최근', '⏹ 중지']) expect(button(html, label), label).not.toContain('disabled');
    expect(button(html, '▶ 스트림 시작')).toContain('disabled');
    expect(html).not.toMatch(/\sstyle=/);
  });

  it('readonly와 보기 전용 모드는 조작을 잠근다', () => {
    for (const label of ['뒤로', '홈', '최근', '⏹ 중지']) {
      expect(button(render({ ...dock, trust: 'readonly' }), label), label).toContain('disabled');
    }
    expect(button(render({ ...dock, emulatorMode: 'screencap' }), '홈')).toContain('disabled');
    expect(button(render({ initialDock: 'emulator', trust: 'readonly' }), '▶ 스트림 시작')).toContain('disabled');
  });

  it('설정 화면 맨 아래에 로그아웃 버튼과 설명을 표시한다', () => {
    const html = render({ initialView: 'settings', connected: false });
    expect(button(html, '로그아웃 · 다른 PC 연결')).not.toContain('disabled');
    expect(html).toContain('저장된 연결 정보를 지우고');
  });

  const frame = (patch: Partial<RemoteEmulatorFrameDto>): RemoteEmulatorFrameDto => ({
    serial: 'emulator-5554', format: 'png', width: 1, height: 1, dataBase64: 'AAAA', at: 1, ...patch,
  });
  it('PNG·JPEG 프레임을 data URL로 바꾼다', () => {
    const onUrl = vi.fn();
    const sink = createEmulatorFrameSink(onUrl, vi.fn());
    sink.push(frame({}));
    sink.push(frame({ format: 'jpeg' }));
    expect(onUrl.mock.calls).toEqual([['data:image/png;base64,AAAA'], ['data:image/jpeg;base64,AAAA']]);
    sink.close();
    sink.push(frame({}));
    expect(onUrl).toHaveBeenCalledTimes(2);
  });

  it('H.264 디코더가 없으면 한 번만 안내한다', () => {
    vi.stubGlobal('VideoDecoder', undefined);
    const onError = vi.fn();
    const sink = createEmulatorFrameSink(vi.fn(), onError);
    sink.push(frame({ format: 'h264', isConfig: true }));
    sink.push(frame({ format: 'h264', isKeyFrame: true }));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('H.264 설정을 해석할 수 없으면 빈 화면으로 두지 않고 안내한다', () => {
    vi.stubGlobal('VideoDecoder', class {});
    const onError = vi.fn();
    const sink = createEmulatorFrameSink(vi.fn(), onError);
    sink.push(frame({ format: 'h264', isConfig: true }));
    sink.push(frame({ format: 'h264', isKeyFrame: true }));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('H.264는 설정 프레임과 키프레임을 합쳐 풀고 디코딩 결과를 JPEG로 표시한다', () => {
    const decoded: { type: string; data: Uint8Array }[] = [];
    let output: (value: unknown) => void = () => undefined;
    vi.stubGlobal('EncodedVideoChunk', class { constructor(init: object) { Object.assign(this, init); } });
    vi.stubGlobal('VideoDecoder', class {
      state = 'unconfigured';
      constructor(init: { output: typeof output }) { output = init.output; }
      configure() { this.state = 'configured'; }
      decode(chunk: { type: string; data: Uint8Array }) { decoded.push(chunk); }
      close() { this.state = 'closed'; }
    });
    vi.stubGlobal('document', { createElement: () => ({
      width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }), toDataURL: () => 'data:image/jpeg;base64,ZZ',
    }) });
    const onUrl = vi.fn();
    const sink = createEmulatorFrameSink(onUrl, vi.fn());
    const config = btoa(String.fromCharCode(0, 0, 0, 1, 0x67, 0x42, 0, 0x1f));
    sink.push(frame({ format: 'h264', dataBase64: btoa('d') }));
    sink.push(frame({ format: 'h264', isConfig: true, dataBase64: config }));
    sink.push(frame({ format: 'h264', dataBase64: btoa('d') }));
    sink.push(frame({ format: 'h264', isKeyFrame: true, dataBase64: btoa('k') }));
    sink.push(frame({ format: 'h264', dataBase64: btoa('d') }));
    expect(decoded.map(({ type, data }) => [type, data.length])).toEqual([['key', 9], ['delta', 1]]);
    const close = vi.fn();
    output({ displayWidth: 2, displayHeight: 3, close });
    expect(onUrl).toHaveBeenCalledWith('data:image/jpeg;base64,ZZ');
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('REQ-3 실배선 · DEC-33 정적 가드', () => {
  it('두 진입점이 보안 저장소 복원·저장·삭제와 대화 기록을 배선한다', () => {
    for (const path of ['mobile/mobile-entry.tsx', 'tablet/tablet-entry.tsx']) {
      const source = read(path);
      expect(source, path).toContain('createNativeSecureCredentialStore()');
      for (const call of ['keeper.load()', 'keeper.save(', 'keeper.clear()', 'useDeskSessions(']) expect(source, path).toContain(call);
      for (const secret of ['deviceSecret', 'accessToken', 'refreshToken']) {
        expect(source, path).not.toMatch(new RegExp(`localStorage[^\\n]*${secret}`));
      }
    }
    expect(read('mobile/mobile-entry.tsx')).toContain("'chat:history'");
  });

  it('태블릿이 단독 제어와 에뮬레이터 IPC를 배선한다', () => {
    const source = read('tablet/tablet-entry.tsx');
    for (const channel of ['remote-host:commander-lease', 'remote-host:emulator-mirror', 'remote-host:emulator-frame']) {
      expect(source).toContain(`'${channel}'`);
    }
    // 메인 PC 전용 채널이라 원격 호출이 항상 거부된다.
    expect(source).not.toContain("'android-emulator:status'");
  });

  it('인라인 스타일과 HEX 색이 없다', () => {
    for (const path of ['mobile/mobile-entry.tsx', 'tablet/tablet-entry.tsx', 'tablet/TabletShell.tsx',
      'components/mobile/MobileSettingsTab.tsx', 'components/remote/RemoteStatusBanner.tsx']) {
      expect(read(path), path).not.toMatch(/\bstyle\s*=/);
      expect(read(path), path).not.toContain('dangerouslySetInnerHTML');
    }
    for (const path of ['styles/v21-tablet.css', 'styles/v20-remote-mobile.css']) {
      expect(read(path), path).not.toMatch(/#[\da-f]{3,8}\b/i);
    }
  });
});
