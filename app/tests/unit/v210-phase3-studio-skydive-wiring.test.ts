/** TASK-544 (DEC-581 · DEC-584 · DEC-33): Set-UP 2단 인터뷰 · Skydive 정책/컨펌/오버레이 실앱 배선. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  ComputerUseOverlayEventPayload,
  ComputerUseSkydiveStatePayload,
  ComputerUseStatePayload,
  GlobalAppSettings,
} from '../../contracts/ipc-channels';
import { SkydiveAttentionBanner } from '../../src/renderer/components/shell/Studio';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../src/renderer/data/demo';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import {
  appendOverlayEvent,
  EMPTY_COMPUTER_USE_STATE,
  keepSkydiveState,
  MAX_OVERLAY_EVENTS,
  skydiveConfirmErrorText,
} from '../../src/renderer/data/useStudio';
import { DEFAULT_GLOBAL_SETTINGS, resolveComputerUse, skydivePendingReasonText } from '../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

/* ── 훅 없는 컴포넌트의 엘리먼트 트리에서 실제 핸들러를 찾는다(jsdom 미설치). ── */
interface Elem { readonly type: unknown; readonly props: Record<string, unknown> & { readonly children?: unknown } }
const isElem = (node: unknown): node is Elem => node !== null && typeof node === 'object' && 'props' in node;
function buttons(node: unknown, out: Elem[] = []): Elem[] {
  if (Array.isArray(node)) node.forEach((child) => buttons(child, out));
  else if (isElem(node)) {
    if (node.type === 'button') out.push(node);
    buttons(node.props.children, out);
  }
  return out;
}
const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isElem(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
};
function click(tree: ReactNode, label: string): void {
  const button = buttons(tree).find((item) => textOf(item).includes(label));
  if (!button) throw new Error(`버튼 없음: ${label}`);
  (button.props.onClick as () => void)();
}

const skydive = (over: Partial<ComputerUseSkydiveStatePayload> = {}): ComputerUseSkydiveStatePayload => ({
  policy: 'auto-hybrid', mode: 'active-fast-diff', liveConfirmed: false, humanOverridden: false, pendingReason: null, ...over,
});
const cuState = (over: Partial<ComputerUseSkydiveStatePayload> = {}): ComputerUseStatePayload => ({
  ...EMPTY_COMPUTER_USE_STATE, skydive: skydive(over),
});
const overlay = (over: Partial<ComputerUseOverlayEventPayload> = {}): ComputerUseOverlayEventPayload => ({
  id: 'overlay-1', action: 'click', x: 1, y: 2, label: '왼쪽 클릭', ttlMs: 1500, at: 1000, ...over,
});

