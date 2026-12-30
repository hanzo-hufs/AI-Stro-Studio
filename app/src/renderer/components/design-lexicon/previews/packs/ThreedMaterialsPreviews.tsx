/**
 * 디자인·전문 용어 도우미 — `threed-materials` (3D·표면 재질·파티클 8종) 미니 SVG/CSS 프리뷰.
 * DEC-33 준수: 인라인 스타일 속성 0건, tokens.css 변수·currentColor 기반.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function ThreedMaterialsPreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    case 'td-low-poly':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="60,6 34,24 60,30" fill="var(--accent)" fillOpacity="0.72" stroke="currentColor" strokeWidth="1" />
            <polygon points="60,6 86,24 60,30" fill="var(--accent)" fillOpacity="0.38" stroke="currentColor" strokeWidth="1" />
            <polygon points="34,24 60,30 46,48" fill="var(--muted)" fillOpacity="0.45" stroke="currentColor" strokeWidth="1" />
            <polygon points="86,24 60,30 74,48" fill="var(--accent)" fillOpacity="0.22" stroke="currentColor" strokeWidth="1" />
            <polygon points="60,30 46,48 74,48" fill="var(--muted)" fillOpacity="0.28" stroke="currentColor" strokeWidth="1" />
          </svg>
        </div>
      );

    case 'td-cel-shading':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="19" fill="var(--accent)" fillOpacity="0.26" stroke="currentColor" strokeWidth="2.4" />
            <path d="M46 15 A19 19 0 0 1 73 41 A22 22 0 0 0 46 15 Z" fill="var(--accent)" fillOpacity="0.65" />
            <ellipse cx="52" cy="19" rx="5" ry="3" fill="var(--bg)" fillOpacity="0.85" />
          </svg>
        </div>
      );

    case 'td-pbr-metallic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <radialGradient id="dlx-td-pbr-sphere" cx="35%" cy="30%" r="68%">
                <stop offset="0%" stopColor="currentColor" stopOpacity="0.85" />
                <stop offset="45%" stopColor="var(--accent)" stopOpacity="0.65" />
                <stop offset="100%" stopColor="var(--bg)" stopOpacity="0.95" />
              </radialGradient>
            </defs>
            <circle cx="60" cy="28" r="20" fill="url(#dlx-td-pbr-sphere)" stroke="var(--accent)" strokeWidth="1.2" />
            <ellipse cx="52" cy="18" rx="6" ry="3.5" fill="var(--bg)" fillOpacity="0.65" />
          </svg>
        </div>
      );

    case 'td-wireframe':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="60,7 90,19 90,39 60,50 30,39 30,19" stroke="var(--accent)" strokeWidth="1.3" />
            <line x1="60" y1="7" x2="60" y2="50" stroke="var(--accent)" strokeWidth="1" strokeOpacity="0.7" />
            <line x1="30" y1="19" x2="90" y2="39" stroke="var(--accent)" strokeWidth="0.9" strokeOpacity="0.6" />
            <line x1="90" y1="19" x2="30" y2="39" stroke="var(--accent)" strokeWidth="0.9" strokeOpacity="0.6" />
            <line x1="30" y1="19" x2="60" y2="30" stroke="currentColor" strokeWidth="1" />
            <line x1="90" y1="19" x2="60" y2="30" stroke="currentColor" strokeWidth="1" />
            <circle cx="60" cy="7" r="2" fill="var(--accent)" />
            <circle cx="90" cy="19" r="2" fill="var(--accent)" />
            <circle cx="30" cy="19" r="2" fill="var(--accent)" />
            <circle cx="60" cy="30" r="2" fill="currentColor" />
          </svg>
        </div>
      );

    case 'td-frosted-acrylic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="42" cy="26" r="14" fill="var(--accent)" fillOpacity="0.55" />
            <circle cx="76" cy="34" r="11" fill="var(--muted)" fillOpacity="0.5" />
            <rect x="26" y="12" width="68" height="32" rx="7" fill="var(--surface)" fillOpacity="0.62" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.45" />
            <line x1="34" y1="18" x2="54" y2="18" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.4" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'td-brushed-metal':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-td-brushed-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--muted)" stopOpacity="0.3" />
                <stop offset="45%" stopColor="currentColor" stopOpacity="0.45" />
                <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.55" />
                <stop offset="100%" stopColor="var(--muted)" stopOpacity="0.28" />
              </linearGradient>
            </defs>
            <rect x="14" y="10" width="92" height="36" rx="5" fill="url(#dlx-td-brushed-grad)" stroke="var(--border)" strokeWidth="1.2" />
            {[16, 22, 28, 34, 40].map((y) => (
              <line key={y} x1="18" y1={y} x2="102" y2={y} stroke="var(--bg)" strokeWidth="0.7" strokeOpacity="0.35" />
            ))}
          </svg>
        </div>
      );

    case 'td-matte-rubber':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="22" y="10" width="76" height="36" rx="12" fill="var(--muted)" fillOpacity="0.34" stroke="var(--border)" strokeWidth="1.4" />
            <rect x="30" y="16" width="60" height="24" rx="8" fill="currentColor" fillOpacity="0.1" />
            <text x="60" y="31" fontSize="8" fill="var(--muted)" fontWeight="700" textAnchor="middle">SOFT MATTE</text>
          </svg>
        </div>
      );

    case 'td-particles':
    default:
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-particles">
            <span />
            <span />
            <span />
            <span />
          </div>
        </div>
      );
  }
}
