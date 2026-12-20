/**
 * TASK-160(v1.2.0 UI 마감): AI 잔여 한도 명칭·접기 · 6-AI 로고 단일색 1안 · 상태 점 색상 · 🌙 자리비움 모드 UI ·
 * 6-AI 설정 일치(Head 4종 / Body 6종 우선순위 · 규칙 파일 6종 · wizard removeRole canLeadAs 승격).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AwayModeSettings, GlobalAppSettings, PersonalPlansConfig, ProjectSummary } from '../../../contracts/ipc-channels';
import { OrgSidebar, QUOTA_COLLAPSED_STORAGE_KEY } from '../../../src/renderer/components/shell/OrgSidebar';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { ProjectManageModal } from '../../../src/renderer/components/project/ProjectManageModal';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import {
  AWAY_TIMER_PRESETS,
  DEFAULT_AWAY_PRESET_ID,
  applyAwayPreset,
  awayPresetOf,
  createAwayReturnSignal,
  formatAwayStatusText,
  resolveAwayMode,
  toggleAwayMode,
} from '../../../src/renderer/logic/away';
import { DEFAULT_BODY_PRIORITY, resolveFailoverSettings } from '../../../src/renderer/logic/failover';
import { RULE_FILES } from '../../../src/renderer/logic/project-manage';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { buildRolesForOrg, removeRole, canLeadAs, cliToAi, validateRoles } from '../../../src/renderer/logic/wizard';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const PROJECT: ProjectSummary = {
  id: 'p1', name: 'DEMO', initials: 'DEM', dirPath: 'C:\\Dev\\DEMO', kitVersion: 'v1.0', orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' },
  roles: [], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z',
};

function sidebar(settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS): string {
  return renderToStaticMarkup(createElement(OrgSidebar, {
    project: PROJECT, sessions: [], states: {}, quota: DEMO_QUOTA, settings, activeKey: null, view: 'office',
    pendingCount: 0, previewCount: 0, estop: false, dryRun: true, onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
  }));
}

const awayOn: AwayModeSettings = { active: true, source: 'manual', expiresAt: null, autoOnScreenLock: true, updatedAt: '2026-12-17T10:00:00.000Z' };

describe('REQ-2 logic/away.ts — 타이머 4종 · 상태 문구', () => {
  it('타이머 프리셋은 1h·3h·4h·직접 끌 때까지 이며 기본값은 until-off다', () => {
    expect(AWAY_TIMER_PRESETS).toEqual([
      { id: '1h', label: '1h', minutes: 60 },
      { id: '3h', label: '3h', minutes: 180 },
      { id: '4h', label: '4h', minutes: 240 },
      { id: 'until-off', label: '직접 끌 때까지', minutes: null },
    ]);
    expect(DEFAULT_AWAY_PRESET_ID).toBe('until-off');
  });

  it('applyAwayPreset: 1h/3h/4h는 now + 분 만큼 expiresAt을 만들고 until-off는 null', () => {
    const now = Date.parse('2026-12-17T10:00:00.000Z');
    expect(applyAwayPreset(awayOn, '1h', now).expiresAt).toBe('2026-12-17T11:00:00.000Z');
    expect(applyAwayPreset(awayOn, '3h', now).expiresAt).toBe('2026-12-17T13:00:00.000Z');
    expect(applyAwayPreset(awayOn, '4h', now).expiresAt).toBe('2026-12-17T14:00:00.000Z');
    expect(applyAwayPreset(awayOn, 'until-off', now).expiresAt).toBeNull();
    expect(applyAwayPreset(awayOn, '1h', now)).toMatchObject({ active: true, source: 'manual', updatedAt: '2026-12-17T10:00:00.000Z' });
  });

  it('awayPresetOf: expiresAt이 없으면 until-off, 있으면 남은 시간에 가장 가까운 프리셋', () => {
    const now = Date.parse('2026-12-17T10:00:00.000Z');
    expect(awayPresetOf(awayOn, now)).toBe('until-off');
    expect(awayPresetOf({ ...awayOn, expiresAt: '2026-12-17T11:00:00.000Z' }, now)).toBe('1h');
    expect(awayPresetOf({ ...awayOn, expiresAt: '2026-12-17T13:00:00.000Z' }, now)).toBe('3h');
    expect(awayPresetOf({ ...awayOn, expiresAt: '2026-12-17T14:00:00.000Z' }, now)).toBe('4h');
  });

  it('toggleAwayMode: OFF↔ON을 뒤집고 source는 manual, expiresAt은 null', () => {
    const now = Date.parse('2026-12-17T10:00:00.000Z');
    const on = toggleAwayMode(undefined, now);
    expect(on).toMatchObject({ active: true, source: 'manual', expiresAt: null, autoOnScreenLock: true });
    expect(toggleAwayMode(on, now)).toMatchObject({ active: false, source: 'manual', expiresAt: null });
  });

  it('formatAwayStatusText: 꺼짐=자동 감지 · 만료 시각 있으면 종료 예정 HH:MM · 없으면 직접 끌 때까지 유지', () => {
    expect(formatAwayStatusText(undefined)).toBe('자동 감지');
    expect(formatAwayStatusText({ ...awayOn, active: false })).toBe('자동 감지');
    expect(formatAwayStatusText(awayOn)).toBe('직접 끌 때까지 유지');
    const end = new Date(2026, 11, 17, 9, 5, 0).toISOString();
    expect(formatAwayStatusText({ ...awayOn, expiresAt: end })).toBe('종료 예정 09:05');
    expect(formatAwayStatusText({ ...awayOn, expiresAt: 'invalid' })).toBe('직접 끌 때까지 유지');
  });

  it('resolveAwayMode: 생략 = 꺼짐 + 화면보호기 자동 감지 켜짐', () => {
    expect(resolveAwayMode(undefined)).toEqual({ active: false, source: 'manual', expiresAt: null, autoOnScreenLock: true, autoOnLidClose: true, updatedAt: '' });
    expect(resolveAwayMode({ ...awayOn, autoOnScreenLock: false }).autoOnScreenLock).toBe(false);
  });

  it('자동 상태를 받은 첫 입력에서는 건너뛰고 복귀 신호 이후 첫 입력마다 한 번 안내한다', () => {
    const auto = { ...awayOn, source: 'lid-close' as const };
    const signal = createAwayReturnSignal();
    signal.observe(auto);
    expect(signal.take()).toBe(false);
    signal.observe(auto);
    signal.observe(auto);
    expect(signal.take()).toBe(true);
    expect(signal.take()).toBe(false);
    signal.observe(auto);
    signal.observe(auto);
    expect(signal.take()).toBe(true);
    signal.observe(auto);
    signal.observe(toggleAwayMode(auto));
    expect(signal.take()).toBe(false);
    expect(toggleAwayMode({ ...auto, autoOnLidClose: false })).toMatchObject({ active: false, autoOnLidClose: false });
  });

});

describe('REQ-1·2 OrgSidebar — AI 잔여 한도 명칭·접기·자리비움 스위치·긴급 정지', () => {
  it('명칭이 `AI 잔여 한도`로 바뀌고 `구독 잔여 밸런스`가 남지 않는다', () => {
    const html = sidebar();
    expect(html).toContain('AI 잔여 한도');
    expect(html).not.toContain('구독 잔여 밸런스');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('class="balance-rows"');
  });

  it('하단 배치 순서: AI 잔여 한도 → 🌙 자리비움 스위치 → ■ 긴급 정지', () => {
    const html = sidebar();
    const quotaAt = html.indexOf('AI 잔여 한도');
    const awayAt = html.indexOf('자리비움 모드');
    const estopAt = html.indexOf('긴급 정지 (E-STOP)');
    expect(quotaAt).toBeGreaterThan(-1);
    expect(awayAt).toBeGreaterThan(quotaAt);
    expect(estopAt).toBeGreaterThan(awayAt);
  });

  it('자리비움 스위치는 role="switch" · aria-checked=false · OFF, 부제에 화면보호기 자동 감지 상태', () => {
    const html = sidebar();
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('>OFF</button>');
    expect(html).toContain('화면보호기 자동 감지 켜짐');
    expect(html).not.toContain('away-row on');
    expect(html).not.toContain('timer-chips');
  });

  it('자리비움 ON이면 금빛 강조(.away-row on) · ON · 상태 부제 · 타이머 칩 4종', () => {
    const html = sidebar({ ...DEFAULT_GLOBAL_SETTINGS, awayMode: awayOn });
    expect(html).toContain('away-row on');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('>ON</button>');
    expect(html).toContain('자리비움 중');
    expect(html).toContain('직접 끌 때까지 유지');
    for (const label of ['>1h<', '>3h<', '>4h<', '>직접 끌 때까지<']) expect(html).toContain(label);
    expect(html).toContain('긴급 정지 (E-STOP)');
  });

  it('접힘 저장 키와 접힘 로직: .balance-rows만 조건부 렌더되고 자리비움·긴급 정지는 항상 남는다', () => {
    expect(QUOTA_COLLAPSED_STORAGE_KEY).toBe('aistro:quota-collapsed');
    const source = src('components/shell/OrgSidebar.tsx');
    expect(source).toContain("{!quotaCollapsed && <div className=\"balance-rows\" id=\"quota-balance-rows\">");
    // 자리비움 카드와 긴급 정지 버튼은 quotaCollapsed 조건 밖에 있다.
    const collapsedBlock = source.slice(source.indexOf('{!quotaCollapsed && <div className="balance-rows"'), source.indexOf('away-row'));
    expect(collapsedBlock).not.toContain('away-row');
    expect(source).toContain("quotaCollapsed ? '▸' : '▾'");
    expect(source).toContain('AI 잔여 한도');
    expect(source.indexOf('away-row')).toBeLessThan(source.indexOf('estop-full'));
  });
});

describe('REQ-1 CSS — 6-AI 단일색 1안 · 상태 점 색상 · HEX 0건', () => {
  const baseCss = stripComments(src('styles/base.css'));
  const layoutCss = stripComments(src('styles/layout.css'));

  it('다크(Nocturne) 6-AI fill/dot 색상이 정본 rgb와 일치한다', () => {
    expect(baseCss).toContain('.fill-claude { background: rgb(224, 123, 86); }');
    expect(baseCss).toContain('.fill-codex { background: rgb(16, 185, 129); }');
    expect(baseCss).toMatch(/\.fill-gemini, \.fill-agy \{ background: rgb\(66, 133, 244\); \}/);
    expect(baseCss).toContain('.fill-copilot { background: rgb(167, 139, 250); }');
    expect(baseCss).toContain('.fill-deepseek { background: rgb(34, 211, 238); }');
    expect(baseCss).toContain('.fill-grok { background: rgb(229, 231, 235); }');
    expect(baseCss).toContain('.dot-claude { background: rgb(224, 123, 86); }');
    expect(baseCss).toContain('.dot-grok { background: rgb(229, 231, 235); }');
  });

  it('라이트(Paper, .theme-paper / [data-theme=paper]) 색상이 정본 rgb와 일치한다', () => {
    expect(baseCss).toContain('.theme-paper .fill-claude, [data-theme=\'paper\'] .fill-claude { background: rgb(198, 93, 59); }');
    expect(baseCss).toContain('.theme-paper .fill-codex, [data-theme=\'paper\'] .fill-codex { background: rgb(13, 148, 104); }');
    expect(baseCss).toMatch(/\[data-theme='paper'\] \.fill-gemini[^{]*\{ background: rgb\(37, 99, 235\); \}/);
    expect(baseCss).toContain('.theme-paper .fill-copilot, [data-theme=\'paper\'] .fill-copilot { background: rgb(124, 58, 237); }');
    expect(baseCss).toContain('.theme-paper .fill-deepseek, [data-theme=\'paper\'] .fill-deepseek { background: rgb(8, 145, 178); }');
    expect(baseCss).toContain('.theme-paper .fill-grok, [data-theme=\'paper\'] .fill-grok { background: rgb(51, 65, 85); }');
    expect(baseCss).toContain('.theme-paper .dot-claude, [data-theme=\'paper\'] .dot-claude { background: rgb(198, 93, 59); }');
    expect(baseCss).toContain('.theme-paper .dot-grok, [data-theme=\'paper\'] .dot-grok { background: rgb(51, 65, 85); }');
  });

  it('주간/월간 보조 막대(.is-secondary)는 opacity 0.62다', () => {
    expect(layoutCss).toContain('.balance-track > span.is-secondary { opacity: 0.62; }');
  });

  it('상태 점 색상: 작업 중=--st-run · 쉬는 중=--st-done · 컨펌=--st-warn', () => {
    expect(layoutCss).toContain('.status-dot.dot-work { background: var(--st-run); }');
    expect(layoutCss).toContain('.status-dot.dot-ready { background: var(--st-done); }');
    expect(layoutCss).toContain('.status-dot.dot-warn { background: var(--st-warn); }');
  });

  it('layout.css·base.css·이번 작업 TSX에 HEX 컬러·인라인 style={}가 없다', () => {
    expect(layoutCss).not.toMatch(HEX);
    expect(baseCss).not.toMatch(HEX);
    for (const file of [
      'components/shell/OrgSidebar.tsx', 'components/shell/Studio.tsx', 'components/views/SettingsView.tsx',
      'components/project/ProjectManageModal.tsx', 'logic/away.ts', 'logic/failover.ts', 'logic/wizard.ts',
      'data/useGlobal.ts',
    ]) {
      expect(src(file), file).not.toMatch(/style=\{/);
    }
  });
});

describe('REQ-2·3 SettingsView · ProjectManageModal · wizard', () => {
  const globalData = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS): GlobalData => ({
    settings, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
    refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null), shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
  });
  const renderSettings = () => renderToStaticMarkup(createElement(SettingsView, {
    policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: globalData(), projectId: 'demo',
    onTheme: noop, onPolicy: noop, onOpenSetup: noop,
  }));

  it('요금제 머리글이 `AI 요금제 · 실시간 한도 자동 감지`이고 `4사 요금제`가 없다', () => {
    const html = renderSettings();
    expect(html).toContain('AI 요금제 · 실시간 한도 자동 감지');
    expect(html).not.toContain('4사 요금제');
  });

  it('Head 6종 / Body 6종 권한대행 우선순위가 분리 표시되고 둘 다 deepseek·grok이 포함된다(DEC-259)', () => {
    // 정책 탭은 기본 탭(quota) SSR에 나오지 않으므로 소스 구조로 확인한다(기존 head-failover 테스트와 같은 방식).
    const text = src('components/views/SettingsView.tsx');
    expect(text).toContain('Head 권한대행 우선순위 (6종)');
    expect(text).toContain('Body 권한대행 우선순위 (6종)');
    expect(text).toContain('aria-label="Head 권한대행 후보 우선순위"');
    expect(text).toContain('aria-label="Body 권한대행 후보 우선순위"');
    expect(text).toContain('{bodyPriority.map((cli, i) => (');
    expect(text).toContain('bodyPriority: moveCandidatePriority(bodyPriority, cli, ');
    expect(text).toContain('candidatePriority: moveCandidatePriority(failover.candidatePriority, cli, ');
    expect(text).toContain("const bodyPriority = failover.bodyPriority ?? DEFAULT_BODY_PRIORITY;");
  });

  it('resolveFailoverSettings는 저장된 bodyPriority를 6-AI로 정리하고 없으면 생략한다', () => {
    expect(DEFAULT_BODY_PRIORITY).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    const bare = resolveFailoverSettings(undefined);
    expect(bare.bodyPriority).toBeUndefined();
    expect(bare.candidatePriority).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    const withBody = resolveFailoverSettings({ ...bare, bodyPriority: ['grok', 'grok', 'claude'] });
    expect(withBody.bodyPriority).toEqual(['grok', 'claude', 'agy', 'codex', 'copilot', 'deepseek']);
  });

  it('설정 화면에 `화면보호기·잠금 시 자동 자리비움 전환` 토글이 있고 기본값은 켜짐이다', () => {
    const text = src('components/views/SettingsView.tsx');
    expect(text).toContain('화면보호기·잠금 시 자동 자리비움 전환');
    expect(text).toContain('checked={away.autoOnScreenLock}');
    expect(text).toContain('autoOnScreenLock: e.target.checked');
    expect(text).toContain('덮개를 닫으면 자리비움 자동 켜기');
    expect(text).toContain('autoOnLidClose: e.target.checked');
    expect(resolveAwayMode(undefined).autoOnScreenLock).toBe(true);
  });

  it('RULE_FILES는 6개 규칙 파일(START · GEMINI · CLAUDE · GPT · DEEPSEEK · GROK)을 연다', () => {
    expect(RULE_FILES).toEqual(['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md']);
    const html = renderToStaticMarkup(createElement(ProjectManageModal, {
      project: PROJECT, initialTab: 'rules', globalPlans: PROJECT.plans as PersonalPlansConfig, slotUse: null,
      onClose: noop, onUpdated: noop, onDeleted: noop,
    }));
    for (const file of ['DEEPSEEK.md', 'GROK.md']) expect(html).toContain(`>${file}</button>`);
    expect(html).toContain('6개 지침 파일');
  });

  it('wizard removeRole: Head가 사라질 때 Body 전용 AI(deepseek·grok)는 건너뛰고 canLeadAs 역할을 Head로 승격한다', () => {
    const plans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro' };
    const roles = buildRolesForOrg('A', plans);
    const head = roles.find((r) => r.rank === 'Head')!;
    // Head 제거 후 첫 역할이 Body 전용 AI가 되도록 순서를 고정한다.
    const custom = [
      { ...roles[0]!, id: 'h', rank: 'Head' as const, cli: 'claude' as const },
      { ...roles[1]!, id: 'd', rank: 'Body' as const, cli: 'deepseek' as const },
      { ...roles[2]!, id: 'g', rank: 'Body' as const, cli: 'grok' as const },
      { ...roles[1]!, id: 'c', rank: 'Body' as const, cli: 'codex' as const },
    ];
    const next = removeRole(custom, 'h');
    const promoted = next.find((r) => r.rank === 'Head');
    expect(promoted?.id).toBe('c');
    expect(canLeadAs(cliToAi(promoted!.cli), 'Head')).toBe(true);
    expect(next.filter((r) => r.rank === 'Head')).toHaveLength(1);
    expect(validateRoles(next)).toEqual([]);
    // 정상 케이스: 이미 Head가 있으면 그대로 둔다.
    expect(removeRole(custom, 'd').find((r) => r.id === 'h')?.rank).toBe('Head');
    // 승격 가능한 역할이 하나도 없으면(전원 Body 전용) 기존처럼 첫 역할을 Head로 둔다.
    const onlyBodyOnly = custom.filter((r) => r.id === 'h' || r.id === 'd' || r.id === 'g').map((r) => (r.id === 'h' ? { ...r, cli: 'claude' as const } : r));
    const fallback = removeRole(onlyBodyOnly, 'h');
    expect(fallback[0]?.rank).toBe('Head');
  });

  it('Studio는 자리비움 배너와 스위치를 표시하고 Head 통지를 중복 전송하지 않는다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).not.toContain('buildAwayStartPrompt');
    expect(studio).not.toContain('buildAwayReturnPrompt');
    expect(studio).toContain('away-pill');
    expect(studio).toContain('자리비움 모드 ON');
    expect(studio).toContain('복귀하기 (OFF)');
    expect(studio).toContain('자리비움 모드가 자동으로 켜졌습니다. 돌아오셨나요?');
    expect(studio).toContain('계속 유지');
    expect(studio).toContain('디스코드 #컨펌함 알림 활성');
    expect(studio).not.toContain('awayPrevActiveRef');
    expect(studio).toContain('onAwayMode={(next) => void global.setAwayMode(next)}');
    const global = src('data/useGlobal.ts');
    expect(global).toContain("ipc.on('away:changed'");
    expect(global).toContain("updateSettings({ awayMode: next })");
  });
});