describe('REQ-1 스타일 · Set-UP 배선', () => {
  it('index.css가 v21-skydive.css를 불러오고 HEX가 0건이다', () => {
    const css = src('styles/index.css');
    expect(css).toContain("@import './v21-skydive.css';");
    expect(stripComments(css)).not.toMatch(/#[\da-f]{3,8}\b/i);
  });

  it('Studio가 깊이 전환과 조기 완료를 setup-session:action 액션으로 보낸다', () => {
    const studio = src('components/shell/Studio.tsx');
    const view = studio.slice(studio.indexOf('<SetupSessionView'), studio.indexOf('onRevisePlan='));
    expect(view).toContain('state={data.setupSession}');
    expect(view).toContain("onChangeInterviewDepth={(depth) => void data.runSetupAction({ type: 'set-depth', depth })}");
    expect(view).toContain("onFinishInterviewEarly={() => void data.runSetupAction({ type: 'finish-early' })}");
  });
});

describe('REQ-2 오버레이 이벤트 상태', () => {
  it.each([
    ['click', 'desktop_click'], ['scroll', 'desktop_scroll'], ['type', 'desktop_type'], ['key', 'desktop_key'],
  ] as const)('계약의 %s를 HUD의 %s로 바꾼다', (action, expected) => {
    expect(appendOverlayEvent([], overlay({ action }))[0]).toEqual({ ...overlay(), action: expected });
  });

  it('최근 이벤트만 상한까지 남기고 같은 ID는 새 이벤트로 바꾼다', () => {
    let events = appendOverlayEvent([], overlay({ id: 'e0' }));
    for (let i = 1; i <= MAX_OVERLAY_EVENTS; i += 1) events = appendOverlayEvent(events, overlay({ id: `e${i}` }));
    expect(events).toHaveLength(MAX_OVERLAY_EVENTS);
    expect(events[0]?.id).toBe('e1');
    const replaced = appendOverlayEvent(events, overlay({ id: 'e1', at: 9000 }));
    expect(replaced).toHaveLength(MAX_OVERLAY_EVENTS);
    expect(replaced.at(-1)).toMatchObject({ id: 'e1', at: 9000 });
  });

  it('구독 · E-STOP과 제어 종료 시 비우기 · HUD 배치가 연결돼 있다', () => {
    const hook = src('data/useStudio.ts');
    expect(hook).toContain("ipc?.on('computer-use:overlay'");
    expect(hook).toMatch(/if \(estop \|\| !computerUseEngaged\) setOverlayEvents\(\[\]\)/);
    expect(src('components/shell/Studio.tsx')).toContain('<ComputerUseOverlay events={data.computerUseOverlayEvents} />');
  });
});

describe('REQ-2 Skydive 상태 · 컨펌', () => {
  it('skydive가 빠진 허가 응답을 받아도 직전 skydive 상태를 잃지 않는다', () => {
    const prev = cuState({ mode: 'awaiting-initial-confirm' });
    expect(keepSkydiveState(prev, { ...EMPTY_COMPUTER_USE_STATE, active: true })).toEqual({ ...prev, active: true });
    const next = cuState({ mode: 'active-live' });
    expect(keepSkydiveState(prev, next)).toBe(next);
    expect(keepSkydiveState(EMPTY_COMPUTER_USE_STATE, EMPTY_COMPUTER_USE_STATE)).toEqual(EMPTY_COMPUTER_USE_STATE);
  });

  it('컨펌 헬퍼가 사용자 클릭 출처로 computer-use:skydive-confirm을 호출한다', () => {
    expect(src('data/useStudio.ts')).toContain("ipc.invoke('computer-use:skydive-confirm', { decision, source: 'user-click' })");
  });

  it('거부 이유를 쉬운 문장으로 바꾸고 모르는 이유는 코드로 남긴다', () => {
    expect(skydiveConfirmErrorText('estop')).toContain('E-STOP');
    expect(skydiveConfirmErrorText('not-started')).not.toContain('not-started');
    expect(skydiveConfirmErrorText('weird')).toContain('weird');
    expect(skydiveConfirmErrorText(undefined)).not.toContain('undefined');
  });

  it('라이브 요청 이유 코드를 한국어로 바꾸고 일반 문장은 그대로 둔다', () => {
    expect(skydivePendingReasonText('policy-always-live')).toContain('항상 라이브');
    expect(skydivePendingReasonText('head-requested-live')).toContain('Head');
    expect(skydivePendingReasonText('움직이는 화면 확인')).toBe('움직이는 화면 확인');
    expect(skydivePendingReasonText(null)).toBeNull();
  });
});

describe('REQ-2 스튜디오 알림 배너', () => {
  const banner = (over: Partial<ComputerUseSkydiveStatePayload>, extra: { estop?: boolean; busy?: boolean; onConfirm?: (d: string) => void } = {}) =>
    SkydiveAttentionBanner({ state: cuState(over), estop: extra.estop ?? false, busy: extra.busy ?? false, onConfirm: extra.onConfirm ?? noop });
  const html = (node: ReactNode) => renderToStaticMarkup(createElement('div', null, node));

  it('확인 대기나 사용자 개입이 없거나 E-STOP이면 그리지 않는다', () => {
    expect(banner({})).toBeNull();
    expect(banner({ mode: 'stopped', humanOverridden: true })).toBeNull();
    expect(banner({ mode: 'awaiting-initial-confirm' }, { estop: true })).toBeNull();
    expect(SkydiveAttentionBanner({ state: EMPTY_COMPUTER_USE_STATE, estop: false, busy: false, onConfirm: noop })).toBeNull();
  });

  it('확인 대기 버튼은 confirm-live와 fallback-diff를 보낸다', () => {
    const onConfirm = vi.fn();
    const tree = banner({ mode: 'awaiting-initial-confirm', pendingReason: 'policy-always-live' }, { onConfirm });
    expect(html(tree)).not.toContain('policy-always-live');
    click(tree, '라이브 모드로 진행');
    click(tree, '절약형 Diff로 유지');
    expect(onConfirm.mock.calls).toEqual([['confirm-live'], ['fallback-diff']]);
  });

  it('사용자 개입 버튼은 resume-after-override를 보내고 처리 중이면 잠긴다', () => {
    const onConfirm = vi.fn();
    click(banner({ humanOverridden: true }, { onConfirm }), 'AI 제어 다시 이어가기');
    expect(onConfirm.mock.calls).toEqual([['resume-after-override']]);
    expect(buttons(banner({ humanOverridden: true }, { busy: true })).every((item) => item.props.disabled === true)).toBe(true);
  });

  it('Studio가 배너와 설정 화면에 같은 상태와 헬퍼를 넘긴다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toMatch(/<SkydiveAttentionBanner[\s\S]*?onConfirm=\{\(decision\) => void data\.confirmSkydive\(decision\)\}/);
    const settings = studio.slice(studio.indexOf('<SettingsView'));
    expect(settings).toContain('computerUseState={data.computerUseState}');
    expect(settings).toContain('onSkydiveConfirm={(decision) => void data.confirmSkydive(decision)}');
  });
});

