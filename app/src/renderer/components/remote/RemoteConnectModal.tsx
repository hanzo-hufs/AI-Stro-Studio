/**
 * AI-Stro Beta 2.0.0 랩탑 `[원격 접속 모드]` 페어링 모달 (`DEC-33` 인라인 스타일 0건)
 * 근거: docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md §4.2 · §5.1
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { base64ToBytes } from '../../remote/crypto-web';
import { readTailscaleUrl, type StorageLike } from '../../remote/bootstrap-mode';
import { isAllowedRemoteUrl, isPrivateOrLoopbackHost, isTailscaleCgnatIpv4 } from '../../remote/endpoint-resolver';
import { cancelActivePairing } from '../../remote/remote-session';

export type RemotePairingInputMode = 'qr' | 'manual';

export interface ParsedPairingQrPayload {
  readonly v: 1 | 2;
  readonly hostId?: string;
  readonly pairSessionId: string;
  readonly pairCode: string;
  readonly pairSecret: string;
  readonly usbUrl?: string;
  readonly gistId?: string;
  readonly gistEncKey?: string;
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string;
  readonly namedTunnelUrl?: string;
  readonly quickTunnelUrl?: string;
}

export interface RemotePairingSubmitPayload {
  readonly mode: RemotePairingInputMode;
  readonly deviceName: string;
  readonly totpCode: string;
  readonly qrPayload?: ParsedPairingQrPayload;
  readonly hostUrl?: string;
  readonly pairCode?: string;
}

export interface RemoteConnectModalProps {
  readonly initialMode?: RemotePairingInputMode;
  readonly initialDeviceName?: string;
  readonly initialHostUrl?: string;
  readonly submitting?: boolean;
  readonly errorMessage?: string | null;
  /** Android 모바일 앱 등 로컬 메인 PC 모드가 없는 환경에서 "로컬 메인 PC 모드로 돌아가기" 버튼을 숨긴다. */
  readonly hideLocalModeButton?: boolean;
  /** 직전에 연결한 호스트의 비비밀 요약(이름·주소만). */
  readonly recentHost?: RecentRemoteHost | null;
  readonly onSubmit: (payload: RemotePairingSubmitPayload) => void | Promise<void>;
  readonly onSwitchToLocal: () => void;
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const MAX_QR_RAW_LENGTH = 8_192;
const MAX_ID_LENGTH = 128;
const MAX_PAIR_CODE_LENGTH = 16;
const MAX_PAIR_SECRET_LENGTH = 256;
const MAX_DEVICE_NAME_LENGTH = 48;
const GIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function readBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return null;
  }
  return trimmed;
}

/** 수동 입력 호스트 URL을 검증한다(공인망 HTTPS 필수, 사설망·루프백만 HTTP 허용, 자격증명 차단). */
export function validateManualHostUrl(rawUrl: string): boolean {
  return isAllowedRemoteUrl(rawUrl, { allowPrivateHttp: true });
}

/**
 * 메인 PC가 발급한 QR 페이로드 JSON을 검증·파싱한다.
 */
