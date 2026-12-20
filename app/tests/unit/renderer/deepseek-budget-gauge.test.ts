/**
 * TASK-145 REQ-1·REQ-2·REQ-3: 딥시크 `$30` 충전 기준 퍼센트·막대 게이지(사이드바·팝오버·한 줄) + 세션 `↓ 맨 아래로` 플로팅 버튼.
 * 서버 렌더(renderToStaticMarkup)·순수 함수·소스 구조로 검증한다(실제 DOM 스크롤은 쓰지 않는다).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, ProjectSummary } from '../../../contracts/ipc-channels';
import { NativeChatView, JUMP_HIDE_DISTANCE_PX, JUMP_SHOW_DISTANCE_PX, nextJumpButtonVisible } from '../../../src/renderer/components/session/NativeChatView';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { QuotaPopover } from '../../../src/renderer/components/shell/QuotaPopover';
import { DEEPSEEK_TOPUP_USD, deepseekBalanceUsd, deepseekBudgetPct, deepseekLine, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import { DEMO_QUOTA } from '../../../src/renderer/data/demo';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { DEEPSEEK_TOPUP_USD as MAIN_TOPUP_USD } from '../../../src/main/quota/deepseek-quota';

const KEY = 'sk-test-budget-0123456789abcdef';
const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

function ds(over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli: 'deepseek', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: 'pay-as-you-go', rawPlanLabel: '잔액 약 $15.00 (50%)',
    fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over,
  } as CliQuotaPayload;
}
const withBalance = (usd: string) => ds({ rawPlanLabel: `잔액 약 $${usd}` });

describe('REQ-1 순수 함수: deepseekBalanceUsd · deepseekBudgetPct · deepseekLine', () => {
  it('상수는 메인과 렌더러가 같은 30이다', () => {
    expect(DEEPSEEK_TOPUP_USD).toBe(30);
    expect(MAIN_TOPUP_USD).toBe(DEEPSEEK_TOPUP_USD);
  });

  it.each([
    ['0.00', 0, 0],
    ['0.50', 0.5, 2],
    ['15.00', 15, 50],
    ['30.00', 30, 100],
    ['45.00', 45, 100],
  ])('$%s → 금액 %s, %s%% (0~100 클램프)', (usd, amount, pct) => {
    expect(deepseekBalanceUsd(withBalance(usd))).toBe(amount);
    expect(deepseekBudgetPct(withBalance(usd))).toBe(pct);
    expect(deepseekLine(withBalance(usd))).toBe(`종량제 · $${Number(usd).toFixed(2)} (${pct}% / $30)`);
  });

  it('메인이 만든 라벨("잔액 약 $15.00 (50%)")도 같은 값으로 읽는다', () => {
    expect(deepseekBalanceUsd(ds())).toBe(15);
    expect(deepseekBudgetPct(ds())).toBe(50);
  });

  it('충전 기준을 바꿀 수 있다(두 번째 인자)', () => {
    expect(deepseekBudgetPct(withBalance('10.00'), 20)).toBe(50);
    expect(deepseekBudgetPct(withBalance('10.00'), 0)).toBeNull();
  });

  it('금액을 모르는 경우는 null + 기존 안내 문구(Deploy.com·키 없음·확인 불가·감지 전·딥시크 아님)', () => {
    const deploy = ds({ rawPlanLabel: 'Deploy.com 연결됨' });
    expect(deepseekBalanceUsd(deploy)).toBeNull();
    expect(deepseekBudgetPct(deploy)).toBeNull();
    expect(deepseekLine(deploy)).toBe('종량제 · Deploy.com 연결됨');
    const noKey = ds({ loggedIn: false, condition: 'exhausted', source: 'unavailable', detectedPlan: null, rawPlanLabel: null });
    expect(deepseekBudgetPct(noKey)).toBeNull();
    expect(deepseekLine(noKey)).toBe('종량제 · API 키 없음');
    const unknown = ds({ loggedIn: null, source: 'unavailable', rawPlanLabel: null });
    expect(deepseekBudgetPct(unknown)).toBeNull();
    expect(deepseekLine(unknown)).toBe('종량제 · 잔액 확인 불가');
    expect(deepseekBudgetPct(ds({ rawPlanLabel: '잔액 없음' }))).toBeNull();
    expect(deepseekBudgetPct(ds({ rawPlanLabel: '잔액 확인 불가(통화 환산 없음)', source: 'cli-plan-only' }))).toBeNull();
    expect(deepseekLine(undefined)).toBe('종량제 · 감지 전');
    expect(deepseekBalanceUsd(undefined)).toBeNull();
    expect(deepseekBalanceUsd({ ...ds(), cli: 'claude', rawPlanLabel: '$15.00' } as CliQuotaPayload)).toBeNull();
  });

  it('키 값은 어떤 출력에도 없다', () => {
    expect(deepseekLine(ds({ rawPlanLabel: `잔액 약 $3.00 (10%)` }))).not.toContain(KEY);
  });
});

describe('REQ-1 화면: 사이드바 · 팝오버', () => {
  const project: ProjectSummary = {
    id: 'p1', name: 'DEMO', initials: 'DEM', dirPath: 'C:\\Dev\\DEMO', kitVersion: 'v1.0', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go' } as ProjectSummary['plans'],
    roles: [], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z',
  };
  const sidebar = (deepseek: CliQuotaPayload | undefined): string => renderToStaticMarkup(createElement(OrgSidebar, {
    project, sessions: [], states: {}, quota: (deepseek === undefined ? DEMO_QUOTA : { ...DEMO_QUOTA, deepseek }) as QuotaSnapshots, activeKey: null, view: 'office',
    pendingCount: 0, previewCount: 0, estop: false, dryRun: true, onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
  }));
  const popover = (snapshot: CliQuotaPayload | undefined): string => renderToStaticMarkup(createElement(QuotaPopover, {
    cli: 'deepseek', snapshot, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, sessions: [], chats: {},
  }));

  it('사이드바: $15 → "충전" 막대 + 50% + 툴팁 "$15.00 / $30 (50%)"(한 줄 문구 아님)', () => {
    const html = sidebar(ds());
    expect(html).toContain('fill-deepseek pct-50');
    expect(html).toContain('>충전</span>');
    expect(html).toContain('<span class="balance-pct mono">50%</span>');
    expect(html).toContain('$15.00 / $30 (50%)');
    expect(html).not.toContain('class="balance-line mono"');
  });

  it('사이드바: $45는 100%로 상한, $0은 0%', () => {
    expect(sidebar(withBalance('45.00'))).toContain('fill-deepseek pct-100');
    const zero = sidebar(withBalance('0.00'));
    expect(zero).toContain('fill-deepseek pct-0');
    expect(zero).toContain('<span class="balance-pct mono">0%</span>');
  });

  it('사이드바: Deploy.com 연결됨 · 키 없음은 기존 한 줄(막대 없음)', () => {
    const deploy = sidebar(ds({ rawPlanLabel: 'Deploy.com 연결됨' }));
    expect(deploy).toContain('<span class="balance-line mono">종량제 · Deploy.com 연결됨</span>');
    expect(deploy).not.toContain('fill-deepseek');
    const noKey = sidebar(ds({ loggedIn: false, condition: 'exhausted', source: 'unavailable', detectedPlan: null, rawPlanLabel: null }));
    expect(noKey).toContain('종량제 · API 키 없음');
    expect(noKey).not.toContain('fill-deepseek');
  });

  it('팝오버: $15 → role="progressbar" aria-valuenow=50 + "$15.00 / $30 (50%)"', () => {
    const html = popover(ds());
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="50"/);
    expect(html).toContain('quota-meter-fill pct-50');
    expect(html).toContain('$15.00 / $30 (50%)');
  });

  it('팝오버: 금액을 모르면(Deploy.com) 막대 없이 한 줄, 감지 전은 "감지 전"', () => {
    const deploy = popover(ds({ rawPlanLabel: 'Deploy.com 연결됨' }));
    expect(deploy).toContain('종량제 · Deploy.com 연결됨');
    expect(deploy).not.toContain('aria-valuenow="');
    expect(popover(undefined)).toContain('종량제 · 감지 전');
  });

  it('팝오버: 잔액이 5% 이하이면 위험 단계 막대', () => {
    expect(popover(withBalance('1.00'))).toContain('quota-meter-danger');
    expect(popover(withBalance('15.00'))).toContain('quota-meter-normal');
  });

  it('BotInspector는 딥시크 잔여 타일에 $30 기준 %를, 한도 영역에 deepseekLine을 쓴다', () => {
    const text = src('components/office/BotInspector.tsx');
    expect(text).toContain('deepseekBudgetPct(quota)');
    expect(text).toContain('deepseekLine(quota)');
  });
});

describe('REQ-2 `↓ 맨 아래로` 플로팅 버튼', () => {
  it('표시 판정: 바닥 근처 숨김 → 120px 이상 표시 → 사이(48~119)는 현재 상태 유지', () => {
    expect([JUMP_SHOW_DISTANCE_PX, JUMP_HIDE_DISTANCE_PX]).toEqual([120, 48]);
    expect(nextJumpButtonVisible(0, false)).toBe(false);
    expect(nextJumpButtonVisible(47, true)).toBe(false);
    expect(nextJumpButtonVisible(48, true)).toBe(true);
    expect(nextJumpButtonVisible(48, false)).toBe(false);
    expect(nextJumpButtonVisible(119, false)).toBe(false);
    expect(nextJumpButtonVisible(119, true)).toBe(true);
    expect(nextJumpButtonVisible(120, false)).toBe(true);
    expect(nextJumpButtonVisible(5000, false)).toBe(true);
    expect(nextJumpButtonVisible(Number.NaN, true)).toBe(true);
  });

  it('처음(세션 초기·sessionKey 변경 직후)에는 버튼이 렌더되지 않는다', () => {
    const view = { items: [{ kind: 'user', id: 'u1', turnId: 't1', text: '안녕', origin: 'user', at: '2026-12-17T00:00:00Z' }], hasMore: false, state: 'IDLE_PROMPT', exited: false } as never;
    const html = renderToStaticMarkup(createElement(NativeChatView, { view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop, sessionKey: 'a' }));
    expect(html).toContain('class="stream"');
    expect(html).not.toContain('chat-jump-bottom');
    expect(html).not.toContain('맨 아래로');
  });

  const view = src('components/session/NativeChatView.tsx');
  it('클릭은 pinnedRef=true + scrollTop=scrollHeight + 숨김, sessionKey가 바뀌면 초기화한다', () => {
    const click = /const jumpToBottom = \(\) => \{[\s\S]*?\n  \};/.exec(view)?.[0] ?? '';
    expect(click).toContain('pinnedRef.current = true');
    expect(click).toContain('el.scrollTop = el.scrollHeight');
    expect(click).toContain('setShowJump(false)');
    expect(view).toMatch(/useEffect\(\(\) => \{\s*showJumpRef\.current = false;[\s\S]*?\}, \[sessionKey\]\)/);
    expect(view).toContain('el.scrollHeight - el.scrollTop - el.clientHeight');
  });

  it('버튼 속성: type=button · aria-label · Ctrl+F 검색 제외 표식, 검색 하이라이트는 제외 영역을 건너뛴다', () => {
    const button = /<button[^>]*chat-jump-bottom[^>]*>/.exec(view)?.[0] ?? '';
    expect(button).toContain('type="button"');
    expect(button).toContain('aria-label="대화 맨 아래로 이동"');
    expect(button).toContain('data-session-find-ignore="true"');
    expect(button).not.toContain('style=');
    expect(view).toContain("closest('[data-session-find-ignore]')");
    expect(view).toContain('↓ 맨 아래로');
  });
});

describe('REQ-2 스타일 규율(DEC-33)', () => {
  const css = src('styles/chat-extras.css');
  it('chat-extras.css는 index.css에서 불러오고, HEX 컬러가 없으며, sticky 우측 하단 배치다', () => {
    expect(src('styles/index.css')).toContain("@import './chat-extras.css';");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toMatch(/\.chat-jump-bottom\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*12px;[^}]*align-self:\s*flex-end;/);
    expect(css).not.toMatch(/overflow-x|width:\s*100vw/);
  });

  it('이번 작업 TSX에는 인라인 style={} 이 새로 생기지 않는다(플로팅 버튼·딥시크 막대)', () => {
    for (const file of ['components/shell/QuotaPopover.tsx', 'components/shell/OrgSidebar.tsx']) {
      expect(src(file)).not.toMatch(/style=\{/);
    }
    expect(src('components/session/NativeChatView.tsx')).not.toMatch(/chat-jump-bottom[^>]*style=/);
  });
});
