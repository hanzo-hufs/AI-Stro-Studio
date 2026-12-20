import type { CliId, ReadableLevel, ReadableTurnEvent } from '../../../contracts/cli-adapter';
import { AnsiFallbackParser } from './ansi-fallback';
import { parseClaudeRecord } from './claude-jsonl';
import { parseCodexRecord } from './codex-jsonl';
import type { L1RecordParser, ParseOutcome } from './types';

export { AnsiFallbackParser, stripAnsi } from './ansi-fallback';
export { parseClaudeRecord } from './claude-jsonl';
export { parseCodexRecord } from './codex-jsonl';
export { JsonlTailReader, LineSplitter, nodeTailFs } from './tail-reader';
export type { JsonlTailOptions, TailFs, TailPoll } from './tail-reader';
export { toContractResult } from './types';
export type { L1RecordParser, ParseOutcome } from './types';

/** CLI별 L1 파서. agy는 본문이 protobuf BLOB이라 L1 파서가 없다(→ L2). */
export function createL1Parser(cli: CliId): L1RecordParser | null {
  switch (cli) {
    case 'claude':
      return parseClaudeRecord;
    case 'codex':
      return parseCodexRecord;
    case 'agy':
    case 'copilot':
    case 'deepseek': // 딥시크는 프로토콜 모드(NormalizedChatEvent)로만 쓰이고 PTY 가독성 L1 원천이 없다.
    case 'grok': // TASK-156: Grok도 프로토콜 모드(ACP)로만 쓰인다.
      return null;
  }
}

const LEVEL_RANK: Readonly<Record<ReadableLevel, number>> = { L1: 1, L2: 2, L3: 3 };

export interface ReadableStreamOptions {
  /** 어댑터 transcript.bodyLevel. */
  readonly bodyLevel: ReadableLevel;
  readonly l1Parser: L1RecordParser | null;
  /** L1 연속 malformed 허용치(이 값에 이르면 L2로). 기본 5. */
  readonly malformedThreshold?: number;
  /** L2 처리 오류 허용치(이 값에 이르면 L3로). 기본 3. */
  readonly l2ErrorThreshold?: number;
  readonly emit: (event: ReadableTurnEvent, level: ReadableLevel) => void;
  readonly onLevelChange?: (from: ReadableLevel, to: ReadableLevel, reason: string) => void;
}

/**
 * 세션 하나의 가독성 스트림. L1 → L2 → L3 순으로만 폴백한다(DEC-28 ⑤).
 * - L1: 대화 기록 줄(ingestL1Lines)
 * - L2: PTY 출력 ANSI 해석(ingestPty + flushPty)
 * - L3: 이벤트 없음(원본 터미널만 표시)
 */
export class ReadableStreamController {
  private current: ReadableLevel;
  private consecutiveMalformed = 0;
  private l2Errors = 0;
  private lastModelKey: string | null = null;
  private readonly ansi = new AnsiFallbackParser();
  private readonly malformedThreshold: number;
  private readonly l2ErrorThreshold: number;

  constructor(private readonly options: ReadableStreamOptions) {
    this.malformedThreshold = options.malformedThreshold ?? 5;
    this.l2ErrorThreshold = options.l2ErrorThreshold ?? 3;
    if (options.bodyLevel === 'L1' && options.l1Parser !== null) this.current = 'L1';
    else if (options.bodyLevel === 'L3') this.current = 'L3';
    else this.current = 'L2';
  }

  get level(): ReadableLevel {
    return this.current;
  }

  ingestL1Lines(lines: readonly string[]): void {
    const parser = this.options.l1Parser;
    if (this.current !== 'L1' || parser === null) return;
    for (const line of lines) {
      let outcome: ParseOutcome;
      try {
        outcome = parser(line);
      } catch {
        outcome = { kind: 'malformed' };
      }
      if (outcome.kind === 'malformed') {
        this.consecutiveMalformed += 1;
        if (this.consecutiveMalformed >= this.malformedThreshold) {
          this.fallback('L2', 'l1-malformed');
          return;
        }
        continue;
      }
      this.consecutiveMalformed = 0;
      if (outcome.kind === 'events') for (const event of outcome.events) this.emit(event);
    }
  }

  /** L1 원천 파일을 찾지 못했거나 읽을 수 없을 때. */
  markL1Unavailable(reason: string): void {
    if (this.current === 'L1') this.fallback('L2', reason);
  }

  ingestPty(chunk: string): void {
    if (this.current !== 'L2') return;
    try {
      if (typeof chunk !== 'string') throw new TypeError('PTY 출력이 문자열이 아닙니다.');
      this.ansi.feed(chunk);
    } catch {
      this.l2Errors += 1;
      if (this.l2Errors >= this.l2ErrorThreshold) this.fallback('L3', 'l2-error');
    }
  }

  /** 세션이 유휴(IDLE_PROMPT)가 되었을 때 L2 블록을 낸다. */
  flushPty(at: string): void {
    if (this.current !== 'L2') return;
    for (const event of this.ansi.flush(at)) this.emit(event);
  }

  /** 아래 수준으로만 내려간다. 같거나 높은 수준 요청은 무시한다. */
  fallback(to: ReadableLevel, reason: string): void {
    if (LEVEL_RANK[to] <= LEVEL_RANK[this.current]) return;
    const from = this.current;
    this.current = to;
    this.options.onLevelChange?.(from, to, reason);
  }

  private emit(event: ReadableTurnEvent): void {
    if (event.type === 'modelObserved') {
      const key = `${event.model}\u0000${event.effort ?? ''}`;
      if (key === this.lastModelKey) return;
      this.lastModelKey = key;
    }
    this.options.emit(event, this.current);
  }
}

/** 감사 로그용 레코드: 대화 본문(text·markdown·summary)은 넣지 않는다(SCHEMA_NOTES §5 규칙 4). */
export interface AuditTurnRecord {
  readonly type: ReadableTurnEvent['type'];
  readonly level: ReadableLevel;
  readonly at: string;
  readonly callId?: string;
  readonly name?: string;
  readonly isError?: boolean;
  readonly phase?: 'start' | 'end';
  readonly model?: string;
  readonly effort?: string | null;
  readonly systemLevel?: 'info' | 'warning' | 'error';
}

export function toAuditEntry(event: ReadableTurnEvent, level: ReadableLevel): AuditTurnRecord {
  const base = { type: event.type, level, at: event.at };
  switch (event.type) {
    case 'tool':
      return { ...base, callId: event.callId, name: event.name };
    case 'toolResult':
      return { ...base, callId: event.callId, isError: event.isError };
    case 'turnBoundary':
      return { ...base, phase: event.phase };
    case 'modelObserved':
      return { ...base, model: event.model, effort: event.effort };
    case 'system':
      return { ...base, systemLevel: event.level };
    case 'user':
    case 'assistant':
    case 'thinking':
      return base;
  }
}
