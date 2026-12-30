/**
 * 6구역 프리셋 · 느낌 1줄 감성 자동 생성기 · Head AI `THEME-DRAFT` 프롬프트/파서 (순수 TS · DOM/IPC 비의존).
 */
import { BUILTIN_BACKGROUND_SCENES } from './backgrounds';
import { sanitizeCustomThemePack } from './sanitizer';
import {
  ESSENTIAL_UI_LANDMARKS,
  THEME_BACKGROUND_ZONES,
  type CustomThemeBackgrounds,
  type CustomThemeLayout,
  type CustomThemePack,
  type CustomThemeScope,
  type CustomThemeTokens,
  type PermissionModeLike,
  type ThemeBackgroundZone,
  type ThemeSectionId,
} from './types';

interface PresetSeed {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly baseTheme: 'nocturne' | 'paper';
  readonly tokens: CustomThemeTokens;
  readonly layout: CustomThemeLayout;
  readonly customCss: string;
}

const PRESET_BUILT_AT = '2026-12-29T00:00:00.000Z';

const SEEDS: readonly PresetSeed[] = [
  {
    id: 'warm-cafe',
    name: '따뜻한 카페 노트',
    description: '브라운·앰버 계열의 따뜻한 다크 테마로 장시간 눈이 편합니다.',
    baseTheme: 'nocturne',
    tokens: {
      '--bg-shell': '#1B1612',
      '--bg-sidebar': '#221B15',
      '--bg-stage': '#2A2119',
      '--bg-card': '#33281E',
      '--bg-elevated': '#3D2F22',
      '--bg-terminal': '#17120E',
      '--line-hair': '#3A2E23',
      '--line-strong': '#4E3D2C',
      '--text-primary': '#F6EADB',
      '--text-secondary': '#CDB8A0',
      '--text-muted': '#A08B75',
      '--accent': '#E0A35C',
      '--accent-text': '#1B1612',
      '--accent-soft': '#E0A35C26',
      '--st-run': '#7FB4D9',
      '--st-run-bg': '#7FB4D926',
      '--st-done': '#7BC98F',
      '--st-done-bg': '#7BC98F26',
      '--st-warn': '#F2A65A',
      '--st-warn-bg': '#F2A65A26',
      '--st-err': '#E8736C',
      '--st-err-bg': '#E8736C26',
      '--stage-shadow': '0px 0px 0px 1px #3A2E23, 0px 10px 28px 0px #00000073',
      '--font-ui': "'Pretendard Variable', 'Pretendard', sans-serif",
      '--font-mono': "'JetBrains Mono', 'D2Coding', monospace",
      '--fs-body': '14px',
      '--fs-lg': '16px',
      '--lh-body': '1.6',
      '--radius-sm': '6px',
      '--radius-md': '10px',
      '--radius-lg': '14px',
      '--radius-pill': '999px',
    },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'clean', railStyle: 'pill', officeBackdrop: 'ambient' },
    customCss:
      '[data-custom-theme="active"] .stage { background-image: linear-gradient(180deg, #2A2119 0%, #1E1712 100%); }\n' +
      '[data-custom-theme="active"] .card { border-radius: 12px; box-shadow: 0 8px 24px rgba(20, 12, 4, 0.35); }',
  },
  {
    id: 'cyber-neon',
    name: '사이버펑크 네온 터미널',
    description: '남보라 배경에 마젠타·시안 네온 강조색을 얹은 터미널 테마입니다.',
    baseTheme: 'nocturne',
    tokens: {
      '--bg-shell': '#07070F',
      '--bg-sidebar': '#0D0D1C',
      '--bg-stage': '#11112A',
      '--bg-card': '#181838',
      '--bg-elevated': '#20204A',
      '--bg-terminal': '#06060D',
      '--line-hair': '#2B2B5C',
      '--line-strong': '#3D3D7A',
      '--text-primary': '#F1F0FF',
      '--text-secondary': '#B7B4E8',
      '--text-muted': '#8C89C4',
      '--accent': '#FF3EA5',
      '--accent-text': '#0D0D1C',
      '--accent-soft': '#FF3EA526',
      '--st-run': '#3EE6FF',
      '--st-run-bg': '#3EE6FF26',
      '--st-done': '#4CFFB0',
      '--st-done-bg': '#4CFFB026',
      '--st-warn': '#FFD23E',
      '--st-warn-bg': '#FFD23E26',
      '--st-err': '#FF5C7A',
      '--st-err-bg': '#FF5C7A26',
      '--stage-shadow': '0px 0px 0px 1px #3D3D7A, 0px 0px 32px 0px #FF3EA533',
      '--font-ui': "'Pretendard Variable', 'Pretendard', sans-serif",
      '--font-mono': "'JetBrains Mono', 'D2Coding', monospace",
      '--fs-body': '13.5px',
      '--fs-lg': '15px',
      '--lh-body': '1.5',
      '--radius-sm': '4px',
      '--radius-md': '6px',
      '--radius-lg': '8px',
      '--radius-pill': '4px',
    },
    layout: { density: 'compact', sidebarPosition: 'left', chatStyle: 'terminal', railStyle: 'icons', officeBackdrop: 'ambient' },
    customCss:
      '[data-custom-theme="active"] .stage { background-image: radial-gradient(circle at 20% 0%, #2A1B4D 0%, #0B0B18 60%); }\n' +
      '[data-custom-theme="active"] .card { box-shadow: 0 0 18px rgba(255, 62, 165, 0.25); }',
  },
  {
    id: 'apple-glass',
    name: '미니멀 라이트 글래스',
    description: '밝고 깔끔한 라이트 테마에 반투명 유리 카드 느낌을 더했습니다.',
    baseTheme: 'paper',
    tokens: {
      '--bg-shell': '#EEF1F5',
      '--bg-sidebar': '#F7F9FC',
      '--bg-stage': '#FFFFFF',
      '--bg-card': '#F5F7FA',
      '--bg-elevated': '#E9EEF4',
      '--bg-terminal': '#F2F5F9',
      '--line-hair': '#E1E6EE',
      '--line-strong': '#CBD3E0',
      '--text-primary': '#111827',
      '--text-secondary': '#4B5563',
      '--text-muted': '#6B7280',
      '--accent': '#0071E3',
      '--accent-text': '#FFFFFF',
      '--accent-soft': '#0071E31A',
      '--st-run': '#2563EB',
      '--st-run-bg': '#2563EB1A',
      '--st-done': '#15803D',
      '--st-done-bg': '#15803D1A',
      '--st-warn': '#B45309',
      '--st-warn-bg': '#B453091A',
      '--st-err': '#DC2626',
      '--st-err-bg': '#DC26261A',
      '--stage-shadow': '0px 0px 0px 1px #E1E6EE, 0px 10px 30px 0px #0F172A14',
      '--font-ui': "'Pretendard Variable', 'Pretendard', -apple-system, sans-serif",
      '--font-mono': "'JetBrains Mono', 'D2Coding', monospace",
      '--fs-body': '14px',
      '--fs-lg': '16px',
      '--lh-body': '1.6',
      '--radius-sm': '8px',
      '--radius-md': '12px',
      '--radius-lg': '16px',
      '--radius-pill': '999px',
    },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'clean', railStyle: 'minimal', officeBackdrop: 'glass' },
    customCss:
      '[data-custom-theme="active"] .card { background-image: linear-gradient(135deg, #FFFFFF 0%, #F4F6F9 100%); box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08); }\n' +
      '[data-custom-theme="active"] .stage { backdrop-filter: blur(18px); }',
  },
  {
    id: 'forest-ink',
    name: '깊은 숲 잉크',
    description: '짙은 숲초록 바탕에 차분한 민트 강조색을 쓴 잉크 테마입니다.',
    baseTheme: 'nocturne',
    tokens: {
      '--bg-shell': '#0E1512',
      '--bg-sidebar': '#121C17',
      '--bg-stage': '#16221C',
      '--bg-card': '#1C2B23',
      '--bg-elevated': '#23362C',
      '--bg-terminal': '#0A110E',
      '--line-hair': '#2A4034',
      '--line-strong': '#3A5647',
      '--text-primary': '#EAF3EC',
      '--text-secondary': '#A7C0B1',
      '--text-muted': '#7F9A8A',
      '--accent': '#7FC8A9',
      '--accent-text': '#0E1512',
      '--accent-soft': '#7FC8A926',
      '--st-run': '#6FA8DC',
      '--st-run-bg': '#6FA8DC26',
      '--st-done': '#8FD6A5',
      '--st-done-bg': '#8FD6A526',
      '--st-warn': '#E3B979',
      '--st-warn-bg': '#E3B97926',
      '--st-err': '#E07A72',
      '--st-err-bg': '#E07A7226',
      '--stage-shadow': '0px 0px 0px 1px #2A4034, 0px 10px 28px 0px #00000073',
      '--font-ui': "'Pretendard Variable', 'Pretendard', sans-serif",
      '--font-mono': "'JetBrains Mono', 'D2Coding', monospace",
      '--fs-body': '13.5px',
      '--fs-lg': '15px',
      '--lh-body': '1.55',
      '--radius-sm': '6px',
      '--radius-md': '8px',
      '--radius-lg': '10px',
      '--radius-pill': '999px',
    },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'clean', railStyle: 'icons', officeBackdrop: 'ambient' },
    customCss:
      '[data-custom-theme="active"] .stage { background-image: linear-gradient(160deg, #12231C 0%, #0C1713 100%); }\n' +
      '[data-custom-theme="active"] .card { border-color: #2C4A3B; }',
  },
  {
    id: 'midnight-studio',
    name: '미드나잇 스튜디오',
    description: '깊은 남색 배경에 부드러운 인디고 강조색을 쓴 기본 스튜디오 테마입니다.',
    baseTheme: 'nocturne',
    tokens: {
      '--bg-shell': '#0B0C14',
      '--bg-sidebar': '#10121E',
      '--bg-stage': '#151828',
      '--bg-card': '#1C2034',
      '--bg-elevated': '#252A42',
      '--bg-terminal': '#08090F',
      '--line-hair': '#2A2F4A',
      '--line-strong': '#3B4263',
      '--text-primary': '#EEF0FF',
      '--text-secondary': '#B0B6D6',
      '--text-muted': '#878DB0',
      '--accent': '#8B9BFF',
      '--accent-text': '#0B0C14',
      '--accent-soft': '#8B9BFF26',
      '--st-run': '#6EC1FF',
      '--st-run-bg': '#6EC1FF26',
      '--st-done': '#63D9A6',
      '--st-done-bg': '#63D9A626',
      '--st-warn': '#F2B36B',
      '--st-warn-bg': '#F2B36B26',
      '--st-err': '#F0737C',
      '--st-err-bg': '#F0737C26',
      '--stage-shadow': '0px 0px 0px 1px #2A2F4A, 0px 12px 28px 0px #00000080',
      '--font-ui': "'Pretendard Variable', 'Pretendard', sans-serif",
      '--font-mono': "'JetBrains Mono', 'D2Coding', monospace",
      '--fs-body': '13.5px',
      '--fs-lg': '15px',
      '--lh-body': '1.5',
      '--radius-sm': '6px',
      '--radius-md': '8px',
      '--radius-lg': '12px',
      '--radius-pill': '999px',
    },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'card', railStyle: 'pill', officeBackdrop: 'default' },
    customCss:
      '[data-custom-theme="active"] .stage { background-image: radial-gradient(circle at 80% 10%, #1E2247 0%, #0D0F1A 65%); }\n' +
      '[data-custom-theme="active"] .card { box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45); }',
  },
  {
    id: 'retro-paper',
    name: '빈티지 에디토리얼 페이퍼',
    description: '크림색 종이 질감과 잉크색 글꼴, 각진 모서리의 빈티지 테마입니다.',
    baseTheme: 'paper',
    tokens: {
      '--bg-shell': '#EDE4D3',
      '--bg-sidebar': '#F6EFE2',
      '--bg-stage': '#FBF6EC',
      '--bg-card': '#F3EBDD',
      '--bg-elevated': '#E7DCC8',
      '--bg-terminal': '#F1E9DA',
      '--line-hair': '#D8C9AE',
      '--line-strong': '#BFAE91',
      '--text-primary': '#2B2118',
      '--text-secondary': '#5B4B3A',
      '--text-muted': '#7A6A56',
      '--accent': '#B5532A',
      '--accent-text': '#FBF6EC',
      '--accent-soft': '#B5532A1F',
      '--st-run': '#2F6F8F',
      '--st-run-bg': '#2F6F8F1A',
      '--st-done': '#4B7F3A',
      '--st-done-bg': '#4B7F3A1A',
      '--st-warn': '#B26A14',
      '--st-warn-bg': '#B26A141A',
      '--st-err': '#A83232',
      '--st-err-bg': '#A832321A',
      '--stage-shadow': '0px 0px 0px 1px #D8C9AE, 0px 6px 20px 0px #2B211814',
      '--font-ui': "'Pretendard Variable', 'Pretendard', sans-serif",
      '--font-mono': "'D2Coding', 'Consolas', monospace",
      '--fs-body': '14px',
      '--fs-lg': '16px',
      '--lh-body': '1.6',
      '--radius-sm': '2px',
      '--radius-md': '4px',
      '--radius-lg': '6px',
      '--radius-pill': '4px',
    },
    layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'clean', railStyle: 'minimal', officeBackdrop: 'minimal' },
    customCss:
      '[data-custom-theme="active"] .stage { background-image: linear-gradient(180deg, #FBF6EC 0%, #F3EBDD 100%); }\n' +
      '[data-custom-theme="active"] .card { border-radius: 4px; border-color: #D8C9AE; }',
  },
];

