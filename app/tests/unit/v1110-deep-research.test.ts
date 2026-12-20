import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEEP_RESEARCH_PROTOCOL,
  hasDeepResearchTrigger,
  injectDeepResearchProtocol,
  shouldApplyDeepResearch,
  type ChatContentPart,
} from '../../src/main/chat/deep-research';
import { ProjectHeaderBar } from '../../src/renderer/components/shell/Studio';

describe('DEC-544 딥리서치 자료조사 모드', () => {
  it('설정이 ON이면 일반 질문에 5단계 프로토콜을 접두 주입하고 원본 parts를 변경하지 않는다', () => {
    const original: readonly ChatContentPart[] = [{ type: 'text', text: '최신 Electron 보안 정책 조사해줘' }];
    const result = injectDeepResearchProtocol(original, true);
    expect(result).not.toBe(original);
    expect(original[0]).toEqual({ type: 'text', text: '최신 Electron 보안 정책 조사해줘' });
    expect(result[0]).toEqual({
      type: 'text',
      text: `${DEEP_RESEARCH_PROTOCOL}\n\n최신 Electron 보안 정책 조사해줘`,
    });
    expect(DEEP_RESEARCH_PROTOCOL).toContain('[딥리서치 자료조사 프로토콜 활성화]');
    expect(DEEP_RESEARCH_PROTOCOL).toContain('3~5개 하위 질문');
    expect(DEEP_RESEARCH_PROTOCOL).toContain('1차 원문 출처 인용');
  });

  it('설정이 OFF여도 "딥리서치로 조사해줘"·"deep research" 문구가 있으면 1회 트리거한다', () => {
    expect(hasDeepResearchTrigger('딥리서치로 조사해줘')).toBe(true);
    expect(hasDeepResearchTrigger('deep research로 비교해줘')).toBe(true);
    expect(shouldApplyDeepResearch('딥리서치로 조사해줘', false)).toBe(true);
    expect(shouldApplyDeepResearch('일반 질문입니다', false)).toBe(false);

    const injected = injectDeepResearchProtocol([{ type: 'text', text: '딥리서치로 조사해줘' }], false);
    expect(injected[0]?.type === 'text' ? injected[0].text : '').toContain(DEEP_RESEARCH_PROTOCOL);

    const unchanged = injectDeepResearchProtocol([{ type: 'text', text: '일반 질문입니다' }], false);
    expect(unchanged).toHaveLength(1);
    expect(unchanged[0]?.type === 'text' ? unchanged[0].text : '').toBe('일반 질문입니다');
  });

  it('부정 문구가 포함되면 설정 ON/OFF와 무관하게 주입하지 않는다', () => {
    for (const text of [
      '딥리서치 없이 간단히 알려줘',
      '딥리서치 끄고 답해줘',
      '딥리서치 말고 빠르게 요약해줘',
      'Please answer without deep research',
    ]) {
      expect(hasDeepResearchTrigger(text)).toBe(false);
      expect(shouldApplyDeepResearch(text, true)).toBe(false);
      expect(shouldApplyDeepResearch(text, false)).toBe(false);
    }
  });

  it('"TASK-001 보고 확인해" 같은 자동 보고 확인 트리거에는 주입하지 않는다', () => {
    for (const text of ['TASK-001 보고 확인해', 'TASK-459-R1 보고 확인해', '보고 확인해', '전체 보고 확인해']) {
      expect(shouldApplyDeepResearch(text, true)).toBe(false);
    }
  });

  it('SettingsView 체크박스, Studio 상단 ON 배지 마운트 및 DEC-33 0위반을 확인한다', () => {
    const settingsView = readFileSync(new URL('../../src/renderer/components/views/SettingsView.tsx', import.meta.url), 'utf8');
    const studio = readFileSync(new URL('../../src/renderer/components/shell/Studio.tsx', import.meta.url), 'utf8');
    const devModeCss = readFileSync(new URL('../../src/renderer/styles/dev-mode.css', import.meta.url), 'utf8');

    expect(settingsView).toContain('🔍 딥리서치 자료조사 모드');
    expect(settingsView).toContain('deepResearchMode');
    expect(settingsView).toContain('딥리서치로 조사해줘');
    expect(studio).toContain('deep-research-badge');
    expect(devModeCss).toContain('.deep-research-badge');
    expect(devModeCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);

    const onMarkup = renderToStaticMarkup(createElement(ProjectHeaderBar, {
      projectName: 'AI-Stro',
      deepResearchMode: true,
      effectiveProjectPermissionMode: 'proactive',
      defaultPermissionMode: 'proactive',
      hasFullAccess: false,
      awayActive: false,
      onSelectMode: vi.fn(),
      onRequestFullAccess: vi.fn(),
      onDowngradeToProactive: vi.fn(),
    }));
    expect(onMarkup).toContain('🔍 딥리서치 ON');
    expect(onMarkup).not.toMatch(/\bstyle\s*=/i);

    const offMarkup = renderToStaticMarkup(createElement(ProjectHeaderBar, {
      projectName: 'AI-Stro',
      deepResearchMode: false,
      effectiveProjectPermissionMode: 'proactive',
      defaultPermissionMode: 'proactive',
      hasFullAccess: false,
      awayActive: false,
      onSelectMode: vi.fn(),
      onRequestFullAccess: vi.fn(),
      onDowngradeToProactive: vi.fn(),
    }));
    expect(offMarkup).not.toContain('🔍 딥리서치 ON');
  });
});
