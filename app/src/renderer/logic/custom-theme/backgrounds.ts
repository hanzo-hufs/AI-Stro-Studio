/**
 * 커스텀 테마 구역별 배경 이미지·일러스트 레이어 (순수 TS · DOM/IPC 비의존).
 * - 엄격 SVG 새니타이저(스크립트·외부 참조·이벤트 속성 100% 차단)
 * - 번들 감성 일러스트 WebP 6종 정적 에셋 URL 보안 검증 + 인라인 SVG 폴백
 * - 로컬 이미지 데이터 URI 검증(PNG/JPEG/WebP만 허용)
 * - 실제 AI 이미지 생성 확장 슬롯(기본 0원 · 미등록)
 */
import { BUILTIN_SCENE_ASSET_URLS } from '../../assets/theme-scenes';
import {
  THEME_BACKGROUND_ZONES,
  type BackgroundImageGenerateRequest,
  type BackgroundImageGenerateResult,
  type BackgroundImageProviderAdapter,
  type BackgroundImageProviderId,
  type CustomThemeBackgrounds,
  type CustomThemePack,
  type ThemeBackgroundFit,
  type ThemeBackgroundLayer,
  type ThemeBackgroundSource,
  type ThemeBackgroundZone,
} from './types';

export const SVG_MAX_BYTES = 64 * 1024;
export const LOCAL_IMAGE_DATA_URL_MAX_CHARS = 4 * 1024 * 1024;

export const BG_OPACITY_RANGE = { min: 0.05, max: 0.85, fallback: 0.35 } as const;
export const BG_BLUR_PX_RANGE = { min: 0, max: 24, fallback: 0 } as const;
export const BG_SCRIM_OPACITY_RANGE = { min: 0, max: 0.85, fallback: 0.4 } as const;

const BACKGROUND_SOURCES: readonly ThemeBackgroundSource[] = [
  'preset-svg',
  'ai-svg',
  'local-image',
  'ai-generated-image',
];
const BACKGROUND_FITS: readonly ThemeBackgroundFit[] = ['cover', 'contain', 'watermark-br'];
const ZONE_ID_SET: ReadonlySet<string> = new Set(THEME_BACKGROUND_ZONES.map((zone) => zone.id));

export interface InlineSvgSanitizeResult {
  /** 안전할 때만 정규화된 `<svg>...</svg>` 문자열, 차단 시 빈 문자열. */
  readonly svg: string;
  readonly warnings: string[];
}

const SVG_DANGEROUS_TAG_RE =
  /<\s*(?:[a-z0-9_-]+:)?(?:script|foreignObject|iframe|object|embed|link|meta|base|use|animate|animateTransform|animateMotion|animateColor|set)(?=[\s/>]|$)/i;
