/**
 * TASK-696 (`DEC-669`): 환경설정 독립 `실험실` (`labs` · 전역 12탭) 목차 신설 및 실험 기능 4종 이관 회귀 테스트.
 * 1. `GLOBAL_SETTINGS_TABS` 12탭 구성(`plugins` 다음 · `guide` 앞 `labs` 배치) 및 ko/en i18n 정합
 * 2. `initialTab="labs"`에서 운영 안내 배너 + 실험 기능 4종 카드 순서대로 모두 렌더링
 * 3. `initialTab="system"`에서 4종 실험실 카드 미노출 및 시스템 고유 카드 보존
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings } from '../../contracts/ipc-channels';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../src/renderer/data/demo';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import { t } from '../../src/renderer/logic/i18n';
import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_TABS,
  isTabAllowedInScope,
  type SettingsTabId,
} from '../../src/renderer/logic/settings';

const noop = () => undefined;

function renderSettings(initialTab: SettingsTabId, over: Partial<GlobalAppSettings> = {}): string {
  const global: GlobalData = {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...over },
    quota: DEMO_QUOTA,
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
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: null,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global,
      projectId: 'proj-labs',
      scope: 'global',
      initialTab,
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
    }),
  );
}

describe('TASK-696 (`DEC-669`) — 환경설정 독립 `실험실` (`labs` · 전역 12탭) 목차 및 4종 이관', () => {
  it('GLOBAL_SETTINGS_TABS는 전역 12탭이며 plugins와 guide 사이에 labs가 배치되고 ko/en 번역이 완비된다', () => {
    expect(GLOBAL_SETTINGS_TABS).toHaveLength(12);
    const pluginsIdx = GLOBAL_SETTINGS_TABS.findIndex((tab) => tab.id === 'plugins');
    const labsIdx = GLOBAL_SETTINGS_TABS.findIndex((tab) => tab.id === 'labs');
    const guideIdx = GLOBAL_SETTINGS_TABS.findIndex((tab) => tab.id === 'guide');
    expect(pluginsIdx).toBeGreaterThan(-1);
    expect(labsIdx).toBe(pluginsIdx + 1);
    expect(guideIdx).toBe(labsIdx + 1);

    expect(GLOBAL_SETTINGS_TABS[labsIdx]).toEqual({
      id: 'labs',
      label: '실험실',
      hint: '커스텀 테마 · 용어 도우미 · 드라이브 백업 · Claude Code Mode',
    });

    const systemTab = GLOBAL_SETTINGS_TABS.find((tab) => tab.id === 'system');
    expect(systemTab?.hint).toBe('CLI 진단 · 기본 폴더 · 업데이트 · 로컬 AI');
    expect(systemTab?.hint).not.toContain('실험실');
    expect(systemTab?.hint).not.toContain('Claude Code Mode');

    expect(isTabAllowedInScope('labs', 'global')).toBe(true);
    expect(isTabAllowedInScope('labs', 'project')).toBe(true);

    expect(t('ko', 'settings.tab.labs.label')).toBe('실험실');
    expect(t('ko', 'settings.tab.labs.hint')).toBe('커스텀 테마 · 용어 도우미 · 드라이브 백업 · Claude Code Mode');
    expect(t('en', 'settings.tab.labs.label')).toBe('Labs');
    expect(t('en', 'settings.tab.labs.hint')).toBe('Custom theme · lexicon · drive backup · Claude Code Mode');
    expect(t('ko', 'settings.tab.system.hint')).toBe('CLI 진단 · 기본 폴더 · 업데이트 · 로컬 AI');
    expect(t('en', 'settings.tab.system.hint')).toBe('CLI check · default folder · updates · local AI');
  });

  it('initialTab="labs"에서 운영 안내 배너와 4종 실험실 카드가 지정 순서대로 전부 렌더링된다', () => {
    const html = renderSettings('labs');

    const introIdx = html.indexOf('data-testid="labs-intro-banner"');
    const themeIdx = html.indexOf('data-testid="custom-theme-lab-card"');
    const lexiconIdx = html.indexOf('data-testid="design-lexicon-lab-card"');
    const driveIdx = html.indexOf('data-testid="drive-backup-lab-card"');
    const claudeIdx = html.indexOf('data-testid="claude-code-mode-toggle"');

    expect(introIdx).toBeGreaterThan(-1);
    expect(themeIdx).toBeGreaterThan(introIdx);
    expect(lexiconIdx).toBeGreaterThan(themeIdx);
    expect(driveIdx).toBeGreaterThan(lexiconIdx);
    expect(claudeIdx).toBeGreaterThan(driveIdx);

    expect(html).toContain('실험 단계 기능들을 한곳에 모아 두었습니다.');
    expect(html).toContain('🧪 실험실 · AI 커스텀 테마 스튜디오 (기본 OFF)');
    expect(html).toContain('🧪 실험실 · 디자인·전문 용어 실시간 도우미 (기본 OFF)');
    expect(html).toContain('🧪 실험실 · 대용량 파일 드라이브 백업 (기본 OFF)');
    expect(html).toContain('🧪 실험실 · Claude Code Mode (기본 OFF)');

    // 시스템 전용 카드는 labs 탭에 나오지 않는다.
    expect(html).not.toContain('공식 CLI · MinGit 진단');
    expect(html).not.toContain('새 프로젝트 기본 폴더');
  });

  it('initialTab="labs"에서 활성화된 실험 기능 상태가 정상 반영된다', () => {
    const html = renderSettings('labs', {
      experimentalDesignLexicon: true,
      experimentalDesignLexiconPacks: ['ui-core', 'game-ui'],
      driveBackup: { enabled: true, mode: 'local-folder', minFileSizeMb: 10 },
      claudeCodeMode: true,
    });
    expect(html).toContain('켜짐 · 2/9팩');
    expect(html).toContain('대용량 파일 스캔');
    expect(html).toContain('aria-label="Claude Code Mode 활성화" checked=""');
  });

  it('initialTab="system"에서는 4종 실험실 카드가 전혀 노출되지 않고 시스템 고유 카드만 유지된다', () => {
    const html = renderSettings('system');
    expect(html).not.toContain('data-testid="labs-intro-banner"');
    expect(html).not.toContain('data-testid="custom-theme-lab-card"');
    expect(html).not.toContain('data-testid="design-lexicon-lab-card"');
    expect(html).not.toContain('data-testid="drive-backup-lab-card"');
    expect(html).not.toContain('data-testid="claude-code-mode-toggle"');

    expect(html).toContain('공식 CLI · MinGit 진단');
    expect(html).toContain('새 프로젝트 기본 폴더');
    expect(html).toContain('v15-update-card');
  });
});
