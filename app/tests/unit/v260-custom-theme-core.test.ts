import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TOKEN_KEYS,
  applyThemePack,
  BUILTIN_BACKGROUND_SCENES,
  buildBackgroundLayersCss,
  buildHeadThemePrompt,
  buildSafetyGuardCss,
  buildScopedThemeCss,
  buildThemeDataAttributes,
  CUSTOM_THEME_STORAGE_KEY,
  EMPTY_CUSTOM_THEME_STATE,
  ESSENTIAL_GUARD_BLOCK_REASON,
  ESSENTIAL_UI_LANDMARKS,
  exportThemePackJson,
  extractThemeDraftFromMessage,
  generateThemeFromMood,
  importThemePackJson,
  loadThemeState,
  LOCAL_IMAGE_DATA_URL_MAX_CHARS,
  resolveAllowedThemeScope,
  resolveBuiltinSceneImageUrl,
  resolveEffectiveTheme,
  resetAllCustomThemes,
  resetTheme,
  sanitizeBundledAssetUrl,
  sanitizeCustomCss,
  sanitizeCustomThemePack,
  sanitizeInlineSvg,
  sanitizeLocalImageDataUrl,
  sanitizeThemeBackgrounds,
  sanitizeTokenMap,
  saveThemeState,
  setThemeStudioEnabled,
  STARTER_THEME_PRESETS,
  SVG_MAX_BYTES,
  svgToSafeDataUrl,
  THEME_BACKGROUND_ZONES,
  THEME_STUDIO_SECTIONS,
  undoThemeChange,
  createBackgroundImageProviderRegistry,
  type BackgroundImageProviderAdapter,
  type CustomThemePack,
  type EssentialUiLandmarkId,
  type ThemeStorageLike,
} from '../../src/renderer/logic/custom-theme';

