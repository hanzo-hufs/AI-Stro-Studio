/**
 * TASK-461 (DEC-545 · Q-359): 전역 설정(전역 7탭만) vs 프로젝트 설정(프로젝트 5탭 + 전역 9탭 2그룹) 분리
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { GlobalAppSettings } from '../../contracts/ipc-channels';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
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

describe('TASK-461 REQ-1/REQ-2 — 전역 설정 12탭 · 프로젝트 설정 5탭', () => {
  it('logic/settings: 전역 12탭·프로젝트 5탭 목록 및 스코프별 기본·허용 탭 판정이 정확하다', () => {
    expect(GLOBAL_SETTINGS_TABS.map((t) => t.id)).toEqual([
      'helper',
      'quota',
      'dispatch',
      'security',
      'away',
      'display',
      'system',
      'remote-host',
      'remote-pc',
      'plugins',
      'labs',
      'guide',
    ]);
    expect(PROJECT_SETTINGS_TABS.map((t) => t.id)).toEqual([
      'project-general',
      'project-mcp',
      'project-plugins',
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

  it('scope === global (프로젝트 미선택): 전역 12탭을 표시한다', () => {
    const html = renderSettingsView({ scope: 'global', projectId: '' });
    expect(html).toContain('전역 / 클라이언트 설정');
    expect(html).not.toContain('이 프로젝트 설정');
    expect(html.match(/role="tab"/g)).toHaveLength(12);
    for (const t of GLOBAL_SETTINGS_TABS) {
      expect(html).toContain(`<span class="settings-nav-label">${t.label}</span>`);
    }
    for (const t of PROJECT_SETTINGS_TABS) {
      expect(html).not.toContain(`-tab-${t.id}"`);
      expect(html).not.toContain(`<span class="settings-nav-label">${t.label}</span>`);
    }

    // 프로젝트 미선택 상태의 global 스코프에서 프로젝트 전용 탭을 initialTab으로 넘겨도 기본값(quota)으로 안전 폴백한다.
    const fallbackHtml = renderSettingsView({ scope: 'global', projectId: '', initialTab: 'project-dev' });
    expect(fallbackHtml).not.toContain('remote-approval-settings');
    expect(fallbackHtml).toContain('AI 요금제 · 실시간 한도 자동 감지');

    // global security 탭에서는 전역 개발자 토글·CLI 오버라이드만 나오고 프로젝트 전용 카드(자동 체이닝·MCP·백업·예외 규칙)는 나오지 않는다.
    const securityHtml = renderSettingsView({ scope: 'global', projectId: '', initialTab: 'security' });
    expect(securityHtml).toContain('6-AI CLI 오버라이드');
    expect(securityHtml).not.toContain('자동 체이닝');
    expect(securityHtml).not.toContain('v16-mcp-panel');
    expect(securityHtml).not.toContain('대용량 파일 스캔');
    expect(securityHtml).not.toContain('프로젝트별 예외 규칙');

    // DEC-570: 프로젝트가 열려 있으면 scope === 'global'이어도 통합 2그룹(17탭)을 표시한다.
    const unifiedHtml = renderSettingsView({ scope: 'global', projectId: 'proj-a', projectName: '알파 프로젝트' });
    expect(unifiedHtml).toContain('data-settings-group="project">이 프로젝트 설정');
    expect(unifiedHtml).toContain('data-settings-group="global">전역 / 클라이언트 설정');
    expect(unifiedHtml.match(/role="tab"/g)).toHaveLength(17);
  });

  it('scope === project: 프로젝트 설정 5탭과 전역 설정 12탭을 두 그룹에 표시한다', () => {
    const html = renderSettingsView({ scope: 'project', projectName: '알파 프로젝트' });
    expect(html).toContain('프로젝트 설정 · 알파 프로젝트');
    expect(html).toContain('data-settings-group="project">이 프로젝트 설정');
    expect(html).toContain('class="settings-nav-sep"');
    expect(html).toContain('data-settings-group="global">전역 / 클라이언트 설정');
    expect(html.match(/role="tab"/g)).toHaveLength(17);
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

describe('TASK-661 (DEC-646) / TASK-696 (DEC-669) — 드라이브 백업은 실험실(labs) 탭 카드(기본 OFF)', () => {
  const card = 'data-testid="drive-backup-lab-card"';

  it('기본 OFF: 카드와 마스터 토글만 있고 상세 백업 폼은 접혀 있다', () => {
    for (const scope of ['global', 'project'] as const) {
      const html = renderSettingsView({ scope, initialTab: 'labs' });
      expect(html).toContain(card);
      expect(html).toContain('실험실 · 대용량 파일 드라이브 백업 (기본 OFF)');
      expect(html).toContain('대용량 파일 드라이브 백업 켜기 (실험 기능 — 기본 꺼짐)');
      expect(html).not.toContain('대용량 파일 스캔');
      expect(html).not.toContain('백업 설정 저장');
    }
  });

  it('enabled === true: 카드 안에 상세 패널이 펼쳐진다', () => {
    const html = renderSettingsView({
      initialTab: 'labs',
      settingsOver: { driveBackup: { enabled: true, mode: 'local-folder', minFileSizeMb: 10 } },
    });
    expect(html).toContain(card);
    expect(html).toContain('대용량 파일 스캔');
    expect(html).toContain('백업 설정 저장');
    expect(html).not.toContain('백업 활성화</label>');
  });
});

describe('TASK-461 REQ-4 — DEC-33 정적 가드 (HEX 0 · 인라인 style= 0)', () => {
  it('수정한 렌더러 TSX/CSS 파일에 하드코딩 HEX와 인라인 style=가 없다', () => {
    const root = resolve(__dirname, '../..');
    const tsxFiles = [
      'src/renderer/logic/settings.ts',
      'src/renderer/components/views/SettingsView.tsx',
      'src/renderer/components/dev-mode/DeveloperModePanel.tsx',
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