export function parsePairingQrPayload(rawText: string): ParsedPairingQrPayload | null {
  const trimmed = rawText.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QR_RAW_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.v === 2) {
    const pairSessionId = readBoundedString(rec.s, MAX_ID_LENGTH);
    const pairCode = readBoundedString(rec.c, MAX_PAIR_CODE_LENGTH);
    const pairSecret = readBoundedString(rec.k, MAX_PAIR_SECRET_LENGTH);
    if (!pairSessionId || !pairCode || !pairSecret) return null;
    let usbUrl: string | undefined;
    if (rec.u !== undefined && rec.u !== null) {
      if (typeof rec.u !== 'string' || !isAllowedRemoteUrl(rec.u, { allowPrivateHttp: true })) return null;
      // USB 딥링크는 ADB 포워딩(loopback)에서만 유효하다 — 비-loopback은 스푸핑으로 간주해 거부.
      try {
        const h = new URL(rec.u).hostname;
        if (h !== '127.0.0.1' && h !== 'localhost' && h !== '[::1]') return null;
      } catch { return null; }
      usbUrl = rec.u.trim();
    }
    let lanUrl2: string | undefined;
    if (rec.l !== undefined && rec.l !== null) {
      if (typeof rec.l !== 'string' || !isAllowedRemoteUrl(rec.l, { allowPrivateHttp: true, privateOnly: true })) return null;
      lanUrl2 = rec.l.trim();
    }
    const tailscaleUrl2 = readTailscaleUrl({ tailscaleUrl: rec.t ?? null }) ?? undefined;
    if (rec.t !== undefined && rec.t !== null && tailscaleUrl2 === undefined) return null;
    let namedTunnelUrl: string | undefined;
    if (rec.n !== undefined && rec.n !== null) {
      if (typeof rec.n !== 'string' || !isAllowedRemoteUrl(rec.n, { allowPrivateHttp: false })) return null;
      namedTunnelUrl = rec.n.trim();
    }
    let quickTunnelUrl2: string | undefined;
    if (rec.q !== undefined && rec.q !== null) {
      if (typeof rec.q !== 'string' || !isAllowedRemoteUrl(rec.q, { allowPrivateHttp: false })) return null;
      quickTunnelUrl2 = rec.q.trim();
    }
    return {
      v: 2,
      pairSessionId,
      pairCode,
      pairSecret,
      ...(usbUrl !== undefined ? { usbUrl } : {}),
      ...(lanUrl2 !== undefined ? { lanUrl: lanUrl2 } : {}),
      ...(tailscaleUrl2 !== undefined ? { tailscaleUrl: tailscaleUrl2 } : {}),
      ...(namedTunnelUrl !== undefined ? { namedTunnelUrl } : {}),
      ...(quickTunnelUrl2 !== undefined ? { quickTunnelUrl: quickTunnelUrl2 } : {}),
    };
  }

  if (rec.v !== 1) return null;

  const hostId = readBoundedString(rec.hostId, MAX_ID_LENGTH);
  const pairSessionId = readBoundedString(rec.pairSessionId, MAX_ID_LENGTH);
  const pairCode = readBoundedString(rec.pairCode, MAX_PAIR_CODE_LENGTH);
  const pairSecret = readBoundedString(rec.pairSecret, MAX_PAIR_SECRET_LENGTH);
  if (!hostId || !pairSessionId || !pairCode || !pairSecret) {
    return null;
  }

  let gistId: string | undefined;
  if (rec.gistId !== undefined && rec.gistId !== null) {
    const candidate = readBoundedString(rec.gistId, 64);
    if (!candidate || !GIST_ID_PATTERN.test(candidate)) return null;
    gistId = candidate;
  }

  let gistEncKey: string | undefined;
  if (rec.gistEncKey !== undefined && rec.gistEncKey !== null) {
    const candidate = readBoundedString(rec.gistEncKey, 64);
    if (!candidate) return null;
    try {
      if (base64ToBytes(candidate).byteLength !== 32) return null;
    } catch {
      return null;
    }
    gistEncKey = candidate;
  }

  let lanUrl: string | undefined;
  if (rec.lanUrl !== undefined && rec.lanUrl !== null) {
    if (typeof rec.lanUrl !== 'string' || !isAllowedRemoteUrl(rec.lanUrl, { allowPrivateHttp: true, privateOnly: true })) {
      return null;
    }
    lanUrl = rec.lanUrl.trim();
  }

  const nestedEndpoints = rec.endpoints as { readonly tailscaleUrl?: unknown } | null | undefined;
  const hasTailscaleUrl = (rec.tailscaleUrl ?? nestedEndpoints?.tailscaleUrl ?? null) !== null;
  const tailscaleUrl = readTailscaleUrl(rec) ?? undefined;
  if (hasTailscaleUrl && tailscaleUrl === undefined) return null;

  let quickTunnelUrl: string | undefined;
  if (rec.quickTunnelUrl !== undefined && rec.quickTunnelUrl !== null) {
    if (typeof rec.quickTunnelUrl !== 'string' || !isAllowedRemoteUrl(rec.quickTunnelUrl, { allowPrivateHttp: false })) {
      return null;
    }
    quickTunnelUrl = rec.quickTunnelUrl.trim();
  }

  return {
    v: 1,
    hostId,
    pairSessionId,
    pairCode,
    pairSecret,
    gistId,
    gistEncKey,
    lanUrl,
    tailscaleUrl,
    quickTunnelUrl,
  };
}

function base64UrlToUtf8(input: string): string | null {
  try {
    const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (b64.length % 4)) % 4;
    return atob(b64 + '='.repeat(pad));
  } catch {
    return null;
  }
}

