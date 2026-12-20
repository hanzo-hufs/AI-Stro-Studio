/**
 * TASK-067: 하단 `AI 잔여 한도`와 호버 팝오버(`QuotaPopover`)가 같은 스냅샷에서 같은 값을 같은 방식으로 보여 주는지.
 * 후보 원인(막대 방향·값 누락·`미확인` 막대 채움)을 재현하고 수정 뒤 회귀를 막는다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, QuotaWindowPayload } from '../../../contracts/ipc-channels';
import { QuotaPopover } from '../../../src/renderer/components/shell/QuotaPopover';
import { pctClass } from '../../../src/renderer/logic/gauge';
import { balanceRemainingPct, balanceWindowBars, quotaWindowSummary, windowRemainingPct } from '../../../src/renderer/logic/quota-popover';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

function win(label: QuotaWindowPayload['windowLabel'], remainingPct: number | null, usedPct: number | null): QuotaWindowPayload {
  return { windowLabel: label, remainingPct, usedPct, resetsAt: null } as unknown as QuotaWindowPayload;
}

function snap(over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli: 'claude', detectedAt: '2026-12-15T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'max', rawPlanLabel: null,
    fiveHour: win('5h', 89, 11), weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over,
  };
}

function popover(snapshot: CliQuotaPayload | undefined): string {
  return renderToStaticMarkup(createElement(QuotaPopover, {
    cli: 'claude', snapshot, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, sessions: [], chats: {},
  }));
}

/** 팝오버의 한도 막대(`role="progressbar"`) 안 채움 칸의 너비 클래스. */
function windowFillClasses(html: string): string[] {
  return [...html.matchAll(/role="progressbar"[^>]*>\s*<span class="quota-meter-fill (pct-\d+)"/g)].map((m) => m[1]!);
}

describe('TASK-067 REQ-2: 하단 막대와 팝오버 막대는 같은 기준(남음)으로 채운다', () => {
  it('남음 89%·사용 11%이면 팝오버 막대도 하단과 같은 pct-90으로 채워진다(사용 11%인 pct-10이 아니다)', () => {
    const html = popover(snap());
    expect(windowFillClasses(html)).toEqual([pctClass(89)]);
    expect(html).toContain('남음 89% · 사용 11%');
  });

  it('하단 값(두 창 중 더 적게 남은 값)과 같은 창의 팝오버 막대 채움이 같다', () => {
    const snapshot = snap({ fiveHour: win('5h', 89, 11), weekly: win('weekly', 40, 60) });
    const bottom = balanceRemainingPct(snapshot);
    expect(bottom).toBe(40);
    const fills = windowFillClasses(popover(snapshot));
    expect(fills).toEqual([pctClass(89), pctClass(40)]);
    expect(pctClass(bottom!)).toBe(fills[1]);
  });

  it('막대 접근성 값도 남음 기준이다', () => {
    const html = popover(snap());
    expect(html).toContain('aria-valuenow="89"');
    expect(html).toContain('사용 11%, 남음 89%');
  });
});

