/**
 * TASK-470 (Beta 1.12.0 Phase 3-C):
 * - OfficeView 영어 모드 한국 전용 시즌 숨김 실연결
 * - TitleBar · ProjectRail · OrgSidebar 한/영 i18n 전환 및 한국어 하위 호환
 * - McpToolboxPanel 검색/필터 칩 · 추천 커뮤니티 1클릭 템플릿 & DEC-33 0위반
 * - TitleBar 비활성 타 프로젝트 백그라운드 요약 점프 배지
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectBackgroundStatus, ProjectSummary } from '../../contracts/ipc-channels';
import { OFFICIAL_PRESETS } from '../../src/main/mcp-toolbox/catalog';
import {
  MCP_QUICK_TEMPLATES,
  McpToolboxPanel,
  filterMcpServers,
  resolveMcpServers,
} from '../../src/renderer/components/settings/McpToolboxPanel';
import { OrgSidebar } from '../../src/renderer/components/shell/OrgSidebar';
import { ProjectRail } from '../../src/renderer/components/shell/ProjectRail';
import { TitleBar, summarizeOtherProjectsBg } from '../../src/renderer/components/shell/TitleBar';
import { resolveOfficeSeason, seasonOptions } from '../../src/renderer/logic/office-season';

const APP_ROOT = resolve(__dirname, '..', '..');

const SAMPLE_PROJECTS: readonly ProjectSummary[] = [
  {
    id: 'p1',
    name: 'Alpha Project',
    initials: 'AP',
    dirPath: 'C:/work/alpha',
    orgPreset: 'A',
    kitVersion: 'v2.1',
    hasGit: true,
    hasHub: true,
    roles: [],
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro', copilot: 'free' },
    lastOpenedAt: '2026-12-21T00:00:00.000Z',
  },
  {
    id: 'p2',
    name: 'Beta Project',
    initials: 'BP',
    dirPath: 'C:/work/beta',
    orgPreset: 'A',
    kitVersion: 'v2.1',
    hasGit: true,
    hasHub: true,
    roles: [],
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro', copilot: 'free' },
    lastOpenedAt: '2026-12-21T00:00:00.000Z',
  },
  {
    id: 'p3',
    name: 'Gamma Project',
    initials: 'GP',
    dirPath: 'C:/work/gamma',
    orgPreset: 'A',
    kitVersion: 'v2.1',
    hasGit: false,
    hasHub: true,
    roles: [],
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro', copilot: 'free' },
    lastOpenedAt: '2026-12-21T00:00:00.000Z',
  },
];

describe('TASK-470 REQ-1: OfficeView 영어 모드 한국 전용 시즌 숨김 실연결', () => {
  it('OfficeView.tsx가 resolveAppLanguage(settings.language)를 resolveSeason과 seasonOptions 양쪽에 전달한다', () => {
    const src = readFileSync(
      resolve(APP_ROOT, 'src/renderer/components/office/OfficeView.tsx'),
      'utf8',
    );
    expect(src).toContain('resolveAppLanguage(settings.language)');
    expect(src).toContain('resolveSeason(now, seasonMode, lang)');
    expect(src).toContain('seasonOptions(now, lang)');

    const aug15 = new Date(2026, 7, 15, 12, 0, 0);
    expect(resolveOfficeSeason('auto', aug15, 'en')).toBe('summer');
    const enValues = seasonOptions(aug15, 'en').map((o) => o.value);
    expect(enValues).not.toContain('liberation');
    expect(enValues).not.toContain('hangul');
    expect(enValues).not.toContain('seollal');
  });
});

describe('TASK-470 REQ-1: TitleBar · ProjectRail · OrgSidebar 한/영 i18n 전환', () => {
  it('TitleBar는 lang 미전달 시 한국어 기본, lang="en" 시 영어 aria-label을 렌더링한다', () => {
    const koHtml = renderToStaticMarkup(createElement(TitleBar, { projectName: 'AI-Stro' }));
    expect(koHtml).toContain('aria-label="AI-Stro 창 제목 표시줄"');

    const enHtml = renderToStaticMarkup(createElement(TitleBar, { projectName: 'AI-Stro', lang: 'en' }));
    expect(enHtml).toContain('aria-label="AI-Stro Window Title Bar"');
  });

  it('ProjectRail는 lang 미전달 시 한국어, lang="en" 시 영어 라벨을 렌더링한다', () => {
    const baseProps = {
      projects: SAMPLE_PROJECTS.slice(0, 1),
      activeId: 'p1',
      pendingCount: 0,
      onSelect: () => undefined,
      onCreate: () => undefined,
      onManage: () => undefined,
      onSettings: () => undefined,
    };
    const koHtml = renderToStaticMarkup(createElement(ProjectRail, baseProps));
    expect(koHtml).toContain('aria-label="프로젝트"');
    expect(koHtml).toContain('aria-label="새 프로젝트 만들기"');
    expect(koHtml).toContain('aria-label="전역 설정"');

    const enHtml = renderToStaticMarkup(createElement(ProjectRail, { ...baseProps, lang: 'en' }));
    expect(enHtml).toContain('aria-label="Projects"');
    expect(enHtml).toContain('aria-label="New Project"');
    expect(enHtml).toContain('aria-label="Global Settings"');
  });

  it('OrgSidebar는 lang 미전달 시 한국어, lang="en" 시 영어 핵심 메뉴를 렌더링한다', () => {
    const baseProps = {
      project: SAMPLE_PROJECTS[0]!,
      sessions: [],
      states: {},
      activeKey: null,
      view: 'office' as const,
      pendingCount: 0,
      previewCount: 0,
      estop: false,
      dryRun: true,
      onSession: () => undefined,
      onView: () => undefined,
      onApprovals: () => undefined,
      onPreview: () => undefined,
      onEstop: () => undefined,
    };
    const koHtml = renderToStaticMarkup(createElement(OrgSidebar, baseProps));
    expect(koHtml).toContain('오피스 뷰 (Live)');
    expect(koHtml).toContain('작업 트리');
    expect(koHtml).toContain('통합 컨펌함');
    expect(koHtml).toContain('긴급 정지 (E-STOP)');

    const enHtml = renderToStaticMarkup(createElement(OrgSidebar, { ...baseProps, lang: 'en' }));
    expect(enHtml).toContain('Office View (Live)');
    expect(enHtml).toContain('Work Tree');
    expect(enHtml).toContain('Approval Center');
    expect(enHtml).toContain('Emergency Stop (E-STOP)');
  });
});

describe('TASK-470 REQ-2: McpToolboxPanel 검색/필터 · 1클릭 추천 템플릿 · fetch 안내', () => {
  it('filterMcpServers가 검색어와 필터 칩 4종을 정확히 적용한다', () => {
    const all = resolveMcpServers([
      { id: 'context7', name: 'Context7', description: 'docs', preset: true, enabled: true },
    ]);
    expect(filterMcpServers(all, '', 'all').length).toBe(all.length);
    expect(filterMcpServers(all, '', 'enabled').map((s) => s.id)).toEqual(['context7']);
    expect(filterMcpServers(all, '', 'free-no-key').every((s) => s.free !== false && s.envVar === undefined)).toBe(true);
    expect(filterMcpServers(all, '', 'read-only').every((s) => s.externalWrite !== true)).toBe(true);
    expect(filterMcpServers(all, 'workspace_stats', 'all').map((s) => s.id)).toEqual(['local-verify']);
  });

  it('McpToolboxPanel이 검색창, 필터 칩 4종, 추천 커뮤니티 1클릭 카드를 렌더하고 API 키 입력창·DEC-33 위반이 없다', () => {
    const html = renderToStaticMarkup(createElement(McpToolboxPanel, {
      servers: [{ id: 'sequential-thinking', name: 'Sequential Thinking', description: 'already added', preset: false }],
      departments: [{ roleKey: 'claude-dev', dept: '개발팀' }],
      onAddCustom: () => undefined,
    }));
    expect(html).toContain('type="search"');
    expect(html).toContain('무료 · 키 불필요');
    expect(html).toContain('활성화됨');
    expect(html).toContain('읽기 전용');
    expect(html).toContain('추천 커뮤니티 MCP · 1클릭 추가');
    expect(html).toContain('Sequential Thinking');
    expect(html).toContain('MCP Everything');
    expect(html).toContain('추가됨');
    expect(html).toContain('1클릭 추가');
    expect(html).not.toMatch(/type="password"/i);
    expect(html).not.toMatch(/\bstyle\s*=/);

    const panelSrc = readFileSync(
      resolve(APP_ROOT, 'src/renderer/components/settings/McpToolboxPanel.tsx'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const cssSrc = readFileSync(
      resolve(APP_ROOT, 'src/renderer/styles/v18-mcp-org.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/\bstyle\s*=/);
    expect(cssSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(MCP_QUICK_TEMPLATES.length).toBeGreaterThanOrEqual(2);
    expect(MCP_QUICK_TEMPLATES.every((t) => /@\d+\.\d+\.\d+/.test(t.args))).toBe(true);
  });

  it('catalog.ts의 fetch 프리셋은 npm E404 안내(uvx mcp-server-fetch)를 포함한다', () => {
    const fetchPreset = OFFICIAL_PRESETS.find((p) => p.id === 'fetch');
    expect(fetchPreset).toBeDefined();
    expect(fetchPreset?.description).toContain('uvx mcp-server-fetch');
  });
});

describe('TASK-470 REQ-3: TitleBar 다중 프로젝트 백그라운드 요약 점프 배지', () => {
  it('활성 프로젝트만 실행 중일 때는 배지를 숨기고, 타 프로젝트 승인 대기/실행 중일 때는 우선 프로젝트로 표시한다', () => {
    const onlyActiveBusy: Record<string, ProjectBackgroundStatus> = {
      p1: { projectId: 'p1', busyCount: 2, approvalCount: 1, activeClis: ['claude'], watching: true },
      p2: { projectId: 'p2', busyCount: 0, approvalCount: 0, activeClis: [], watching: true },
    };
    expect(summarizeOtherProjectsBg(onlyActiveBusy, SAMPLE_PROJECTS, 'p1').kind).toBeNull();
    const hiddenHtml = renderToStaticMarkup(createElement(TitleBar, {
      projectName: 'Alpha Project',
      projects: SAMPLE_PROJECTS,
      activeId: 'p1',
      bgStatusMap: onlyActiveBusy,
    }));
    expect(hiddenHtml).not.toContain('title-bar-bg-badge');

    const otherBusyOnly: Record<string, ProjectBackgroundStatus> = {
      p1: { projectId: 'p1', busyCount: 1, approvalCount: 0, activeClis: ['claude'], watching: true },
      p2: { projectId: 'p2', busyCount: 3, approvalCount: 0, activeClis: ['codex'], watching: true },
    };
    const busySummary = summarizeOtherProjectsBg(otherBusyOnly, SAMPLE_PROJECTS, 'p1');
    expect(busySummary.kind).toBe('busy');
    expect(busySummary.priorityProjectId).toBe('p2');
    const busyHtmlEn = renderToStaticMarkup(createElement(TitleBar, {
      projectName: 'Alpha Project',
      lang: 'en',
      projects: SAMPLE_PROJECTS,
      activeId: 'p1',
      bgStatusMap: otherBusyOnly,
    }));
    expect(busyHtmlEn).toContain('Other project active 3');

    const approvalPriority: Record<string, ProjectBackgroundStatus> = {
      p1: { projectId: 'p1', busyCount: 1, approvalCount: 0, activeClis: ['claude'], watching: true },
      p2: { projectId: 'p2', busyCount: 4, approvalCount: 0, activeClis: ['codex'], watching: true },
      p3: { projectId: 'p3', busyCount: 1, approvalCount: 2, activeClis: ['agy'], watching: true },
    };
    const approvalSummary = summarizeOtherProjectsBg(approvalPriority, SAMPLE_PROJECTS, 'p1');
    expect(approvalSummary.kind).toBe('approval');
    expect(approvalSummary.priorityProjectId).toBe('p3');
    const approvalHtmlKo = renderToStaticMarkup(createElement(TitleBar, {
      projectName: 'Alpha Project',
      projects: SAMPLE_PROJECTS,
      activeId: 'p1',
      bgStatusMap: approvalPriority,
    }));
    expect(approvalHtmlKo).toContain('타 프로젝트 승인 대기 2');
    expect(approvalHtmlKo).toContain('Gamma Project');
  });
});
