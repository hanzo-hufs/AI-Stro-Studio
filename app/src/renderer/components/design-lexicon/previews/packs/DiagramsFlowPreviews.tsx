/**
 * 디자인·전문 용어 도우미 — `diagrams-flow` (다이어그램·흐름도 50종) 미니 SVG 프리뷰.
 * DEC-33 준수: 정적 JSX SVG 전용, 인라인 스타일 속성 0건, HEX 리터럴 0건, tokens.css 변수·currentColor 기반.
 */

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export default function DiagramsFlowPreviews({ previewId }: PackPreviewProps) {
  switch (previewId) {
    case 'dia-flowchart':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="21" width="22" height="14" rx="7" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="30" y1="28" x2="43" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <polygon points="57,16 71,28 57,40 43,28" fill="var(--border)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="71" y1="28" x2="86" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="86" y="13" width="24" height="12" rx="2" fill="var(--accent)" fillOpacity="0.65"/>
            <path d="M57 40 L57 47 L98 47 L98 37" stroke="var(--muted)" strokeWidth="1.1"/>
            <rect x="86" y="31" width="24" height="12" rx="2" stroke="var(--border)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-swimlane':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="3" stroke="var(--border)" strokeWidth="1"/>
            <line x1="24" y1="6" x2="24" y2="50" stroke="var(--border)" strokeWidth="1"/>
            <line x1="8" y1="21" x2="112" y2="21" stroke="var(--border)" strokeWidth="1"/>
            <line x1="8" y1="36" x2="112" y2="36" stroke="var(--border)" strokeWidth="1"/>
            <rect x="30" y="9" width="22" height="9" rx="2" fill="var(--accent)" fillOpacity="0.6"/>
            <rect x="56" y="24" width="22" height="9" rx="2" fill="var(--accent)"/>
            <rect x="82" y="39" width="22" height="8" rx="2" fill="var(--muted)" fillOpacity="0.65"/>
            <path d="M52 14 L67 14 L67 24" stroke="currentColor" strokeWidth="1"/>
            <path d="M78 28 L93 28 L93 39" stroke="currentColor" strokeWidth="1"/>
          </svg>
        </div>
      );

    case 'dia-bpmn':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="15" cy="28" r="6" stroke="var(--accent)" strokeWidth="1.5"/>
            <line x1="21" y1="28" x2="29" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="29" y="19" width="22" height="18" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="51" y1="28" x2="59" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <polygon points="70,17 81,28 70,39 59,28" stroke="var(--accent)" strokeWidth="1.4" fill="var(--bg)"/>
            <path d="M67 25 L73 31 M73 25 L67 31" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="81" y1="28" x2="96" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="104" cy="28" r="6.5" stroke="currentColor" strokeWidth="2.6"/>
          </svg>
        </div>
      );

    case 'dia-activity':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="14" cy="28" r="4" fill="currentColor"/>
            <line x1="18" y1="28" x2="28" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="28" y="10" width="3.5" height="36" rx="1" fill="currentColor"/>
            <line x1="32" y1="18" x2="44" y2="18" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="32" y1="38" x2="44" y2="38" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="44" y="11" width="30" height="14" rx="7" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="44" y="31" width="30" height="14" rx="7" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="74" y1="18" x2="86" y2="18" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="74" y1="38" x2="86" y2="38" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="86" y="10" width="3.5" height="36" rx="1" fill="currentColor"/>
            <line x1="90" y1="28" x2="100" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="105" cy="28" r="5" stroke="currentColor" strokeWidth="1.2"/><circle cx="105" cy="28" r="2.5" fill="currentColor"/>
          </svg>
        </div>
      );

    case 'dia-data-flow':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="18" width="22" height="20" rx="2" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="30" y1="28" x2="43" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <circle cx="56" cy="28" r="13" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="69" y1="28" x2="84" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="84" y1="19" x2="112" y2="19" stroke="currentColor" strokeWidth="1.4"/>
            <line x1="84" y1="37" x2="112" y2="37" stroke="currentColor" strokeWidth="1.4"/>
            <line x1="88" y1="19" x2="88" y2="37" stroke="currentColor" strokeWidth="1.1"/>
          </svg>
        </div>
      );

    case 'dia-event-storming':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="10" y1="48" x2="110" y2="48" stroke="var(--border)" strokeWidth="1.2"/>
            <rect x="10" y="16" width="20" height="20" rx="2" fill="var(--muted)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1"/>
            <rect x="35" y="12" width="22" height="22" rx="2" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="62" y="16" width="20" height="20" rx="2" fill="var(--accent)" fillOpacity="0.85"/>
            <rect x="87" y="18" width="22" height="18" rx="2" fill="var(--border)" fillOpacity="0.4" stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 1"/>
          </svg>
        </div>
      );

    case 'dia-vsm':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="10" width="24" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="48" y="10" width="24" height="16" rx="2.5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="86" y="10" width="24" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.1"/>
            <line x1="34" y1="18" x2="48" y2="18" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="72" y1="18" x2="86" y2="18" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M10 38 H34 V46 H48 V38 H72 V46 H86 V38 H110" stroke="var(--accent)" strokeWidth="1.8"/>
          </svg>
        </div>
      );

    case 'dia-sipoc':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="10" width="18" height="36" rx="2.5" fill="var(--border)" fillOpacity="0.3"/>
            <rect x="29" y="10" width="18" height="36" rx="2.5" fill="var(--accent)" fillOpacity="0.2"/>
            <rect x="50" y="8" width="20" height="40" rx="2.5" fill="var(--accent)" fillOpacity="0.75"/>
            <rect x="73" y="10" width="18" height="36" rx="2.5" fill="var(--accent)" fillOpacity="0.2"/>
            <rect x="94" y="10" width="18" height="36" rx="2.5" fill="var(--border)" fillOpacity="0.3"/>
            <text x="17" y="22" fontSize="7" fill="currentColor" fontWeight="800" textAnchor="middle">S</text>
            <text x="38" y="22" fontSize="7" fill="var(--accent)" fontWeight="800" textAnchor="middle">I</text>
            <text x="60" y="22" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">P</text>
            <text x="82" y="22" fontSize="7" fill="var(--accent)" fontWeight="800" textAnchor="middle">O</text>
            <text x="103" y="22" fontSize="7" fill="currentColor" fontWeight="800" textAnchor="middle">C</text>
          </svg>
        </div>
      );

    case 'dia-petri-net':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="22" cy="16" r="8" stroke="currentColor" strokeWidth="1.3"/><circle cx="22" cy="16" r="2.6" fill="var(--accent)"/>
            <circle cx="22" cy="40" r="8" stroke="currentColor" strokeWidth="1.3"/><circle cx="22" cy="40" r="2.6" fill="var(--accent)"/>
            <line x1="30" y1="16" x2="54" y2="24" stroke="var(--muted)" strokeWidth="1.2"/>
            <line x1="30" y1="40" x2="54" y2="32" stroke="var(--muted)" strokeWidth="1.2"/>
            <rect x="54" y="16" width="8" height="24" rx="1.5" fill="var(--accent)"/>
            <line x1="62" y1="28" x2="88" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <circle cx="98" cy="28" r="9" stroke="var(--accent)" strokeWidth="1.4" fill="var(--accent)" fillOpacity="0.16"/>
          </svg>
        </div>
      );

    case 'dia-pert-cpm':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M22 28 L52 14 L86 14 L104 28" stroke="var(--accent)" strokeWidth="2.2"/>
            <path d="M22 28 L56 42 L104 28" stroke="var(--muted)" strokeWidth="1.2" strokeDasharray="2 2"/>
            <circle cx="18" cy="28" r="6" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.5"/>
            <circle cx="52" cy="14" r="6" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.5"/>
            <circle cx="86" cy="14" r="6" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.5"/>
            <circle cx="56" cy="42" r="5.5" fill="var(--bg)" stroke="var(--muted)" strokeWidth="1.2"/>
            <circle cx="104" cy="28" r="6" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'dia-c4-model':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="100" height="44" rx="5" stroke="var(--border)" strokeWidth="1.2" strokeDasharray="3 2"/>
            <rect x="18" y="14" width="84" height="30" rx="4" fill="var(--accent)" fillOpacity="0.1" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="25" y="21" width="30" height="16" rx="3" fill="var(--accent)" fillOpacity="0.7"/>
            <rect x="65" y="21" width="30" height="16" rx="3" fill="var(--muted)" fillOpacity="0.45" stroke="currentColor" strokeWidth="1"/>
            <line x1="55" y1="29" x2="65" y2="29" stroke="currentColor" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'dia-erd':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="10" width="36" height="36" rx="3" stroke="var(--accent)" strokeWidth="1.3" fill="var(--accent)" fillOpacity="0.1"/>
            <line x1="10" y1="20" x2="46" y2="20" stroke="var(--accent)" strokeWidth="1"/>
            <rect x="15" y="25" width="20" height="3" rx="1" fill="currentColor" fillOpacity="0.6"/>
            <rect x="15" y="33" width="24" height="3" rx="1" fill="var(--muted)" fillOpacity="0.6"/>
            <rect x="74" y="10" width="36" height="36" rx="3" stroke="var(--border)" strokeWidth="1.3" fill="var(--border)" fillOpacity="0.16"/>
            <line x1="74" y1="20" x2="110" y2="20" stroke="var(--border)" strokeWidth="1"/>
            <rect x="79" y="25" width="22" height="3" rx="1" fill="currentColor" fillOpacity="0.6"/>
            <rect x="79" y="33" width="18" height="3" rx="1" fill="var(--muted)" fillOpacity="0.6"/>
            <line x1="46" y1="28" x2="74" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="51" y1="24" x2="51" y2="32" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="68" y1="28" x2="74" y2="23" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="68" y1="28" x2="74" y2="33" stroke="var(--accent)" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'dia-class':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="40" y="6" width="40" height="16" rx="2" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="40" y1="13" x2="80" y2="13" stroke="var(--accent)" strokeWidth="0.9"/>
            <polygon points="60,22 56,28 64,28" fill="var(--bg)" stroke="currentColor" strokeWidth="1.1"/>
            <line x1="60" y1="28" x2="60" y2="33" stroke="currentColor" strokeWidth="1.1"/>
            <line x1="30" y1="33" x2="90" y2="33" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="12" y="34" width="36" height="16" rx="2" stroke="var(--border)" strokeWidth="1.1"/>
            <line x1="12" y1="41" x2="48" y2="41" stroke="var(--border)" strokeWidth="0.9"/>
            <rect x="72" y="34" width="36" height="16" rx="2" stroke="var(--border)" strokeWidth="1.1"/>
            <line x1="72" y1="41" x2="108" y2="41" stroke="var(--border)" strokeWidth="0.9"/>
          </svg>
        </div>
      );

    case 'dia-component':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="14" width="34" height="28" rx="3" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="8" y="19" width="8" height="5" rx="1" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1"/>
            <rect x="8" y="30" width="8" height="5" rx="1" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1"/>
            <line x1="46" y1="28" x2="57" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <circle cx="60" cy="28" r="3.5" fill="var(--accent)"/>
            <path d="M64 23 A5.5 5.5 0 0 0 64 33" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="65" y1="28" x2="76" y2="28" stroke="currentColor" strokeWidth="1.3"/>
            <rect x="76" y="14" width="34" height="28" rx="3" stroke="var(--border)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-deployment':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="14,18 22,12 52,12 44,18" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.1"/>
            <rect x="14" y="18" width="30" height="26" fill="var(--accent)" fillOpacity="0.12" stroke="var(--accent)" strokeWidth="1.1"/>
            <polygon points="44,18 52,12 52,38 44,44" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.1"/>
            <line x1="52" y1="28" x2="68" y2="28" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2 2"/>
            <polygon points="68,18 76,12 106,12 98,18" fill="var(--border)" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="68" y="18" width="30" height="26" stroke="currentColor" strokeWidth="1.1"/>
            <polygon points="98,18 106,12 106,38 98,44" fill="var(--border)" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.1"/>
          </svg>
        </div>
      );

    case 'dia-network-topo':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="6" width="104" height="44" rx="5" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="3 2"/>
            <rect x="14" y="14" width="36" height="28" rx="3" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1.1"/>
            <circle cx="32" cy="28" r="6" fill="var(--accent)"/>
            <rect x="64" y="14" width="42" height="28" rx="3" fill="var(--border)" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="70" y="20" width="12" height="16" rx="2" fill="var(--muted)" fillOpacity="0.6"/>
            <rect x="88" y="20" width="12" height="16" rx="2" fill="var(--accent)" fillOpacity="0.65"/>
            <line x1="50" y1="28" x2="64" y2="28" stroke="var(--accent)" strokeWidth="1.5"/>
          </svg>
        </div>
      );

    case 'dia-hexagonal':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="60,8 80,18 80,38 60,48 40,38 40,18" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.5"/>
            <polygon points="60,16 71,22 71,34 60,40 49,34 49,22" fill="var(--accent)" fillOpacity="0.65"/>
            <rect x="10" y="14" width="18" height="10" rx="2" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="10" y="32" width="18" height="10" rx="2" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="92" y="14" width="18" height="10" rx="2" stroke="var(--muted)" strokeWidth="1.1"/>
            <rect x="92" y="32" width="18" height="10" rx="2" stroke="var(--muted)" strokeWidth="1.1"/>
            <line x1="28" y1="19" x2="40" y2="22" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="28" y1="37" x2="40" y2="34" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="80" y1="22" x2="92" y2="19" stroke="var(--muted)" strokeWidth="1.2"/>
            <line x1="80" y1="34" x2="92" y2="37" stroke="var(--muted)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-layered-arch':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="16" y="7" width="88" height="9" rx="2.5" fill="var(--accent)"/>
            <rect x="16" y="19" width="88" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.58"/>
            <rect x="16" y="31" width="88" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="0.9"/>
            <rect x="16" y="43" width="88" height="8" rx="2.5" fill="var(--border)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'dia-event-driven':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="20" width="22" height="16" rx="3" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="46" y="14" width="26" height="28" rx="13" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.4"/>
            <rect x="88" y="8" width="22" height="11" rx="2.5" fill="var(--accent)" fillOpacity="0.75"/>
            <rect x="88" y="23" width="22" height="11" rx="2.5" fill="var(--accent)" fillOpacity="0.5"/>
            <rect x="88" y="38" width="22" height="11" rx="2.5" fill="var(--muted)" fillOpacity="0.5"/>
            <line x1="32" y1="28" x2="46" y2="28" stroke="var(--accent)" strokeWidth="1.5"/>
            <path d="M72 22 L88 14 M72 28 L88 28 M72 34 L88 43" stroke="var(--accent)" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'dia-dependency-graph':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="24" y1="28" x2="54" y2="14" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="24" y1="28" x2="54" y2="42" stroke="var(--muted)" strokeWidth="1.2"/>
            <line x1="54" y1="14" x2="94" y2="20" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="54" y1="42" x2="94" y2="20" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="54" y1="42" x2="94" y2="42" stroke="var(--muted)" strokeWidth="1.2"/>
            <circle cx="24" cy="28" r="6" fill="var(--accent)"/>
            <circle cx="54" cy="14" r="6" fill="var(--accent)" fillOpacity="0.4" stroke="var(--accent)" strokeWidth="1.2"/>
            <circle cx="54" cy="42" r="6" fill="var(--bg)" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="94" cy="20" r="6" fill="var(--accent)" fillOpacity="0.7"/>
            <circle cx="94" cy="42" r="6" fill="var(--border)" stroke="var(--muted)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-sequence':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="6" width="24" height="10" rx="2" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1"/>
            <line x1="22" y1="16" x2="22" y2="50" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="3 2"/>
            <rect x="48" y="6" width="24" height="10" rx="2" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1"/>
            <line x1="60" y1="16" x2="60" y2="50" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="3 2"/>
            <rect x="86" y="6" width="24" height="10" rx="2" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1"/>
            <line x1="98" y1="16" x2="98" y2="50" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="3 2"/>
            <line x1="22" y1="24" x2="58" y2="24" stroke="var(--accent)" strokeWidth="1.5"/>
            <polygon points="60,24 55,21.5 55,26.5" fill="var(--accent)"/>
            <line x1="60" y1="33" x2="96" y2="33" stroke="var(--accent)" strokeWidth="1.5"/>
            <polygon points="98,33 93,30.5 93,35.5" fill="var(--accent)"/>
            <line x1="98" y1="43" x2="24" y2="43" stroke="var(--muted)" strokeWidth="1.3" strokeDasharray="3 2"/>
            <polygon points="22,43 27,40.5 27,45.5" fill="var(--muted)"/>
          </svg>
        </div>
      );

    case 'dia-state-machine':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="14" cy="28" r="4" fill="currentColor"/>
            <line x1="18" y1="28" x2="28" y2="28" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="28" y="19" width="26" height="18" rx="9" fill="var(--border)" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M54 24 C62 18, 66 18, 72 24" stroke="var(--accent)" strokeWidth="1.5"/>
            <path d="M72 32 C66 38, 62 38, 54 32" stroke="var(--muted)" strokeWidth="1.2" strokeDasharray="2 1"/>
            <rect x="72" y="19" width="26" height="18" rx="9" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.4"/>
            <circle cx="108" cy="28" r="4.5" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="108" cy="28" r="2.2" fill="currentColor"/>
            <line x1="98" y1="28" x2="103" y2="28" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-use-case':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="18" cy="18" r="4" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M18 22 V35 M12 27 H24 M18 35 L13 43 M18 35 L23 43" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="40" y="7" width="70" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1"/>
            <ellipse cx="75" cy="19" rx="22" ry="7" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2"/>
            <ellipse cx="75" cy="37" rx="22" ry="7" stroke="var(--muted)" strokeWidth="1.1"/>
            <line x1="25" y1="26" x2="53" y2="19" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="25" y1="29" x2="53" y2="37" stroke="var(--muted)" strokeWidth="1.1"/>
          </svg>
        </div>
      );

    case 'dia-timing':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1"/>
            <path d="M14 22 H36 V10 H72 V22 H106" stroke="var(--accent)" strokeWidth="1.8"/>
            <path d="M14 42 H54 V30 H92 V42 H106" stroke="currentColor" strokeWidth="1.5"/>
            <line x1="36" y1="10" x2="36" y2="48" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2"/>
            <line x1="72" y1="10" x2="72" y2="48" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2"/>
          </svg>
        </div>
      );

    case 'dia-comm-diagram':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="18" width="24" height="18" rx="3" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="52" y="8" width="24" height="16" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="86" y="30" width="24" height="16" rx="3" stroke="var(--border)" strokeWidth="1.2"/>
            <line x1="34" y1="24" x2="52" y2="17" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="76" y1="18" x2="92" y2="30" stroke="var(--accent)" strokeWidth="1.3"/>
            <text x="41" y="17" fontSize="6.5" fill="var(--accent)" fontWeight="800">1:</text>
            <text x="86" y="21" fontSize="6.5" fill="var(--accent)" fontWeight="800">2:</text>
          </svg>
        </div>
      );

    case 'dia-statechart':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="7" width="100" height="42" rx="6" fill="var(--border)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1.2"/>
            <line x1="60" y1="7" x2="60" y2="49" stroke="var(--border)" strokeWidth="1" strokeDasharray="3 2"/>
            <rect x="16" y="16" width="38" height="12" rx="4" fill="var(--accent)" fillOpacity="0.28"/>
            <rect x="16" y="32" width="38" height="11" rx="4" stroke="var(--muted)" strokeWidth="1"/>
            <rect x="66" y="16" width="38" height="27" rx="4" fill="var(--accent)" fillOpacity="0.15" stroke="var(--accent)" strokeWidth="1"/>
          </svg>
        </div>
      );

    case 'dia-api-pipeline':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="16" width="20" height="18" rx="3" fill="var(--border)" fillOpacity="0.35"/>
            <rect x="35" y="16" width="20" height="18" rx="3" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="62" y="16" width="20" height="18" rx="3" fill="var(--accent)" fillOpacity="0.6"/>
            <rect x="89" y="16" width="22" height="18" rx="3" fill="var(--accent)"/>
            <line x1="28" y1="25" x2="35" y2="25" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="55" y1="25" x2="62" y2="25" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="82" y1="25" x2="89" y2="25" stroke="currentColor" strokeWidth="1.3"/>
            <path d="M45 34 V46 H100" stroke="var(--muted)" strokeWidth="1.1" strokeDasharray="2 2"/>
          </svg>
        </div>
      );

    case 'dia-gitgraph':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="18" x2="108" y2="18" stroke="var(--accent)" strokeWidth="2"/>
            <path d="M32 18 C40 18, 40 38, 50 38 H74 C84 38, 84 18, 92 18" stroke="var(--muted)" strokeWidth="1.8"/>
            <circle cx="18" cy="18" r="3.5" fill="var(--accent)"/>
            <circle cx="32" cy="18" r="3.5" fill="var(--accent)"/>
            <circle cx="56" cy="38" r="3.5" fill="var(--muted)"/>
            <circle cx="72" cy="38" r="3.5" fill="var(--muted)"/>
            <circle cx="92" cy="18" r="4" fill="var(--accent)"/>
            <circle cx="104" cy="18" r="3.5" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'dia-saga-flow':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="10" width="24" height="14" rx="3" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.1"/>
            <rect x="48" y="10" width="24" height="14" rx="3" fill="var(--accent)" fillOpacity="0.45" stroke="var(--accent)" strokeWidth="1.1"/>
            <rect x="86" y="10" width="24" height="14" rx="3" stroke="currentColor" strokeWidth="1.1"/>
            <line x1="34" y1="17" x2="48" y2="17" stroke="var(--accent)" strokeWidth="1.5"/>
            <line x1="72" y1="17" x2="86" y2="17" stroke="var(--accent)" strokeWidth="1.5"/>
            <path d="M98 24 V42 H22 V26" stroke="var(--muted)" strokeWidth="1.4" strokeDasharray="3 2"/>
            <polygon points="22,24 19,29 25,29" fill="var(--muted)"/>
          </svg>
        </div>
      );

    case 'dia-threat-model':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="18" width="24" height="20" rx="3" stroke="currentColor" strokeWidth="1.2"/>
            <line x1="48" y1="6" x2="48" y2="50" stroke="var(--accent)" strokeWidth="1.8" strokeDasharray="4 2"/>
            <circle cx="72" cy="28" r="10" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3"/>
            <rect x="92" y="18" width="20" height="20" rx="2" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.1"/>
            <line x1="34" y1="28" x2="62" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="82" y1="28" x2="92" y2="28" stroke="var(--muted)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-user-journey':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="10" y1="28" x2="110" y2="28" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2"/>
            <path d="M16 32 C32 10, 46 46, 62 36 C78 26, 88 12, 104 16" stroke="var(--accent)" strokeWidth="2" fill="none"/>
            <circle cx="16" cy="32" r="3" fill="var(--muted)"/>
            <circle cx="38" cy="24" r="3.2" fill="var(--accent)"/>
            <circle cx="62" cy="36" r="3.5" fill="currentColor"/>
            <circle cx="104" cy="16" r="3.5" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'dia-funnel':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="16,8 104,8 92,19 28,19" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1"/>
            <polygon points="30,22 90,22 80,33 40,33" fill="var(--accent)" fillOpacity="0.52" stroke="var(--accent)" strokeWidth="1"/>
            <polygon points="43,36 77,36 69,48 51,48" fill="var(--accent)" fillOpacity="0.88"/>
          </svg>
        </div>
      );

    case 'dia-service-blueprint':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="7" width="96" height="11" rx="2" fill="var(--accent)" fillOpacity="0.25"/>
            <line x1="8" y1="22" x2="112" y2="22" stroke="var(--accent)" strokeWidth="1.3" strokeDasharray="3 2"/>
            <rect x="12" y="26" width="96" height="10" rx="2" fill="var(--border)" fillOpacity="0.32"/>
            <line x1="8" y1="39" x2="112" y2="39" stroke="var(--muted)" strokeWidth="1" strokeDasharray="2 2"/>
            <rect x="12" y="42" width="96" height="8" rx="2" fill="var(--border)" fillOpacity="0.2"/>
          </svg>
        </div>
      );

    case 'dia-user-flow':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="16" width="22" height="24" rx="3" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="44" y="8" width="24" height="18" rx="3" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="44" y="32" width="24" height="16" rx="3" stroke="var(--muted)" strokeWidth="1.1"/>
            <rect x="86" y="16" width="24" height="24" rx="3" fill="var(--accent)" fillOpacity="0.7"/>
            <path d="M30 25 L44 17 M30 31 L44 40 M68 17 L86 24 M68 40 L86 32" stroke="var(--accent)" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-wireflow':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="9" width="28" height="38" rx="3.5" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="15" y="15" width="18" height="8" rx="1.5" fill="var(--border)" fillOpacity="0.4"/>
            <rect x="15" y="34" width="18" height="6" rx="3" fill="var(--accent)"/>
            <path d="M33 37 C44 37, 42 20, 52 20" stroke="var(--accent)" strokeWidth="1.4"/>
            <rect x="52" y="9" width="28" height="38" rx="3.5" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="57" y="15" width="18" height="12" rx="1.5" fill="var(--accent)" fillOpacity="0.22"/>
            <line x1="80" y1="28" x2="90" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <rect x="90" y="14" width="20" height="28" rx="3" stroke="var(--muted)" strokeWidth="1.1"/>
          </svg>
        </div>
      );

    case 'dia-task-flow':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="20" width="20" height="16" rx="8" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="36" y="20" width="20" height="16" rx="3" fill="var(--accent)" fillOpacity="0.45"/>
            <rect x="64" y="20" width="20" height="16" rx="3" fill="var(--accent)" fillOpacity="0.7"/>
            <rect x="92" y="20" width="20" height="16" rx="8" fill="var(--accent)"/>
            <line x1="28" y1="28" x2="36" y2="28" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="56" y1="28" x2="64" y2="28" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="84" y1="28" x2="92" y2="28" stroke="currentColor" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'dia-ia-sitemap':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="44" y="6" width="32" height="11" rx="2.5" fill="var(--accent)"/>
            <path d="M60 17 V23 M22 23 H98 M22 23 V29 M60 23 V29 M98 23 V29" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="10" y="29" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="48" y="29" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="86" y="29" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="10" y="42" width="11" height="7" rx="1.5" fill="var(--border)"/>
            <rect x="23" y="42" width="11" height="7" rx="1.5" fill="var(--border)"/>
            <rect x="48" y="42" width="24" height="7" rx="1.5" fill="var(--border)"/>
          </svg>
        </div>
      );

    case 'dia-story-mapping':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="10" y="7" width="30" height="9" rx="2" fill="var(--accent)"/>
            <rect x="45" y="7" width="30" height="9" rx="2" fill="var(--accent)"/>
            <rect x="80" y="7" width="30" height="9" rx="2" fill="var(--accent)"/>
            <line x1="8" y1="33" x2="112" y2="33" stroke="var(--accent)" strokeWidth="1.1" strokeDasharray="3 2"/>
            <rect x="12" y="20" width="26" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="47" y="20" width="26" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="82" y="20" width="26" height="9" rx="1.5" fill="var(--accent)" fillOpacity="0.3"/>
            <rect x="12" y="38" width="26" height="9" rx="1.5" fill="var(--border)" fillOpacity="0.4"/>
            <rect x="47" y="38" width="26" height="9" rx="1.5" fill="var(--border)" fillOpacity="0.4"/>
          </svg>
        </div>
      );

    case 'dia-empathy-map':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="12" y="6" width="96" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1"/>
            <line x1="12" y1="28" x2="108" y2="28" stroke="var(--border)" strokeWidth="1"/>
            <line x1="60" y1="6" x2="60" y2="50" stroke="var(--border)" strokeWidth="1"/>
            <circle cx="60" cy="28" r="9" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.6"/>
            <circle cx="60" cy="28" r="3.5" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'dia-experience-loop':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="60" cy="28" r="18" stroke="var(--accent)" strokeWidth="2" strokeDasharray="22 8"/>
            <circle cx="60" cy="10" r="4" fill="var(--accent)"/>
            <circle cx="78" cy="28" r="4" fill="var(--accent)" fillOpacity="0.7"/>
            <circle cx="60" cy="46" r="4" fill="var(--accent)" fillOpacity="0.5"/>
            <circle cx="42" cy="28" r="4" fill="currentColor"/>
          </svg>
        </div>
      );

    case 'dia-mindmap':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M48 28 C38 28, 34 15, 22 15" stroke="var(--accent)" strokeWidth="1.4"/>
            <path d="M48 28 C38 28, 34 41, 22 41" stroke="var(--muted)" strokeWidth="1.3"/>
            <path d="M72 28 C82 28, 86 15, 98 15" stroke="var(--accent)" strokeWidth="1.4"/>
            <path d="M72 28 C82 28, 86 41, 98 41" stroke="var(--muted)" strokeWidth="1.3"/>
            <rect x="46" y="20" width="28" height="16" rx="8" fill="var(--accent)"/>
            <rect x="8" y="10" width="16" height="10" rx="5" fill="var(--border)" fillOpacity="0.45"/>
            <rect x="8" y="36" width="16" height="10" rx="5" fill="var(--border)" fillOpacity="0.45"/>
            <rect x="96" y="10" width="16" height="10" rx="5" fill="var(--border)" fillOpacity="0.45"/>
            <rect x="96" y="36" width="16" height="10" rx="5" fill="var(--border)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'dia-concept-map':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="34" y1="16" x2="86" y2="16" stroke="var(--accent)" strokeWidth="1.3"/>
            <line x1="28" y1="22" x2="56" y2="38" stroke="var(--muted)" strokeWidth="1.2"/>
            <line x1="92" y1="22" x2="64" y2="38" stroke="var(--accent)" strokeWidth="1.3"/>
            <rect x="10" y="10" width="28" height="12" rx="3" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.1"/>
            <rect x="82" y="10" width="28" height="12" rx="3" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="46" y="36" width="28" height="12" rx="3" fill="var(--accent)" fillOpacity="0.7"/>
          </svg>
        </div>
      );

    case 'dia-decision-tree':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <polygon points="22,20 32,28 22,36 12,28" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M32 28 L56 15 M32 28 L56 41" stroke="currentColor" strokeWidth="1.2"/>
            <polygon points="64,9 72,15 64,21 56,15" stroke="var(--accent)" strokeWidth="1.2"/>
            <path d="M72 15 L92 10 M72 15 L92 22" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="92" y="6" width="18" height="8" rx="2" fill="var(--accent)"/>
            <rect x="92" y="18" width="18" height="8" rx="2" fill="var(--border)"/>
            <rect x="56" y="36" width="22" height="10" rx="2" fill="var(--muted)" fillOpacity="0.45"/>
          </svg>
        </div>
      );

    case 'dia-fishbone':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <line x1="12" y1="28" x2="88" y2="28" stroke="currentColor" strokeWidth="1.8"/>
            <line x1="28" y1="10" x2="40" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="54" y1="10" x2="66" y2="28" stroke="var(--accent)" strokeWidth="1.4"/>
            <line x1="28" y1="46" x2="40" y2="28" stroke="var(--muted)" strokeWidth="1.4"/>
            <line x1="54" y1="46" x2="66" y2="28" stroke="var(--muted)" strokeWidth="1.4"/>
            <polygon points="88,18 110,28 88,38" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.3"/>
          </svg>
        </div>
      );

    case 'dia-fault-tree':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="44" y="6" width="32" height="10" rx="2" fill="var(--accent)"/>
            <line x1="60" y1="16" x2="60" y2="22" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M51 34 V26 A9 9 0 0 1 69 26 V34 Z" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.3"/>
            <path d="M55 34 V40 H28 V44 M65 34 V40 H92 V44" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="28" cy="46" r="4.5" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="92" cy="46" r="4.5" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-causal-loop':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <path d="M36 22 A24 16 0 0 1 84 22" stroke="var(--accent)" strokeWidth="1.8" fill="none"/>
            <polygon points="86,24 80,21 85,17" fill="var(--accent)"/>
            <path d="M84 34 A24 16 0 0 1 36 34" stroke="var(--muted)" strokeWidth="1.6" fill="none"/>
            <polygon points="34,32 40,35 35,39" fill="var(--muted)"/>
            <text x="60" y="31" fontSize="9" fill="var(--accent)" fontWeight="800" textAnchor="middle">R+</text>
            <circle cx="26" cy="28" r="6" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="94" cy="28" r="6" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </div>
      );

    case 'dia-org-chart':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="46" y="6" width="28" height="12" rx="3" fill="var(--accent)"/>
            <path d="M60 18 V26 M26 26 H94 M26 26 V34 M60 26 V34 M94 26 V34" stroke="currentColor" strokeWidth="1.2"/>
            <rect x="14" y="34" width="24" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.1"/>
            <rect x="48" y="34" width="24" height="14" rx="2.5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.1"/>
            <rect x="82" y="34" width="24" height="14" rx="2.5" stroke="var(--muted)" strokeWidth="1.1"/>
          </svg>
        </div>
      );

    case 'dia-venn':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <circle cx="48" cy="28" r="18" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.3"/>
            <circle cx="72" cy="28" r="18" fill="var(--muted)" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.2"/>
            <circle cx="60" cy="28" r="4" fill="var(--accent)"/>
          </svg>
        </div>
      );

    case 'dia-ost':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="44" y="5" width="32" height="9" rx="4.5" fill="var(--accent)"/>
            <path d="M60 14 L34 21 M60 14 L86 21" stroke="var(--accent)" strokeWidth="1.2"/>
            <rect x="18" y="21" width="32" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1"/>
            <rect x="70" y="21" width="32" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1"/>
            <path d="M34 30 L24 38 M34 30 L44 38 M86 30 L86 38" stroke="var(--muted)" strokeWidth="1.1"/>
            <rect x="14" y="38" width="18" height="10" rx="2" fill="var(--border)" fillOpacity="0.45"/>
            <rect x="36" y="38" width="18" height="10" rx="2" fill="var(--border)" fillOpacity="0.45"/>
            <rect x="76" y="38" width="20" height="10" rx="2" fill="var(--accent)" fillOpacity="0.6"/>
          </svg>
        </div>
      );

    case 'dia-affinity-map':
      return (
        <div className="dlx-preview" aria-hidden="true">
          <svg viewBox="0 0 120 56" fill="none">
            <rect x="8" y="8" width="48" height="40" rx="4" stroke="var(--accent)" strokeWidth="1.1" strokeDasharray="2 2"/>
            <rect x="13" y="13" width="17" height="13" rx="2" fill="var(--accent)" fillOpacity="0.35"/>
            <rect x="34" y="13" width="17" height="13" rx="2" fill="var(--accent)" fillOpacity="0.65"/>
            <rect x="13" y="30" width="17" height="13" rx="2" fill="var(--accent)" fillOpacity="0.22"/>
            <rect x="64" y="8" width="48" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="2 2"/>
            <rect x="69" y="13" width="17" height="13" rx="2" fill="var(--muted)" fillOpacity="0.4"/>
            <rect x="90" y="13" width="17" height="13" rx="2" fill="var(--muted)" fillOpacity="0.28"/>
            <rect x="69" y="30" width="38" height="13" rx="2" fill="var(--border)" fillOpacity="0.4"/>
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