function buildPresetPack(seed: PresetSeed): CustomThemePack {
  const result = sanitizeCustomThemePack(
    {
      version: 1,
      id: seed.id,
      name: seed.name,
      description: seed.description,
      baseTheme: seed.baseTheme,
      scope: 'global',
      tokens: seed.tokens,
      layout: seed.layout,
      customCss: seed.customCss,
      enabledTiers: { tokens: true, customCss: true, layout: true },
      updatedAt: PRESET_BUILT_AT,
    },
    { permissionMode: 'full-access', requestedScope: 'global', now: PRESET_BUILT_AT },
  );
  if (!result.pack) throw new Error(`프리셋 생성 실패: ${seed.id}`);
  return result.pack;
}

/** 6종 완성 스타터 프리셋(1안+2안+3안 조합, 새니타이저 무경고 통과). */
export const STARTER_THEME_PRESETS: readonly CustomThemePack[] = SEEDS.map(buildPresetPack);

export interface MoodGenerateOptions {
  readonly permissionMode: PermissionModeLike;
  readonly requestedScope: CustomThemeScope;
  readonly projectId?: string;
  readonly currentPack?: CustomThemePack | null;
  readonly now?: string;
}

interface MoodRule {
  readonly presetId: string;
  readonly pattern: RegExp;
}

