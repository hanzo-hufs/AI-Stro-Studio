/**
 * 레이아웃 무결성 점검(TASK-020 REQ-2 ④): 실제 창에서 좌표를 재어 사람이 "깨졌다"고 느끼는 경우를 찾는다.
 *  - h-scroll   : 문서나 영역에 의도하지 않은 가로 스크롤이 생김
 *  - clipped    : 버튼·입력·상태 알약이 overflow:hidden 부모에 잘려 일부가 보이지 않음
 *  - offscreen  : 조작 요소가 창 밖으로 나감(스크롤로도 닿지 않음)
 *  - overlap    : 나란히 놓여야 할 영역·요소가 서로 겹침
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { PageElement, PageRect, PageWindow } from './page-dom';

export interface LayoutIssue {
  readonly kind: 'h-scroll' | 'clipped' | 'offscreen' | 'overlap';
  readonly detail: string;
}

export async function auditLayout(page: Page): Promise<LayoutIssue[]> {
  return page.evaluate(() => {
    const issues: { kind: 'h-scroll' | 'clipped' | 'offscreen' | 'overlap'; detail: string }[] = [];
    const w = globalThis as unknown as PageWindow;
    const doc = w.document;
    const TOL = 1.5;
    const vw = w.innerWidth;
    const vh = w.innerHeight;

    const describe = (el: PageElement): string => {
      const cls = typeof el.className === 'string' && el.className.trim() !== '' ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const r = el.getBoundingClientRect();
      return `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls}> "${text}" [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}]`;
    };
    const isVisible = (el: PageElement): boolean => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      for (let node: PageElement | null = el; node; node = node.parentElement) {
        const cs = w.getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      }
      return true;
    };
    const scrolls = (value: string) => value === 'auto' || value === 'scroll';
    const clips = (value: string) => value === 'hidden' || value === 'clip';

    // 1) 가로 스크롤
    const root = doc.documentElement;
    if (root.scrollWidth > root.clientWidth + TOL) issues.push({ kind: 'h-scroll', detail: `문서 전체 가로 넘침 ${root.scrollWidth} > ${root.clientWidth}` });
    for (const el of doc.querySelectorAll('*')) {
      if (el.closest('.xterm, pre, .viewer-body, .sr-only')) continue;
      const cs = w.getComputedStyle(el);
      if (scrolls(cs.overflowX) && el.scrollWidth > el.clientWidth + TOL && isVisible(el)) {
        issues.push({ kind: 'h-scroll', detail: `${describe(el)} scrollWidth ${el.scrollWidth} > ${el.clientWidth}` });
      }
    }

    // 2) 조작 요소 · 상태 표시가 잘리거나 창 밖으로 나갔는지
    const mustBeWhole = doc.querySelectorAll('button, select, input, textarea, .pill, .model-pill, .gate-tag, .rec-badge, .alert-badge');
    for (const el of mustBeWhole) {
      if (el.closest('.sr-only, .xterm') || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      let reachableX = false;
      let reachableY = false;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = w.getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        if (scrolls(cs.overflowX)) reachableX = true;
        if (scrolls(cs.overflowY)) reachableY = true;
        if (!reachableX && clips(cs.overflowX) && (r.left < ar.left - TOL || r.right > ar.right + TOL)) {
          issues.push({ kind: 'clipped', detail: `${describe(el)} 가 ${describe(a)} 의 가로 범위(${Math.round(ar.left)}~${Math.round(ar.right)})에 잘림` });
          break;
        }
        if (!reachableY && clips(cs.overflowY) && (r.top < ar.top - TOL || r.bottom > ar.bottom + TOL)) {
          issues.push({ kind: 'clipped', detail: `${describe(el)} 가 ${describe(a)} 의 세로 범위(${Math.round(ar.top)}~${Math.round(ar.bottom)})에 잘림` });
          break;
        }
      }
      if ((!reachableX && (r.left < -TOL || r.right > vw + TOL)) || (!reachableY && (r.top < -TOL || r.bottom > vh + TOL))) {
        issues.push({ kind: 'offscreen', detail: `${describe(el)} 가 창(${vw}x${vh}) 밖` });
      }
    }

    // 3) 겹침
    const intersects = (a: PageRect, b: PageRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > TOL && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > TOL;
    const checkGroup = (elements: PageElement[], label: string) => {
      const shown = elements.filter(isVisible);
      for (let i = 0; i < shown.length; i += 1) {
        for (let j = i + 1; j < shown.length; j += 1) {
          const a = shown[i]!;
          const b = shown[j]!;
          if (a.contains(b) || b.contains(a)) continue;
          if (intersects(a.getBoundingClientRect(), b.getBoundingClientRect())) issues.push({ kind: 'overlap', detail: `${label}: ${describe(a)} ↔ ${describe(b)}` });
        }
      }
    };
    // 큰 영역끼리
    checkGroup([...doc.querySelectorAll('.proj-rail, .org-sidebar, .inset-canvas')], '지휘실 영역');
    checkGroup([...doc.querySelectorAll('.inset-canvas > *')], '무대/인스펙터');
    checkGroup([...doc.querySelectorAll('.stage-split > .session')], '분할 세션');
    // 한 줄에 놓인 형제 요소끼리(줄바꿈·겹침 없이 나란해야 하는 묶음)
    const rows = '.row, .row-between, .stage-topbar, .stage-id, .panel-head, .panel-foot, .composer-bar, .dock-actions, .ws-head, .seg, .tool-row, .toggle-row, .summary-item, .ins-head, .ins-row, .nav-item, .stepper, .decide, .quick-chips';
    for (const row of doc.querySelectorAll(rows)) {
      if (row.closest('.xterm') || !isVisible(row)) continue;
      checkGroup([...row.children], `형제 요소(${describe(row).slice(0, 60)})`);
    }
    return issues;
  });
}

/** 창(프레임 포함) 크기를 바꾸고 렌더러가 새 크기로 다시 그려질 때까지 기다린다. */
export async function resizeWindow(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setSize(size.width, size.height);
  }, { width, height });
  await page.waitForFunction((expected) => Math.abs((globalThis as unknown as PageWindow).outerWidth - expected) <= 2, width, { timeout: 10_000 });
  await page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    return new Promise((resolve) => w.requestAnimationFrame(() => w.requestAnimationFrame(() => resolve(null))));
  });
}