const SVG_EVENT_ATTR_RE = /\bon[a-z]+\s*=/i;
const SVG_DANGEROUS_PROTOCOL_RE = /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i;
const SVG_XML_DECL_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const SVG_HREF_ATTR_RE = /\b(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const SVG_CSS_DANGEROUS_RE = /@import\b|expression\s*\(|behavior\s*:|-moz-binding/i;
const SVG_EXTERNAL_URL_RE = /url\s*\(\s*['"]?\s*(?:https?:|\/\/|data\s*:)/i;

function findExternalHrefViolation(svg: string): boolean {
  SVG_HREF_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SVG_HREF_ATTR_RE.exec(svg)) !== null) {
    const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    // 내부 앵커(#id)만 허용한다.
    if (!value.startsWith('#')) return true;
  }
  return false;
}

/** 인라인 SVG를 검증해 스크립트·외부 참조가 없는 정적 SVG만 통과시킨다. */
export function sanitizeInlineSvg(raw: unknown): InlineSvgSanitizeResult {
  const warnings: string[] = [];
  if (typeof raw !== 'string') {
    return { svg: '', warnings: ['SVG 입력이 문자열이 아닙니다.'] };
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { svg: '', warnings: ['SVG 입력이 비어 있습니다.'] };
  }
  if (trimmed.length > SVG_MAX_BYTES) {
    return { svg: '', warnings: [`SVG 최대 크기(${SVG_MAX_BYTES}자)를 초과해 차단했습니다.`] };
  }
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (withoutComments.length > SVG_MAX_BYTES) {
    return { svg: '', warnings: [`SVG 최대 크기(${SVG_MAX_BYTES}자)를 초과해 차단했습니다.`] };
  }
  if (!/^<svg(?:\s[^>]*)?>/i.test(withoutComments) || !/<\/svg>$/i.test(withoutComments)) {
    return { svg: '', warnings: ['SVG 루트(<svg>...</svg>) 형식이 아닙니다.'] };
  }
  if (SVG_DANGEROUS_TAG_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 위험 태그');
  }
  if (SVG_EVENT_ATTR_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 이벤트 속성(on*)');
  }
  if (SVG_DANGEROUS_PROTOCOL_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 위험 프로토콜');
  }
  if (SVG_XML_DECL_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: XML 선언');
  }
  if (findExternalHrefViolation(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 외부 href 참조');
  }
  if (SVG_EXTERNAL_URL_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 외부 url() 참조');
  }
  if (SVG_CSS_DANGEROUS_RE.test(withoutComments)) {
    warnings.push('차단된 SVG 패턴: 위험 CSS');
  }
  if (warnings.length > 0) {
    return { svg: '', warnings: [...new Set(warnings)] };
  }
  return { svg: withoutComments, warnings: [] };
}

const LOCAL_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const BUNDLED_WEBP_DATA_URL_RE = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;
const BUNDLED_LOCAL_PATH_RE = /^(?:\.\/|\/(?!\/)|assets\/)[A-Za-z0-9._/@%-]+(?:\?[A-Za-z0-9._=&%-]+)?$/;
const BUNDLED_FORBIDDEN_RE = /[\u0000-\u001F\u007F-\u009F\s'"`()<>\\;{}]|(?:^|\/)\.\.(?:\/|$)|(?:https?|javascript|vbscript):/i;

/** 로컬 번들 상대 경로(`./`, `/`, `assets/`, `data:image/webp;base64,`)만 통과시킨다. */
export function sanitizeBundledAssetUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > LOCAL_IMAGE_DATA_URL_MAX_CHARS) return null;
  if (BUNDLED_WEBP_DATA_URL_RE.test(trimmed)) return trimmed;
  if (BUNDLED_FORBIDDEN_RE.test(trimmed)) return null;
  if (trimmed.startsWith('//')) return null;
  if (BUNDLED_LOCAL_PATH_RE.test(trimmed)) return trimmed;
  return null;
}

/** 로컬 이미지 데이터 URI: PNG/JPEG/WebP base64만 통과시킨다. */
export function sanitizeLocalImageDataUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > LOCAL_IMAGE_DATA_URL_MAX_CHARS) return null;
  if (!LOCAL_IMAGE_DATA_URL_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * 새니타이즈된 SVG를 CSS `url("...")`에 안전한 data URI로 변환한다.
 * 탈출·구분자 문자(`'`, `(`, `)`, `!`, `*`)와 제어문자·백슬래시는 차단하거나 퍼센트 인코딩한다.
 */
export function svgToSafeDataUrl(sanitizedSvg: string): string | null {
  if (typeof sanitizedSvg !== 'string') return null;
  const trimmed = sanitizedSvg.trim();
  if (trimmed === '' || trimmed.length > SVG_MAX_BYTES) return null;
  // 백슬래시·백틱·NUL·CR·탭 및 개행 외 제어문자 거부
  if (/[\\`\u0000\u0001-\u0009\u000B-\u001F\u007F]/.test(trimmed)) return null;
  const encoded = encodeURIComponent(trimmed).replace(/[()'!*]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
  return `data:image/svg+xml;charset=utf-8,${encoded}`;
}

export interface BuiltinBackgroundScene {
  readonly id: string;
  readonly labelKo: string;
  readonly descriptionKo: string;
  readonly keywords: readonly string[];
  readonly assetUrl?: string;
  readonly svg: string;
}

const CHRISTMAS_TREE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="눈 내리는 크리스마스 트리">',
  '<defs>',
  '<linearGradient id="ctSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#060b1c"/><stop offset="0.65" stop-color="#14264a"/><stop offset="1" stop-color="#263f6b"/></linearGradient>',
  '<linearGradient id="ctGround" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8f1ff"/><stop offset="1" stop-color="#9db8d9"/></linearGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#ctSky)"/>',
  '<circle cx="120" cy="80" r="1.8" fill="#ffffff" opacity="0.9"/>',
  '<circle cx="210" cy="140" r="1.2" fill="#ffffff" opacity="0.7"/>',
  '<circle cx="640" cy="70" r="2" fill="#fff7d6" opacity="0.9"/>',
  '<circle cx="710" cy="160" r="1.4" fill="#ffffff" opacity="0.8"/>',
  '<circle cx="560" cy="110" r="1.2" fill="#ffffff" opacity="0.7"/>',
  '<circle cx="330" cy="60" r="1.4" fill="#ffffff" opacity="0.75"/>',
  '<circle cx="90" cy="220" r="1.1" fill="#ffffff" opacity="0.6"/>',
  '<path d="M0 420 C160 395 300 425 420 415 C560 404 690 400 800 420 L800 500 L0 500 Z" fill="url(#ctGround)"/>',
  '<rect x="382" y="392" width="36" height="46" rx="4" fill="#5a3a22"/>',
  '<polygon points="400,120 520,300 280,300" fill="#0f5132"/>',
  '<polygon points="400,200 555,372 245,372" fill="#137a45"/>',
  '<polygon points="400,285 590,440 210,440" fill="#0f6b3c"/>',
  '<polygon points="400,120 440,190 360,190" fill="#1f8a52" opacity="0.7"/>',
  '<path d="M400 70 L412 96 L440 100 L420 118 L426 146 L400 132 L374 146 L380 118 L360 100 L388 96 Z" fill="#ffd84d"/>',
  '<circle cx="440" cy="270" r="8" fill="#ff5a5f"/>',
  '<circle cx="360" cy="255" r="7" fill="#ffd84d"/>',
  '<circle cx="400" cy="330" r="8" fill="#5ad1ff"/>',
  '<circle cx="470" cy="360" r="7" fill="#ff8fd1"/>',
  '<circle cx="330" cy="365" r="7" fill="#ffd84d"/>',
  '<circle cx="400" cy="405" r="9" fill="#ff5a5f"/>',
  '<circle cx="465" cy="425" r="6" fill="#5ad1ff"/>',
  '<circle cx="335" cy="425" r="6" fill="#ff8fd1"/>',
  '<path d="M300 230 Q400 262 500 230" fill="none" stroke="#ffe9a6" stroke-width="2" opacity="0.8"/>',
  '<path d="M262 340 Q400 378 538 340" fill="none" stroke="#ffe9a6" stroke-width="2" opacity="0.8"/>',
  '<g fill="#ffffff">',
  '<circle cx="150" cy="120" r="3"/><circle cx="180" cy="260" r="2.4"/><circle cx="110" cy="340" r="3"/>',
  '<circle cx="260" cy="180" r="2.2"/><circle cx="600" cy="210" r="2.6"/><circle cx="660" cy="120" r="3"/>',
  '<circle cx="720" cy="300" r="2.2"/><circle cx="560" cy="300" r="2"/><circle cx="230" cy="420" r="2.6"/>',
  '<circle cx="620" cy="440" r="2.4"/><circle cx="80" cy="160" r="2"/><circle cx="500" cy="160" r="2"/>',
  '</g>',
  '<g fill="#fff7d6" opacity="0.9">',
  '<rect x="92" y="438" width="34" height="24" rx="3"/><rect x="112" y="458" width="48" height="28" rx="3"/>',
  '<rect x="650" y="432" width="40" height="28" rx="3"/><rect x="688" y="456" width="52" height="30" rx="3"/>',
  '</g>',
  '<path d="M109 438 L109 452 L92 452 Z" fill="#c0392b"/><path d="M676 432 L676 448 L650 448 Z" fill="#c0392b"/>',
  '</svg>',
].join('');

const HAN_RIVER_BRIDGE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="노을과 야경이 번지는 한강 철교">',
  '<defs>',
  '<linearGradient id="hbSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1036"/><stop offset="0.45" stop-color="#7a2f5a"/><stop offset="0.75" stop-color="#ef7a4d"/><stop offset="1" stop-color="#ffcf7a"/></linearGradient>',
  '<linearGradient id="hbRiver" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb867"/><stop offset="0.35" stop-color="#a4517a"/><stop offset="1" stop-color="#1c1740"/></linearGradient>',
  '<radialGradient id="hbSun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff3c4"/><stop offset="0.6" stop-color="#ffc15e"/><stop offset="1" stop-color="#ff8a3d" stop-opacity="0"/></radialGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#hbSky)"/>',
  '<circle cx="560" cy="250" r="90" fill="url(#hbSun)"/>',
  '<circle cx="560" cy="250" r="34" fill="#fff0c2"/>',
  '<g fill="#241a3d" opacity="0.85">',
  '<rect x="40" y="248" width="34" height="62"/><rect x="82" y="226" width="28" height="84"/><rect x="118" y="256" width="40" height="54"/>',
  '<rect x="170" y="236" width="30" height="74"/><rect x="210" y="262" width="46" height="48"/><rect x="270" y="244" width="26" height="66"/>',
  '<rect x="610" y="252" width="36" height="58"/><rect x="654" y="232" width="30" height="78"/><rect x="692" y="246" width="42" height="64"/>',
  '<rect x="742" y="222" width="34" height="88"/>',
  '</g>',
  '<g fill="#ffd98a" opacity="0.9">',
  '<rect x="50" y="262" width="5" height="6"/><rect x="66" y="280" width="5" height="6"/><rect x="94" y="240" width="5" height="6"/>',
  '<rect x="132" y="270" width="5" height="6"/><rect x="182" y="252" width="5" height="6"/><rect x="224" y="276" width="5" height="6"/>',
  '<rect x="624" y="266" width="5" height="6"/><rect x="668" y="248" width="5" height="6"/><rect x="706" y="262" width="5" height="6"/>',
  '<rect x="756" y="240" width="5" height="6"/>',
  '</g>',
  '<rect x="0" y="310" width="800" height="190" fill="url(#hbRiver)"/>',
  '<g fill="#1b1636">',
  '<rect x="0" y="296" width="800" height="14"/>',
  '<rect x="60" y="332" width="20" height="84"/><rect x="200" y="332" width="20" height="84"/><rect x="340" y="332" width="20" height="84"/>',
  '<rect x="480" y="332" width="20" height="84"/><rect x="620" y="332" width="20" height="84"/><rect x="740" y="332" width="20" height="84"/>',
  '<path d="M0 310 L800 310 L800 296 L0 296 Z"/>',
  '</g>',
  '<path d="M0 296 Q170 190 340 296" fill="none" stroke="#0f0c24" stroke-width="10"/>',
  '<path d="M170 296 Q340 190 510 296" fill="none" stroke="#0f0c24" stroke-width="10"/>',
  '<path d="M340 296 Q510 190 680 296" fill="none" stroke="#0f0c24" stroke-width="10"/>',
  '<path d="M0 296 L800 296" stroke="#0f0c24" stroke-width="8"/>',
  '<g stroke="#0f0c24" stroke-width="3">',
  '<line x1="0" y1="252" x2="800" y2="252"/>',
  '<line x1="50" y1="252" x2="50" y2="290"/><line x1="120" y1="252" x2="120" y2="290"/><line x1="190" y1="252" x2="190" y2="290"/>',
  '<line x1="260" y1="252" x2="260" y2="290"/><line x1="330" y1="252" x2="330" y2="290"/><line x1="400" y1="252" x2="400" y2="290"/>',
  '<line x1="470" y1="252" x2="470" y2="290"/><line x1="540" y1="252" x2="540" y2="290"/><line x1="610" y1="252" x2="610" y2="290"/>',
  '<line x1="680" y1="252" x2="680" y2="290"/><line x1="750" y1="252" x2="750" y2="290"/>',
  '</g>',
  '<g fill="#fff2c0">',
  '<circle cx="50" cy="248" r="3"/><circle cx="120" cy="248" r="3"/><circle cx="190" cy="248" r="3"/><circle cx="260" cy="248" r="3"/>',
  '<circle cx="330" cy="248" r="3"/><circle cx="400" cy="248" r="3"/><circle cx="470" cy="248" r="3"/><circle cx="540" cy="248" r="3"/>',
  '<circle cx="610" cy="248" r="3"/><circle cx="680" cy="248" r="3"/><circle cx="750" cy="248" r="3"/>',
  '</g>',
  '<g opacity="0.55">',
  '<rect x="528" y="330" width="64" height="6" rx="3" fill="#ffd98a"/>',
  '<rect x="512" y="350" width="96" height="5" rx="2.5" fill="#ffc46b"/>',
  '<rect x="536" y="370" width="48" height="4" rx="2" fill="#ffd98a"/>',
  '<rect x="520" y="392" width="82" height="4" rx="2" fill="#ff9a5a"/>',
  '<rect x="546" y="416" width="36" height="3" rx="1.5" fill="#ffd98a"/>',
  '</g>',
  '<g opacity="0.35" stroke="#ffcf7a" stroke-width="2">',
  '<line x1="70" y1="360" x2="180" y2="360"/><line x1="240" y1="410" x2="400" y2="410"/><line x1="620" y1="430" x2="760" y2="430"/>',
  '<line x1="110" y1="450" x2="260" y2="450"/><line x1="420" y1="466" x2="600" y2="466"/>',
  '</g>',
  '<path d="M0 480 C120 468 220 488 340 478 C460 468 560 486 690 476 C740 472 780 474 800 478 L800 500 L0 500 Z" fill="#141030"/>',
  '</svg>',
].join('');

const RAINY_WINDOW_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="비 오는 밤 창가">',
  '<defs>',
  '<linearGradient id="rwBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#070d1c"/><stop offset="1" stop-color="#13223b"/></linearGradient>',
  '<linearGradient id="rwGlass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b3152"/><stop offset="1" stop-color="#0d1a30"/></linearGradient>',
  '<radialGradient id="rwGlow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffd27a" stop-opacity="0.85"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#rwBg)"/>',
  '<rect x="120" y="50" width="560" height="390" rx="10" fill="url(#rwGlass)" stroke="#2c3f5c" stroke-width="10"/>',
  '<line x1="400" y1="50" x2="400" y2="440" stroke="#2c3f5c" stroke-width="8"/>',
  '<line x1="120" y1="245" x2="680" y2="245" stroke="#2c3f5c" stroke-width="8"/>',
  '<circle cx="250" cy="170" r="70" fill="url(#rwGlow)"/>',
  '<circle cx="250" cy="170" r="20" fill="#ffe6a8" opacity="0.9"/>',
  '<circle cx="520" cy="190" r="56" fill="url(#rwGlow)"/>',
  '<circle cx="520" cy="190" r="14" fill="#ffd27a" opacity="0.85"/>',
  '<circle cx="330" cy="350" r="44" fill="url(#rwGlow)"/>',
  '<circle cx="640" cy="350" r="52" fill="url(#rwGlow)"/>',
  '<g stroke="#a8c8f0" stroke-width="1.6" opacity="0.55">',
  '<line x1="150" y1="90" x2="136" y2="160"/><line x1="200" y1="120" x2="184" y2="200"/><line x1="270" y1="80" x2="258" y2="140"/>',
  '<line x1="330" y1="150" x2="316" y2="230"/><line x1="360" y1="280" x2="346" y2="360"/><line x1="170" y1="270" x2="158" y2="340"/>',
  '<line x1="440" y1="100" x2="428" y2="170"/><line x1="500" y1="140" x2="486" y2="220"/><line x1="590" y1="90" x2="578" y2="150"/>',
  '<line x1="640" y1="170" x2="626" y2="250"/><line x1="460" y1="300" x2="448" y2="370"/><line x1="560" y1="280" x2="548" y2="350"/>',
  '<line x1="610" y1="320" x2="596" y2="400"/><line x1="230" y1="300" x2="218" y2="380"/><line x1="660" y1="300" x2="648" y2="380"/>',
  '</g>',
  '<g fill="#cfe2ff" opacity="0.8">',
  '<circle cx="160" cy="180" r="3"/><circle cx="240" cy="120" r="2.4"/><circle cx="305" cy="210" r="2.8"/>',
  '<circle cx="355" cy="120" r="2.4"/><circle cx="430" cy="200" r="3"/><circle cx="480" cy="110" r="2.4"/>',
  '<circle cx="585" cy="210" r="2.8"/><circle cx="628" cy="130" r="2.4"/><circle cx="470" cy="380" r="2.8"/>',
  '<circle cx="600" cy="390" r="2.4"/><circle cx="190" cy="390" r="2.6"/><circle cx="340" cy="400" r="2.4"/>',
  '</g>',
  '<rect x="100" y="440" width="600" height="18" rx="4" fill="#22344f"/>',
  '<rect x="0" y="458" width="800" height="42" fill="#0a1322"/>',
  '<path d="M712 120 C736 120 752 136 752 158 L752 220 L776 220 L776 232 L688 232 L688 220 L712 220 L712 158 C712 136 728 120 732 120 Z" fill="#0b1324" opacity="0.85"/>',
  '</svg>',
].join('');

const WARM_CAFE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="따뜻한 카페 창밖 풍경">',
  '<defs>',
  '<linearGradient id="wcWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b1d14"/><stop offset="1" stop-color="#1a110b"/></linearGradient>',
  '<linearGradient id="wcView" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb86b"/><stop offset="0.6" stop-color="#f29b5a"/><stop offset="1" stop-color="#7a4a34"/></linearGradient>',
  '<radialGradient id="wcLamp" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffe2a8" stop-opacity="0.95"/><stop offset="1" stop-color="#ffb45a" stop-opacity="0"/></radialGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#wcWall)"/>',
  '<rect x="110" y="70" width="580" height="300" rx="8" fill="url(#wcView)" stroke="#4a3220" stroke-width="12"/>',
  '<line x1="400" y1="70" x2="400" y2="370" stroke="#4a3220" stroke-width="8"/>',
  '<g fill="#5c3b24" opacity="0.75">',
  '<rect x="150" y="250" width="54" height="120"/><rect x="214" y="220" width="44" height="150"/><rect x="270" y="262" width="58" height="108"/>',
  '<rect x="450" y="238" width="50" height="132"/><rect x="512" y="210" width="44" height="160"/><rect x="568" y="256" width="60" height="114"/>',
  '</g>',
  '<g fill="#ffe3a1" opacity="0.75">',
  '<rect x="162" y="270" width="8" height="10"/><rect x="228" y="240" width="8" height="10"/><rect x="290" y="280" width="8" height="10"/>',
  '<rect x="464" y="256" width="8" height="10"/><rect x="526" y="228" width="8" height="10"/><rect x="590" y="274" width="8" height="10"/>',
  '</g>',
  '<circle cx="250" cy="40" r="80" fill="url(#wcLamp)"/><circle cx="250" cy="40" r="16" fill="#ffe9bd"/>',
  '<circle cx="560" cy="40" r="80" fill="url(#wcLamp)"/><circle cx="560" cy="40" r="16" fill="#ffe9bd"/>',
  '<line x1="250" y1="0" x2="250" y2="26" stroke="#3a2618" stroke-width="3"/>',
  '<line x1="560" y1="0" x2="560" y2="26" stroke="#3a2618" stroke-width="3"/>',
  '<rect x="0" y="400" width="800" height="100" fill="#24170f"/>',
  '<rect x="270" y="410" width="260" height="14" rx="6" fill="#5a3b25"/>',
  '<rect x="300" y="424" width="12" height="70" fill="#3a2618"/><rect x="488" y="424" width="12" height="70" fill="#3a2618"/>',
  '<path d="M368 356 L432 356 L422 410 L378 410 Z" fill="#f2e2c9"/>',
  '<path d="M432 366 C456 366 456 396 432 396" fill="none" stroke="#f2e2c9" stroke-width="7"/>',
  '<ellipse cx="400" cy="356" rx="32" ry="7" fill="#6b4226"/>',
  '<g fill="none" stroke="#f7e6cd" stroke-width="3" opacity="0.7">',
  '<path d="M384 340 C378 326 392 318 386 304"/><path d="M400 336 C394 322 408 312 402 298"/><path d="M416 340 C410 326 424 318 418 304"/>',
  '</g>',
  '<path d="M80 500 L80 300 C80 280 96 266 112 266 C128 266 144 280 144 300 L144 500 Z" fill="#3b281b"/>',
  '<g fill="#5a8f4a"><ellipse cx="100" cy="250" rx="26" ry="40"/><ellipse cx="128" cy="268" rx="22" ry="34"/><ellipse cx="84" cy="286" rx="20" ry="28"/></g>',
  '<path d="M112 300 Q112 340 104 360" fill="none" stroke="#4a7a3e" stroke-width="4"/>',
  '</svg>',
].join('');

const STARRY_COSMOS_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="별빛 은하수">',
  '<defs>',
  '<linearGradient id="scSpace" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#040615"/><stop offset="0.5" stop-color="#0d1238"/><stop offset="1" stop-color="#1e1650"/></linearGradient>',
  '<linearGradient id="scMilky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fa8ff" stop-opacity="0"/><stop offset="0.5" stop-color="#b7c6ff" stop-opacity="0.5"/><stop offset="1" stop-color="#ffb8e8" stop-opacity="0"/></linearGradient>',
  '<radialGradient id="scMoon" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fffbe8"/><stop offset="1" stop-color="#ffe9a8"/></radialGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#scSpace)"/>',
  '<g transform="rotate(-24 400 250)">',
  '<ellipse cx="400" cy="250" rx="520" ry="80" fill="url(#scMilky)"/>',
  '<ellipse cx="400" cy="250" rx="440" ry="44" fill="url(#scMilky)" opacity="0.75"/>',
  '</g>',
  '<g fill="#ffffff">',
  '<circle cx="70" cy="60" r="2.2"/><circle cx="140" cy="120" r="1.4"/><circle cx="220" cy="50" r="1.8"/><circle cx="300" cy="110" r="1.2"/>',
  '<circle cx="360" cy="40" r="2"/><circle cx="430" cy="90" r="1.4"/><circle cx="510" cy="60" r="1.8"/><circle cx="590" cy="120" r="1.2"/>',
  '<circle cx="660" cy="40" r="2.4"/><circle cx="740" cy="100" r="1.6"/><circle cx="90" cy="200" r="1.4"/><circle cx="170" cy="260" r="2"/>',
  '<circle cx="240" cy="200" r="1.2"/><circle cx="310" cy="290" r="1.8"/><circle cx="390" cy="240" r="1.4"/><circle cx="460" cy="320" r="2"/>',
  '<circle cx="540" cy="230" r="1.2"/><circle cx="620" cy="300" r="1.8"/><circle cx="700" cy="240" r="1.4"/><circle cx="760" cy="330" r="2.2"/>',
  '<circle cx="60" cy="360" r="1.8"/><circle cx="140" cy="430" r="1.4"/><circle cx="220" cy="380" r="2"/><circle cx="290" cy="460" r="1.2"/>',
  '<circle cx="370" cy="400" r="1.6"/><circle cx="450" cy="470" r="2.2"/><circle cx="530" cy="410" r="1.4"/><circle cx="610" cy="460" r="1.8"/>',
  '<circle cx="690" cy="400" r="1.2"/><circle cx="770" cy="450" r="1.6"/>',
  '</g>',
  '<g fill="#ffe9a8">',
  '<circle cx="150" cy="80" r="3"/><circle cx="470" cy="150" r="2.8"/><circle cx="680" cy="180" r="3.2"/><circle cx="250" cy="330" r="2.6"/>',
  '<circle cx="580" cy="360" r="3"/><circle cx="110" cy="320" r="2.8"/><circle cx="720" cy="420" r="2.6"/>',
  '</g>',
  '<circle cx="640" cy="110" r="42" fill="url(#scMoon)"/>',
  '<circle cx="660" cy="98" r="36" fill="#050818"/>',
  '<circle cx="200" cy="150" r="30" fill="#6a7dff" opacity="0.16"/>',
  '<circle cx="200" cy="150" r="16" fill="#8fa4ff" opacity="0.7"/>',
  '<path d="M120 180 Q160 150 200 150" fill="none" stroke="#8fa4ff" stroke-width="2" opacity="0.5"/>',
  '<path d="M0 500 C180 470 330 492 500 478 C640 466 730 484 800 474 L800 500 Z" fill="#05060f"/>',
  '</svg>',
].join('');

const SUNSET_OCEAN_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" role="img" aria-label="붉은 노을 바다">',
  '<defs>',
  '<linearGradient id="soSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a0d28"/><stop offset="0.4" stop-color="#a3263e"/><stop offset="0.75" stop-color="#ef6a3a"/><stop offset="1" stop-color="#ffc66b"/></linearGradient>',
  '<linearGradient id="soSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9a52"/><stop offset="0.35" stop-color="#c2434a"/><stop offset="1" stop-color="#2a1236"/></linearGradient>',
  '<radialGradient id="soSun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff2b8"/><stop offset="0.55" stop-color="#ffb24d"/><stop offset="1" stop-color="#ff6a3a" stop-opacity="0"/></radialGradient>',
  '</defs>',
  '<rect width="800" height="500" fill="url(#soSky)"/>',
  '<circle cx="400" cy="300" r="150" fill="url(#soSun)"/>',
  '<circle cx="400" cy="300" r="74" fill="#fff0b3"/>',
  '<g fill="#3a1430" opacity="0.65">',
  '<ellipse cx="180" cy="120" rx="90" ry="14"/><ellipse cx="250" cy="150" rx="60" ry="10"/>',
  '<ellipse cx="620" cy="90" rx="110" ry="14"/><ellipse cx="560" cy="130" rx="70" ry="10"/>',
  '</g>',
  '<rect x="0" y="300" width="800" height="200" fill="url(#soSea)"/>',
  '<rect x="0" y="298" width="800" height="4" fill="#ffd98a" opacity="0.8"/>',
  '<g fill="#ffe29a">',
  '<rect x="370" y="312" width="60" height="5" rx="2.5" opacity="0.9"/>',
  '<rect x="350" y="328" width="100" height="5" rx="2.5" opacity="0.8"/>',
  '<rect x="376" y="346" width="48" height="4" rx="2" opacity="0.75"/>',
  '<rect x="340" y="364" width="120" height="5" rx="2.5" opacity="0.65"/>',
  '<rect x="364" y="386" width="72" height="4" rx="2" opacity="0.6"/>',
  '<rect x="330" y="410" width="140" height="5" rx="2.5" opacity="0.5"/>',
  '<rect x="358" y="438" width="84" height="4" rx="2" opacity="0.42"/>',
  '<rect x="386" y="468" width="28" height="4" rx="2" opacity="0.35"/>',
  '</g>',
  '<g fill="none" stroke="#ffd0a0" stroke-width="2" opacity="0.4">',
  '<path d="M0 350 Q80 342 160 350 Q240 358 320 350"/><path d="M480 350 Q560 342 640 350 Q720 358 800 350"/>',
  '<path d="M0 400 Q100 390 200 400 Q300 410 400 400 Q500 390 600 400 Q700 410 800 400"/>',
  '<path d="M0 452 Q120 440 240 452 Q360 464 480 452 Q600 440 720 452 Q760 456 800 452"/>',
  '</g>',
  '<g fill="none" stroke="#2a0d28" stroke-width="3" stroke-linecap="round">',
  '<path d="M200 190 Q210 178 220 190 Q230 178 240 190"/>',
  '<path d="M580 160 Q589 150 598 160 Q607 150 616 160"/>',
  '<path d="M650 210 Q657 202 664 210 Q671 202 678 210"/>',
  '</g>',
  '</svg>',
].join('');

export const BUILTIN_BACKGROUND_SCENES: readonly BuiltinBackgroundScene[] = [
  {
    id: 'christmas-tree',
    labelKo: '눈 내리는 크리스마스 트리',
    descriptionKo: '고요한 겨울 밤 눈 내리는 숲속에서 따뜻한 전구 보케가 빛나는 크리스마스 트리 일러스트입니다.',
    keywords: ['크리스마스', 'christmas', '트리', 'tree', '산타'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['christmas-tree'],
    svg: CHRISTMAS_TREE_SVG,
  },
  {
    id: 'han-river-bridge',
    labelKo: '노을 한강 철교',
    descriptionKo: '매직아워 노을과 서울 야경·윤슬이 한강 물결에 길게 번지는 철교 일러스트입니다.',
    keywords: ['한강', '철교', '다리', 'bridge', 'hanriver', '한강대교'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['han-river-bridge'],
    svg: HAN_RIVER_BRIDGE_SVG,
  },
  {
    id: 'rainy-window',
    labelKo: '비 오는 밤 창가',
    descriptionKo: '빗방울 맺힌 어두운 유리창 너머 가로등과 도시 보케가 번지는 비 오는 밤 창가 일러스트입니다.',
    keywords: ['비', '빗방울', '창가', '장마', 'rain', 'rainy', 'window'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['rainy-window'],
    svg: RAINY_WINDOW_SVG,
  },
  {
    id: 'warm-cafe',
    labelKo: '따뜻한 카페 창밖',
    descriptionKo: '해 질 녘 비가 스치는 카페 창가 우드 테이블과 따뜻한 커피·조명이 어우러진 일러스트입니다.',
    keywords: ['카페', '커피', 'cafe', 'coffee'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['warm-cafe'],
    svg: WARM_CAFE_SVG,
  },
  {
    id: 'starry-cosmos',
    labelKo: '별빛 은하수',
    descriptionKo: '고요한 산 능선 실루엣 위로 깊은 은하수와 유성이 쏟아지는 밤하늘 일러스트입니다.',
    keywords: ['별', '별빛', '은하수', '우주', '밤하늘', 'star', 'cosmos', 'galaxy', 'space'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['starry-cosmos'],
    svg: STARRY_COSMOS_SVG,
  },
  {
    id: 'sunset-ocean',
    labelKo: '붉은 노을 바다',
    descriptionKo: '수평선 너머 황금·장밋빛 노을과 물결 위 윤슬이 펼쳐진 서정적인 바다 일러스트입니다.',
    keywords: ['바다', '노을', '해변', '오션', 'ocean', 'sea', 'sunset'],
    assetUrl: BUILTIN_SCENE_ASSET_URLS['sunset-ocean'],
    svg: SUNSET_OCEAN_SVG,
  },
];

/** 내장 장면의 안전한 번들 에셋 URL을 우선 반환하고, 없을 때만 정적 인라인 SVG 폴백을 사용한다. */
export function resolveBuiltinSceneImageUrl(scene: BuiltinBackgroundScene | undefined): string | null {
  if (!scene) return null;
  const safeAssetUrl = sanitizeBundledAssetUrl(scene.assetUrl);
  if (safeAssetUrl !== null) return safeAssetUrl;
  const svgResult = sanitizeInlineSvg(scene.svg);
  return svgResult.svg === '' ? null : svgToSafeDataUrl(svgResult.svg);
}

function findBuiltinScene(presetId: unknown): BuiltinBackgroundScene | undefined {
  if (typeof presetId !== 'string') return undefined;
  return BUILTIN_BACKGROUND_SCENES.find((scene) => scene.id === presetId);
}

/** 내장 장면 ID로 장면을 찾는다(없으면 undefined). */
export function getBuiltinBackgroundScene(presetId: string): BuiltinBackgroundScene | undefined {
  return findBuiltinScene(presetId);
}

function clampNumber(value: unknown, range: { readonly min: number; readonly max: number; readonly fallback: number }): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return range.fallback;
  const clamped = Math.min(range.max, Math.max(range.min, value));
  return Math.round(clamped * 100) / 100;
}

function cleanBackgroundLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').trim().slice(0, 60);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface ThemeBackgroundsSanitizeResult {
  readonly backgrounds: CustomThemeBackgrounds;
  readonly warnings: string[];
}

/** 구역별 배경 레이어를 검증·클램핑해 안전한 배경 문자열만 담는다. */
export function sanitizeThemeBackgrounds(raw: unknown): ThemeBackgroundsSanitizeResult {
  const warnings: string[] = [];
  const backgrounds: Partial<Record<ThemeBackgroundZone, ThemeBackgroundLayer>> = {};
  if (raw === undefined || raw === null) return { backgrounds, warnings };
  if (!isPlainRecord(raw)) {
    warnings.push('backgrounds 형식이 아니어서 무시했습니다.');
    return { backgrounds, warnings };
  }
  for (const [zoneKey, rawLayer] of Object.entries(raw)) {
    if (!ZONE_ID_SET.has(zoneKey)) {
      warnings.push(`허용되지 않은 배경 구역을 무시했습니다: ${zoneKey}`);
      continue;
    }
    const zone = zoneKey as ThemeBackgroundZone;
    if (!isPlainRecord(rawLayer)) {
      warnings.push(`배경 레이어 형식이 아닙니다: ${zone}`);
      continue;
    }
    const source = typeof rawLayer.source === 'string' && (BACKGROUND_SOURCES as readonly string[]).includes(rawLayer.source)
      ? (rawLayer.source as ThemeBackgroundSource)
      : undefined;
    if (!source) {
      warnings.push(`배경 소스 값이 허용 목록에 없습니다: ${zone}`);
      continue;
    }
    const label = cleanBackgroundLabel(rawLayer.label);
    const opacity = clampNumber(rawLayer.opacity, BG_OPACITY_RANGE);
    const blurPx = clampNumber(rawLayer.blurPx, BG_BLUR_PX_RANGE);
    const scrimOpacity = clampNumber(rawLayer.scrimOpacity, BG_SCRIM_OPACITY_RANGE);
    const fit = typeof rawLayer.fit === 'string' && (BACKGROUND_FITS as readonly string[]).includes(rawLayer.fit)
      ? (rawLayer.fit as ThemeBackgroundFit)
      : 'cover';

    let layer: ThemeBackgroundLayer | null = null;
    if (source === 'preset-svg') {
      const scene = findBuiltinScene(rawLayer.presetId);
      if (!scene) {
        warnings.push(`알 수 없는 내장 배경 장면입니다: ${zone}`);
        continue;
      }
      layer = {
        source,
        presetId: scene.id,
        ...(label !== '' ? { label } : {}),
        opacity,
        blurPx,
        scrimOpacity,
        fit,
      };
    } else if (source === 'ai-svg') {
      const svgResult = sanitizeInlineSvg(rawLayer.svgMarkup);
      warnings.push(...svgResult.warnings);
      if (svgResult.svg === '') {
        warnings.push(`안전하지 않은 AI SVG 배경을 차단했습니다: ${zone}`);
        continue;
      }
      layer = {
        source,
        svgMarkup: svgResult.svg,
        ...(label !== '' ? { label } : {}),
        opacity,
        blurPx,
        scrimOpacity,
        fit,
      };
    } else {
      const dataUrl = sanitizeLocalImageDataUrl(rawLayer.imageDataUrl);
      if (dataUrl === null) {
        warnings.push(`허용되지 않은 로컬 이미지 데이터 URI를 차단했습니다: ${zone}`);
        continue;
      }
      layer = {
        source,
        imageDataUrl: dataUrl,
        ...(label !== '' ? { label } : {}),
        opacity,
        blurPx,
        scrimOpacity,
        fit,
      };
    }
    backgrounds[zone] = layer;
  }
  return { backgrounds, warnings: [...new Set(warnings)] };
}

export interface BackgroundImageRegistryGenerateResult {
  readonly ok: boolean;
  readonly imageDataUrl?: string;
  readonly providerId?: BackgroundImageProviderId;
  readonly model?: string;
  readonly reason?: string;
}

export interface BackgroundImageProviderRegistry {
  register(adapter: BackgroundImageProviderAdapter): void;
  get(id: BackgroundImageProviderId): BackgroundImageProviderAdapter | undefined;
  list(): readonly BackgroundImageProviderAdapter[];
  generate(providerId: BackgroundImageProviderId, req: BackgroundImageGenerateRequest): Promise<BackgroundImageRegistryGenerateResult>;
}

/**
 * 실사 AI 이미지 생성 확장 슬롯 레지스트리.
 * 기본 어댑터 0개(과금 0원)이며, 어댑터는 사용자 개인 API 키 설정 후 명시 등록·명시 호출로만 동작한다.
 */
export function createBackgroundImageProviderRegistry(): BackgroundImageProviderRegistry {
  const adapters = new Map<string, BackgroundImageProviderAdapter>();
  return {
    register(adapter) {
      if (
        typeof adapter !== 'object' || adapter === null ||
        typeof adapter.id !== 'string' || adapter.id.trim() === '' ||
        adapter.requiresUserApiKey !== true ||
        typeof adapter.isConfigured !== 'function' ||
        typeof adapter.generate !== 'function'
      ) {
        throw new TypeError('배경 이미지 제공자 어댑터 계약을 충족하지 않습니다.');
      }
      adapters.set(adapter.id, adapter);
    },
    get(id) {
      return adapters.get(id);
    },
    list() {
      return [...adapters.values()];
    },
    async generate(providerId, req) {
      const adapter = adapters.get(providerId);
      if (!adapter) {
        return { ok: false, reason: '등록된 실사 배경 이미지 생성 제공자가 없습니다. 기본 상태에서는 외부 호출과 과금이 발생하지 않습니다.' };
      }
      if (!adapter.isConfigured()) {
        return { ok: false, providerId: adapter.id, reason: '제공자의 사용자 API 키가 설정되지 않아 생성을 건너뛰었습니다.' };
      }
      let result: BackgroundImageGenerateResult;
      try {
        result = await adapter.generate(req);
      } catch {
        return { ok: false, providerId: adapter.id, reason: '배경 이미지 생성 호출에 실패했습니다.' };
      }
      const safeUrl = sanitizeLocalImageDataUrl(result?.imageDataUrl);
      if (safeUrl === null) {
        return { ok: false, providerId: adapter.id, reason: '생성 결과가 허용된 이미지 데이터 URI(PNG/JPEG/WebP)가 아니어서 차단했습니다.' };
      }
      return {
        ok: true,
        imageDataUrl: safeUrl,
        providerId: adapter.id,
        ...(typeof result.model === 'string' && result.model.trim() !== '' ? { model: result.model.trim().slice(0, 80) } : {}),
      };
    },
  };
}

function resolveLayerImageUrl(layer: ThemeBackgroundLayer): string | null {
  if (layer.source === 'preset-svg') {
    return resolveBuiltinSceneImageUrl(findBuiltinScene(layer.presetId));
  }
  if (layer.source === 'ai-svg') {
    const svgResult = sanitizeInlineSvg(layer.svgMarkup);
    return svgResult.svg === '' ? null : svgToSafeDataUrl(svgResult.svg);
  }
  return sanitizeLocalImageDataUrl(layer.imageDataUrl);
}

function backgroundFitDeclarations(fit: ThemeBackgroundFit): string {
  if (fit === 'contain') return 'background-size: contain; background-position: center;';
  if (fit === 'watermark-br') return 'background-size: contain; background-position: right bottom;';
  return 'background-size: cover; background-position: center;';
}

export interface BuildBackgroundLayersCssOptions {
  /** false이면 대용량 `background-image: url(...)` 규칙을 제외하고 가벼운 레이아웃·파라미터 규칙만 생성한다. */
  readonly includeAssets?: boolean;
}

function hasUsableAssetSource(layer: ThemeBackgroundLayer): boolean {
  if (layer.source === 'preset-svg') return findBuiltinScene(layer.presetId) !== undefined;
  if (layer.source === 'ai-svg') return typeof layer.svgMarkup === 'string' && layer.svgMarkup.trim() !== '';
  return typeof layer.imageDataUrl === 'string' && layer.imageDataUrl.trim() !== '';
}

/** 구역별 대용량 이미지(`background-image: url(...)`) 규칙만 분리 생성한다(`<style id="aistro-custom-theme-assets">`용). */
export function buildBackgroundAssetsCss(pack: CustomThemePack): string {
  const backgrounds = pack.backgrounds;
  if (!backgrounds) return '';
  const rules: string[] = [];
  for (const zoneMeta of THEME_BACKGROUND_ZONES) {
    const layer = backgrounds[zoneMeta.id];
    if (!layer) continue;
    const imageUrl = resolveLayerImageUrl(layer);
    if (imageUrl === null) continue;
    const scope = `[data-custom-theme="active"] [data-theme-bg-zone="${zoneMeta.id}"]`;
    rules.push(`${scope}::before { background-image: url("${imageUrl}"); }`);
  }
  return rules.join('\n');
}

/** `pack.backgrounds`를 구역별 `[data-theme-bg-zone]` 가상 레이어 CSS로 변환한다. */
export function buildBackgroundLayersCss(
  pack: CustomThemePack,
  options: BuildBackgroundLayersCssOptions = {},
): string {
  const backgrounds = pack.backgrounds;
  if (!backgrounds) return '';
  const includeAssets = options.includeAssets !== false;
  const rules: string[] = [];
  for (const zoneMeta of THEME_BACKGROUND_ZONES) {
    const layer = backgrounds[zoneMeta.id];
    if (!layer) continue;
    let imageDecl = '';
    if (includeAssets) {
      const imageUrl = resolveLayerImageUrl(layer);
      if (imageUrl === null) continue;
      imageDecl = ` background-image: url("${imageUrl}");`;
    } else if (!hasUsableAssetSource(layer)) {
      continue;
    }
    const scope = `[data-custom-theme="active"] [data-theme-bg-zone="${zoneMeta.id}"]`;
    const opacity = clampNumber(layer.opacity, BG_OPACITY_RANGE);
    const blurPx = clampNumber(layer.blurPx, BG_BLUR_PX_RANGE);
    const scrimOpacity = clampNumber(layer.scrimOpacity, BG_SCRIM_OPACITY_RANGE);
    const fit = (BACKGROUND_FITS as readonly string[]).includes(layer.fit) ? layer.fit : 'cover';
    rules.push(`${scope} { position: relative; isolation: isolate; }`);
    rules.push(
      `${scope}::before { content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none;` +
        `${imageDecl} background-repeat: no-repeat; ${backgroundFitDeclarations(fit)}` +
        ` opacity: ${opacity}; filter: blur(${blurPx}px); contain: strict; will-change: transform; }`,
    );
    if (scrimOpacity > 0) {
      rules.push(
        `${scope}::after { content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none;` +
          ` background: rgba(0, 0, 0, ${scrimOpacity}); }`,
      );
    }
  }
  return rules.join('\n');
}
