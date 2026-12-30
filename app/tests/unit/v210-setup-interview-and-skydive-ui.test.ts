/** TASK-542 (DEC-581 · DEC-584 · DEC-33): Set-UP 2단 인터뷰 UI · Skydive 정책/컨펌/오버레이 UI. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ComputerUseOverlay,
  overlayEventLabel,
  overlayPositionText,
  visibleOverlayEvents,
  type ComputerUseOverlayEvent,
} from '../../src/renderer/components/computer-use/ComputerUseOverlay';
import { SkydiveModeControl, type SkydiveModeControlProps } from '../../src/renderer/components/computer-use/SkydiveModeControl';
import {
  SETUP_VIEW_APPLY_STEP_IDS,
  SetupDecisionCard,
  SetupInterviewDepthToggle,
  SetupSessionView,
  type SetupSessionViewProps,
  type SetupViewDecisionNode,
  type SetupViewInterviewState,
  type SetupViewState,
} from '../../src/renderer/components/setup/SetupSessionView';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');

/* ── 훅 없는 컴포넌트의 엘리먼트 트리에서 실제 핸들러를 찾는다(jsdom 미설치). ── */
interface Elem { readonly type: unknown; readonly props: Record<string, unknown> & { readonly children?: unknown } }
const isElem = (node: unknown): node is Elem => node !== null && typeof node === 'object' && 'props' in node;
function findAll(node: unknown, type: string, out: Elem[] = []): Elem[] {
  if (Array.isArray(node)) node.forEach((child) => findAll(child, type, out));
  else if (isElem(node)) {
    if (node.type === type) out.push(node);
    findAll(node.props.children, type, out);
  }
  return out;
}
function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isElem(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}
function click(tree: ReactNode, label: string): void {
  const button = findAll(tree, 'button').find((item) => textOf(item).includes(label));
  if (!button) throw new Error(`버튼 없음: ${label}`);
  (button.props.onClick as () => void)();
}
const buttonTag = (html: string, label: string): string => {
  const found = html.match(/<button[^>]*>[\s\S]*?<\/button>/g)?.find((item) => item.includes(label));
  if (!found) throw new Error(`버튼 없음: ${label}`);
  return found.slice(0, found.indexOf('>') + 1);
};

const NODE: SetupViewDecisionNode = {
  id: 'core-flow',
  branch: 'core-flow',
  question: '가장 먼저 되어야 할 동작은 무엇인가요?',
  roundHint: '핵심 흐름을 정합니다',
  options: [
    { id: 'a', label: '글쓰기부터', description: '작성과 저장을 먼저 만듭니다', value: '글쓰기 흐름을 먼저 만든다', recommended: true },
    { id: 'b', label: '검색부터', value: '검색 흐름을 먼저 만든다' },
  ],
};

const setupState = (interview: Partial<SetupViewInterviewState> = {}, over: Partial<SetupViewState> = {}): SetupViewState => ({
  step: 1, phase: 'interviewing', locked: false, active: true, retired: false, projectName: 'MySaaS',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  interview: {
    round: 2, clarityPct: 40, axes: { goal: true, audience: false, mvpFeatures: false, stackAndConstraints: false },
    planDraft: { topic: '', goal: '', audience: '', mvpFeatures: [], stackAndConstraints: '', outOfScope: '' },
    revisionCount: 0, lastQuestion: '무엇을 만들까요?', ...interview,
  },
  org: { mode: 'recommended', tradeoffsNote: '', roles: [], noticeAcknowledged: false },
  applySteps: SETUP_VIEW_APPLY_STEP_IDS.map((id) => ({ id, status: 'pending' as const })),
  handoverPrompt: '', lastError: null, ...over,
});
const renderSetup = (state: SetupViewState, extra: Partial<SetupSessionViewProps> = {}) =>
  renderToStaticMarkup(createElement(SetupSessionView, { state, ...extra }));

