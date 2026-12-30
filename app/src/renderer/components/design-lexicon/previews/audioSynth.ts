/**
 * 디자인·전문 용어 도우미 (Design Lexicon) — 절차적 Web Audio & 햅틱 엔진.
 *
 * 안전 규칙:
 * - 모듈 로드 시 AudioContext를 절대 생성하지 않는다 (지연 생성 전용).
 * - 사용자 클릭 핸들러에서만 playLexiconAudioPreset()을 호출한다.
 * - 모든 합성음은 <= 350ms, 피크 게인 <= 0.16, 최소 10ms 페이드인/아웃을 준수한다.
 * - prefers-reduced-motion: reduce 환경에서는 햅틱을 실행하지 않으며 펄스 총합 <= 60ms로 제한한다.
 */

type AudioContextCtor = typeof AudioContext;

interface WindowWithWebkitAudio extends Window {
  readonly webkitAudioContext?: AudioContextCtor;
}

const MAX_GAIN = 0.15;
const FADE_SEC = 0.01;
const MAX_TOTAL_SEC = 0.34;
const MAX_HAPTIC_PULSE_MS = 60;
export const AUDIO_SYNTH_IDLE_CLOSE_MS = 60_000;

let ctx: AudioContext | null = null;
let idleCloseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
const activeNodes = new Set<OscillatorNode>();
const activeGains = new Set<GainNode>();

function clearIdleCloseTimer(): void {
  if (idleCloseTimer !== null) {
    globalThis.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

function closeAudioContextIfIdle(): void {
  clearIdleCloseTimer();
  stopActiveOscillators();
  if (!ctx) return;
  const target = ctx;
  ctx = null;
  try {
    if (typeof target.close === 'function' && target.state !== 'closed') {
      void target.close().catch(() => {
        // close 실패 무시
      });
    }
  } catch {
    // ignore
  }
}

function scheduleIdleClose(): void {
  clearIdleCloseTimer();
  idleCloseTimer = globalThis.setTimeout(() => {
    idleCloseTimer = null;
    closeAudioContextIfIdle();
  }, AUDIO_SYNTH_IDLE_CLOSE_MS);
}

function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx && ctx.state !== 'closed') return ctx;
  ctx = null;
  const Ctor = window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
    return ctx;
  } catch {
    return null;
  }
}

function stopActiveOscillators(): void {
  for (const osc of activeNodes) {
    try {
      osc.onended = null;
      osc.stop();
      osc.disconnect();
    } catch {
      // 이미 정지된 오실레이터 무시
    }
  }
  activeNodes.clear();

  for (const gain of activeGains) {
    try {
      gain.disconnect();
    } catch {
      // 연결 해제 실패 무시
    }
  }
  activeGains.clear();
}

interface ToneSpec {
  readonly type: OscillatorType;
  readonly startFreq: number;
  readonly endFreq?: number;
  readonly midFreq?: number;
  readonly offsetSec?: number;
  readonly durationSec: number;
  readonly peakGain: number;
  readonly duckMidGain?: number;
}

function scheduleTone(audioCtx: AudioContext, baseTime: number, spec: ToneSpec): void {
  const offset = Math.max(0, spec.offsetSec ?? 0);
  const clampedDur = Math.min(Math.max(spec.durationSec, FADE_SEC * 2.5), MAX_TOTAL_SEC - offset);
  if (clampedDur <= FADE_SEC * 2) return;

  const start = baseTime + offset;
  const end = start + clampedDur;
  const peak = Math.min(Math.max(spec.peakGain, 0.01), MAX_GAIN);

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();

  osc.type = spec.type;
  osc.frequency.setValueAtTime(spec.startFreq, start);
  if (spec.midFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, spec.midFreq),
      start + clampedDur * 0.45,
    );
  }
  if (spec.endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, spec.endFreq), end);
  }

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(peak, start + FADE_SEC);

  if (spec.duckMidGain !== undefined) {
    const dip = Math.min(Math.max(spec.duckMidGain, 0.005), peak);
    gain.gain.linearRampToValueAtTime(dip, start + clampedDur * 0.42);
    gain.gain.linearRampToValueAtTime(peak * 0.85, start + clampedDur * 0.78);
  }

  gain.gain.setValueAtTime(
    spec.duckMidGain !== undefined ? peak * 0.85 : peak,
    Math.max(start + FADE_SEC, end - FADE_SEC),
  );
  gain.gain.linearRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(audioCtx.destination);

  activeNodes.add(osc);
  activeGains.add(gain);

  osc.onended = () => {
    activeNodes.delete(osc);
    activeGains.delete(gain);
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      // ignore cleanup errors
    }
  };

  osc.start(start);
  osc.stop(end + 0.005);
}

