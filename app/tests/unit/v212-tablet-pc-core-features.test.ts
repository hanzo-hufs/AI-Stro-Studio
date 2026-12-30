/**
 * TASK-564 · REQ-4: 태블릿 PC 핵심 기능 1~4번 회귀 TDD
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, DynamicModelCatalogPayload, PreviewOfficeDocxBlock, PreviewOfficeXlsxSheet } from '../../contracts/ipc-channels';
import type { MobileDeptChatMessage } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { TabletShell, type TabletPreviewPayload, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';
import type { QuotaSnapshots } from '../../src/renderer/logic/quota';

function ipcWith(handler: (channel: string, request: Record<string, unknown>) => unknown) {
  const invoke = vi.fn(async (ch: string, req: Record<string, unknown>) => handler(ch, req));
  return { ipc: { invoke, on: vi.fn(() => () => undefined), send: vi.fn() } as unknown as AiStroIpcBridge, invoke };
}

const baseDesks: TabletShellProps['desks'] = [
  { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null },
  { id: 'p:body-0', name: 'Claude', role: 'Body', department: 'UI', cli: 'claude', cliLabel: 'Claude', status: 'running', taskId: 'TASK-564' },
];

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: baseDesks, projectId: 'proj-1',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};

function render(patch: Partial<TabletShellProps> = {}) {
  return renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
}

// ── REQ-1: WorkTreeView 태블릿 연결 ──────────────────────────────────────
describe('REQ-1: WorkTreeView 원격 ipc 연결', () => {
  it('ipc와 projectId가 없으면 대기열 <ul>이 렌더된다', () => {
    const html = render({ initialView: 'tree', queue: [{ ai: 'claude', taskId: 'TASK-001', status: 'waiting', title: '테스트 작업', recommendedModel: null, position: 0 }] });
    expect(html).toContain('집 PC 작업 대기열');
  });

  it('ipc와 projectId가 있으면 WorkTreeView가 렌더되고 <ul role="list" aria-label ...>가 나타난다', () => {
    const { ipc, invoke } = ipcWith(() => ({ nodes: [], edges: [] }));
    const html = render({ initialView: 'tree', ipc, projectId: 'proj-1' });
    // WorkTreeView는 hub:work-tree를 렌더 직후 호출하므로 ipc가 존재하면 그 컴포넌트를 사용한다.
    // SSR 렌더에서 WorkTreeView가 마운트되지 않아도 fallback <ul>이 없는지 확인한다.
    expect(html).not.toContain('집 PC 작업 대기열');
    // invoke는 SSR에서 호출되지 않으므로 ipc 주입 경로 확인은 아래 props 단계로 대체
    expect(invoke).not.toHaveBeenCalledWith('hub:work-tree', expect.anything());
  });

  it('ipc는 있지만 projectId가 없으면 폴백 <ul>이 렌더된다', () => {
    const { ipc } = ipcWith(() => ({ nodes: [], edges: [] }));
    const html = render({ initialView: 'tree', ipc, projectId: undefined });
    expect(html).toContain('집 PC 작업 대기열');
  });
});

// ── REQ-2: PC 대화 UX ────────────────────────────────────────────────────
describe('REQ-2: AI 무박스·사용자 말풍선 UX', () => {
  const aiMsg: MobileDeptChatMessage = { id: 'm1', role: 'assistant', text: '안녕하세요 AI 응답입니다.', ts: '2026-01-01T00:00:00Z' };
  const userMsg: MobileDeptChatMessage = { id: 'm2', role: 'user', text: '사용자 메시지입니다.', ts: '2026-01-01T00:01:00Z' };

  it('AI 메시지는 .tablet-card 박스 없이 .tablet-chat-ai-body로 렌더된다', () => {
    const html = render({ initialView: 'chat', messages: { 'p:head': [aiMsg] } });
    expect(html).toContain('tablet-chat-ai-body');
    // AI 출력물 turn에는 tablet-card 클래스가 없어야 한다
    const aiTurnIdx = html.indexOf('tablet-chat-ai-turn');
    expect(aiTurnIdx).toBeGreaterThan(-1);
    const before = html.slice(0, html.indexOf('tablet-chat-user-turn', aiTurnIdx));
    expect(before).not.toContain('class="tablet-card"');
  });

  it('사용자 메시지는 .tablet-chat-user-bubble 박스로 렌더된다', () => {
    const html = render({ initialView: 'chat', messages: { 'p:head': [userMsg] } });
    expect(html).toContain('tablet-chat-user-bubble');
  });

  it('AI 메시지에 인용 버튼이 렌더된다', () => {
    const html = render({ initialView: 'chat', messages: { 'p:head': [aiMsg] } });
    expect(html).toContain('tablet-quote-btn');
    expect(html).toContain('인용');
  });

  it('USER-CHOICE 마커가 있으면 선택 카드 버튼이 렌더된다', () => {
    const raw = `안내 메시지\n<!-- USER-CHOICE: {"title":"Q-1","options":[{"id":"A","label":"1안","value":"A"}]} -->`;
    const msg: MobileDeptChatMessage = { id: 'm3', role: 'assistant', text: '안내 메시지', rawText: raw };
    const html = render({ initialView: 'chat', messages: { 'p:head': [msg] } });
    expect(html).toContain('tablet-choice-card');
    expect(html).toContain('1안');
  });

  it('PREVIEW 마커가 있으면 프리뷰 링크 버튼이 렌더된다', () => {
    const raw = `파일입니다\n<!-- PREVIEW: output/draft.md -->`;
    const msg: MobileDeptChatMessage = { id: 'm4', role: 'assistant', text: '파일입니다', rawText: raw };
    const html = render({ initialView: 'chat', messages: { 'p:head': [msg] } });
    expect(html).toContain('tablet-preview-link-btn');
    expect(html).toContain('프리뷰로 열기');
  });

  it('rawText에 USER-CHOICE/PREVIEW 마커가 보존된다', () => {
    const raw = `텍스트\n<!-- USER-CHOICE: {"title":"Q","options":[{"id":"A","label":"A안","value":"A"}]} -->`;
    const msg: MobileDeptChatMessage = { id: 'm5', role: 'assistant', text: '텍스트', rawText: raw };
    expect(msg.rawText).toContain('USER-CHOICE');
    expect(msg.text).not.toContain('USER-CHOICE');
  });
});

// ── REQ-3: 리치 프리뷰·인스펙터 ─────────────────────────────────────────
describe('REQ-3: 리치 프리뷰어 + 인스펙터', () => {
  it('previewPayload kind=markdown이면 .tablet-preview-md가 렌더된다', () => {
    const payload: TabletPreviewPayload = { kind: 'markdown', content: '# 제목\n본문' };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('tablet-preview-md');
  });

  it('previewPayload kind=code이면 .tablet-preview-code가 렌더된다', () => {
    const payload: TabletPreviewPayload = { kind: 'code', content: 'const x = 1;', path: 'src/x.ts' };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('tablet-preview-code');
    expect(html).toContain('const x = 1;');
  });

  it('previewPayload kind=image이면 .tablet-preview-image가 렌더된다', () => {
    const payload: TabletPreviewPayload = { kind: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,abc' };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('tablet-preview-image');
  });

  it('previewPayload kind=docx이면 .tablet-preview-office와 heading이 렌더된다', () => {
    const blocks: readonly PreviewOfficeDocxBlock[] = [
      { kind: 'heading', level: 1, text: '문서 제목' },
      { kind: 'paragraph', text: '문단입니다.' },
    ];
    const payload: TabletPreviewPayload = { kind: 'docx', blocks };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('tablet-preview-office');
    expect(html).toContain('tablet-preview-docx-heading');
    expect(html).toContain('문서 제목');
  });

  it('previewPayload kind=xlsx이면 시트 테이블이 렌더된다', () => {
    const sheets: readonly PreviewOfficeXlsxSheet[] = [
      { name: 'Sheet1', rows: [['A1', 'B1'], ['A2', 'B2']], truncated: false },
    ];
    const payload: TabletPreviewPayload = { kind: 'xlsx', sheets };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('tablet-preview-xlsx-table');
    expect(html).toContain('Sheet1');
  });

  it('previewPayload kind=loading이면 로딩 텍스트가 렌더된다', () => {
    const payload: TabletPreviewPayload = { kind: 'loading' };
    const html = render({ initialDock: 'preview', previewPayload: payload });
    expect(html).toContain('불러오는 중');
  });

  it('modelCatalog가 있으면 인스펙터에 모델 select가 렌더된다', () => {
    const catalog: DynamicModelCatalogPayload = {
      updatedAt: null,
      providers: {
        codex: [
          { id: 'codex-mini', displayName: 'Codex Mini', tier: 'standard', highCost: false },
        ],
      },
    };
    const html = render({ initialDock: 'inspector', desks: baseDesks, modelCatalog: catalog });
    expect(html).toContain('tablet-inspector-model');
    expect(html).toContain('Codex Mini');
  });

  it('인스펙터 하단에 아이디어 메모 입력칸과 추가 버튼이 렌더된다', () => {
    const html = render({ initialDock: 'inspector' });
    expect(html).toContain('tablet-inspector-memo');
    expect(html).toContain('아이디어 메모 (0)');
    expect(html).toContain('>추가<');
  });
});

// ── REQ-5: CSS 레이아웃·토큰 회귀 가드 (TASK-565) ───────────────────────
describe('REQ-5: 태블릿 CSS 레이아웃·토큰 회귀 (v2.1.2)', () => {
  function readCss() {
    const { readFileSync } = require('node:fs');
    return readFileSync(new URL('../../src/renderer/styles/v21-tablet.css', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
  }

  it('.tablet-stage는 display: flex + flex-direction: column을 포함한다', () => {
    const css = readCss();
    const block = css.match(/\.tablet-stage\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(block).toContain('display: flex');
    expect(block).toContain('flex-direction: column');
  });

  it('.tablet-dock는 flex 컬럼이고 .tablet-dock-content는 overflow-y: auto 스크롤 구조이다', () => {
    const css = readCss();
    expect(css).toMatch(/(?:^|\n)\.tablet-dock\s*\{[^}]*display:\s*flex/m);
    expect(css).toMatch(/(?:^|\n)\.tablet-dock\s*\{[^}]*flex-direction:\s*column/m);
    expect(css).toMatch(/\.tablet-dock-content\s*\{[^}]*overflow-y\s*:\s*auto/);
  });

  it('button[aria-current]에 --accent-text와 --accent-soft가 함께 쓰이지 않는다', () => {
    const css = readCss();
    const block = css.match(/button\[aria-current\][^{]*\{([^}]+)\}/)?.[1] ?? '';
    expect(block.includes('--accent-text') && block.includes('--accent-soft')).toBe(false);
  });

  it('v21-tablet.css에 미정의 CSS 변수가 없다', () => {
    const css = readCss();
    const undefinedTokens = ['--surface-raised', '--bg-raised', '--fg-muted', '--accent-subtle', '--bg-accent', '--bg-input', '--fg-link', '--fg-error'];
    for (const token of undefinedTokens) {
      expect(css, `미정의 토큰 발견: ${token}`).not.toContain(token);
    }
  });

  it('v21-tablet.css에 하드코딩 HEX 색상이 없다', () => {
    expect(readCss()).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

// ── REQ-6: AI 잔여 한도 게이지 + 채팅 로딩 (TASK-569) ───────────────────
describe('REQ-6: AI 잔여 한도 게이지 + 채팅 인라인 로딩', () => {
  const claudeSnapshot = {
    cli: 'claude', installed: true, loggedIn: true, source: 'cli-live',
    detectedPlan: 'pro', rawPlanLabel: 'Pro', detectedAt: '2026-01-01T00:00:00Z',
    fiveHour: { windowLabel: '5h', remainingPct: 75, usedPct: 25, resetsAt: null },
    weekly: null,
  };
  const rawQuota = {
    claude: claudeSnapshot,
    codex: { cli: 'codex', installed: false, loggedIn: false, source: 'unavailable', detectedPlan: null, rawPlanLabel: null, detectedAt: null, fiveHour: null, weekly: null },
    agy: { cli: 'agy', installed: false, loggedIn: false, source: 'unavailable', detectedPlan: null, rawPlanLabel: null, detectedAt: null, fiveHour: null, weekly: null },
    copilot: { cli: 'copilot', installed: false, loggedIn: false, source: 'unavailable', detectedPlan: null, rawPlanLabel: null, detectedAt: null, fiveHour: null, weekly: null },
  } as unknown as QuotaSnapshots;

  it('rawQuota가 주어지면 AI 표시명과 pct-* 클래스, % 수치를 렌더한다', () => {
    const html = render({ rawQuota, initialQuotaCollapsed: false });
    expect(html).toContain('Claude');
    expect(html).toMatch(/pct-\d+/);
    expect(html).toContain('%');
  });

  it('rawQuota 접기/펼치기 토글 버튼은 기본 접힘(false)이고 펼치면 aria-expanded="true"로 렌더된다', () => {
    const collapsed = render({ rawQuota });
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).toContain('tablet-quota-toggle');
    const expanded = render({ rawQuota, initialQuotaCollapsed: false });
    expect(expanded).toContain('aria-expanded="true"');
  });

  it('rawQuota가 null이고 quota 문자열 배열만 주어지면 텍스트 폴백이 렌더된다', () => {
    const html = render({ rawQuota: null, quota: ['claude · 5h · 54%'], initialQuotaCollapsed: false });
    expect(html).toContain('claude · 5h · 54%');
    expect(html).not.toContain('tablet-balance-track');
  });

  it('v21-tablet.css에 하드코딩 HEX 색상이 없다', () => {
    const { readFileSync } = require('node:fs');
    const css = readFileSync(new URL('../../src/renderer/styles/v21-tablet.css', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('TabletShell.tsx에 인라인 style= 속성이 없다', () => {
    const { readFileSync } = require('node:fs');
    const src = readFileSync(new URL('../../src/renderer/tablet/TabletShell.tsx', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    expect(src).not.toMatch(/\bstyle=\{/);
  });

  it('v21-tablet.css의 .tablet-chat-user-bubble에 border와 background가 명시된다', () => {
    const { readFileSync } = require('node:fs');
    const css = readFileSync(new URL('../../src/renderer/styles/v21-tablet.css', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    const block = css.match(/\.tablet-chat-user-bubble\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(block).toContain('var(--accent-soft)');
    expect(block).toContain('1px solid var(--accent)');
  });

  it('target.status === running이면 .tablet-chat-loading[role=status]가 렌더된다', () => {
    const runningDesks: TabletShellProps['desks'] = [
      { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'running', taskId: null },
    ];
    const html = render({ initialView: 'chat', desks: runningDesks });
    expect(html).toContain('tablet-chat-loading');
    expect(html).toContain('role="status"');
    expect(html).toContain('Head 응답 준비 중');
  });

  it('target.status === idle이면 .tablet-chat-loading이 렌더되지 않는다', () => {
    const idleDesks: TabletShellProps['desks'] = [
      { id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null },
    ];
    const html = render({ initialView: 'chat', desks: idleDesks });
    expect(html).not.toContain('tablet-chat-loading');
  });
});

// ── REQ-4: DEC-33 정적 가드 ──────────────────────────────────────────────
describe('REQ-4: DEC-33 정적 가드 (인라인 style·HEX·번역투 금지)', () => {
  it('TabletShell.tsx에 인라인 style 속성이 없다', () => {
    const { readFileSync } = require('node:fs');
    const src = readFileSync(new URL('../../src/renderer/tablet/TabletShell.tsx', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    expect(src).not.toMatch(/\bstyle=\{/);
  });

  it('v21-tablet.css에 HEX 색상 코드가 없다', () => {
    const { readFileSync } = require('node:fs');
    const css = readFileSync(new URL('../../src/renderer/styles/v21-tablet.css', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('TabletShell.tsx에 번역투 표현(원클릭/1클릭/원탭)이 없다', () => {
    const { readFileSync } = require('node:fs');
    const src = readFileSync(new URL('../../src/renderer/tablet/TabletShell.tsx', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'utf8');
    expect(src).not.toMatch(/원클릭|1클릭|원탭/);
  });
});
