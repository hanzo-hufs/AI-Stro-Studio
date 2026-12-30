/**
 * 디자인·전문 용어 도우미 — `threed-materials` (3D·재질·게임 그래픽 18종) 미니 SVG/CSS 프리뷰.
 * - DEC-684: 3D·게임 그래픽 신규 10종 고유 경량 JSX SVG 프리뷰 + 기존 8종 위임.
 * - DEC-33 준수: 인라인 스타일 속성 0건, 하드코딩 HEX 0건(tokens.css 변수·currentColor 기반).
 */

import BaseThreedMaterialsPreviews, { type PackPreviewProps } from './packs/ThreedMaterialsPreviews';

export type { PackPreviewProps };

export const THREE_D_EXTENDED_PREVIEW_IDS = [
  'td-procedural-noise',
  'td-gpu-instancing',
  'td-terrain-deformation',
  'td-hdri-sky',
  'td-normal-map',
  'td-soft-shadow',
  'td-subsurface-scattering',
  'td-volumetric-lighting',
  'td-motion-blur',
  'td-color-grading',
] as const;

export function ThreeDMaterialsPreviews(props: PackPreviewProps) {
  switch (props.previewId) {
    case 'td-procedural-noise':
      return (
        <div className="dlx-preview" data-preview-id="td-procedural-noise" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="8" width="92" height="40" rx="5" fill="var(--surface)" fillOpacity="0.45" stroke="var(--border)" strokeWidth="1" />
            <path d="M18 38 C32 22, 46 44, 60 28 C74 12, 88 36, 102 22" stroke="var(--accent)" strokeWidth="1.5" strokeOpacity="0.9" />
            <path d="M18 30 C30 16, 48 34, 62 20 C76 8, 90 28, 102 15" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.55" />
            <path d="M18 44 C34 32, 46 48, 62 36 C78 24, 90 42, 102 32" stroke="var(--muted)" strokeWidth="1.1" strokeOpacity="0.6" />
            <circle cx="34" cy="26" r="2" fill="var(--accent)" />
            <circle cx="60" cy="28" r="2" fill="var(--accent)" />
            <circle cx="86" cy="24" r="2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'td-gpu-instancing':
      return (
        <div className="dlx-preview" data-preview-id="td-gpu-instancing" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="46" x2="106" y2="46" stroke="var(--border)" strokeWidth="1" />
            {[22, 36, 50, 64, 78, 92].map((x, idx) => (
              <g key={x}>
                <polygon
                  points={`${x},16 ${x - 5},34 ${x + 5},34`}
                  fill="var(--accent)"
                  fillOpacity={idx % 2 === 0 ? '0.72' : '0.42'}
                  stroke="currentColor"
                  strokeWidth="0.9"
                />
                <rect x={x - 1.2} y="34" width="2.4" height="11" fill="var(--muted)" fillOpacity="0.7" />
              </g>
            ))}
            <rect x="78" y="6" width="30" height="12" rx="6" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1" />
            <text x="93" y="14.5" fontSize="7" fontWeight="700" fill="var(--accent)" textAnchor="middle">×10K</text>
          </svg>
        </div>
      );

    case 'td-terrain-deformation':
      return (
        <div className="dlx-preview" data-preview-id="td-terrain-deformation" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="36" x2="106" y2="36" stroke="var(--muted)" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.7" />
            <path d="M14 46 L14 36 C28 36, 36 14, 52 14 C68 14, 74 42, 88 42 C96 42, 100 32, 106 32 L106 46 Z" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.5" />
            <path d="M26 36 C36 22, 46 22, 52 14" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.5" />
            <path d="M52 14 L52 46" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.45" />
            <path d="M52 6 L48 11 M52 6 L56 11 M52 6 L52 13" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
            <path d="M88 49 L84 44 M88 49 L92 44 M88 49 L88 42" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'td-hdri-sky':
      return (
        <div className="dlx-preview" data-preview-id="td-hdri-sky" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-td-hdri-dome" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.7" />
                <stop offset="65%" stopColor="var(--muted)" stopOpacity="0.25" />
                <stop offset="100%" stopColor="var(--bg)" stopOpacity="0.85" />
              </linearGradient>
            </defs>
            <path d="M18 44 A42 36 0 0 1 102 44 Z" fill="url(#dlx-td-hdri-dome)" stroke="var(--border)" strokeWidth="1.2" />
            <circle cx="80" cy="22" r="5" fill="var(--bg)" fillOpacity="0.9" stroke="var(--accent)" strokeWidth="1.3" />
            <circle cx="56" cy="36" r="10" fill="var(--surface)" stroke="currentColor" strokeWidth="1.2" />
            <path d="M48 35 A10 10 0 0 1 64 35" stroke="var(--accent)" strokeWidth="1.4" />
            <ellipse cx="59" cy="31" rx="2.8" ry="1.6" fill="var(--bg)" fillOpacity="0.8" />
          </svg>
        </div>
      );

    case 'td-normal-map':
      return (
        <div className="dlx-preview" data-preview-id="td-normal-map" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M16 40 Q38 26, 60 36 T104 34" stroke="currentColor" strokeWidth="1.5" fill="none" />
            <path d="M16 46 Q38 32, 60 42 T104 40" stroke="var(--border)" strokeWidth="1" fill="none" />
            <line x1="30" y1="34" x2="24" y2="18" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
            <polygon points="24,15 21.5,20 26.8,19.2" fill="var(--accent)" />
            <line x1="56" y1="35" x2="56" y2="17" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
            <polygon points="56,14 53.5,19 58.5,19" fill="var(--accent)" />
            <line x1="84" y1="37" x2="92" y2="21" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
            <polygon points="93.5,18 89.2,21.2 93.8,23.2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'td-soft-shadow':
      return (
        <div className="dlx-preview" data-preview-id="td-soft-shadow" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <radialGradient id="dlx-td-soft-penumbra" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="currentColor" stopOpacity="0.65" />
                <stop offset="55%" stopColor="currentColor" stopOpacity="0.28" />
                <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx="28" cy="14" r="4.5" fill="var(--accent)" />
            <line x1="34" y1="18" x2="48" y2="25" stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
            <ellipse cx="74" cy="43" rx="28" ry="8" fill="url(#dlx-td-soft-penumbra)" />
            <ellipse cx="70" cy="43" rx="12" ry="3.5" fill="currentColor" fillOpacity="0.45" />
            <circle cx="56" cy="27" r="12" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.3" />
          </svg>
        </div>
      );

    case 'td-subsurface-scattering':
      return (
        <div className="dlx-preview" data-preview-id="td-subsurface-scattering" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <radialGradient id="dlx-td-sss-glow" cx="62%" cy="46%" r="56%">
                <stop offset="0%" stopColor="var(--bg)" stopOpacity="0.92" />
                <stop offset="48%" stopColor="var(--accent)" stopOpacity="0.82" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.18" />
              </radialGradient>
            </defs>
            <circle cx="88" cy="26" r="10" fill="var(--accent)" fillOpacity="0.28" />
            <circle cx="88" cy="26" r="4.5" fill="var(--accent)" />
            <circle cx="58" cy="28" r="19" fill="url(#dlx-td-sss-glow)" stroke="var(--accent)" strokeWidth="1.2" />
            <path d="M44 20 A16 16 0 0 0 46 39" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.45" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'td-volumetric-lighting':
      return (
        <div className="dlx-preview" data-preview-id="td-volumetric-lighting" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-td-vol-ray" x1="0" y1="0" x2="0.4" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.72" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.04" />
              </linearGradient>
            </defs>
            <rect x="20" y="6" width="32" height="5" rx="2" fill="var(--accent)" />
            <polygon points="22,11 32,11 54,50 32,50" fill="url(#dlx-td-vol-ray)" />
            <polygon points="36,11 46,11 82,50 62,50" fill="url(#dlx-td-vol-ray)" />
            <polygon points="48,11 52,11 102,50 90,50" fill="url(#dlx-td-vol-ray)" />
            <circle cx="52" cy="30" r="1.4" fill="currentColor" fillOpacity="0.7" />
            <circle cx="70" cy="38" r="1.2" fill="currentColor" fillOpacity="0.55" />
            <circle cx="42" cy="40" r="1.1" fill="currentColor" fillOpacity="0.5" />
          </svg>
        </div>
      );

    case 'td-motion-blur':
      return (
        <div className="dlx-preview" data-preview-id="td-motion-blur" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="16" y1="20" x2="54" y2="20" stroke="var(--muted)" strokeWidth="1.2" strokeOpacity="0.45" strokeLinecap="round" />
            <line x1="22" y1="28" x2="62" y2="28" stroke="var(--accent)" strokeWidth="1.4" strokeOpacity="0.55" strokeLinecap="round" />
            <line x1="18" y1="36" x2="56" y2="36" stroke="var(--muted)" strokeWidth="1.2" strokeOpacity="0.45" strokeLinecap="round" />
            <circle cx="42" cy="28" r="10" fill="var(--accent)" fillOpacity="0.12" />
            <circle cx="56" cy="28" r="10" fill="var(--accent)" fillOpacity="0.24" />
            <circle cx="70" cy="28" r="10" fill="var(--accent)" fillOpacity="0.44" />
            <circle cx="84" cy="28" r="10" fill="var(--accent)" fillOpacity="0.88" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        </div>
      );

    case 'td-color-grading':
      return (
        <div className="dlx-preview" data-preview-id="td-color-grading" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-td-grade-warm" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.78" />
                <stop offset="100%" stopColor="var(--muted)" stopOpacity="0.25" />
              </linearGradient>
            </defs>
            <rect x="16" y="8" width="44" height="28" rx="4" fill="var(--muted)" fillOpacity="0.26" stroke="var(--border)" strokeWidth="1" />
            <rect x="60" y="8" width="44" height="28" rx="4" fill="url(#dlx-td-grade-warm)" stroke="var(--accent)" strokeWidth="1.2" />
            <line x1="60" y1="6" x2="60" y2="38" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 2" />
            <path d="M22 48 C40 48, 52 44, 62 44 C76 44, 86 40, 98 40" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="34" cy="47" r="2" fill="var(--muted)" />
            <circle cx="62" cy="44" r="2" fill="var(--accent)" />
            <circle cx="90" cy="40.5" r="2" fill="currentColor" />
          </svg>
        </div>
      );

    default:
      return <BaseThreedMaterialsPreviews {...props} />;
  }
}

export default ThreeDMaterialsPreviews;