/** `aistro://pair?d=<base64url>` 딥링크 URL을 파싱해 `ParsedPairingQrPayload`를 반환한다. */
export function decodePairingDeepLinkUrl(url: string): ParsedPairingQrPayload | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'aistro:' || parsed.hostname !== 'pair') return null;
    const d = parsed.searchParams.get('d');
    if (!d) return null;
    const json = base64UrlToUtf8(d);
    if (!json) return null;
    return parsePairingQrPayload(json);
  } catch {
    return null;
  }
}

/** loopback `usbUrl`이 있어도 `aistro://pair`는 확인 배너 없이 세션을 덮어쓰지 않는다. */
export function deepLinkRequiresConfirmation(parsed: ParsedPairingQrPayload): boolean {
  return parsed.v === 1 || parsed.v === 2;
}

/** 확인 배너에 보여줄 대상 주소. `usbUrl`을 숨기지 않는다. */
export function deepLinkBannerAddress(parsed: ParsedPairingQrPayload): string {
  return parsed.usbUrl
    ?? parsed.lanUrl
    ?? parsed.tailscaleUrl
    ?? parsed.namedTunnelUrl
    ?? parsed.quickTunnelUrl
    ?? '';
}

export function DeepLinkConfirmBanner({
  hostAddress,
  confirming = false,
  onAllow,
  onCancel,
}: {
  readonly hostAddress: string;
  readonly confirming?: boolean;
  readonly onAllow: () => void;
  readonly onCancel: () => void;
}) {
  const label = hostAddress || '알 수 없는 호스트';
  return (
    <div className="remote-deeplink-banner" role="alert">
      <p className="small">연결 요청: {label}. 연결을 허용하시겠습니까?</p>
      <div className="row">
        <button type="button" className="btn btn-sm btn-accent" disabled={confirming} onClick={onAllow}>연결 허용</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>취소</button>
      </div>
    </div>
  );
}

/** 최근 연결 호스트 안내용 비비밀 요약. 토큰·비밀키 필드는 타입과 저장 경로 모두에 두지 않는다. */
export interface RecentRemoteHost {
  readonly hostName: string;
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string;
  readonly namedTunnelUrl?: string;
}

export const RECENT_REMOTE_HOST_STORAGE_KEY = 'aistro.remote.recent-host.v1';

/** 허용한 4개 필드만 새 객체로 옮긴다. 주소는 origin만 남겨 쿼리에 섞인 비밀도 제거한다. */
function sanitizeRecentRemoteHost(input: unknown): RecentRemoteHost | null {
  if (typeof input !== 'object' || input === null) return null;
  const rec = input as Record<string, unknown>;
  const hostName = readBoundedString(rec.hostName, MAX_ID_LENGTH);
  if (!hostName) return null;
  const lanUrl = typeof rec.lanUrl === 'string' && isAllowedRemoteUrl(rec.lanUrl, { allowPrivateHttp: true, privateOnly: true })
    ? new URL(rec.lanUrl).origin : undefined;
  const tailscaleUrl = readTailscaleUrl({ tailscaleUrl: rec.tailscaleUrl });
  const namedTunnelUrl = typeof rec.namedTunnelUrl === 'string' && isAllowedRemoteUrl(rec.namedTunnelUrl)
    ? new URL(rec.namedTunnelUrl).origin : undefined;
  return {
    hostName,
    ...(lanUrl ? { lanUrl } : {}),
    ...(tailscaleUrl ? { tailscaleUrl } : {}),
    ...(namedTunnelUrl ? { namedTunnelUrl } : {}),
  };
}

