/**
 * TASK-503 (DEC-560 · Beta 2.0.0 Phase 4-C 마무리) 통합 TDD:
 * 1. prerequisites.ts: lan/quick/named 모드별 필수 조건 판정 및 probeCloudflaredBinary DI 검증.
 * 2. app-services.ts: remote-host:config-update 사전 준비 미충족 시 enabled: true 거부(fail-closed) + enabled: false / 토큰 사전 저장 허용.
 * 3. RemoteHostPanel.tsx: 사전 준비 체크리스트, 미충족 시 토글 disabled + 미완료 항목 안내, 이미 켜진 상태 OFF 허용, DEC-33 0위반.
 * 4. SettingsView.tsx + logic/settings.ts + App.tsx: remote-host/plugins/project-plugins 탭 노출, 마운트, App.tsx plugins:scan-pc/import-pc 실연결.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteHostPrerequisitesPayload } from '../../contracts/ipc-channels';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import {
  evaluateRemoteHostPrerequisites,
  probeCloudflaredBinary,
  type CloudflaredExecFileFn,
} from '../../src/main/remote-host/prerequisites';
import { RemoteHostPanel } from '../../src/renderer/components/settings/RemoteHostPanel';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_TABS,
  PROJECT_SETTINGS_TABS,
  type SettingsScope,
  type SettingsTabId,
} from '../../src/renderer/logic/settings';

const noop = () => undefined;
const HEX = /#[0-9a-fA-F]{3,8}\b/;

function makeGlobal(): GlobalData {
  return {
    settings: DEFAULT_GLOBAL_SETTINGS,
    quota: null,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
}

function renderSettings(scope: SettingsScope, initialTab: SettingsTabId): string {
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: null,
      diagnose: null,
      theme: 'nocturne',
      global: makeGlobal(),
      projectId: 'proj-alpha',
      projectName: '알파 프로젝트',
      projectPath: 'C:\\Dev\\alpha',
      scope,
      initialTab,
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
    }),
  );
}

describe('TASK-503 REQ-1 — prerequisites.ts 모드별 판정 및 probeCloudflaredBinary DI', () => {
  it('cloudflared 미설치 시 lan은 true, quick/named는 false와 미완료 사유를 반환한다', () => {
    const res = evaluateRemoteHostPrerequisites({
      totpEnrolled: true,
      encryptionAvailable: true,
      cloudflaredInstalled: false,
      cloudflaredVersion: null,
      hasGithubToken: true,
      namedTunnelDomainSet: true,
      hasNamedTunnelToken: true,
    });
    expect(res.readyForMode).toEqual({ lan: true, quick: false, named: false });
    expect(res.missingByMode.lan).toEqual([]);
    expect(res.missingByMode.quick).toContain('Cloudflare 터널(cloudflared) 설치');
    expect(res.missingByMode.named).toContain('Cloudflare 터널(cloudflared) 설치');
  });

  it('totpEnrolled: false여도 나머지 조건이 충족되면 3모드 모두 true이며 OTP는 차단 목록에서 제외된다(DEC-610)', () => {
    const res = evaluateRemoteHostPrerequisites({
      totpEnrolled: false,
      encryptionAvailable: true,
      cloudflaredInstalled: true,
      cloudflaredVersion: 'cloudflared version 2026.1.0',
      hasGithubToken: true,
      namedTunnelDomainSet: true,
      hasNamedTunnelToken: true,
    });
    expect(res.readyForMode).toEqual({ lan: true, quick: true, named: true });
    expect(res.missingByMode.lan).not.toContain('Google OTP (2FA) 등록');
    expect(res.missingByMode.quick).not.toContain('Google OTP (2FA) 등록');
    expect(res.missingByMode.named).not.toContain('Google OTP (2FA) 등록');
  });

  it('모든 사전 조건을 충족하면 lan/quick/named 모두 true이고 미완료 목록은 비어 있다', () => {
    const res = evaluateRemoteHostPrerequisites({
      totpEnrolled: true,
      encryptionAvailable: true,
      cloudflaredInstalled: true,
      cloudflaredVersion: 'cloudflared version 2026.1.0',
      hasGithubToken: true,
      namedTunnelDomainSet: true,
      hasNamedTunnelToken: true,
    });
    expect(res.readyForMode).toEqual({ lan: true, quick: true, named: true });
    expect(res.missingByMode).toEqual({ lan: [], quick: [], named: [] });
  });

  it('probeCloudflaredBinary: DI execFile로 설치 성공(버전 파싱) 및 미설치/예외 시 안전 폴백을 검증한다', async () => {
    const okExec: CloudflaredExecFileFn = (_file, args, opts, cb) => {
      expect(args).toEqual(['--version']);
      expect(opts.shell).toBe(false);
      expect(opts.windowsHide).toBe(true);
      cb(null, 'cloudflared version 2026.10.1 (built 2026-10-01)\n', '');
    };
    await expect(probeCloudflaredBinary({ execFile: okExec })).resolves.toEqual({
      installed: true,
      version: 'cloudflared version 2026.10.1 (built 2026-10-01)',
    });

    const missingExec: CloudflaredExecFileFn = (_file, _args, _opts, cb) => {
      cb(new Error('ENOENT'), '', '');
    };
    await expect(probeCloudflaredBinary({ execFile: missingExec })).resolves.toEqual({
      installed: false,
      version: null,
    });

    const throwExec: CloudflaredExecFileFn = () => {
      throw new Error('spawn failed');
    };
    await expect(probeCloudflaredBinary({ execFile: throwExec })).resolves.toEqual({
      installed: false,
      version: null,
    });
  });
});

describe('TASK-503 REQ-1 — app-services.ts remote-host:config-update 백엔드 게이트 강제', () => {
  it('사전 준비 미충족 상태에서 enabled: true는 거부(fail-closed)하고, enabled: false 및 토큰 사전 저장은 허용한다', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aistro-task503-prereq-'));
    const services = await createAppServices({
      userDataDir: root,
      resourcesPath: root,
      push: vi.fn<PushFn>(),
      updater: { disabled: true },
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined,
      openPath: async () => '',
      trashItem: async () => undefined,
    });
    try {
      const { invoke } = services.handlers;
      const initial = await invoke['remote-host:status']({});
      expect(initial.prerequisites).toBeDefined();
      expect(initial.prerequisites?.totpEnrolled).toBe(false);
      expect(initial.prerequisites?.readyForMode.lan).toBe(false);

      // enabled: true 요청은 사전 준비 미완료(OS 암호화 저장소)로 차단(fail-closed, OTP는 선택)
      const blocked = await invoke['remote-host:config-update']({ enabled: true, tunnelMode: 'lan' });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toContain('사전 준비 미완료:');
      expect(blocked.error).not.toContain('Google OTP (2FA) 등록');
      expect(blocked.status.enabled).toBe(false);

      // enabled: false 또는 토큰/도메인 사전 저장은 허용 (safeStorage 가용 환경일 때 ok: true, 미가용 테스트 환경에서도 사전 준비 오류로 막지 않음)
      const saveDraft = await invoke['remote-host:config-update']({
        enabled: false,
        tunnelMode: 'quick',
        githubToken: 'ghp_test_token_value',
      });
      expect(saveDraft.error ?? '').not.toContain('사전 준비 미완료');
    } finally {
      await services.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('TASK-503 REQ-2 — RemoteHostPanel 사전 준비 체크리스트·토글 잠금 및 DEC-33', () => {
  const unmetPrereq: RemoteHostPrerequisitesPayload = {
    totpEnrolled: false,
    encryptionAvailable: true,
    cloudflaredInstalled: false,
    cloudflaredVersion: null,
    hasGithubToken: false,
    namedTunnelDomainSet: false,
    hasNamedTunnelToken: false,
    readyForMode: { lan: false, quick: false, named: false },
    missingByMode: {
      lan: ['Google OTP (2FA) 등록'],
      quick: ['Google OTP (2FA) 등록', 'Cloudflare 터널(cloudflared) 설치', 'GitHub 비공개 Gist 토큰'],
      named: ['Google OTP (2FA) 등록', 'Cloudflare 터널(cloudflared) 설치', '고정 도메인', 'Named 터널 토큰'],
    },
  };

  it('미충족 시 체크리스트·설치 버튼·미완료 항목을 렌더하고 활성화 토글을 disabled로 잠근다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: { enabled: false, tunnelMode: 'quick-gist' },
        status: { running: false, prerequisites: unmetPrereq },
      }),
    );
    expect(html).toContain('data-testid="remote-host-prerequisites"');
    expect(html).toContain('사전 준비 체크리스트');
    expect(html).toContain('사전 준비 다시 확인');
    expect(html).toContain('cloudflared만 자동 설치');
    expect(html).toContain('GitHub 비공개 Gist 토큰');
    expect(html).toContain('⬜ 미완료');
    expect(html).toContain('✅ 완료');
    expect(html).toContain('data-testid="remote-host-prereq-missing"');
    expect(html).toMatch(/<input id="[^"]*-enabled" type="checkbox" class="check" disabled=""/);
  });

  it('이미 켜진 상태에서는 사전 준비가 미충족이어도 끄기(OFF) 토글이 잠기지 않는다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: { enabled: true, tunnelMode: 'lan-only' },
        status: { running: true, prerequisites: unmetPrereq },
      }),
    );
    expect(html).toMatch(/<input id="[^"]*-enabled" type="checkbox" class="check" checked=""\/>/);
  });

  it('DEC-33 정적 가드: 수정한 렌더러 TSX에 인라인 style=과 하드코딩 HEX가 없다', () => {
    const root = resolve(__dirname, '../..');
    for (const rel of [
      'src/renderer/components/settings/RemoteHostPanel.tsx',
      'src/renderer/components/views/SettingsView.tsx',
      'src/renderer/App.tsx',
    ]) {
      const content = readFileSync(resolve(root, rel), 'utf8');
      expect(content, rel).not.toMatch(/\sstyle=\{/);
      expect(content, rel).not.toMatch(/\sstyle="/);
      expect(content, rel).not.toMatch(HEX);
    }
  });
});

describe('TASK-503 REQ-2 — SettingsView 탭 노출·마운트 및 App.tsx 실연결', () => {
  it('logic/settings: remote-host · plugins · project-plugins 탭이 등록되어 있다', () => {
    expect(GLOBAL_SETTINGS_TABS.some((t) => t.id === 'remote-host')).toBe(true);
    expect(GLOBAL_SETTINGS_TABS.some((t) => t.id === 'plugins')).toBe(true);
    expect(PROJECT_SETTINGS_TABS.some((t) => t.id === 'project-plugins')).toBe(true);
  });

  it('SettingsView: remote-host / plugins / project-plugins 탭에서 각 패널을 마운트한다', () => {
    const remoteHtml = renderSettings('global', 'remote-host');
    expect(remoteHtml).toContain('원격 호스트 · 모바일');
    expect(remoteHtml).toContain('remote-host-settings');
    expect(remoteHtml).toContain('android-dev-tools-card');

    const pluginsHtml = renderSettings('global', 'plugins');
    expect(pluginsHtml).toContain('플러그인 관리');
    expect(pluginsHtml).toContain('plugin-manager-settings');

    const projPluginsHtml = renderSettings('project', 'project-plugins');
    expect(projPluginsHtml).toContain('프로젝트 플러그인');
    expect(projPluginsHtml).toContain('plugin-manager-settings');
  });

  it('App.tsx: FirstRunSetup PC 플러그인 IPC(plugins:scan-pc / plugins:import-pc) 및 loadBootstrapMode / RemoteStatusBanner가 실연결되어 있다', () => {
    const appSrc = readFileSync(resolve(__dirname, '../../src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain("ipc.invoke('plugins:scan-pc', {})");
    expect(appSrc).toContain("ipc.invoke('plugins:import-pc', { candidateIds, scope: 'global' })");
    expect(appSrc).toContain('loadBootstrapMode');
    expect(appSrc).toContain('RemoteStatusBanner');
    expect(appSrc).toContain('clearRemoteMode');
  });
});