function pickPreset(moodText: string): CustomThemePack {
  // 가장 구체적인(인덱스 앞선) 규칙 우선. 단, '미니멀' 같은 공통 단어만으로 밝은 테마가 이겨
  // '미드나잇 스튜디오 미니멀'의 다크 의도가 꺾이지 않도록 '밝/라이트/화이트/애플'은 보조 규칙을 쓴다.
  const strong: readonly MoodRule[] = [
    { presetId: 'warm-cafe', pattern: /카페|따뜻|커피|브라운|포근|아늑|warm|cafe|coffee|cozy/i },
    { presetId: 'cyber-neon', pattern: /사이버|네온|펑크|cyber|neon|punk|glow/i },
    { presetId: 'forest-ink', pattern: /숲|포레스트|잉크|자연|녹색|forest|nature|green|ink/i },
    { presetId: 'retro-paper', pattern: /빈티지|레트로|종이|페이퍼|신문|vintage|retro|paper|editorial|에디토리얼/i },
    { presetId: 'midnight-studio', pattern: /미드나잇|자정|밤|다크|어둡|스튜디오|midnight|night|dark|studio|indigo/i },
    { presetId: 'apple-glass', pattern: /애플|밝|라이트|화이트|미니멀|깔끔|apple|light|minimal|clean|white|glass|글래스/i },
  ];
  for (const rule of strong) {
    if (rule.pattern.test(moodText)) {
      const found = STARTER_THEME_PRESETS.find((preset) => preset.id === rule.presetId);
      if (found) return found;
    }
  }
  const fallbackId = /밝|light|화이트|white/i.test(moodText) ? 'apple-glass' : 'midnight-studio';
  return STARTER_THEME_PRESETS.find((preset) => preset.id === fallbackId) ?? STARTER_THEME_PRESETS[0]!;
}

