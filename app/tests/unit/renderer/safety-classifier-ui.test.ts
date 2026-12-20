/**
 * TASK-276(C-02 3.2.0 · DEC-463 · Q-290:2): 2단계 AI 안전 분류기 설정 UI 토글.
 * ① logic/settings 기본값·순수 헬퍼·mergeSettings 보존
 * ② SettingsView `보안 · 승인 · MCP` 탭의 `safety-classifier-card` 렌더(기본 ON·OFF 배지·하드 치명 6종 안내)
 * ③ 다른 탭에서는 미렌더
 * ④ DEC-33 정적 가드(인라인 style 0건 · HEX 0건)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings } from '../../../contracts/ipc-channels';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import {
  DEFAULT_GLOBAL_SETTINGS,
  DEFAULT_SAFETY_CLASSIFIER_ENABLED,
  mergeSettings,
  resolveSafetyClassifierEnabled,
  type SettingsTabId,
} from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const HARD_FATAL_NOTICE =
  '하드 치명 6종(원격 git push·외부 업로드·대량 삭제·비밀 파일·OS 보안 설정·웹 오염 쓰기)은 분류기와 무관하게 항상 사용자 카드로 확인하며, 오프라인·오류 시에도 안전하게 사용자 카드로 넘어갑니다.';
const EASY_NOTICE =
  '1단계 0토큰 규칙에서 판정이 애매한 로컬 명령·도구를 보유 요금제의 가장 빠른 경량 AI가 맥락 판별해 불필요한 팝업을 줄입니다.';
const TOGGLE_LABEL = '모호한 로컬 명령을 경량 AI 안전 분류기가 자동 판별해 승인 (기본 ON)';

function renderSettings(initialTab: SettingsTabId, over: Partial<GlobalAppSettings> = {}): string {
  const global: GlobalData = {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...over },
    quota: DEMO_QUOTA,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: null,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global,
      projectId: 'demo',
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      initialTab,
    }),
  );
}

describe('TASK-276 REQ-1 — logic/settings 기본값 및 순수 헬퍼', () => {
  it('resolveSafetyClassifierEnabled: undefined/true → true, false → false', () => {
    expect(resolveSafetyClassifierEnabled(undefined)).toBe(true);
    expect(resolveSafetyClassifierEnabled()).toBe(true);
    expect(resolveSafetyClassifierEnabled(true)).toBe(true);
    expect(resolveSafetyClassifierEnabled(false)).toBe(false);
  });

  it('DEFAULT_SAFETY_CLASSIFIER_ENABLED === true, DEFAULT_GLOBAL_SETTINGS.safetyClassifierEnabled === true', () => {
    expect(DEFAULT_SAFETY_CLASSIFIER_ENABLED).toBe(true);
    expect(DEFAULT_GLOBAL_SETTINGS.safetyClassifierEnabled).toBe(true);
  });

  it('mergeSettings는 safetyClassifierEnabled 패치를 보존한다(생략 시 기존 값 유지)', () => {
    const off = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { safetyClassifierEnabled: false });
    expect(off.safetyClassifierEnabled).toBe(false);
    expect(off.theme).toBe(DEFAULT_GLOBAL_SETTINGS.theme);
    const on = mergeSettings(off, { safetyClassifierEnabled: true });
    expect(on.safetyClassifierEnabled).toBe(true);
    expect(mergeSettings(off, { officeAnimation: 'static' }).safetyClassifierEnabled).toBe(false);
  });
});

describe('TASK-276 REQ-2 — SettingsView 보안 탭 토글 카드', () => {
  it('security 탭: safety-classifier-card · 제목 · 기본 켜짐 배지 · 체크박스 checked · 안내 2줄', () => {
    const html = renderSettings('security');
    expect(html).toContain('data-testid="safety-classifier-card"');
    expect(html).toContain('2단계 AI 안전 분류기 (클로드 auto 방식)');
    expect(html).toContain('켜짐 · 기본값');
    expect(html).toContain(TOGGLE_LABEL);
    expect(html).toContain(EASY_NOTICE);
    expect(html).toContain(HARD_FATAL_NOTICE);
    const box = /<input[^>]*aria-label="2단계 AI 안전 분류기 활성화"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box).toContain('type="checkbox"');
    expect(box).toContain('checked');
  });

  it('safetyClassifierEnabled 생략(undefined) 시에도 기본 ON으로 렌더된다', () => {
    const settings = { ...DEFAULT_GLOBAL_SETTINGS };
    delete (settings as { safetyClassifierEnabled?: boolean }).safetyClassifierEnabled;
    const global: GlobalData = {
      settings,
      quota: DEMO_QUOTA,
      probedAt: null,
      probing: false,
      error: null,
      bgStatusMap: {},
      refreshBgStatus: noop,
      updateSettings: () => Promise.resolve(null),
      setAwayMode: () => Promise.resolve(null),
      shutdownProgress: null,
      startShutdown: () => Promise.resolve(false),
      cancelShutdown: () => Promise.resolve(false),
      probe: () => Promise.resolve(true),
    };
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global,
        projectId: 'demo',
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
        initialTab: 'security',
      }),
    );
    expect(html).toContain('켜짐 · 기본값');
    const box = /<input[^>]*aria-label="2단계 AI 안전 분류기 활성화"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box).toContain('checked');
  });

  it('safetyClassifierEnabled: false → 꺼짐 배지 및 unchecked 상태', () => {
    const html = renderSettings('security', { safetyClassifierEnabled: false });
    expect(html).toContain('data-testid="safety-classifier-card"');
    expect(html).toContain('>꺼짐</span>');
    expect(html).not.toContain('켜짐 · 기본값');
    const box = /<input[^>]*aria-label="2단계 AI 안전 분류기 활성화"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box).toContain('type="checkbox"');
    expect(box).not.toContain('checked');
  });

  it('기본 편집 권한 모드 카드 바로 아래(뒤)에 배치되고 저장식은 save({ safetyClassifierEnabled: e.target.checked }, ...)다', () => {
    const html = renderSettings('security');
    const permIdx = html.indexOf('기본 편집 권한 모드');
    const cardIdx = html.indexOf('data-testid="safety-classifier-card"');
    expect(permIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeGreaterThan(permIdx);
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain('save({ safetyClassifierEnabled: e.target.checked }');
    expect(view).not.toMatch(/ipc\.invoke\('settings:global-update'/);
  });

  it('다른 탭(quota · system · dispatch · away · display)에서는 해당 카드가 렌더되지 않는다', () => {
    for (const tab of ['quota', 'system', 'dispatch', 'away', 'display'] as const) {
      const html = renderSettings(tab);
      expect(html, tab).not.toContain('safety-classifier-card');
      expect(html, tab).not.toContain('2단계 AI 안전 분류기');
    }
  });
});

describe('TASK-276 REQ-3 — DEC-33 정적 가드', () => {
  it('SettingsView.tsx·logic/settings.ts에 인라인 style= 0건, HEX 리터럴 0건', () => {
    for (const file of ['components/views/SettingsView.tsx', 'logic/settings.ts']) {
      const text = src(file);
      expect(text, file).not.toMatch(/\sstyle=\{/);
      expect(text, file).not.toMatch(HEX);
    }
  });
});
