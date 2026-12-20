import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrgSidebar } from '../../src/renderer/components/shell/OrgSidebar';
import { DEMO_PROJECTS, DEMO_QUOTA } from '../../src/renderer/data/demo';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';

const source = (path: string) => readFileSync(resolve(__dirname, '../../src/renderer', path), 'utf8');
const noop = () => undefined;

describe('TASK-436 UX 회귀', () => {
  it('프로젝트와 한도 스냅샷이 그대로여도 갱신된 전역 요금제로 개수와 행을 표시한다', () => {
    const project = {
      ...DEMO_PROJECTS[0]!,
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'disabled', grok: 'disabled' } as const,
    };
    const sidebar = (settings = DEFAULT_GLOBAL_SETTINGS) => renderToStaticMarkup(createElement(OrgSidebar, {
      project, settings, quota: DEMO_QUOTA, sessions: [], states: {}, activeKey: null,
      view: 'office', pendingCount: 0, previewCount: 0, estop: false, dryRun: true,
      onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
    }));
    const before = sidebar();
    expect(before).toContain('4-AI');
    expect(before).toContain('Claude 5시간 72%');
    expect(before).toContain('Copilot 월간 64%');

    const after = sidebar({ ...DEFAULT_GLOBAL_SETTINGS, planOverrides: { claude: 'disabled', copilot: 'disabled' } });
    expect(after).toContain('2-AI');
    expect(after).toContain('Claude 사용 안 함');
    expect(after).toContain('Copilot 사용 안 함');
    expect(after).not.toContain('Claude 5시간 72%');
    expect(after).not.toContain('Copilot 월간 64%');
  });

  it('한도 행은 이름의 내용 너비를 확보하고 한도 값 열은 줄어들 수 있다', () => {
    const css = source('styles/layout.css');
    expect(css).toMatch(/\.balance-row\s*\{[^}]*grid-template-columns:\s*minmax\(64px, max-content\) minmax\(0, 1fr\)/);
    expect(css.match(/\.balance-name\s*\{([^}]+)/)?.[1]).not.toContain('ellipsis');
  });

  it('요금제 표는 배지 열에 너비를 확보하고 선택 입력의 최소 너비를 해제한다', () => {
    const css = source('styles/v17-ui.css');
    expect(css).toMatch(/\.settings-page \.quota-table\s*\{[^}]*table-layout:\s*fixed/);
    expect(css).toMatch(/\.settings-page \.quota-table th:nth-child\(2\)\s*\{[^}]*width:\s*30%/);
    expect(css).toMatch(/\.settings-page \.quota-table \.plan-cell \.select\s*\{[^}]*min-width:\s*0/);
  });

  it('슬라이더와 눈금이 양쪽에 같은 여백을 두어 끝 라벨과 손잡이를 맞춘다', () => {
    const css = source('styles/setup-session.css');
    expect(css).toMatch(/\.setup-eff-slider,\s*\.setup-eff-ticks\s*\{[^}]*margin-inline:\s*3em/);
  });
});