function layoutDirective(moodText: string): CustomThemeLayout {
  const layout: {
    density?: 'compact' | 'comfortable' | 'spacious';
    sidebarPosition?: 'left' | 'right';
    chatStyle?: 'clean' | 'bubble' | 'card' | 'terminal';
    railStyle?: 'icons' | 'pill' | 'minimal';
    officeBackdrop?: 'default' | 'ambient' | 'glass' | 'minimal';
  } = {};
  if (/컴팩트|촘촘|빽빽|작게|compact|dense|tight/i.test(moodText)) layout.density = 'compact';
  else if (/여유|넓|시원|spacious|roomy|wide/i.test(moodText)) layout.density = 'spacious';
  if (/오른쪽|우측|right/i.test(moodText)) layout.sidebarPosition = 'right';
  else if (/왼쪽|좌측|left/i.test(moodText)) layout.sidebarPosition = 'left';
  if (/터미널|terminal/i.test(moodText)) layout.chatStyle = 'terminal';
  else if (/말풍선|버블|bubble/i.test(moodText)) layout.chatStyle = 'bubble';
  else if (/카드형|card style/i.test(moodText)) layout.chatStyle = 'card';
  return layout;
}

const ZONE_KEYWORDS: readonly { readonly zone: ThemeBackgroundZone; readonly pattern: RegExp }[] = [
  { zone: 'sidebar', pattern: /사이드바|sidebar/i },
  { zone: 'office', pattern: /오피스|office/i },
  { zone: 'stage', pattern: /전체\s*(?:배경|무대|화면)?|무대|배경\s*전체|\bstage\b/i },
  { zone: 'chat', pattern: /채팅창|채팅\s*(?:배경|창)?|\bchat\b/i },
];

