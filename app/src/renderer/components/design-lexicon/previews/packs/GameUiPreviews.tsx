/**
 * 디자인·전문 용어 도우미 — `game-ui` (게임 UI·HUD 10종) 미니 SVG 프리뷰.
 * DEC-33 준수: 인라인 스타일 속성 0건, tokens.css 변수·currentColor 기반.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function GameUiPreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    case 'gm-diegetic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M18 38 L44 18 L96 18 L104 30 L88 42 L26 42 Z" fill="var(--border)" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.4" />
            <rect x="52" y="22" width="30" height="12" rx="2" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.2" />
            <text x="67" y="31" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">28/30</text>
            <circle cx="38" cy="30" r="3" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'gm-nondiegetic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="6" y="6" width="108" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <rect x="12" y="11" width="44" height="5" rx="2" fill="var(--accent)" />
            <rect x="12" y="18" width="32" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.7" />
            <circle cx="102" cy="16" r="6" stroke="var(--border)" strokeWidth="1.2" />
            <circle cx="102" cy="16" r="1.8" fill="var(--accent)" />
            {[0, 1, 2, 3].map((i) => (
              <rect
                key={i}
                x={36 + i * 13}
                y="37"
                width="10"
                height="9"
                rx="2"
                fill={i === 1 ? 'var(--accent)' : 'var(--border)'}
                fillOpacity={i === 1 ? '0.45' : '0.35'}
                stroke={i === 1 ? 'var(--accent)' : 'var(--border)'}
                strokeWidth="1"
              />
            ))}
          </svg>
        </div>
      );

    case 'gm-spatial':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <ellipse cx="60" cy="46" rx="26" ry="5" stroke="var(--border)" strokeWidth="1" strokeDasharray="3 2" />
            <circle cx="60" cy="33" r="8" fill="var(--muted)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.2" />
            <rect x="44" y="13" width="32" height="5" rx="2" fill="var(--border)" fillOpacity="0.4" />
            <rect x="44" y="13" width="22" height="5" rx="2" fill="var(--accent)" />
            <polygon points="60,22 56,19 64,19" fill="var(--accent)" />
            <path d="M92 14 L96 20 L92 26 L88 20 Z" fill="var(--accent)" fillOpacity="0.8" />
          </svg>
        </div>
      );

    case 'gm-meta':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="6" y="6" width="108" height="44" rx="5" stroke="var(--accent)" strokeWidth="5" strokeOpacity="0.28" />
            <rect x="11" y="11" width="98" height="34" rx="3" stroke="var(--accent)" strokeWidth="2" strokeOpacity="0.65" />
            <path d="M12 12 L26 12 L12 26 Z" fill="var(--accent)" fillOpacity="0.4" />
            <path d="M108 12 L94 12 L108 26 Z" fill="var(--accent)" fillOpacity="0.4" />
            <path d="M12 44 L26 44 L12 30 Z" fill="var(--accent)" fillOpacity="0.4" />
            <path d="M108 44 L94 44 L108 30 Z" fill="var(--accent)" fillOpacity="0.4" />
            <text x="60" y="31" fontSize="9" fill="currentColor" fontWeight="700" textAnchor="middle">LOW HP</text>
          </svg>
        </div>
      );

    case 'gm-radial':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="22" stroke="var(--border)" strokeWidth="1.2" />
            <path d="M60 6 A22 22 0 0 1 82 28 L68 28 A8 8 0 0 0 60 20 Z" fill="var(--accent)" fillOpacity="0.45" stroke="var(--accent)" strokeWidth="1.2" />
            <line x1="60" y1="6" x2="60" y2="50" stroke="var(--border)" strokeWidth="1" />
            <line x1="38" y1="28" x2="82" y2="28" stroke="var(--border)" strokeWidth="1" />
            <circle cx="60" cy="28" r="7" fill="var(--bg)" stroke="currentColor" strokeWidth="1.3" />
            <circle cx="60" cy="28" r="2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'gm-cooldown':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="42" y="10" width="36" height="36" rx="7" fill="var(--border)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.5" />
            <path d="M60 28 L60 12 A16 16 0 1 1 46 36 Z" fill="var(--accent)" fillOpacity="0.32" />
            <line x1="60" y1="28" x2="60" y2="12" stroke="var(--accent)" strokeWidth="1.4" />
            <line x1="60" y1="28" x2="46" y2="36" stroke="var(--accent)" strokeWidth="1.4" />
            <text x="60" y="32" fontSize="11" fill="currentColor" fontWeight="800" textAnchor="middle">3.2</text>
          </svg>
        </div>
      );

    case 'gm-floater':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="39" r="9" fill="var(--muted)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.2" />
            <text x="64" y="21" fontSize="13" fill="var(--accent)" fontWeight="900">-420!</text>
            <text x="26" y="29" fontSize="9.5" fill="currentColor" fontWeight="700" fillOpacity="0.75">-85</text>
            <path d="M50 32 L54 25" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M69 32 L74 26" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'gm-radar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="22" fill="var(--border)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.4" />
            <circle cx="60" cy="28" r="14" stroke="var(--border)" strokeWidth="0.9" />
            <circle cx="60" cy="28" r="6" stroke="var(--border)" strokeWidth="0.9" />
            <path d="M60 28 L60 6 A22 22 0 0 1 79 17 Z" fill="var(--accent)" fillOpacity="0.28" />
            <line x1="60" y1="28" x2="79" y2="17" stroke="var(--accent)" strokeWidth="1.4" />
            <circle cx="71" cy="18" r="2.2" fill="var(--accent)" />
            <circle cx="49" cy="35" r="2" fill="currentColor" />
            <circle cx="60" cy="28" r="2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'gm-inv':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            {[0, 1].map((row) =>
              [0, 1, 2, 3].map((col) => {
                const active = row === 0 && col === 1;
                return (
                  <g key={`${row}-${col}`}>
                    <rect
                      x={22 + col * 20}
                      y={9 + row * 20}
                      width="17"
                      height="17"
                      rx="3"
                      fill={active ? 'var(--accent)' : 'var(--border)'}
                      fillOpacity={active ? '0.24' : '0.18'}
                      stroke={active ? 'var(--accent)' : 'var(--border)'}
                      strokeWidth={active ? '1.6' : '1'}
                    />
                    {active && <circle cx={30.5 + col * 20} cy={17.5 + row * 20} r="3.5" fill="var(--accent)" />}
                  </g>
                );
              }),
            )}
            <text x="56" y="24" fontSize="6.5" fill="currentColor" fontWeight="700">x9</text>
          </svg>
        </div>
      );

    case 'gm-dialog':
    default:
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="18" width="104" height="32" rx="5" fill="var(--border)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1.2" />
            <rect x="14" y="23" width="20" height="22" rx="3" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1" />
            <circle cx="24" cy="31" r="4" fill="var(--accent)" />
            <rect x="14" y="9" width="32" height="9" rx="3" fill="var(--accent)" />
            <rect x="40" y="26" width="60" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.7" />
            <rect x="40" y="34" width="44" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.65" />
            <polygon points="103,44 107,40 99,40" fill="var(--accent)" />
          </svg>
        </div>
      );
  }
}
