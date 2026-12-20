/**
 * TASK-186(DEC-264 · Q-147:2 · TASK-184 HIGH-1) · TASK-322(DEC-312 2단계 5-AI 정합):
 * ① Computer Use 설정 — logic/settings 기본값·정규화·병합, SettingsView 카드·체크박스 5개·고위험 배지·1-AI 락 안내·저장식.
 * ② 조직 개편 카드 살아있는 조직도 표시 & beforeRoles 드리프트 경고.
 * ③ DEC-33: CSS HEX 0건 · JSX 인라인 style={{}} 0건.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { RoleProposalCard, isRestructureRoleDrift } from '../../../src/renderer/components/project/RoleProposalCard';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import {
  COMPUTER_USE_CLIS,
  DEFAULT_GLOBAL_SETTINGS,
  mergeSettings,
  resolveComputerUse,
} from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const ALL_OFF = { claude: false, codex: false, grok: false, agy: false, copilot: false };

describe('REQ-1 logic/settings — Computer Use 기본값·정규화·병합', () => {
  it('TASK-322(DEC-312 2단계): 5-AI(claude·codex·grok·agy·copilot) 기본값은 전부 false(꺼짐)이고 deepseek은 제외된다', () => {
    expect(COMPUTER_USE_CLIS).toEqual(['claude', 'codex', 'grok', 'agy', 'copilot']);
    expect(COMPUTER_USE_CLIS).not.toContain('deepseek');
    expect(DEFAULT_GLOBAL_SETTINGS.computerUse).toEqual(ALL_OFF);
    expect(resolveComputerUse(undefined)).toEqual(ALL_OFF);
    expect(resolveComputerUse({})).toEqual(ALL_OFF);
    expect(resolveComputerUse({ claude: true })).toEqual({ ...ALL_OFF, claude: true });
    expect(resolveComputerUse({ codex: true })).toEqual({ ...ALL_OFF, codex: true });
    expect(resolveComputerUse({ grok: true })).toEqual({ ...ALL_OFF, grok: true });
    expect(resolveComputerUse({ agy: true })).toEqual({ ...ALL_OFF, agy: true });
    expect(resolveComputerUse({ copilot: true })).toEqual({ ...ALL_OFF, copilot: true });
    expect(resolveComputerUse({ claude: true, codex: true, grok: true, agy: true, copilot: true })).toEqual({ claude: true, codex: true, grok: true, agy: true, copilot: true });
  });

  it('비불리언/비정상 값은 false로 본다', () => {
    expect(resolveComputerUse({ claude: 'yes' as unknown as boolean, codex: 1 as unknown as boolean, grok: 1 as unknown as boolean, agy: '' as unknown as boolean, copilot: null as unknown as boolean })).toEqual(ALL_OFF);
    expect(resolveComputerUse(null as unknown as undefined)).toEqual(ALL_OFF);
  });

  it('mergeSettings는 computerUse를 기존 값에 얕게 합친다(다른 키 유지)', () => {
    const on = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { computerUse: { claude: true } });
    expect(on.computerUse).toEqual({ ...ALL_OFF, claude: true });
    const both = mergeSettings(on, { computerUse: { codex: true } });
    expect(both.computerUse).toEqual({ ...ALL_OFF, claude: true, codex: true });
    const off = mergeSettings(both, { computerUse: { claude: false } });
    expect(off.computerUse).toEqual({ ...ALL_OFF, codex: true });
    const extra = mergeSettings(off, { computerUse: { grok: true, agy: true, copilot: true } });
    expect(extra.computerUse).toEqual({ claude: false, codex: true, grok: true, agy: true, copilot: true });
    // 다른 설정은 건드리지 않는다.
    expect(mergeSettings(on, { officeAnimation: 'static' }).computerUse).toEqual({ ...ALL_OFF, claude: true });
  });
});

describe('REQ-1 SettingsView — Computer Use 토글 카드', () => {
  const globalData = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS): GlobalData => ({
    settings, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
    refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
  });
  // TASK-258: Computer Use 카드는 `보안 · 승인 · MCP`(security) 카테고리로 이동했다.
  const render = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS) => renderToStaticMarkup(createElement(SettingsView, {
    policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: globalData(settings), projectId: 'demo',
    onTheme: noop, onPolicy: noop, onOpenSetup: noop, initialTab: 'security',
  }));

  it('TASK-322: 제목·고위험 배지·5-AI 체크박스(기본 꺼짐)·1-AI 락 안내·안전 안내를 렌더한다', () => {
    const html = render();
    expect(html).toContain('computer-use-settings');
    expect(html).toContain('Computer Use (화면 · 마우스 · 키보드 제어)');
    expect(html).toContain('computer-use-risk-badge');
    expect(html).toContain('고위험');
    const labels = ['Claude', 'Codex', 'Grok', 'Gemini(agy)', 'Copilot'];
    const esc = (label: string) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const label of labels) {
      const input = new RegExp(`<input[^>]*aria-label="${esc(label)} Computer Use 활성화"[^>]*>`).exec(html)?.[0] ?? '';
      expect(input, label).toContain('type="checkbox"');
      expect(input, label).not.toContain('checked');
    }
    expect(html).not.toContain('DeepSeek Computer Use');
    // 설명 문구
    expect(html).toContain('--chrome 브라우저 + AI-Stro 내장 로컬 Windows 데스크톱 MCP(스크린샷·창 조회·클릭·입력·스크롤).');
    expect(html).toContain('공식 Windows 네이티브 computer_use 기능(-c features.computer_use=true).');
    expect(html).toContain('Grok ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.');
    expect(html).toContain('Gemini(agy) ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.');
    expect(html).toContain('Copilot ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.');
    // 1-AI 락·앱 창 한정·E-STOP 안내
    expect(html).toContain('동시에 1개 AI만 화면 제어 가능(1-AI 락) · 앱 창 한정 · E-STOP 즉시 중단');
    // 안전 안내
    expect(html).toContain('기본 꺼짐 · 변경 사항은 다음 세션 시작부터 적용됩니다 · E-STOP(긴급 정지)으로 모든 화면 제어를 즉시 차단하며, 데스크톱 조작 도구는 매번 사용자 승인을 거칩니다.');
  });

  it('설정값이 켜져 있으면 해당 체크박스가 checked로 렌더된다', () => {
    const html = render({ ...DEFAULT_GLOBAL_SETTINGS, computerUse: { claude: true, codex: false, grok: true, agy: false, copilot: true } });
    const esc = (label: string) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const input = (label: string) => new RegExp(`<input[^>]*aria-label="${esc(label)} Computer Use 활성화"[^>]*>`).exec(html)?.[0] ?? '';
    expect(input('Claude')).toContain('checked');
    expect(input('Codex')).not.toContain('checked');
    expect(input('Grok')).toContain('checked');
    expect(input('Gemini(agy)')).not.toContain('checked');
    expect(input('Copilot')).toContain('checked');
  });

  it('저장식: COMPUTER_USE_CLIS 5종을 map으로 렌더하고 save({ computerUse }) — settings:global-update만 사용', () => {
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain('save({ computerUse: { ...computerUse, [cli]: checked } }');
    expect(view).toContain('COMPUTER_USE_CLIS.map((cli) => (');
    expect(view).toContain('onChange={(e) => saveComputerUse(cli, e.target.checked)}');
    expect(view).toContain('checked={computerUse[cli]}');
    expect(view).not.toMatch(/ipc\.invoke\('settings:global-update'/);
  });
});

describe('REQ-2 RoleProposalCard — 살아있는 조직도 & 드리프트 경고 (TASK-184 HIGH-1)', () => {
  const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'disabled' };
  const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' };
  const OLD_BODY: ProjectRoleSpec = { rank: 'Body', dept: '코어·UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };
  const QA: ProjectRoleSpec = { rank: 'Body', dept: 'QA', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' };
  const NEW_BODY: ProjectRoleSpec = { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };

  const BEFORE: readonly ProjectRoleSpec[] = [HEAD, OLD_BODY, QA];
  const AFTER: readonly ProjectRoleSpec[] = [HEAD, { ...OLD_BODY, dept: '코어 개발팀' }, NEW_BODY, QA];

  function proposal(patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload {
    return {
      proposalId: 'rp-split',
      proposedBy: 'head',
      reason: '일이 몰려 대기가 깁니다.',
      role: NEW_BODY,
      status: 'pending',
      createdAt: '2026-12-18T00:00:00Z',
      kind: 'split',
      title: '코어·UI 개발팀 → 코어 개발팀 + UI 개발팀',
      beforeRoles: BEFORE,
      afterRoles: AFTER,
      metrics: [{ value: '69%', label: '집중' }],
      effects: ['효과'],
      tradeoffs: ['위험'],
      irreversibleNote: '되돌릴 수 없음',
      ...patch,
    };
  }

  const render = (roles: readonly ProjectRoleSpec[], p: RoleProposalPayload = proposal()) => renderToStaticMarkup(createElement(RoleProposalCard, {
    proposals: [p], roles, plans: PLANS, onDecide: async () => null,
  }));

  it('isRestructureRoleDrift: beforeRoles가 없거나 같으면 false, 구성이 다르면 true', () => {
    expect(isRestructureRoleDrift({ beforeRoles: undefined }, BEFORE)).toBe(false);
    expect(isRestructureRoleDrift({ beforeRoles: [] }, BEFORE)).toBe(false);
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, BEFORE)).toBe(false);
    // 이름 변경
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, [HEAD, { ...OLD_BODY, dept: '코어팀' }, QA])).toBe(true);
    // AI·모델·추론·scope·group 변경, 추가/삭제도 드리프트
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, [HEAD, { ...OLD_BODY, model: 'Opus 5.5' }, QA])).toBe(true);
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, [HEAD, { ...OLD_BODY, scope: '메인' }, QA])).toBe(true);
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, BEFORE.slice(0, 2))).toBe(true);
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, [...BEFORE, NEW_BODY])).toBe(true);
    // 살아있는 roles가 비어 있으면(폴백) 드리프트로 보지 않는다.
    expect(isRestructureRoleDrift({ beforeRoles: BEFORE }, [])).toBe(false);
  });

  it('"현재" 열은 살아있는 roles를 표시한다(beforeRoles와 달라도 최신 이름이 보인다)', () => {
    const live: readonly ProjectRoleSpec[] = [HEAD, { ...OLD_BODY, dept: '코어·UI 개발팀(현재)' }, QA];
    const html = render(live);
    const beforeCol = html.slice(html.indexOf('org-ba-before'), html.indexOf('org-ba-after'));
    expect(beforeCol).toContain('코어·UI 개발팀(현재)');
    // 카드가 beforeRoles(제안 당시 옛 이름)만 보여 주지 않는다.
    expect(beforeCol).not.toContain('>코어·UI 개발팀 ·');
  });

  it('살아있는 roles와 beforeRoles가 다르면 드리프트 경고(role="alert")를 표시한다', () => {
    const live: readonly ProjectRoleSpec[] = [HEAD, { ...OLD_BODY, dept: '리네임팀' }, QA];
    const html = render(live);
    expect(html).toContain('org-drift-warning');
    expect(html).toContain('role="alert"');
    expect(html).toContain('제안 이후 조직도가 변경되었습니다 — 최신 구성으로 개편안을 다시 제안받으세요.');
  });

  it('살아있는 roles가 beforeRoles와 같으면 드리프트 경고가 없다', () => {
    const html = render(BEFORE);
    expect(html).not.toContain('org-drift-warning');
    expect(html).not.toContain('제안 이후 조직도가 변경되었습니다');
  });

  it('살아있는 roles가 비어 있으면 beforeRoles로 폴백하고 드리프트 경고를 띄우지 않는다', () => {
    const html = render([]);
    const beforeCol = html.slice(html.indexOf('org-ba-before'), html.indexOf('org-ba-after'));
    expect(beforeCol).toContain('코어·UI 개발팀');
    expect(html).not.toContain('org-drift-warning');
  });

  it('RoleProposalCard는 RestructureCard에 살아있는 roles prop을 전달한다', () => {
    const card = src('components/project/RoleProposalCard.tsx');
    expect(card).toContain('<RestructureCard key={p.proposalId} proposal={p} roles={roles} plans={plans}');
    expect(card).toContain('const before = roles.length > 0 ? roles : (proposal.beforeRoles ?? []);');
  });
});

describe('REQ-3 DEC-33: CSS HEX 0건 · JSX 인라인 style 0건', () => {
  it('이번 작업이 만진 CSS·TSX 파일에 원시 HEX와 인라인 style={{}}가 없다', () => {
    for (const file of ['logic/settings.ts', 'components/views/SettingsView.tsx', 'components/project/RoleProposalCard.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
      expect(src(file), file).not.toMatch(/style=\{\{/);
    }
    expect(stripComments(src('styles/layout.css'))).not.toMatch(HEX);
    expect(stripComments(src('styles/office.css'))).not.toMatch(HEX);
    expect(stripComments(src('styles/org-restructure.css'))).not.toMatch(HEX);
  });

  it('렌더 결과에도 인라인 style·HEX가 없다', () => {
    const globalData: GlobalData = {
      settings: { ...DEFAULT_GLOBAL_SETTINGS, computerUse: { claude: true, codex: true, grok: true, agy: true, copilot: true } }, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
      refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
      shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
    };
    const html = renderToStaticMarkup(createElement(SettingsView, {
      policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: globalData, projectId: 'demo', onTheme: noop, onPolicy: noop, onOpenSetup: noop,
    }));
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(HEX);
  });
});
