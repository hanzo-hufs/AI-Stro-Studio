import type { ReadableTurnEvent } from '../../../contracts/cli-adapter';

/**
 * L1 레코드 한 줄의 해석 결과.
 * - events: 가독성 뷰에 보낼 이벤트
 * - ignored: 형식은 맞지만 화면에 쓰지 않는 레코드(모르는 유형 포함)
 * - malformed: 형식이 깨진 레코드. 연속 누적 시 L2로 폴백하는 근거가 된다.
 */
export type ParseOutcome =
  | { readonly kind: 'events'; readonly events: readonly ReadableTurnEvent[] }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'malformed' };

export type L1RecordParser = (line: string) => ParseOutcome;

export const IGNORED: ParseOutcome = { kind: 'ignored' };
export const MALFORMED: ParseOutcome = { kind: 'malformed' };

export function eventsOrIgnored(events: readonly ReadableTurnEvent[]): ParseOutcome {
  return events.length > 0 ? { kind: 'events', events } : IGNORED;
}

/** C-01 `TranscriptSource.parse` 형태(모르는 유형·깨진 줄 → null)로 바꾼다. */
export function toContractResult(outcome: ParseOutcome): readonly ReadableTurnEvent[] | null {
  return outcome.kind === 'events' ? outcome.events : null;
}
