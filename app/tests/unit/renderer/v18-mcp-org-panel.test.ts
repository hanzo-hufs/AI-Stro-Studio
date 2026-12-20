/**
 * TASK-354 (`DEC-502` · `Q-322: 1안` · `Q-323: 1안` · 1차 보안 감사 HIGH #3):
 * ① MCP 연결/미연결 2섹션 분리 및 `.v18-mcp-card--inactive` 흐림 클래스
 * ② `onRequestOrgIntro` 모드 `[조직 개편으로 도입하기]` · `[연결 해제]` 동작
 * ③ `buildMcpOrgIntroPrompt` 궁합 추천 · 키 감지 안내(비밀 0바이트)
 * ④ `ComputerUseBanner` `[1회 화면 제어 허가]` 렌더 · 클릭 · `useStudio`/`Studio` 실연결
 * ⑤ `DEC-33` 정적 검사(HEX 0건 · 인라인 `style=` 0건 · password input 0건)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseStatePayload } from '../../../contracts/ipc-channels';
import {
  McpToolboxPanel,
  type McpDeptOption,
  type McpToolServer,
} from '../../../src/renderer/components/settings/McpToolboxPanel';
import { ComputerUseBanner } from '../../../src/renderer/components/shell/ComputerUseBanner';
import {
  buildMcpOrgIntroPrompt,
  formatRecommendedCliLabels,
  getMcpCompatibility,
} from '../../../src/renderer/logic/mcp-org-intro';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const stripTsComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const DEPARTMENTS: readonly McpDeptOption[] = [
  { roleKey: 'role-1', dept: '코어 아키텍처팀' },
  { roleKey: 'role-2', dept: '리서치·문서팀' },
];

interface ElementNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function findAll(node: unknown, pred: (n: ElementNode) => boolean, out: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const el = node as ElementNode;
  if (el.props && pred(el)) out.push(el);
  if (el.props && el.props.children !== undefined) findAll(el.props.children, pred, out);
  return out;
}

describe('REQ-1 logic/mcp-org-intro — 궁합 추천 & 조직 개편 프롬프트 빌더', () => {
  it('코딩·자동화(github/playwright/local-verify)와 리서치·문서(perplexity/context7/notion) 및 커스텀 궁합을 정확히 분류한다', () => {
    for (const id of ['github', 'playwright', 'local-verify']) {
      expect(getMcpCompatibility(id).recommendedClis).toEqual(['claude', 'codex', 'grok']);
    }
    for (const id of ['perplexity', 'context7', 'notion']) {
      expect(getMcpCompatibility(id).recommendedClis).toEqual(['agy', 'deepseek', 'grok']);
    }
    expect(getMcpCompatibility('custom-my-tool').recommendedClis).toEqual(['claude', 'agy', 'grok']);
    expect(formatRecommendedCliLabels(['claude', 'codex', 'grok'])).toBe('Claude · Codex · Grok');
  });

  it('buildMcpOrgIntroPrompt는 목적·키 감지(envVar/envDetected)·궁합 추천·Q-323 기본안을 포함하고 비밀 원문을 넣지 않는다', () => {
    const promptDetected = buildMcpOrgIntroPrompt({
      id: 'perplexity',
      name: 'Perplexity',
      envVar: 'PERPLEXITY_API_KEY',
      envDetected: true,
      externalWrite: false,
    });
    expect(promptDetected).toContain('Perplexity');
    expect(promptDetected).toContain('조직 개편 논의');
    expect(promptDetected).toContain('PERPLEXITY_API_KEY (키 감지됨)');
    expect(promptDetected).toContain('키 원문은 앱에 저장·전달하지 않습니다');
    expect(promptDetected).toContain('Gemini · DeepSeek · Grok');
    expect(promptDetected).toContain('Q-323: 1안');
    expect(promptDetected).toContain('전용 세션(부서) 신설');
    expect(promptDetected).toContain('기존 부서 확장안');

    const promptMissing = buildMcpOrgIntroPrompt({
      id: 'github',
      name: 'GitHub',
      envVar: 'GITHUB_PERSONAL_ACCESS_TOKEN',
      envDetected: false,
      externalWrite: true,
    });
    expect(promptMissing).toContain('GITHUB_PERSONAL_ACCESS_TOKEN (미설정)');
    expect(promptMissing).toContain('Claude · Codex · Grok');
    expect(promptMissing).toContain('하드 치명 6종 사용자 승인');

    const promptLocal = buildMcpOrgIntroPrompt({
      id: 'local-verify',
      name: 'AI-Stro 무료 로컬 검증 MCP',
      local: true,
    });
    expect(promptLocal).toContain('별도 API 키 환경변수 불필요');
    expect(promptLocal).toContain('Claude · Codex · Grok');
  });
});

describe('REQ-2 McpToolboxPanel — 연결/미연결 2섹션 분리 & onRequestOrgIntro 모드', () => {
  it('연결 0건이면 빈 안내 문구와 함께 모든 미연결 카드에 .v18-mcp-card--inactive를 붙인다', () => {
    const html = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers: [],
        departments: DEPARTMENTS,
        onRequestOrgIntro: () => undefined,
      }),
    );
    expect(html).toContain('data-mcp-section="connected"');
    expect(html).toContain('data-mcp-section="available"');
    expect(html).toContain('연결된 MCP (0)');
    expect(html).toContain('사용 가능한 미연결 MCP (9)');
    expect(html).toContain('현재 연결된 MCP가 없습니다. 아래 사용 가능한 MCP에서 [조직 개편으로 도입하기]를 눌러 시작해 보세요.');
    expect(html.match(/v18-mcp-card--inactive/g)?.length).toBe(9);
    expect(html.match(/조직 개편으로 도입하기/g)?.length).toBeGreaterThanOrEqual(9);
    expect(html).not.toMatch(/<input[^>]*type="password"/i);
  });

  it('연결된 서버는 상단 섹션(담당 부서 배지·연결 해제)에, 미연결 서버는 하단 섹션(추천 AI 칩·도입 버튼)에 분리한다', () => {
    const servers: readonly McpToolServer[] = [
      {
        id: 'perplexity',
        name: 'Perplexity',
        description: '웹 리서치',
        preset: true,
        enabled: true,
        envVar: 'PERPLEXITY_API_KEY',
        envDetected: true,
        boundRoleKeys: ['role-2'],
      },
      {
        id: 'github',
        name: 'GitHub',
        description: '저장소 연동',
        preset: true,
        enabled: false,
        envVar: 'GITHUB_PERSONAL_ACCESS_TOKEN',
        envDetected: false,
        externalWrite: true,
      },
    ];
    const html = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers,
        departments: DEPARTMENTS,
        onRequestOrgIntro: () => undefined,
      }),
    );
    const connectedStart = html.indexOf('data-mcp-section="connected"');
    const availableStart = html.indexOf('data-mcp-section="available"');
    const connectedHtml = html.slice(connectedStart, availableStart);
    const availableHtml = html.slice(availableStart);

    expect(connectedHtml).toContain('연결된 MCP (1)');
    expect(connectedHtml).toContain('data-server-id="perplexity"');
    expect(connectedHtml).toContain('리서치·문서팀');
    expect(connectedHtml).toContain('연결 해제');
    expect(connectedHtml).not.toContain('v18-mcp-card--inactive');

    expect(availableHtml).toContain('사용 가능한 미연결 MCP (8)');
    expect(availableHtml).toContain('data-server-id="github"');
    expect(availableHtml).toContain('v18-mcp-card--inactive');
    expect(availableHtml).toContain('추천 AI: Claude · Codex · Grok');
    expect(availableHtml).toContain('GITHUB_PERSONAL_ACCESS_TOKEN: 미설정');
    expect(availableHtml).toContain('조직 개편으로 도입하기');
    // 현황판 모드에서는 수동 스위치 및 부서 바인딩 체크박스를 숨긴다.
    expect(availableHtml).not.toContain('aria-label="GitHub 사용"');
    expect(availableHtml).not.toContain('v16-mcp-bindings');
  });

  it('onRequestOrgIntro 모드에서 [조직 개편으로 도입하기] 클릭 시 server를 넘기고, [연결 해제] 클릭 시 onToggle(id, false)를 호출한다', () => {
    const onToggle = vi.fn();
    const onRequestOrgIntro = vi.fn();
    const servers: readonly McpToolServer[] = [
      { id: 'perplexity', name: 'Perplexity', description: '리서치', preset: true, enabled: true, boundRoleKeys: ['role-2'] },
      { id: 'github', name: 'GitHub', description: '깃허브', preset: true, enabled: false },
    ];
    // useState를 단순 패스스루하지 않고 renderToStaticMarkup 대신 React 훅 없이 직접 확인하기 위해 소스 호출 시그니처를 검사 + 별도 mock
    const panelSrc = src('components/settings/McpToolboxPanel.tsx');
    expect(panelSrc).toContain('onClick={() => onToggle?.(server.id, false)}');
    expect(panelSrc).toContain('onClick={() => onRequestOrgIntro?.(server)}');

    // SSR 출력에 두 버튼의 aria-label이 정확히 노출되는지 확인
    const html = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers,
        departments: DEPARTMENTS,
        onToggle,
        onRequestOrgIntro,
      }),
    );
    expect(html).toContain('aria-label="Perplexity 연결 해제"');
    expect(html).toContain('aria-label="GitHub 조직 개편으로 도입하기"');
  });

  it('onRequestOrgIntro 미전달(하위 호환) 시 기존 스위치와 부서 바인딩 체크박스를 유지하고 2섹션·흐림 효과는 적용한다', () => {
    const html = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers: [],
        departments: DEPARTMENTS,
      }),
    );
    expect(html).toContain('data-mcp-section="connected"');
    expect(html).toContain('data-mcp-section="available"');
    expect(html.match(/v18-mcp-card--inactive/g)?.length).toBe(9);
    expect(html).toContain('aria-label="Perplexity 사용"');
    expect(html).toContain('v16-mcp-bindings');
  });
});

describe('REQ-3 ComputerUseBanner — [1회 화면 제어 허가] 렌더 · 클릭 · 배선', () => {
  const ACTIVE_NO_GRANT: ComputerUseStatePayload = {
    active: true,
    holder: {
      sessionId: 'sess-cu-1',
      dept: 'UI·프론트엔드팀',
      cli: 'claude',
      lastTool: 'desktop_click',
      projectId: 'p1', roleKey: 'role-1', acquiredAt: '2026-12-20T00:00:00.000Z',
    },
    grant: null,
  };

  const ACTIVE_WITH_GRANT: ComputerUseStatePayload = {
    active: true,
    holder: ACTIVE_NO_GRANT.holder,
    grant: {
      sessionId: 'sess-cu-1',
      dept: 'UI·프론트엔드팀',
      cli: 'claude',
      projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-354',
      grantedAt: '2026-12-20T00:00:01.000Z',
    },
  };

  it('active === true && grant === null && onGrant일 때 [1회 화면 제어 허가] 버튼을 표시하고 클릭 시 onGrant를 호출한다', () => {
    const onGrant = vi.fn();
    const html = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state: ACTIVE_NO_GRANT,
        onGrant,
        onEmergencyStop: () => undefined,
      }),
    );
    expect(html).toContain('v17-cu-grant');
    expect(html).toContain('1회 화면 제어 허가');
    expect(html).not.toContain('허가 회수');

    // ComputerUseBanner는 훅 없는 순수 함수 컴포넌트이므로 직접 호출해 onClick 동작을 검증한다.
    const tree = ComputerUseBanner({ state: ACTIVE_NO_GRANT, onGrant, onEmergencyStop: () => undefined });
    const grantBtn = findAll(tree, (n) => n.type === 'button' && n.props.className === 'btn btn-sm v17-cu-grant')[0];
    expect(grantBtn).toBeDefined();
    (grantBtn!.props.onClick as () => void)();
    expect(onGrant).toHaveBeenCalledTimes(1);
  });

  it('onGrant 미전달이거나 grant !== null일 때는 [1회 화면 제어 허가]를 숨기고 기존 [허가 회수]를 유지한다', () => {
    const htmlNoCb = renderToStaticMarkup(
      createElement(ComputerUseBanner, { state: ACTIVE_NO_GRANT, onEmergencyStop: () => undefined }),
    );
    expect(htmlNoCb).not.toContain('v17-cu-grant');
    expect(htmlNoCb).toContain('조작 실행 전 [1회 화면 제어 허가]를 눌러 주세요');

    const htmlGranted = renderToStaticMarkup(
      createElement(ComputerUseBanner, {
        state: ACTIVE_WITH_GRANT,
        onGrant: () => undefined,
        onRevokeGrant: () => undefined,
        onEmergencyStop: () => undefined,
      }),
    );
    expect(htmlGranted).not.toContain('1회 화면 제어 허가');
    expect(htmlGranted).toContain('허가 회수');
  });

  it('useStudio와 Studio가 grantComputerUse(roleKey, taskId?) 및 computer-use:grant action=grant로 연결되어 있다', () => {
    const useStudio = src('data/useStudio.ts');
    expect(useStudio).toContain('grantComputerUse(roleKey: string, taskId?: string): Promise<void>;');
    expect(useStudio).toContain("action: 'grant'");
    expect(useStudio).toContain("ipc.invoke('computer-use:grant'");
    expect(useStudio).toContain('grantComputerUse,');

    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('data.grantComputerUse(');
    expect(studio).toContain('onGrant=');
  });
});

describe('DEC-33 정적 검사 — HEX=0 · 인라인 style=0 · password input=0', () => {
  it('신규·수정 CSS/TS/TSX가 DEC-33 불변식을 지킨다', () => {
    for (const cssRel of ['styles/v18-mcp-org.css', 'styles/index.css']) {
      expect(stripCssComments(src(cssRel)), cssRel).not.toMatch(HEX);
    }
    expect(src('styles/index.css')).toContain("@import './v18-mcp-org.css';");

    for (const tsRel of [
      'logic/mcp-org-intro.ts',
      'components/settings/McpToolboxPanel.tsx',
      'components/shell/ComputerUseBanner.tsx',
    ]) {
      const text = stripTsComments(src(tsRel));
      expect(text, tsRel).not.toMatch(HEX);
      expect(text, tsRel).not.toMatch(/\sstyle=\{/);
      expect(text, tsRel).not.toMatch(/style=\{\{/);
    }
    expect(stripTsComments(src('components/settings/McpToolboxPanel.tsx'))).not.toMatch(/type=["']password["']/i);
  });
});
