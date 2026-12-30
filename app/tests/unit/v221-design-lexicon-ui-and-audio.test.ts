/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon)
 * - 9팩 아코디언 UI (`DesignLexiconPackPicker`) 렌더링 & 빠른 버튼 & 0팩 안내 검증
 * - 오디오/햅틱 안전 가드(`audioSynth.ts` — 모듈 로드 시 AudioContext 미생성, 지연 생성, suspend 정리) 검증
 * - DEC-33 인라인 `style=` 0건 정적 검증
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DesignLexiconPackPicker } from '../../src/renderer/components/design-lexicon/DesignLexiconPackPicker';
import UiCorePreviews from '../../src/renderer/components/design-lexicon/previews/packs/UiCorePreviews';
import {
  playLexiconAudioPreset,
  stopAllLexiconAudio,
} from '../../src/renderer/components/design-lexicon/previews/audioSynth';
import UI_CORE_PACK from '../../src/renderer/logic/design-lexicon/packs/ui-core';
import {
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  DESIGN_LEXICON_PACK_IDS,
} from '../../src/renderer/logic/settings';

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (/\.(tsx?|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Design Lexicon — 9팩 아코디언 UI · 오디오 안전 · DEC-33', () => {
  it('DesignLexiconPackPicker는 기본 3팩(12카테고리 · 172종)과 9팩(359종) 및 0팩 안내를 정확히 렌더링한다', () => {
    const htmlDefault = renderToStaticMarkup(
      createElement(DesignLexiconPackPicker, {
        open: true,
        selectedPacks: DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
        onChange: () => undefined,
      }),
    );
    expect(htmlDefault).toContain('활성 분야: 3 / 9팩 (12카테고리 · 172종)');
    expect(htmlDefault).toContain('기본 3팩');
    expect(htmlDefault).toContain('전체 선택');
    expect(htmlDefault).toContain('웹·앱 UI 핵심');
    expect(htmlDefault).toContain('인증·권한·결제 UX');

    const htmlAll = renderToStaticMarkup(
      createElement(DesignLexiconPackPicker, {
        open: true,
        selectedPacks: DESIGN_LEXICON_PACK_IDS,
        onChange: () => undefined,
      }),
    );
    expect(htmlAll).toContain('활성 분야: 9 / 9팩 (18카테고리 · 359종)');

    const htmlEmpty = renderToStaticMarkup(
      createElement(DesignLexiconPackPicker, {
        open: true,
        selectedPacks: [],
        onChange: () => undefined,
      }),
    );
    expect(htmlEmpty).toContain('선택된 분야 팩이 없어 자동 감지가 일시 중지됩니다.');
  });

  it('audioSynth는 AudioContext 미지원 환경에서 크래시 없이 false를 반환하고 stopAllLexiconAudio가 안전하다', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {};
      expect(playLexiconAudioPreset('click-pop')).toBe(false);
      expect(() => stopAllLexiconAudio()).not.toThrow();
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('audioSynth는 호출 시점에만 AudioContext를 지연 생성하고 stopAllLexiconAudio 시 suspend를 호출한다', () => {
    const stopSpy = vi.fn();
    const startSpy = vi.fn();
    const suspendSpy = vi.fn().mockResolvedValue(undefined);
    const resumeSpy = vi.fn().mockResolvedValue(undefined);
    const ctorSpy = vi.fn();

    class FakeAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      constructor() {
        ctorSpy();
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: startSpy,
          stop: stopSpy,
          onended: null as null | (() => void),
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
      resume = resumeSpy;
      suspend = suspendSpy;
    }

    const origWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = { AudioContext: FakeAudioContext };
      expect(ctorSpy).toHaveBeenCalledTimes(0);
      const played = playLexiconAudioPreset('click-pop');
      expect(played).toBe(true);
      expect(ctorSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalled();
      stopAllLexiconAudio();
      expect(suspendSpy).toHaveBeenCalled();
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('UiCorePreviews는 ui-core 112종 전체(신규 모션 20종 · 상태 표시 4종 포함)를 폴백·공백 0건으로 렌더링한다', () => {
    expect(UI_CORE_PACK.terms).toHaveLength(112);
    const addedMotionIds = [
      'ld-pull-refresh',
      'ld-typing-bubble',
      'ld-progress-bar',
      'ld-scroll-progress',
      'pop-snackbar',
      'int-check-draw',
      'int-shake',
      'int-like-pop',
      'int-double-tap',
      'int-bookmark',
      'int-star-rating',
      'int-num-roll',
      'int-wishlist',
      'int-notif-dot',
      'int-live-badge',
      'in-switch',
      'in-checkbox',
      'in-radio',
      'in-stepper',
      'nav-page-dots',
    ];
    for (const id of addedMotionIds) {
      expect(UI_CORE_PACK.terms.some((t) => t.previewId === id), `누락 ID: ${id}`).toBe(true);
    }

    for (const term of UI_CORE_PACK.terms) {
      const html = renderToStaticMarkup(
        createElement(UiCorePreviews, { previewId: term.previewId }),
      );
      expect(html.length, `공백 프리뷰: ${term.previewId}`).toBeGreaterThan(20);
      expect(html, `전용 프리뷰 누락(폴백): ${term.previewId}`).not.toContain('data-preview-fallback="true"');
      expect(html, `인라인 style 발견: ${term.previewId}`).not.toMatch(/\bstyle=/);
    }
  });

  it('DEC-33: design-lexicon 신규 컴포넌트와 CSS에 인라인 style= 및 하드코딩 HEX가 0건이다', () => {
    const dir = path.resolve(__dirname, '../../src/renderer/components/design-lexicon');
    const files = collectFiles(dir);
    expect(files.length).toBeGreaterThanOrEqual(16);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `인라인 style 발견: ${file}`).not.toMatch(/\bstyle\s*=\s*\{/);
      expect(content, `하드코딩 HEX 발견: ${file}`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    const cssPath = path.resolve(__dirname, '../../src/renderer/styles/v22-design-lexicon.css');
    const cssContent = readFileSync(cssPath, 'utf8');
    expect(cssContent, 'CSS 하드코딩 HEX 발견').not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
