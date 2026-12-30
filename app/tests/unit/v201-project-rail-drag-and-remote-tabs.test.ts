import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { findOverlappingRemoteProject, mapRemoteProjectsForRail } from '../../src/renderer/App';
import { ProjectRail } from '../../src/renderer/components/shell/ProjectRail';
import { DEMO_PROJECTS } from '../../src/renderer/data/demo';
import { BOOTSTRAP_MODE_STORAGE_KEY } from '../../src/renderer/remote/bootstrap-mode';
import {
  PROJECT_ORDER_STORAGE_KEY,
  applyProjectOrder,
  loadProjectOrder,
  moveProjectIdByDelta,
  reorderProjectIds,
  saveProjectOrder,
} from '../../src/renderer/logic/project-order';

describe('데스크톱 원격 인증 세션', () => {
  it('공용 모듈을 가져올 때 DOM에 접근하지 않는다', async () => {
    const getElementById = vi.fn();
    const add = vi.fn();
    vi.resetModules();
    vi.stubGlobal('document', { getElementById, documentElement: { classList: { add } } });
    try {
      await import('../../src/renderer/remote/remote-session');
      expect(getElementById).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('페어링과 토큰 갱신을 메모리에서 수행하고 종료 시 인증을 소거한다', async () => {
    const localStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', localStorage);
    try {
      const { createDesktopRemoteSession, pairWithRemoteHost } = await import('../../src/renderer/remote/remote-session');
      const { sha256HexWebCrypto } = await import('../../src/renderer/remote/crypto-web');
      const deviceSecret = '22'.repeat(32);
      const health = { hostId: (await sha256HexWebCrypto('host')).slice(0, 16) };
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({
          deviceId: 'desktop', deviceSecret, accessToken: 'access-1', refreshToken: 'refresh-1',
        }))
        .mockResolvedValueOnce(Response.json(health))
        .mockResolvedValueOnce(Response.json({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
      const deps = { fetchImpl };
      const credentials = await pairWithRemoteHost({
        mode: 'qr',
        deviceName: '노트북',
        totpCode: '654321',
        qrPayload: {
          v: 1, hostId: 'host', pairSessionId: 'pair-session', pairCode: '123456',
          pairSecret: '11'.repeat(32), lanUrl: 'http://127.0.0.1:8631',
        },
      }, deps);
      const [exchangeUrl, exchangeOptions] = fetchImpl.mock.calls[0]!;
      expect(exchangeUrl).toBe('http://127.0.0.1:8631/api/v1/pair/exchange');
      expect(exchangeOptions?.headers).toHaveProperty('X-AIStro-Signature');
      expect(JSON.parse(String(exchangeOptions?.body))).toMatchObject({
        pairCode: '123456', platform: 'remote-desktop',
      });
      const onCredentialsUpdated = vi.fn();
      const { auth, clear } = createDesktopRemoteSession(credentials, { ...deps, onCredentialsUpdated });
      expect(await auth.getAccessToken()).toBe('access-1');
      expect(await Promise.all([auth.onAuthExpired(), auth.onAuthExpired()])).toEqual([true, true]);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(fetchImpl.mock.calls[1]?.[0]).toBe('http://127.0.0.1:8631/api/v1/health');
      expect(fetchImpl.mock.calls[2]?.[0]).toBe('http://127.0.0.1:8631/api/v1/auth/refresh');
      expect(await auth.getAccessToken()).toBe('access-2');
      expect(onCredentialsUpdated).toHaveBeenCalledTimes(1);
      expect(onCredentialsUpdated).toHaveBeenCalledWith({
        ...credentials, accessToken: 'access-2', refreshToken: 'refresh-2',
      });
      fetchImpl
        .mockResolvedValueOnce(Response.json(health))
        .mockResolvedValueOnce(Response.json({ accessToken: 'access-3', refreshToken: 'refresh-3' }));
      const pendingRefresh = auth.onAuthExpired();
      clear();
      expect(await pendingRefresh).toBe(false);
      expect(onCredentialsUpdated).toHaveBeenCalledTimes(1);
      await expect(auth.getAccessToken()).rejects.toThrow('종료');
      await expect(auth.signRequest?.('POST', '/api/v1/invoke', 1, 'nonce', 'hash')).rejects.toThrow('종료');
      expect(await auth.onAuthExpired()).toBe(false);
      const storedKeys = localStorage.setItem.mock.calls.map((call) => call[0]);
      expect(storedKeys).toEqual(['aistro:remote-client-instance-id']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('재시작한 데스크톱에서 페어링 버튼을 제공하고 로컬 전환이 인증 정리를 호출한다', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === BOOTSTRAP_MODE_STORAGE_KEY
        ? JSON.stringify({ mode: 'remote', meta: { hostId: 'host', deviceId: 'desktop', deviceName: '노트북' } })
        : null,
    });
    try {
      const { App } = await import('../../src/renderer/App');
      expect(renderToStaticMarkup(createElement(App))).toContain('원격 호스트 연결');
      const source = readFileSync('src/renderer/App.tsx', 'utf8');
      const logout = source.slice(source.indexOf('const switchToLocal'), source.indexOf('const submitRemotePairing'));
      expect(logout).toContain('pairedSession.current?.clear()');
      expect(logout).toContain('setPairedRemoteAuth(null)');
      expect(logout).toContain("ipc.invoke('remote-client:session-clear', {})");
      expect(logout).toContain('clearRemoteMode()');
      expect(source).toContain('onSwitchToLocal={switchToLocal}');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('6자리 코드만 제출하면 교환 요청 없이 QR 입력 안내를 반환한다', async () => {
    const { pairWithRemoteHost } = await import('../../src/renderer/remote/remote-session');
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(pairWithRemoteHost({
      mode: 'manual', deviceName: '노트북', totpCode: '654321',
      hostUrl: 'http://127.0.0.1:8631', pairCode: '123456',
    }, { fetchImpl })).rejects.toThrow('QR 데이터');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('프로젝트 순서 저장과 이동', () => {
  const ids = ['a', 'b', 'c'];

  it('중복을 제거해 저장하고 저장된 배열을 읽는다', () => {
    const setItem = vi.fn();
    saveProjectOrder(['a', 'a', 'b'], { setItem });
    expect(setItem).toHaveBeenCalledWith(PROJECT_ORDER_STORAGE_KEY, '["a","b"]');
    const getItem = vi.fn(() => '["b","a"]');
    expect(loadProjectOrder({ getItem })).toEqual(['b', 'a']);
    expect(getItem).toHaveBeenCalledWith(PROJECT_ORDER_STORAGE_KEY);
  });

  it.each(['{', '{}', '["a",1]', 'null'])('잘못된 저장값 %s에서 빈 배열을 반환한다', (raw) => {
    expect(loadProjectOrder({ getItem: () => raw })).toEqual([]);
  });

  it('저장소 접근 실패를 처리한다', () => {
    const unavailable = () => { throw new Error('storage unavailable'); };
    expect(loadProjectOrder({ getItem: unavailable })).toEqual([]);
    expect(() => saveProjectOrder(ids, { setItem: unavailable })).not.toThrow();
    expect(loadProjectOrder(null)).toEqual([]);
  });

  it('삭제된 ID와 중복 순서를 건너뛰고 새 프로젝트의 상대 순서를 보존한다', () => {
    expect(applyProjectOrder(ids.map((id) => ({ id })), ['c', 'missing', 'c']).map(({ id }) => id))
      .toEqual(['c', 'a', 'b']);
  });

  it('대상의 앞과 뒤로 이동하고 잘못된 이동은 원본을 반환한다', () => {
    expect(reorderProjectIds(ids, 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(reorderProjectIds(ids, 'a', 'b', 'after')).toEqual(['b', 'a', 'c']);
    expect(reorderProjectIds(ids, 'a', 'a')).toBe(ids);
    expect(reorderProjectIds(ids, 'a', 'missing')).toBe(ids);
    expect(reorderProjectIds(ids, 'missing', 'a')).toBe(ids);
  });

  it('한 칸씩 이동하고 목록 경계를 지킨다', () => {
    expect(moveProjectIdByDelta(ids, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveProjectIdByDelta(ids, 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveProjectIdByDelta(ids, 'a', -1)).toBe(ids);
    expect(moveProjectIdByDelta(ids, 'c', 1)).toBe(ids);
    expect(moveProjectIdByDelta(ids, 'missing', 1)).toBe(ids);
  });
});

describe('프로젝트 레일의 원격 탭', () => {
  const remote = { id: 'remote', name: '공유 프로젝트', initials: '공유' };
  const remoteTabs = mapRemoteProjectsForRail([remote], '집 PC', remote.id);

  it('원격 탭에 호스트와 선택 상태를 넣고 이름으로 겹치는 프로젝트를 찾는다', () => {
    expect(remoteTabs).toEqual([{ ...remote, hostName: '집 PC', active: true }]);
    expect(findOverlappingRemoteProject({ name: remote.name }, remoteTabs)).toBe(remoteTabs[0]);
    expect(findOverlappingRemoteProject({ name: '다른 프로젝트' }, remoteTabs)).toBeUndefined();
    expect(findOverlappingRemoteProject(null, remoteTabs)).toBeUndefined();
  });

  it('정렬 콜백을 받은 로컬 버튼에만 draggable을 표시한다', () => {
    const projects = [DEMO_PROJECTS[0]!, { ...DEMO_PROJECTS[0]!, id: 'second' }];
    const props = {
      projects,
      activeId: null,
      pendingCount: 0,
      onSelect: vi.fn(),
      onCreate: vi.fn(),
      onManage: vi.fn(),
      onSettings: vi.fn(),
      remoteProjects: remoteTabs,
      onSelectRemoteProject: vi.fn(),
    };
    const html = renderToStaticMarkup(createElement(ProjectRail, { ...props, onReorderProjects: vi.fn() }));
    expect(html.match(/draggable="true"/g)).toHaveLength(2);
    expect(html).toContain('🖥️ 원격');
    expect(html).toMatch(/aria-label="원격 프로젝트 공유 프로젝트" aria-current="page"/);
    expect(html).not.toMatch(/\sstyle=/);
    expect(renderToStaticMarkup(createElement(ProjectRail, props))).not.toContain('draggable=');
    expect(renderToStaticMarkup(createElement(ProjectRail, {
      ...props, projects: projects.slice(0, 1), onReorderProjects: vi.fn(),
    }))).not.toContain('draggable=');
  });

  it('Beta 기능 CSS에 하드코딩된 HEX 색상이 없다', () => {
    const css = readFileSync(new URL('../../src/renderer/styles/v201-beta-features.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b/i);
  });
});