export function formatIssues(issues: readonly LayoutIssue[]): string[] {
  return issues.map((issue) => `[${issue.kind}] ${issue.detail}`);
}

/** 앱 창의 기본 크기와 허용 최소 크기(src/main/window-options.ts 와 같은 값). */
export const DEFAULT_WINDOW = { width: 1440, height: 900 } as const;
export const MIN_WINDOW = { width: 1024, height: 640 } as const;

/**
 * 지금 화면 상태를 기본 크기와 최소 창 크기 양쪽에서 점검한다.
 * 한 번 실행으로 모든 화면의 문제를 모아 볼 수 있게 soft 단언을 쓴다(실패해도 다음 단계로 계속 진행하고 끝에 함께 보고).
 */
export async function expectCleanLayout(app: ElectronApplication, page: Page, label: string, onMinSize?: () => Promise<void>): Promise<void> {
  expect.soft(formatIssues(await auditLayout(page)), `${label} · 기본 크기`).toEqual([]);
  await resizeWindow(app, page, MIN_WINDOW.width, MIN_WINDOW.height);
  expect.soft(formatIssues(await auditLayout(page)), `${label} · 최소 크기 ${MIN_WINDOW.width}x${MIN_WINDOW.height}`).toEqual([]);
  await onMinSize?.();
  await resizeWindow(app, page, DEFAULT_WINDOW.width, DEFAULT_WINDOW.height);
}