function matchBackgroundScene(moodText: string): { id: string; labelKo: string } | null {
  const lower = moodText.toLowerCase();
  for (const scene of BUILTIN_BACKGROUND_SCENES) {
    const hit = scene.keywords.some((keyword) => lower.includes(keyword.toLowerCase()));
    if (hit) return { id: scene.id, labelKo: scene.labelKo };
  }
  return null;
}

function matchBackgroundZone(moodText: string): ThemeBackgroundZone {
  for (const rule of ZONE_KEYWORDS) {
    if (rule.pattern.test(moodText)) return rule.zone;
  }
  return 'chat';
}

function backgroundDirective(moodText: string): CustomThemeBackgrounds | undefined {
  if (!/배경|backdrop|background/i.test(moodText)) return undefined;
  const scene = matchBackgroundScene(moodText);
  if (!scene) return undefined;
  const zone = matchBackgroundZone(moodText);
  return {
    [zone]: {
      source: 'preset-svg',
      presetId: scene.id,
      label: scene.labelKo,
      opacity: 0.35,
      blurPx: 0,
      scrimOpacity: 0.4,
      fit: 'cover',
    },
  };
}

/** 느낌 한 줄을 분석해 즉시 적용 가능한 1+2+3안 테마팩을 오프라인 합성한다. */
export function generateThemeFromMood(moodText: string, options: MoodGenerateOptions): CustomThemePack {
  const mood = moodText.trim();
  const preset = pickPreset(mood);
  const directive = layoutDirective(mood);
  const bgDirective = backgroundDirective(mood);
  const mergedBackgrounds = bgDirective
    ? { ...(options.currentPack?.backgrounds ?? {}), ...bgDirective }
    : options.currentPack?.backgrounds;
  const current = options.currentPack ?? null;
  const now = options.now ?? new Date().toISOString();
  const raw = {
    version: 1,
    id: current?.id ?? `mood-${preset.id}`,
    name: mood === '' ? preset.name : `${preset.name} · 느낌 맞춤`,
    description: mood === '' ? preset.description : `느낌 요청: ${mood.slice(0, 160)}`,
    baseTheme: preset.baseTheme,
    scope: options.requestedScope,
    projectId: options.projectId,
    tokens: { ...(current?.tokens ?? {}), ...preset.tokens },
    layout: { ...(current?.layout ?? {}), ...preset.layout, ...directive },
    customCss: current?.customCss ?? preset.customCss,
    enabledTiers: current?.enabledTiers ?? { tokens: true, customCss: true, layout: true },
    ...(mergedBackgrounds !== undefined ? { backgrounds: mergedBackgrounds } : {}),
    updatedAt: now,
  };
  const result = sanitizeCustomThemePack(raw, {
    permissionMode: options.permissionMode,
    requestedScope: options.requestedScope,
    projectId: options.projectId,
    now,
  });
  if (!result.pack) throw new Error('느낌 테마 생성에 실패했습니다.');
  return result.pack;
}

