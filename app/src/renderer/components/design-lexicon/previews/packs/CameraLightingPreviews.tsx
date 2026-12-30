/**
 * 디자인·전문 용어 도우미 — `camera-lighting` (카메라 구도·조명 10종) 미니 SVG 프리뷰.
 * DEC-33 준수: 인라인 스타일 속성 0건, tokens.css 변수·currentColor 기반.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function CameraLightingPreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    case 'cam-low-angle':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1" />
            <polygon points="62,8 84,12 90,48 54,48" fill="var(--muted)" fillOpacity="0.28" stroke="currentColor" strokeWidth="1.3" />
            <rect x="16" y="38" width="16" height="10" rx="2" fill="var(--accent)" />
            <path d="M32 41 L58 14" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="3 2" />
            <path d="M32 45 L62 34" stroke="var(--accent)" strokeWidth="1.2" strokeOpacity="0.55" />
          </svg>
        </div>
      );

    case 'cam-high-angle':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1" />
            <rect x="16" y="8" width="16" height="10" rx="2" fill="var(--accent)" />
            <path d="M32 14 L78 40" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="3 2" />
            <path d="M32 17 L64 46" stroke="var(--accent)" strokeWidth="1.2" strokeOpacity="0.55" />
            <circle cx="80" cy="39" r="7" fill="var(--muted)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        </div>
      );

    case 'cam-top-down':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="52" y="5" width="16" height="9" rx="2" fill="var(--accent)" />
            <path d="M54 14 L34 46 L86 46 L66 14 Z" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1" strokeDasharray="3 2" />
            <rect x="34" y="42" width="52" height="8" rx="2" fill="var(--border)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.1" />
            <line x1="60" y1="14" x2="60" y2="42" stroke="var(--accent)" strokeWidth="1.4" />
          </svg>
        </div>
      );

    case 'cam-dutch-angle':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <g transform="rotate(-13 60 28)">
              <rect x="22" y="10" width="76" height="36" rx="3" stroke="var(--accent)" strokeWidth="1.5" fill="var(--accent)" fillOpacity="0.08" />
              <line x1="22" y1="32" x2="98" y2="32" stroke="var(--border)" strokeWidth="1.2" />
              <rect x="44" y="16" width="14" height="22" rx="2" fill="currentColor" fillOpacity="0.55" />
              <rect x="64" y="21" width="12" height="17" rx="2" fill="var(--muted)" fillOpacity="0.55" />
            </g>
          </svg>
        </div>
      );

    case 'cam-isometric':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="60,8 88,21 60,34 32,21" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1.3" />
            <polygon points="32,21 60,34 60,50 32,37" fill="var(--muted)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.2" />
            <polygon points="88,21 60,34 60,50 88,37" fill="var(--accent)" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </div>
      );

    case 'cam-shallow-dof':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="24" cy="18" r="8" fill="var(--accent)" fillOpacity="0.16" />
            <circle cx="96" cy="16" r="10" fill="var(--accent)" fillOpacity="0.14" />
            <circle cx="88" cy="40" r="7" fill="var(--muted)" fillOpacity="0.2" />
            <circle cx="32" cy="41" r="6" fill="var(--muted)" fillOpacity="0.18" />
            <circle cx="60" cy="28" r="13" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="2" />
            <circle cx="60" cy="28" r="4" fill="currentColor" />
          </svg>
        </div>
      );

    case 'cam-three-point':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="29" r="9" fill="var(--muted)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="24" cy="14" r="4" fill="var(--accent)" />
            <line x1="28" y1="16" x2="51" y2="25" stroke="var(--accent)" strokeWidth="1.5" />
            <circle cx="96" cy="18" r="3.5" fill="var(--accent)" fillOpacity="0.65" />
            <line x1="92" y1="19" x2="69" y2="26" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="2 2" />
            <circle cx="60" cy="8" r="3" fill="currentColor" fillOpacity="0.7" />
            <line x1="60" y1="11" x2="60" y2="19" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1" />
            <text x="16" y="28" fontSize="7" fill="var(--accent)" fontWeight="700">KEY</text>
            <text x="89" y="32" fontSize="7" fill="var(--muted)" fontWeight="700">FILL</text>
          </svg>
        </div>
      );

    case 'cam-rim-light':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="16" fill="currentColor" fillOpacity="0.18" stroke="var(--border)" strokeWidth="1" />
            <path d="M56 12 A16 16 0 0 1 73 37" stroke="var(--accent)" strokeWidth="3.2" strokeLinecap="round" />
            <line x1="88" y1="14" x2="77" y2="20" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
            <line x1="92" y1="24" x2="80" y2="26" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'cam-lighting-mood':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-cam-mood-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
                <stop offset="50%" stopColor="var(--muted)" stopOpacity="0.18" />
                <stop offset="100%" stopColor="currentColor" stopOpacity="0.45" />
              </linearGradient>
            </defs>
            <rect x="10" y="8" width="100" height="40" rx="6" fill="url(#dlx-cam-mood-grad)" stroke="var(--border)" strokeWidth="1" />
            <circle cx="34" cy="28" r="9" fill="var(--accent)" fillOpacity="0.7" />
            <rect x="72" y="16" width="22" height="24" rx="2" stroke="currentColor" strokeWidth="1.4" fill="none" />
            <line x1="60" y1="8" x2="60" y2="48" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2" />
          </svg>
        </div>
      );

    case 'cam-match-dolly':
    default:
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="10" width="42" height="36" rx="3" stroke="var(--border)" strokeWidth="1.2" />
            <circle cx="31" cy="28" r="9" stroke="var(--accent)" strokeWidth="1.6" />
            <rect x="68" y="10" width="42" height="36" rx="3" stroke="var(--accent)" strokeWidth="1.3" />
            <circle cx="89" cy="28" r="9" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.6" />
            <path d="M54 28 L66 28" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <polygon points="66,28 62,25 62,31" fill="currentColor" />
          </svg>
        </div>
      );
  }
}
