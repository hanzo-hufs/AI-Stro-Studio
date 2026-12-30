/**
 * TASK-322 — v1.7.0 설정 5-AI Computer Use · full-access 라벨/전역차단 · 대행 1단계 전환 · 모달 Esc 복구 · Inspector 정리.
 * - REQ-1: logic/settings 5-AI CU·SESSION_PERMISSION_MODE_OPTIONS·permissionModeLabel, SettingsView 5-AI 토글·1-AI 락 안내·릴리스 노트 연결
 * - REQ-2: ManualFailoverModal 대행 1단계 전환·Escape, RetireRoleDialog·ShutdownModal Escape, Inspector 제목 상시 표시
 * - REQ-3: DEC-33(HEX=0 · style=0) 및 정적 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings, ProjectRoleSpec, ShutdownProgressPayload, ShutdownStepState } from '../../../contracts/ipc-channels';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import { ManualFailoverModal, type ManualFailoverProps } from '../../../src/renderer/components/shell/ManualFailoverModal';
import { ShutdownModal, canCancelShutdown } from '../../../src/renderer/components/shell/ShutdownModal';
import { RetireRoleDialog } from '../../../src/renderer/components/project/RetireRoleDialog';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import {
  COMPUTER_USE_CLIS,
  DEFAULT_GLOBAL_SETTINGS,
  PERMISSION_MODE_OPTIONS,
  SESSION_PERMISSION_MODE_OPTIONS,
  isAllowedReleaseUrl,
  permissionModeLabel,
  resolveComputerUse,
} from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

function globalData(settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS, updateState: GlobalData['updateState'] = null): GlobalData {
  return {
    settings,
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
    updateState,
  };
}

function renderSettings(options: { settings?: GlobalAppSettings; tab?: 'security' | 'system'; updateState?: GlobalData['updateState'] } = {}) {
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: null,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global: globalData(options.settings ?? DEFAULT_GLOBAL_SETTINGS, options.updateState ?? null),
      projectId: 'demo',
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      initialTab: options.tab ?? 'security',
    }),
  );
}

describe('REQ-1 logic/settings — CU 5-AI · full-access 라벨/전역차단', () => {
  it('COMPUTER_USE_CLIS는 claude·codex·grok·agy·copilot 5종이고 기본값은 전부 false다', () => {
    expect(COMPUTER_USE_CLIS).toEqual(['claude', 'codex', 'grok', 'agy', 'copilot']);
    expect(COMPUTER_USE_CLIS).not.toContain('deepseek');
    expect(resolveComputerUse(undefined)).toEqual({ claude: false, codex: false, grok: false, agy: false, copilot: false });
    expect(DEFAULT_GLOBAL_SETTINGS.computerUse).toEqual({ claude: false, codex: false, grok: false, agy: false, copilot: false });
  });

  it('PERMISSION_MODE_OPTIONS(전역)은 custom 포함 5종이고 full-access가 0건이다', () => {
    expect(PERMISSION_MODE_OPTIONS.map((o) => o.id)).toEqual(['proactive', 'ask', 'accept-edits', 'plan', 'custom']);
    expect(PERMISSION_MODE_OPTIONS.some((o) => o.id === 'full-access')).toBe(false);
  });

  it('SESSION_PERMISSION_MODE_OPTIONS는 6종(기존 4종 + full-access + custom)이고 안내 문구가 있다', () => {
    expect(SESSION_PERMISSION_MODE_OPTIONS.map((o) => o.id)).toEqual(['proactive', 'ask', 'accept-edits', 'plan', 'full-access', 'custom']);
    const full = SESSION_PERMISSION_MODE_OPTIONS.find((o) => o.id === 'full-access');
    expect(full?.label).toBe('전체 권한 (위험)');
    expect(full?.hint).toContain('자리비움 중에도 자동 허용');
    const custom = SESSION_PERMISSION_MODE_OPTIONS.find((o) => o.id === 'custom');
    expect(custom?.label).toBe('사용자지정 권한');
  });

  it('permissionModeLabel은 full-access에 전체 권한 (위험)을 돌려주고 기존 4종 라벨을 유지한다', () => {
    expect(permissionModeLabel('full-access')).toBe('전체 권한 (위험)');
    expect(permissionModeLabel('proactive')).toBe('AI 안전 심사');
    expect(permissionModeLabel('ask')).toBe('직접 확인');
    expect(permissionModeLabel('accept-edits')).toBe('편집 자동 · 명령 확인');
    expect(permissionModeLabel('plan')).toBe('읽기 · 계획 전용');
  });
});

describe('REQ-1 SettingsView — 5-AI CU 토글 · 전역 기본 권한 full-access 차단 · 릴리스 노트 연결', () => {
  it('Computer Use 카드에 5-AI 토글과 1-AI 락·앱 창 한정·E-STOP 안내를 렌더한다', () => {
    const html = renderSettings({ tab: 'security' });
    for (const label of ['Claude', 'Codex', 'Grok', 'Gemini(agy)', 'Copilot']) {
      expect(html).toContain(`${label} Computer Use`);
      expect(html).toContain(`aria-label="${label} Computer Use 활성화"`);
    }
    expect(html).toContain('동시에 1개 AI만 화면 제어 가능(1-AI 락) · 앱 창 한정 · E-STOP 즉시 중단');
  });

  it('전역 기본 편집 권한 드롭다운에는 full-access 옵션이 없다(4종만)', () => {
    const html = renderSettings({ tab: 'security' });
    const permSelect = /<select[^>]*id="[^"]*-perm"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
    expect(permSelect).toContain('value="proactive"');
    expect(permSelect).toContain('value="ask"');
    expect(permSelect).toContain('value="accept-edits"');
    expect(permSelect).toContain('value="plan"');
    expect(permSelect).not.toContain('full-access');
    expect(permSelect).not.toContain('전체 권한');
  });

  it('UpdateSettingsCard 호출부가 onOpenReleaseUrl을 전달해 릴리스 노트 버튼을 활성화한다', () => {
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain('onOpenReleaseUrl={(url) => {');
    expect(view).toContain('if (!isAllowedReleaseUrl(url)) return;');
    expect(view).toContain("window.open(url, '_blank', 'noopener,noreferrer');");
    // available 상태 + GitHub 릴리스 URL이면 버튼이 SSR 결과에 나타난다.
    const html = renderSettings({
      tab: 'system',
      updateState: {
        status: 'available', reason: null, message: '새 버전이 있습니다.', currentVersion: '1.6.0', latestVersion: '1.7.0',
        releaseUrl: 'https://github.com/hanzo-hufs/AI-Stro/releases/tag/v1.7.0', releaseNotes: null,
        progressPct: 0, transferredBytes: 0, totalBytes: 0, checksumProvided: false, checksumVerified: false, checkedAt: null,
      },
    });
    expect(html).toContain('릴리스 노트 보기');
  });

  it('isAllowedReleaseUrl은 https://github.com/ 접두사만 허용한다', () => {
    expect(isAllowedReleaseUrl('https://github.com/hanzo-hufs/AI-Stro/releases/tag/v1.7.0')).toBe(true);
    expect(isAllowedReleaseUrl('http://github.com/x')).toBe(false);
    expect(isAllowedReleaseUrl('https://evil.example/github.com/')).toBe(false);
    expect(isAllowedReleaseUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedReleaseUrl('https://github.com/ x')).toBe(false);
  });
});

describe('REQ-2 ManualFailoverModal — 대행 1단계 전환 · Escape', () => {
  const base: ManualFailoverProps = {
    dept: '지휘실', originalCli: 'claude', currentCli: 'claude', acting: false,
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
    quota: null, onClose: noop, onConfirm: async () => ({ ok: true, error: null }),
  };

  it('이미 대행 중(acting)이어도 복귀 선행 차단 문구 없이 다른 적격 AI를 선택할 수 있다', () => {
    const html = renderToStaticMarkup(createElement(ManualFailoverModal, { ...base, currentCli: 'agy', acting: true }));
    expect(html).toContain('다른 AI로 전환');
    expect(html).not.toContain('원래 AI로 복귀한 뒤 전환할 수 있습니다');
    expect(html).toContain('이미 대행 중입니다. 다른 적격 AI를 고르면 바로 전환합니다.');
    // 현재 대행 AI(agy)만 비활성·현재 대행 중 배지
    expect(html).toMatch(/aria-label="Gemini 후보 \(현재 대행 중\)"[^>]*disabled=""/);
    expect(html).not.toMatch(/aria-label="Codex 후보 \([^)]*\)"[^>]*disabled=""/);
    expect(html).toContain('mf-candidate-grid');
  });

  it('switchMode여도 동일하게 현재 대행 AI만 비활성화하고 제출 차단 문구가 없다', () => {
    const html = renderToStaticMarkup(createElement(ManualFailoverModal, { ...base, currentCli: 'agy', acting: true, switchMode: true }));
    expect(html).toContain('다른 AI로 전환');
    expect(html).not.toContain('원래 AI로 복귀한 뒤 전환할 수 있습니다');
    expect(html).toMatch(/aria-label="Gemini 후보 \(현재 대행 중\)"[^>]*disabled=""/);
  });

  it('Escape 키 입력 시 onClose를 호출하도록 dialog onKeyDown이 배선돼 있다', () => {
    const modal = src('components/shell/ManualFailoverModal.tsx');
    expect(modal).toContain("if (event.key !== 'Escape') return;");
    expect(modal).toContain('if (!submitting.current && !busy) onClose();');
  });
});

describe('REQ-2 RetireRoleDialog · ShutdownModal Escape 닫기', () => {
  const role: ProjectRoleSpec = { rank: 'Body', dept: 'QA팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };

  it('RetireRoleDialog는 Escape keydown 리스너로 onCancel을 호출한다', () => {
    const dialog = src('components/project/RetireRoleDialog.tsx');
    expect(dialog).toContain("if (event.key !== 'Escape') return;");
    expect(dialog).toContain("window.addEventListener('keydown', onKeyDown)");
    expect(dialog).toContain('props.onCancel();');
    const html = renderToStaticMarkup(createElement(RetireRoleDialog, { mode: 'confirm', role, onStart: noop, onCancel: noop }));
    expect(html).toContain('부서 해체 절차');
    expect(html).toContain('role="dialog"');
  });

  it('ShutdownModal은 취소 가능 상태에서만 Escape로 onCancel을 호출하고 진행/강제 중에는 무시한다', () => {
    const modal = src('components/shell/ShutdownModal.tsx');
    expect(modal).toContain("if (event.key !== 'Escape') return;");
    expect(modal).toContain('if (cancelable) onCancel?.();');
    const step = (id: ShutdownStepState['id'], status: ShutdownStepState['status']): ShutdownStepState => ({ id, status, detail: '', startedAt: null, finishedAt: null, timeoutMs: 30_000 });
    const progress = (steps: readonly ShutdownStepState[]): ShutdownProgressPayload => ({
      runId: 'test-run', kind: 'normal', flow: 'running', startedAt: 1, finishedAt: null,
      forcedMarkerWritten: false, headSummary: { status: 'included', reason: null }, steps, handover: { path: '', written: false, truncated: false, error: null }, bodies: [],
    });
    expect(canCancelShutdown(progress([step('handover', 'done'), step('stop-sessions', 'pending')]))).toBe(true);
    expect(canCancelShutdown(progress([step('handover', 'done'), step('stop-sessions', 'running')]))).toBe(false);
    const html = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress([step('handover', 'done'), step('stop-sessions', 'pending')]), onCancel: noop, onForce: noop }));
    expect(html).toContain('안전 종료 진행 중');
  });
});

describe('REQ-2 Inspector — onOpenOffice 유무와 무관하게 제목 상시 표시', () => {
  const renderInspector = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(Inspector, {
        session: null, queue: [], queueCap: 0, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(),
        dispatch: {
          issued: [], roles: [], plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' },
          conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' }, allowAutoHighCost: false, quota: null, onConfirm: async () => ({ ok: true, error: null }), onDismiss: noop,
        },
        onApprovals: noop, onPreview: noop, ...over,
      }),
    );

  it('onOpenOffice 없이 렌더해도 인스펙터 제목이 표시된다', () => {
    expect(renderInspector()).toContain('세션 관제 인스펙터');
  });

  it('onOpenOffice가 있든 없든 제목이 동일하게 표시된다', () => {
    expect(renderInspector({ onOpenOffice: noop })).toContain('세션 관제 인스펙터');
  });

  it('onOpenOffice prop 타입은 선택(?)으로 남아 Studio.tsx 호환을 유지한다', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('readonly onOpenOffice?: () => void;');
    expect(inspector).not.toContain('{onOpenOffice && <strong>');
  });
});

describe('REQ-3 DEC-33 — HEX 0건 · JSX 인라인 style 0건', () => {
  it('이번 작업이 만진 TS/TSX 파일에 인라인 style 속성과 HEX 색상이 없다', () => {
    const files = [
      'logic/settings.ts',
      'components/views/SettingsView.tsx',
      'components/shell/ManualFailoverModal.tsx',
      'components/project/RetireRoleDialog.tsx',
      'components/shell/ShutdownModal.tsx',
      'components/shell/Inspector.tsx',
    ];
    for (const file of files) {
      const text = stripComments(src(file));
      expect(text, file).not.toMatch(/\sstyle=\{/);
      expect(text, file).not.toMatch(/style=\{\{/);
    }
  });

  it('렌더 결과에도 인라인 style·HEX가 없다', () => {
    const html = renderSettings({ tab: 'security' });
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(HEX);
    const modal = renderToStaticMarkup(createElement(ManualFailoverModal, {
      dept: 'QA', originalCli: 'claude', currentCli: 'agy', acting: true,
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
      quota: null, onClose: noop, onConfirm: async () => ({ ok: true, error: null }),
    }));
    expect(modal).not.toMatch(/\sstyle=/);
    expect(modal).not.toMatch(HEX);
  });
});
