/**
 * TASK-591 · REQ-3: 태블릿 모델 선택 창 모델명·추론 수준 2칸 분리 회귀 TDD
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ClassifiedDynamicModel, DynamicModelCatalogPayload } from '../../contracts/ipc-channels';
import {
  TabletShell,
  splitTabletModelCatalog,
  type TabletShellProps,
} from '../../src/renderer/tablet/TabletShell';

const baseProps: TabletShellProps = {
  theme: 'nocturne',
  trust: 'standard',
  connected: true,
  connectionLabel: '집 PC 연결됨',
  projectId: 'proj-1',
  onTheme: vi.fn(),
  onProject: vi.fn(),
  onChat: async () => undefined,
  onInterrupt: async () => undefined,
  onApproval: vi.fn(),
  onEstop: vi.fn(),
  onPreview: vi.fn(),
  onEmulator: vi.fn(),
  onDisconnect: vi.fn(),
};

describe('TASK-591 REQ-1: splitTabletModelCatalog 모델명·추론 수준 분리', () => {
  it('gemini-4-neon-{low,medium,high,xhigh}를 기본 모델 1개와 추론 수준 4개로 중복 제거 분리한다', () => {
    const cliModels: readonly ClassifiedDynamicModel[] = [
      { id: 'gemini-4-neon-xhigh', displayName: 'Gemini 4 Neon (XHigh)', tier: 'high', highCost: true },
      { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', tier: 'high', highCost: false },
      { id: 'gemini-4-neon-medium', displayName: 'Gemini 4 Neon (Medium)', tier: 'high', highCost: false },
      { id: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', tier: 'high', highCost: false },
    ];

    const split = splitTabletModelCatalog('agy', cliModels);
    expect(split.models).toEqual([{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }]);
    expect(split.efforts).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(new Set(split.efforts).size).toBe(split.efforts.length);
  });

  it('claude-opus-5-6 · claude-sonnet-5-6 · gpt-6.2-sol은 기본 모델명 유지 + 표준 추론 수준을 반환한다', () => {
    const claudeSplit = splitTabletModelCatalog('claude', [
      { id: 'claude-opus-5-6', tier: 'flagship', highCost: true },
      { id: 'claude-sonnet-5-6', tier: 'high', highCost: false },
    ]);
    expect(claudeSplit.models).toEqual([
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
    ]);
    expect(claudeSplit.efforts.length).toBeGreaterThan(0);
    expect(claudeSplit.efforts).toContain('medium');
    expect(claudeSplit.efforts).toContain('high');

    const codexSplit = splitTabletModelCatalog('codex', [
      { id: 'gpt-6.2-sol', tier: 'standard', highCost: false },
    ]);
    expect(codexSplit.models).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }]);
    expect(codexSplit.efforts.length).toBeGreaterThan(0);
    expect(codexSplit.efforts).toContain('medium');
    expect(codexSplit.efforts).toContain('high');
  });
});

describe('TASK-591 REQ-1/2: TabletShell 인스펙터 2칸 분리 렌더', () => {
  it('부서 모델 선택과 추론 수준 선택 두 개의 <select>가 별도 칸으로 렌더링된다', () => {
    const catalog: DynamicModelCatalogPayload = {
      updatedAt: null,
      providers: {
        agy: [
          { id: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', tier: 'high', highCost: false },
          { id: 'gemini-4-neon-medium', displayName: 'Gemini 4 Neon (Medium)', tier: 'high', highCost: false },
          { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', tier: 'high', highCost: false },
          { id: 'gemini-4-neon-xhigh', displayName: 'Gemini 4 Neon (XHigh)', tier: 'high', highCost: true },
        ],
      },
    };
    const html = renderToStaticMarkup(
      createElement(TabletShell, {
        ...baseProps,
        initialDock: 'inspector',
        desks: [
          { id: 'p:head', name: 'Gemini Head', role: 'Head', department: '지휘실', cli: 'agy', cliLabel: 'Gemini', status: 'idle', taskId: null },
        ],
        modelCatalog: catalog,
      }),
    );

    expect(html).toContain('tablet-inspector-model-fields');
    expect(html).toContain('aria-label="부서 모델 선택"');
    expect(html).toContain('aria-label="추론 수준 선택"');
    expect(html).toContain('>Gemini 4 Neon<');
    expect(html).not.toContain('gemini-4-neon-high');
    expect(html).toContain('<option value="low">low</option>');
    expect(html).toContain('<option value="medium" selected="">medium</option>');
    expect(html).toContain('<option value="high">high</option>');
    expect(html).toContain('<option value="xhigh">xhigh</option>');
  });
});

describe('TASK-591 REQ-3: DEC-33 정적 가드 (HEX 0건 · 인라인 style 0건)', () => {
  it('v21-tablet.css에 하드코딩 HEX 색상이 0건이다', () => {
    const cssPath = new URL('../../src/renderer/styles/v21-tablet.css', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('TabletShell.tsx에 인라인 style= 속성이 0건이다', () => {
    const tsxPath = new URL('../../src/renderer/tablet/TabletShell.tsx', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
    const tsx = readFileSync(tsxPath, 'utf8');
    expect(tsx).not.toMatch(/\bstyle=\{/);
  });
});