function getPresetTones(presetId: string): readonly ToneSpec[] {
  switch (presetId) {
    case 'hitstop-impact':
    case 'aud-hitstop':
      return [
        { type: 'square', startFreq: 190, endFreq: 56, offsetSec: 0, durationSec: 0.065, peakGain: 0.13 },
        { type: 'triangle', startFreq: 340, endFreq: 90, offsetSec: 0.11, durationSec: 0.12, peakGain: 0.14 },
      ];
    case 'screen-shake-rumble':
    case 'aud-screen-shake':
      return [
        { type: 'sawtooth', startFreq: 96, midFreq: 68, endFreq: 42, offsetSec: 0, durationSec: 0.28, peakGain: 0.11 },
        { type: 'triangle', startFreq: 120, endFreq: 52, offsetSec: 0.03, durationSec: 0.22, peakGain: 0.05 },
      ];
    case 'squash-bounce':
    case 'aud-squash-stretch':
      return [
        { type: 'sine', startFreq: 210, midFreq: 540, endFreq: 310, offsetSec: 0, durationSec: 0.24, peakGain: 0.14 },
      ];
    case 'haptic-light-tap':
    case 'aud-haptic-light':
      return [
        { type: 'sine', startFreq: 760, endFreq: 420, offsetSec: 0, durationSec: 0.055, peakGain: 0.12 },
      ];
    case 'haptic-heavy-impact':
    case 'aud-haptic-heavy':
      return [
        { type: 'sine', startFreq: 135, endFreq: 46, offsetSec: 0, durationSec: 0.19, peakGain: 0.15 },
      ];
    case 'haptic-error-buzz':
    case 'aud-haptic-error':
      return [
        { type: 'sawtooth', startFreq: 200, endFreq: 175, offsetSec: 0, durationSec: 0.055, peakGain: 0.11 },
        { type: 'sawtooth', startFreq: 185, endFreq: 165, offsetSec: 0.085, durationSec: 0.055, peakGain: 0.11 },
        { type: 'sawtooth', startFreq: 170, endFreq: 145, offsetSec: 0.17, durationSec: 0.065, peakGain: 0.12 },
      ];
    case 'ui-click-sfx':
    case 'aud-click-sfx':
      return [
        { type: 'sine', startFreq: 920, endFreq: 1380, offsetSec: 0, durationSec: 0.065, peakGain: 0.11 },
      ];
    case 'audio-ducking-sweep':
    case 'aud-ducking':
      return [
        {
          type: 'triangle',
          startFreq: 261.6,
          endFreq: 261.6,
          offsetSec: 0,
          durationSec: 0.32,
          peakGain: 0.11,
          duckMidGain: 0.02,
        },
        {
          type: 'sine',
          startFreq: 660,
          endFreq: 880,
          offsetSec: 0.09,
          durationSec: 0.12,
          peakGain: 0.05,
        },
      ];
    case 'bgm-mood-chord':
    case 'aud-bgm-mood':
      return [
        { type: 'triangle', startFreq: 523.25, offsetSec: 0, durationSec: 0.22, peakGain: 0.05 },
        { type: 'triangle', startFreq: 659.25, offsetSec: 0.055, durationSec: 0.22, peakGain: 0.05 },
        { type: 'sine', startFreq: 783.99, offsetSec: 0.11, durationSec: 0.21, peakGain: 0.05 },
      ];
    default:
      return [
        { type: 'sine', startFreq: 540, endFreq: 660, offsetSec: 0, durationSec: 0.11, peakGain: 0.11 },
      ];
  }
}

/**
 * 사용자 클릭 핸들러 전용 짧은 절차적 효과음 재생 (<= 350ms, 게인 <= 0.16).
 */
export function playLexiconAudioPreset(presetId: string): boolean {
  clearIdleCloseTimer();
  const audioCtx = ensureAudioContext();
  if (!audioCtx) return false;

  try {
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {
        // 사용자 제스처 외부 등 재개 거부 시 무해하게 무시
      });
    }
    stopActiveOscillators();

    const baseTime = audioCtx.currentTime + 0.005;
    const tones = getPresetTones(presetId);
    for (const tone of tones) {
      scheduleTone(audioCtx, baseTime, tone);
    }
    scheduleIdleClose();
    return true;
  } catch {
    return false;
  }
}

/**
 * 실행 중인 모든 합성음을 즉시 정지하고 AudioContext를 일시중지하며 유휴 60초 후 close() 정리한다.
 */
export function stopAllLexiconAudio(): void {
  stopActiveOscillators();
  if (!ctx) {
    clearIdleCloseTimer();
    return;
  }
  try {
    if (ctx.state === 'running') {
      void ctx.suspend().catch(() => {
        // suspend 실패 무시
      });
    }
  } catch {
    // ignore
  }
  scheduleIdleClose();
}

/**
 * 안전한 짧은 햅틱 진동 트리거 (prefers-reduced-motion 존중, 펄스 총합 <= 60ms).
 */
export function triggerLexiconHaptic(pattern: readonly number[]): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
    if (typeof navigator.vibrate !== 'function') return false;

    const clamped: number[] = [];
    let pulseBudget = MAX_HAPTIC_PULSE_MS;

    for (let i = 0; i < pattern.length; i += 1) {
      const raw = pattern[i];
      if (raw === undefined || !Number.isFinite(raw) || raw < 0) continue;
      const ms = Math.round(raw);
      const isPulse = i % 2 === 0;
      if (isPulse) {
        const allowed = Math.min(ms, pulseBudget);
        if (allowed <= 0) break;
        clamped.push(allowed);
        pulseBudget -= allowed;
      } else {
        if (pulseBudget <= 0) break;
        clamped.push(Math.min(ms, 40));
      }
    }

    if (clamped.length === 0) return false;
    return navigator.vibrate(clamped);
  } catch {
    return false;
  }
}
