/**
 * TASK-590: 태블릿 채팅 작업 과정 접힘 카드 · 인용 버튼 제외 · 응답 준비 중 로딩 회귀 TDD.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const desk = (status: 'idle' | 'running') => ({
  id: 'p:head', name: 'Head', role: 'Head' as const, department: '지휘실', cli: 'codex' as const, cliLabel: 'Codex', status, taskId: null,
});
const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '연결됨',
  desks: [desk('idle')], projectId: 'proj-1', initialView: 'chat',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
const step = (id: string) => ({ id, kind: 'tool' as const, title: `도구${id}`, status: '완료', detail: `상세${id}` });
const quoteCount = (html: string) => (html.match(/💬 인용/g) ?? []).length;

describe('REQ-1: 접힘 카드 · 인용 버튼', () => {
  it('thinkingText·foldedSteps가 기본 접힘 details로 렌더되고 연속 도구 항목은 하나로 묶인다', () => {
    const html = render({ messages: { 'p:head': [
      { id: 'a', role: 'assistant', text: '', foldedKind: 'tool', foldedSteps: [step('1')] },
      { id: 'b', role: 'assistant', text: '', foldedKind: 'tool', foldedSteps: [step('2')] },
      { id: 'c', role: 'assistant', text: '답변', thinkingText: '생각중' },
    ] } });
    expect(html).toContain('💭 생각 과정');
    expect(html).toContain('⚙ 작업 과정 (2건)');
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(html.match(/data-kind="tool"/g)).toHaveLength(1);
  });
  it('본문 내 <thinking> 태그도 기본 접힘 생각 과정으로 분리되며 본문이 없으면 인용 버튼을 표시하지 않는다', () => {
    const html = render({ messages: { 'p:head': [
      { id: 't1', role: 'assistant', text: '<thinking>내부 추론</thinking>' },
    ] } });
    expect(html).toContain('💭 생각 과정');
    expect(html).toContain('내부 추론');
    expect(quoteCount(html)).toBe(0);
    expect(html).not.toContain('tablet-chat-ai-body');
  });
  it('본문 없는 과정 전용 항목에는 인용 버튼이 없고 본문 있는 응답에는 유지된다', () => {
    const only = render({ messages: { 'p:head': [{ id: 'a', role: 'assistant', text: '', foldedSteps: [step('1')] }] } });
    expect(quoteCount(only)).toBe(0);
    expect(only).not.toContain('tablet-chat-ai-body');
    const body = render({ messages: { 'p:head': [{ id: 'a', role: 'assistant', text: '안녕하세요' }] } });
    expect(quoteCount(body)).toBe(1);
  });
  it('완전히 빈 항목은 스킵한다', () => {
    expect(render({ messages: { 'p:head': [{ id: 'a', role: 'assistant', text: '' }] } })).not.toContain('tablet-chat-ai-turn');
  });
});

describe('REQ-2: 응답 준비 중 로딩', () => {
  it('running이면 3점 애니메이션과 문구가 렌더된다', () => {
    const html = render({ desks: [desk('running')] });
    expect(html).toContain('Head 응답 준비 중');
    expect(html).toMatch(/tablet-loading-dots[^>]*><span><\/span><span><\/span><span><\/span>/);
  });
  it('idle이면 표시되지 않는다', () => {
    expect(render()).not.toContain('tablet-chat-loading');
  });
});

describe('REQ-2: CSS · DEC-33', () => {
  const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');
  const tsx = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
  it('하드코딩 HEX 0건 · 인라인 style= 0건 · 접힘 카드·감소 모션 규칙 존재', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    expect(tsx).not.toMatch(/\sstyle=\{|\sstyle="/);
    expect(css).toContain('.tablet-folded-process');
    expect(css).toContain('prefers-reduced-motion');
  });
});