describe('REQ-1 Set-UP 2단 심층 인터뷰', () => {
  it('깊이 두 가지와 부제를 표시하고 depth가 없으면 빠른 다듬기가 선택된다', () => {
    const html = renderSetup(setupState(), { onChangeInterviewDepth: noop });
    expect(html).toContain('2~3회 · 핵심만 빠르게');
    expect(html).toContain('6~8회 · 빈틈없이 꼼꼼하게');
    expect(buttonTag(html, '빠른 다듬기')).toContain('aria-pressed="true"');
    expect(buttonTag(html, '심층 기획 인터뷰')).toContain('aria-pressed="false"');
  });

  it('depth가 deep이면 심층 기획 인터뷰가 선택된다', () => {
    const html = renderSetup(setupState({ depth: 'deep' }), { onChangeInterviewDepth: noop });
    expect(buttonTag(html, '심층 기획 인터뷰')).toContain('aria-pressed="true"');
  });

  it('깊이를 누르면 고른 값을 알리고, 이미 고른 깊이는 다시 알리지 않는다', () => {
    const onChange = vi.fn();
    const tree = SetupInterviewDepthToggle({ depth: 'quick', disabled: false, onChange });
    click(tree, '심층 기획 인터뷰');
    click(tree, '빠른 다듬기');
    expect(onChange.mock.calls).toEqual([['deep']]);
  });

  it('currentNode가 있으면 그 질문 하나와 선택지를 보이고 추천 배지는 추천 항목에만 붙인다', () => {
    const html = renderSetup(setupState({ currentNode: NODE, maxRounds: 3 }), { onSubmitAnswer: noop });
    expect(html).toContain(NODE.question);
    expect(html).not.toContain('무엇을 만들까요?');
    expect(html).toContain('라운드 2 / 최대 3');
    expect(html).toContain('핵심 흐름을 정합니다');
    expect(html).toContain('작성과 저장을 먼저 만듭니다');
    expect(html.match(/setup-decision-rec/g)).toHaveLength(1);
    const recommended = html.slice(html.indexOf('글쓰기부터'), html.indexOf('검색부터'));
    expect(recommended).toContain('추천');
    expect(html).toContain('id="setup-answer-input"');
  });

  it('선택지를 누르면 라벨이 아닌 value를 바로 보낸다', () => {
    const onSelect = vi.fn();
    click(SetupDecisionCard({ node: NODE, disabled: false, onSelect }), '검색부터');
    expect(onSelect.mock.calls).toEqual([['검색 흐름을 먼저 만든다']]);
  });

  it('조기 탈출 버튼은 canFinishEarly와 콜백이 모두 있을 때만 보인다', () => {
    const label = '기획 정리 바로 마치기';
    expect(renderSetup(setupState({ canFinishEarly: true }), { onFinishInterviewEarly: noop })).toContain(label);
    expect(renderSetup(setupState({ canFinishEarly: true }))).not.toContain(label);
    expect(renderSetup(setupState({ canFinishEarly: false }), { onFinishInterviewEarly: noop })).not.toContain(label);
    expect(renderSetup(setupState(), { onFinishInterviewEarly: noop })).not.toContain(label);
  });

  it('새 필드와 콜백이 없는 기존 호출부는 기존 질문과 입력창을 그대로 그린다', () => {
    const html = renderSetup(setupState());
    expect(html).toContain('무엇을 만들까요?');
    expect(html).toContain('id="setup-answer-input"');
    expect(html).not.toContain('setup-decision');
    expect(buttonTag(html, '심층 기획 인터뷰')).toContain('disabled=""');
  });

  it('인터뷰 단계가 아니면 새 UI를 그리지 않는다', () => {
    const html = renderSetup(
      setupState({ currentNode: NODE, canFinishEarly: true }, { phase: 'plan-review' }),
      { onChangeInterviewDepth: noop, onFinishInterviewEarly: noop },
    );
    for (const text of ['빠른 다듬기', NODE.question, '기획 정리 바로 마치기']) expect(html).not.toContain(text);
  });
});