export interface HeadThemePromptInput {
  readonly mode: 'full-mood' | 'section';
  readonly moodText: string;
  readonly sectionId?: ThemeSectionId;
  readonly permissionMode: PermissionModeLike;
  readonly requestedScope: CustomThemeScope;
  readonly projectId?: string;
  readonly currentPack?: CustomThemePack | null;
}

/** Head AI 세션에 보낼 `THEME-DRAFT` 응답 요청 프롬프트를 만든다. */
export function buildHeadThemePrompt(input: HeadThemePromptInput): string {
  const scopeLine = input.requestedScope === 'global'
    ? `적용 범위: 전역(global) — 요청 권한 ${input.permissionMode}.${input.permissionMode === 'full-access' ? '' : ' full-access가 아니므로 실제 적용 시 프로젝트(project) 범위로 강등됩니다.'}`
    : `적용 범위: 현재 프로젝트(project) 전용${input.projectId ? ` (projectId: ${input.projectId})` : ''}. 전역(global)은 사용하지 마세요.`;
  const sectionLine = input.mode === 'section' && input.sectionId
    ? `대상 구역: ${input.sectionId} — 이 구역에 해당하는 항목만 바꾸고 나머지는 유지하세요.`
    : '모드: 전체 느낌(full-mood) — 1안 토큰·2안 CSS·3안 레이아웃을 한 테마팩으로 제안하세요.';
  const currentLine = input.currentPack
    ? `현재 테마팩(유지 기준): ${JSON.stringify({ id: input.currentPack.id, name: input.currentPack.name, baseTheme: input.currentPack.baseTheme, scope: input.currentPack.scope, tokens: input.currentPack.tokens, layout: input.currentPack.layout, enabledTiers: input.currentPack.enabledTiers })}`
    : '현재 테마팩: 없음(새로 제안).';
  return [
    'AI 커스텀 테마 스튜디오 제안을 요청합니다.',
    `사용자 느낌 요청: ${input.moodText.trim() || '(비어 있음)'}`,
    sectionLine,
    scopeLine,
    currentLine,
    '제약: 토큰은 허용 키(--bg-*, --line-*, --text-*, --accent*, --st-*, --stage-shadow, --font-*, --fs-*, --lh-body, --radius-*)만 사용하세요.',
    '제약(2안): customCss에는 @import·@charset·url()·expression()·behavior:·javascript:·<script·</style·<link·백슬래시를 쓰지 마세요. 그라데이션 함수(linear-gradient/radial-gradient/conic-gradient)는 허용됩니다.',
    '제약(3안): layout은 density(compact|comfortable|spacious), sidebarPosition(left|right), chatStyle(clean|bubble|card|terminal), railStyle(icons|pill|minimal), officeBackdrop(default|ambient|glass|minimal) 값만 쓰세요.',
    `제약(배경): backgrounds는 ${THEME_BACKGROUND_ZONES.map((zone) => `${zone.id}(${zone.labelKo})`).join(', ')} 구역에만 쓸 수 있습니다. 각 레이어는 source("preset-svg"|"ai-svg"|"local-image"|"ai-generated-image"), opacity(0.05~0.85), blurPx(0~24), scrimOpacity(0~0.85), fit("cover"|"contain"|"watermark-br")를 가지며, preset-svg는 presetId(${BUILTIN_BACKGROUND_SCENES.map((scene) => scene.id).join('|')})를 쓰세요.`,
    '제약(배경 AI SVG): source가 "ai-svg"이면 정적 svgMarkup만 넣으세요. <script>·<foreignObject>·<iframe>·<animate*>·<set>·on* 이벤트 속성·javascript:/vbscript:·외부 href/xlink:href/url(http...)·@import·expression() 금지(최대 64KiB). 위반 SVG는 새니타이저가 차단합니다.',
    '불변식 1: 시스템 본질 기능(권한·승인·E-STOP·IPC·동작 로직)은 절대 변경 금지. 오직 시각 스타일과 배치만 조정하세요.',
    `불변식 2: 현재 필수 구성 요소 ${ESSENTIAL_UI_LANDMARKS.length}종(${ESSENTIAL_UI_LANDMARKS.map((item) => item.labelKo).join('·')})은 100% 화면에 유지하세요. 숨김·제거 금지.`,
    '제약(필수 구성 보호): 위 필수 구성 요소에 display:none·visibility:hidden·opacity:0·pointer-events:none·z-index 음수·width/height 0·transform:scale(0)로 숨기거나 클릭을 막는 CSS 규칙은 새니타이저가 차단합니다.',
    '응답 맨 마지막에 아래 형식의 단일 줄 JSON 마커를 정확히 1개 넣으세요(설명 문장 뒤에 둡니다).',
    '<!-- THEME-DRAFT: {"version":1,"id":"...","name":"...","description":"...","baseTheme":"nocturne|paper","scope":"global|project","projectId":"...","tokens":{...},"layout":{...},"customCss":"...","enabledTiers":{"tokens":true,"customCss":true,"layout":true},"backgrounds":{"chat":{"source":"preset-svg","presetId":"christmas-tree","opacity":0.35,"blurPx":0,"scrimOpacity":0.4,"fit":"cover"}},"updatedAt":"ISO-8601"} -->',
    '배경 예시(ai-svg): "backgrounds":{"chat":{"source":"ai-svg","svgMarkup":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 800 500\\">...</svg>","opacity":0.35,"blurPx":0,"scrimOpacity":0.4,"fit":"cover"}}',
  ].join('\n');
}

