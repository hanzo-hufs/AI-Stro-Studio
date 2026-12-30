/**
 * TASK-489 REQ-1: 원격 호스트 이벤트 시퀀스 복구용 2,000건 / 10분 링 버퍼.
 * 정본: `docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md` §2.3-3.
 * TASK-713: 프로세스 부팅마다 `bootId`를 발급하고, 클라이언트가 최신 seq보다 앞선 순번으로
 * 접속하면(호스트 재시작) `resyncRequired`로 이벤트 정지를 막는다.
 * TASK-733: 보관 바이트가 16 MiB를 넘으면 오래된 항목부터 버린다.
 * TASK-743: 이벤트 하나가 상한을 넘으면 보관하지 않고 `resyncRequired`로 표시한다.
 */
import { randomUUID } from 'node:crypto';

export const DEFAULT_EVENT_RING_MAX_ENTRIES = 2_000;
export const DEFAULT_EVENT_RING_MAX_AGE_MS = 600_000;
export const DEFAULT_EVENT_RING_MAX_BYTES = 16 * 1024 * 1024;

/** 링에 남기는 채널·페이로드의 UTF-8 바이트. 순환 참조면 채널 길이만 센다. */
export function measureEventBytes(channel: string, payload: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify({ channel, payload }), 'utf8');
  } catch {
    return Buffer.byteLength(channel, 'utf8');
  }
}

export interface RemoteEventRecord {
  /** 1부터 단조 증가하는 이벤트 시퀀스. */
  readonly seq: number;
  readonly channel: string;
  readonly payload: unknown;
  /** 이벤트 생성 시각(ISO 8601). */
  readonly at: string;
  /** 내부 만료 계산용 epoch ms. */
  readonly createdAtMs: number;
  /** 단일 이벤트가 `maxBytes`를 넘어 보관하지 않았다. 클라이언트는 전체 재동기화해야 한다. */
  readonly resyncRequired?: true;
}

export interface EventRingBufferOptions {
  readonly maxEntries?: number;
  readonly maxAgeMs?: number;
  /** 보관 바이트 상한. 기본 16 MiB. 초과하면 가장 오래된 항목부터 제거한다. */
  readonly maxBytes?: number;
  /** 테스트용 고정 부팅 ID. 비어 있으면 생성 시 `randomUUID()`를 쓴다. */
  readonly bootId?: string;
}

export interface EventReplayResult {
  readonly events: RemoteEventRecord[];
  readonly resyncRequired: boolean;
  readonly latestSeq: number;
}

interface StoredEvent {
  readonly record: RemoteEventRecord;
  readonly bytes: number;
}

/**
 * 최근 이벤트를 메모리에 보관하고 `afterSeq` 기준 재전송 목록을 돌려준다.
 * `maxEntries`(기본 2,000), `maxAgeMs`(기본 10분), `maxBytes`(기본 16 MiB) 중 하나라도 초과한 항목은 제거한다.
 */
export class EventRingBuffer {
  readonly maxEntries: number;
  readonly maxAgeMs: number;
  readonly maxBytes: number;
  /** 이 버퍼(서버 프로세스) 세대. 재시작 시 새 값이 된다. */
  readonly bootId: string;
  private readonly entries: StoredEvent[] = [];
  private nextSeq = 1;
  private totalBytes = 0;

  constructor(options: EventRingBufferOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_EVENT_RING_MAX_ENTRIES;
    const maxAgeMs = options.maxAgeMs ?? DEFAULT_EVENT_RING_MAX_AGE_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_EVENT_RING_MAX_BYTES;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('maxEntries는 1 이상의 정수여야 합니다.');
    }
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
      throw new RangeError('maxAgeMs는 양수여야 합니다.');
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError('maxBytes는 1 이상의 정수여야 합니다.');
    }
    const bootId = options.bootId ?? randomUUID();
    if (bootId.trim().length === 0) {
      throw new RangeError('bootId는 비어 있을 수 없습니다.');
    }
    this.maxEntries = maxEntries;
    this.maxAgeMs = maxAgeMs;
    this.maxBytes = maxBytes;
    this.bootId = bootId;
  }

  /** 마지막으로 발급된 시퀀스. 아직 이벤트가 없으면 0이다. */
  get latestSeq(): number {
    return this.nextSeq - 1;
  }

  /** 현재 보관 중인 이벤트 수. */
  get size(): number {
    return this.entries.length;
  }

  /** 현재 보관 중인 채널·페이로드 바이트 합. */
  get byteSize(): number {
    return this.totalBytes;
  }

  /** 이벤트를 저장하고 단조 증가 `seq`가 부여된 레코드를 돌려준다. */
  push(channel: string, payload: unknown, nowMs: number = Date.now()): RemoteEventRecord {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    const record: RemoteEventRecord = {
      seq,
      channel,
      payload,
      at: new Date(nowMs).toISOString(),
      createdAtMs: nowMs,
    };
    const bytes = measureEventBytes(channel, payload);
    if (bytes > this.maxBytes) {
      // 이 순번이 빈 구간이 되므로 앞선 항목만으로는 이어받을 수 없다. 함께 비워 메모리도 돌려준다.
      this.entries.length = 0;
      this.totalBytes = 0;
      return { ...record, resyncRequired: true };
    }
    this.entries.push({ record, bytes });
    this.totalBytes += bytes;
    this.prune(nowMs);
    while (this.entries.length > this.maxEntries) this.dropOldest();
    while (this.totalBytes > this.maxBytes) this.dropOldest();
    return record;
  }

  /**
   * `seq > afterSeq`인 이벤트를 오래된 순서대로 반환한다.
   * `afterSeq === latestSeq`이면 빈 배열(`resyncRequired: false`).
   * `afterSeq > latestSeq`이면 호스트 재시작으로 순번이 되감긴 것이므로 `resyncRequired: true`.
   * `afterSeq` 이후에 누락 구간(축출·만료)이 있으면 `{ events: [], resyncRequired: true }`를 반환한다.
   */
  getAfter(afterSeq: number, nowMs: number = Date.now()): EventReplayResult {
    this.prune(nowMs);
    const latestSeq = this.latestSeq;
    if (!Number.isFinite(afterSeq)) {
      return { events: [], resyncRequired: false, latestSeq };
    }
    if (afterSeq > latestSeq) {
      return { events: [], resyncRequired: true, latestSeq };
    }
    if (afterSeq === latestSeq) {
      return { events: [], resyncRequired: false, latestSeq };
    }
    const normalized = Math.max(0, Math.floor(afterSeq));
    const first = this.entries[0]?.record;
    if (latestSeq > 0 && (first === undefined || first.seq > normalized + 1)) {
      return { events: [], resyncRequired: true, latestSeq };
    }
    return {
      events: this.entries.filter((entry) => entry.record.seq > normalized).map((entry) => entry.record),
      resyncRequired: false,
      latestSeq,
    };
  }

  private dropOldest(): void {
    const removed = this.entries.shift();
    if (removed) this.totalBytes -= removed.bytes;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.maxAgeMs;
    while (this.entries.length > 0 && (this.entries[0] as StoredEvent).record.createdAtMs <= cutoff) {
      this.dropOldest();
    }
  }
}