const control = (over: Partial<SkydiveModeControlProps> = {}): SkydiveModeControlProps => ({
  policy: 'auto-hybrid', mode: 'active-fast-diff', liveConfirmed: false, humanOverridden: false,
  onChangePolicy: noop, onConfirmLive: noop, onFallbackDiff: noop, onResumeAfterOverride: noop, ...over,
});
const renderControl = (over: Partial<SkydiveModeControlProps> = {}) =>
  renderToStaticMarkup(createElement(SkydiveModeControl, control(over)));

describe('REQ-2 SkydiveModeControl', () => {
  it('정책 3종을 라디오로 그리고 현재 정책만 선택한다', () => {
    const html = renderControl();
    for (const text of ['절약형 Diff', '자동 하이브리드', '항상 라이브']) expect(html).toContain(text);
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(3);
    expect(radios.filter((item) => item.includes('checked=""'))).toEqual([expect.stringContaining('value="auto-hybrid"')]);
  });

  it('정책을 바꾸면 고른 정책을 알린다', () => {
    const onChangePolicy = vi.fn();
    const radio = findAll(SkydiveModeControl(control({ onChangePolicy })), 'input').find((item) => item.props.value === 'always-live')!;
    (radio.props.onChange as () => void)();
    expect(onChangePolicy.mock.calls).toEqual([['always-live']]);
  });

  it('라이브 컨펌 배너는 awaiting-initial-confirm에서만 보이고 요청 이유를 함께 보인다', () => {
    const html = renderControl({ mode: 'awaiting-initial-confirm', pendingReason: '움직이는 화면 확인 필요' });
    for (const text of ['라이브 모드를 시작할까요?', '한 번만 확인', 'E-STOP', '움직이는 화면 확인 필요']) expect(html).toContain(text);
    for (const mode of ['active-fast-diff', 'active-live', 'stopped'] as const) {
      expect(renderControl({ mode, pendingReason: '이유' })).not.toContain('라이브 모드를 시작할까요?');
    }
  });

  it('컨펌 배너의 두 버튼은 각각 진행과 Diff 유지를 알린다', () => {
    const onConfirmLive = vi.fn();
    const onFallbackDiff = vi.fn();
    const tree = SkydiveModeControl(control({ mode: 'awaiting-initial-confirm', onConfirmLive, onFallbackDiff }));
    click(tree, '라이브 모드로 진행 (세션 1회 확인)');
    expect([onConfirmLive.mock.calls.length, onFallbackDiff.mock.calls.length]).toEqual([1, 0]);
    click(tree, '절약형 Diff로 유지');
    expect([onConfirmLive.mock.calls.length, onFallbackDiff.mock.calls.length]).toEqual([1, 1]);
  });

  it('사용자 개입 시에만 재개 배너를 보이고 누르면 재개를 알린다', () => {
    expect(renderControl()).not.toContain('AI 제어 다시 이어가기');
    const onResumeAfterOverride = vi.fn();
    click(SkydiveModeControl(control({ humanOverridden: true, onResumeAfterOverride })), 'AI 제어 다시 이어가기');
    expect(onResumeAfterOverride).toHaveBeenCalledTimes(1);
  });

  it('끝난 세션은 재개할 수 없고, disabled면 모든 조작을 끈다', () => {
    expect(buttonTag(renderControl({ mode: 'stopped', humanOverridden: true }), 'AI 제어 다시 이어가기')).toContain('disabled=""');
    const html = renderControl({ mode: 'awaiting-initial-confirm', humanOverridden: true, disabled: true });
    const controls = html.match(/<(?:button|input)[^>]*>/g) ?? [];
    expect(controls).toHaveLength(6);
    for (const item of controls) expect(item).toContain('disabled=""');
  });
});

const event = (over: Partial<ComputerUseOverlayEvent> = {}): ComputerUseOverlayEvent => ({
  id: 'e1', action: 'desktop_click', x: 120, y: 340, label: '왼쪽 클릭', ttlMs: 1500, at: 1000, ...over,
});

