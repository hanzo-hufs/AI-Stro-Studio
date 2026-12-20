/**
 * TASK-461 (DEC-545 · Q-359): 전역 설정(전역 7탭만) vs 프로젝트 설정(프로젝트 6탭 + 전역 7탭 2그룹) 분리
 * 및 디스코드 프로젝트별 송신/대화 채널 오버라이드(`projectChannels`) 회귀 TDD.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { GlobalAppSettings, RemoteApprovalSettings } from '../../contracts/ipc-channels';
import {
  createHeadChatBridge,
  headChatChannel,
  resolveProjectApprovalChannel,
  resolveProjectChatChannel,
} from '../../src/main/remote-approval/discord/head-chat-bridge';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { DiscordHeadChatSettings } from '../../src/renderer/components/settings/DiscordHeadChatSettings';
import { DeveloperModePanel } from '../../src/renderer/components/dev-mode/DeveloperModePanel';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import type { PolicySummary } from '../../src/renderer/logic/policy';
import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_TABS,
  PROJECT_SETTINGS_TABS,
  defaultSettingsTab,
  isTabAllowedInScope,
  type SettingsScope,
  type SettingsTabId,
} from '../../src/renderer/logic/settings';

const noop = () => undefined;
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const POLICY: PolicySummary = {
  enabled: true,
  dryRun: true,
  a2: false,
  a1: true,
  gates: [{ id: 'G-01', label: '파괴적 명령', enabled: true, locked: true }],
};

function makeGlobal(over: Partial<GlobalAppSettings> = {}): GlobalData {
  return {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...over },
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

function renderSettingsView(options: {
  readonly scope?: SettingsScope;
  readonly initialTab?: SettingsTabId;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly projectPath?: string;
  readonly settingsOver?: Partial<GlobalAppSettings>;
} = {}): string {
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: POLICY,
      diagnose: null,
      theme: 'nocturne',
      global: makeGlobal(options.settingsOver),
      projectId: options.projectId ?? 'proj-a',
      projectName: options.projectName ?? '알파 프로젝트',
      projectPath: options.projectPath ?? 'C:\\Dev\\alpha',
      scope: options.scope ?? 'global',
      initialTab: options.initialTab,
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      onSelectProjectPermissionMode: noop,
    }),
  );
}

describe('TASK-461 REQ-1/REQ-2 — 전역 설정(7탭) vs 프로젝트 설정(6+7 2그룹) 분리', () => {
  it('logic/settings: 전역 7탭·프로젝트 6탭 목록 및 스코프별 기본·허용 탭 판정이 정확하다', () => {
    expect(GLOBAL_SETTINGS_TABS.map((t) => t.id)).toEqual([
      'quota',
      'dispatch',
      'security',
      'away',
      'display',
      'system',
      'guide',
    ]);
    expect(PROJECT_SETTINGS_TABS.map((t) => t.id)).toEqual([
      'project-general',
      'project-discord',
      'project-mcp',
      'project-backup',
      'project-dev',
      'project-activity',
    ]);
    expect(defaultSettingsTab('global')).toBe('quota');
    expect(defaultSettingsTab('project')).toBe('project-general');
    for (const t of PROJECT_SETTINGS_TABS) {
      expect(isTabAllowedInScope(t.id, 'global')).toBe(false);
      expect(isTabAllowedInScope(t.id, 'project')).toBe(true);
    }
    for (const t of GLOBAL_SETTINGS_TABS) {
      expect(isTabAllowedInScope(t.id, 'global')).toBe(true);
      expect(isTabAllowedInScope(t.id, 'project')).toBe(true);
    }
  });

  it('scope === global: 전역 7탭만 표시되고 프로젝트 전용 6탭·전용 카드는 노출되지 않는다', () => {
    const html = renderSettingsView({ scope: 'global' });
    expect(html).toContain('전역 / 클라이언트 설정');
    expect(html).not.toContain('이 프로젝트 설정');
    expect(html.match(/role="tab"/g)).toHaveLength(7);
    for (const t of GLOBAL_SETTINGS_TABS) {
      expect(html).toContain(`<span class="settings-nav-label">${t.label}</span>`);
    }
    for (const t of PROJECT_SETTINGS_TABS) {
      expect(html).not.toContain(`-tab-${t.id}"`);
      expect(html).not.toContain(`<span class="settings-nav-label">${t.label}</span>`);
    }

    // global 스코프에서 프로젝트 전용 탭을 initialTab으로 넘겨도 기본값(quota)으로 안전 폴백한다.
    const fallbackHtml = renderSettingsView({ scope: 'global', initialTab: 'project-discord' });
    expect(fallbackHtml).not.toContain('remote-approval-settings');
    expect(fallbackHtml).toContain('AI 요금제 · 실시간 한도 자동 감지');

    // global security 탭에서는 전역 개발자 토글·CLI 오버라이드만 나오고 프로젝트 전용 카드(자동 체이닝·MCP·백업·예외 규칙)는 나오지 않는다.
    const securityHtml = renderSettingsView({ scope: 'global', initialTab: 'security' });
    expect(securityHtml).toContain('6-AI CLI 오버라이드');
    expect(securityHtml).not.toContain('자동 체이닝');
    expect(securityHtml).not.toContain('v16-mcp-panel');
    expect(securityHtml).not.toContain('대용량 파일 스캔');
    expect(securityHtml).not.toContain('프로젝트별 예외 규칙');
  });

  it('scope === project: 이 프로젝트 설정 6탭 + 구분선 + 전역 / 클라이언트 설정 7탭 2그룹이 모두 노출된다', () => {
    const html = renderSettingsView({ scope: 'project', projectName: '알파 프로젝트' });
    expect(html).toContain('프로젝트 설정 · 알파 프로젝트');
    expect(html).toContain('data-settings-group="project">이 프로젝트 설정');
    expect(html).toContain('class="settings-nav-sep"');
    expect(html).toContain('data-settings-group="global">전역 / 클라이언트 설정');
    expect(html.match(/role="tab"/g)).toHaveLength(13);
    for (const t of [...PROJECT_SETTINGS_TABS, ...GLOBAL_SETTINGS_TABS]) {
      expect(html).toContain(`<span class="settings-nav-label">${t.label}</span>`);
    }
    // 기본 탭은 project-general(프로젝트 정보 + 편집 권한 + 자동 체이닝)
    expect(html).toContain('project-general-summary');
    expect(html).toContain('project-permission-card');
    expect(html).toContain('자동 체이닝');
  });

  it('scope === project의 project-dev 탭과 DeveloperModePanel section 분리가 동작한다', () => {
    const projectDevHtml = renderSettingsView({ scope: 'project', initialTab: 'project-dev' });
    expect(projectDevHtml).toContain('프로젝트별 예외 규칙');
    expect(projectDevHtml).toContain('실시간 진단 스냅샷');
    expect(projectDevHtml).toContain('전역 보안 설정에서 개발자 모드 켜기');
    expect(projectDevHtml).not.toContain('6-AI CLI 오버라이드');

    // section 미지정('all')은 기존 호환을 유지한다.
    const allHtml = renderToStaticMarkup(
      createElement(DeveloperModePanel, {
        value: { enabled: false, policyExceptions: [], cliOverrides: {} },
        projectId: 'proj-a',
        onChange: noop,
      }),
    );
    expect(allHtml).toContain('프로젝트별 예외 규칙');
    expect(allHtml).toContain('6-AI CLI 오버라이드');
    expect(allHtml).toContain('실시간 진단 스냅샷');
  });
});

describe('TASK-461 REQ-3 — 디스코드 프로젝트별 송신/대화 채널 오버라이드 및 폴백', () => {
  const GLOBAL_APPROVAL = '100000000000000001';
  const GLOBAL_CHAT = '100000000000000002';
  const PROJ_A_APPROVAL = '200000000000000001';
  const PROJ_A_CHAT = '200000000000000002';
  const PROJ_B_APPROVAL = '300000000000000001';

  const settings: RemoteApprovalSettings = {
    enabled: true,
    channelId: GLOBAL_APPROVAL,
    chatChannelId: GLOBAL_CHAT,
    chatBridgeEnabled: true,
    allowedUserIds: ['900000000000000001'],
    autoRejectMinutes: 30,
    projectChannels: {
      'proj-a': { channelId: PROJ_A_APPROVAL, chatChannelId: PROJ_A_CHAT },
      'proj-b': { channelId: PROJ_B_APPROVAL },
    },
  };

  it('resolveProjectApprovalChannel / resolveProjectChatChannel: 프로젝트 A·B 오버라이드 및 미설정 C 전역 폴백', () => {
    expect(resolveProjectApprovalChannel(settings, 'proj-a')).toBe(PROJ_A_APPROVAL);
    expect(resolveProjectChatChannel(settings, 'proj-a')).toBe(PROJ_A_CHAT);
    expect(headChatChannel(settings, 'proj-a')).toBe(PROJ_A_CHAT);

    // proj-b는 channelId만 지정 → 대화 채널도 proj-b.channelId로 폴백
    expect(resolveProjectApprovalChannel(settings, 'proj-b')).toBe(PROJ_B_APPROVAL);
    expect(resolveProjectChatChannel(settings, 'proj-b')).toBe(PROJ_B_APPROVAL);
    expect(headChatChannel(settings, 'proj-b')).toBe(PROJ_B_APPROVAL);

    // 미설정 proj-c는 전역 기본 채널로 폴백
    expect(resolveProjectApprovalChannel(settings, 'proj-c')).toBe(GLOBAL_APPROVAL);
    expect(resolveProjectChatChannel(settings, 'proj-c')).toBe(GLOBAL_CHAT);
    expect(headChatChannel(settings, 'proj-c')).toBe(GLOBAL_CHAT);

    // 프로토타입 키는 무시하고 전역 폴백
    expect(resolveProjectApprovalChannel(settings, '__proto__')).toBe(GLOBAL_APPROVAL);
    expect(resolveProjectChatChannel(settings, 'constructor')).toBe(GLOBAL_CHAT);
  });

  it('createHeadChatBridge: 활성 프로젝트 A·B·C 전환에 따라 각 프로젝트 채널로만 송수신·진행 중계된다', async () => {
    let activeProjectId: string | null = 'proj-a';
    const sent: { channelId: string; content: string }[] = [];
    const askHead = vi.fn(async (text: string) => `echo:${text}`);
    const bridge = createHeadChatBridge({
      settings: () => settings,
      getActiveProjectId: () => activeProjectId,
      botUserId: () => '800000000000000001',
      isEstopActive: () => false,
      isAwayActive: () => true,
      askHead,
      rest: {
        createMessage: async (channelId, body) => {
          sent.push({ channelId, content: body.content ?? '' });
          return { id: '700000000000000001', channelId };
        },
      },
      now: () => 1_700_000_000_000,
      audit: noop,
      onError: noop,
    });

    const makeMsg = (id: string, channelId: string, content: string) => ({
      id,
      type: 0,
      channel_id: channelId,
      guild_id: '500000000000000001',
      author: { id: '900000000000000001', bot: false },
      content,
    });

    // proj-a 활성: B 채널 메시지는 무시, A 채널 메시지만 수용·회신
    await bridge(makeMsg('600000000000000001', PROJ_B_APPROVAL, 'wrong-channel'));
    expect(askHead).not.toHaveBeenCalled();

    await bridge(makeMsg('600000000000000002', PROJ_A_CHAT, 'hello-a'));
    expect(askHead).toHaveBeenCalledWith('hello-a');
    expect(sent).toEqual([{ channelId: PROJ_A_CHAT, content: 'echo:hello-a' }]);

    await bridge.relayProgress('progress-a');
    expect(sent[sent.length - 1]).toEqual({ channelId: PROJ_A_CHAT, content: 'progress-a' });

    // proj-b 전환: A 채널은 무시, B 채널로 송수신·진행 중계
    activeProjectId = 'proj-b';
    await bridge(makeMsg('600000000000000003', PROJ_A_CHAT, 'ignored-a'));
    expect(askHead).toHaveBeenCalledTimes(1);

    await bridge(makeMsg('600000000000000004', PROJ_B_APPROVAL, 'hello-b'));
    expect(askHead).toHaveBeenCalledWith('hello-b');
    expect(sent[sent.length - 1]).toEqual({ channelId: PROJ_B_APPROVAL, content: 'echo:hello-b' });

    await bridge.relayProgress('progress-b');
    expect(sent[sent.length - 1]).toEqual({ channelId: PROJ_B_APPROVAL, content: 'progress-b' });

    // 미설정 proj-c 전환: 전역 기본 대화 채널(GLOBAL_CHAT)로 폴백
    activeProjectId = 'proj-c';
    await bridge(makeMsg('600000000000000005', GLOBAL_CHAT, 'hello-c'));
    expect(askHead).toHaveBeenCalledWith('hello-c');
    expect(sent[sent.length - 1]).toEqual({ channelId: GLOBAL_CHAT, content: 'echo:hello-c' });
  });

  it('DiscordHeadChatSettings: 프로젝트 전용 승인/대화 채널 ID 입력 2칸과 초기화 버튼을 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(DiscordHeadChatSettings, {
        settings,
        save: noop,
        projectId: 'proj-a',
        projectName: '알파 프로젝트',
      }),
    );
    expect(html).toContain('data-testid="project-discord-channels"');
    expect(html).toContain('이 프로젝트 승인 채널 ID');
    expect(html).toContain('이 프로젝트 실시간 대화 채널 ID');
    expect(html).toContain(PROJ_A_APPROVAL);
    expect(html).toContain(PROJ_A_CHAT);
    expect(html).toContain('전역 기본값 사용(초기화)');
    expect(html).not.toMatch(/\sstyle=/);
  });
});

describe('TASK-461 REQ-4 — DEC-33 정적 가드 (HEX 0 · 인라인 style= 0)', () => {
  it('수정한 렌더러 TSX/CSS 파일에 하드코딩 HEX와 인라인 style=가 없다', () => {
    const root = resolve(__dirname, '../..');
    const tsxFiles = [
      'src/renderer/logic/settings.ts',
      'src/renderer/components/views/SettingsView.tsx',
      'src/renderer/components/dev-mode/DeveloperModePanel.tsx',
      'src/renderer/components/settings/DiscordHeadChatSettings.tsx',
      'src/renderer/components/shell/OrgSidebar.tsx',
    ];
    for (const rel of tsxFiles) {
      const content = readFileSync(resolve(root, rel), 'utf8');
      expect(content, rel).not.toMatch(/\sstyle=\{/);
      expect(content, rel).not.toMatch(HEX);
    }
    const devModeCss = readFileSync(resolve(root, 'src/renderer/styles/dev-mode.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(devModeCss).not.toMatch(HEX);
  });
});
