/**
 * page.evaluate 콜백(렌더러 안에서 실행됨)이 쓰는 DOM의 최소 모양.
 * 테스트용 tsconfig(tsconfig.tools.json)에는 DOM lib가 없고, `/// <reference lib="dom" />` 를 넣으면
 * 같은 프로젝트로 함께 검사되는 main 소스의 타입과 충돌한다. 그래서 전역을 오염시키지 않는 모듈 범위 타입만 둔다.
 * 사용법(콜백 안에서): const w = globalThis as unknown as PageWindow;
 */

export interface PageRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface PageStyle {
  readonly display: string;
  readonly visibility: string;
  readonly overflow: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly overscrollBehavior: string;
  readonly userSelect: string;
  readonly backdropFilter: string;
  readonly fontFamily: string;
  readonly opacity: string;
  readonly backgroundColor: string;
  readonly color: string;
  readonly colorScheme: string;
}

export interface PageElement {
  readonly tagName: string;
  readonly id: string;
  /** HTML 요소는 문자열, SVG 요소는 객체다. */
  className: unknown;
  readonly textContent: string | null;
  readonly lang: string;
  readonly parentElement: PageElement | null;
  readonly children: Iterable<PageElement>;
  readonly childElementCount: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly scrollTop: number;
  readonly scrollLeft: number;
  getBoundingClientRect(): PageRect;
  closest(selector: string): PageElement | null;
  matches(selector: string): boolean;
  contains(other: PageElement): boolean;
  getAttribute(name: string): string | null;
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): Iterable<PageElement>;
  appendChild(child: PageElement): void;
  remove(): void;
}

export interface PageCspEvent {
  readonly violatedDirective: string;
  readonly blockedURI: string;
  readonly sourceFile: string | null;
  readonly lineNumber: number;
}

export interface PageDocument {
  readonly documentElement: PageElement;
  readonly body: PageElement;
  readonly activeElement: PageElement | null;
  readonly scrollingElement: PageElement | null;
  readonly fonts: Iterable<{ readonly family: string; readonly status: string }> & { load(font: string, text?: string): Promise<unknown> };
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): Iterable<PageElement>;
  getElementById(id: string): PageElement | null;
  createElement(tag: string): PageElement;
  elementFromPoint(x: number, y: number): PageElement | null;
  addEventListener(type: 'securitypolicyviolation', listener: (event: PageCspEvent) => void): void;
}

export interface PageWindow {
  readonly document: PageDocument;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly outerWidth: number;
  readonly scrollY: number;
  getComputedStyle(element: PageElement): PageStyle;
  getSelection(): { toString(): string; removeAllRanges(): void } | null;
  open(url: string): unknown;
  requestAnimationFrame(callback: () => void): number;
}
