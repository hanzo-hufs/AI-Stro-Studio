import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ManualFailoverModal, manualFailoverActions, type ManualFailoverProps } from '../../../src/renderer/components/shell/ManualFailoverModal';

function render(overrides: Partial<ManualFailoverProps> = {}) {
  return renderToStaticMarkup(createElement(ManualFailoverModal, {
    dept: 'QA', originalCli: 'claude', currentCli: 'claude', acting: false,
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled' },
    quota: null, onClose: () => undefined, onConfirm: async () => ({ ok: true, error: null }), ...overrides,
  }));
}

describe('수동 권한대행 메뉴와 팝업', () => {
  it('부서 메뉴는 키를 전달하고 대행 중에 복귀를 추가하며 해체 중에는 숨긴다', () => {
    const open = vi.fn();
    const restore = vi.fn();
    expect(manualFailoverActions('role-1', false, false, open, restore).map(item => item.label)).toEqual(['권한대행 전환…']);
    const actions = manualFailoverActions('role-1', true, false, open, restore);
    expect(actions.map(item => item.label)).toEqual(['권한대행 전환…', '원래 AI로 복귀']);
    actions[0]?.onSelect();
    actions[1]?.onSelect();
    expect(open).toHaveBeenCalledWith('role-1');
    expect(restore).toHaveBeenCalledWith('role-1');
    expect(manualFailoverActions('role-1', true, true, open, restore)).toEqual([]);
  });

  it('부서와 현재 AI, 후보 카드(한도·미확인) 및 선택 UI를 표시하고 원래 AI를 후보에서 제외한다', () => {
    const html = render();
    expect(html).toContain('QA · 현재 Claude');
    // TASK-202(DEC-273): 후보는 카드(role=radio)로 표시하고 한도 자료가 없으면 "미확인"으로 둔다.
    expect(html).toContain('Gemini 후보');
    expect(html).toContain('mf-candidate');
    expect(html).toContain('미확인');
    expect(html).not.toContain('>Claude 후보<');
    expect(html).not.toContain('value="claude"');
    expect(html).toContain('추론 수준');
    expect(html).not.toContain('style=');
  });

  it('후보의 5시간·주간·월간 한도를 게이지 바와 % 숫자로 표시하고 자료 없는 창은 미확인으로 둔다', () => {
    const q = {
      cli: 'agy', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true,
      detectedPlan: 'pro', rawPlanLabel: null, condition: 'fresh', source: 'cli-live', error: null,
      fiveHour: { windowLabel: '5h', remainingPct: 75, usedPct: 25, resetsAt: null },
      weekly: { windowLabel: 'weekly', remainingPct: 61, usedPct: 39, resetsAt: null },
    } as const;
    const html = render({ quota: { agy: q, claude: { ...q, cli: 'claude' }, codex: { ...q, cli: 'codex' }, copilot: { ...q, cli: 'copilot' } } });
    expect(html).toContain('Gemini 후보');
    expect(html).toContain('fill-agy pct-75');
    expect(html).toContain('fill-agy pct-60');
    expect(html).toContain('75%');
    expect(html).toContain('61%');
    // 월간 자료가 없는 후보는 만들어 내지 않고 미확인으로 표시한다.
    expect(html).toContain('mf-bar-unknown');
    expect(html).toContain('미확인');
  });

  it('TASK-202: 불가 사유 배지(한도 소진·미설치·로그인 필요·API 키 없음·설정에서 꺼짐)와 DeepSeek 잔액 한 줄', () => {
    const base = { detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, source: 'cli-live', error: null } as const;
    const quota = {
      claude: { ...base, cli: 'claude', condition: 'fresh' },
      codex: { ...base, cli: 'codex', condition: 'fresh', installed: false },
      agy: { ...base, cli: 'agy', condition: 'exhausted' },
      copilot: { ...base, cli: 'copilot', condition: 'fresh', loggedIn: false },
      deepseek: { ...base, cli: 'deepseek', condition: 'fresh', rawPlanLabel: '잔액 약 $15.00 (50%)' },
      grok: { ...base, cli: 'grok', condition: 'fresh' },
    } as never;
    const html = render({ quota, plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' } });
    expect(html).toContain('미설치');
    expect(html).toContain('한도 소진');
    expect(html).toContain('로그인 필요');
    expect(html).toContain('종량제 · $15.00 (50% / $30)');
    // 불가 사유가 있는 카드는 disabled다.
    expect(html).toMatch(/aria-label="Codex 후보 \(미설치\)"[^>]*disabled=""/);
  });

  it.each([['BUSY', '세션 작업이 끝난 뒤'], ['AWAITING_USER_TUI', '승인 대기 중에는']] as const)('%s 상태에서 전환을 비활성화한다', (state, reason) => {
    const html = render({ state });
    expect(html).toContain(reason);
    expect(html).toMatch(/type="submit" disabled=""/);
  });
});
