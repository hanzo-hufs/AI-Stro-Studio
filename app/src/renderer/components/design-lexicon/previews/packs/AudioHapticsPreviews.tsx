/**
 * 디자인·전문 용어 도우미 — `audio-haptics` (타격감·사운드·햅틱 9종) SVG 파형 + 안전한 수동 미리듣기.
 *
 * 안전 규칙:
 * - audioMuted === true 기본값일 때는 버튼 disabled 및 음소거 배지만 표시(자동 재생 0건).
 * - audioMuted === false 일 때만 사용자 클릭 핸들러로 짧은 절차적 Web Audio 재생.
 * - 언마운트 또는 음소거 전환 시 stopAllLexiconAudio()로 즉시 정지.
 * - DEC-33 준수: 인라인 스타일 속성 0건.
 */
import { useEffect, type MouseEvent } from 'react';
import {
  playLexiconAudioPreset,
  stopAllLexiconAudio,
  triggerLexiconHaptic,
} from '../audioSynth';

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

const HAPTIC_PATTERNS: Readonly<Record<string, readonly number[]>> = {
  'aud-haptic-light': [12],
  'aud-haptic-heavy': [48],
  'aud-haptic-error': [16, 22, 16, 22, 16],
};

function renderAudioSvg(previewId: string) {
  switch (previewId) {
    case 'aud-hitstop':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <polyline points="8,30 26,30 34,12 42,44 50,28 74,28 82,14 90,42 98,28 112,28" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="50" y="10" width="24" height="36" rx="3" fill="var(--accent)" fillOpacity="0.14" stroke="var(--accent)" strokeWidth="1" strokeDasharray="3 2" />
          <line x1="59" y1="21" x2="59" y2="35" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="65" y1="21" x2="65" y2="35" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );

    case 'aud-screen-shake':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <rect x="26" y="13" width="60" height="30" rx="4" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="3 2" />
          <rect x="33" y="10" width="60" height="30" rx="4" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="1.6" />
          <path d="M12 22 L18 28 L12 34" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M108 22 L102 28 L108 34" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'aud-squash-stretch':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <line x1="12" y1="48" x2="108" y2="48" stroke="var(--border)" strokeWidth="1.2" />
          <ellipse cx="28" cy="22" rx="7" ry="13" fill="var(--muted)" fillOpacity="0.4" stroke="currentColor" strokeWidth="1.1" />
          <ellipse cx="60" cy="42" rx="16" ry="6" fill="var(--accent)" fillOpacity="0.35" stroke="var(--accent)" strokeWidth="1.6" />
          <ellipse cx="92" cy="20" rx="8" ry="12" fill="var(--accent)" fillOpacity="0.7" />
          <path d="M36 30 Q48 42 54 38 M68 38 Q78 30 85 24" stroke="var(--muted)" strokeWidth="1.1" strokeDasharray="2 2" />
        </svg>
      );

    case 'aud-haptic-light':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <line x1="10" y1="28" x2="110" y2="28" stroke="var(--border)" strokeWidth="1" />
          <circle cx="60" cy="28" r="6" fill="var(--accent)" />
          <circle cx="60" cy="28" r="13" stroke="var(--accent)" strokeWidth="1.4" strokeOpacity="0.55" />
          <circle cx="60" cy="28" r="20" stroke="var(--accent)" strokeWidth="1" strokeOpacity="0.25" />
          <text x="60" y="52" fontSize="7" fill="var(--muted)" fontWeight="700" textAnchor="middle">12ms</text>
        </svg>
      );

    case 'aud-haptic-heavy':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <line x1="10" y1="28" x2="110" y2="28" stroke="var(--border)" strokeWidth="1" />
          <rect x="28" y="10" width="64" height="36" rx="18" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="2.4" />
          <path d="M16 18 Q10 28 16 38 M104 18 Q110 28 104 38" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
          <text x="60" y="31" fontSize="9.5" fill="currentColor" fontWeight="800" textAnchor="middle">50ms</text>
        </svg>
      );

    case 'aud-haptic-error':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <line x1="8" y1="36" x2="112" y2="36" stroke="var(--border)" strokeWidth="1" />
          <rect x="16" y="14" width="22" height="22" rx="4" fill="var(--accent)" fillOpacity="0.85" />
          <rect x="49" y="14" width="22" height="22" rx="4" fill="var(--accent)" fillOpacity="0.65" />
          <rect x="82" y="14" width="22" height="22" rx="4" fill="var(--accent)" fillOpacity="0.45" />
          <text x="60" y="49" fontSize="7.5" fill="var(--muted)" fontWeight="700" textAnchor="middle">3x BUZZ</text>
        </svg>
      );

    case 'aud-click-sfx':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <rect x="18" y="18" width="44" height="20" rx="6" fill="var(--accent)" fillOpacity="0.22" stroke="var(--accent)" strokeWidth="1.5" />
          <text x="40" y="31" fontSize="8.5" fill="currentColor" fontWeight="800" textAnchor="middle">CLICK</text>
          <path d="M72 20 Q80 28 72 36" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M80 14 Q92 28 80 42" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" strokeOpacity="0.65" />
          <path d="M88 10 Q103 28 88 46" stroke="var(--accent)" strokeWidth="1.1" strokeLinecap="round" strokeOpacity="0.35" />
        </svg>
      );

    case 'aud-ducking':
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          <path d="M10 18 L34 18 L44 38 L76 38 L86 18 L110 18 L110 48 L10 48 Z" fill="var(--muted)" fillOpacity="0.22" stroke="var(--muted)" strokeWidth="1.3" />
          <path d="M46 28 Q53 10 60 28 T74 28" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
          <text x="60" y="14" fontSize="7" fill="var(--accent)" fontWeight="800" textAnchor="middle">VOICE</text>
        </svg>
      );

    case 'aud-bgm-mood':
    default:
      return (
        <svg viewBox="0 0 120 56" fill="none" aria-hidden="true">
          {[14, 24, 34, 44, 54, 64, 74, 84, 94, 104].map((x, idx) => {
            const heights = [14, 26, 20, 34, 28, 18, 30, 22, 16, 24];
            const h = heights[idx] ?? 20;
            return (
              <rect
                key={x}
                x={x - 3}
                y={28 - h / 2}
                width="6"
                height={h}
                rx="2"
                fill={idx % 2 === 0 ? 'var(--accent)' : 'var(--muted)'}
                fillOpacity={idx % 2 === 0 ? '0.8' : '0.45'}
              />
            );
          })}
        </svg>
      );
  }
}

export default function AudioHapticsPreviews({
  previewId,
  audioPresetId,
  audioMuted = true,
}: PackPreviewProps) {
  useEffect(() => {
    return () => {
      stopAllLexiconAudio();
    };
  }, []);

  useEffect(() => {
    if (audioMuted) {
      stopAllLexiconAudio();
    }
  }, [audioMuted]);

  const handlePlay = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (audioMuted) return;
    playLexiconAudioPreset(audioPresetId ?? previewId);
    const hapticPattern = HAPTIC_PATTERNS[previewId];
    if (hapticPattern) {
      triggerLexiconHaptic(hapticPattern);
    }
  };

  return (
    <div className="dlx-preview">
      {renderAudioSvg(previewId)}
      <button
        type="button"
        className="dlx-card-play-btn"
        disabled={audioMuted}
        aria-label={audioMuted ? '음소거됨' : '효과음 미리듣기'}
        title={audioMuted ? '상단 음소거를 해제하면 미리들을 수 있습니다' : '효과음 미리듣기'}
        onClick={handlePlay}
      >
        {audioMuted ? '🔇' : '▶'}
      </button>
    </div>
  );
}
