/**
 * TASK-212(DEC-308 · Q-219:1): 접힌 사이드바 40px 스트립 E-STOP 오발동 방지 — 두 번 누르기 판정.
 * - 첫 클릭 대기 · 2초 안 재클릭 실행 · 2초 초과 시 재대기 · 정지 해제는 즉시 · 펼침 시 초기화.
 * - 접근성(문구 + aria-live + 키보드 동작) · 타이머 정리 · HEX/style= 0건.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { DEMO_PROJECTS } from '../../../src/renderer/data/demo';
import {
  ESTOP_ARMED_MESSAGE,
  ESTOP_ARM_WINDOW_MS,
  decideEstopPress,
  isEstopArmed,
  shouldResetEstopGuard,
} from '../../../src/renderer/logic/estop-guard';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

describe('TASK-212 REQ-1·REQ-4 두 번 누르기 판정 순수 함수', () => {
  it('상수·문구: 대기 2초, 안내 문구', () => {
    expect(ESTOP_ARM_WINDOW_MS).toBe(2_000);
    expect(ESTOP_ARMED_MESSAGE).toBe('한 번 더 누르면 긴급 정지');
  });

  it('첫 클릭(정지 꺼짐·대기 아님): 정지를 실행하지 않고 대기 상태로 바꾼다', () => {
    const d = decideEstopPress({ estop: false, armedUntil: null, now: 1_000 });
    expect(d).toEqual({ action: 'arm', armedUntil: 3_000, message: '한 번 더 누르면 긴급 정지' });
  });

  it('2초 안 재클릭: 즉시 정지(trigger)를 실행하고 대기를 끝낸다', () => {
    expect(decideEstopPress({ estop: false, armedUntil: 3_000, now: 1_001 }).action).toBe('trigger');
    expect(decideEstopPress({ estop: false, armedUntil: 3_000, now: 2_999 })).toEqual({ action: 'trigger', armedUntil: null, message: null });
  });

  it('경계: 2초가 지나면(now >= armedUntil) 대기가 풀려 다시 첫 클릭처럼 대기 상태가 된다', () => {
    // 2초 정확히 도달은 이미 만료로 본다.
    expect(isEstopArmed(3_000, 3_000)).toBe(false);
    expect(isEstopArmed(3_000, 2_999)).toBe(true);
    const again = decideEstopPress({ estop: false, armedUntil: 3_000, now: 3_000 });
    expect(again.action).toBe('arm');
    expect(again.armedUntil).toBe(5_000);
    expect(decideEstopPress({ estop: false, armedUntil: 3_000, now: 5_500 }).action).toBe('arm');
  });

  it('정지가 이미 켜진 상태(estop === true)의 해제 클릭은 확인 없이 즉시 release', () => {
    expect(decideEstopPress({ estop: true, armedUntil: null, now: 1_000 })).toEqual({ action: 'release', armedUntil: null, message: null });
    // 설령 대기 표시가 남아 있어도 해제는 즉시다.
    expect(decideEstopPress({ estop: true, armedUntil: 9_999, now: 1_000 })).toEqual({ action: 'release', armedUntil: null, message: null });
  });

  it('펼침·정지 켜짐 시 대기 초기화 판정', () => {
    expect(shouldResetEstopGuard(true, false)).toBe(false);
    expect(shouldResetEstopGuard(false, false)).toBe(true); // 펼쳐짐
    expect(shouldResetEstopGuard(true, true)).toBe(true); // 정지 켜짐
    expect(shouldResetEstopGuard(false, true)).toBe(true);
  });

  it('안전 폴백: 손상된 시각·창 값에도 안전하게 동작한다', () => {
    expect(decideEstopPress({ estop: false, armedUntil: Number.NaN, now: 1_000 }).action).toBe('arm');
    expect(decideEstopPress({ estop: false, armedUntil: null, now: 1_000, windowMs: Number.NaN }).armedUntil).toBe(3_000);
    expect(decideEstopPress({ estop: false, armedUntil: null, now: 1_000, windowMs: 500 }).armedUntil).toBe(1_500);
    expect(isEstopArmed(Number.NaN, 1_000)).toBe(false);
    expect(isEstopArmed(null, 1_000)).toBe(false);
    expect(isEstopArmed(3_000, Number.NaN)).toBe(false);
  });
});

describe('TASK-212 REQ-1·REQ-3 OrgSidebar 접힌 스트립 배선·접근성', () => {
  const project = DEMO_PROJECTS[0]!;
  const renderStrip = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(OrgSidebar, {
    project, sessions: [], states: {}, quota: null, activeKey: null, view: 'session', pendingCount: 0, previewCount: 0, estop: false, dryRun: true,
    onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop, collapsed: true, ...over,
  }));

  it('접힌 스트립 E-STOP: 초기(대기 아님)에는 긴급 정지 라벨·대기 클래스 없음, 정지 상태면 on 클래스', () => {
    const idle = renderStrip();
    expect(idle).toContain('org-strip-estop');
    expect(idle).toContain('aria-label="긴급 정지"');
    expect(idle).not.toContain('is-armed');
    expect(idle).not.toContain('한 번 더 누르면 긴급 정지');
    const on = renderStrip({ estop: true });
    expect(on).toContain('org-strip-estop on');
    expect(on).toContain('aria-label="긴급 정지 해제"');
  });

  it('소스: 스트립 클릭은 decideEstopPress를 쓰고 즉시 props.onEstop(!estop)를 호출하지 않는다', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    const stripStart = sidebar.indexOf('if (collapsed) {');
    expect(stripStart).toBeGreaterThan(-1);
    const expandedStart = sidebar.indexOf('<aside className="org-sidebar" aria-label="조직도 · 세션">');
    expect(expandedStart).toBeGreaterThan(stripStart);
    const strip = sidebar.slice(stripStart, expandedStart);
    expect(strip).toContain('onClick={onStripEstopClick}');
    expect(strip).not.toContain('onClick={() => props.onEstop(!estop)}');
    expect(sidebar).toContain('decideEstopPress({ estop, armedUntil: estopArmedUntil, now })');
    expect(sidebar).toContain("props.onEstop(decision.action === 'trigger')");
    // 펼친 사이드바 버튼은 그대로 즉시 동작한다(REQ-2).
    const expanded = sidebar.slice(expandedStart);
    expect(expanded).toContain('onClick={() => props.onEstop(!estop)}');
    expect(sidebar).toContain('estop-full');
  });

  it('대기 표시: 색 클래스(is-armed) + 문구 + role="status" aria-live(색에만 의존하지 않음)', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    expect(sidebar).toContain('is-armed');
    expect(sidebar).toContain('className="org-strip-estop-hint" role="status" aria-live="assertive"');
    expect(sidebar).toContain('{estopArmed && (');
    // 버튼 native <button type="button"> onClick — Enter/Space도 같은 클릭으로 동작한다.
    expect(sidebar).toContain('ref={estopBtnRef}');
    expect(sidebar).toContain('type="button"');
    expect(sidebar).toContain('onClick={onStripEstopClick}');
    // 해제(estop===true)는 즉시, 첫 클릭은 대기 문구를 aria-label에도 반영.
    expect(sidebar).toContain('estopArmed ? ESTOP_ARMED_MESSAGE : \'긴급 정지\'');
  });

  it('타이머 정리·해제 조건: 2초 만료 타이머, 컴포넌트 해제 시 clearTimeout, 바깥 클릭·펼침 시 해제', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    expect(sidebar).toContain('estopTimerRef.current = setTimeout(() => {');
    expect(sidebar).toContain('useEffect(() => () => clearEstopTimer(), []);');
    expect(sidebar).toContain('shouldResetEstopGuard(collapsed, estop)');
    expect(sidebar).toContain("document.addEventListener('pointerdown', onPointerDown, true)");
    expect(sidebar).toContain('estopBtnRef.current?.contains(target)');
    expect(sidebar).toContain('clearTimeout(estopTimerRef.current)');
  });

  it('DEC-33: 대기 상태 CSS는 HEX 0건, OrgSidebar.tsx에 인라인 style= 0건', () => {
    const css = src('styles/layout.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.org-strip-btn.org-strip-estop.is-armed');
    expect(css).toContain('.org-strip-estop-hint');
    expect(src('components/shell/OrgSidebar.tsx')).not.toMatch(/\sstyle=\{/);
    expect(src('logic/estop-guard.ts')).not.toMatch(/\sstyle=\{/);
  });
});