export function rememberRecentRemoteHost(host: { readonly [K in keyof RecentRemoteHost]: RecentRemoteHost[K] | null }, storage?: StorageLike): void {
  const sanitized = sanitizeRecentRemoteHost(host);
  if (!sanitized) return;
  try {
    (storage ?? globalThis.localStorage)?.setItem(RECENT_REMOTE_HOST_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // 저장소가 제한된 WebView에서는 안내만 생략하고 연결은 계속한다.
  }
}

export function readRecentRemoteHost(storage?: StorageLike): RecentRemoteHost | null {
  try {
    return sanitizeRecentRemoteHost(JSON.parse((storage ?? globalThis.localStorage)?.getItem(RECENT_REMOTE_HOST_STORAGE_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

const HOST_RUNNING_HINT = '집 PC에서 원격 호스트가 실행 중인지 확인해 주세요.';

/** 시도한 주소 종류(LAN/Tailscale/터널)에 맞는 확인 항목을 만든다. */
function connectionHint(attemptedUrls: readonly (string | null | undefined)[]): string {
  const hints = new Set<string>();
  for (const url of attemptedUrls) {
    if (!url || !isAllowedRemoteUrl(url, { allowPrivateHttp: true })) continue;
    const { hostname } = new URL(url);
    if (isTailscaleCgnatIpv4(hostname)) hints.add('두 기기의 Tailscale이 켜져 있는지');
    else if (isPrivateOrLoopbackHost(hostname)) hints.add('집 PC와 같은 Wi-Fi인지');
    else hints.add('인터넷 연결 상태(주소가 바뀌었다면 새 QR 코드 사용)');
  }
  return hints.size > 0 ? `${[...hints].join(', ')}, ${HOST_RUNNING_HINT}` : HOST_RUNNING_HINT;
}

/** 연결 실패를 사용자가 바로 조치할 수 있는 한국어 1줄로 바꾼다. 원문의 토큰·비밀은 내보내지 않는다. */
export function formatRemoteConnectError(
  error: unknown,
  attemptedUrls: readonly (string | null | undefined)[] = [],
): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : '';
  if (/\b423\b|\bLOCKED\b/.test(raw)) return '여러 번 실패해 연결이 잠겼습니다. 15분 뒤 새 OTP로 다시 시도해 주세요.';
  if (/\b401\b|PAIRING_FAILED/.test(raw)) return '인증에 실패했습니다. Google OTP 새 코드를 입력하거나 집 PC에서 새 QR을 만들어 주세요.';
  if (/\b404\b|페어링 요청을 검증하지 못했습니다/.test(raw)) return 'QR이 만료되었거나 다른 PC의 QR입니다. 집 PC에서 새 QR을 만들어 다시 스캔해 주세요.';
  if (/\bHTTP 5\d\d\b/.test(raw)) return '집 PC가 요청을 처리하지 못했습니다. 집 PC의 AI-Stro를 확인한 뒤 다시 시도해 주세요.';
  if (/AbortError|TimeoutError|aborted|timed? ?out|타임아웃/i.test(raw)) return `집 PC의 응답이 늦습니다. ${connectionHint(attemptedUrls)}`;
  if (/Failed to fetch|NetworkError|network error|Load failed|fetch failed|ERR_[A-Z_]+|ECONN/i.test(raw)) {
    return `집 PC에 연결하지 못했습니다. ${connectionHint(attemptedUrls)}`;
  }
  const message = raw.replace(/^(?:\w*Error: )+/, '').replace(/\s+/g, ' ').trim();
  if (!/[가-힣]/.test(message)) return `연결 중 문제가 생겼습니다. ${connectionHint(attemptedUrls)}`;
  return message.replace(/[A-Za-z0-9+/_=-]{24,}/g, '[가림]');
}

const DEVICE_NAME_ERROR = '기기 이름을 1~48자의 유효한 문자열로 입력해 주세요.';

function validateDeviceName(value: string): string | null {
  return readBoundedString(value, MAX_DEVICE_NAME_LENGTH);
}

/**
 * 페어링 제출을 한 번에 하나로 제한하고, 카메라로 스캔한 QR은 OTP가 갖춰지는 즉시 1회만 자동 제출한다.
 * 자동 제출한 QR은 바로 해제하므로 실패해도 같은 OTP를 되풀이해 보내지 않는다(호스트 5회 실패 잠금 방지).
 */
export function createPairingSubmitter(
  onSubmit: (payload: RemotePairingSubmitPayload) => void | Promise<void>,
  onError: (error: unknown) => void = () => undefined,
) {
  let busy = false;
  let armed: ParsedPairingQrPayload | null = null;
  let lastTotpCode: string | null = null;

  const submit = (payload: RemotePairingSubmitPayload): boolean => {
    if (busy) return false;
    busy = true;
    armed = null;
    lastTotpCode = payload.totpCode;
    void (async () => {
      try {
        await onSubmit(payload);
      } catch (error) {
        onError(error);
      } finally {
        busy = false;
      }
    })();
    return true;
  };

  return {
    submit,
    isBusy: () => busy,
    arm: (qr: ParsedPairingQrPayload) => { armed = qr; },
    disarm: () => { armed = null; },
    /** 스캔한 QR·아직 보내지 않은 OTP 6자리·기기 이름이 모두 유효할 때만 제출하고 true를 돌려준다. */
    trigger: (input: { readonly totpCode: string; readonly deviceName: string }): boolean => {
      const deviceName = validateDeviceName(input.deviceName);
      const isValidOtp = input.totpCode === '' || /^\d{6}$/.test(input.totpCode);
      if (!armed || !deviceName || !isValidOtp || input.totpCode === lastTotpCode) return false;
      return submit({ mode: 'qr', deviceName, totpCode: input.totpCode, qrPayload: armed });
    },
  };
}

interface QrDetector {
  detect(source: HTMLVideoElement): Promise<readonly { readonly rawValue: string }[]>;
}

/** 표준 DOM 타입에 아직 없는 브라우저 내장 `BarcodeDetector` 생성자. */
interface QrDetectorConstructor {
  new (options: { readonly formats: readonly string[] }): QrDetector;
  getSupportedFormats?(): Promise<readonly string[]>;
}

export interface QrCameraScanEnv {
  readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
  readonly Detector?: QrDetectorConstructor;
  /** `BarcodeDetector` 미지원 환경(Windows Electron·일부 Android WebView)에서 사용할 오프라인 QR 해독기. */
  readonly createFallbackDetector?: () => QrDetector | null | Promise<QrDetector | null>;
}

export interface QrCameraScanHandlers {
  readonly getVideo: () => HTMLVideoElement | null;
  /** true를 돌려주면 스캔을 끝내고 카메라를 끈다. false면 계속 찾는다. */
  readonly onDetected: (rawText: string) => boolean;
  /** 카메라를 끈 뒤 한 번만 부른다. */
  readonly onError: (message: string) => void;
}

export const QR_SCAN_INTERVAL_MS = 250;
const QR_SCAN_MAX_CONSECUTIVE_FAILURES = 20;
const QR_PASTE_FALLBACK = '메인 PC의 [QR 데이터 복사] 내용을 아래 칸에 붙여넣어 주세요.';
const QR_SCAN_UNSUPPORTED = `이 기기는 카메라 QR 인식을 지원하지 않습니다. ${QR_PASTE_FALLBACK}`;
const QR_SCAN_INTERRUPTED = `카메라 QR 인식이 중단되었습니다. ${QR_PASTE_FALLBACK}`;

function cameraErrorMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return `카메라 권한이 거부되었습니다. ${QR_PASTE_FALLBACK}`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `사용할 수 있는 카메라가 없습니다. ${QR_PASTE_FALLBACK}`;
  if (name === 'NotReadableError') return `다른 앱이 카메라를 사용 중입니다. ${QR_PASTE_FALLBACK}`;
  return `카메라를 열지 못했습니다. ${QR_PASTE_FALLBACK}`;
}

const JSQR_MAX_CAPTURE_DIM = 1280;

/** 오프라인 `jsQR` + 2D `<canvas>` 기반 폴백 QR 감지기(`BarcodeDetector` 미지원 기기 공용). */
export async function createJsQrCanvasDetector(
  doc: Pick<Document, 'createElement'> | undefined = typeof document !== 'undefined' ? document : undefined,
): Promise<QrDetector | null> {
  if (!doc) return null;
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext?.('2d', { willReadFrequently: true }) ?? canvas.getContext?.('2d');
  if (!ctx) return null;
  const { default: jsQR } = await import('jsqr');
  return {
    async detect(video: HTMLVideoElement): Promise<readonly { readonly rawValue: string }[]> {
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      if (vw <= 0 || vh <= 0) return [];
      const scale = Math.min(1, JSQR_MAX_CAPTURE_DIM / Math.max(vw, vh));
      const width = Math.max(1, Math.round(vw * scale));
      const height = Math.max(1, Math.round(vh * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.drawImage(video, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      const decoded = jsQR(imageData.data, width, height, { inversionAttempts: 'attemptBoth' });
      return decoded?.data ? [{ rawValue: decoded.data }] : [];
    },
  };
}

function browserQrCameraEnv(): QrCameraScanEnv {
  return {
    mediaDevices: navigator.mediaDevices,
    Detector: (globalThis as { readonly BarcodeDetector?: QrDetectorConstructor }).BarcodeDetector,
    createFallbackDetector: () => createJsQrCanvasDetector(),
  };
}

async function resolveQrDetector(env: QrCameraScanEnv): Promise<QrDetector | null> {
  if (env.Detector) {
    try {
      const formats = await env.Detector.getSupportedFormats?.();
      if (!formats || formats.includes('qr_code')) {
        return new env.Detector({ formats: ['qr_code'] });
      }
    } catch {
      // 네이티브 BarcodeDetector 초기화 실패 시 오프라인 jsQR 폴백으로 이어간다.
    }
  }
  try {
    return (await env.createFallbackDetector?.()) ?? null;
  } catch {
    return null;
  }
}

/**
 * TASK-534(DEC-587) + DEC-588: 카메라를 열고 QR을 주기적으로 찾는다. 반환 함수는 언제 불러도 모든 카메라 트랙을 해제한다
 * (권한 창이 떠 있는 동안 취소하면 늦게 받은 스트림도 즉시 해제한다).
 */
export function startQrCameraScan(handlers: QrCameraScanHandlers, env: QrCameraScanEnv = browserQrCameraEnv()): () => void {
  let stopped = false;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    const video = handlers.getVideo();
    if (video) video.srcObject = null;
  };
  const fail = (message: string) => {
    if (stopped) return;
    stop();
    handlers.onError(message);
  };

  const run = async () => {
    const { mediaDevices } = env;
    if (!mediaDevices) return fail(QR_SCAN_UNSUPPORTED);
    const detector = await resolveQrDetector(env);
    if (!detector) return fail(QR_SCAN_UNSUPPORTED);
    if (stopped) return;

    const opened = await mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    if (stopped) {
      opened.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = opened;
    // 카메라 분리·OS 회수로 트랙이 끝난 경우(직접 stop()하면 ended 이벤트는 오지 않는다).
    opened.getTracks().forEach((track) => track.addEventListener('ended', () => fail(QR_SCAN_INTERRUPTED)));
    const video = handlers.getVideo();
    if (!video) return fail(QR_SCAN_INTERRUPTED);
    video.srcObject = opened;
    void video.play?.().catch(() => undefined);

    let failures = 0;
    const scan = async () => {
      try {
        // readyState 2(HAVE_CURRENT_DATA) 이전 프레임은 detect()가 거부한다.
        const codes = video.readyState >= 2 ? await detector.detect(video) : [];
        if (stopped) return;
        failures = 0;
        for (const code of codes) {
          if (handlers.onDetected(code.rawValue)) return stop();
        }
      } catch {
        failures += 1;
        if (failures >= QR_SCAN_MAX_CONSECUTIVE_FAILURES) return fail(QR_SCAN_INTERRUPTED);
      }
      if (!stopped) timer = setTimeout(() => void scan(), QR_SCAN_INTERVAL_MS);
    };
    await scan();
  };
  run().catch((error: unknown) => fail(cameraErrorMessage(error)));
  return stop;
}

function sanitizeSixDigitOtp(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

/** 최근 호스트의 이름·주소 안내. 자격 증명은 저장하지 않으므로 재연결에는 QR 스캔이 필요하다. */
export function RecentRemoteHostCard({ host }: { readonly host: RecentRemoteHost }) {
  return (
    <aside className="remote-recent-host" aria-label="최근 연결한 집 PC">
      <strong>최근 연결한 집 PC · {host.hostName}</strong>
      {host.lanUrl && <span>같은 Wi-Fi: {host.lanUrl}</span>}
      {host.tailscaleUrl && <span>Tailscale VPN: {host.tailscaleUrl}</span>}
      {host.namedTunnelUrl && <span>고정 주소: {host.namedTunnelUrl}</span>}
    </aside>
  );
}

export function RemoteConnectModal({
  initialMode = 'qr',
  initialDeviceName = '내 랩탑',
  initialHostUrl: _initialHostUrl = '',
  submitting = false,
  errorMessage = null,
  hideLocalModeButton = false,
  recentHost = null,
  onSubmit,
  onSwitchToLocal,
}: RemoteConnectModalProps) {
  void _initialHostUrl;
  const [inputMode, setInputMode] = useState<RemotePairingInputMode>(initialMode === 'manual' ? 'qr' : initialMode);
  const [qrText, setQrText] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [deviceName, setDeviceName] = useState(initialDeviceName);
  const [localError, setLocalError] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState('');
  const [otpExpanded, setOtpExpanded] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const totpRef = useRef<HTMLInputElement>(null);
  const stopScanRef = useRef<(() => void) | null>(null);

  const [attemptedUrls, setAttemptedUrls] = useState<readonly (string | undefined)[]>([]);
  // 스캔 콜백은 시작 시점에 고정되므로 최신 입력값을 ref로 읽는다.
  const latestRef = useRef({ onSubmit, totpCode, deviceName });
  latestRef.current = { onSubmit, totpCode, deviceName };
  const [submitter] = useState(() => createPairingSubmitter((payload) => {
    const qr = payload.qrPayload;
    setAttemptedUrls(qr ? [qr.usbUrl, qr.lanUrl, qr.tailscaleUrl, qr.namedTunnelUrl, qr.quickTunnelUrl] : [payload.hostUrl]);
    return latestRef.current.onSubmit(payload);
  }, (error) => setLocalError(formatRemoteConnectError(error))));

  const visibleError = errorMessage ? formatRemoteConnectError(errorMessage, attemptedUrls) : localError;

  useEffect(() => {
    if (errorMessage && /Google OTP|TOTP/.test(String(errorMessage))) setOtpExpanded(true);
    if (localError && /Google OTP|인증에 실패/.test(localError)) setOtpExpanded(true);
  }, [errorMessage, localError]);

  const stopScan = useCallback(() => {
    stopScanRef.current?.();
    stopScanRef.current = null;
    setScanning(false);
  }, []);
  // 모달이 닫히면(언마운트) 카메라를 반드시 해제한다.
  useEffect(() => stopScan, [stopScan]);

  const triggerOneShot = (nextTotpCode: string): boolean => {
    if (!submitter.trigger({ totpCode: nextTotpCode, deviceName: latestRef.current.deviceName })) return false;
    setLocalError(null);
    // OTP는 1회용이므로 비워 두어 재시도 때 새 코드를 받는다.
    setTotpCode('');
    setScanMessage('QR 코드를 인식했습니다. 자동으로 연결합니다.');
    return true;
  };

  const startScan = () => {
    stopScan();
    submitter.disarm();
    setInputMode('qr');
    setLocalError(null);
    setScanMessage('메인 PC 화면의 QR 코드를 네모 안에 맞춰 주세요.');
    setScanning(true);
    stopScanRef.current = startQrCameraScan({
      getVideo: () => videoRef.current,
      onDetected: (rawText) => {
        const parsed = parsePairingQrPayload(rawText);
        if (!parsed) {
          setScanMessage('AI-Stro 페어링 QR 코드가 아닙니다. 메인 PC의 [새 기기 등록] 화면을 비춰 주세요.');
          return false;
        }
        stopScan();
        setQrText(rawText);
        submitter.arm(parsed);
        if (!triggerOneShot(latestRef.current.totpCode)) {
          if (!validateDeviceName(latestRef.current.deviceName)) setLocalError(DEVICE_NAME_ERROR);
          setScanMessage('QR 코드를 인식했습니다. [페어링 및 원격 연결]을 눌러 주세요.');
        }
        return true;
      },
      onError: (message) => {
        setScanning(false);
        setScanMessage(message);
      },
    });
  };
  const cancelScan = () => {
    stopScan();
    setScanMessage('');
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLocalError(null);
    if (scanning) cancelScan();

    const trimmedName = validateDeviceName(deviceName);
    if (!trimmedName) {
      setLocalError(DEVICE_NAME_ERROR);
      return;
    }

    if (inputMode === 'qr') {
      const parsed = parsePairingQrPayload(qrText);
      if (!parsed) {
        setLocalError('유효한 페어링 QR 페이로드(JSON)가 아닙니다. 메인 PC에서 다시 복사해 주세요.');
        return;
      }
      if (totpCode !== '' && !/^\d{6}$/.test(totpCode)) {
        setLocalError('Google OTP 6자리 숫자를 정확히 입력해 주세요.');
        return;
      }
      submitter.submit({
        mode: 'qr',
        deviceName: trimmedName,
        totpCode,
        qrPayload: parsed,
      });
    }
  };

  return (
    <div className="remote-connect-backdrop" role="dialog" aria-modal="true" aria-labelledby="remote-connect-title">
      <section className="remote-connect-modal">
        <header className="remote-connect-header">
          <h2 id="remote-connect-title" className="remote-connect-title">
            원격 접속 모드 — 메인 PC 연결
          </h2>
          <p className="remote-connect-subtitle">
            메인 PC 설정의 [새 기기 등록]에 표시된 QR 코드를 카메라로 찍으면 바로 연결됩니다. Google OTP 활성화 시에는 아래 OTP 입력란을 펼쳐 주세요.
          </p>
        </header>

        {recentHost && <RecentRemoteHostCard host={recentHost} />}

        <div className="remote-qr-scan-card">
          {scanning ? (
            <>
              <div className="remote-qr-viewfinder">
                <video ref={videoRef} className="remote-qr-video" autoPlay playsInline muted aria-label="QR 스캔 카메라 화면" />
                <span className="remote-qr-frame" aria-hidden="true" />
              </div>
              <button type="button" className="remote-connect-btn-secondary" onClick={cancelScan}>
                스캔 취소
              </button>
            </>
          ) : (
            <button type="button" className="remote-connect-btn-primary" onClick={startScan} disabled={submitting}>
              📷 카메라로 QR 코드 스캔
            </button>
          )}
          {scanMessage !== '' && (scanning || !visibleError) && (
            <p className="remote-qr-scan-message" role="status">
              {scanMessage}
            </p>
          )}
        </div>

        <div className="remote-connect-tabs" role="tablist" aria-label="페어링 입력 방식">
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'qr'}
            className={inputMode === 'qr' ? 'remote-connect-tab is-active' : 'remote-connect-tab'}
            onClick={() => {
              setInputMode('qr');
              setLocalError(null);
            }}
          >
            QR 페이로드 붙여넣기
          </button>
        </div>

        <form className="remote-connect-form" onSubmit={handleSubmit}>
          <div className="remote-connect-field">
            <label htmlFor="remote-qr-payload" className="remote-connect-label">
              복사한 QR 내용
            </label>
            <textarea
              id="remote-qr-payload"
              className="remote-connect-textarea"
              rows={4}
              value={qrText}
              onChange={(event) => {
                submitter.disarm();
                setQrText(event.target.value);
              }}
              placeholder="복사한 QR 내용 또는 페어링 코드를 붙여 넣으세요"
              disabled={submitting}
            />
          </div>

          <div className="remote-connect-row">
            <details
              className="remote-pairing-otp-details remote-connect-field"
              open={otpExpanded}
              onToggle={(event) => setOtpExpanded((event.currentTarget as HTMLDetailsElement).open)}
            >
              <summary className="remote-connect-label remote-pairing-otp-summary">
                Google OTP 입력 (OTP 활성화 시 필요)
              </summary>
              <input
                ref={totpRef}
                id="remote-totp-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="remote-connect-input remote-connect-code-input"
                maxLength={6}
                value={totpCode}
                onChange={(event) => {
                  const next = sanitizeSixDigitOtp(event.target.value);
                  if (!triggerOneShot(next)) setTotpCode(next);
                }}
                placeholder="123456"
                disabled={submitting}
              />
            </details>

            <div className="remote-connect-field">
              <label htmlFor="remote-device-name" className="remote-connect-label">
                기기 이름
              </label>
              <input
                id="remote-device-name"
                type="text"
                className="remote-connect-input"
                maxLength={48}
                value={deviceName}
                onChange={(event) => setDeviceName(event.target.value)}
                placeholder="내 랩탑"
                disabled={submitting}
              />
            </div>
          </div>

          {visibleError && (
            <div className="remote-connect-error" role="alert">
              {visibleError}
            </div>
          )}

          <div className="remote-connect-actions">
            {!hideLocalModeButton && (
              <button
                type="button"
                className="remote-connect-btn-secondary"
                onClick={() => {
                  cancelActivePairing();
                  onSwitchToLocal();
                }}
              >
                로컬 메인 PC 모드로 돌아가기
              </button>
            )}
            {submitting && (
              <button
                type="button"
                className="remote-connect-btn-cancel"
                onClick={() => cancelActivePairing()}
              >
                취소
              </button>
            )}
            <button
              type="submit"
              className="remote-connect-btn-primary"
              disabled={submitting}
            >
              {submitting ? '페어링 연결 중…' : '페어링 및 원격 연결'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