describe('REQ-2 설정 화면', () => {
  const globalData = (settings: GlobalAppSettings): GlobalData => ({
    settings, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
    refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
  });
  const render = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS, state?: ComputerUseStatePayload) =>
    renderToStaticMarkup(createElement(SettingsView, {
      policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: globalData(settings), projectId: 'demo',
      onTheme: noop, onPolicy: noop, onOpenSetup: noop, initialTab: 'security', onSkydiveConfirm: noop,
      ...(state ? { computerUseState: state } : {}),
    }));
  const checkedPolicy = (html: string) =>
    (html.match(/<input[^>]*name="v21-skydive-policy"[^>]*>/g) ?? []).filter((item) => item.includes('checked=""')).map((item) => /value="([^"]+)"/.exec(item)?.[1]);

  it('Computer Use 카드 안에 정책 3종을 그리고 저장된 정책을 선택한다(기본 자동 하이브리드)', () => {
    const html = render();
    const card = html.slice(html.indexOf('computer-use-settings'));
    for (const label of ['절약형 Diff', '자동 하이브리드', '항상 라이브']) expect(card).toContain(label);
    expect(checkedPolicy(html)).toEqual(['auto-hybrid']);
    const saved = { ...DEFAULT_GLOBAL_SETTINGS, computerUse: { skydivePolicy: 'diff-only' as const } };
    expect(checkedPolicy(render(saved, cuState({ policy: 'always-live' })))).toEqual(['diff-only']);
  });

  it('확인 대기 상태면 컨펌 배너를 보인다', () => {
    expect(render()).not.toContain('라이브 모드를 시작할까요?');
    const html = render(DEFAULT_GLOBAL_SETTINGS, cuState({ mode: 'awaiting-initial-confirm', pendingReason: 'head-requested-live' }));
    expect(html).toContain('라이브 모드를 시작할까요?');
    expect(html).not.toContain('head-requested-live');
  });

  it('AI별 토글 저장에 쓰는 값이 정책을 지우지 않고, 잘못된 정책은 버린다', () => {
    expect({ ...resolveComputerUse({ skydivePolicy: 'always-live' }), claude: true }).toMatchObject({ claude: true, skydivePolicy: 'always-live' });
    expect(resolveComputerUse({ skydivePolicy: 'bad' as never })).not.toHaveProperty('skydivePolicy');
    expect(resolveComputerUse(undefined)).not.toHaveProperty('skydivePolicy');
  });

  it('정책 변경은 computerUse 저장으로, 컨펌 3종은 결정값으로 연결된다', () => {
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain('save({ computerUse: { ...computerUse, skydivePolicy } }');
    expect(view).toContain("onConfirmLive={() => onSkydiveConfirm?.('confirm-live')}");
    expect(view).toContain("onFallbackDiff={() => onSkydiveConfirm?.('fallback-diff')}");
    expect(view).toContain("onResumeAfterOverride={() => onSkydiveConfirm?.('resume-after-override')}");
  });
});

describe('REQ-3 정적 검사', () => {
  it('수정한 JSX에 인라인 style이 0건이다', () => {
    for (const file of ['components/shell/Studio.tsx', 'components/views/SettingsView.tsx']) {
      expect(stripComments(src(file)), file).not.toMatch(/\bstyle\s*=/);
    }
  });
});
