import type { ReactElement } from 'react';

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

const previews = new Map<string, ReactElement>([
  ['auth-magic-link', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="14" width="46" height="28" rx="4" stroke="currentColor" strokeWidth="1.3" fill="var(--border)" fillOpacity="0.18" />
      <polyline points="16,16 37,30 58,16" stroke="var(--accent)" strokeWidth="1.4" />
      <line x1="64" y1="28" x2="78" y2="28" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="2 2" />
      <rect x="80" y="19" width="26" height="18" rx="9" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.4" />
      <path d="M88 28 L92 32 L99 24" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )],
  ['auth-passkey', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="44" cy="28" r="14" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M38 28 A6 6 0 0 1 50 28 M41 28 A3 3 0 0 1 47 28" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="74" cy="28" r="7" stroke="currentColor" strokeWidth="1.5" />
      <line x1="81" y1="28" x2="102" y2="28" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <line x1="93" y1="28" x2="93" y2="34" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="99" y1="28" x2="99" y2="33" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )],
  ['auth-totp-2fa', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="14" width="14" height="22" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="27" y="14" width="14" height="22" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="44" y="14" width="14" height="22" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="61" y="14" width="14" height="22" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="78" y="14" width="14" height="22" rx="3" fill="var(--border)" fillOpacity="0.22" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="95" y="14" width="14" height="22" rx="3" fill="var(--border)" fillOpacity="0.22" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="10" y="42" width="100" height="4" rx="2" fill="var(--border)" fillOpacity="0.4" />
      <rect x="10" y="42" width="66" height="4" rx="2" fill="var(--accent)" />
    </svg>
  )],
  ['auth-social-oauth', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="8" width="88" height="11" rx="5.5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.1" />
      <circle cx="25" cy="13.5" r="3" fill="var(--accent)" />
      <rect x="33" y="12" width="44" height="3" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="16" y="23" width="88" height="11" rx="5.5" fill="var(--border)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1" />
      <circle cx="25" cy="28.5" r="3" fill="currentColor" />
      <rect x="33" y="27" width="40" height="3" rx="1.5" fill="var(--muted)" />
      <rect x="16" y="38" width="88" height="11" rx="5.5" fill="var(--border)" fillOpacity="0.2" stroke="var(--border)" strokeWidth="1" />
      <circle cx="25" cy="43.5" r="3" fill="var(--muted)" />
      <rect x="33" y="42" width="48" height="3" rx="1.5" fill="var(--muted)" />
    </svg>
  )],
  ['auth-rbac', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="8" width="100" height="40" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <line x1="10" y1="20" x2="110" y2="20" stroke="var(--border)" strokeWidth="1" />
      <line x1="10" y1="34" x2="110" y2="34" stroke="var(--border)" strokeWidth="1" />
      <text x="16" y="16" fontSize="7" fill="var(--accent)" fontWeight="800">ADMIN</text>
      <text x="16" y="30" fontSize="7" fill="currentColor" fontWeight="700">EDIT</text>
      <text x="16" y="44" fontSize="7" fill="var(--muted)" fontWeight="700">VIEW</text>
      <circle cx="60" cy="14" r="3.2" fill="var(--accent)" />
      <circle cx="78" cy="14" r="3.2" fill="var(--accent)" />
      <circle cx="96" cy="14" r="3.2" fill="var(--accent)" />
      <circle cx="60" cy="28" r="3.2" fill="var(--accent)" />
      <circle cx="78" cy="28" r="3.2" fill="var(--accent)" />
      <circle cx="96" cy="28" r="3.2" fill="var(--border)" />
      <circle cx="60" cy="42" r="3.2" fill="var(--accent)" />
      <circle cx="78" cy="42" r="3.2" fill="var(--border)" />
      <circle cx="96" cy="42" r="3.2" fill="var(--border)" />
    </svg>
  )],
  ['auth-abac', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="9" width="38" height="12" rx="6" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1" />
      <text x="29" y="17.5" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">DEPT=A</text>
      <rect x="10" y="24" width="38" height="12" rx="6" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1" />
      <text x="29" y="32.5" fontSize="6.5" fill="currentColor" fontWeight="700" textAnchor="middle">IP=OK</text>
      <rect x="10" y="39" width="38" height="10" rx="5" fill="var(--border)" fillOpacity="0.25" />
      <path d="M48 15 L70 28 M48 30 L70 28 M48 44 L70 28" stroke="var(--accent)" strokeWidth="1.2" />
      <path d="M76 14 L98 18 L98 33 C98 40 87 45 87 45 C87 45 76 40 76 33 Z" fill="var(--accent)" fillOpacity="0.24" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M83 29 L86 32 L92 25" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )],
  ['auth-freemium', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="10" width="44" height="36" rx="5" fill="var(--border)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="1.1" />
      <text x="32" y="23" fontSize="8" fill="var(--muted)" fontWeight="800" textAnchor="middle">FREE</text>
      <rect x="18" y="30" width="28" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="18" y="36" width="20" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.4" />
      <rect x="66" y="8" width="44" height="40" rx="5" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.5" />
      <text x="88" y="22" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">PRO ★</text>
      <rect x="74" y="29" width="28" height="3" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="74" y="35" width="28" height="3" rx="1.5" fill="var(--accent)" />
      <path d="M56 28 L64 28" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  )],
  ['auth-usage-based', (
    <svg viewBox="0 0 120 56" fill="none">
      <path d="M24 44 A36 36 0 0 1 96 44" stroke="var(--border)" strokeWidth="6" strokeLinecap="round" />
      <path d="M24 44 A36 36 0 0 1 82 16" stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" />
      <line x1="60" y1="44" x2="78" y2="22" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="60" cy="44" r="3.5" fill="var(--accent)" />
      <text x="60" y="37" fontSize="7.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">72% TOKENS</text>
    </svg>
  )],
  ['auth-tiered-pricing', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="8" y="13" width="30" height="35" rx="4" stroke="var(--border)" strokeWidth="1.1" fill="var(--border)" fillOpacity="0.15" />
      <rect x="44" y="6" width="32" height="44" rx="5" stroke="var(--accent)" strokeWidth="1.6" fill="var(--accent)" fillOpacity="0.18" />
      <rect x="50" y="10" width="20" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="50" y="20" width="20" height="3" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="50" y="27" width="16" height="3" rx="1.5" fill="var(--muted)" />
      <rect x="50" y="38" width="20" height="6" rx="3" fill="var(--accent)" />
      <rect x="82" y="13" width="30" height="35" rx="4" stroke="var(--border)" strokeWidth="1.1" fill="var(--border)" fillOpacity="0.15" />
    </svg>
  )],
  ['auth-passkey-cond', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="8" width="92" height="14" rx="3.5" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="20" y="13.5" width="42" height="3" rx="1" fill="currentColor" fillOpacity="0.6" />
      <rect x="14" y="25" width="92" height="24" rx="4" fill="var(--accent)" fillOpacity="0.14" stroke="var(--border)" strokeWidth="1" />
      <circle cx="25" cy="34" r="3.5" stroke="var(--accent)" strokeWidth="1.3" />
      <line x1="28.5" y1="34" x2="35" y2="34" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="40" y="32" width="52" height="4" rx="1.5" fill="var(--accent)" />
      <rect x="40" y="40" width="38" height="3" rx="1" fill="var(--muted)" fillOpacity="0.55" />
    </svg>
  )],
  ['auth-step-up', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="32" width="26" height="16" rx="3" fill="var(--border)" fillOpacity="0.35" />
      <rect x="44" y="22" width="26" height="26" rx="3" fill="var(--accent)" fillOpacity="0.3" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="78" y="10" width="32" height="38" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.4" />
      <rect x="88" y="24" width="12" height="10" rx="2" fill="var(--accent)" />
      <path d="M90 24 V20 A4 4 0 0 1 98 20 V24" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  )],
  ['auth-sso-saml', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="16" width="32" height="24" rx="3.5" stroke="currentColor" strokeWidth="1.2" />
      <text x="26" y="30.5" fontSize="7" fill="currentColor" fontWeight="800" textAnchor="middle">IdP</text>
      <path d="M42 24 H66 M62 20 L67 24 L62 28" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M66 32 H42 M46 28 L41 32 L46 36" stroke="var(--muted)" strokeWidth="1.3" strokeLinecap="round" />
      <rect x="68" y="10" width="42" height="36" rx="4" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.3" />
      <text x="89" y="30.5" fontSize="8" fill="var(--accent)" fontWeight="800" textAnchor="middle">SSO</text>
    </svg>
  )],
  ['auth-account-link', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="28" cy="28" r="12" fill="var(--border)" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="92" cy="28" r="12" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="46" y="22" width="28" height="12" rx="6" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.5" />
      <line x1="54" y1="28" x2="66" y2="28" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )],
  ['auth-recovery-codes', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="7" width="92" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="22" y="13" width="34" height="7" rx="2" fill="var(--accent)" fillOpacity="0.2" />
      <rect x="64" y="13" width="34" height="7" rx="2" fill="var(--accent)" fillOpacity="0.2" />
      <rect x="22" y="24" width="34" height="7" rx="2" fill="var(--border)" fillOpacity="0.35" />
      <rect x="64" y="24" width="34" height="7" rx="2" fill="var(--border)" fillOpacity="0.35" />
      <rect x="22" y="36" width="76" height="8" rx="4" fill="var(--accent)" />
    </svg>
  )],
  ['auth-device-code', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="12" width="44" height="32" rx="4" stroke="currentColor" strokeWidth="1.2" />
      <text x="32" y="31" fontSize="7.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">AB4-9K</text>
      <path d="M58 28 H74 M70 24 L75 28 L70 32" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="80" y="9" width="26" height="38" rx="4.5" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.3" />
      <path d="M88 28 L92 32 L99 24" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )],
  ['auth-session-timeout', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="8" width="92" height="40" rx="5" stroke="var(--accent)" strokeWidth="1.2" />
      <circle cx="34" cy="28" r="11" stroke="var(--border)" strokeWidth="2.5" />
      <path d="M34 17 A11 11 0 1 1 24 32" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="34" y1="28" x2="34" y2="22" stroke="currentColor" strokeWidth="1.5" />
      <line x1="34" y1="28" x2="39" y2="28" stroke="currentColor" strokeWidth="1.5" />
      <rect x="54" y="18" width="42" height="5" rx="2" fill="currentColor" fillOpacity="0.65" />
      <rect x="54" y="29" width="38" height="10" rx="5" fill="var(--accent)" />
    </svg>
  )],
  ['auth-device-mgmt', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="17" rx="3.5" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="18" y="13" width="12" height="8" rx="1.5" fill="var(--accent)" />
      <rect x="36" y="15" width="40" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <circle cx="98" cy="16.5" r="3" fill="var(--accent)" />
      <rect x="12" y="30" width="96" height="17" rx="3.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="20" y="34" width="8" height="10" rx="1.5" stroke="var(--muted)" strokeWidth="1.2" />
      <rect x="36" y="37" width="36" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="82" y="34" width="20" height="9" rx="4.5" stroke="var(--muted)" strokeWidth="1" />
    </svg>
  )],
  ['auth-pw-strength', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="11" width="92" height="15" rx="3.5" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="24" cy="18.5" r="2.2" fill="currentColor" />
      <circle cx="32" cy="18.5" r="2.2" fill="currentColor" />
      <circle cx="40" cy="18.5" r="2.2" fill="currentColor" />
      <circle cx="48" cy="18.5" r="2.2" fill="currentColor" />
      <circle cx="56" cy="18.5" r="2.2" fill="currentColor" />
      <rect x="14" y="32" width="20" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="38" y="32" width="20" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="62" y="32" width="20" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="86" y="32" width="20" height="5" rx="2.5" fill="var(--border)" fillOpacity="0.5" />
      <rect x="14" y="42" width="54" height="3.5" rx="1.5" fill="var(--accent)" fillOpacity="0.6" />
    </svg>
  )],
  ['auth-progressive-prof', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="14" width="28" height="28" rx="4" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2" />
      <rect x="15" y="25" width="18" height="5" rx="2" fill="var(--accent)" />
      <rect x="46" y="14" width="28" height="28" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="51" y="20" width="18" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="51" y="28" width="18" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="82" y="14" width="28" height="28" rx="4" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="2 2" />
      <rect x="87" y="19" width="18" height="3.5" rx="1" fill="var(--border)" />
      <rect x="87" y="26" width="18" height="3.5" rx="1" fill="var(--border)" />
      <rect x="87" y="33" width="18" height="3.5" rx="1" fill="var(--border)" />
    </svg>
  )],
  ['auth-email-otp', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="15" width="13" height="20" rx="3" stroke="var(--accent)" strokeWidth="1.4" fill="var(--accent)" fillOpacity="0.16" />
      <rect x="28" y="15" width="13" height="20" rx="3" stroke="var(--accent)" strokeWidth="1.4" fill="var(--accent)" fillOpacity="0.16" />
      <rect x="44" y="15" width="13" height="20" rx="3" stroke="var(--accent)" strokeWidth="1.4" fill="var(--accent)" fillOpacity="0.16" />
      <line x1="60" y1="25" x2="64" y2="25" stroke="var(--muted)" strokeWidth="1.5" />
      <rect x="67" y="15" width="13" height="20" rx="3" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="83" y="15" width="13" height="20" rx="3" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="99" y="15" width="13" height="20" rx="3" stroke="var(--border)" strokeWidth="1.2" />
      <text x="60" y="46" fontSize="6.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">RESEND 00:42</text>
    </svg>
  )],
  ['auth-oauth-consent', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="18" y="6" width="84" height="44" rx="4.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="26" y="12" width="8" height="8" rx="2" fill="var(--accent)" />
      <rect x="38" y="14" width="48" height="4" rx="1.5" fill="currentColor" fillOpacity="0.65" />
      <rect x="26" y="24" width="8" height="8" rx="2" stroke="var(--accent)" strokeWidth="1.2" />
      <rect x="38" y="26" width="40" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="26" y="37" width="32" height="8" rx="4" fill="var(--accent)" />
      <rect x="64" y="37" width="30" height="8" rx="4" stroke="var(--border)" strokeWidth="1" />
    </svg>
  )],
  ['auth-security-key', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="18" width="52" height="20" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.4" />
      <rect x="68" y="21" width="16" height="14" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="42" cy="28" r="5" fill="var(--accent)" />
      <path d="M92 20 A12 12 0 0 1 92 36 M98 16 A18 18 0 0 1 98 40" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )],
  ['auth-suspicious-alert', (
    <svg viewBox="0 0 120 56" fill="none">
      <path d="M36 10 L56 15 L56 30 C56 40 36 47 36 47 C36 47 16 40 16 30 L16 15 Z" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.4" />
      <text x="36" y="33" fontSize="13" fill="var(--accent)" fontWeight="800" textAnchor="middle">!</text>
      <rect x="66" y="14" width="42" height="12" rx="6" fill="var(--accent)" />
      <rect x="66" y="31" width="42" height="12" rx="6" stroke="var(--muted)" strokeWidth="1.2" />
    </svg>
  )],
  ['auth-guest-upgrade', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="28" cy="24" r="7" stroke="var(--muted)" strokeWidth="1.3" strokeDasharray="2 2" />
      <path d="M16 42 C16 35 40 35 40 42" stroke="var(--muted)" strokeWidth="1.3" strokeDasharray="2 2" />
      <path d="M48 28 H70 M65 23 L71 28 L65 33" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="92" cy="24" r="7" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M80 42 C80 35 104 35 104 42" stroke="var(--accent)" strokeWidth="1.6" />
    </svg>
  )],
  ['auth-audit-log', (
    <svg viewBox="0 0 120 56" fill="none">
      <line x1="22" y1="10" x2="22" y2="46" stroke="var(--border)" strokeWidth="1.4" />
      <circle cx="22" cy="14" r="3.2" fill="var(--accent)" />
      <rect x="32" y="10" width="74" height="8" rx="2" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="0.9" />
      <circle cx="22" cy="28" r="3.2" fill="var(--muted)" />
      <rect x="32" y="24" width="74" height="8" rx="2" fill="var(--border)" fillOpacity="0.28" />
      <circle cx="22" cy="42" r="3.2" fill="var(--muted)" />
      <rect x="32" y="38" width="74" height="8" rx="2" fill="var(--border)" fillOpacity="0.28" />
    </svg>
  )],
  ['auth-rebac', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="22" cy="28" r="8" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="50" y="10" width="24" height="14" rx="3" stroke="currentColor" strokeWidth="1.1" />
      <rect x="50" y="32" width="24" height="14" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="90" y="20" width="20" height="16" rx="3" fill="var(--accent)" />
      <line x1="30" y1="25" x2="50" y2="17" stroke="var(--muted)" strokeWidth="1.2" />
      <line x1="30" y1="31" x2="50" y2="39" stroke="var(--accent)" strokeWidth="1.4" />
      <line x1="74" y1="39" x2="90" y2="29" stroke="var(--accent)" strokeWidth="1.4" />
    </svg>
  )],
  ['auth-pbac', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="9" width="96" height="38" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="15" width="26" height="10" rx="2.5" fill="var(--accent)" />
      <text x="31" y="22.5" fontSize="6" fill="var(--bg)" fontWeight="800" textAnchor="middle">ALLOW</text>
      <rect x="50" y="18" width="50" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <rect x="18" y="31" width="26" height="10" rx="2.5" fill="var(--muted)" fillOpacity="0.45" />
      <text x="31" y="38.5" fontSize="6" fill="currentColor" fontWeight="800" textAnchor="middle">DENY</text>
      <rect x="50" y="34" width="42" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
    </svg>
  )],
  ['auth-role-matrix', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="7" width="100" height="42" rx="3.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="46" y="14" width="10" height="10" rx="2" fill="var(--accent)" />
      <rect x="64" y="14" width="10" height="10" rx="2" fill="var(--accent)" />
      <rect x="82" y="14" width="10" height="10" rx="2" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="46" y="31" width="10" height="10" rx="2" fill="var(--accent)" />
      <rect x="64" y="31" width="10" height="10" rx="2" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="82" y="31" width="10" height="10" rx="2" stroke="var(--border)" strokeWidth="1.2" />
      <rect x="16" y="17" width="22" height="4" rx="1.5" fill="currentColor" fillOpacity="0.6" />
      <rect x="16" y="34" width="22" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
    </svg>
  )],
  ['auth-least-priv', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="12" width="96" height="32" rx="5" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1.2" />
      <rect x="20" y="21" width="30" height="14" rx="7" fill="var(--accent)" />
      <text x="35" y="30.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">1h JIT</text>
      <rect x="58" y="21" width="42" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.65" />
      <rect x="58" y="29" width="30" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.55" />
    </svg>
  )],
  ['auth-scoped-apikey', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="10" width="96" height="16" rx="3.5" fill="var(--border)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="19" y="20.5" fontSize="7" fill="var(--accent)" fontWeight="800">sk_live_••••9a2f</text>
      <rect x="86" y="13" width="18" height="10" rx="2.5" fill="var(--accent)" />
      <rect x="12" y="32" width="28" height="12" rx="6" fill="var(--accent)" fillOpacity="0.22" />
      <rect x="44" y="32" width="30" height="12" rx="6" fill="var(--border)" fillOpacity="0.35" />
      <rect x="78" y="32" width="30" height="12" rx="6" stroke="var(--muted)" strokeWidth="1" />
    </svg>
  )],
  ['auth-invite-flow', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="40" rx="4.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="14" width="54" height="12" rx="3" stroke="var(--accent)" strokeWidth="1.1" />
      <rect x="76" y="14" width="26" height="12" rx="3" fill="var(--accent)" />
      <circle cx="24" cy="37" r="4" fill="var(--accent)" fillOpacity="0.4" />
      <rect x="33" y="35" width="34" height="4" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="76" y="33" width="26" height="8" rx="4" fill="var(--border)" fillOpacity="0.4" />
    </svg>
  )],
  ['auth-org-switcher', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="16" y="7" width="88" height="15" rx="3.5" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="22" y="11" width="7" height="7" rx="2" fill="var(--accent)" />
      <rect x="33" y="13" width="42" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.75" />
      <rect x="16" y="25" width="88" height="24" rx="3.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="22" y="30" width="7" height="6" rx="1.5" fill="var(--muted)" />
      <rect x="33" y="31.5" width="38" height="3" rx="1" fill="var(--muted)" />
      <rect x="22" y="39" width="7" height="6" rx="1.5" fill="var(--border)" />
      <rect x="33" y="40.5" width="44" height="3" rx="1" fill="var(--muted)" fillOpacity="0.6" />
    </svg>
  )],
  ['auth-impersonation', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="7" width="100" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="10" y="7" width="100" height="13" rx="4" fill="var(--accent)" />
      <text x="20" y="16" fontSize="6.5" fill="var(--bg)" fontWeight="800">VIEWING AS USER</text>
      <rect x="86" y="10" width="20" height="7" rx="3.5" fill="var(--bg)" />
      <rect x="18" y="26" width="84" height="16" rx="2.5" fill="var(--border)" fillOpacity="0.22" />
    </svg>
  )],
  ['auth-seat-pricing', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="8" width="96" height="40" rx="4.5" stroke="var(--border)" strokeWidth="1.1" />
      <text x="22" y="21" fontSize="8" fill="currentColor" fontWeight="800">12 SEATS</text>
      <text x="98" y="21" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="end">$228</text>
      <line x1="22" y1="36" x2="98" y2="36" stroke="var(--border)" strokeWidth="3" strokeLinecap="round" />
      <line x1="22" y1="36" x2="68" y2="36" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />
      <circle cx="68" cy="36" r="4.5" fill="var(--accent)" />
    </svg>
  )],
  ['auth-hybrid-credits', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="14" width="44" height="28" rx="4" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="32" y="31" fontSize="8" fill="var(--accent)" fontWeight="800" textAnchor="middle">BASE</text>
      <text x="60" y="32" fontSize="11" fill="currentColor" fontWeight="800" textAnchor="middle">+</text>
      <rect x="66" y="14" width="44" height="28" rx="4" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="78" cy="28" r="5" fill="var(--accent)" />
      <rect x="87" y="25.5" width="16" height="5" rx="2" fill="var(--muted)" fillOpacity="0.6" />
    </svg>
  )],
  ['auth-billing-toggle', (
    <svg viewBox="0 0 120 56" fill="none">
      <text x="20" y="31" fontSize="7.5" fill="var(--muted)" fontWeight="700">MO</text>
      <rect x="38" y="19" width="38" height="18" rx="9" fill="var(--accent)" />
      <circle cx="66" cy="28" r="6.5" fill="var(--bg)" />
      <text x="84" y="31" fontSize="7.5" fill="currentColor" fontWeight="800">YR</text>
      <rect x="78" y="8" width="30" height="10" rx="5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="0.9" />
      <text x="93" y="15" fontSize="6" fill="var(--accent)" fontWeight="800" textAnchor="middle">-20%</text>
    </svg>
  )],
  ['auth-decoy-anchor', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="16" width="28" height="32" rx="3.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="44" y="10" width="32" height="38" rx="4.5" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.6" />
      <rect x="48" y="4" width="24" height="9" rx="4.5" fill="var(--accent)" />
      <text x="60" y="10.5" fontSize="5.5" fill="var(--bg)" fontWeight="800" textAnchor="middle">BEST</text>
      <rect x="80" y="16" width="28" height="32" rx="3.5" stroke="var(--border)" strokeWidth="1" />
    </svg>
  )],
  ['auth-feature-matrix', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="7" width="100" height="42" rx="3.5" stroke="var(--border)" strokeWidth="1" />
      <rect x="10" y="7" width="100" height="11" rx="3" fill="var(--border)" fillOpacity="0.32" />
      <line x1="10" y1="28" x2="110" y2="28" stroke="var(--border)" strokeWidth="0.8" />
      <line x1="10" y1="39" x2="110" y2="39" stroke="var(--border)" strokeWidth="0.8" />
      <path d="M62 23 L65 25 L69 20 M88 23 L91 25 L95 20 M88 34 L91 36 L95 31" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="62" y1="34" x2="68" y2="34" stroke="var(--muted)" strokeWidth="1.4" />
    </svg>
  )],
  ['auth-soft-paywall', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="7" width="96" height="42" rx="4" fill="var(--border)" fillOpacity="0.18" stroke="var(--border)" strokeWidth="1" />
      <rect x="26" y="13" width="68" height="30" rx="5" fill="var(--bg)" stroke="var(--accent)" strokeWidth="1.4" />
      <rect x="55" y="19" width="10" height="8" rx="2" fill="var(--accent)" />
      <path d="M57 19 V16 A3 3 0 0 1 63 16 V19" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="40" y="31" width="40" height="7" rx="3.5" fill="var(--accent)" />
    </svg>
  )],
  ['auth-reverse-trial', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="13" width="100" height="30" rx="5" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="20" y="26" fontSize="7.5" fill="var(--accent)" fontWeight="800">PRO TRIAL · D-4</text>
      <rect x="20" y="32" width="54" height="5" rx="2.5" fill="var(--border)" fillOpacity="0.45" />
      <rect x="20" y="32" width="38" height="5" rx="2.5" fill="var(--accent)" />
      <rect x="80" y="21" width="24" height="14" rx="7" fill="var(--accent)" />
    </svg>
  )],
  ['auth-checkout-stepper', (
    <svg viewBox="0 0 120 56" fill="none">
      <line x1="24" y1="16" x2="96" y2="16" stroke="var(--border)" strokeWidth="1.6" />
      <line x1="24" y1="16" x2="60" y2="16" stroke="var(--accent)" strokeWidth="2" />
      <circle cx="24" cy="16" r="5" fill="var(--accent)" />
      <circle cx="60" cy="16" r="5" fill="var(--accent)" fillOpacity="0.25" stroke="var(--accent)" strokeWidth="1.6" />
      <circle cx="96" cy="16" r="5" fill="var(--bg)" stroke="var(--border)" strokeWidth="1.4" />
      <rect x="14" y="28" width="56" height="20" rx="3.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="74" y="28" width="32" height="20" rx="3.5" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1" />
    </svg>
  )],
  ['auth-express-pay', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="9" width="43" height="16" rx="4" fill="currentColor" fillOpacity="0.85" />
      <text x="35.5" y="19.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">PAY</text>
      <rect x="63" y="9" width="43" height="16" rx="4" fill="var(--accent)" />
      <text x="84.5" y="19.5" fontSize="7" fill="var(--bg)" fontWeight="800" textAnchor="middle">LINK</text>
      <line x1="14" y1="33" x2="48" y2="33" stroke="var(--border)" strokeWidth="1" />
      <text x="60" y="35.5" fontSize="6.5" fill="var(--muted)" textAnchor="middle">OR</text>
      <line x="72" y1="33" x2="106" y2="33" stroke="var(--border)" strokeWidth="1" />
      <rect x="14" y="40" width="92" height="9" rx="2.5" stroke="var(--border)" strokeWidth="1" />
    </svg>
  )],
  ['auth-tax-breakdown', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="18" y="6" width="84" height="44" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="26" y="13" width="36" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="78" y="13" width="16" height="3.5" rx="1" fill="currentColor" fillOpacity="0.6" />
      <rect x="26" y="21" width="28" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="80" y="21" width="14" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.6" />
      <line x1="24" y1="30" x2="96" y2="30" stroke="var(--border)" strokeWidth="1" />
      <text x="26" y="41" fontSize="7.5" fill="currentColor" fontWeight="800">TOTAL</text>
      <text x="94" y="41" fontSize="8.5" fill="var(--accent)" fontWeight="800" textAnchor="end">$110</text>
    </svg>
  )],
  ['auth-proration', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="10" width="96" height="12" rx="6" fill="var(--border)" fillOpacity="0.3" />
      <rect x="12" y="10" width="44" height="12" rx="6" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="56" y="10" width="52" height="12" rx="6" fill="var(--accent)" />
      <line x1="56" y1="7" x2="56" y2="26" stroke="currentColor" strokeWidth="1.5" />
      <rect x="12" y="30" width="42" height="16" rx="3" stroke="var(--border)" strokeWidth="1" />
      <text x="33" y="40.5" fontSize="7" fill="var(--muted)" fontWeight="700" textAnchor="middle">-$14 CR</text>
      <rect x="60" y="30" width="48" height="16" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="84" y="40.5" fontSize="7.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">DUE $26</text>
    </svg>
  )],
  ['auth-dunning-banner', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="10" y="12" width="100" height="32" rx="5" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.3" />
      <rect x="18" y="20" width="22" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
      <line x1="18" y1="25" x2="40" y2="25" stroke="currentColor" strokeWidth="1.2" />
      <rect x="46" y="21" width="32" height="4" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="46" y="29" width="24" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.6" />
      <rect x="83" y="21" width="21" height="14" rx="7" fill="var(--accent)" />
    </svg>
  )],
  ['auth-graceful-downgrade', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="12" width="36" height="32" rx="4" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.2" />
      <text x="30" y="30.5" fontSize="8" fill="var(--accent)" fontWeight="800" textAnchor="middle">PRO</text>
      <path d="M52 28 H68 M63 23 L69 28 L63 33" stroke="var(--muted)" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="72" y="16" width="36" height="24" rx="4" stroke="currentColor" strokeWidth="1.2" />
      <text x="90" y="30.5" fontSize="7.5" fill="currentColor" fontWeight="700" textAnchor="middle">FREE ✓</text>
    </svg>
  )],
  ['auth-pause-sub', (
    <svg viewBox="0 0 120 56" fill="none">
      <circle cx="38" cy="28" r="15" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="1.5" />
      <rect x="33" y="21" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
      <rect x="40" y="21" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
      <rect x="62" y="15" width="44" height="10" rx="5" fill="var(--accent)" />
      <rect x="62" y="30" width="44" height="10" rx="5" stroke="var(--border)" strokeWidth="1.2" />
    </svg>
  )],
  ['auth-click-to-cancel', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="14" y="8" width="92" height="40" rx="4.5" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="22" y="15" width="44" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.65" />
      <rect x="22" y="23" width="68" height="3.5" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
      <rect x="22" y="33" width="38" height="10" rx="5" stroke="var(--accent)" strokeWidth="1.3" />
      <text x="41" y="40" fontSize="6.5" fill="var(--accent)" fontWeight="800" textAnchor="middle">CANCEL</text>
      <rect x="66" y="33" width="32" height="10" rx="5" fill="var(--border)" fillOpacity="0.35" />
    </svg>
  )],
  ['auth-invoice-portal', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="7" width="96" height="42" rx="4" stroke="var(--border)" strokeWidth="1.1" />
      <rect x="18" y="13" width="36" height="4" rx="1.5" fill="currentColor" fillOpacity="0.7" />
      <rect x="82" y="12" width="20" height="7" rx="3.5" fill="var(--accent)" fillOpacity="0.24" />
      <line x1="18" y1="24" x2="102" y2="24" stroke="var(--border)" strokeWidth="0.9" />
      <rect x="18" y="29" width="44" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.55" />
      <rect x="84" y="28" width="18" height="6" rx="2" stroke="var(--accent)" strokeWidth="1" />
      <rect x="18" y="38" width="40" height="3.5" rx="1" fill="var(--muted)" fillOpacity="0.45" />
      <rect x="84" y="37" width="18" height="6" rx="2" stroke="var(--accent)" strokeWidth="1" />
    </svg>
  )],
  ['auth-spend-cap', (
    <svg viewBox="0 0 120 56" fill="none">
      <rect x="12" y="16" width="96" height="12" rx="6" fill="var(--border)" fillOpacity="0.32" />
      <rect x="12" y="16" width="76" height="12" rx="6" fill="var(--accent)" />
      <line x1="94" y1="10" x2="94" y2="34" stroke="currentColor" strokeWidth="2" strokeDasharray="2 1" />
      <text x="94" y="45" fontSize="6.5" fill="currentColor" fontWeight="800" textAnchor="middle">CAP $200</text>
      <text x="16" y="45" fontSize="6.5" fill="var(--accent)" fontWeight="700">80% ALERT</text>
    </svg>
  )],
]);

export default function AuthPricingPreviews({ previewId }: PackPreviewProps) {
  return (
    <div className="dlx-preview" aria-hidden="true">
      {previews.get(previewId) ?? previews.get('auth-tiered-pricing')}
    </div>
  );
}
