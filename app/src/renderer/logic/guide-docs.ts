/**
 * TASK-262(DEC-444): 인앱 사용 가이드 2트랙 오프라인 번들 · 챕터 파서 · 키워드 검색.
 * 정본(docs/guides/v1.5/GUIDE_0{1,2}_*.md)의 사본을 Vite `?raw`로 번들해 100% 오프라인으로 동작한다.
 * 순수 함수만 둔다(UI·IPC 의존 0).
 */

import howToUseMarkdown from '../content/guide-how-to-use.md?raw';
import productManualMarkdown from '../content/guide-product-manual.md?raw';

export type GuideTrackId = 'how-to-use' | 'product-manual';

export interface GuideSection {
  /** 앵커·활성 강조용 고유 ID (`[PN]` → `pn`, `[M-01]` → `m-01`, 그 외 `chapter-N`). */
  readonly id: string;
  /** `## ` 제목 원문. */
  readonly title: string;
  /** 제목 아래 본문(빈 줄 제외 앞뒤 공백 정리). */
  readonly body: string;
}

export interface GuideTrack {
  readonly id: GuideTrackId;
  readonly icon: string;
  readonly label: string;
  readonly description: string;
  /** 번들된 마크다운 원문. */
  readonly source: string;
}

export const GUIDE_TRACKS: readonly GuideTrack[] = [
  {
    id: 'how-to-use',
    icon: '🚀',
    label: '시작 & 활용 가이드',
    description: '처음 쓰는 분을 위한 3분 시작 · 기본 조작 · 활용 팁',
    source: howToUseMarkdown,
  },
  {
    id: 'product-manual',
    icon: '📘',
    label: '제품 사용설명서',
    description: '패치노트 이력과 [M-01]~[M-14] 전수 UI · 내부 로직 레퍼런스',
    source: productManualMarkdown,
  },
];

const CHAPTER_HEADING = /^##\s+(.+?)\s*$/;
const FENCE_LINE = /^\s*(```|~~~)/;
const BRACKET_CODE = /^\[([A-Za-z0-9][A-Za-z0-9_-]*)\]/;

export function getGuideTrack(id: GuideTrackId): GuideTrack {
  return GUIDE_TRACKS.find((track) => track.id === id) ?? GUIDE_TRACKS[0]!;
}

function chapterIdOf(title: string, index: number): string {
  const bracketed = BRACKET_CODE.exec(title);
  if (bracketed) return bracketed[1]!.toLowerCase();
  return `chapter-${index + 1}`;
}

/**
 * 마크다운을 `## ` 레벨 챕터로 분리한다.
 * 코드 펜스(``` / ~~~) 안의 줄은 제목으로 취급하지 않는다.
 * 첫 `## ` 앞의 머리말(제목·도입부)은 챕터에 포함하지 않는다.
 */
export function parseGuideSections(markdown: string): GuideSection[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const sections: GuideSection[] = [];
  const usedIds = new Set<string>();
  let inFence = false;
  let current: { readonly title: string; readonly lines: string[] } | null = null;

  const flush = () => {
    if (current === null) return;
    const baseId = chapterIdOf(current.title, sections.length);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    sections.push({ id, title: current.title, body: current.lines.join('\n').trim() });
    current = null;
  };

  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      if (current !== null) current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const heading = CHAPTER_HEADING.exec(line);
      if (heading !== null) {
        flush();
        current = { title: heading[1]!.trim(), lines: [] };
        continue;
      }
    }
    if (current !== null) current.lines.push(line);
  }
  flush();
  return sections;
}

/** 제목·본문 대소문자 무시 부분 일치 필터. 빈 검색어면 전체 반환. */
export function filterGuideSections(sections: readonly GuideSection[], query: string): GuideSection[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...sections];
  return sections.filter(
    (section) => section.title.toLowerCase().includes(needle) || section.body.toLowerCase().includes(needle),
  );
}

/** 챕터 하나를 `MarkdownView`에 넘길 마크다운으로 되돌린다. */
export function sectionToMarkdown(section: GuideSection): string {
  return `## ${section.title}\n\n${section.body}`;
}

/** Scroll-Spy용 섹션 오프셋(스크롤 컨테이너 기준 `offsetTop`). */
export interface GuideSectionOffset {
  readonly id: string;
  readonly top: number;
}

/**
 * 우측 본문 스크롤 위치에서 현재 조회 중인 섹션 ID를 고른다(순수).
 * - 빈 목록 → `null`
 * - 맨 아래 근처(`scrollTop + clientHeight >= scrollHeight - 24` 이고 실제로 넘칠 때) → 마지막 섹션
 * - 그 외 → `scrollTop + (cursorOffset ?? 48)` 이하인 가장 마지막 섹션(없으면 첫 섹션)
 */
export function resolveActiveGuideSectionId(input: {
  readonly sections: readonly GuideSectionOffset[];
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly cursorOffset?: number;
}): string | null {
  if (input.sections.length === 0) return null;
  const last = input.sections[input.sections.length - 1]!;
  if (input.scrollTop + input.clientHeight >= input.scrollHeight - 24 && input.scrollHeight > input.clientHeight) {
    return last.id;
  }
  const cursor = input.scrollTop + (input.cursorOffset ?? 48);
  let current: string | null = null;
  for (const section of input.sections) {
    if (section.top <= cursor) current = section.id;
  }
  return current ?? input.sections[0]!.id;
}
