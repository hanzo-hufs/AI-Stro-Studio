/**
 * 세션 단위 정규화 이벤트 버스.
 * 드라이버가 만든 이벤트에 `sessionId`·`seq`·`at`을 붙여 청취자에게 순서대로 넘긴다.
 * `seq`는 세션 안에서 1부터 1씩 증가한다(C-07 `ChatEventBase.seq`). 렌더러의 중복·순서 판정과 저장소 이어쓰기에 쓴다.
 */

import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** 드라이버가 채우는 부분. `sessionId`·`seq`·`at`은 버스가 붙인다. */
export type ChatEventInput = DistributiveOmit<NormalizedChatEvent, 'sessionId' | 'seq' | 'at'>;

export type ChatEventListener = (event: NormalizedChatEvent) => void;

/** 단조 증가 번호 발번기. */
export class SeqCounter {
  private value: number;

  constructor(first = 1) {
    if (!Number.isInteger(first) || first < 1) throw new RangeError(`seq 시작 값이 올바르지 않습니다: ${first}`);
    this.value = first - 1;
  }

  /** 마지막으로 발번한 값. 아직 없으면 시작 값 - 1. */
  get last(): number {
    return this.value;
  }

  next(): number {
    this.value += 1;
    return this.value;
  }
}

export interface ChatEventBusOptions {
  readonly sessionId: string;
  readonly now?: () => Date;
  /** 첫 이벤트의 seq. 기본 1. */
  readonly firstSeq?: number;
  /** 청취자가 던진 예외를 받는다. 없으면 버린다. */
  readonly onListenerError?: (error: unknown) => void;
}

export class ChatEventBus {
  readonly sessionId: string;
  private readonly seq: SeqCounter;
  private readonly now: () => Date;
  private readonly onListenerError: ((error: unknown) => void) | undefined;
  private listeners: readonly ChatEventListener[] = [];
  /** 아직 전달하지 않은 이벤트(seq 순). 청취자가 전달 도중 다시 `emit`하면 여기에 쌓인다. */
  private readonly queue: NormalizedChatEvent[] = [];
  private delivering = false;

  constructor(options: ChatEventBusOptions) {
    this.sessionId = options.sessionId;
    this.seq = new SeqCounter(options.firstSeq ?? 1);
    this.now = options.now ?? (() => new Date());
    this.onListenerError = options.onListenerError;
  }

  get lastSeq(): number {
    return this.seq.last;
  }

  /** 구독한다. 돌려준 함수를 부르면 그 청취자만 끊는다. */
  on(listener: ChatEventListener): () => void {
    this.listeners = [...this.listeners, listener];
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  /**
   * 이벤트를 내보낸다. 청취자 하나가 예외를 던져도 나머지는 받는다.
   * 내보낸 객체는 얼려 둔다(여러 청취자가 같은 객체를 받는다. 얕게 얼리므로 안쪽 배열은 바꾸지 않는 것이 규칙이다).
   *
   * 청취자가 전달 도중 다시 `emit`해도 모든 청취자는 seq 순서대로 받는다.
   * 안쪽 `emit`은 seq만 받고 돌아가며, 전달은 지금 이벤트가 끝난 뒤에 한다.
   */
  emit(input: ChatEventInput): NormalizedChatEvent {
    const event = Object.freeze({
      ...input,
      sessionId: this.sessionId,
      seq: this.seq.next(),
      at: this.now().toISOString(),
    }) as NormalizedChatEvent;
    this.queue.push(event);
    if (this.delivering) return event;
    this.delivering = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) this.deliver(next);
    } finally {
      this.delivering = false;
    }
    return event;
  }

  private deliver(event: NormalizedChatEvent): void {
    // 전달 도중 구독이 바뀌어도 이번 회차는 시작 시점의 목록으로 끝낸다.
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        try {
          this.onListenerError?.(error);
        } catch {
          // 오류 처리기의 예외는 삼킨다.
        }
      }
    }
  }
}
