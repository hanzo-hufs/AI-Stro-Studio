/**
 * TASK-714 (`DEC-677` Wave 1-D): WCAG 2.2 AA 명도 대비·반응형·타깃 · 커스텀 테마 안전화 ·
 * 여러 줄 USER-CHOICE · dispatch 슬러그 매칭 · setup-helper · error-text · i18n · 공식 가이드 2쌍 SHA-256 회귀 TDD.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INVALID_USER_CHOICE_FALLBACK,
  stripInternalBackendMarkers,
} from '../src/renderer/logic/backend-markers';
import {
  applyThemePack,
  DEFAULT_THEME_SENTINEL_ID,
  EMPTY_CUSTOM_THEME_STATE,
  resolveEffectiveTheme,
  setThemeStudioEnabled,
  STARTER_THEME_PRESETS,
  undoThemeChange,
  type CustomThemePack,
} from '../src/renderer/logic/custom-theme';
import {
  applyCustomThemePack,
  resetCustomThemeStoreForTest,
  setCustomThemeEnabled,
} from '../src/renderer/components/custom-theme/useCustomThemeRuntime';
import {
  computeColorContrastRatio,
} from '../src/renderer/components/custom-theme/ThemeStudioModal';
import { recommendDispatchModel } from '../src/renderer/logic/dispatch';
import { errorText, formatFriendlyError } from '../src/renderer/logic/error-text';
import { t, UI_STRINGS } from '../src/renderer/logic/i18n';
import {
  buildInitialHelperMessage,
  HELPER_SETTINGS_TABS,
  parseHelperActions,
  runBuiltinSetupHelper,
  summarizeSetupReadiness,
} from '../src/renderer/logic/setup-helper';
import { parseUserChoice } from '../src/renderer/logic/user-choice';

const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..');

function parseHexRgba(hex: string): readonly [number, number, number, number] {
  const s = hex.replace('#', '');
  const r = parseInt(s.slice(0, 2), 16);
  const g = parseInt(s.slice(2, 4), 16);
  const b = parseInt(s.slice(4, 6), 16);
  const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

function blendRgba(
  fg: readonly [number, number, number, number],
  bg: readonly [number, number, number, number],
): readonly [number, number, number] {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function parseCssVars(css: string, blockSelector: string): Record<string, string> {
  const idx = css.indexOf(blockSelector);
  if (idx < 0) return {};
  const open = css.indexOf('{', idx);
  const close = css.indexOf('}', open);
  const body = css.slice(open + 1, close);
  const out: Record<string, string> = {};
  for (const line of body.split('\n')) {
    const m = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i.exec(line);
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

function sha256(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function samplePack(overrides: Partial<CustomThemePack> = {}): CustomThemePack {
  return {
    ...STARTER_THEME_PRESETS[0]!,
    id: 'test-pack',
    name: '테스트 테마',
    scope: 'global',
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('REQ-1 WCAG 2.2 AA 명도 대비 · 경계 · 포커스 · 반응형 · 최소 타깃', () => {
  const tokensCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/tokens.css'), 'utf8');
  const layoutCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/layout.css'), 'utf8');
  const officeCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/office.css'), 'utf8');
  const chatExtrasCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/chat-extras.css'), 'utf8');
  const quotesCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/v18-quotes.css'), 'utf8');
  const mobileCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/v20-remote-mobile.css'), 'utf8');
  const tabletCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/v21-tablet.css'), 'utf8');
  const themeCss = readFileSync(resolve(APP_ROOT, 'src/renderer/styles/v260-custom-theme.css'), 'utf8');

  it('Nocturne · Paper 모든 상태 토큰이 불투명/알파 합성 표면에서 >= 4.5:1을 충족한다', () => {
    const noc = parseCssVars(tokensCss, '.theme-nocturne');
    const pap = parseCssVars(tokensCss, '.theme-paper');

    const nocSurfaces = ['--bg-shell', '--bg-sidebar', '--bg-stage', '--bg-card', '--bg-elevated'];
    for (const [fgKey, bgKey] of [
      ['--st-err', '--st-err-bg'],
      ['--sem-danger', '--sem-danger-bg'],
      ['--st-run', '--st-run-bg'],
      ['--st-done', '--st-done-bg'],
      ['--st-warn', '--st-warn-bg'],
    ] as const) {
      const fg = parseHexRgba(noc[fgKey]!);
      const tint = parseHexRgba(noc[bgKey]!);
      for (const surfKey of nocSurfaces) {
        const base = parseHexRgba(noc[surfKey]!);
        const blended = blendRgba(tint, base);
        expect(computeColorContrastRatio([fg[0], fg[1], fg[2]], [base[0], base[1], base[2]]), `Nocturne ${fgKey} on ${surfKey}`).toBeGreaterThanOrEqual(4.5);
        expect(computeColorContrastRatio([fg[0], fg[1], fg[2]], blended), `Nocturne ${fgKey} on ${surfKey}+${bgKey}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    const papSurfaces = ['--bg-stage', '--bg-card', '--bg-sidebar', '--bg-elevated', '--bg-shell'];
    for (const [fgKey, bgKey] of [
      ['--st-err', '--st-err-bg'],
      ['--sem-danger', '--sem-danger-bg'],
      ['--st-run', '--st-run-bg'],
      ['--st-done', '--st-done-bg'],
      ['--st-warn', '--st-warn-bg'],
    ] as const) {
      const fg = parseHexRgba(pap[fgKey]!);
      const tint = parseHexRgba(pap[bgKey]!);
      for (const surfKey of papSurfaces) {
        const base = parseHexRgba(pap[surfKey]!);
        const blended = blendRgba(tint, base);
        expect(computeColorContrastRatio([fg[0], fg[1], fg[2]], [base[0], base[1], base[2]]), `Paper ${fgKey} on ${surfKey}`).toBeGreaterThanOrEqual(4.5);
        expect(computeColorContrastRatio([fg[0], fg[1], fg[2]], blended), `Paper ${fgKey} on ${surfKey}+${bgKey}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('--line-control 경계 토큰이 양 테마 모든 표면에서 >= 3.0:1이고 Paper API 배지가 >= 9.0:1이다', () => {
    const noc = parseCssVars(tokensCss, '.theme-nocturne');
    const pap = parseCssVars(tokensCss, '.theme-paper');

    const nocCtrl = parseHexRgba(noc['--line-control']!);
    for (const surfKey of ['--bg-stage', '--bg-card', '--bg-elevated']) {
      const base = parseHexRgba(noc[surfKey]!);
      expect(computeColorContrastRatio([nocCtrl[0], nocCtrl[1], nocCtrl[2]], [base[0], base[1], base[2]])).toBeGreaterThanOrEqual(3.0);
    }

    const papCtrl = parseHexRgba(pap['--line-control']!);
    for (const surfKey of ['--bg-stage', '--bg-card', '--bg-elevated']) {
      const base = parseHexRgba(pap[surfKey]!);
      expect(computeColorContrastRatio([papCtrl[0], papCtrl[1], papCtrl[2]], [base[0], base[1], base[2]])).toBeGreaterThanOrEqual(3.0);
    }

    // Paper 고대비 초록 API 배지/배너 rgb(15, 72, 36) on rgb(236, 253, 245) >= 9.0:1
    expect(computeColorContrastRatio([15, 72, 36], [236, 253, 245])).toBeGreaterThanOrEqual(9.0);
    expect(layoutCss).toContain('.theme-paper .quota-popover-api-banner');
    expect(layoutCss).toContain('.theme-paper .balance-api-pill');
    expect(layoutCss).toContain('.theme-paper .quota-api-pill');
    expect(officeCss).toContain('.theme-paper .bot-badge.is-api-zombie');
  });

  it('포커스 링·:focus-within·<=1100px 서랍·@container·최소 타깃·긴급 복구 격리가 적용된다', () => {
    expect(layoutCss).not.toMatch(/\.quota-toggle-btn:focus-visible\s*\{[^}]*outline:\s*none/);
    expect(quotesCss).not.toMatch(/\.composer-quote-comment-input:focus\s*\{[^}]*outline:\s*none/);
    expect(officeCss).toMatch(/\.ctx-menu button:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    expect(layoutCss).toContain('.quota-popover-wrap:focus-within .quota-popover');

    // <=1100px에서 .inspector { display: none } 제거 및 오버레이 서랍 전환
    const media1100 = layoutCss.slice(layoutCss.indexOf('@media (max-width: 1100px)'));
    const media1100Block = media1100.slice(0, media1100.indexOf('/* TASK-160'));
    expect(media1100Block).not.toMatch(/\.inspector\s*,?\s*[\r\n]*[^}]*display:\s*none/);
    expect(media1100Block).toContain('.inspector:not(.is-collapsed)');
    expect(media1100Block).toContain('position: absolute');

    // @container 쿼리 (.settings-layout · .guide-layout)
    expect(layoutCss).toContain('@container settings-pane');
    expect(layoutCss).toContain('@container guide-pane');

    // 미니맵 비활성 도트 --text-muted + 데스크톱 24px 히트 영역
    expect(chatExtrasCss).toMatch(/\.chat-turn-minimap-dot\s*\{[^}]*background:\s*var\(--text-muted\)/);
    expect(chatExtrasCss).toContain('min-width: 24px');
    expect(officeCss).toMatch(/\.chip-x\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.nav-add\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.quota-refresh\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.ws-collapse-btn\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.insp-collapse-btn\s*\{[^}]*min-width:\s*24px/);
    expect(layoutCss).toMatch(/\.heat-cell::after\s*\{[^}]*min-width:\s*24px/);

    // 모바일·태블릿 44px 터치 타깃 보정
    expect(mobileCss).toMatch(/\.mobile-queue-btn\s*\{[^}]*min-height:\s*44px/);
    expect(mobileCss).toMatch(/\.mobile-preview-filter-chip\s*\{[^}]*min-height:\s*44px/);
    expect(tabletCss).toMatch(/\.tablet-shell \.tablet-sidebar \.tablet-nav-item\s*\{[^}]*min-height:\s*44px/);
    expect(tabletCss).toMatch(/\.tablet-shell \.tablet-strip-btn\s*\{[^}]*min-height:\s*44px/);

    // #aistro-theme-emergency-reset 커스텀 CSS 변수 격리 고정 고대비
    const resetBlockStart = themeCss.indexOf('#aistro-theme-emergency-reset {');
    const resetBlock = themeCss.slice(resetBlockStart, themeCss.indexOf('}', resetBlockStart));
    expect(resetBlock).not.toContain('var(--');
    expect(resetBlock).toContain('rgb(');
  });
});

describe('REQ-2 커스텀 테마 안전화 · 여러 줄 USER-CHOICE · 로직 정합', () => {
  it('첫 커스텀 테마 적용 시에도 기본 테마 센티넬을 Undo 이력에 쌓아 1클릭 복구할 수 있다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'first-global', scope: 'global' }), 'full-access');
    expect(state.globalTheme?.id).toBe('first-global');
    expect(state.history).toHaveLength(1);
    expect(state.history[0]?.id).toBe(DEFAULT_THEME_SENTINEL_ID);

    const undone = undoThemeChange(state, 'global');
    expect(undone.globalTheme).toBeNull();
    expect(undone.history).toEqual([]);
  });

  it('권한이 full-access 미만이면 resolveEffectiveTheme가 기존 globalTheme을 적용하지 않고 프로젝트 테마만 반환한다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'g1', scope: 'global' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p1', scope: 'project', projectId: 'proj-A' }), 'ask');

    expect(resolveEffectiveTheme(state, 'proj-B', 'full-access')?.id).toBe('g1');
    expect(resolveEffectiveTheme(state, 'proj-B', 'ask')).toBeNull();
    expect(resolveEffectiveTheme(state, 'proj-B', 'proactive')).toBeNull();
    expect(resolveEffectiveTheme(state, 'proj-B', 'plan')).toBeNull();
    expect(resolveEffectiveTheme(state, 'proj-A', 'ask')?.id).toBe('p1');
  });

  it('useCustomThemeRuntime은 localStorage 저장 실패 시 오류를 삼키지 않고 { ok: false, error }를 반환한다', () => {
    const failingStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError: storage is full');
      },
      removeItem: () => undefined,
    };
    vi.stubGlobal('localStorage', failingStorage);
    vi.stubGlobal('window', { localStorage: failingStorage });
    resetCustomThemeStoreForTest({ state: { ...EMPTY_CUSTOM_THEME_STATE, enabled: true } });

    const res1 = setCustomThemeEnabled(true);
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error).toContain('저장 공간');

    const res2 = applyCustomThemePack(samplePack({ id: 'big', scope: 'global' }), 'full-access');
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error).toContain('저장 공간');
  });

  it('여러 줄 USER-CHOICE JSON 마커를 1개 카드로 파싱하고, 깨진 USER-CHOICE는 안내 문구로 대체한다', () => {
    const multiline = [
      '방향을 골라 주세요.',
      '<!-- USER-CHOICE:',
      '{',
      '  "title": "Q-454: 배포 방식 선택",',
      '  "summary": "권장안은 1안입니다.",',
      '  "options": [',
      '    { "id": "1", "label": "1안 (권장)", "value": "Q-454: 1안" },',
      '    { "id": "2", "label": "2안", "value": "Q-454: 2안" }',
      '  ]',
      '}',
      '-->',
      '선택 후 바로 진행합니다.',
    ].join('\n');

    const parsed = parseUserChoice(multiline);
    expect(parsed).not.toBeNull();
    expect(parsed!.choice.title).toBe('Q-454: 배포 방식 선택');
    expect(parsed!.choice.options).toHaveLength(2);
    expect(parsed!.markdown).toBe('방향을 골라 주세요.\n선택 후 바로 진행합니다.');

    // 코드펜스 안의 여러 줄 예시는 무시
    const fenced = ['```md', multiline, '```'].join('\n');
    expect(parseUserChoice(fenced)).toBeNull();

    // 깨진 USER-CHOICE 마커는 조용히 지우지 않고 짧은 안내 문구로 대체
    const broken = '안내 본문입니다.\n<!-- USER-CHOICE: {"title":"broken", -->\n후속 문장입니다.';
    const stripped = stripInternalBackendMarkers(broken);
    expect(stripped).toContain(INVALID_USER_CHOICE_FALLBACK);
    expect(stripped).toContain('안내 본문입니다.');
    expect(stripped).not.toContain('<!-- USER-CHOICE');
  });

  it('recommendDispatchModel이 CLI 슬러그와 UI 표시명을 정규화 비교해 올바른 모델을 고른다', () => {
    const claudeModels = ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'];
    expect(recommendDispatchModel('claude', claudeModels, 'claude-sonnet-5-6 + high', false)).toBe('Sonnet 5.6');
    expect(recommendDispatchModel('claude', claudeModels, 'claude-haiku-5-5 + medium', false)).toBe('Haiku 5.5');

    const codexModels = ['GPT-6.2 Astra', 'GPT-6.2 Sol', 'GPT-6.2 Mini'];
    expect(recommendDispatchModel('codex', codexModels, 'gpt-6-2-mini + low', false)).toBe('GPT-6.2 Mini');
    expect(recommendDispatchModel('codex', codexModels, 'openai-gpt-6.2-sol + high', false)).toBe('GPT-6.2 Sol');

    const geminiModels = ['Gemini Carbon', 'Gemini 4 Neon', 'Gemini Helium'];
    expect(recommendDispatchModel('agy', geminiModels, 'gemini-4-neon + high', false)).toBe('Gemini 4 Neon');
  });

  it('setup-helper는 remote-pc·labs 탭, API 키 단독 분리, PC↔PC/실험실 응답, DeepSeek/Grok 보안 입력 통일을 충족한다', () => {
    expect(HELPER_SETTINGS_TABS).toContain('remote-pc');
    expect(HELPER_SETTINGS_TABS).toContain('labs');
    expect(HELPER_SETTINGS_TABS).toHaveLength(12);

    const parsedTabs = parseHelperActions([
      '<!-- HELPER-ACTION: {"kind":"open-settings-tab","tab":"remote-pc","label":"다른 PC 연결"} -->',
      '<!-- HELPER-ACTION: {"kind":"open-settings-tab","tab":"labs","label":"실험실"} -->',
    ].join('\n'));
    expect(parsedTabs.actions).toHaveLength(2);

    // API 키 단독 보유는 실행 가능한 CLI 존재와 분리
    const apiOnly = summarizeSetupReadiness({ tools: [], apiKeysDetected: { claude: true, gemini: true } });
    expect(apiOnly.configuredApiKeyProviders).toEqual(['claude', 'gemini']);
    expect(apiOnly.hasExecutableCli).toBe(false);
    expect(apiOnly.hasApiKeyOnly).toBe(true);
    expect(apiOnly.hasAnyReadyAi).toBe(false);
    expect(apiOnly.recommendedAiCli).toBeNull();
    const initMsg = buildInitialHelperMessage({ tools: [], apiKeysDetected: { gemini: true } });
    expect(initMsg.text).toContain('API 키는 감지됐지만');

    // PC↔PC · 실험실 규칙 응답
    const pcResp = runBuiltinSetupHelper('노트북에서 집 메인 PC 연결 코드 어떻게 써?', null);
    expect(pcResp.actions).toContainEqual(expect.objectContaining({ kind: 'open-settings-tab', tab: 'remote-pc' }));
    const labsResp = runBuiltinSetupHelper('커스텀 테마랑 배경 이미지 어디서 켜?', null);
    expect(labsResp.actions).toContainEqual(expect.objectContaining({ kind: 'open-settings-tab', tab: 'labs' }));

    // DeepSeek / Grok 안내 보안 입력 카드 통일
    const dsResp = runBuiltinSetupHelper('deepseek 설정 알려줘', null);
    expect(dsResp.text).toContain('보안 입력 카드');
    expect(dsResp.text).not.toContain('DEEPSEEK_API_KEY');
    const grokResp = runBuiltinSetupHelper('grok 설정 알려줘', null);
    expect(grokResp.text).toContain('보안 입력 카드');
  });

  it('formatFriendlyError는 사용자 1줄 요약과 기술 원문을 분리하고 errorText 하위 호환을 유지한다', () => {
    const raw = new Error("Error invoking remote method 'session:create': Error: ENOENT: codex.cmd을(를) PATH에서 찾지 못했습니다.");
    expect(errorText(raw)).toBe('ENOENT: codex.cmd을(를) PATH에서 찾지 못했습니다.');
    const friendly = formatFriendlyError(raw);
    expect(friendly.summary).toContain('찾지 못했습니다');
    expect(friendly.detail).toContain('ENOENT');
    expect(friendly.hint).toBeTruthy();
  });

  it('i18n은 죽은 project-backup 키를 제거하고 ko/en 대칭 및 신규 번역 키를 유지한다', () => {
    const koKeys = Object.keys(UI_STRINGS.ko).sort();
    const enKeys = Object.keys(UI_STRINGS.en).sort();
    expect(koKeys).toEqual(enKeys);
    expect(koKeys).not.toContain('settings.tab.project-backup.label');
    expect(koKeys).not.toContain('settings.tab.project-backup.hint');
    expect(t('en', 'sidebar.group.head')).toBe('Command Room (Head)');
    expect(t('en', 'sidebar.settings')).toBe('Settings');
    expect(t('en', 'firstRun.title')).toBe('AI-Stro First-Run Setup');
    expect(t('en', 'helper.title')).toBe('Setup Assistant');
    expect(t('en', 'permission.custom.label')).toBe('Custom Permissions');
  });
});

describe('REQ-3 공식 가이드 2쌍 정합 동기화 & DEC-33 정적 가드', () => {
  it('공식 가이드 2쌍의 SHA-256이 100% 일치하고 전역 12탭·버튼명·349종이 정합한다', () => {
    const pair1A = resolve(REPO_ROOT, 'docs/guides/v1.5/GUIDE_01_HOW_TO_USE.md');
    const pair1B = resolve(APP_ROOT, 'src/renderer/content/guide-how-to-use.md');
    const pair2A = resolve(REPO_ROOT, 'docs/guides/v1.5/GUIDE_02_PRODUCT_MANUAL.md');
    const pair2B = resolve(APP_ROOT, 'src/renderer/content/guide-product-manual.md');

    expect(sha256(pair1A)).toBe(sha256(pair1B));
    expect(sha256(pair2A)).toBe(sha256(pair2B));

    const g1 = readFileSync(pair1A, 'utf8');
    const g2 = readFileSync(pair2A, 'utf8');
    expect(g1).toContain('[PC 연결 코드 복사 (노트북용)]');
    expect(g1).toContain('349종');
    expect(g2).toContain('- `[M-13]` 설정(`SettingsView` 전역 12탭 · 프로젝트 5탭)');
    expect(g2).toContain('## [M-13] 설정(`SettingsView` 전역 12탭 · 프로젝트 5탭)');
    expect(g2).toContain('전역 설정 12번째 탭 **`설정 > 사용 가이드`**');
    expect(g2).toContain('[PC 연결 코드 복사 (노트북용)]');
    expect(g2).toContain('총 349종');
  });

  it('수정된 컴포넌트 CSS·TSX는 DEC-33(인라인 style= 0건 · HEX 0건)을 준수한다', () => {
    const cssFiles = [
      'src/renderer/styles/base.css',
      'src/renderer/styles/layout.css',
      'src/renderer/styles/office.css',
      'src/renderer/styles/chat-extras.css',
      'src/renderer/styles/v18-quotes.css',
      'src/renderer/styles/v20-remote-mobile.css',
      'src/renderer/styles/v21-tablet.css',
      'src/renderer/styles/v244-setup-helper.css',
      'src/renderer/styles/v260-custom-theme.css',
    ];
    for (const rel of cssFiles) {
      const stripped = readFileSync(resolve(APP_ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const block of stripped.match(/\{[^{}]*\}/g) ?? []) {
        expect(block, `${rel} 내 HEX 리터럴 금지`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      }
    }
    const modalSrc = readFileSync(resolve(APP_ROOT, 'src/renderer/components/custom-theme/ThemeStudioModal.tsx'), 'utf8');
    expect(modalSrc).not.toMatch(/\bstyle\s*=\s*\{/);
    expect(modalSrc).not.toMatch(/['"`]#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?['"`]/);
  });
});
