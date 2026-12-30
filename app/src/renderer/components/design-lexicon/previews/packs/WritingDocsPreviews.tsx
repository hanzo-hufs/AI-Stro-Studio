import type { ReactElement } from 'react';

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

const previews = new Map<string, ReactElement>([
  ['doc-bluf', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="6" width="92" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="20" y="11" width="80" height="12" rx="2.5" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="25" y="19.5" fontSize="7.5" fill="var(--accent)" fontWeight="800">BOTTOM LINE</text>
      <rect x="20" y="28" width="66" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="20" y="35" width="76" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="20" y="42" width="52" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.35" />
    </svg>
  )],
  ['doc-one-pager', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="34" y="4" width="52" height="48" rx="4" fill="var(--border)" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.2" />
      <rect x="40" y="9" width="40" height="5" rx="2" fill="var(--accent)" />
      <rect x="40" y="18" width="18" height="12" rx="2" fill="var(--accent)" fillOpacity="0.24" />
      <rect x="62" y="18" width="18" height="12" rx="2" fill="var(--muted)" fillOpacity="0.3" />
      <rect x="40" y="34" width="40" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="40" y="41" width="28" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-prd', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="6" width="92" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <text x="21" y="17" fontSize="8" fill="var(--accent)" fontWeight="800">PRD</text>
      <rect x="42" y="12" width="56" height="4" rx="1.5" fill="currentColor" fillOpacity="0.55" />
      <rect x="21" y="21" width="6.5" height="6.5" rx="1.5" fill="var(--accent)" />
      <rect x="32" y="23" width="60" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="21" y="31" width="6.5" height="6.5" rx="1.5" fill="var(--accent)" />
      <rect x="32" y="33" width="48" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="21" y="40" width="6.5" height="6.5" rx="1.5" stroke="var(--accent)" strokeWidth="1" />
      <rect x="32" y="42" width="56" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-rfc', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="56" height="40" rx="4" stroke="var(--border)" strokeWidth="1.2" />
      <text x="19" y="20" fontSize="8" fill="currentColor" fontWeight="800">RFC-01</text>
      <rect x="19" y="26" width="40" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="19" y="34" width="32" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="74" y="10" width="34" height="16" rx="6" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2" />
      <rect x="74" y="31" width="34" height="15" rx="6" fill="var(--border)" fillOpacity="0.3" stroke="var(--border)" strokeWidth="1" />
      <line x1="68" y1="18" x2="74" y2="18" stroke="var(--accent)" strokeWidth="1.2" />
      <line x1="68" y1="38" x2="74" y2="38" stroke="var(--muted)" strokeWidth="1.1" />
    </svg>
  )],
  ['doc-adr', (
    <svg viewBox="0 0 120 56" fill="none">
      <line x1="26" y1="10" x2="26" y2="46" stroke="var(--border)" strokeWidth="1.5" />
      <circle cx="26" cy="14" r="3.5" fill="var(--muted)" />
      <circle cx="26" cy="28" r="4" fill="var(--accent)" />
      <circle cx="26" cy="42" r="3.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="38" y="10" width="66" height="8" rx="2" fill="var(--border)" fillOpacity="0.3" />
      <rect x="38" y="23" width="66" height="10" rx="2" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="44" y="30.5" fontSize="7" fill="var(--accent)" fontWeight="800">ACCEPTED</text>
      <rect x="38" y="38" width="52" height="8" rx="2" fill="var(--border)" fillOpacity="0.25" />
    </svg>
  )],
  ['doc-swot', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="6" width="42" height="20" rx="3" fill="var(--accent)" fillOpacity="0.26" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="62" y="6" width="42" height="20" rx="3" fill="var(--border)" fillOpacity="0.25" stroke="var(--border)" strokeWidth="1" />
      <rect x="16" y="30" width="42" height="20" rx="3" fill="var(--accent)" fillOpacity="0.14" stroke="var(--border)" strokeWidth="1" />
      <rect x="62" y="30" width="42" height="20" rx="3" fill="var(--muted)" fillOpacity="0.24" stroke="var(--border)" strokeWidth="1" />
      <text x="37" y="19" fontSize="9" fill="var(--accent)" fontWeight="800" textAnchor="middle">S</text>
      <text x="83" y="19" fontSize="9" fill="currentColor" fontWeight="700" textAnchor="middle">W</text>
      <text x="37" y="43" fontSize="9" fill="var(--accent)" fontWeight="700" textAnchor="middle">O</text>
      <text x="83" y="43" fontSize="9" fill="var(--muted)" fontWeight="700" textAnchor="middle">T</text>
    </svg>
  )],
  ['doc-pas', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="8" y="16" width="28" height="24" rx="4" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.1" />
      <text x="22" y="31" fontSize="10" fill="currentColor" fontWeight="800" textAnchor="middle">P</text>
      <line x1="36" y1="28" x2="45" y2="28" stroke="var(--muted)" strokeWidth="1.4" />
      <rect x="46" y="16" width="28" height="24" rx="4" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="60" y="31" fontSize="10" fill="var(--accent)" fontWeight="800" textAnchor="middle">A</text>
      <line x1="74" y1="28" x2="83" y2="28" stroke="var(--accent)" strokeWidth="1.4" />
      <rect x="84" y="16" width="28" height="24" rx="4" fill="var(--accent)" />
      <text x="98" y="31" fontSize="10" fill="var(--bg)" fontWeight="800" textAnchor="middle">S</text>
    </svg>
  )],
  ['doc-aida', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="6" width="92" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.22" />
      <rect x="22" y="18" width="76" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.4" />
      <rect x="30" y="30" width="60" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.65" />
      <rect x="38" y="42" width="44" height="9" rx="4.5" fill="var(--accent)" />
      <text x="60" y="13" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">ATTENTION</text>
      <text x="60" y="49" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">ACTION</text>
    </svg>
  )],
  ['doc-tone-matrix', (
    <svg viewBox="0 0 120 56" fill="none">
      <line x1="16" y1="12" x2="104" y2="12" stroke="var(--border)" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="16" y1="12" x2="34" y2="12" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.65" />
      <circle cx="34" cy="12" r="3.6" fill="var(--accent)" />
      <line x1="16" y1="23" x2="104" y2="23" stroke="var(--border)" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="16" y1="23" x2="78" y2="23" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.65" />
      <circle cx="78" cy="23" r="3.6" fill="var(--accent)" />
      <line x1="16" y1="34" x2="104" y2="34" stroke="var(--border)" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="16" y1="34" x2="52" y2="34" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.65" />
      <circle cx="52" cy="34" r="3.6" fill="var(--accent)" />
      <line x1="16" y1="45" x2="104" y2="45" stroke="var(--border)" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="16" y1="45" x2="88" y2="45" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.65" />
      <circle cx="88" cy="45" r="3.6" fill="var(--accent)" />
    </svg>
  )],
  ['doc-pyramid', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="44" y="6" width="32" height="11" rx="2.5" fill="var(--accent)" />
      <line x1="60" y1="17" x2="60" y2="23" stroke="currentColor" strokeWidth="1.2" />
      <line x1="26" y1="23" x2="94" y2="23" stroke="currentColor" strokeWidth="1.2" />
      <line x1="26" y1="23" x2="26" y2="28" stroke="currentColor" strokeWidth="1.2" />
      <line x1="60" y1="23" x2="60" y2="28" stroke="currentColor" strokeWidth="1.2" />
      <line x1="94" y1="23" x2="94" y2="28" stroke="currentColor" strokeWidth="1.2" />
      <rect x="14" y="28" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1" />
      <rect x="48" y="28" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1" />
      <rect x="82" y="28" width="24" height="10" rx="2" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1" />
      <rect x="12" y="42" width="96" height="7" rx="2" fill="var(--border)" fillOpacity="0.35" />
    </svg>
  )],
  ['doc-scqa', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="8" y="18" width="22" height="20" rx="4" fill="var(--border)" fillOpacity="0.35" />
      <text x="19" y="31" fontSize="9" fill="currentColor" fontWeight="800" textAnchor="middle">S</text>
      <rect x="35" y="18" width="22" height="20" rx="4" fill="var(--muted)" fillOpacity="0.32" />
      <text x="46" y="31" fontSize="9" fill="currentColor" fontWeight="800" textAnchor="middle">C</text>
      <rect x="62" y="18" width="22" height="20" rx="4" fill="var(--accent)" fillOpacity="0.28" stroke="var(--accent)" strokeWidth="1.1" />
      <text x="73" y="31" fontSize="9" fill="var(--accent)" fontWeight="800" textAnchor="middle">Q</text>
      <rect x="89" y="15" width="23" height="26" rx="4" fill="var(--accent)" />
      <text x="100.5" y="31.5" fontSize="10" fill="var(--bg)" fontWeight="800" textAnchor="middle">A</text>
    </svg>
  )],
  ['doc-mece', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="10" width="92" height="36" rx="5" stroke="var(--border)" strokeWidth="1.3" />
      <rect x="18" y="14" width="26" height="28" rx="3" fill="var(--accent)" fillOpacity="0.72" />
      <rect x="47" y="14" width="26" height="28" rx="3" fill="var(--accent)" fillOpacity="0.42" />
      <rect x="76" y="14" width="26" height="28" rx="3" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1" />
    </svg>
  )],
  ['doc-inverted-pyramid', (
    <svg viewBox="0 0 120 56" fill="none">
      <polygon points="14,8 106,8 90,22 30,22" fill="var(--accent)" fillOpacity="0.85" />
      <polygon points="32,25 88,25 76,37 44,37" fill="var(--accent)" fillOpacity="0.45" />
      <polygon points="46,40 74,40 60,50" fill="var(--muted)" fillOpacity="0.5" />
    </svg>
  )],
  ['doc-prep', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="9" rx="2.5" fill="var(--accent)" />
      <rect x="22" y="19" width="76" height="8" rx="2" fill="var(--accent)" fillOpacity="0.32" />
      <rect x="22" y="30" width="76" height="8" rx="2" fill="var(--muted)" fillOpacity="0.32" />
      <rect x="14" y="41" width="92" height="9" rx="2.5" fill="var(--accent)" fillOpacity="0.8" />
    </svg>
  )],
  ['doc-star', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="20" cy="28" r="9" fill="var(--border)" fillOpacity="0.4" stroke="currentColor" strokeWidth="1" />
      <circle cx="46" cy="28" r="9" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1" />
      <circle cx="72" cy="28" r="9" fill="var(--accent)" fillOpacity="0.52" stroke="var(--accent)" strokeWidth="1" />
      <polygon points="100,17 103,24 111,24 105,29 107,37 100,32 93,37 95,29 89,24 97,24" fill="var(--accent)" />
      <line x1="29" y1="28" x2="37" y2="28" stroke="var(--muted)" strokeWidth="1.2" />
      <line x1="55" y1="28" x2="63" y2="28" stroke="var(--accent)" strokeWidth="1.2" />
      <line x1="81" y1="28" x2="89" y2="28" stroke="var(--accent)" strokeWidth="1.2" />
    </svg>
  )],
  ['doc-six-pager', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="24" y="9" width="42" height="40" rx="3" fill="var(--border)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1" />
      <rect x="34" y="7" width="42" height="42" rx="3" fill="var(--bg)" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="44" y="5" width="44" height="46" rx="3" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.3" />
      <text x="51" y="16" fontSize="8" fill="var(--accent)" fontWeight="800">6-PAGER</text>
      <rect x="51" y="21" width="30" height="3" rx="1" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="51" y="27" width="28" height="3" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="51" y="33" width="30" height="3" rx="1" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="51" y="39" width="22" height="3" rx="1" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-prfaq', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="8" width="46" height="40" rx="3.5" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="33" y="21" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">PRESS</text>
      <rect x="17" y="27" width="32" height="3" rx="1" fill="currentColor" fillOpacity="0.5" />
      <rect x="17" y="34" width="24" height="3" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="64" y="8" width="46" height="40" rx="3.5" stroke="var(--border)" strokeWidth="1.2" />
      <text x="87" y="21" fontSize="8.5" fill="currentColor" fontWeight="800" textAnchor="middle">FAQ</text>
      <rect x="71" y="27" width="32" height="3" rx="1" fill="var(--accent)" fillOpacity="0.6" />
      <rect x="71" y="34" width="28" height="3" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <line x1="56" y1="28" x2="64" y2="28" stroke="var(--accent)" strokeWidth="1.4" />
    </svg>
  )],
  ['doc-exec-summary', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="6" width="92" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="14" y="6" width="92" height="11" rx="4" fill="var(--accent)" fillOpacity="0.22" />
      <text x="22" y="14" fontSize="7" fill="var(--accent)" fontWeight="800">EXEC SUMMARY</text>
      <rect x="20" y="22" width="24" height="12" rx="2" fill="var(--accent)" fillOpacity="0.18" />
      <rect x="48" y="22" width="24" height="12" rx="2" fill="var(--border)" fillOpacity="0.3" />
      <rect x="76" y="22" width="24" height="12" rx="2" fill="var(--border)" fillOpacity="0.3" />
      <rect x="20" y="39" width="80" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-brd', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="8" width="92" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="20" y="14" width="28" height="28" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <text x="34" y="31" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">ROI</text>
      <rect x="55" y="16" width="44" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <rect x="55" y="25" width="38" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="55" y="33" width="42" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-pitch-deck', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="10" width="30" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="45" y="10" width="30" height="20" rx="2.5" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="80" y="10" width="30" height="20" rx="2.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="10" y="34" width="30" height="14" rx="2.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="45" y="34" width="30" height="14" rx="2.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="80" y="34" width="30" height="14" rx="2.5" fill="var(--accent)" fillOpacity="0.75" />
    </svg>
  )],
  ['doc-okr-brief', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="24" cy="28" r="12" stroke="var(--accent)" strokeWidth="1.5" fill="var(--accent)" fillOpacity="0.14" />
      <circle cx="24" cy="28" r="5" fill="var(--accent)" />
      <rect x="44" y="12" width="64" height="7" rx="3.5" fill="var(--border)" fillOpacity="0.35" />
      <rect x="44" y="12" width="48" height="7" rx="3.5" fill="var(--accent)" />
      <rect x="44" y="25" width="64" height="7" rx="3.5" fill="var(--border)" fillOpacity="0.35" />
      <rect x="44" y="25" width="36" height="7" rx="3.5" fill="var(--accent)" fillOpacity="0.7" />
      <rect x="44" y="38" width="64" height="7" rx="3.5" fill="var(--border)" fillOpacity="0.35" />
      <rect x="44" y="38" width="54" height="7" rx="3.5" fill="var(--accent)" fillOpacity="0.5" />
    </svg>
  )],
  ['doc-raci-doc', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="8" width="100" height="40" rx="3.5" stroke="var(--border)" strokeWidth="1" />
      <line x1="10" y1="21" x2="110" y2="21" stroke="var(--border)" strokeWidth="0.9" />
      <line x1="10" y1="35" x2="110" y2="35" stroke="var(--border)" strokeWidth="0.9" />
      <rect x="20" y="11" width="14" height="7" rx="2" fill="var(--accent)" />
      <text x="27" y="17" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">R</text>
      <rect x="46" y="11" width="14" height="7" rx="2" fill="var(--accent)" fillOpacity="0.3" />
      <text x="53" y="17" fontSize="6.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">A</text>
      <rect x="72" y="25" width="14" height="7" rx="2" fill="var(--muted)" fillOpacity="0.35" />
      <text x="79" y="31" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">C</text>
      <rect x="92" y="39" width="12" height="6.5" rx="2" fill="var(--border)" />
      <text x="98" y="44.5" fontSize="6" fill="var(--muted)" fontWeight="700" textAnchor="middle">I</text>
    </svg>
  )],
  ['doc-decision-memo', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="14" width="24" height="28" rx="3" fill="var(--border)" fillOpacity="0.25" />
      <rect x="48" y="14" width="24" height="28" rx="3" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.4" />
      <path d="M55 28 L59 32 L66 24" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="78" y="14" width="24" height="28" rx="3" fill="var(--border)" fillOpacity="0.25" />
    </svg>
  )],
  ['doc-diataxis-tutorial', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="8" width="92" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <circle cx="28" cy="20" r="5" fill="var(--accent)" />
      <text x="28" y="22.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">1</text>
      <rect x="38" y="17.5" width="58" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <circle cx="28" cy="36" r="5" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1" />
      <text x="28" y="38.5" fontSize="7" fill="var(--accent)" fontWeight="800" textAnchor="middle">2</text>
      <rect x="38" y="33.5" width="46" height="4.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <line x1="28" y1="25" x2="28" y2="31" stroke="var(--accent)" strokeWidth="1.2" />
    </svg>
  )],
  ['doc-diataxis-howto', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <path d="M22 18 L25 21 L30 15" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="36" y="16" width="60" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <path d="M22 29 L25 32 L30 26" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="36" y="27" width="52" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <path d="M22 40 L25 43 L30 37" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="36" y="38" width="58" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-diataxis-ref', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="40" rx="3.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="12" y="8" width="32" height="40" rx="3" fill="var(--border)" fillOpacity="0.22" />
      <rect x="18" y="15" width="20" height="3.5" rx="1" fill="var(--accent)" />
      <rect x="18" y="25" width="18" height="3.5" rx="1" fill="var(--muted)" />
      <rect x="18" y="35" width="22" height="3.5" rx="1" fill="var(--muted)" />
      <rect x="52" y="15" width="48" height="3.5" rx="1" fill="currentColor" fillOpacity="0.55" />
      <rect x="52" y="25" width="42" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="52" y="35" width="46" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-diataxis-expl', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="34" cy="24" r="11" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.4" />
      <path d="M30 35 H38 M31 39 H37" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="54" y="13" width="52" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.65" />
      <rect x="54" y="22" width="46" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="54" y="30" width="50" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="54" y="38" width="38" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.38" />
    </svg>
  )],
  ['doc-tech-spec', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="6" width="96" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="12" width="38" height="16" rx="2.5" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1" />
      <rect x="64" y="12" width="38" height="16" rx="2.5" stroke="var(--border)" strokeWidth="1" />
      <line x1="56" y1="20" x2="64" y2="20" stroke="var(--accent)" strokeWidth="1.4" />
      <rect x="18" y="34" width="84" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="18" y="41" width="62" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-api-ref', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="14" width="24" height="10" rx="2.5" fill="var(--accent)" />
      <text x="30" y="21.5" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">POST</text>
      <rect x="46" y="17" width="54" height="4" rx="1.5" fill="currentColor" fillOpacity="0.65" />
      <rect x="18" y="29" width="84" height="13" rx="2.5" fill="var(--border)" fillOpacity="0.25" />
      <text x="24" y="38" fontSize="7" fill="var(--accent)" fontWeight="700">{"{ \"status\": 200 }"}</text>
    </svg>
  )],
  ['doc-readme', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="6" width="88" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="24" y="12" width="44" height="6" rx="2" fill="currentColor" fillOpacity="0.7" />
      <rect x="24" y="21" width="16" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="43" y="21" width="20" height="5" rx="2.5" fill="var(--accent)" fillOpacity="0.45" />
      <rect x="24" y="30" width="72" height="14" rx="2.5" fill="var(--border)" fillOpacity="0.28" />
      <text x="29" y="39.5" fontSize="7" fill="var(--muted)" fontWeight="700">$ npx init</text>
    </svg>
  )],
  ['doc-changelog', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <text x="21" y="18" fontSize="8" fill="currentColor" fontWeight="800">v2.4.0</text>
      <rect x="21" y="22" width="22" height="7" rx="2" fill="var(--accent)" fillOpacity="0.25" />
      <text x="32" y="27.5" fontSize="5.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">ADDED</text>
      <rect x="47" y="24" width="50" height="3" rx="1" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="21" y="34" width="22" height="7" rx="2" fill="var(--muted)" fillOpacity="0.28" />
      <text x="32" y="39.5" fontSize="5.5" fill="currentColor" fontWeight="700" textAnchor="middle">FIXED</text>
      <rect x="47" y="36" width="42" height="3" rx="1" fill="var(--muted)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-postmortem', (
    <svg viewBox="0 0 120 56" fill="none">
      <line x1="16" y1="22" x2="104" y2="22" stroke="var(--border)" strokeWidth="1.5" />
      <circle cx="24" cy="22" r="4" fill="var(--muted)" />
      <circle cx="54" cy="22" r="4.5" fill="var(--accent)" />
      <circle cx="92" cy="22" r="4" fill="var(--accent)" fillOpacity="0.5" />
      <rect x="16" y="32" width="40" height="14" rx="3" fill="var(--border)" fillOpacity="0.25" />
      <rect x="62" y="32" width="42" height="14" rx="3" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1" />
      <text x="83" y="41.5" fontSize="6.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">ACTIONS</text>
    </svg>
  )],
  ['doc-runbook', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="20" y="13" width="80" height="11" rx="2.5" fill="var(--border)" fillOpacity="0.3" />
      <text x="26" y="21" fontSize="7" fill="var(--accent)" fontWeight="800">&gt;_ check-health</text>
      <rect x="20" y="29" width="36" height="14" rx="2.5" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1" />
      <text x="38" y="38.5" fontSize="6.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">RECOVER</text>
      <rect x="64" y="29" width="36" height="14" rx="2.5" stroke="var(--muted)" strokeWidth="1" />
      <text x="82" y="38.5" fontSize="6.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">ROLLBACK</text>
    </svg>
  )],
  ['doc-playbook', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="10" width="26" height="36" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="25" y="30" fontSize="7.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">SEV1</text>
      <line x1="38" y1="20" x2="52" y2="16" stroke="currentColor" strokeWidth="1.2" />
      <line x1="38" y1="36" x2="52" y2="40" stroke="var(--muted)" strokeWidth="1.2" />
      <rect x="52" y="9" width="54" height="14" rx="3" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="52" y="33" width="54" height="14" rx="3" stroke="var(--border)" strokeWidth="1.1" />
    </svg>
  )],
  ['doc-sop', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="20" y="6" width="80" height="44" rx="4" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="44" y="3" width="32" height="7" rx="2" fill="var(--accent)" />
      <rect x="28" y="17" width="8" height="8" rx="1.5" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1" />
      <rect x="41" y="19" width="50" height="4" rx="1.5" fill="currentColor" fillOpacity="0.55" />
      <rect x="28" y="29" width="8" height="8" rx="1.5" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1" />
      <rect x="41" y="31" width="42" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="28" y="40" width="8" height="6" rx="1.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="41" y="41.5" width="46" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-sla-slo', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="10" width="96" height="36" rx="5" stroke="var(--border)" strokeWidth="1.1" />
      <text x="22" y="26" fontSize="11" fill="var(--accent)" fontWeight="800">99.95%</text>
      <text x="74" y="24" fontSize="7" fill="var(--muted)" fontWeight="700">BUDGET</text>
      <rect x="22" y="34" width="76" height="6" rx="3" fill="var(--border)" fillOpacity="0.4" />
      <rect x="22" y="34" width="60" height="6" rx="3" fill="var(--accent)" />
    </svg>
  )],
  ['doc-release-notes', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="20" y="13" width="32" height="10" rx="5" fill="var(--accent)" />
      <text x="36" y="20" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">NEW ★</text>
      <rect x="58" y="16" width="40" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <rect x="20" y="29" width="78" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="20" y="37" width="60" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-meeting-minutes', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="7" width="96" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="13" width="84" height="11" rx="2.5" fill="var(--accent)" fillOpacity="0.2" />
      <text x="24" y="21" fontSize="7" fill="var(--accent)" fontWeight="800">DECISIONS</text>
      <circle cx="23" cy="33" r="2.5" fill="var(--accent)" />
      <rect x="30" y="31" width="46" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="82" y="30" width="18" height="6" rx="3" fill="var(--border)" fillOpacity="0.45" />
      <circle cx="23" cy="42" r="2.5" fill="var(--muted)" />
      <rect x="30" y="40" width="40" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="82" y="39" width="18" height="6" rx="3" fill="var(--border)" fillOpacity="0.45" />
    </svg>
  )],
  ['doc-handover', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="14" width="34" height="28" rx="4" stroke="var(--muted)" strokeWidth="1.2" />
      <rect x="74" y="14" width="34" height="28" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3" />
      <path d="M48 28 H70 M65 23 L71 28 L65 33" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="18" y="22" width="22" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="80" y="22" width="22" height="3.5" rx="1" fill="var(--accent)" />
    </svg>
  )],
  ['doc-five-whys', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="7" width="44" height="7" rx="2" fill="var(--border)" fillOpacity="0.4" />
      <rect x="24" y="17" width="44" height="7" rx="2" fill="var(--accent)" fillOpacity="0.25" />
      <rect x="36" y="27" width="44" height="7" rx="2" fill="var(--accent)" fillOpacity="0.45" />
      <rect x="48" y="37" width="44" height="7" rx="2" fill="var(--accent)" fillOpacity="0.7" />
      <rect x="60" y="46" width="48" height="6" rx="2" fill="var(--accent)" />
    </svg>
  )],
  ['doc-qa-testplan', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="7" width="96" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="13" width="22" height="8" rx="2" fill="var(--accent)" fillOpacity="0.25" />
      <text x="29" y="19" fontSize="5.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">GIVEN</text>
      <rect x="44" y="15" width="56" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="18" y="24" width="22" height="8" rx="2" fill="var(--accent)" fillOpacity="0.45" />
      <text x="29" y="30" fontSize="5.5" fill="currentColor" fontWeight="800" textAnchor="middle">WHEN</text>
      <rect x="44" y="26" width="48" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="18" y="35" width="22" height="8" rx="2" fill="var(--accent)" />
      <text x="29" y="41" fontSize="5.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">THEN</text>
      <rect x="44" y="37" width="54" height="3.5" rx="1" fill="var(--accent)" fillOpacity="0.7" />
    </svg>
  )],
  ['doc-plain-language', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="10" width="40" height="36" rx="3.5" stroke="var(--muted)" strokeWidth="1" strokeDasharray="2 2" />
      <rect x="15" y="16" width="30" height="2.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="15" y="21" width="28" height="2.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="15" y="26" width="30" height="2.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="15" y="31" width="24" height="2.5" rx="1" fill="var(--muted)" fillOpacity="0.5" />
      <path d="M54 28 H64 M61 24 L65 28 L61 32" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="70" y="12" width="40" height="32" rx="4" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="76" y="22" width="28" height="4" rx="1.5" fill="var(--accent)" />
      <rect x="76" y="30" width="20" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
    </svg>
  )],
  ['doc-microcopy', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="10" width="88" height="16" rx="4" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="23" y="16.5" width="44" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="16" y="32" width="48" height="14" rx="7" fill="var(--accent)" />
      <text x="40" y="41.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">SAVE NOW</text>
      <rect x="70" y="32" width="34" height="14" rx="7" stroke="var(--border)" strokeWidth="1.1" />
      <text x="87" y="41.5" fontSize="6.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">SKIP</text>
    </svg>
  )],
  ['doc-error-copy', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="9" width="96" height="38" rx="4.5" fill="var(--accent)" fillOpacity="0.12" stroke="var(--accent)" strokeWidth="1.2" />
      <circle cx="25" cy="24" r="6" fill="var(--accent)" />
      <text x="25" y="27" fontSize="9" fill="var(--bg)" fontWeight="800" textAnchor="middle">!</text>
      <rect x="37" y="16" width="58" height="4" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="37" y="24" width="46" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="37" y="32" width="32" height="9" rx="4.5" fill="var(--accent)" />
    </svg>
  )],
  ['doc-empty-state-copy', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="18" y="7" width="84" height="42" rx="5" stroke="var(--border)" strokeWidth="1.2" strokeDasharray="3 2" />
      <circle cx="60" cy="20" r="6" fill="var(--border)" fillOpacity="0.4" />
      <rect x="38" y="30" width="44" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="44" y="37" width="32" height="8" rx="4" fill="var(--accent)" />
    </svg>
  )],
  ['doc-progressive-writing', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="12" rx="3" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="20" y="23" width="80" height="11" rx="3" fill="var(--border)" fillOpacity="0.28" stroke="var(--border)" strokeWidth="1" />
      <rect x="26" y="38" width="68" height="11" rx="3" fill="var(--border)" fillOpacity="0.16" stroke="var(--border)" strokeWidth="1" strokeDasharray="2 2" />
    </svg>
  )],
  ['doc-scannable-f', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="8" width="88" height="7" rx="2" fill="var(--accent)" />
      <rect x="16" y="20" width="68" height="6" rx="2" fill="var(--accent)" fillOpacity="0.65" />
      <rect x="16" y="31" width="44" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="16" y="40" width="28" height="5" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
    </svg>
  )],
  ['doc-active-voice', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="18" width="26" height="20" rx="4" fill="var(--accent)" />
      <text x="23" y="30.5" fontSize="6.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">WHO</text>
      <path d="M38 28 H50 M46 24 L51 28 L46 32" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="53" y="18" width="26" height="20" rx="4" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="66" y="30.5" fontSize="6.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">DOES</text>
      <path d="M81 28 H91 M87 24 L92 28 L87 32" stroke="var(--muted)" strokeWidth="1.4" strokeLinecap="round" />
      <rect x="93" y="18" width="18" height="20" rx="4" stroke="var(--border)" strokeWidth="1.2" />
    </svg>
  )],
  ['doc-bab-copy', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="14" width="32" height="28" rx="4" fill="var(--muted)" fillOpacity="0.25" stroke="var(--muted)" strokeWidth="1.1" />
      <text x="26" y="30.5" fontSize="7" fill="var(--muted)" fontWeight="800" textAnchor="middle">BEFORE</text>
      <path d="M44 26 Q60 12 76 26" stroke="var(--accent)" strokeWidth="2" fill="none" />
      <rect x="78" y="14" width="32" height="28" rx="4" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.3" />
      <text x="94" y="30.5" fontSize="7" fill="var(--accent)" fontWeight="800" textAnchor="middle">AFTER</text>
    </svg>
  )],
  ['doc-style-guide', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="9" width="44" height="38" rx="4" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="34" y="21" fontSize="7.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">DO ✓</text>
      <rect x="20" y="28" width="28" height="3.5" rx="1.5" fill="var(--accent)" fillOpacity="0.7" />
      <rect x="20" y="35" width="22" height="3.5" rx="1.5" fill="var(--accent)" fillOpacity="0.45" />
      <rect x="64" y="9" width="44" height="38" rx="4" fill="var(--border)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1.1" />
      <text x="86" y="21" fontSize="7.5" fill="var(--muted)" fontWeight="800" textAnchor="middle">DON'T ✕</text>
      <rect x="72" y="28" width="28" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
      <line x1="70" y1="30" x2="102" y2="30" stroke="currentColor" strokeWidth="1" />
    </svg>
  )],
]);

export default function WritingDocsPreviews({ previewId }: PackPreviewProps) {
  return (
    <div className="dlx-preview" aria-hidden="true">
      {previews.get(previewId) ?? previews.get('doc-tone-matrix')}
    </div>
  );
}
