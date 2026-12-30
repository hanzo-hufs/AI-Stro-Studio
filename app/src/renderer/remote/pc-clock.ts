/**
 * 원격 클라이언트(모바일·태블릿) PC 기준 시각 동기화 및 통일 타임스탬프 포매터.
 * - 집 PC(원격 호스트)의 HTTP 응답 헤더(`X-AIStro-Server-Time` · `X-AIStro-Server-Tz-Offset` · `Date`)와
 *   WebSocket `pong` 프레임(`serverTimeMs` · `serverTzOffsetMin`)에서 PC 시각 오프셋과 시간대를 자동 동기화한다.
 * - 송신(낙관적/로컬) 메시지는 `nowPcIso()`로 PC 시계 기준 ISO를 찍고,
 *   표시는 PC `NativeChatView`(`formatTime`)와 동일한 24시간 `HH:MM:SS` 형식으로 통일한다.
 */

export interface PcClockSyncState {
  readonly offsetMs: number;
  readonly tzOffsetMin: number | null;
  readonly synced: boolean;
}

let state: PcClockSyncState = {
  offsetMs: 0,
  tzOffsetMin: null,
  synced: false,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getPcClockSyncState(): PcClockSyncState {
  return state;
}

/** 집 PC 서버 시각(ms)과 시간대 오프셋(분, `Date.getTimezoneOffset()` 규약)으로 로컬 보정치를 갱신한다. */
export function updatePcClockSync(input: {
  readonly serverTimeMs?: number | null;
  readonly serverTzOffsetMin?: number | null;
  readonly clientNowMs?: number;
}): PcClockSyncState {
  let offsetMs = state.offsetMs;
  let tzOffsetMin = state.tzOffsetMin;
  let synced = state.synced;

  if (typeof input.serverTimeMs === 'number' && Number.isFinite(input.serverTimeMs) && input.serverTimeMs > 0) {
    const clientNow = typeof input.clientNowMs === 'number' && Number.isFinite(input.clientNowMs)
      ? input.clientNowMs
      : Date.now();
    offsetMs = Math.round(input.serverTimeMs - clientNow);
    synced = true;
  }

  if (
    typeof input.serverTzOffsetMin === 'number'
    && Number.isFinite(input.serverTzOffsetMin)
    && input.serverTzOffsetMin >= -840
    && input.serverTzOffsetMin <= 840
  ) {
    tzOffsetMin = Math.round(input.serverTzOffsetMin);
  }

  state = { offsetMs, tzOffsetMin, synced };
  return state;
}

/** 구버전 PC 호스트 등 헤더/pong 시각이 아직 없는 경우 실시간 `chat:event`의 `at`으로 1회 폴백 보정한다. */
export function calibratePcClockFromEventIso(iso: string | undefined, clientNowMs = Date.now()): PcClockSyncState {
  if (state.synced || !iso) return state;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return state;
  return updatePcClockSync({ serverTimeMs: parsed, clientNowMs });
}

/** PC 시계 기준 현재 시각을 ISO-8601 UTC 문자열로 반환한다. */
export function nowPcIso(clientNowMs = Date.now()): string {
  return new Date(clientNowMs + state.offsetMs).toISOString();
}

/**
 * 채팅 타임스탬프를 집 PC 기준 24시간 `HH:MM:SS` 형식으로 통일한다(PC `NativeChatView`와 동일).
 * - 이미 표시용으로 포맷된 문자열(예: 테스트 픽스처 `"14:20"` · `"17:48:40"`)은 원문을 보존한다.
 */
export function formatPcChatTime(ts: string | undefined, tzOffsetMinOverride?: number | null): string {
  if (!ts) return '';
  const trimmed = ts.trim();
  if (!trimmed) return '';
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) return trimmed;

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return trimmed;

  const tzOffsetMin =
    typeof tzOffsetMinOverride === 'number' && Number.isFinite(tzOffsetMinOverride)
      ? tzOffsetMinOverride
      : (state.tzOffsetMin ?? new Date(ms).getTimezoneOffset());

  const pcLocal = new Date(ms - tzOffsetMin * 60_000);
  return `${pad2(pcLocal.getUTCHours())}:${pad2(pcLocal.getUTCMinutes())}:${pad2(pcLocal.getUTCSeconds())}`;
}

/** 테스트 전용 초기화. */
export function resetPcClockForTest(): void {
  state = { offsetMs: 0, tzOffsetMin: null, synced: false };
}