describe('REQ-2 ComputerUseOverlay', () => {
  it('동작 라벨·좌표·E-STOP 안내를 표시한다', () => {
    const html = renderToStaticMarkup(createElement(ComputerUseOverlay, { events: [event({ at: Date.now(), ttlMs: 60_000 })] }));
    for (const text of ['왼쪽 클릭', '위치 (120, 340)', 'E-STOP']) expect(html).toContain(text);
  });

  it('보여 줄 이벤트가 없으면 아무것도 그리지 않는다', () => {
    expect(renderToStaticMarkup(createElement(ComputerUseOverlay, { events: [] }))).toBe('');
    expect(renderToStaticMarkup(createElement(ComputerUseOverlay, { events: [event({ at: 0, ttlMs: 1 })] }))).toBe('');
  });

  it('만료된 이벤트를 빼고 최신 4건만 최신순으로 남긴다', () => {
    const events = ['a', 'b', 'c', 'd', 'e'].map((id) => event({ id }));
    expect(visibleOverlayEvents([event({ id: 'old', at: 0, ttlMs: 1500 }), ...events], 1500).map((item) => item.id)).toEqual(['e', 'd', 'c', 'b']);
  });

  it('좌표는 0을 유지하고 소수는 3자리로 줄이며 한 축이라도 없으면 표시하지 않는다', () => {
    expect(overlayPositionText({ x: 0, y: 0 })).toBe('위치 (0, 0)');
    expect(overlayPositionText({ x: 0.51239, y: 0.25 })).toBe('위치 (0.512, 0.25)');
    expect(overlayPositionText({ x: 10 })).toBeNull();
    expect(overlayPositionText({ x: Number.NaN, y: 1 })).toBeNull();
  });

  it('입력 라벨은 글자 수 표기만 그대로 보이고 원문이 섞이면 가린다', () => {
    expect(overlayEventLabel({ action: 'desktop_type', label: '텍스트 입력 (12자)' })).toBe('텍스트 입력 (12자)');
    expect(overlayEventLabel({ action: 'desktop_type', label: 'hunter2' })).toBe('텍스트 입력');
    expect(overlayEventLabel({ action: 'desktop_key', label: '키 입력 (Enter)' })).toBe('키 입력 (Enter)');
  });
});

describe('REQ-3 정적 검사', () => {
  const TSX = [
    'components/setup/SetupSessionView.tsx',
    'components/computer-use/SkydiveModeControl.tsx',
    'components/computer-use/ComputerUseOverlay.tsx',
  ];
  const CSS = ['styles/setup-session.css', 'styles/v21-skydive.css'];

  it('JSX 인라인 style과 main/ import가 0건이다', () => {
    for (const file of TSX) {
      const code = src(file).replace(/\/\*[\s\S]*?\*\//g, '');
      expect(code, file).not.toMatch(/\bstyle\s*=/);
      expect(code, file).not.toMatch(/from\s+['"][^'"]*\/main\//);
    }
  });

  it('CSS HEX가 0건이고 새 스타일이 쓰는 변수는 모두 tokens.css에 있다', () => {
    for (const file of CSS) {
      const css = src(file).replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css, file).not.toMatch(/#[\da-f]{3,8}\b/i);
    }
    const tokens = src('styles/tokens.css');
    for (const [, name] of src('styles/v21-skydive.css').matchAll(/var\((--[\w-]+)/g)) expect(tokens, name).toContain(`${name}:`);
  });

  it('새 컴포넌트가 쓰는 v21 클래스는 모두 v21-skydive.css에 있다', () => {
    const css = src('styles/v21-skydive.css');
    for (const file of TSX.slice(1)) {
      for (const [name] of src(file).matchAll(/v21-skydive-[\w-]*\w/g)) expect(css, name).toContain(`.${name}`);
    }
  });

  it('금지된 내부 별칭이 UI 코드와 스타일에 0건이다', () => {
    const banned = new RegExp(['grill', 'me'].join('\\s*'), 'i');
    for (const file of [...TSX, ...CSS]) expect(src(file), file).not.toMatch(banned);
  });
});
