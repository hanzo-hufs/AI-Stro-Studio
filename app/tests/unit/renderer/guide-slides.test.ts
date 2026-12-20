/**
 * 가이드 슬라이드 WebP 자산 · 콜아웃 핀 · 트랙 매핑 무결성.
 */
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGuideSections, getGuideTrack } from '../../../src/renderer/logic/guide-docs';
import {
  GUIDE_SLIDES,
  clampSlideIndex,
  formatCircledPinNumber,
  getAllSlidesForTrack,
  getSlidesForGuideSection,
  stepSlideIndex,
  type GuideSlide,
} from '../../../src/renderer/logic/guide-slides';

const slidesDir = resolve(__dirname, '../../../src/renderer/assets/guide-slides');
const catalogSrc = readFileSync(resolve(__dirname, '../../../src/renderer/logic/guide-slides.ts'), 'utf8');
const RIFF = Buffer.from('RIFF');
const WEBP = Buffer.from('WEBP');
const MIN_BYTES = 4 * 1024;
const MAX_BYTES = 400 * 1024;
const FORBIDDEN = /C:\\Users|OneDrive|DEC-|TASK-|Q-/;

function catalogText(slides: readonly GuideSlide[]): string {
  return slides
    .flatMap((slide) => [
      slide.id,
      slide.title,
      slide.caption,
      ...slide.pins.flatMap((pin) => [pin.label, pin.detail]),
    ])
    .join('\n');
}

describe('가이드 슬라이드 WebP 자산', () => {
  it('카탈로그의 모든 슬라이드 파일이 존재하고 RIFF/WEBP 매직과 크기 범위를 지킨다', () => {
    expect(GUIDE_SLIDES.length).toBe(14);
    for (const slide of GUIDE_SLIDES) {
      const file = resolve(slidesDir, `${slide.id}.webp`);
      const st = statSync(file);
      expect(st.size, slide.id).toBeGreaterThan(MIN_BYTES);
      expect(st.size, slide.id).toBeLessThanOrEqual(MAX_BYTES);
      const buf = readFileSync(file);
      expect(buf.subarray(0, 4).equals(RIFF), `${slide.id} RIFF`).toBe(true);
      expect(buf.subarray(8, 12).equals(WEBP), `${slide.id} WEBP`).toBe(true);
      expect(slide.imageUrl, slide.id).toBeTruthy();
    }
  });
});

describe('콜아웃 핀 · 카탈로그 문자열', () => {
  it('핀 좌표는 2~98, 번호는 1..N 순차이며 개인 경로·내부 추적 ID가 없다', () => {
    expect(FORBIDDEN.test(catalogSrc)).toBe(false);
    expect(FORBIDDEN.test(catalogText(GUIDE_SLIDES))).toBe(false);
    for (const slide of GUIDE_SLIDES) {
      expect(slide.pins.length, slide.id).toBeGreaterThan(0);
      slide.pins.forEach((item, index) => {
        expect(item.num, `${slide.id}#${index}`).toBe(index + 1);
        expect(item.xPct, `${slide.id} x`).toBeGreaterThanOrEqual(2);
        expect(item.xPct, `${slide.id} x`).toBeLessThanOrEqual(98);
        expect(item.yPct, `${slide.id} y`).toBeGreaterThanOrEqual(2);
        expect(item.yPct, `${slide.id} y`).toBeLessThanOrEqual(98);
        expect(item.label.trim().length, `${slide.id} label`).toBeGreaterThan(0);
        expect(item.detail.trim().length, `${slide.id} detail`).toBeGreaterThan(0);
      });
    }
  });
});

describe('트랙·챕터 조회', () => {
  it('how-to-use 챕터와 트랙 전체 목록이 비어 있지 않고 중복 없이 유지된다', () => {
    const chapterIds = ['chapter-1', 'chapter-2', 'chapter-3', 'chapter-4', 'chapter-5', 'chapter-6', 'chapter-7'];
    const sections = parseGuideSections(getGuideTrack('how-to-use').source);
    expect(sections.map((s) => s.id)).toEqual(chapterIds);
    for (const id of chapterIds) {
      const slides = getSlidesForGuideSection('how-to-use', id);
      expect(slides.length, id).toBeGreaterThanOrEqual(2);
      expect(slides.length, id).toBeLessThanOrEqual(4);
    }
    const first = getSlidesForGuideSection('how-to-use', 'chapter-1');
    expect(first.map((s) => s.id)).toEqual(['07-settings-permissions', '10-sidebar-quota']);
    const build = getSlidesForGuideSection('how-to-use', 'chapter-4');
    expect(build.some((s) => s.id === '11-office-atelier')).toBe(true);
    expect(build.some((s) => s.id === '13-body-progress-model')).toBe(true);
    expect(getSlidesForGuideSection('how-to-use', 'missing-section')).toEqual([]);
    const all = getAllSlidesForTrack('how-to-use');
    expect(all.length).toBe(GUIDE_SLIDES.length);
    expect(all.length).toBe(14);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    expect(GUIDE_SLIDES.every((slide) => all.some((s) => s.id === slide.id))).toBe(true);
    expect(all[0]?.id).toBe('07-settings-permissions');
  });

  it('product-manual 주요 챕터와 트랙 전체 목록이 정상 동작한다', () => {
    const ids = parseGuideSections(getGuideTrack('product-manual').source).map((s) => s.id);
    expect(ids).toContain('pn');
    expect(ids).toContain('m-01');
    expect(ids).toContain('m-14');
    expect(getSlidesForGuideSection('product-manual', 'm-03').some((s) => s.id === '01-office-overview')).toBe(true);
    expect(getSlidesForGuideSection('product-manual', 'm-08').some((s) => s.id === '04-approval-center')).toBe(true);
    expect(getSlidesForGuideSection('product-manual', 'm-12').length).toBeGreaterThanOrEqual(1);
    const all = getAllSlidesForTrack('product-manual');
    expect(all.length).toBeGreaterThanOrEqual(8);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const slide of all) expect(GUIDE_SLIDES.some((s) => s.id === slide.id)).toBe(true);
  });
});

describe('슬라이드 탐색 · 번호 표시 보조 함수', () => {
  it('formatCircledPinNumber: 1~20은 원문자, 범위 밖은 숫자 문자열을 반환한다', () => {
    expect(formatCircledPinNumber(1)).toBe('①');
    expect(formatCircledPinNumber(5)).toBe('⑤');
    expect(formatCircledPinNumber(20)).toBe('⑳');
    expect(formatCircledPinNumber(21)).toBe('21');
    expect(formatCircledPinNumber(0)).toBe('0');
  });

  it('stepSlideIndex: 좌우 순환과 빈 목록(0) 처리를 정확히 수행한다', () => {
    expect(stepSlideIndex(0, -1, 3)).toBe(2);
    expect(stepSlideIndex(2, 1, 3)).toBe(0);
    expect(stepSlideIndex(1, 1, 3)).toBe(2);
    expect(stepSlideIndex(0, 1, 0)).toBe(0);
    expect(stepSlideIndex(0, 1, -2)).toBe(0);
  });

  it('clampSlideIndex: 인덱스 범위를 0..count-1로 고정한다', () => {
    expect(clampSlideIndex(-1, 3)).toBe(0);
    expect(clampSlideIndex(1, 3)).toBe(1);
    expect(clampSlideIndex(5, 3)).toBe(2);
    expect(clampSlideIndex(2, 0)).toBe(0);
  });
});