export interface ThemeDraftExtractOptions {
  readonly permissionMode?: PermissionModeLike;
  readonly projectId?: string;
  readonly now?: string;
}

export interface ThemeDraftExtractResult {
  readonly cleanedText: string;
  readonly draft: CustomThemePack | null;
  readonly warnings: string[];
}

/** 메시지에서 `<!-- THEME-DRAFT: {...} -->` 마커를 추출·파싱·새니타이즈한다(펜스 코드 블록 예시는 무시). */
export function extractThemeDraftFromMessage(text: string, options: ThemeDraftExtractOptions = {}): ThemeDraftExtractResult {
  const warnings: string[] = [];
  const lines = text.split('\n');
  let fenced = false;
  let markerIndex = -1;
  let jsonText = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || markerIndex >= 0) continue;
    const start = line.indexOf('<!-- THEME-DRAFT:');
    if (start < 0) continue;
    const end = line.indexOf('-->', start);
    if (end < 0) continue;
    markerIndex = i;
    jsonText = line.slice(start + '<!-- THEME-DRAFT:'.length, end).trim();
  }
  if (markerIndex < 0) return { cleanedText: text.trim(), draft: null, warnings };
  lines.splice(markerIndex, 1);
  const cleanedText = lines.join('\n').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    warnings.push('THEME-DRAFT 마커 JSON을 해석할 수 없어 무시했습니다.');
    return { cleanedText, draft: null, warnings };
  }
  const result = sanitizeCustomThemePack(parsed, {
    permissionMode: options.permissionMode ?? 'full-access',
    projectId: options.projectId,
    now: options.now,
  });
  return { cleanedText, draft: result.pack, warnings: [...warnings, ...result.warnings] };
}
