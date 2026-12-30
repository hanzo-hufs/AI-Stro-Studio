/**
 * 디자인·전문 용어 도우미 — `ui-core` (웹·앱 UI 핵심 10카테고리 · 112종) CSS/SVG 미니 프리뷰.
 * DEC-33 준수: 인라인 스타일 속성 0건, tokens.css 변수·currentColor 및 v22-design-lexicon.css 클래스만 사용.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function UiCorePreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    /* ── 1. 팝업·오버레이 (9) ── */
    case 'pop-tooltip':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="28" y="8" width="64" height="18" rx="5" fill="var(--accent)" />
            <polygon points="60,31 55,26 65,26" fill="var(--accent)" />
            <rect x="38" y="15" width="44" height="3.5" rx="1.5" fill="var(--bg)" />
            <rect x="40" y="36" width="40" height="12" rx="4" stroke="var(--border)" strokeWidth="1.2" fill="var(--border)" fillOpacity="0.2" />
          </svg>
        </div>
      );

    case 'pop-popover':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="20" width="28" height="16" rx="4" fill="var(--border)" fillOpacity="0.3" stroke="var(--border)" strokeWidth="1.1" />
            <polygon points="44,28 50,24 50,32" fill="var(--accent)" />
            <rect x="50" y="8" width="58" height="40" rx="5" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.4" />
            <rect x="57" y="15" width="38" height="4" rx="2" fill="currentColor" fillOpacity="0.65" />
            <rect x="57" y="24" width="44" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
            <rect x="57" y="34" width="22" height="8" rx="3" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'pop-toast':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <rect x="42" y="30" width="64" height="15" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3" />
            <circle cx="50" cy="37.5" r="3" fill="var(--accent)" />
            <rect x="57" y="36" width="40" height="3" rx="1.5" fill="currentColor" fillOpacity="0.7" />
          </svg>
        </div>
      );

    case 'pop-snackbar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <g className="dlx-pv-snackbar-bar">
              <rect x="14" y="31" width="92" height="15" rx="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.3" />
              <rect x="20" y="37" width="46" height="3" rx="1.5" fill="currentColor" fillOpacity="0.72" />
              <rect x="74" y="34" width="26" height="9" rx="3" fill="var(--accent)" />
              <text x="87" y="40.8" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">UNDO</text>
            </g>
          </svg>
        </div>
      );

    case 'pop-banner':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <rect x="8" y="6" width="104" height="13" rx="3" fill="var(--accent)" />
            <rect x="18" y="11" width="60" height="3" rx="1.5" fill="var(--bg)" />
            <rect x="88" y="10" width="16" height="5" rx="2.5" fill="var(--bg)" fillOpacity="0.5" />
            <rect x="16" y="26" width="88" height="6" rx="2" fill="var(--border)" fillOpacity="0.35" />
            <rect x="16" y="36" width="62" height="6" rx="2" fill="var(--border)" fillOpacity="0.25" />
          </svg>
        </div>
      );

    case 'pop-drawer':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="4" fill="var(--muted)" fillOpacity="0.14" stroke="var(--border)" strokeWidth="1" />
            <rect x="68" y="6" width="44" height="44" rx="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.5" />
            <rect x="75" y="14" width="26" height="4" rx="2" fill="var(--accent)" />
            <rect x="75" y="23" width="30" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
            <rect x="75" y="31" width="24" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
          </svg>
        </div>
      );

    case 'pop-sheet':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="26" y="5" width="68" height="46" rx="6" fill="var(--muted)" fillOpacity="0.16" stroke="var(--border)" strokeWidth="1" />
            <path d="M26 30 Q26 24 32 24 L88 24 Q94 24 94 30 L94 51 L26 51 Z" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.4" />
            <rect x="52" y="28" width="16" height="2.5" rx="1.2" fill="var(--accent)" />
            <rect x="35" y="35" width="50" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.65" />
            <rect x="35" y="42" width="34" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
          </svg>
        </div>
      );

    case 'pop-modal':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="4" fill="currentColor" fillOpacity="0.14" stroke="var(--border)" strokeWidth="1" />
            <rect x="28" y="13" width="64" height="30" rx="5" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.5" />
            <rect x="36" y="20" width="34" height="4" rx="2" fill="currentColor" fillOpacity="0.75" />
            <rect x="36" y="28" width="48" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
            <rect x="68" y="34" width="16" height="5" rx="2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'pop-confirm':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="20" y="9" width="80" height="38" rx="5" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.4" />
            <rect x="30" y="16" width="52" height="4" rx="2" fill="currentColor" fillOpacity="0.75" />
            <rect x="30" y="23" width="60" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
            <rect x="46" y="32" width="22" height="9" rx="3" stroke="var(--border)" strokeWidth="1.1" fill="none" />
            <rect x="72" y="32" width="22" height="9" rx="3" fill="var(--accent)" />
          </svg>
        </div>
      );

    /* ── 2. 로딩·진행 표시 (14) ── */
    case 'ld-dots':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-dots">
            <span />
            <span />
            <span />
          </div>
        </div>
      );

    case 'ld-circ':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="17" stroke="var(--border)" strokeWidth="4" />
            <path d="M60 11 A17 17 0 1 1 44 34" stroke="var(--accent)" strokeWidth="4" strokeLinecap="round" />
            <text x="60" y="31" fontSize="8.5" fill="currentColor" fontWeight="800" textAnchor="middle">72%</text>
          </svg>
        </div>
      );

    case 'ld-shimmer-txt':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <span className="dlx-pv-shimmer-text">Thinking...</span>
        </div>
      );

    case 'ld-pulse':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-pulse" />
        </div>
      );

    case 'ld-bar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-bar-track">
            <div className="dlx-pv-bar-fill" />
          </div>
        </div>
      );

    case 'ld-line':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M16 36 C28 12, 46 12, 60 28 C74 44, 92 44, 104 20" stroke="var(--border)" strokeWidth="2.5" strokeLinecap="round" />
            <path d="M16 36 C28 12, 46 12, 60 28 C70 39, 80 42, 88 38" stroke="var(--accent)" strokeWidth="2.8" strokeLinecap="round" />
            <circle cx="88" cy="38" r="3.2" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'ld-counter':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <text x="60" y="30" fontSize="18" fill="var(--accent)" fontWeight="800" textAnchor="middle">084%</text>
            <rect x="24" y="38" width="72" height="5" rx="2.5" fill="var(--border)" fillOpacity="0.4" />
            <rect x="24" y="38" width="60" height="5" rx="2.5" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'ld-orbit':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-orbit" />
        </div>
      );

    case 'ld-skeleton':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-skeleton">
            <div className="dlx-pv-skeleton-line" />
            <div className="dlx-pv-skeleton-line is-short" />
          </div>
        </div>
      );

    case 'ld-wavy':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M16 28 Q26 18 36 28 T56 28 T76 28" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" />
            <line x1="76" y1="28" x2="104" y2="28" stroke="var(--border)" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="16" cy="28" r="4" fill="var(--accent)" />
            <circle cx="46" cy="28" r="4" fill="var(--accent)" />
            <circle cx="76" cy="28" r="4.5" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2.2" />
            <circle cx="104" cy="28" r="3.5" fill="var(--border)" />
          </svg>
        </div>
      );

    case 'ld-pull-refresh':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="18" y="5" width="84" height="46" rx="5" stroke="var(--border)" strokeWidth="1.1" />
            <g className="dlx-pv-pull-spin">
              <circle cx="60" cy="15" r="5" stroke="var(--border)" strokeWidth="1.6" />
              <path d="M60 10 A5 5 0 0 1 65 15" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
            </g>
            <g className="dlx-pv-pull-card">
              <rect x="26" y="24" width="68" height="10" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1" />
              <rect x="26" y="37" width="52" height="8" rx="2.5" fill="var(--border)" fillOpacity="0.35" />
            </g>
          </svg>
        </div>
      );

    case 'ld-typing-bubble':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-typing-bubble">
            <div className="dlx-pv-dots">
              <span />
              <span />
              <span />
            </div>
          </div>
        </div>
      );

    case 'ld-progress-bar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-det-wrap">
            <div className="dlx-pv-det-track">
              <div className="dlx-pv-det-fill" />
            </div>
            <span className="dlx-pv-det-label">75%</span>
          </div>
        </div>
      );

    case 'ld-scroll-progress':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-scroll-frame">
            <div className="dlx-pv-scroll-bar" />
            <div className="dlx-pv-scroll-lines">
              <span />
              <span />
              <span />
            </div>
          </div>
        </div>
      );

    /* ── 3. 인터랙션·모션 (24) ── */
    case 'int-page':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="44" height="36" rx="4" fill="var(--border)" fillOpacity="0.22" stroke="var(--border)" strokeWidth="1.2" />
            <rect x="64" y="10" width="44" height="36" rx="4" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.4" />
            <path d="M46 28 L72 28" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
            <polygon points="74,28 68,24.5 68,31.5" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'int-stagger':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="10" width="60" height="9" rx="3" fill="var(--accent)" />
            <rect x="28" y="24" width="60" height="9" rx="3" fill="var(--accent)" fillOpacity="0.65" />
            <rect x="42" y="38" width="60" height="9" rx="3" fill="var(--accent)" fillOpacity="0.35" />
          </svg>
        </div>
      );

    case 'int-sticky':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="6" width="92" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <rect x="14" y="6" width="92" height="12" rx="3" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.2" />
            <circle cx="98" cy="12" r="2.2" fill="var(--accent)" />
            <rect x="22" y="24" width="76" height="6" rx="2" fill="var(--muted)" fillOpacity="0.3" />
            <rect x="22" y="34" width="60" height="6" rx="2" fill="var(--muted)" fillOpacity="0.22" />
          </svg>
        </div>
      );

    case 'int-parallax':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="8" width="62" height="32" rx="4" fill="var(--muted)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1" />
            <rect x="30" y="14" width="62" height="32" rx="4" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="46" y="20" width="60" height="28" rx="4" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.5" />
            <circle cx="76" cy="34" r="5" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'int-rubber':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="16" y1="10" x2="104" y2="10" stroke="var(--border)" strokeWidth="1.5" />
            <path d="M24 10 Q60 44 96 10" stroke="var(--accent)" strokeWidth="2.2" fill="var(--accent)" fillOpacity="0.14" />
            <circle cx="60" cy="28" r="5" fill="var(--accent)" />
            <path d="M60 35 L60 46 M56 42 L60 46 L64 42" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'int-optimistic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M40 36 C40 36 26 27 26 19 C26 15 29 12 33 12 C36 12 38 14 40 16 C42 14 44 12 47 12 C51 12 54 15 54 19 C54 27 40 36 40 36 Z" fill="var(--accent)" />
            <path d="M62 26 L78 26" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="2 2" />
            <circle cx="90" cy="26" r="10" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.4" />
            <path d="M85 26 L88.5 29.5 L95 22.5" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'int-magnetic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="34" y="16" width="52" height="24" rx="12" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.6" />
            <circle cx="60" cy="28" r="4" fill="var(--accent)" />
            <path d="M20 28 C26 28 28 28 32 28" stroke="var(--muted)" strokeWidth="1.4" strokeDasharray="2 2" />
            <path d="M100 28 C94 28 92 28 88 28" stroke="var(--muted)" strokeWidth="1.4" strokeDasharray="2 2" />
            <polygon points="94,16 102,22 96,24 98,29 94,25 91,28" fill="currentColor" />
          </svg>
        </div>
      );

    case 'int-cursor':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="34,14 34,38 41,32 46,42 50,40 45,30 53,30" fill="currentColor" />
            <rect x="58" y="18" width="44" height="20" rx="10" fill="var(--accent)" />
            <text x="80" y="31" fontSize="8" fill="var(--bg)" fontWeight="800" textAnchor="middle">VIEW</text>
          </svg>
        </div>
      );

    case 'int-confetti':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="30" r="6" fill="var(--accent)" />
            <rect x="30" y="14" width="7" height="4" rx="1" fill="var(--accent)" transform="rotate(-24 30 14)" />
            <rect x="82" y="12" width="7" height="4" rx="1" fill="currentColor" transform="rotate(28 82 12)" />
            <polygon points="44,44 49,38 52,45" fill="var(--accent)" fillOpacity="0.7" />
            <circle cx="88" cy="38" r="3" fill="var(--accent)" fillOpacity="0.8" />
            <circle cx="26" cy="36" r="2.5" fill="var(--muted)" />
            <rect x="66" y="42" width="6" height="3.5" rx="1" fill="var(--muted)" transform="rotate(-18 66 42)" />
          </svg>
        </div>
      );

    case 'int-egg':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M60 10 C48 10 42 26 44 37 C46 45 52 48 60 48 C68 48 74 45 76 37 C78 26 72 10 60 10 Z" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.6" />
            <polyline points="45,28 52,24 59,29 66,24 75,28" stroke="var(--accent)" strokeWidth="1.5" />
            <path d="M88 12 L90 17 L95 19 L90 21 L88 26 L86 21 L81 19 L86 17 Z" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'int-check-draw':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="17" fill="var(--sem-success-bg, var(--accent-soft))" stroke="var(--sem-success, var(--accent))" strokeWidth="2" />
            <path className="dlx-pv-check-path" d="M51 28.5 L57.5 35 L70 21.5" stroke="var(--sem-success, var(--accent))" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'int-shake':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-shake-box">
            <span className="dlx-pv-shake-dots">••••</span>
            <span className="dlx-pv-shake-mark">!</span>
          </div>
        </div>
      );

    case 'int-like-pop':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <g className="dlx-pv-heart-sparks">
              <circle cx="42" cy="14" r="2" fill="var(--sem-danger, var(--accent))" />
              <circle cx="78" cy="14" r="2" fill="var(--accent)" />
              <circle cx="36" cy="30" r="1.8" fill="var(--accent)" />
              <circle cx="84" cy="30" r="1.8" fill="var(--sem-danger, var(--accent))" />
              <circle cx="60" cy="9" r="1.8" fill="var(--sem-danger, var(--accent))" />
            </g>
            <path
              className="dlx-pv-heart-pop"
              d="M60 41 C60 41 44 31 44 22 C44 17.5 47.5 14.5 51.8 14.5 C55.2 14.5 58 16.5 60 19.2 C62 16.5 64.8 14.5 68.2 14.5 C72.5 14.5 76 17.5 76 22 C76 31 60 41 60 41 Z"
              fill="var(--sem-danger, var(--accent))"
            />
          </svg>
        </div>
      );

    case 'int-double-tap':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="20" y="6" width="80" height="44" rx="6" fill="var(--border)" fillOpacity="0.24" stroke="var(--border)" strokeWidth="1.2" />
            <circle className="dlx-pv-dtap-ring" cx="60" cy="28" r="14" stroke="var(--sem-danger, var(--accent))" strokeWidth="1.5" />
            <path
              className="dlx-pv-dtap-heart"
              d="M60 39 C60 39 46 30.5 46 22.8 C46 19 49 16.5 52.6 16.5 C55.5 16.5 58.2 18.2 60 20.6 C61.8 18.2 64.5 16.5 67.4 16.5 C71 16.5 74 19 74 22.8 C74 30.5 60 39 60 39 Z"
              fill="var(--sem-danger, var(--accent))"
            />
          </svg>
        </div>
      );

    case 'int-bookmark':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path
              className="dlx-pv-bookmark-icon"
              d="M47 11 H73 V45 L60 36 L47 45 Z"
              fill="var(--accent)"
              stroke="var(--accent)"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      );

    case 'int-star-rating':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-stars">
            {[0, 1, 2, 3, 4].map((idx) => (
              <svg key={idx} className={idx < 4 ? 'dlx-pv-star-item is-filled' : 'dlx-pv-star-item'} viewBox="0 0 20 20" fill="none">
                <polygon
                  points="10,2 12.6,7.2 18.2,8 14.1,12 15.1,17.6 10,14.9 4.9,17.6 5.9,12 1.8,8 7.4,7.2"
                  fill={idx < 4 ? 'var(--accent)' : 'none'}
                  stroke="var(--accent)"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
            ))}
          </div>
        </div>
      );

    case 'int-num-roll':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-num-pill">
            <span>12</span>
            <span className="dlx-pv-num-window">
              <span className="dlx-pv-num-reel">
                <span>7</span>
                <span>8</span>
                <span>9</span>
              </span>
            </span>
          </div>
        </div>
      );

    case 'int-wishlist':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-wishlist-btn">
            <span className="dlx-pv-wishlist-heart">♥</span>
            <span>찜하기</span>
          </div>
        </div>
      );

    case 'int-notif-dot':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M51 35 H69 L67 31 V24 A7 7 0 0 0 53 24 V31 Z" fill="var(--border)" fillOpacity="0.45" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M57 38 A3 3 0 0 0 63 38" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <g className="dlx-pv-notif-badge">
              <circle cx="69" cy="18" r="7.5" fill="var(--sem-danger, var(--accent))" />
              <text x="69" y="20.8" fontSize="8.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">3</text>
            </g>
          </svg>
        </div>
      );

    case 'int-live-badge':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-live-pill">
            <span className="dlx-pv-live-dot" />
            <span>LIVE</span>
          </div>
        </div>
      );

    case 'int-status-dot':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-status-dots">
            <span className="dlx-pv-sdot is-ok" />
            <span className="dlx-pv-sdot is-warn" />
            <span className="dlx-pv-sdot is-err" />
            <span className="dlx-pv-sdot is-run" />
          </div>
        </div>
      );

    case 'int-status-indicator':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-status-ind">
            <span className="dlx-pv-status-beacon">
              <span className="dlx-pv-status-ring" />
              <span className="dlx-pv-status-core" />
            </span>
            <span className="dlx-pv-status-label">정상 가동</span>
          </div>
        </div>
      );

    case 'int-presence-indicator':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-presence-row">
            <span className="dlx-pv-avatar">
              <span className="dlx-pv-avatar-glyph">A</span>
              <span className="dlx-pv-presence-dot is-online" />
            </span>
            <span className="dlx-pv-avatar">
              <span className="dlx-pv-avatar-glyph">B</span>
              <span className="dlx-pv-presence-dot is-away" />
            </span>
            <span className="dlx-pv-avatar">
              <span className="dlx-pv-avatar-glyph">C</span>
              <span className="dlx-pv-presence-dot is-busy" />
            </span>
          </div>
        </div>
      );

    case 'int-status-badge':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-status-pills">
            <span className="dlx-pv-status-pill is-ok">
              <span className="dlx-pv-sdot is-ok" />
              <span>정상</span>
            </span>
            <span className="dlx-pv-status-pill is-run">
              <span className="dlx-pv-sdot is-run" />
              <span>진행중</span>
            </span>
          </div>
        </div>
      );

    /* ── 4. 탭·필터 전환 (9) ── */
    case 'tab-underline':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="34" x2="108" y2="34" stroke="var(--border)" strokeWidth="1.2" />
            <rect x="16" y="21" width="24" height="5" rx="2" fill="var(--accent)" />
            <rect x="48" y="21" width="24" height="5" rx="2" fill="var(--muted)" fillOpacity="0.55" />
            <rect x="80" y="21" width="24" height="5" rx="2" fill="var(--muted)" fillOpacity="0.4" />
            <rect x="14" y="32" width="28" height="3.5" rx="1.5" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'tab-pill':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="18" width="32" height="20" rx="10" fill="var(--accent)" />
            <rect x="20" y="26.5" width="16" height="3" rx="1.5" fill="var(--bg)" />
            <rect x="48" y="18" width="28" height="20" rx="10" stroke="var(--border)" strokeWidth="1" />
            <rect x="55" y="26.5" width="14" height="3" rx="1.5" fill="var(--muted)" />
            <rect x="80" y="18" width="28" height="20" rx="10" stroke="var(--border)" strokeWidth="1" />
            <rect x="87" y="26.5" width="14" height="3" rx="1.5" fill="var(--muted)" />
          </svg>
        </div>
      );

    case 'tab-seg':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="16" width="96" height="24" rx="12" fill="var(--border)" fillOpacity="0.3" stroke="var(--border)" strokeWidth="1" />
            <rect x="15" y="19" width="30" height="18" rx="9" fill="var(--accent)" />
            <rect x="22" y="26.5" width="16" height="3" rx="1.5" fill="var(--bg)" />
            <rect x="54" y="26.5" width="14" height="3" rx="1.5" fill="var(--muted)" />
            <rect x="84" y="26.5" width="14" height="3" rx="1.5" fill="var(--muted)" />
          </svg>
        </div>
      );

    case 'tab-bottom':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="26" y="5" width="68" height="46" rx="6" stroke="var(--border)" strokeWidth="1.2" />
            <line x1="26" y1="36" x2="94" y2="36" stroke="var(--border)" strokeWidth="1" />
            {[38, 53, 68, 82].map((cx, idx) => (
              <circle key={cx} cx={cx} cy="43.5" r={idx === 0 ? '3.5' : '2.8'} fill={idx === 0 ? 'var(--accent)' : 'var(--muted)'} fillOpacity={idx === 0 ? '1' : '0.55'} />
            ))}
          </svg>
        </div>
      );

    case 'tab-scroll':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="19" width="26" height="18" rx="9" fill="var(--accent)" />
            <rect x="38" y="19" width="26" height="18" rx="9" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="68" y="19" width="26" height="18" rx="9" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="98" y="19" width="16" height="18" rx="9" stroke="var(--border)" strokeWidth="1.1" strokeOpacity="0.45" />
            <path d="M104 28 L112 28 M109 25 L112 28 L109 31" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'tab-sticky':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="6" width="92" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <rect x="14" y="12" width="92" height="12" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1" />
            <rect x="20" y="16" width="18" height="4" rx="1.5" fill="var(--accent)" />
            <rect x="44" y="16" width="18" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
            <rect x="68" y="16" width="18" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
            <rect x="22" y="30" width="76" height="5" rx="2" fill="var(--border)" fillOpacity="0.4" />
            <rect x="22" y="39" width="54" height="5" rx="2" fill="var(--border)" fillOpacity="0.3" />
          </svg>
        </div>
      );

    case 'tab-badge':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="19" width="44" height="18" rx="9" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3" />
            <rect x="20" y="26.5" width="16" height="3" rx="1.5" fill="currentColor" />
            <circle cx="46" cy="28" r="6" fill="var(--accent)" />
            <text x="46" y="30.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">9</text>
            <rect x="64" y="19" width="44" height="18" rx="9" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="72" y="26.5" width="16" height="3" rx="1.5" fill="var(--muted)" />
            <circle cx="98" cy="28" r="5.5" fill="var(--border)" />
            <text x="98" y="30.5" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">2</text>
          </svg>
        </div>
      );

    case 'tab-chips':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="11" width="38" height="15" rx="7.5" fill="var(--accent)" />
            <path d="M19 18.5 L21.5 21 L26 16" stroke="var(--bg)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="56" y="11" width="44" height="15" rx="7.5" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="12" y="31" width="46" height="15" rx="7.5" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="64" y="31" width="38" height="15" rx="7.5" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.2" />
            <path d="M71 38.5 L73.5 41 L78 36" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'tab-vertical':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="8" width="96" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
            <line x1="46" y1="8" x2="46" y2="48" stroke="var(--border)" strokeWidth="1" />
            <rect x="16" y="13" width="26" height="8" rx="2" fill="var(--accent)" fillOpacity="0.25" />
            <rect x="12" y="13" width="3" height="8" rx="1" fill="var(--accent)" />
            <rect x="16" y="25" width="22" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
            <rect x="16" y="34" width="20" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.35" />
            <rect x="54" y="15" width="44" height="26" rx="3" fill="var(--border)" fillOpacity="0.2" />
          </svg>
        </div>
      );

    /* ── 5. 디자인 컨셉·스타일 (13) ── */
    case 'st-liquid':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-glass">Liquid Glass</div>
        </div>
      );

    case 'st-bento':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="52" height="26" rx="5" fill="var(--accent)" fillOpacity="0.26" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="66" y="6" width="44" height="44" rx="5" fill="var(--border)" fillOpacity="0.28" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="10" y="36" width="24" height="14" rx="4" fill="var(--border)" fillOpacity="0.35" />
            <rect x="38" y="36" width="24" height="14" rx="4" fill="var(--accent)" fillOpacity="0.55" />
          </svg>
        </div>
      );

    case 'st-darktech':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="100" height="44" rx="4" fill="currentColor" fillOpacity="0.1" stroke="var(--accent)" strokeWidth="1.2" />
            {[26, 46, 66, 86].map((x) => (
              <line key={x} x1={x} y1="6" x2={x} y2="50" stroke="var(--border)" strokeWidth="0.6" strokeOpacity="0.6" />
            ))}
            {[18, 30, 42].map((y) => (
              <line key={y} x1="10" y1={y} x2="110" y2={y} stroke="var(--border)" strokeWidth="0.6" strokeOpacity="0.6" />
            ))}
            <polyline points="18,38 42,24 64,30 98,14" stroke="var(--accent)" strokeWidth="2" />
            <circle cx="98" cy="14" r="3" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'st-editorial':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="10" x2="106" y2="10" stroke="currentColor" strokeWidth="1.4" />
            <text x="16" y="29" fontSize="14" fill="currentColor" fontFamily="Georgia, serif" fontWeight="700">Aa</text>
            <line x1="48" y1="16" x2="48" y2="46" stroke="var(--border)" strokeWidth="1" />
            <rect x="55" y="18" width="48" height="3.5" rx="1" fill="currentColor" fillOpacity="0.7" />
            <rect x="55" y="26" width="42" height="3" rx="1" fill="var(--muted)" />
            <rect x="55" y="33" width="46" height="3" rx="1" fill="var(--muted)" fillOpacity="0.65" />
            <line x1="14" y1="46" x2="106" y2="46" stroke="var(--border)" strokeWidth="1" />
          </svg>
        </div>
      );

    case 'st-kinetic':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <text x="8" y="22" fontSize="14" fill="var(--muted)" fontWeight="900" fillOpacity="0.45">MOVE</text>
            <text x="26" y="36" fontSize="15" fill="var(--accent)" fontWeight="900">KINETIC</text>
            <text x="48" y="50" fontSize="13" fill="currentColor" fontWeight="900" fillOpacity="0.6">TYPE</text>
          </svg>
        </div>
      );

    case 'st-scroll3d':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="22,36 56,14 98,20 64,44" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.4" />
            <polygon points="26,28 58,9 94,14 62,34" fill="var(--bg)" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="58" cy="21" r="4" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'st-grain':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <defs>
              <linearGradient id="dlx-ui-grain-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.65" />
                <stop offset="100%" stopColor="var(--muted)" stopOpacity="0.2" />
              </linearGradient>
            </defs>
            <rect x="12" y="8" width="96" height="40" rx="7" fill="url(#dlx-ui-grain-grad)" stroke="var(--border)" strokeWidth="1" />
            {[24, 38, 52, 68, 82, 94].map((x, idx) => (
              <circle key={x} cx={x} cy={18 + (idx % 3) * 10} r="1.2" fill="currentColor" fillOpacity="0.55" />
            ))}
          </svg>
        </div>
      );

    case 'st-brutal':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-brutal">BRUTAL</div>
        </div>
      );

    case 'st-maximal':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="44" height="34" rx="4" fill="var(--accent)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.4" transform="rotate(-6 34 27)" />
            <circle cx="78" cy="26" r="16" fill="var(--accent)" fillOpacity="0.7" />
            <polygon points="56,12 62,24 75,25 65,33 68,46 56,39 44,46 47,33 37,25 50,24" fill="var(--bg)" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </div>
      );

    case 'st-pixel':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-pixel">8-BIT</div>
        </div>
      );

    case 'st-swiss':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="100" height="44" stroke="var(--border)" strokeWidth="1" />
            <rect x="10" y="6" width="38" height="44" fill="var(--accent)" />
            <rect x="24" y="21" width="10" height="3" fill="var(--bg)" />
            <rect x="27.5" y="17.5" width="3" height="10" fill="var(--bg)" />
            <text x="55" y="24" fontSize="10" fill="currentColor" fontWeight="900">GRID</text>
            <rect x="55" y="30" width="44" height="3.5" fill="var(--muted)" />
            <rect x="55" y="37" width="32" height="3.5" fill="var(--muted)" fillOpacity="0.6" />
          </svg>
        </div>
      );

    case 'st-clay':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-clay">Clay 3D</div>
        </div>
      );

    case 'st-y2k':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-chrome">Y2K ★</div>
        </div>
      );

    /* ── 6. 레이아웃·그리드 (8) ── */
    case 'lay-bento':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="48" height="44" rx="5" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="62" y="6" width="48" height="20" rx="4" fill="var(--border)" fillOpacity="0.32" />
            <rect x="62" y="30" width="22" height="20" rx="4" fill="var(--border)" fillOpacity="0.26" />
            <rect x="88" y="30" width="22" height="20" rx="4" fill="var(--accent)" fillOpacity="0.55" />
          </svg>
        </div>
      );

    case 'lay-masonry':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="6" width="28" height="24" rx="3" fill="var(--accent)" fillOpacity="0.4" />
            <rect x="12" y="33" width="28" height="17" rx="3" fill="var(--border)" fillOpacity="0.38" />
            <rect x="46" y="6" width="28" height="14" rx="3" fill="var(--border)" fillOpacity="0.38" />
            <rect x="46" y="23" width="28" height="27" rx="3" fill="var(--accent)" fillOpacity="0.7" />
            <rect x="80" y="6" width="28" height="28" rx="3" fill="var(--muted)" fillOpacity="0.35" />
            <rect x="80" y="37" width="28" height="13" rx="3" fill="var(--accent)" fillOpacity="0.3" />
          </svg>
        </div>
      );

    case 'lay-split':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="48" height="44" rx="4" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="62" y="6" width="48" height="44" rx="4" fill="var(--border)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="70" y="16" width="32" height="4" rx="1.5" fill="currentColor" fillOpacity="0.7" />
            <rect x="70" y="24" width="24" height="3.5" rx="1.5" fill="var(--muted)" />
            <rect x="70" y="34" width="22" height="8" rx="4" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'lay-holygrail':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="100" height="9" rx="2" fill="var(--accent)" fillOpacity="0.3" />
            <rect x="10" y="18" width="20" height="22" rx="2" fill="var(--border)" fillOpacity="0.38" />
            <rect x="33" y="18" width="54" height="22" rx="2" stroke="var(--accent)" strokeWidth="1.2" fill="var(--accent)" fillOpacity="0.12" />
            <rect x="90" y="18" width="20" height="22" rx="2" fill="var(--border)" fillOpacity="0.38" />
            <rect x="10" y="43" width="100" height="7" rx="2" fill="var(--muted)" fillOpacity="0.28" />
          </svg>
        </div>
      );

    case 'lay-hero':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="12" width="48" height="6" rx="2" fill="currentColor" fillOpacity="0.8" />
            <rect x="12" y="22" width="40" height="3.5" rx="1.5" fill="var(--muted)" />
            <rect x="12" y="32" width="30" height="10" rx="5" fill="var(--accent)" />
            <rect x="68" y="10" width="40" height="36" rx="5" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2" />
            <circle cx="88" cy="28" r="8" fill="var(--accent)" fillOpacity="0.55" />
          </svg>
        </div>
      );

    case 'lay-sidebar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="28" height="44" rx="4" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="16" y="13" width="16" height="3.5" rx="1.5" fill="var(--accent)" />
            <rect x="16" y="21" width="14" height="3" rx="1.5" fill="var(--muted)" />
            <rect x="16" y="28" width="16" height="3" rx="1.5" fill="var(--muted)" />
            <rect x="43" y="6" width="67" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
            <rect x="50" y="13" width="52" height="12" rx="2" fill="var(--border)" fillOpacity="0.28" />
            <rect x="50" y="30" width="52" height="12" rx="2" fill="var(--border)" fillOpacity="0.2" />
          </svg>
        </div>
      );

    case 'lay-cards':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            {[0, 1].map((row) =>
              [0, 1, 2].map((col) => (
                <rect
                  key={`${row}-${col}`}
                  x={12 + col * 34}
                  y={8 + row * 22}
                  width="28"
                  height="18"
                  rx="3"
                  fill={row === 0 && col === 0 ? 'var(--accent)' : 'var(--border)'}
                  fillOpacity={row === 0 && col === 0 ? '0.32' : '0.26'}
                  stroke={row === 0 && col === 0 ? 'var(--accent)' : 'var(--border)'}
                  strokeWidth="1"
                />
              )),
            )}
          </svg>
        </div>
      );

    case 'lay-asym':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="8" width="64" height="22" rx="3" fill="var(--accent)" fillOpacity="0.26" stroke="var(--accent)" strokeWidth="1.2" />
            <rect x="82" y="16" width="28" height="32" rx="3" fill="var(--border)" fillOpacity="0.34" />
            <rect x="26" y="35" width="48" height="13" rx="3" fill="var(--muted)" fillOpacity="0.32" />
          </svg>
        </div>
      );

    /* ── 7. 버튼·CTA (8) ── */
    case 'btn-solid':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="24" y="15" width="72" height="26" rx="7" fill="var(--accent)" />
            <text x="60" y="31.5" fontSize="9.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">Primary</text>
          </svg>
        </div>
      );

    case 'btn-ghost':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="24" y="15" width="72" height="26" rx="7" stroke="var(--accent)" strokeWidth="1.6" fill="none" />
            <text x="60" y="31.5" fontSize="9.5" fill="var(--accent)" fontWeight="700" textAnchor="middle">Outline</text>
          </svg>
        </div>
      );

    case 'btn-fab':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="6" width="96" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
            <circle cx="92" cy="36" r="11" fill="var(--accent)" />
            <line x1="87" y1="36" x2="97" y2="36" stroke="var(--bg)" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="92" y1="31" x2="92" y2="41" stroke="var(--bg)" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'btn-split':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="18" y="16" width="84" height="24" rx="6" fill="var(--accent)" />
            <line x1="78" y1="16" x2="78" y2="40" stroke="var(--bg)" strokeWidth="1.4" strokeOpacity="0.65" />
            <text x="48" y="31" fontSize="9" fill="var(--bg)" fontWeight="800" textAnchor="middle">Save</text>
            <polygon points="86,26 94,26 90,32" fill="var(--bg)" />
          </svg>
        </div>
      );

    case 'btn-toggle':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="20" y="17" width="34" height="22" rx="11" fill="var(--border)" fillOpacity="0.55" />
            <circle cx="31" cy="28" r="8" fill="var(--bg)" />
            <rect x="66" y="17" width="34" height="22" rx="11" fill="var(--accent)" />
            <circle cx="89" cy="28" r="8" fill="var(--bg)" />
          </svg>
        </div>
      );

    case 'btn-pill':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="18" y="14" width="84" height="28" rx="14" fill="var(--accent)" />
            <text x="54" y="31.5" fontSize="9.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">Get Started</text>
            <path d="M86 28 L93 28 M90 25 L93 28 L90 31" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );

    case 'btn-load':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="20" y="15" width="80" height="26" rx="7" fill="var(--accent)" fillOpacity="0.78" />
            <circle cx="42" cy="28" r="5.5" stroke="var(--bg)" strokeWidth="2" strokeOpacity="0.35" />
            <path d="M42 22.5 A5.5 5.5 0 0 1 47.5 28" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" />
            <rect x="54" y="26" width="32" height="4" rx="2" fill="var(--bg)" />
          </svg>
        </div>
      );

    case 'btn-danger':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="22" y="15" width="76" height="26" rx="7" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.8" />
            <line x1="36" y1="24" x2="44" y2="32" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
            <line x1="44" y1="24" x2="36" y2="32" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
            <text x="69" y="31.5" fontSize="9.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">Delete</text>
          </svg>
        </div>
      );

    /* ── 8. 입력·폼·검색 (12) ── */
    case 'in-float':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="16" width="92" height="26" rx="5" stroke="var(--accent)" strokeWidth="1.4" />
            <rect x="22" y="11" width="30" height="9" fill="var(--bg)" />
            <text x="24" y="18.5" fontSize="7.5" fill="var(--accent)" fontWeight="700">Email</text>
            <rect x="24" y="28" width="52" height="4" rx="2" fill="currentColor" fillOpacity="0.65" />
          </svg>
        </div>
      );

    case 'in-valid':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="12" width="92" height="22" rx="5" stroke="var(--accent)" strokeWidth="1.4" />
            <rect x="22" y="21" width="52" height="4" rx="2" fill="currentColor" fillOpacity="0.65" />
            <circle cx="95" cy="23" r="5.5" fill="var(--accent)" />
            <path d="M92.5 23 L94.5 25 L98 21" stroke="var(--bg)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="16" y="39" width="44" height="3.5" rx="1.5" fill="var(--accent)" fillOpacity="0.7" />
          </svg>
        </div>
      );

    case 'in-combo':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="6" width="92" height="14" rx="3" stroke="var(--accent)" strokeWidth="1.3" />
            <rect x="20" y="11.5" width="34" height="3" rx="1.5" fill="currentColor" />
            <rect x="14" y="23" width="92" height="27" rx="3" stroke="var(--border)" strokeWidth="1.1" fill="var(--surface)" />
            <rect x="17" y="26" width="86" height="9" rx="2" fill="var(--accent)" fillOpacity="0.22" />
            <rect x="22" y="29" width="42" height="3" rx="1.5" fill="var(--accent)" />
            <rect x="22" y="40" width="50" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
          </svg>
        </div>
      );

    case 'in-tags':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="14" width="100" height="28" rx="6" stroke="var(--border)" strokeWidth="1.2" />
            <rect x="15" y="20" width="32" height="16" rx="8" fill="var(--accent)" fillOpacity="0.26" stroke="var(--accent)" strokeWidth="1" />
            <text x="27" y="30.5" fontSize="7" fill="currentColor" fontWeight="700" textAnchor="middle">UI ×</text>
            <rect x="51" y="20" width="36" height="16" rx="8" fill="var(--accent)" fillOpacity="0.26" stroke="var(--accent)" strokeWidth="1" />
            <text x="69" y="30.5" fontSize="7" fill="currentColor" fontWeight="700" textAnchor="middle">UX ×</text>
            <line x1="93" y1="22" x2="93" y2="34" stroke="var(--accent)" strokeWidth="1.5" />
          </svg>
        </div>
      );

    case 'in-slider':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="28" x2="106" y2="28" stroke="var(--border)" strokeWidth="4" strokeLinecap="round" />
            <line x1="34" y1="28" x2="82" y2="28" stroke="var(--accent)" strokeWidth="4" strokeLinecap="round" />
            <circle cx="34" cy="28" r="6" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2.2" />
            <circle cx="82" cy="28" r="6" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2.2" />
          </svg>
        </div>
      );

    case 'in-wizard':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="24" y1="15" x2="96" y2="15" stroke="var(--border)" strokeWidth="1.6" />
            <line x1="24" y1="15" x2="60" y2="15" stroke="var(--accent)" strokeWidth="1.8" />
            <circle cx="24" cy="15" r="5" fill="var(--accent)" />
            <circle cx="60" cy="15" r="5.5" fill="var(--bg)" stroke="var(--accent)" strokeWidth="2" />
            <circle cx="96" cy="15" r="5" fill="var(--border)" />
            <rect x="20" y="28" width="80" height="18" rx="4" stroke="var(--border)" strokeWidth="1.1" fill="var(--border)" fillOpacity="0.16" />
            <rect x="28" y="35" width="44" height="4" rx="2" fill="var(--muted)" fillOpacity="0.6" />
          </svg>
        </div>
      );

    case 'in-otp':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            {['7', '3', '9', ''].map((ch, idx) => (
              <g key={idx}>
                <rect
                  x={16 + idx * 23}
                  y="14"
                  width="19"
                  height="28"
                  rx="4"
                  fill={idx === 3 ? 'none' : 'var(--accent)'}
                  fillOpacity={idx === 3 ? '0' : '0.16'}
                  stroke={idx === 3 ? 'var(--accent)' : 'var(--border)'}
                  strokeWidth={idx === 3 ? '1.6' : '1.2'}
                />
                {ch && (
                  <text x={25.5 + idx * 23} y="32" fontSize="12" fill="currentColor" fontWeight="800" textAnchor="middle">
                    {ch}
                  </text>
                )}
              </g>
            ))}
          </svg>
        </div>
      );

    case 'in-drop':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="8" width="92" height="40" rx="6" fill="var(--accent)" fillOpacity="0.08" stroke="var(--accent)" strokeWidth="1.4" strokeDasharray="4 3" />
            <path d="M60 36 L60 20 M53 26 L60 19 L67 26" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="46" y1="40" x2="74" y2="40" stroke="var(--muted)" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </div>
      );

    case 'in-switch':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-switch-track">
            <span className="dlx-pv-switch-knob" />
          </div>
        </div>
      );

    case 'in-checkbox':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <g className="dlx-pv-checkbox-box">
              <rect x="46" y="14" width="28" height="28" rx="6" fill="var(--accent)" />
              <path className="dlx-pv-checkbox-mark" d="M53.5 28.5 L58.5 33.5 L67.5 23.5" stroke="var(--bg)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          </svg>
        </div>
      );

    case 'in-radio':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="42" cy="28" r="10" stroke="var(--border)" strokeWidth="2" />
            <circle cx="78" cy="28" r="10" stroke="var(--accent)" strokeWidth="2" />
            <circle className="dlx-pv-radio-dot" cx="78" cy="28" r="5.5" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'in-stepper':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-stepper">
            <span className="dlx-pv-stepper-btn">−</span>
            <span className="dlx-pv-stepper-val">2</span>
            <span className="dlx-pv-stepper-btn is-plus">+</span>
          </div>
        </div>
      );

    /* ── 9. 내비게이션 (8) ── */
    case 'nav-bread':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="24" width="22" height="8" rx="3" fill="var(--muted)" fillOpacity="0.4" />
            <path d="M37 25 L41 28 L37 31" stroke="var(--muted)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="46" y="24" width="24" height="8" rx="3" fill="var(--muted)" fillOpacity="0.55" />
            <path d="M75 25 L79 28 L75 31" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="84" y="24" width="26" height="8" rx="3" fill="var(--accent)" />
          </svg>
        </div>
      );

    case 'nav-rail':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="6" width="18" height="44" rx="4" fill="var(--border)" fillOpacity="0.24" stroke="var(--border)" strokeWidth="1" />
            <circle cx="21" cy="15" r="4" fill="var(--accent)" />
            <circle cx="21" cy="28" r="3.2" fill="var(--muted)" fillOpacity="0.6" />
            <circle cx="21" cy="40" r="3.2" fill="var(--muted)" fillOpacity="0.45" />
            <rect x="36" y="6" width="72" height="44" rx="4" stroke="var(--border)" strokeWidth="1" />
          </svg>
        </div>
      );

    case 'nav-mega':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="100" height="10" rx="2" fill="var(--border)" fillOpacity="0.3" />
            <rect x="16" y="9" width="18" height="4" rx="1.5" fill="var(--accent)" />
            <rect x="10" y="19" width="100" height="31" rx="4" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" />
            {[16, 48, 80].map((x) => (
              <g key={x}>
                <rect x={x} y="25" width="22" height="4" rx="1.5" fill="currentColor" fillOpacity="0.65" />
                <rect x={x} y="33" width="18" height="3" rx="1" fill="var(--muted)" fillOpacity="0.55" />
                <rect x={x} y="40" width="20" height="3" rx="1" fill="var(--muted)" fillOpacity="0.4" />
              </g>
            ))}
          </svg>
        </div>
      );

    case 'nav-cmdk':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="8" width="92" height="40" rx="6" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.4" />
            <line x1="14" y1="22" x2="106" y2="22" stroke="var(--border)" strokeWidth="1" />
            <circle cx="23" cy="15" r="3" stroke="var(--accent)" strokeWidth="1.3" />
            <rect x="30" y="13.5" width="36" height="3" rx="1.5" fill="currentColor" fillOpacity="0.65" />
            <rect x="82" y="11" width="18" height="8" rx="2" fill="var(--border)" fillOpacity="0.5" />
            <text x="91" y="17.5" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">⌘K</text>
            <rect x="20" y="27" width="80" height="7" rx="2" fill="var(--accent)" fillOpacity="0.2" />
            <rect x="20" y="37" width="54" height="5" rx="2" fill="var(--muted)" fillOpacity="0.35" />
          </svg>
        </div>
      );

    case 'nav-page':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            {['‹', '1', '2', '3', '›'].map((label, idx) => {
              const active = idx === 2;
              return (
                <g key={label}>
                  <rect
                    x={14 + idx * 19}
                    y="19"
                    width="16"
                    height="18"
                    rx="4"
                    fill={active ? 'var(--accent)' : 'var(--border)'}
                    fillOpacity={active ? '1' : '0.24'}
                  />
                  <text x={22 + idx * 19} y="31" fontSize="8.5" fill={active ? 'var(--bg)' : 'currentColor'} fontWeight="800" textAnchor="middle">
                    {label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      );

    case 'nav-step':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="20" y1="28" x2="100" y2="28" stroke="var(--border)" strokeWidth="2.5" />
            <line x1="20" y1="28" x2="60" y2="28" stroke="var(--accent)" strokeWidth="2.5" />
            <circle cx="20" cy="28" r="7" fill="var(--accent)" />
            <text x="20" y="31" fontSize="8" fill="var(--bg)" fontWeight="800" textAnchor="middle">1</text>
            <circle cx="60" cy="28" r="7" fill="var(--accent)" />
            <text x="60" y="31" fontSize="8" fill="var(--bg)" fontWeight="800" textAnchor="middle">2</text>
            <circle cx="100" cy="28" r="7" fill="var(--bg)" stroke="var(--border)" strokeWidth="1.6" />
            <text x="100" y="31" fontSize="8" fill="var(--muted)" fontWeight="700" textAnchor="middle">3</text>
          </svg>
        </div>
      );

    case 'nav-dock':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="20" y="26" width="80" height="20" rx="10" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.3" />
            <circle cx="36" cy="36" r="5" fill="var(--muted)" fillOpacity="0.55" />
            <circle cx="52" cy="34" r="7" fill="var(--accent)" />
            <circle cx="68" cy="36" r="5" fill="var(--muted)" fillOpacity="0.55" />
            <circle cx="84" cy="36" r="5" fill="var(--muted)" fillOpacity="0.45" />
          </svg>
        </div>
      );

    case 'nav-page-dots':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <div className="dlx-pv-page-dots">
            <span className="dlx-pv-page-dot is-active" />
            <span className="dlx-pv-page-dot" />
            <span className="dlx-pv-page-dot" />
            <span className="dlx-pv-page-dot" />
          </div>
        </div>
      );

    /* ── 10. 색감·타이포·질감 (7) ── */
    case 'ct-603010':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="14" width="60" height="28" rx="3" fill="var(--border)" fillOpacity="0.35" stroke="var(--border)" strokeWidth="1" />
            <rect x="70" y="14" width="30" height="28" fill="var(--muted)" fillOpacity="0.55" />
            <rect x="100" y="14" width="10" height="28" rx="2" fill="var(--accent)" />
            <text x="40" y="31" fontSize="8" fill="currentColor" fontWeight="700" textAnchor="middle">60%</text>
            <text x="85" y="31" fontSize="8" fill="var(--bg)" fontWeight="700" textAnchor="middle">30</text>
          </svg>
        </div>
      );

    case 'ct-tokens':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            {[
              { x: 24, op: '0.95', label: 'OK' },
              { x: 48, op: '0.68', label: 'WRN' },
              { x: 72, op: '0.45', label: 'ERR' },
              { x: 96, op: '0.28', label: 'INF' },
            ].map((item) => (
              <g key={item.label}>
                <circle cx={item.x} cy="24" r="9" fill="var(--accent)" fillOpacity={item.op} stroke="var(--border)" strokeWidth="1" />
                <text x={item.x} y="44" fontSize="6.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">
                  {item.label}
                </text>
              </g>
            ))}
          </svg>
        </div>
      );

    case 'ct-wcag':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="96" height="36" rx="5" fill="currentColor" />
            <text x="40" y="34" fontSize="15" fill="var(--bg)" fontWeight="900" textAnchor="middle">Aa</text>
            <rect x="64" y="19" width="36" height="18" rx="9" fill="var(--accent)" />
            <text x="82" y="31" fontSize="8.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">AAA</text>
          </svg>
        </div>
      );

    case 'ct-pair':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <text x="16" y="25" fontSize="16" fill="currentColor" fontFamily="Georgia, serif" fontWeight="700">Heading</text>
            <line x1="16" y1="31" x2="104" y2="31" stroke="var(--accent)" strokeWidth="1.2" />
            <text x="16" y="44" fontSize="9.5" fill="var(--muted)" fontFamily="sans-serif" fontWeight="600">Clean sans body copy</text>
          </svg>
        </div>
      );

    case 'ct-tabnum':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="40" y1="8" x2="40" y2="48" stroke="var(--border)" strokeWidth="0.8" strokeDasharray="2 2" />
            <line x1="60" y1="8" x2="60" y2="48" stroke="var(--border)" strokeWidth="0.8" strokeDasharray="2 2" />
            <line x1="80" y1="8" x2="80" y2="48" stroke="var(--border)" strokeWidth="0.8" strokeDasharray="2 2" />
            <text x="60" y="24" fontSize="12" fill="currentColor" fontFamily="monospace" fontWeight="700" textAnchor="middle">1 2 8 . 4</text>
            <text x="60" y="41" fontSize="12" fill="var(--accent)" fontFamily="monospace" fontWeight="700" textAnchor="middle">0 9 5 . 0</text>
          </svg>
        </div>
      );

    case 'ct-surface':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="10" width="30" height="36" rx="5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.1" />
            <rect x="45" y="10" width="30" height="36" rx="5" fill="var(--muted)" fillOpacity="0.28" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2" />
            <rect x="80" y="10" width="30" height="36" rx="5" fill="var(--accent)" fillOpacity="0.45" stroke="currentColor" strokeWidth="1" />
            <circle cx="95" cy="28" r="7" fill="var(--bg)" fillOpacity="0.35" />
          </svg>
        </div>
      );

    case 'ct-polarity':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="48" height="36" rx="4" fill="currentColor" />
            <circle cx="36" cy="28" r="8" fill="var(--bg)" />
            <circle cx="39" cy="26" r="6" fill="currentColor" />
            <rect x="60" y="10" width="48" height="36" rx="4" fill="var(--bg)" stroke="var(--border)" strokeWidth="1.4" />
            <circle cx="84" cy="28" r="6" fill="var(--accent)" />
          </svg>
        </div>
      );

    default:
      return (
        <div className="dlx-preview" data-preview-fallback="true" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="10" width="92" height="36" rx="6" stroke="var(--border)" strokeWidth="1.2" />
            <circle cx="60" cy="28" r="6" fill="var(--accent)" />
          </svg>
        </div>
      );
  }
}
