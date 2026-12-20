/**
 * TASK-396 (`DEC-519` · `DEC-523` · `v1.10.0` Wave 1-A):
 * ① MCP 도구함 9프리셋(fetch · chrome-devtools · memory 추가 · Context7 무료 정합) · 유/무료 배지 · 활용 예시 · 제공 도구 · PowerShell 복사 안내 · `[연결 테스트]`
 * ② 부서별 실제 연결/건너뜀 사유(`roleStatuses`) 실시간 배지(`SessionStage` · `Inspector`)
 * ③ Computer Use `P0` 미허가 배너 안내 문구 명확화 & 세션 헤더 사전 허가/회수 버튼(`SessionStage` · `Studio`)
 * ④ `Studio.tsx` 비초기 뷰/모달 `React.lazy` 지연 로딩 분할
 * ⑤ `DEC-33` HEX=0 · JSX `style=`=0 · `type="password"`=0
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseStatePayload, McpRoleRuntimeStatus } from '../../../contracts/ipc-channels';
import {
  MCP_PRESET_SEEDS,
  McpToolboxPanel,
  type McpDeptOption,
} from '../../../src/renderer/components/settings/McpToolboxPanel';
import { ComputerUseBanner } from '../../../src/renderer/components/shell/ComputerUseBanner';
import {
  ComputerUseGrantModal,
  computerUseRequestKey,
  shouldShowComputerUseGrantModal,
} from '../../../src/renderer/components/shell/ComputerUseGrantModal';
import {
  formatMcpSkipReason,
  formatMcpTestResult,
  getMcpCompatibility,
} from '../../../src/renderer/logic/mcp-org-intro';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const stripTsComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const DEPARTMENTS: readonly McpDeptOption[] = [
  { roleKey: 'role-0', dept: '지휘실' },
  { roleKey: 'role-1', dept: 'UI·프론트엔드팀' },
];

describe('REQ-1 MCP 도구함 9프리셋 · 메타 · 연결 테스트 · 부서 실시간 배지', () => {
  it('공식 프리셋이 9종이며 fetch · chrome-devtools · memory가 포함되고 context7은 envVar가 불필요하다', () => {
    expect(MCP_PRESET_SEEDS).toHaveLength(9);
    const ids = MCP_PRESET_SEEDS.map((s) => s.id);
    expect(ids).toEqual([
      'perplexity',
      'github',
      'context7',
      'playwright',
      'notion',
      'fetch',
      'chrome-devtools',
      'memory',
      'local-verify',
    ]);
    const context7 = MCP_PRESET_SEEDS.find((s) => s.id === 'context7');
    expect(context7?.free).toBe(true);
    expect(context7?.envVar).toBeUndefined();

    const perplexity = MCP_PRESET_SEEDS.find((s) => s.id === 'perplexity');
    expect(perplexity?.free).toBe(false);
    expect(perplexity?.envSetupHint).toContain('PERPLEXITY_API_KEY');

    expect(getMcpCompatibility('fetch').category).toBe('research-docs');
    expect(getMcpCompatibility('memory').category).toBe('research-docs');
    expect(getMcpCompatibility('chrome-devtools').category).toBe('coding-automation');
  });

  it('카드에 유/무료 배지·활용 예시·제공 도구·PowerShell 복사 안내·[연결 테스트] 버튼이 노출되고 비밀 입력란이 없다', () => {
    const html = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers: [],
        departments: DEPARTMENTS,
        onTestConnection: vi.fn(),
      }),
    );
    expect(html).toContain('사용 가능한 미연결 MCP (9)');
    expect(html).toContain('무료');
    expect(html).toContain('유료 API');
    expect(html).toContain('활용 예시:');
    expect(html).toContain('제공 도구:');
    expect(html).toContain('PowerShell 설정');
    expect(html).toContain('연결 테스트');
    expect(html).not.toMatch(/<input[^>]*type="password"/i);
    expect(html).not.toMatch(/aria-label="[^"]*API\s*키[^"]*"/i);
  });

  it('formatMcpTestResult와 formatMcpSkipReason이 성공/실패 및 건너뜀 사유를 명확히 표시한다', () => {
    expect(formatMcpTestResult({ ok: true, toolCount: 5, latencyMs: 142, error: null })).toBe('성공 · 도구 5개 · 142ms');
    expect(formatMcpTestResult({ ok: false, toolCount: 0, latencyMs: 5000, error: 'timeout' })).toBe('실패 · timeout');
    expect(formatMcpSkipReason('missing-env', ['GITHUB_PERSONAL_ACCESS_TOKEN'])).toBe('키 미설정 (GITHUB_PERSONAL_ACCESS_TOKEN)');
    expect(formatMcpSkipReason('estop')).toBe('E-STOP 차단');
    expect(formatMcpSkipReason('disabled')).toBe('비활성(OFF)');
  });

  it('SettingsView가 mcp-toolbox:test-connection과 신규 메타 필드를 연결하고 SessionStage/Inspector가 roleStatuses를 표시한다', () => {
    const settingsSrc = src('components/views/SettingsView.tsx');
    expect(settingsSrc).toContain("ipc.invoke('mcp-toolbox:test-connection', { serverId })");
    expect(settingsSrc).toContain('onTestConnection={onMcpTestConnection}');
    expect(settingsSrc).toContain('free: server.free');
    expect(settingsSrc).toContain('useCases: server.useCases');
    expect(settingsSrc).toContain('providedTools: server.providedTools');
    expect(settingsSrc).toContain('envSetupHint: server.envSetupHint');

    const useStudioSrc = src('data/useStudio.ts');
    expect(useStudioSrc).toContain('mcpRoleStatuses');
    expect(useStudioSrc).toContain('roleStatuses?.[current.id]');

    const stageSrc = src('components/session/SessionStage.tsx');
    expect(stageSrc).toContain('v18-mcp-role-badges');
    expect(stageSrc).toContain('formatMcpSkipReason');

    const inspectorSrc = src('components/shell/Inspector.tsx');
    expect(inspectorSrc).toContain('부서 MCP 연결 현황');
    expect(inspectorSrc).toContain('v18-mcp-role-badges');

    // Type sanity check
    const status: McpRoleRuntimeStatus = {
      active: ['context7'],
      skipped: [{ serverId: 'github', reason: 'missing-env', envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'] }],
    };
    expect(status.active).toHaveLength(1);
    expect(status.skipped).toHaveLength(1);
  });
});

describe('REQ-2 Computer Use P0 배너 명확화 & 세션 헤더 사전 허가 버튼', () => {
  const ACTIVE_NO_GRANT: ComputerUseStatePayload = {
    active: true,
    holder: {
      sessionId: 'sess-1',
      projectId: 'proj-1',
      roleKey: 'role-1',
      dept: 'UI·프론트엔드팀',
      cli: 'claude',
      acquiredAt: '2026-12-20T00:00:00.000Z',
    },
    grant: null,
  };

  it('active === true && grant === null일 때 미허가 안내 문구를 명확히 표시한다', () => {
    const html = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state: ACTIVE_NO_GRANT,
        onGrant: vi.fn(),
        onEmergencyStop: vi.fn(),
      }),
    );
    expect(html).toContain('조작 실행 전 [1회 화면 제어 허가]를 눌러 주세요');
    expect(html).toContain('1회 화면 제어 허가');
  });

  it('SessionStage 사전 허가 버튼은 제거되고 허가 활성 중 회수 버튼만 유지되며 전 화면 팝업이 연결된다', () => {
    const stageSrc = src('components/session/SessionStage.tsx');
    expect(stageSrc).not.toContain('🖥️ 화면 제어 1회 허가');
    expect(stageSrc).toContain('props.computerUseEnabled && props.computerUseGranted && !onTerminal');
    expect(stageSrc).toContain('✓ 화면 제어 허가됨 · 회수');
    expect(stageSrc).toContain('onRevokeComputerUse');

    const reqKey = computerUseRequestKey(ACTIVE_NO_GRANT);
    expect(reqKey).toBe('sess-1:2026-12-20T00:00:00.000Z');
    expect(shouldShowComputerUseGrantModal(ACTIVE_NO_GRANT, false, null)).toBe(true);
    expect(shouldShowComputerUseGrantModal(ACTIVE_NO_GRANT, false, reqKey)).toBe(false);
    expect(shouldShowComputerUseGrantModal(ACTIVE_NO_GRANT, true, null)).toBe(false);
    expect(shouldShowComputerUseGrantModal({ ...ACTIVE_NO_GRANT, active: false }, false, null)).toBe(false);
    expect(
      shouldShowComputerUseGrantModal(
        {
          ...ACTIVE_NO_GRANT,
          grant: {
            sessionId: 'sess-1',
            projectId: 'proj-1',
            roleKey: 'role-1',
            dept: 'UI·프론트엔드팀',
            cli: 'claude',
            taskId: 'TASK-422',
            grantedAt: '2026-12-20T00:00:05.000Z',
          },
        },
        false,
        null,
      ),
    ).toBe(false);

    const modalHtml = renderToStaticMarkup(
      createElement(ComputerUseGrantModal, {
        state: {
          ...ACTIVE_NO_GRANT,
          holder: { ...ACTIVE_NO_GRANT.holder!, lastTool: 'desktop_click' },
        },
        estopActive: false,
        onGrant: vi.fn(),
        onDismiss: vi.fn(),
        onEmergencyStop: vi.fn(),
      }),
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');
    expect(modalHtml).toContain('aria-labelledby="cu-grant-modal-title"');
    expect(modalHtml).toContain('화면 제어 허가 요청');
    expect(modalHtml).toContain('UI·프론트엔드팀 · Claude');
    expect(modalHtml).toContain('desktop_click');
    expect(modalHtml).toContain('이 AI가 앱 화면을 클릭·입력하려고 합니다. 허가하면 현재 작업 1회 동안 앱 창 제어가 허용됩니다.');
    expect(modalHtml).toContain('1회 화면 제어 허가');
    expect(modalHtml).toContain('지금은 거절');
    expect(modalHtml).toContain('긴급 정지 (E-STOP)');

    const estopHtml = renderToStaticMarkup(
      createElement(ComputerUseGrantModal, {
        state: ACTIVE_NO_GRANT,
        estopActive: true,
        onGrant: vi.fn(),
        onDismiss: vi.fn(),
        onEmergencyStop: vi.fn(),
      }),
    );
    expect(estopHtml).toMatch(/disabled=""[^>]*>1회 화면 제어 허가/);

    const studioSrc = src('components/shell/Studio.tsx');
    expect(studioSrc).toContain('cuGrantModalOpen');
    expect(studioSrc).toContain('data.computerUseState.grant !== null ? (');
    expect(studioSrc.indexOf('<ComputerUseGrantModal')).toBeGreaterThan(studioSrc.indexOf('<AwayScreensaverShell'));
  });
});

describe('REQ-3 Studio.tsx 비초기 뷰·모달 React.lazy 분할', () => {
  it('WorkTreeView · ApprovalCenterView · SetupSessionView · 주요 모달이 React.lazy로 분할되어 있다', () => {
    const studioSrc = src('components/shell/Studio.tsx');
    for (const name of [
      'WorkTreeView',
      'ApprovalCenterView',
      'SetupSessionView',
      'ProjectSetupModal',
      'ProjectManageModal',
      'AddRoleModal',
      'RetireRoleDialog',
      'ManualFailoverModal',
      'RoleProposalModal',
      'ShortcutHelpModal',
      'ShutdownModal',
      'FullAccessConfirmModal',
      'NetworkStatusModal',
    ]) {
      expect(studioSrc, name).toMatch(new RegExp(`const ${name} = lazy\\(`));
    }
  });
});

describe('DEC-33 정적 검사 — HEX=0 · JSX style=0 · password input=0', () => {
  it('수정 CSS/TS/TSX가 DEC-33 불변식을 준수한다', () => {
    expect(stripCssComments(src('styles/v18-mcp-org.css'))).not.toMatch(HEX);
    expect(stripCssComments(src('styles/v17-ui.css'))).not.toMatch(HEX);
    for (const rel of [
      'logic/mcp-org-intro.ts',
      'components/settings/McpToolboxPanel.tsx',
      'components/shell/ComputerUseBanner.tsx',
      'components/shell/ComputerUseGrantModal.tsx',
    ]) {
      const text = stripTsComments(src(rel));
      expect(text, rel).not.toMatch(HEX);
      expect(text, rel).not.toMatch(/\sstyle=\{/);
      expect(text, rel).not.toMatch(/style=\{\{/);
    }
  });
});