describe('TASK-067 REQ-1: 사용자가 본 `0%` 후보 재현', () => {
  it('[방어 처리·계약상 숫자지만 비면] 남은 값이 비어 있고 사용 값만 있으면 팝오버가 "남음 0%"로 보이던 경로를 막는다(하단은 다른 창 값을 보여 줘 서로 달라 보임)', () => {
    const snapshot = snap({ fiveHour: win('5h', null, 11), weekly: win('weekly', 95, 5) });
    // 하단: 비어 있는 5시간 창을 건너뛰고 주간 95%만 본다. 팝오버(수정 전): 5시간 창 "남음 0% · 사용 11%".
    const html = popover(snapshot);
    expect(html).not.toContain('남음 0% · 사용 11%');
    expect(html).toContain('남음 89% · 사용 11%');
    expect(balanceRemainingPct(snapshot)).toBe(89);
  });

  it('[방어 처리] 남은 값만 있고 사용 값이 비어도 서로 모순되지 않게 100에서 뺀 값으로 채운다', () => {
    const html = popover(snap({ fiveHour: win('5h', 70, null) }));
    expect(html).toContain('남음 70% · 사용 30%');
  });

  it('[방어 처리] 남음·사용 둘 다 모르면 0%가 아니라 미확인으로 보이고 하단도 값을 만들지 않는다', () => {
    const snapshot = snap({ fiveHour: win('5h', null, null) });
    const html = popover(snapshot);
    expect(html).toContain('남음 미확인');
    expect(html).toContain('남은 한도 미확인');
    expect(html).toContain('quota-meter-unknown');
    expect(html).not.toContain('aria-valuenow');
    expect(html).not.toContain('남음 0%');
    expect(balanceRemainingPct(snapshot)).toBeNull();
  });

  it('[재현 안 됨] 값이 정상이면 하단 숫자와 팝오버 5시간 남음 숫자는 일치한다', () => {
    const snapshot = snap();
    expect(balanceRemainingPct(snapshot)).toBe(89);
    expect(popover(snapshot)).toContain('남음 89%');
  });

  it('[재현 안 됨] 한도 창이 없으면 팝오버는 실시간 정보 없음을 알리고 0%를 만들지 않는다(하단은 요금제 비중 대체 표시)', () => {
    const snapshot = snap({ fiveHour: null, source: 'unavailable' });
    const html = popover(snapshot);
    expect(html).toContain('실시간 한도 창 정보가 없습니다');
    expect(html).not.toContain('남음 0%');
    expect(balanceRemainingPct(snapshot)).toBeNull();
  });

  it('[재현 안 됨] 렌더러에는 스냅샷 만료 처리가 없어 오래된 값도 양쪽이 같게 보인다', () => {
    const old = snap({ detectedAt: '2020-01-01T00:00:00.000Z' });
    expect(balanceRemainingPct(old)).toBe(89);
    expect(popover(old)).toContain('남음 89%');
  });

  it('값을 범위 안으로 맞춘다(100 초과·음수)', () => {
    expect(windowRemainingPct(win('5h', 140, 0))).toBe(100);
    expect(windowRemainingPct(win('5h', -5, 105))).toBe(0);
    expect(quotaWindowSummary(win('5h', 89, 11)).remainingPct).toBe(89);
  });
});

describe('TASK-067 REQ-3: `미확인` 문맥 막대는 가득 찬 막대로 보이지 않는다', () => {
  it('문맥 점유를 모르면 채움 칸 없이 빗금 막대와 `미확인` 글자만 그린다', () => {
    const html = popover(snap());
    const unknown = [...html.matchAll(/<span class="quota-context-meter unknown"[^>]*>(.*?)<\/span>/g)];
    expect(unknown.length).toBeGreaterThan(0);
    for (const match of unknown) expect(match[1]).toBe('');
    expect(html).not.toMatch(/role="meter"[^>]*미확인/);
    expect(html).toContain('미확인');
  });

  it('CSS에 `.quota-context-meter > span`의 기본 채움이 unknown에는 적용되지 않는 규칙이 있다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    const rule = css.split('\n').find((line) => line.startsWith('.quota-context-meter.unknown > span'));
    expect(rule).toBeDefined();
    expect(rule).toMatch(/background:\s*none|width:\s*0/);
  });
});

describe('TASK-067: 하단 밸런스가 같은 계산을 쓴다', () => {
  it('OrgSidebar는 하단 값을 balanceRemainingPct로 구하고 5시간·주간 막대를 함께 표시한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/shell/OrgSidebar.tsx'), 'utf8');
    expect(src).toContain('balanceRemainingPct(snapshot)');
    expect(src).toContain('balanceWindowBars(snapshot)');
    expect(src).not.toContain('remainingPctOf(snapshot)');
  });

  it('balanceWindowBars는 5시간과 주간(또는 월간) 막대 목록을 순서대로 반환한다', () => {
    const both = snap({
      fiveHour: { windowLabel: '5h', usedPct: 4, remainingPct: 96, resetsAt: null },
      weekly: { windowLabel: 'weekly', usedPct: 60, remainingPct: 40, resetsAt: null },
    });
    expect(balanceWindowBars(both)).toEqual([
      { key: '5h', label: '5시간', pct: 96 },
      { key: 'weekly', label: '주간', pct: 40 },
    ]);
    const monthlyOnly = snap({
      cli: 'copilot',
      fiveHour: null,
      weekly: { windowLabel: 'monthly', usedPct: 92, remainingPct: 8, resetsAt: null },
    });
    expect(balanceWindowBars(monthlyOnly)).toEqual([
      { key: 'monthly', label: '월간', pct: 8 },
    ]);
    expect(balanceWindowBars(undefined)).toEqual([]);
  });
});