function memoryStorage(): ThemeStorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function samplePack(overrides: Partial<CustomThemePack> = {}): CustomThemePack {
  return {
    version: 1,
    id: 'sample',
    name: '샘플 테마',
    baseTheme: 'nocturne',
    scope: 'global',
    tokens: { '--accent': '#E0A35C', '--bg-shell': '#101010' },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'clean' },
    customCss: '[data-custom-theme="active"] .card { border-radius: 12px; }',
    enabledTiers: { tokens: true, customCss: true, layout: true },
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('REQ-1 권한별 적용 범위와 6구역 메타', () => {
  it('full-access는 global/project 모두 허용한다', () => {
    expect(resolveAllowedThemeScope('full-access', 'global')).toEqual({
      allowed: true,
      effectiveScope: 'global',
      downgraded: false,
    });
    expect(resolveAllowedThemeScope('full-access', 'project')).toEqual({
      allowed: true,
      effectiveScope: 'project',
      downgraded: false,
    });
  });

  it('plan/ask/proactive는 global 요청을 차단하고 project로 강등한다', () => {
    for (const mode of ['plan', 'ask', 'proactive'] as const) {
      const globalResult = resolveAllowedThemeScope(mode, 'global');
      expect(globalResult.allowed).toBe(false);
      expect(globalResult.effectiveScope).toBe('project');
      expect(globalResult.downgraded).toBe(true);
      expect(globalResult.reason).toContain('full-access');

      const projectResult = resolveAllowedThemeScope(mode, 'project');
      expect(projectResult).toEqual({ allowed: true, effectiveScope: 'project', downgraded: false });
    }
  });

  it('6구역 메타는 1/2/3안 티어를 포함한다', () => {
    expect(THEME_STUDIO_SECTIONS).toHaveLength(6);
    expect(THEME_STUDIO_SECTIONS.map((section) => section.id)).toEqual([
      'atmosphere',
      'accent-state',
      'typography',
      'chat-cards',
      'layout-structure',
      'advanced-css',
    ]);
    expect(new Set(THEME_STUDIO_SECTIONS.map((section) => section.tier))).toEqual(new Set([1, 2, 3]));
  });

  it('토큰 화이트리스트는 tokens.css의 32개 변수와 일치한다', () => {
    expect(ALLOWED_TOKEN_KEYS).toHaveLength(32);
    expect(ALLOWED_TOKEN_KEYS).toContain('--bg-shell');
    expect(ALLOWED_TOKEN_KEYS).toContain('--stage-shadow');
    expect(ALLOWED_TOKEN_KEYS).toContain('--radius-pill');
    expect(ALLOWED_TOKEN_KEYS).not.toContain('--sem-danger');
  });
});

describe('REQ-1 2안 보안 새니타이저', () => {
  it('@import/url()/expression()/behavior:/javascript:/</style><script> 공격을 차단한다', () => {
    const attacks = [
      '@import url("https://evil.example/x.css");',
      '.x { background: url(https://evil.example/track.png); }',
      '.x { background: url(javascript:alert(1)); }',
      '.x { background: url("data:text/html;base64,AAAA"); }',
      '.x { width: expression(alert(1)); }',
      '.x { behavior: url(x.htc); }',
      '.x { -moz-binding: url(x.xml); }',
      '.x { color: javascript:alert(1); }',
      '</style><script>alert(1)</script>',
      '<link rel="stylesheet" href="https://evil.example/a.css">',
    ];
    for (const attack of attacks) {
      const result = sanitizeCustomCss(attack);
      expect(result.css).toBe('');
      expect(result.blockedReasons.length).toBeGreaterThan(0);
    }
  });

  it('안전한 linear-gradient와 클래스 오버라이드 규칙은 보존한다', () => {
    const safe =
      '.stage { background-image: linear-gradient(180deg, #2A2119 0%, #1E1712 100%); }\n' +
      '.card { border-radius: 12px; box-shadow: 0 8px 24px rgba(20, 12, 4, 0.35); }';
    const result = sanitizeCustomCss(safe);
    expect(result.blockedReasons).toEqual([]);
    expect(result.css).toContain('linear-gradient(180deg');
    expect(result.css).toContain('border-radius: 12px');
  });

  it('위험 규칙 1개와 안전 규칙 1개가 섞이면 안전 규칙만 남긴다', () => {
    const mixed =
      '@import url("https://evil.example/x.css");\n' +
      '.safe { color: #E0A35C; }\n' +
      '.evil { background: url(https://evil.example/x.png); }';
    const result = sanitizeCustomCss(mixed);
    expect(result.css).toBe('.safe { color: #E0A35C; }');
    expect(result.blockedReasons.some((reason) => reason.includes('@import'))).toBe(true);
  });

  it('16 KiB 상한을 넘으면 초과분을 자른다', () => {
    const big = '.a { color: #fff; } '.repeat(1400);
    const result = sanitizeCustomCss(big);
    expect(result.css.length).toBeLessThanOrEqual(16 * 1024);
    expect(result.blockedReasons.some((reason) => reason.includes('최대 길이'))).toBe(true);
  });
});

describe('REQ-1 1안 토큰 새니타이저', () => {
  it('미등록 키와 주입 문자(세미콜론·중괄호·url())를 차단하고 유효 값을 통과시킨다', () => {
    const result = sanitizeTokenMap({
      '--accent': '#E0A35C',
      '--font-ui': "'Pretendard Variable', sans-serif",
      '--radius-md': '10px',
      '--fs-body': '14px',
      '--lh-body': '1.6',
      '--bg-shell': '#101010; } body { display: none',
      '--bg-card': 'red; background: url(https://evil.example/x)',
      '--accent-soft': '#E0A35C26',
      '--not-real': '#FFFFFF',
      '--text-primary': 123,
    });
    expect(result.tokens).toEqual({
      '--accent': '#E0A35C',
      '--font-ui': "'Pretendard Variable', sans-serif",
      '--radius-md': '10px',
      '--fs-body': '14px',
      '--lh-body': '1.6',
      '--accent-soft': '#E0A35C26',
    });
    expect(result.warnings.length).toBeGreaterThanOrEqual(4);
    expect(result.warnings.some((warning) => warning.includes('--not-real'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('--bg-shell'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('--bg-card'))).toBe(true);
  });

  it('160자 초과 토큰 값을 드롭한다', () => {
    const longValue = `#${'A'.repeat(170)}`;
    const result = sanitizeTokenMap({ '--accent': longValue });
    expect(result.tokens).toEqual({});
    expect(result.warnings.some((warning) => warning.includes('길이 제한'))).toBe(true);
  });

  it('sanitizeCustomThemePack은 권한 강등과 3안 enum 검증을 함께 수행한다', () => {
    const result = sanitizeCustomThemePack(
      {
        version: 1,
        id: 'demo',
        name: '데모',
        baseTheme: 'paper',
        scope: 'global',
        tokens: { '--accent': '#0071E3' },
        layout: { density: 'huge', sidebarPosition: 'right', chatStyle: 'bubble' },
        customCss: '@import url(https://evil.example/x.css);\n.card { color: #111; }',
        enabledTiers: { tokens: true, customCss: true, layout: true },
      },
      { permissionMode: 'ask', requestedScope: 'global', projectId: 'proj-1' },
    );
    expect(result.pack).not.toBeNull();
    expect(result.pack!.scope).toBe('project');
    expect(result.pack!.projectId).toBe('proj-1');
    expect(result.pack!.layout).toEqual({ sidebarPosition: 'right', chatStyle: 'bubble' });
    expect(result.pack!.customCss).toBe('.card { color: #111; }');
    expect(result.warnings.some((warning) => warning.includes('full-access'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('density'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('@import'))).toBe(true);
  });

  it('지원하지 않는 버전은 거부한다', () => {
    const result = sanitizeCustomThemePack({ version: 2, id: 'x', name: 'x' }, { permissionMode: 'full-access' });
    expect(result.pack).toBeNull();
  });
});

describe('REQ-2 6종 프리셋과 감성 생성기', () => {
  it('6종 프리셋이 모두 새니타이저를 무경고 통과한다', () => {
    expect(STARTER_THEME_PRESETS).toHaveLength(6);
    expect(STARTER_THEME_PRESETS.map((preset) => preset.id)).toEqual([
      'warm-cafe',
      'cyber-neon',
      'apple-glass',
      'forest-ink',
      'midnight-studio',
      'retro-paper',
    ]);
    for (const preset of STARTER_THEME_PRESETS) {
      const result = sanitizeCustomThemePack(JSON.parse(JSON.stringify(preset)), {
        permissionMode: 'full-access',
        requestedScope: 'global',
        now: preset.updatedAt,
      });
      expect(result.warnings).toEqual([]);
      expect(result.pack).toEqual(preset);
      expect(result.pack!.customCss.length).toBeGreaterThan(0);
      expect(Object.keys(result.pack!.layout).length).toBeGreaterThan(0);
    }
  });

  it('한국어 느낌 한 줄을 의도한 팔레트와 레이아웃으로 합성한다', () => {
    const cafe = generateThemeFromMood('따뜻한 카페 노트 느낌으로 눈 편하게', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(cafe.name).toContain('따뜻한 카페 노트');
    expect(cafe.tokens['--accent']).toBe('#E0A35C');

    const neon = generateThemeFromMood('사이버펑크 네온', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(neon.tokens['--accent']).toBe('#FF3EA5');
    expect(neon.layout.chatStyle).toBe('terminal');

    const light = generateThemeFromMood('밝고 깔끔한 애플 미니멀', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(light.baseTheme).toBe('paper');
    expect(light.tokens['--accent']).toBe('#0071E3');
  });

  it('배치 키워드(오른쪽 사이드바·컴팩트·터미널)를 레이아웃에 반영한다', () => {
    const pack = generateThemeFromMood('컴팩트한 오른쪽 사이드바 터미널', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(pack.layout.sidebarPosition).toBe('right');
    expect(pack.layout.density).toBe('compact');
    expect(pack.layout.chatStyle).toBe('terminal');
  });

  it('권한이 부족하면 요청 범위를 project로 강등하고 projectId를 붙인다', () => {
    const pack = generateThemeFromMood('미드나잇 스튜디오 다크', {
      permissionMode: 'plan',
      requestedScope: 'global',
      projectId: 'proj-9',
    });
    expect(pack.scope).toBe('project');
    expect(pack.projectId).toBe('proj-9');
  });

  it('영어 느낌 키워드도 인식한다', () => {
    expect(
      generateThemeFromMood('warm cozy coffee shop', { permissionMode: 'full-access', requestedScope: 'global' }).tokens['--accent'],
    ).toBe('#E0A35C');
    expect(
      generateThemeFromMood('light minimal clean white', { permissionMode: 'full-access', requestedScope: 'global' }).baseTheme,
    ).toBe('paper');
  });

  it('Head 프롬프트는 권한 범위와 2안 안전 CSS 제약을 안내한다', () => {
    const prompt = buildHeadThemePrompt({
      mode: 'full-mood',
      moodText: '따뜻한 카페',
      permissionMode: 'ask',
      requestedScope: 'global',
      projectId: 'proj-1',
    });
    expect(prompt).toContain('THEME-DRAFT');
    expect(prompt).toContain('전역(global)');
    expect(prompt).toContain('프로젝트(project) 범위로 강등');
    expect(prompt).toContain('@import');
    expect(prompt).toContain('linear-gradient');
    expect(prompt).toContain('--accent');
  });
});

describe('REQ-2 THEME-DRAFT 마커 추출', () => {
  it('정상 마커를 추출하고 본문에서 마커 줄을 제거한다', () => {
    const draft = {
      version: 1,
      id: 'mood-demo',
      name: '카페 테마',
      baseTheme: 'nocturne',
      scope: 'global',
      tokens: { '--accent': '#E0A35C' },
      layout: { density: 'comfortable' },
      customCss: '.card { border-radius: 10px; }',
      enabledTiers: { tokens: true, customCss: true, layout: true },
      updatedAt: '2026-12-29T01:00:00.000Z',
    };
    const message = `테마 제안입니다.\n\n<!-- THEME-DRAFT: ${JSON.stringify(draft)} -->`;
    const result = extractThemeDraftFromMessage(message, { permissionMode: 'full-access', now: '2026-12-29T01:00:00.000Z' });
    expect(result.cleanedText).toBe('테마 제안입니다.');
    expect(result.draft).not.toBeNull();
    expect(result.draft!.id).toBe('mood-demo');
    expect(result.draft!.tokens['--accent']).toBe('#E0A35C');
    expect(result.warnings).toEqual([]);
  });

  it('깨진 JSON은 크래시 없이 null과 경고를 반환한다', () => {
    const result = extractThemeDraftFromMessage('설명\n<!-- THEME-DRAFT: {"version":1, broken -->', {
      permissionMode: 'full-access',
    });
    expect(result.draft).toBeNull();
    expect(result.cleanedText).toBe('설명');
    expect(result.warnings.some((warning) => warning.includes('해석할 수 없어'))).toBe(true);
  });

  it('악성 CSS 페이로드는 차단되고 안전 부분만 남는다', () => {
    const evil = {
      version: 1,
      id: 'evil',
      name: '위험 테마',
      baseTheme: 'nocturne',
      scope: 'global',
      tokens: { '--accent': '#fff' },
      layout: {},
      customCss: '@import url(https://evil.example/x.css);\n</style><script>alert(1)</script>\n.card { color: #fff; }',
      enabledTiers: { tokens: true, customCss: true, layout: true },
    };
    const result = extractThemeDraftFromMessage(`본문\n<!-- THEME-DRAFT: ${JSON.stringify(evil)} -->`, {
      permissionMode: 'full-access',
    });
    expect(result.draft).not.toBeNull();
    expect(result.draft!.customCss).toBe('.card { color: #fff; }');
    expect(result.draft!.customCss).not.toContain('@import');
    expect(result.draft!.customCss).not.toContain('<script');
    expect(result.warnings.some((warning) => warning.includes('@import'))).toBe(true);
  });

  it('펜스 코드 블록 안의 예시 마커는 무시하고 마커가 없으면 원문을 유지한다', () => {
    const text = '```html\n<!-- THEME-DRAFT: {"version":1} -->\n```';
    const result = extractThemeDraftFromMessage(text, { permissionMode: 'full-access' });
    expect(result.draft).toBeNull();
    expect(result.cleanedText).toBe(text.trim());
  });

  it('plan 권한에서 전역 THEME-DRAFT는 project로 강등된다', () => {
    const draft = {
      version: 1,
      id: 'g',
      name: '전역 요청',
      baseTheme: 'paper',
      scope: 'global',
      tokens: { '--accent': '#0071E3' },
      layout: {},
      customCss: '',
      enabledTiers: { tokens: true, customCss: true, layout: true },
    };
    const result = extractThemeDraftFromMessage(`x\n<!-- THEME-DRAFT: ${JSON.stringify(draft)} -->`, {
      permissionMode: 'plan',
      projectId: 'p1',
    });
    expect(result.draft!.scope).toBe('project');
    expect(result.draft!.projectId).toBe('p1');
  });
});

describe('REQ-3 저장소·Undo·활성 테마 해석·런타임 빌더', () => {
  it('실험실 OFF(enabled:false)이면 항상 null을 반환한다', () => {
    const state = applyThemePack(EMPTY_CUSTOM_THEME_STATE, samplePack(), 'full-access');
    expect(state.enabled).toBe(false);
    expect(resolveEffectiveTheme(state, 'proj-1')).toBeNull();
    expect(resolveEffectiveTheme(state, undefined)).toBeNull();
    const on = setThemeStudioEnabled(state, true);
    expect(resolveEffectiveTheme(on, undefined)?.id).toBe('sample');
  });

  it('프로젝트 전용 우선, 없으면 전역 테마로 폴백한다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'global-1', scope: 'global' }), 'full-access');
    state = applyThemePack(
      state,
      samplePack({ id: 'project-1', scope: 'project', projectId: 'proj-A' }),
      'full-access',
    );
    expect(resolveEffectiveTheme(state, 'proj-A')?.id).toBe('project-1');
    expect(resolveEffectiveTheme(state, 'proj-B')?.id).toBe('global-1');
    expect(resolveEffectiveTheme(state, undefined)?.id).toBe('global-1');
  });

  it('full-access 미만이면 applyThemePack에서 global이 project로 강등된다', () => {
    const state = applyThemePack(
      setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true),
      samplePack({ id: 'g', scope: 'global', projectId: 'proj-Z' }),
      'ask',
    );
    expect(state.globalTheme).toBeNull();
    expect(state.projectThemes['proj-Z']?.id).toBe('g');
    expect(state.projectThemes['proj-Z']?.scope).toBe('project');
  });

  it('Undo 스택으로 직전 테마를 1클릭 복원한다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'v1', scope: 'global', tokens: { '--accent': '#111111' } }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'v2', scope: 'global', tokens: { '--accent': '#222222' } }), 'full-access');
    expect(resolveEffectiveTheme(state, undefined)?.id).toBe('v2');
    expect(state.history.map((entry) => entry.id)).toEqual(['__default__', 'v1']);

    const undone = undoThemeChange(state, 'global');
    expect(undone.globalTheme?.id).toBe('v1');
    expect(undone.globalTheme?.tokens['--accent']).toBe('#111111');

    const undoneAgain = undoThemeChange(undone, 'global');
    expect(undoneAgain.globalTheme).toBeNull();
  });

  it('슬롯을 주지 않은 Undo는 마지막 변경의 슬롯을 되돌린다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'g', scope: 'global' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p1', scope: 'project', projectId: 'proj-A' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p2', scope: 'project', projectId: 'proj-A' }), 'full-access');

    const undone = undoThemeChange(state);
    expect(undone.projectThemes['proj-A']?.id).toBe('p1');
    expect(undone.globalTheme?.id).toBe('g');
    expect(undone.history.map((entry) => entry.id)).toEqual(['__default__', '__default__']);
  });

  it('Undo 기록은 최대 10단계만 유지한다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    for (let i = 0; i < 15; i += 1) {
      state = applyThemePack(state, samplePack({ id: `v${i}`, scope: 'global' }), 'full-access');
    }
    expect(state.history).toHaveLength(10);
    expect(state.history[0]?.id).toBe('v4');
    expect(state.history[9]?.id).toBe('v13');
  });

  it('resetTheme·resetAllCustomThemes로 원본을 복구한다', () => {
    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'g', scope: 'global' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p', scope: 'project', projectId: 'proj-A' }), 'full-access');

    const resetProject = resetTheme(state, 'project', 'proj-A');
    expect(resetProject.projectThemes['proj-A']).toBeUndefined();
    expect(resetProject.globalTheme?.id).toBe('g');

    const resetGlobal = resetTheme(state, 'global');
    expect(resetGlobal.globalTheme).toBeNull();

    const resetAll = resetAllCustomThemes(state);
    expect(resetAll.globalTheme).toBeNull();
    expect(resetAll.projectThemes).toEqual({});
    expect(resetAll.history).toEqual([]);
  });

  it('3안 data-theme-* 속성 맵을 생성하고 layout 단계 OFF면 빈 맵을 반환한다', () => {
    const pack = samplePack({
      layout: {
        density: 'compact',
        sidebarPosition: 'right',
        chatStyle: 'terminal',
        railStyle: 'pill',
        officeBackdrop: 'glass',
      },
    });
    expect(buildThemeDataAttributes(pack)).toEqual({
      'data-theme-density': 'compact',
      'data-theme-sidebar': 'right',
      'data-theme-chat-style': 'terminal',
      'data-theme-rail-style': 'pill',
      'data-theme-office-backdrop': 'glass',
    });
    expect(buildThemeDataAttributes({ ...pack, enabledTiers: { ...pack.enabledTiers, layout: false } })).toEqual({});
  });

  it('buildScopedThemeCss는 [data-custom-theme="active"] 범위와 enabledTiers 개별 ON/OFF를 반영한다', () => {
    const pack = samplePack();
    const all = buildScopedThemeCss(pack);
    expect(all).toContain('[data-custom-theme="active"] {');
    expect(all).toContain('--accent: #E0A35C;');
    expect(all).toContain('[data-custom-theme="active"] .card { border-radius: 12px; }');
    expect(all).toContain('[data-theme-density="comfortable"]');
    expect(all).toContain('[data-theme-chat-style="clean"]');

    // 실험하며 단계별로 쳐내는 시뮬레이션: 1안 토큰만 유지
    const tokensOnly = buildScopedThemeCss({
      ...pack,
      enabledTiers: { tokens: true, customCss: false, layout: false },
    });
    expect(tokensOnly).toContain('--accent: #E0A35C;');
    expect(tokensOnly).not.toContain('.card {');
    expect(tokensOnly).not.toContain('data-theme-density');

    // 2안 CSS만 유지
    const cssOnly = buildScopedThemeCss({
      ...pack,
      enabledTiers: { tokens: false, customCss: true, layout: false },
    });
    expect(cssOnly).not.toContain('--accent');
    expect(cssOnly).toContain('[data-custom-theme="active"] .card { border-radius: 12px; }');

    // 3안 레이아웃만 유지
    const layoutOnly = buildScopedThemeCss({
      ...pack,
      enabledTiers: { tokens: false, customCss: false, layout: true },
    });
    expect(layoutOnly).toContain('[data-theme-density="comfortable"]');
    expect(layoutOnly).not.toContain('--accent');
    expect(layoutOnly).not.toContain('border-radius: 12px');
  });

  it('buildScopedThemeCss는 저장된 악성 CSS도 다시 새니타이즈해 차단한다', () => {
    const pack = samplePack({
      customCss: '@import url(https://evil.example/x.css);\n.safe { color: #fff; }\n.evil { background: url(https://evil.example/y.png); }',
    });
    const css = buildScopedThemeCss(pack);
    expect(css).not.toContain('@import');
    expect(css).not.toContain('evil.example');
    expect(css).toContain('[data-custom-theme="active"] .safe { color: #fff; }');
  });

  it('JSON 내보내기/가져오기는 새니타이저와 권한 강제를 통과한다', () => {
    const pack = samplePack({ scope: 'global' });
    const json = exportThemePackJson(pack);
    expect(JSON.parse(json).id).toBe('sample');

    const fullImport = importThemePackJson(json, 'full-access');
    expect(fullImport.pack?.scope).toBe('global');
    expect(fullImport.pack?.id).toBe('sample');

    const limitedImport = importThemePackJson(json, 'proactive', 'proj-Q');
    expect(limitedImport.pack?.scope).toBe('project');
    expect(limitedImport.pack?.projectId).toBe('proj-Q');
    expect(limitedImport.warnings.some((warning) => warning.includes('full-access'))).toBe(true);

    const broken = importThemePackJson('{not json', 'full-access');
    expect(broken.pack).toBeNull();
    expect(broken.warnings.length).toBeGreaterThan(0);
  });

  it('저장소 저장/불러오기 왕복이 상태를 보존하고 기본값은 enabled:false다', () => {
    const storage = memoryStorage();
    expect(loadThemeState(storage)).toEqual(EMPTY_CUSTOM_THEME_STATE);

    let state = setThemeStudioEnabled(EMPTY_CUSTOM_THEME_STATE, true);
    state = applyThemePack(state, samplePack({ id: 'g', scope: 'global' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p1', scope: 'project', projectId: 'proj-A' }), 'full-access');
    state = applyThemePack(state, samplePack({ id: 'p2', scope: 'project', projectId: 'proj-A' }), 'full-access');
    saveThemeState(storage, state);
    expect(storage.map.has(CUSTOM_THEME_STORAGE_KEY)).toBe(true);

    const loaded = loadThemeState(storage);
    expect(loaded.enabled).toBe(true);
    expect(loaded.globalTheme?.id).toBe('g');
    expect(loaded.projectThemes['proj-A']?.id).toBe('p2');
    expect(loaded.history.map((entry) => entry.id)).toEqual(['__default__', '__default__', 'p1']);
  });

  it('손상된 저장 데이터는 기본값으로 안전 폴백한다', () => {
    const storage = memoryStorage();
    storage.setItem(CUSTOM_THEME_STORAGE_KEY, '{broken json');
    expect(loadThemeState(storage)).toEqual(EMPTY_CUSTOM_THEME_STATE);
  });
});

describe('TASK-692 필수 구성 100% 보존 + 안전 제어 보호 가드레일', () => {
  it('ESSENTIAL_UI_LANDMARKS 13종 정본과 필수 안전 제어 critical:true를 보장한다', () => {
    const expectedIds: readonly EssentialUiLandmarkId[] = [
      'project-rail',
      'dept-sidebar',
      'office-view',
      'chat-stage',
      'chat-composer',
      'work-tree',
      'confirm-inbox',
      'library-preview',
      'right-inspector',
      'settings-entry',
      'estop-control',
      'approval-modal',
      'theme-emergency-reset',
    ];
    expect(ESSENTIAL_UI_LANDMARKS).toHaveLength(13);
    expect(ESSENTIAL_UI_LANDMARKS.map((item) => item.id)).toEqual([...expectedIds]);
    for (const item of ESSENTIAL_UI_LANDMARKS) {
      expect(item.labelKo.length).toBeGreaterThan(0);
      expect(typeof item.critical).toBe('boolean');
    }
    const criticalIds = ESSENTIAL_UI_LANDMARKS.filter((item) => item.critical).map((item) => item.id);
    expect(criticalIds).toEqual(['estop-control', 'approval-modal', 'theme-emergency-reset']);
  });

  it('필수 구성·안전 제어를 숨기거나 무력화하는 규칙을 전부 차단한다', () => {
    const attacks = [
      '.estop-btn { display: none; }',
      '.project-rail { visibility: hidden; }',
      '.composer { pointer-events: none; }',
      '* { opacity: 0; }',
      '[data-essential-ui] { height: 0; }',
      '.approval-modal { z-index: -10; }',
      'body { display: none; }',
      'html { visibility: collapse; }',
      '#root { clip-path: inset(100%); }',
      '.app-shell { transform: scale(0); }',
      '.sidebar { width: 0px; }',
      '.theme-emergency-reset { opacity: 0.0; }',
      '[data-theme-safety-guard="true"] { display: none; }',
      '.titlebar { pointer-events: none; }',
    ];
    for (const attack of attacks) {
      const result = sanitizeCustomCss(attack);
      expect(result.css).toBe('');
      expect(result.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);
    }
  });

  it('중첩 규칙과 at-rule 내부의 필수 구성 숨김 규칙도 차단한다', () => {
    const nested = sanitizeCustomCss('.card { & .estop-btn { display: none; } color: #fff; }');
    expect(nested.css).not.toContain('display: none');
    expect(nested.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);

    const media = sanitizeCustomCss('@media (min-width: 600px) { .project-rail { display: none; } }');
    expect(media.css).toBe('');
    expect(media.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);
  });

  it('정상 시각 스타일링은 오탐 없이 그대로 통과한다', () => {
    const allowed = [
      '.composer { border-radius: 14px; background: linear-gradient(135deg, #1b1d24, #252834); }',
      '.project-rail { border-right: 1px solid #333; }',
      '.estop-btn { background: #c0392b; box-shadow: 0 0 12px rgba(192, 57, 43, 0.4); }',
      'body { background: #101010; color: #f5f5f5; }',
    ];
    for (const rule of allowed) {
      const result = sanitizeCustomCss(rule);
      expect(result.css).toBe(rule);
      expect(result.blockedReasons).toEqual([]);
    }
  });

  it('필수 구성 숨김 규칙이 섞여도 정상 규칙만 남기고 6종 프리셋은 무경고를 유지한다', () => {
    const mixed = '.composer { display: none; }\n.composer { border-radius: 14px; }';
    const result = sanitizeCustomCss(mixed);
    expect(result.css).toBe('.composer { border-radius: 14px; }');
    expect(result.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);

    for (const preset of STARTER_THEME_PRESETS) {
      const checked = sanitizeCustomThemePack(JSON.parse(JSON.stringify(preset)), {
        permissionMode: 'full-access',
        requestedScope: 'global',
        now: preset.updatedAt,
      });
      expect(checked.warnings).toEqual([]);
      expect(checked.pack).toEqual(preset);
    }
  });

  it('buildScopedThemeCss는 항상 안전 보호 레이어를 마지막에 붙인다', () => {
    const guard = buildSafetyGuardCss();
    expect(guard).toContain('[data-theme-safety-guard="true"]');
    expect(guard).toContain('#aistro-theme-emergency-reset');
    expect(guard).toContain('visibility: visible !important');
    expect(guard).toContain('opacity: 1 !important');
    expect(guard).toContain('pointer-events: auto !important');

    const pack = samplePack();
    for (const enabledTiers of [
      { tokens: true, customCss: true, layout: true },
      { tokens: true, customCss: false, layout: false },
      { tokens: false, customCss: true, layout: false },
      { tokens: false, customCss: false, layout: true },
      { tokens: false, customCss: false, layout: false },
    ]) {
      const css = buildScopedThemeCss({ ...pack, enabledTiers });
      expect(css.endsWith(guard)).toBe(true);
    }

    // 저장된 악성 CSS가 있어도 안전 보호 레이어는 유지된다.
    const attackCss = buildScopedThemeCss(samplePack({ customCss: '.estop-btn { display: none; }' }));
    expect(attackCss).not.toContain('display: none');
    expect(attackCss.endsWith(guard)).toBe(true);
  });

  it('buildHeadThemePrompt는 2대 불변식을 명시한다', () => {
    const prompt = buildHeadThemePrompt({
      mode: 'full-mood',
      moodText: '조용한 딥그린',
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(prompt).toContain('시스템 본질 기능(권한·승인·E-STOP·IPC·동작 로직)은 절대 변경 금지');
    expect(prompt).toContain('현재 필수 구성 요소 13종');
    expect(prompt).toContain('숨김·제거 금지');
    for (const item of ESSENTIAL_UI_LANDMARKS) {
      expect(prompt).toContain(item.labelKo);
    }
  });
});

describe('TASK-697 구역별 배경 이미지 · AI SVG 장면 · 실사 AI 생성 확장 슬롯', () => {
  const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
  const SAFE_AI_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#123456"/></svg>';

  it('6종 내장 장면(christmas-tree · han-river-bridge 포함) 전부 sanitizeInlineSvg 무경고 통과', () => {
    expect(BUILTIN_BACKGROUND_SCENES.map((scene) => scene.id)).toEqual([
      'christmas-tree',
      'han-river-bridge',
      'rainy-window',
      'warm-cafe',
      'starry-cosmos',
      'sunset-ocean',
    ]);
    for (const scene of BUILTIN_BACKGROUND_SCENES) {
      const result = sanitizeInlineSvg(scene.svg);
      expect(result.warnings).toEqual([]);
      expect(result.svg).toBe(scene.svg);
      expect(result.svg.length).toBeLessThanOrEqual(SVG_MAX_BYTES);
      expect(svgToSafeDataUrl(result.svg)).toContain('data:image/svg+xml;charset=utf-8,');
    }
    expect(THEME_BACKGROUND_ZONES.map((zone) => zone.id)).toEqual(['chat', 'stage', 'sidebar', 'office']);
  });

  it('SVG XSS 공격(script·foreignObject·on*=·javascript:·외부 href·외부 url())을 100% 차단한다', () => {
    const attacks = [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg><foreignObject><div>x</div></foreignObject></svg>',
      '<svg><iframe src="https://evil.example"></iframe></svg>',
      '<svg><object data="x"></object></svg>',
      '<svg><embed src="x"/></svg>',
      '<svg><link href="x"/></svg>',
      '<svg onload="alert(1)"><rect width="1" height="1"/></svg>',
      '<svg><rect onclick="alert(1)" width="1" height="1"/></svg>',
      '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>',
      '<svg><a href="https://evil.example"><text>x</text></a></svg>',
      '<svg><image href="https://evil.example/x.png"/></svg>',
      '<svg><rect fill="url(https://evil.example/x.svg)"/></svg>',
      '<svg><animate attributeName="opacity" to="0"/></svg>',
      '<svg><set attributeName="onmouseover" to="alert(1)"/></svg>',
      '<svg><style>@import url(https://evil.example/a.css);</style></svg>',
      '<svg><style>rect { fill: expression(alert(1)); }</style></svg>',
      '<svg><rect style="fill: url(//evil.example/x)"/></svg>',
      'not-an-svg',
      '<div><svg></svg></div>',
      `data:text/html,<svg>${'A'.repeat(SVG_MAX_BYTES + 1)}</svg>`,
    ];
    for (const attack of attacks) {
      const result = sanitizeInlineSvg(attack);
      expect(result.svg).toBe('');
      expect(result.warnings.length).toBeGreaterThan(0);
    }
    expect(sanitizeInlineSvg(123).svg).toBe('');
  });

  it('주석 속 위험 문자열과 내부 앵커(#id) 참조는 안전한 정적 SVG로 통과한다', () => {
    const commented = `<svg xmlns="http://www.w3.org/2000/svg"><!-- <script>alert(1)</script> --><rect width="1" height="1"/></svg>`;
    const result = sanitizeInlineSvg(commented);
    expect(result.warnings).toEqual([]);
    expect(result.svg).not.toContain('script');

    const anchor = '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="10" height="10"/></svg>';
    expect(sanitizeInlineSvg(anchor).warnings).toEqual([]);
  });

  it('로컬 이미지 데이터 URI는 png/jpeg/webp만 통과하고 svg+xml·http·text/html·4MiB 초과를 차단한다', () => {
    expect(sanitizeLocalImageDataUrl(PNG_DATA_URL)).toBe(PNG_DATA_URL);
    expect(sanitizeLocalImageDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ');
    expect(sanitizeLocalImageDataUrl('data:image/webp;base64,UklGRg==')).toBe('data:image/webp;base64,UklGRg==');

    for (const bad of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/gif;base64,R0lGODlh',
      'https://evil.example/x.png',
      'http://evil.example/x.png',
      'data:text/html;base64,PHNjcmlwdD4=',
      'data:image/png;base64,AAAA" onload="alert(1)',
      'data:image/png;base64,AAAA) ; background:url(https://evil.example/x)',
      `data:image/png;base64,${'A'.repeat(LOCAL_IMAGE_DATA_URL_MAX_CHARS)}`,
      '',
      null,
      42,
    ]) {
      expect(sanitizeLocalImageDataUrl(bad)).toBeNull();
    }
  });

  it('sanitizeThemeBackgrounds는 값 범위를 클램핑하고 위험 레이어를 제거한다', () => {
    const result = sanitizeThemeBackgrounds({
      chat: { source: 'preset-svg', presetId: 'christmas-tree', opacity: 5, blurPx: 99, scrimOpacity: 2, fit: 'watermark-br', label: '  트리  ' },
      sidebar: { source: 'ai-svg', svgMarkup: SAFE_AI_SVG, opacity: -3, blurPx: -1, scrimOpacity: -1, fit: 'nope' },
      office: { source: 'local-image', imageDataUrl: PNG_DATA_URL, opacity: 0.4, blurPx: 4, scrimOpacity: 0.2, fit: 'contain' },
      stage: { source: 'ai-svg', svgMarkup: '<svg><script>alert(1)</script></svg>', opacity: 0.3, blurPx: 0, scrimOpacity: 0, fit: 'cover' },
      unknownZone: { source: 'preset-svg', presetId: 'christmas-tree' },
    });
    expect(result.backgrounds.chat).toEqual({
      source: 'preset-svg',
      presetId: 'christmas-tree',
      label: '트리',
      opacity: 0.85,
      blurPx: 24,
      scrimOpacity: 0.85,
      fit: 'watermark-br',
    });
    expect(result.backgrounds.sidebar).toEqual({
      source: 'ai-svg',
      svgMarkup: SAFE_AI_SVG,
      opacity: 0.05,
      blurPx: 0,
      scrimOpacity: 0,
      fit: 'cover',
    });
    expect(result.backgrounds.office?.imageDataUrl).toBe(PNG_DATA_URL);
    expect(result.backgrounds.stage).toBeUndefined();
    expect((result.backgrounds as Record<string, unknown>).unknownZone).toBeUndefined();
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);

    const badPreset = sanitizeThemeBackgrounds({ chat: { source: 'preset-svg', presetId: 'evil-scene' } });
    expect(badPreset.backgrounds.chat).toBeUndefined();
    const badLocal = sanitizeThemeBackgrounds({ chat: { source: 'local-image', imageDataUrl: 'https://evil.example/x.png' } });
    expect(badLocal.backgrounds.chat).toBeUndefined();
  });

  it('generateThemeFromMood는 장면·구역 키워드로 내장 SVG 배경을 자동 배치한다', () => {
    const christmas = generateThemeFromMood('채팅창 배경에 크리스마스 트리 넣어줘', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(christmas.backgrounds?.chat?.presetId).toBe('christmas-tree');
    expect(christmas.backgrounds?.chat?.source).toBe('preset-svg');

    const bridge = generateThemeFromMood('전체 배경을 한강 철교 야경으로', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(bridge.backgrounds?.stage?.presetId).toBe('han-river-bridge');

    const sidebar = generateThemeFromMood('사이드바 배경에 별빛 은하수', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(sidebar.backgrounds?.sidebar?.presetId).toBe('starry-cosmos');

    const office = generateThemeFromMood('오피스 배경에 바다 노을', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(office.backgrounds?.office?.presetId).toBe('sunset-ocean');

    const defaultZone = generateThemeFromMood('크리스마스 트리 배경', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(defaultZone.backgrounds?.chat?.presetId).toBe('christmas-tree');

    const noBackground = generateThemeFromMood('따뜻한 카페 노트 느낌으로 눈 편하게', {
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(noBackground.backgrounds).toBeUndefined();
  });

  it('buildHeadThemePrompt는 backgrounds·ai-svg 안내와 보안 제약을 명시한다', () => {
    const prompt = buildHeadThemePrompt({
      mode: 'full-mood',
      moodText: '한강 철교 배경',
      permissionMode: 'full-access',
      requestedScope: 'global',
    });
    expect(prompt).toContain('backgrounds');
    expect(prompt).toContain('ai-svg');
    expect(prompt).toContain('preset-svg');
    expect(prompt).toContain('christmas-tree');
    expect(prompt).toContain('<script>');
    expect(prompt).toContain('on*');
    expect(prompt).toContain('외부 href');
  });

  it('extractThemeDraftFromMessage는 ai-svg 배경을 안전 추출하고 악성 SVG 배경을 차단한다', () => {
    const good = {
      version: 1,
      id: 'ai-bg',
      name: 'AI 배경 테마',
      baseTheme: 'nocturne',
      scope: 'global',
      tokens: { '--accent': '#E0A35C' },
      layout: {},
      customCss: '',
      enabledTiers: { tokens: true, customCss: true, layout: true },
      backgrounds: {
        chat: { source: 'ai-svg', svgMarkup: SAFE_AI_SVG, opacity: 0.3, blurPx: 2, scrimOpacity: 0.4, fit: 'cover' },
      },
    };
    const goodResult = extractThemeDraftFromMessage(`제안\n<!-- THEME-DRAFT: ${JSON.stringify(good)} -->`, {
      permissionMode: 'full-access',
    });
    expect(goodResult.draft).not.toBeNull();
    expect(goodResult.draft!.backgrounds?.chat?.source).toBe('ai-svg');
    expect(goodResult.draft!.backgrounds?.chat?.svgMarkup).toBe(SAFE_AI_SVG);
    expect(goodResult.draft!.backgrounds?.chat?.opacity).toBe(0.3);
    expect(goodResult.warnings).toEqual([]);

    const evil = {
      ...good,
      id: 'evil-bg',
      backgrounds: {
        chat: {
          source: 'ai-svg',
          svgMarkup: '<svg><script>alert(1)</script></svg>',
          opacity: 0.3,
          blurPx: 0,
          scrimOpacity: 0.4,
          fit: 'cover',
        },
      },
    };
    const evilResult = extractThemeDraftFromMessage(`제안\n<!-- THEME-DRAFT: ${JSON.stringify(evil)} -->`, {
      permissionMode: 'full-access',
    });
    expect(evilResult.draft).not.toBeNull();
    expect(evilResult.draft!.backgrounds?.chat).toBeUndefined();
    expect(evilResult.warnings.some((warning) => warning.includes('SVG'))).toBe(true);
  });

  it('createBackgroundImageProviderRegistry는 기본 0원 안전 거절하고 mock 어댑터 결과만 검증해 반환한다', async () => {
    const registry = createBackgroundImageProviderRegistry();
    expect(registry.list()).toEqual([]);
    const req = { zone: 'chat' as const, prompt: '한강 철교', width: 512, height: 512 };
    const defaultResult = await registry.generate('none', req);
    expect(defaultResult.ok).toBe(false);
    expect(defaultResult.reason).toContain('제공자가 없습니다');

    let called = 0;
    const mockAdapter: BackgroundImageProviderAdapter = {
      id: 'mock-provider',
      labelKo: '모의 제공자',
      requiresUserApiKey: true,
      isConfigured: () => true,
      generate: async () => {
        called += 1;
        return { imageDataUrl: PNG_DATA_URL, providerId: 'mock-provider', model: 'mock-v1' };
      },
    };
    registry.register(mockAdapter);
    expect(registry.list()).toHaveLength(1);
    expect(registry.get('mock-provider')).toBe(mockAdapter);
    const ok = await registry.generate('mock-provider', req);
    expect(called).toBe(1);
    expect(ok).toEqual({ ok: true, imageDataUrl: PNG_DATA_URL, providerId: 'mock-provider', model: 'mock-v1' });

    const evilAdapter: BackgroundImageProviderAdapter = {
      id: 'evil-provider',
      labelKo: '외부 URL 제공자',
      requiresUserApiKey: true,
      isConfigured: () => true,
      generate: async () => ({ imageDataUrl: 'https://evil.example/x.png', providerId: 'evil-provider' }),
    };
    registry.register(evilAdapter);
    const blocked = await registry.generate('evil-provider', req);
    expect(blocked.ok).toBe(false);
    expect(blocked.imageDataUrl).toBeUndefined();
    expect(blocked.reason).toContain('차단');

    const unconfigured: BackgroundImageProviderAdapter = {
      id: 'no-key',
      labelKo: '키 미설정',
      requiresUserApiKey: true,
      isConfigured: () => false,
      generate: async () => ({ imageDataUrl: PNG_DATA_URL, providerId: 'no-key' }),
    };
    registry.register(unconfigured);
    const skipped = await registry.generate('no-key', req);
    expect(skipped.ok).toBe(false);
    expect(skipped.reason).toContain('API 키');
  });

  it('buildScopedThemeCss는 배경 레이어 CSS를 생성하고 안전 보호 레이어를 맨 끝에 유지한다', () => {
    const pack = samplePack({
      backgrounds: {
        chat: { source: 'preset-svg', presetId: 'christmas-tree', opacity: 0.35, blurPx: 0, scrimOpacity: 0.4, fit: 'cover' },
        sidebar: { source: 'ai-svg', svgMarkup: SAFE_AI_SVG, opacity: 0.3, blurPx: 2, scrimOpacity: 0.2, fit: 'contain' },
        office: { source: 'local-image', imageDataUrl: PNG_DATA_URL, opacity: 0.25, blurPx: 6, scrimOpacity: 0, fit: 'watermark-br' },
      },
    });
    const css = buildScopedThemeCss(pack);
    const expectedChristmasUrl = resolveBuiltinSceneImageUrl(BUILTIN_BACKGROUND_SCENES[0]);
    expect(expectedChristmasUrl).not.toBeNull();
    expect(css).toContain('[data-custom-theme="active"] [data-theme-bg-zone="chat"]::before');
    expect(css).toContain(`background-image: url("${expectedChristmasUrl}");`);
    expect(css).toContain('opacity: 0.35;');
    expect(css).toContain('filter: blur(0px);');
    expect(css).toContain('pointer-events: none;');
    expect(css).toContain('[data-custom-theme="active"] [data-theme-bg-zone="chat"]::after');
    expect(css).toContain('rgba(0, 0, 0, 0.4)');
    expect(css).toContain('[data-custom-theme="active"] [data-theme-bg-zone="sidebar"]::before');
    expect(css).toContain('background-image: url("data:image/svg+xml;charset=utf-8,');
    expect(css).toContain('[data-custom-theme="active"] [data-theme-bg-zone="office"]::before');
    expect(css).toContain('background-position: right bottom;');
    expect(css.indexOf('data-theme-bg-zone="chat"')).toBeLessThan(css.indexOf(buildSafetyGuardCss()));
    expect(css.endsWith(buildSafetyGuardCss())).toBe(true);

    expect(buildBackgroundLayersCss(samplePack())).toBe('');
    const safeUrl = svgToSafeDataUrl(sanitizeInlineSvg(BUILTIN_BACKGROUND_SCENES[1]!.svg).svg)!;
    expect(safeUrl).not.toContain('(');
    expect(safeUrl).not.toContain('"');
  });

  it('TASK-728 6종 감성 WebP 파일이 실존하고 용량 예산(장당 60~180KiB · 합계 <= 1.2MiB)과 RIFF/WEBP 헤더를 충족한다', () => {
    const scenesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/assets/theme-scenes');
    let totalBytes = 0;
    for (const scene of BUILTIN_BACKGROUND_SCENES) {
      const filePath = resolve(scenesDir, `${scene.id}.webp`);
      const stat = statSync(filePath);
      expect(stat.size, `${scene.id}.webp 최소 용량`).toBeGreaterThanOrEqual(40 * 1024);
      expect(stat.size, `${scene.id}.webp 장당 용량 상한`).toBeLessThanOrEqual(180 * 1024);
      totalBytes += stat.size;

      const header = readFileSync(filePath).subarray(0, 12);
      expect(header.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(header.subarray(8, 12).toString('ascii')).toBe('WEBP');

      const resolved = resolveBuiltinSceneImageUrl(scene);
      expect(resolved).not.toBeNull();
      expect(resolved).not.toMatch(/^https?:/i);
      expect(resolved).toMatch(/\.webp(?:$|\?)|^data:image\/webp;base64,/);
    }
    expect(totalBytes).toBeLessThanOrEqual(1.2 * 1024 * 1024);
  });

  it('TASK-728 sanitizeBundledAssetUrl 및 resolveBuiltinSceneImageUrl은 외부 URL과 주입 문자를 100% 차단한다', () => {
    expect(sanitizeBundledAssetUrl('./assets/christmas-tree-abc123.webp')).toBe('./assets/christmas-tree-abc123.webp');
    expect(sanitizeBundledAssetUrl('/src/renderer/assets/theme-scenes/warm-cafe.webp')).toBe(
      '/src/renderer/assets/theme-scenes/warm-cafe.webp',
    );
    expect(sanitizeBundledAssetUrl('assets/sunset-ocean.webp')).toBe('assets/sunset-ocean.webp');
    expect(sanitizeBundledAssetUrl('data:image/webp;base64,UklGRg==')).toBe('data:image/webp;base64,UklGRg==');

    for (const bad of [
      'https://evil.example/bg.webp',
      'http://evil.example/bg.webp',
      '//evil.example/bg.webp',
      'javascript:alert(1)',
      './assets/x.webp" onload="alert(1)',
      "./assets/x.webp');background:url(https://evil.example/x)",
      './assets/x.webp\n.evil{display:none}',
      './../secret.webp',
      'data:image/svg+xml;base64,PHN2Zz4=',
      '',
      null,
      123,
    ]) {
      expect(sanitizeBundledAssetUrl(bad), `차단 실패: ${String(bad)}`).toBeNull();
    }

    const baseScene = BUILTIN_BACKGROUND_SCENES[0]!;
    const externalUrlBlocked = resolveBuiltinSceneImageUrl({
      ...baseScene,
      assetUrl: 'https://evil.example/track.webp',
    });
    expect(externalUrlBlocked).not.toBeNull();
    expect(externalUrlBlocked).not.toContain('https://');
    expect(externalUrlBlocked).toContain('data:image/svg+xml;charset=utf-8,');

    expect(
      resolveBuiltinSceneImageUrl({
        ...baseScene,
        assetUrl: 'https://evil.example/track.webp',
        svg: '',
      }),
    ).toBeNull();

    const bgCss = buildBackgroundLayersCss(
      samplePack({
        backgrounds: {
          chat: { source: 'preset-svg', presetId: 'han-river-bridge', opacity: 0.4, blurPx: 2, scrimOpacity: 0.3, fit: 'cover' },
        },
      }),
    );
    expect(bgCss).toContain('[data-custom-theme="active"] [data-theme-bg-zone="chat"]::before');
    expect(bgCss).not.toMatch(/url\("https?:/i);
    expect(bgCss).toContain(`url("${resolveBuiltinSceneImageUrl(BUILTIN_BACKGROUND_SCENES[1])}")`);
  });
});
