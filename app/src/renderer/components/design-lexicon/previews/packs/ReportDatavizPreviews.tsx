/**
 * 디자인·전문 용어 도우미 — `report-dataviz` (보고서·차트·시각화 50종) 미니 SVG 프리뷰.
 * DEC-33 준수: 정적 JSX SVG 전용, 인라인 스타일 속성 0건, HEX 리터럴 0건, tokens.css 변수·currentColor 기반.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function ReportDatavizPreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    case 'rp-bullet':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="96" height="12" rx="2" fill="var(--muted)" fillOpacity="0.16"/>
            <rect x="12" y="10" width="72" height="12" rx="2" fill="var(--muted)" fillOpacity="0.24"/>
            <rect x="12" y="13" width="64" height="6" rx="1.5" fill="var(--accent)"/>
            <line x1="84" y1="7" x2="84" y2="25" stroke="currentColor" strokeWidth="2"/>
            <rect x="12" y="33" width="96" height="12" rx="2" fill="var(--muted)" fillOpacity="0.16"/>
            <rect x="12" y="33" width="58" height="12" rx="2" fill="var(--muted)" fillOpacity="0.24"/>
            <rect x="12" y="36" width="82" height="6" rx="1.5" fill="var(--accent)" fillOpacity="0.8"/>
            <line x1="74" y1="30" x2="74" y2="48" stroke="currentColor" strokeWidth="2"/>
          </svg>
        </div>
      );

    case 'rp-bar-grouped':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <rect x="18" y="22" width="9" height="26" rx="1.5" fill="var(--accent)"/>
            <rect x="29" y="30" width="9" height="18" rx="1.5" fill="var(--muted)" fillOpacity="0.55"/>
            <rect x="49" y="12" width="9" height="36" rx="1.5" fill="var(--accent)"/>
            <rect x="60" y="20" width="9" height="28" rx="1.5" fill="var(--muted)" fillOpacity="0.55"/>
            <rect x="80" y="18" width="9" height="30" rx="1.5" fill="var(--accent)"/>
            <rect x="91" y="26" width="9" height="22" rx="1.5" fill="var(--muted)" fillOpacity="0.55"/>
          </svg>
        </div>
      );

    case 'rp-bar-diverging':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="60" y1="6" x2="60" y2="50" stroke="currentColor" strokeWidth="1.3"/>
            <rect x="60" y="10" width="38" height="7" rx="1.5" fill="var(--accent)"/>
            <rect x="34" y="20" width="26" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.6"/>
            <rect x="60" y="30" width="24" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.75"/>
            <rect x="20" y="40" width="40" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.8"/>
          </svg>
        </div>
      );

    case 'rp-lollipop':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="16" y1="8" x2="16" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="16" y1="13" x2="96" y2="13" stroke="var(--accent)" strokeWidth="1.8"/>
            <circle cx="96" cy="13" r="3.6" fill="var(--accent)"/>
            <line x1="16" y1="24" x2="80" y2="24" stroke="var(--accent)" strokeWidth="1.8" strokeOpacity="0.8"/>
            <circle cx="80" cy="24" r="3.6" fill="var(--accent)" fillOpacity="0.85"/>
            <line x1="16" y1="35" x2="62" y2="35" stroke="var(--muted)" strokeWidth="1.6"/>
            <circle cx="62" cy="35" r="3.4" fill="var(--muted)"/>
            <line x1="16" y1="45" x2="46" y2="45" stroke="var(--muted)" strokeWidth="1.6"/>
            <circle cx="46" cy="45" r="3.4" fill="var(--muted)" fillOpacity="0.7"/>
          </svg>
        </div>
      );

    case 'rp-dumbbell':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="22" y1="14" x2="94" y2="14" stroke="var(--border)" strokeWidth="2.2"/>
            <circle cx="22" cy="14" r="4" fill="var(--muted)"/>
            <circle cx="94" cy="14" r="4.2" fill="var(--accent)"/>
            <line x1="36" y1="28" x2="82" y2="28" stroke="var(--border)" strokeWidth="2.2"/>
            <circle cx="36" cy="28" r="4" fill="var(--muted)"/>
            <circle cx="82" cy="28" r="4.2" fill="var(--accent)"/>
            <line x1="28" y1="42" x2="68" y2="42" stroke="var(--border)" strokeWidth="2.2"/>
            <circle cx="28" cy="42" r="4" fill="var(--muted)"/>
            <circle cx="68" cy="42" r="4.2" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-dot-plot':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="12" x2="106" y2="12" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
            <line x1="14" y1="23" x2="106" y2="23" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
            <line x1="14" y1="34" x2="106" y2="34" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
            <line x1="14" y1="45" x2="106" y2="45" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
            <circle cx="92" cy="12" r="3.5" fill="var(--accent)"/>
            <circle cx="76" cy="23" r="3.5" fill="var(--accent)"/>
            <circle cx="64" cy="34" r="3.5" fill="var(--accent)" fillOpacity="0.7"/>
            <circle cx="44" cy="45" r="3.5" fill="var(--muted)"/>
          </svg>
        </div>
      );

    case 'rp-pareto':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <rect x="16" y="18" width="14" height="30" rx="1.5" fill="var(--accent)" fillOpacity="0.7"/>
            <rect x="34" y="28" width="14" height="20" rx="1.5" fill="var(--accent)" fillOpacity="0.5"/>
            <rect x="52" y="35" width="14" height="13" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="70" y="40" width="14" height="8" rx="1.5" fill="var(--muted)" fillOpacity="0.38"/>
            <rect x="88" y="43" width="14" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.28"/>
            <polyline points="23,28 41,17 59,12 77,9 95,8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="23" cy="28" r="2.2" fill="currentColor"/>
            <circle cx="41" cy="17" r="2.2" fill="currentColor"/>
            <circle cx="95" cy="8" r="2.2" fill="currentColor"/>
          </svg>
        </div>
      );

    case 'rp-tornado':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="60" y1="6" x2="60" y2="50" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="16" y="9" width="44" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.6"/>
            <rect x="60" y="9" width="44" height="7" rx="1.5" fill="var(--accent)"/>
            <rect x="26" y="19" width="34" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="60" y="19" width="34" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.82"/>
            <rect x="38" y="29" width="22" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.4"/>
            <rect x="60" y="29" width="22" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.62"/>
            <rect x="48" y="39" width="12" height="7" rx="1.5" fill="var(--muted)" fillOpacity="0.32"/>
            <rect x="60" y="39" width="12" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'rp-bump':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M16 42 C36 42, 42 14, 60 14 C78 14, 84 14, 104 14" stroke="var(--accent)" strokeWidth="2.4"/>
            <path d="M16 14 C36 14, 42 28, 60 28 C78 28, 84 42, 104 42" stroke="var(--muted)" strokeWidth="1.8"/>
            <path d="M16 28 C36 28, 42 42, 60 42 C78 42, 84 28, 104 28" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.6"/>
            <circle cx="16" cy="42" r="3" fill="var(--accent)"/>
            <circle cx="60" cy="14" r="3" fill="var(--accent)"/>
            <circle cx="104" cy="14" r="3" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-small-multiples':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="12,21 20,16 28,18 36,11" stroke="var(--accent)" strokeWidth="1.6"/>
            <rect x="44" y="6" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="48,13 56,17 64,14 72,21" stroke="var(--muted)" strokeWidth="1.5"/>
            <rect x="80" y="6" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="84,20 92,19 100,13 108,10" stroke="var(--accent)" strokeWidth="1.6"/>
            <rect x="8" y="30" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="12,38 20,44 28,41 36,36" stroke="var(--muted)" strokeWidth="1.5"/>
            <rect x="44" y="30" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="48,45 56,40 64,37 72,34" stroke="var(--accent)" strokeWidth="1.6"/>
            <rect x="80" y="30" width="32" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="84,35 92,38 100,43 108,45" stroke="var(--muted)" strokeWidth="1.5"/>
          </svg>
        </div>
      );

    case 'rp-spark':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M12 40 L26 34 L40 38 L54 24 L68 29 L84 16 L98 20 L108 11 L108 46 L12 46 Z" fill="var(--accent)" fillOpacity="0.14"/>
            <polyline points="12,40 26,34 40,38 54,24 68,29 84,16 98,20 108,11" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="108" cy="11" r="3.2" fill="var(--accent)"/>
            <circle cx="54" cy="24" r="2" fill="currentColor" fillOpacity="0.5"/>
          </svg>
        </div>
      );

    case 'rp-gantt':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="36" y1="6" x2="36" y2="50" stroke="var(--border)" strokeWidth="0.8" strokeDasharray="2 2"/>
            <line x1="68" y1="6" x2="68" y2="50" stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2"/>
            <line x1="98" y1="6" x2="98" y2="50" stroke="var(--border)" strokeWidth="0.8" strokeDasharray="2 2"/>
            <rect x="12" y="10" width="38" height="8" rx="4" fill="var(--muted)" fillOpacity="0.55"/>
            <rect x="34" y="24" width="46" height="8" rx="4" fill="var(--accent)"/>
            <rect x="66" y="38" width="40" height="8" rx="4" fill="var(--accent)" fillOpacity="0.55"/>
            <polygon points="84,28 88,24 92,28 88,32" fill="currentColor"/>
          </svg>
        </div>
      );

    case 'rp-slope':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="26" y1="8" x2="26" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="94" y1="8" x2="94" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="26" y1="38" x2="94" y2="12" stroke="var(--accent)" strokeWidth="2.2"/>
            <line x1="26" y1="16" x2="94" y2="26" stroke="var(--muted)" strokeWidth="1.6"/>
            <line x1="26" y1="28" x2="94" y2="42" stroke="var(--muted)" strokeWidth="1.4" strokeOpacity="0.7"/>
            <circle cx="26" cy="38" r="3" fill="var(--accent)"/>
            <circle cx="94" cy="12" r="3" fill="var(--accent)"/>
            <circle cx="26" cy="16" r="2.5" fill="var(--muted)"/>
            <circle cx="94" cy="26" r="2.5" fill="var(--muted)"/>
          </svg>
        </div>
      );

    case 'rp-area-stacked':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M12 48 L12 34 L38 28 L64 22 L90 15 L108 10 L108 48 Z" fill="var(--accent)" fillOpacity="0.22"/>
            <path d="M12 48 L12 40 L38 36 L64 31 L90 27 L108 22 L108 48 Z" fill="var(--accent)" fillOpacity="0.48"/>
            <path d="M12 48 L12 44 L38 43 L64 40 L90 38 L108 35 L108 48 Z" fill="var(--accent)" fillOpacity="0.85"/>
            <polyline points="12,34 38,28 64,22 90,15 108,10" stroke="var(--accent)" strokeWidth="1.6"/>
          </svg>
        </div>
      );

    case 'rp-streamgraph':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M10 28 C30 14, 52 10, 74 18 C90 23, 100 18, 110 24 L110 34 C96 42, 74 44, 52 38 C32 33, 22 36, 10 30 Z" fill="var(--accent)" fillOpacity="0.28"/>
            <path d="M10 29 C32 22, 54 18, 76 25 C92 29, 102 26, 110 28 L110 32 C94 35, 72 37, 50 32 C30 29, 20 32, 10 29 Z" fill="var(--accent)" fillOpacity="0.72"/>
            <path d="M10 27 C34 18, 56 26, 78 21 C94 18, 104 22, 110 25" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1"/>
          </svg>
        </div>
      );

    case 'rp-step-line':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <path d="M14 40 H36 V32 H58 V20 H82 V26 H106" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="miter"/>
            <circle cx="36" cy="32" r="2.5" fill="var(--accent)"/>
            <circle cx="58" cy="20" r="2.5" fill="var(--accent)"/>
            <circle cx="82" cy="26" r="2.5" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-dual-axis':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <rect x="18" y="32" width="12" height="16" rx="1.5" fill="var(--muted)" fillOpacity="0.45"/>
            <rect x="38" y="26" width="12" height="22" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="58" y="20" width="12" height="28" rx="1.5" fill="var(--muted)" fillOpacity="0.55"/>
            <rect x="78" y="16" width="12" height="32" rx="1.5" fill="var(--muted)" fillOpacity="0.6"/>
            <polyline points="24,26 44,22 64,14 84,18 102,10" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round"/>
            <circle cx="64" cy="14" r="2.8" fill="var(--accent)"/>
            <circle cx="102" cy="10" r="2.8" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-fan-forecast':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="54,28 108,8 108,48" fill="var(--accent)" fillOpacity="0.16"/>
            <polygon points="54,28 108,16 108,40" fill="var(--accent)" fillOpacity="0.32"/>
            <polyline points="12,40 28,35 42,32 54,28" stroke="currentColor" strokeWidth="2"/>
            <line x1="54" y1="28" x2="108" y2="26" stroke="var(--accent)" strokeWidth="2" strokeDasharray="3 2"/>
            <line x1="54" y1="8" x2="54" y2="48" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
          </svg>
        </div>
      );

    case 'rp-candlestick':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="22" y1="14" x2="22" y2="46" stroke="var(--muted)" strokeWidth="1.3"/>
            <rect x="17" y="24" width="10" height="14" rx="1.5" fill="var(--muted)" fillOpacity="0.65"/>
            <line x1="46" y1="10" x2="46" y2="42" stroke="var(--accent)" strokeWidth="1.3"/>
            <rect x="41" y="16" width="10" height="16" rx="1.5" fill="var(--accent)"/>
            <line x1="70" y1="16" x2="70" y2="48" stroke="var(--muted)" strokeWidth="1.3"/>
            <rect x="65" y="22" width="10" height="18" rx="1.5" fill="var(--bg)" stroke="var(--muted)" strokeWidth="1.5"/>
            <line x1="94" y1="8" x2="94" y2="36" stroke="var(--accent)" strokeWidth="1.3"/>
            <rect x="89" y="13" width="10" height="15" rx="1.5" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-calendar-heat':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.2"/>
            <rect x="24" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.65"/>
            <rect x="36" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.9"/>
            <rect x="48" y="10" width="9" height="9" rx="1.8" fill="var(--border)" fillOpacity="0.4"/>
            <rect x="60" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.45"/>
            <rect x="72" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.85"/>
            <rect x="84" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="96" y="10" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.95"/>
            <rect x="12" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.8"/>
            <rect x="24" y="23" width="9" height="9" rx="1.8" fill="var(--border)" fillOpacity="0.4"/>
            <rect x="36" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.5"/>
            <rect x="48" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.9"/>
            <rect x="60" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.25"/>
            <rect x="72" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.6"/>
            <rect x="84" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.9"/>
            <rect x="96" y="23" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.4"/>
            <rect x="12" y="36" width="9" height="9" rx="1.8" fill="var(--border)" fillOpacity="0.35"/>
            <rect x="24" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.4"/>
            <rect x="36" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.75"/>
            <rect x="48" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="60" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.95"/>
            <rect x="72" y="36" width="9" height="9" rx="1.8" fill="var(--border)" fillOpacity="0.35"/>
            <rect x="84" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.55"/>
            <rect x="96" y="36" width="9" height="9" rx="1.8" fill="var(--accent)" fillOpacity="0.8"/>
          </svg>
        </div>
      );

    case 'rp-waterfall':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="10" y1="48" x2="110" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <rect x="14" y="28" width="14" height="20" rx="2" fill="var(--muted)" fillOpacity="0.55"/>
            <line x1="28" y1="28" x2="34" y2="28" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 1"/>
            <rect x="34" y="16" width="14" height="12" rx="2" fill="var(--accent)"/>
            <line x1="48" y1="16" x2="54" y2="16" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 1"/>
            <rect x="54" y="10" width="14" height="6" rx="2" fill="var(--accent)" fillOpacity="0.8"/>
            <line x1="68" y1="10" x2="74" y2="10" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 1"/>
            <rect x="74" y="10" width="14" height="14" rx="2" fill="currentColor" fillOpacity="0.35" stroke="currentColor" strokeWidth="1"/>
            <line x1="88" y1="24" x2="94" y2="24" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 1"/>
            <rect x="94" y="24" width="14" height="24" rx="2" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-sankey':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="8" width="8" height="24" rx="2" fill="var(--accent)"/>
            <rect x="10" y="36" width="8" height="12" rx="2" fill="var(--muted)"/>
            <rect x="56" y="10" width="8" height="20" rx="2" fill="var(--accent)" fillOpacity="0.85"/>
            <rect x="56" y="34" width="8" height="14" rx="2" fill="var(--muted)" fillOpacity="0.75"/>
            <rect x="102" y="8" width="8" height="16" rx="2" fill="var(--accent)"/>
            <rect x="102" y="28" width="8" height="10" rx="2" fill="var(--accent)" fillOpacity="0.55"/>
            <rect x="102" y="42" width="8" height="6" rx="2" fill="var(--muted)"/>
            <path d="M18 16 C36 16, 38 18, 56 18" stroke="var(--accent)" strokeWidth="9" strokeOpacity="0.28"/>
            <path d="M18 28 C36 28, 38 38, 56 38" stroke="var(--accent)" strokeWidth="5" strokeOpacity="0.22"/>
            <path d="M18 42 C36 42, 38 44, 56 44" stroke="var(--muted)" strokeWidth="6" strokeOpacity="0.28"/>
            <path d="M64 16 C82 16, 84 16, 102 16" stroke="var(--accent)" strokeWidth="8" strokeOpacity="0.32"/>
            <path d="M64 26 C82 26, 84 33, 102 33" stroke="var(--accent)" strokeWidth="5" strokeOpacity="0.24"/>
          </svg>
        </div>
      );

    case 'rp-tree':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="52" height="44" rx="3" fill="var(--accent)" fillOpacity="0.72"/>
            <rect x="63" y="6" width="49" height="22" rx="3" fill="var(--accent)" fillOpacity="0.38"/>
            <rect x="63" y="31" width="26" height="19" rx="3" fill="var(--muted)" fillOpacity="0.45"/>
            <rect x="92" y="31" width="20" height="9" rx="2" fill="var(--muted)" fillOpacity="0.28"/>
            <rect x="92" y="42" width="20" height="8" rx="2" fill="var(--border)"/>
            <text x="14" y="20" fontSize="8" fill="currentColor" fontWeight="700">48%</text>
            <text x="68" y="19" fontSize="7.5" fill="currentColor" fontWeight="700">27%</text>
          </svg>
        </div>
      );

    case 'rp-stacked-100':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="9" width="48" height="10" rx="1.5" fill="var(--accent)"/>
            <rect x="61" y="9" width="28" height="10" rx="1.5" fill="var(--accent)" fillOpacity="0.45"/>
            <rect x="90" y="9" width="18" height="10" rx="1.5" fill="var(--muted)" fillOpacity="0.4"/>
            <rect x="12" y="23" width="34" height="10" rx="1.5" fill="var(--accent)"/>
            <rect x="47" y="23" width="38" height="10" rx="1.5" fill="var(--accent)" fillOpacity="0.45"/>
            <rect x="86" y="23" width="22" height="10" rx="1.5" fill="var(--muted)" fillOpacity="0.4"/>
            <rect x="12" y="37" width="60" height="10" rx="1.5" fill="var(--accent)"/>
            <rect x="73" y="37" width="22" height="10" rx="1.5" fill="var(--accent)" fillOpacity="0.45"/>
            <rect x="96" y="37" width="12" height="10" rx="1.5" fill="var(--muted)" fillOpacity="0.4"/>
          </svg>
        </div>
      );

    case 'rp-marimekko':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="8" width="44" height="22" fill="var(--accent)" fillOpacity="0.8"/>
            <rect x="10" y="31" width="44" height="17" fill="var(--accent)" fillOpacity="0.35"/>
            <rect x="56" y="8" width="30" height="14" fill="var(--accent)" fillOpacity="0.7"/>
            <rect x="56" y="23" width="30" height="15" fill="var(--muted)" fillOpacity="0.45"/>
            <rect x="56" y="39" width="30" height="9" fill="var(--border)"/>
            <rect x="88" y="8" width="22" height="28" fill="var(--accent)" fillOpacity="0.5"/>
            <rect x="88" y="37" width="22" height="11" fill="var(--muted)" fillOpacity="0.55"/>
          </svg>
        </div>
      );

    case 'rp-donut-kpi':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="19" stroke="var(--border)" strokeWidth="7"/>
            <circle cx="60" cy="28" r="19" stroke="var(--accent)" strokeWidth="7" strokeDasharray="76 120" strokeDashoffset="30" strokeLinecap="butt"/>
            <circle cx="60" cy="28" r="19" stroke="var(--muted)" strokeWidth="7" strokeDasharray="28 120" strokeDashoffset="-48"/>
            <text x="60" y="31" fontSize="8.5" fill="currentColor" fontWeight="800" textAnchor="middle">64%</text>
          </svg>
        </div>
      );

    case 'rp-sunburst':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="7" fill="var(--bg)" stroke="var(--border)" strokeWidth="1"/>
            <circle cx="60" cy="28" r="13" stroke="var(--accent)" strokeWidth="5.5" strokeDasharray="48 82" strokeDashoffset="20"/>
            <circle cx="60" cy="28" r="13" stroke="var(--muted)" strokeWidth="5.5" strokeDasharray="26 82" strokeDashoffset="-30" strokeOpacity="0.6"/>
            <circle cx="60" cy="28" r="20.5" stroke="var(--accent)" strokeWidth="5.5" strokeOpacity="0.45" strokeDasharray="30 130" strokeDashoffset="32"/>
            <circle cx="60" cy="28" r="20.5" stroke="var(--accent)" strokeWidth="5.5" strokeOpacity="0.85" strokeDasharray="34 130" strokeDashoffset="-2"/>
            <circle cx="60" cy="28" r="20.5" stroke="var(--muted)" strokeWidth="5.5" strokeOpacity="0.4" strokeDasharray="40 130" strokeDashoffset="-40"/>
          </svg>
        </div>
      );

    case 'rp-waffle':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <g fill="var(--accent)">
            <rect x="20" y="9" width="7" height="7" rx="1.2"/><rect x="29" y="9" width="7" height="7" rx="1.2"/><rect x="38" y="9" width="7" height="7" rx="1.2"/><rect x="47" y="9" width="7" height="7" rx="1.2"/>
            <rect x="20" y="18" width="7" height="7" rx="1.2"/><rect x="29" y="18" width="7" height="7" rx="1.2"/><rect x="38" y="18" width="7" height="7" rx="1.2"/><rect x="47" y="18" width="7" height="7" rx="1.2"/>
            <rect x="20" y="27" width="7" height="7" rx="1.2"/><rect x="29" y="27" width="7" height="7" rx="1.2"/><rect x="38" y="27" width="7" height="7" rx="1.2"/>
            <rect x="20" y="36" width="7" height="7" rx="1.2"/><rect x="29" y="36" width="7" height="7" rx="1.2"/>
            </g>
            <g fill="var(--border)" fillOpacity="0.55">
            <rect x="56" y="9" width="7" height="7" rx="1.2"/><rect x="65" y="9" width="7" height="7" rx="1.2"/><rect x="74" y="9" width="7" height="7" rx="1.2"/><rect x="83" y="9" width="7" height="7" rx="1.2"/><rect x="92" y="9" width="7" height="7" rx="1.2"/>
            <rect x="56" y="18" width="7" height="7" rx="1.2"/><rect x="65" y="18" width="7" height="7" rx="1.2"/><rect x="74" y="18" width="7" height="7" rx="1.2"/><rect x="83" y="18" width="7" height="7" rx="1.2"/><rect x="92" y="18" width="7" height="7" rx="1.2"/>
            <rect x="47" y="27" width="7" height="7" rx="1.2"/><rect x="56" y="27" width="7" height="7" rx="1.2"/><rect x="65" y="27" width="7" height="7" rx="1.2"/><rect x="74" y="27" width="7" height="7" rx="1.2"/><rect x="83" y="27" width="7" height="7" rx="1.2"/><rect x="92" y="27" width="7" height="7" rx="1.2"/>
            <rect x="38" y="36" width="7" height="7" rx="1.2"/><rect x="47" y="36" width="7" height="7" rx="1.2"/><rect x="56" y="36" width="7" height="7" rx="1.2"/><rect x="65" y="36" width="7" height="7" rx="1.2"/><rect x="74" y="36" width="7" height="7" rx="1.2"/><rect x="83" y="36" width="7" height="7" rx="1.2"/><rect x="92" y="36" width="7" height="7" rx="1.2"/>
            </g>
          </svg>
        </div>
      );

    case 'rp-chord':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="21" stroke="var(--border)" strokeWidth="3.2"/>
            <path d="M43 16 Q60 28 77 16" stroke="var(--accent)" strokeWidth="5" strokeOpacity="0.35"/>
            <path d="M41 34 Q60 26 80 28" stroke="var(--accent)" strokeWidth="4" strokeOpacity="0.6"/>
            <path d="M52 47 Q58 30 74 42" stroke="var(--muted)" strokeWidth="3.5" strokeOpacity="0.5"/>
            <circle cx="60" cy="28" r="21" stroke="var(--accent)" strokeWidth="3.5" strokeDasharray="28 110" strokeDashoffset="16"/>
          </svg>
        </div>
      );

    case 'rp-circle-packing':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="23" fill="var(--border)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="1.2"/>
            <circle cx="51" cy="26" r="12" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.1"/>
            <circle cx="48" cy="25" r="5" fill="var(--accent)" fillOpacity="0.75"/>
            <circle cx="56" cy="29" r="3.5" fill="var(--accent)" fillOpacity="0.55"/>
            <circle cx="71" cy="23" r="8.5" fill="var(--accent)" fillOpacity="0.35"/>
            <circle cx="67" cy="39" r="6" fill="var(--muted)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'rp-heat':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="28" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.54" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="44" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.90" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="60" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.36" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="76" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.72" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="92" y="8" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="12" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.72" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="28" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="44" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.54" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="60" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.90" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="76" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.36" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="92" y="22" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.72" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="12" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.36" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="28" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.72" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="44" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="60" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.54" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="76" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.90" stroke="var(--border)" strokeWidth="0.6"/>
            <rect x="92" y="36" width="13" height="11" rx="2" fill="var(--accent)" fillOpacity="0.36" stroke="var(--border)" strokeWidth="0.6"/>
          </svg>
        </div>
      );

    case 'rp-radar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="60,6 82,22 74,48 46,48 38,22" stroke="var(--border)" strokeWidth="1"/>
            <polygon points="60,15 73,24 68,40 52,40 47,24" stroke="var(--border)" strokeWidth="0.8"/>
            <line x1="60" y1="28" x2="60" y2="6" stroke="var(--border)" strokeWidth="0.8"/>
            <line x1="60" y1="28" x2="82" y2="22" stroke="var(--border)" strokeWidth="0.8"/>
            <line x1="60" y1="28" x2="74" y2="48" stroke="var(--border)" strokeWidth="0.8"/>
            <line x1="60" y1="28" x2="46" y2="48" stroke="var(--border)" strokeWidth="0.8"/>
            <line x1="60" y1="28" x2="38" y2="22" stroke="var(--border)" strokeWidth="0.8"/>
            <polygon points="60,10 78,23 69,43 50,41 44,24" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.8"/>
            <circle cx="60" cy="10" r="2" fill="var(--accent)"/>
            <circle cx="78" cy="23" r="2" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-histogram':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1.1"/>
            <rect x="16" y="40" width="12" height="8" fill="var(--accent)" fillOpacity="0.35" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="28" y="28" width="12" height="20" fill="var(--accent)" fillOpacity="0.55" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="40" y="12" width="12" height="36" fill="var(--accent)" fillOpacity="0.9" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="52" y="16" width="12" height="32" fill="var(--accent)" fillOpacity="0.8" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="64" y="26" width="12" height="22" fill="var(--accent)" fillOpacity="0.6" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="76" y="36" width="12" height="12" fill="var(--accent)" fillOpacity="0.42" stroke="var(--bg)" strokeWidth="1"/>
            <rect x="88" y="42" width="12" height="6" fill="var(--accent)" fillOpacity="0.28" stroke="var(--bg)" strokeWidth="1"/>
          </svg>
        </div>
      );

    case 'rp-boxplot':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="34" y1="10" x2="34" y2="46" stroke="var(--muted)" strokeWidth="1.3"/>
            <line x1="28" y1="10" x2="40" y2="10" stroke="var(--muted)" strokeWidth="1.3"/>
            <line x1="28" y1="46" x2="40" y2="46" stroke="var(--muted)" strokeWidth="1.3"/>
            <rect x="24" y="20" width="20" height="16" rx="2" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="24" y1="28" x2="44" y2="28" stroke="var(--accent)" strokeWidth="2"/>
            <line x1="80" y1="14" x2="80" y2="44" stroke="var(--muted)" strokeWidth="1.3"/>
            <line x1="74" y1="14" x2="86" y2="14" stroke="var(--muted)" strokeWidth="1.3"/>
            <line x1="74" y1="44" x2="86" y2="44" stroke="var(--muted)" strokeWidth="1.3"/>
            <rect x="70" y="22" width="20" height="14" rx="2" fill="var(--muted)" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="70" y1="30" x2="90" y2="30" stroke="currentColor" strokeWidth="2"/>
            <circle cx="80" cy="8" r="2.2" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-violin':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M36 8 C42 16, 48 22, 46 28 C44 34, 48 40, 36 48 C24 40, 28 34, 26 28 C24 22, 30 16, 36 8 Z" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="36" y1="15" x2="36" y2="41" stroke="currentColor" strokeWidth="1.4"/>
            <circle cx="36" cy="28" r="2.3" fill="var(--bg)" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M84 10 C94 18, 92 24, 88 30 C84 36, 94 42, 84 48 C74 42, 84 36, 80 30 C76 24, 74 18, 84 10 Z" fill="var(--muted)" fillOpacity="0.32" stroke="var(--muted)" strokeWidth="1.3"/>
            <line x1="84" y1="17" x2="84" y2="42" stroke="currentColor" strokeWidth="1.4"/>
            <circle cx="84" cy="27" r="2.3" fill="var(--bg)" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'rp-ridgeline':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M12 20 Q36 20 48 10 Q60 20 108 20 Z" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M12 30 Q48 30 62 17 Q76 30 108 30 Z" fill="var(--accent)" fillOpacity="0.34" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M12 40 Q60 40 74 26 Q88 40 108 40 Z" fill="var(--accent)" fillOpacity="0.48" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M12 49 Q34 49 52 36 Q70 49 108 49 Z" fill="var(--accent)" fillOpacity="0.65" stroke="var(--accent)" strokeWidth="1.4"/>
          </svg>
        </div>
      );

    case 'rp-scatter-reg':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="48" x2="106" y2="48" stroke="var(--border)" strokeWidth="1.1"/>
            <line x1="14" y1="8" x2="14" y2="48" stroke="var(--border)" strokeWidth="1.1"/>
            <line x1="18" y1="43" x2="102" y2="11" stroke="var(--accent)" strokeWidth="1.6" strokeDasharray="3 2"/>
            <circle cx="24" cy="40" r="2.6" fill="var(--accent)"/>
            <circle cx="34" cy="34" r="2.6" fill="var(--accent)"/>
            <circle cx="46" cy="36" r="2.6" fill="var(--muted)"/>
            <circle cx="58" cy="27" r="2.6" fill="var(--accent)"/>
            <circle cx="68" cy="22" r="2.6" fill="var(--accent)"/>
            <circle cx="80" cy="24" r="2.6" fill="var(--muted)"/>
            <circle cx="92" cy="14" r="2.6" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'rp-bubble':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <line x1="12" y1="8" x2="12" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <circle cx="34" cy="34" r="6" fill="var(--muted)" fillOpacity="0.45"/>
            <circle cx="56" cy="22" r="10.5" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1.3"/>
            <circle cx="84" cy="18" r="7.5" fill="var(--accent)" fillOpacity="0.72"/>
            <circle cx="76" cy="36" r="4.5" fill="currentColor" fillOpacity="0.4"/>
            <circle cx="98" cy="30" r="5" fill="var(--accent)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'rp-parallel-coords':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="18" y1="8" x2="18" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="46" y1="8" x2="46" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="74" y1="8" x2="74" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="102" y1="8" x2="102" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <polyline points="18,16 46,34 74,14 102,22" stroke="var(--accent)" strokeWidth="2"/>
            <polyline points="18,38 46,16 74,30 102,14" stroke="var(--muted)" strokeWidth="1.5"/>
            <polyline points="18,26 46,42 74,38 102,40" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'rp-choropleth':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="18,18 46,10 54,28 28,34" fill="var(--accent)" fillOpacity="0.78" stroke="var(--bg)" strokeWidth="1.4"/>
            <polygon points="46,10 82,12 76,30 54,28" fill="var(--accent)" fillOpacity="0.38" stroke="var(--bg)" strokeWidth="1.4"/>
            <polygon points="82,12 104,22 94,42 76,30" fill="var(--accent)" fillOpacity="0.92" stroke="var(--bg)" strokeWidth="1.4"/>
            <polygon points="28,34 54,28 62,48 34,46" fill="var(--accent)" fillOpacity="0.22" stroke="var(--bg)" strokeWidth="1.4"/>
            <polygon points="54,28 76,30 94,42 62,48" fill="var(--accent)" fillOpacity="0.56" stroke="var(--bg)" strokeWidth="1.4"/>
          </svg>
        </div>
      );

    case 'rp-kpi':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="6" fill="var(--border)" fillOpacity="0.16" stroke="var(--border)" strokeWidth="1"/>
            <text x="16" y="21" fontSize="8" fill="var(--muted)" fontWeight="600">REVENUE</text>
            <text x="16" y="40" fontSize="17" fill="currentColor" fontWeight="800">94.2%</text>
            <rect x="74" y="13" width="32" height="14" rx="7" fill="var(--accent)" fillOpacity="0.2"/>
            <text x="90" y="23" fontSize="8" fill="var(--accent)" fontWeight="700" textAnchor="middle">+18%</text>
            <polyline points="74,40 82,36 90,38 98,31 106,33" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
      );

    case 'rp-matrix':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="60" y="6" width="48" height="22" rx="2" fill="var(--accent)" fillOpacity="0.14"/>
            <line x1="12" y1="28" x2="108" y2="28" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="60" y1="6" x2="60" y2="50" stroke="var(--border)" strokeWidth="1.2"/>
            <circle cx="76" cy="15" r="4" fill="var(--accent)"/>
            <circle cx="94" cy="20" r="3" fill="var(--accent)" fillOpacity="0.75"/>
            <circle cx="34" cy="18" r="3" fill="var(--muted)"/>
            <circle cx="42" cy="39" r="3.5" fill="var(--muted)" fillOpacity="0.6"/>
            <circle cx="82" cy="40" r="3" fill="currentColor" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'rp-cohort-table':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="14" y="8" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.92"/>
            <rect x="33" y="8" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.68"/>
            <rect x="52" y="8" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.48"/>
            <rect x="71" y="8" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.34"/>
            <rect x="90" y="8" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.22"/>
            <rect x="14" y="20" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.92"/>
            <rect x="33" y="20" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.62"/>
            <rect x="52" y="20" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.42"/>
            <rect x="71" y="20" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.28"/>
            <rect x="14" y="32" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.92"/>
            <rect x="33" y="32" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.72"/>
            <rect x="52" y="32" width="17" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.52"/>
            <rect x="14" y="44" width="17" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.92"/>
            <rect x="33" y="44" width="17" height="7" rx="1.5" fill="var(--accent)" fillOpacity="0.76"/>
          </svg>
        </div>
      );

    case 'rp-variance-ibcs':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="30" x2="108" y2="30" stroke="currentColor" strokeWidth="1.2"/>
            <line x1="26" y1="30" x2="26" y2="14" stroke="var(--accent)" strokeWidth="2.2"/>
            <circle cx="26" cy="14" r="3" fill="var(--accent)"/>
            <line x1="48" y1="30" x2="48" y2="44" stroke="var(--muted)" strokeWidth="2.2"/>
            <circle cx="48" cy="44" r="3" fill="var(--muted)"/>
            <line x1="70" y1="30" x2="70" y2="18" stroke="var(--accent)" strokeWidth="2.2"/>
            <circle cx="70" cy="18" r="3" fill="var(--accent)"/>
            <line x1="92" y1="30" x2="92" y2="10" stroke="var(--accent)" strokeWidth="2.2"/>
            <circle cx="92" cy="10" r="3" fill="var(--accent)"/>
            <text x="14" y="12" fontSize="6.5" fill="var(--muted)" fontWeight="700">Δ% PLAN</text>
          </svg>
        </div>
      );

    case 'rp-exec-grid':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="32" height="14" rx="2.5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1"/>
            <rect x="44" y="6" width="32" height="14" rx="2.5" fill="var(--border)" fillOpacity="0.25" stroke="var(--border)" strokeWidth="1"/>
            <rect x="80" y="6" width="32" height="14" rx="2.5" fill="var(--border)" fillOpacity="0.25" stroke="var(--border)" strokeWidth="1"/>
            <rect x="8" y="24" width="66" height="26" rx="3" stroke="var(--border)" strokeWidth="1"/>
            <polyline points="14,44 26,38 38,40 52,30 68,28" stroke="var(--accent)" strokeWidth="1.8"/>
            <rect x="78" y="24" width="34" height="26" rx="3" fill="var(--border)" fillOpacity="0.16" stroke="var(--border)" strokeWidth="1"/>
            <rect x="83" y="30" width="24" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6"/>
            <rect x="83" y="37" width="18" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'rp-funnel-bar':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="8" width="96" height="8" rx="2" fill="var(--accent)" fillOpacity="0.9"/>
            <rect x="12" y="19" width="68" height="8" rx="2" fill="var(--accent)" fillOpacity="0.68"/>
            <rect x="12" y="30" width="42" height="8" rx="2" fill="var(--accent)" fillOpacity="0.48"/>
            <rect x="12" y="41" width="22" height="8" rx="2" fill="var(--accent)" fillOpacity="0.32"/>
            <text x="84" y="25.5" fontSize="7" fill="var(--muted)" fontWeight="700">71%</text>
            <text x="58" y="36.5" fontSize="7" fill="var(--muted)" fontWeight="700">44%</text>
            <text x="38" y="47.5" fontSize="7" fill="var(--muted)" fontWeight="700">23%</text>
          </svg>
        </div>
      );

    case 'rp-gauge-semi':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M24 44 A36 36 0 0 1 96 44" stroke="var(--border)" strokeWidth="7" strokeLinecap="round"/>
            <path d="M24 44 A36 36 0 0 1 86 19" stroke="var(--accent)" strokeWidth="7" strokeLinecap="round"/>
            <line x1="88" y1="14" x2="93" y2="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
            <circle cx="86" cy="19" r="3" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.8"/>
            <text x="60" y="39" fontSize="12" fill="currentColor" fontWeight="800" textAnchor="middle">82%</text>
            <text x="60" y="48" fontSize="6.5" fill="var(--muted)" fontWeight="600" textAnchor="middle">TARGET</text>
          </svg>
        </div>
      );

    case 'rp-data-bar-table':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="7" width="100" height="42" rx="4" stroke="var(--border)" strokeWidth="1"/>
            <line x1="10" y1="18" x2="110" y2="18" stroke="var(--border)" strokeWidth="0.9"/>
            <line x1="48" y1="7" x2="48" y2="49" stroke="var(--border)" strokeWidth="0.9"/>
            <rect x="16" y="23" width="24" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="54" y="22" width="46" height="6" rx="1.5" fill="var(--accent)" fillOpacity="0.8"/>
            <rect x="16" y="33" width="20" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="54" y="32" width="32" height="6" rx="1.5" fill="var(--accent)" fillOpacity="0.5"/>
            <rect x="16" y="42" width="26" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5"/>
            <rect x="54" y="41" width="18" height="6" rx="1.5" fill="var(--accent)" fillOpacity="0.32"/>
          </svg>
        </div>
      );

    case 'rp-bridge-pnl':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="16" height="36" rx="1.5" fill="currentColor" fillOpacity="0.6"/>
            <rect x="34" y="10" width="16" height="14" rx="1.5" fill="var(--muted)" fillOpacity="0.45"/>
            <rect x="56" y="24" width="16" height="10" rx="1.5" fill="var(--muted)" fillOpacity="0.45"/>
            <rect x="78" y="34" width="12" height="12" rx="1.5" fill="var(--accent)"/>
            <rect x="94" y="28" width="14" height="18" rx="1.5" fill="var(--accent)" fillOpacity="0.8"/>
            <line x1="28" y1="10" x2="34" y2="10" stroke="var(--border)" strokeWidth="1"/>
            <line x1="50" y1="24" x2="56" y2="24" stroke="var(--border)" strokeWidth="1"/>
            <line x1="72" y1="34" x2="78" y2="34" stroke="var(--border)" strokeWidth="1"/>
          </svg>
        </div>
      );

    case 'rp-burndown':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="14" y1="48" x2="106" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <line x1="14" y1="10" x2="106" y2="48" stroke="var(--muted)" strokeWidth="1.3" strokeDasharray="3 2"/>
            <polyline points="14,10 30,13 46,20 62,22 78,34 94,39 104,46" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="62" cy="22" r="2.6" fill="var(--accent)"/>
            <circle cx="104" cy="46" r="2.6" fill="var(--accent)"/>
          </svg>
        </div>
      );

    default:
      return (
        <div className="dlx-preview" aria-hidden="true" data-fallback="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="10" width="96" height="36" rx="4" stroke="var(--border)" strokeWidth="1" strokeDasharray="3 2" />
          </svg>
        </div>
      );
  }
}
