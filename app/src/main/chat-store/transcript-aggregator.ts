import { CHAT_LIMITS, type ApprovalRequestedEvent, type ChatTranscriptItem, type NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { capTextBytes, MAX_TEXT_FIELD_BYTES, TRUNCATION_SUFFIX } from './validation';

interface Entry {
  item: ChatTranscriptItem;
  ready: boolean;
}

function clipped(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit - 1) + '…';
}

/** 앱 세션 하나당 한 인스턴스. appendItem은 해당 프로젝트·역할의 기록 파일에 바인딩한다. */
export class TranscriptAggregator {
  private readonly pending = new Map<string, Entry>();
  private readonly ordered: Entry[] = [];
  private tail = Promise.resolve();
  private lastSeq = 0;

  constructor(private readonly appendItem: (item: ChatTranscriptItem) => Promise<void>) {}

  accept(event: NormalizedChatEvent, hiddenRequest?: ApprovalRequestedEvent): Promise<void> {
    const work = this.tail.then(async () => {
      if (event.seq > this.lastSeq) {
        this.collect(event, hiddenRequest);
        this.lastSeq = event.seq;
      }
      // 일시적 I/O 실패는 선두에 남겨 재시도하되, 스키마·크기 오류(ZodError/RangeError)처럼 재시도해도
      // 영원히 실패하는 항목이 후속 대화를 전부 막지 않도록(head-of-line poisoning 방지) 해당 1건만 건너뛴다.
      while (this.ordered[0]?.ready) {
        try {
          await this.appendItem(this.ordered[0].item);
          this.ordered.shift();
        } catch (error) {
          const permanent = error instanceof RangeError || (error instanceof Error && error.name === 'ZodError');
          if (permanent) this.ordered.shift();
          throw error;
        }
      }
    });
    this.tail = work.catch(() => {});
    return work;
  }

  private add(item: ChatTranscriptItem, key?: string): void {
    if (key !== undefined && this.pending.has(key)) return;
    const entry = { item, ready: key === undefined };
    this.ordered.push(entry);
    if (key !== undefined) this.pending.set(key, entry);
  }

  private finish(key: string): void {
    const entry = this.pending.get(key);
    if (entry) entry.ready = true;
    this.pending.delete(key);
  }

  private finishTurn(turnId?: string): void {
    for (const [key, { item }] of this.pending) {
      if (turnId === undefined || ('turnId' in item && item.turnId === turnId)) this.finish(key);
    }
  }

  private collect(event: NormalizedChatEvent, hiddenRequest?: ApprovalRequestedEvent): void {
    const base = { at: event.at, id: JSON.stringify([event.sessionId, event.seq]) };
    const keyFor = (kind: string, externalId: string) =>
      JSON.stringify(['turnId' in event ? event.turnId : null, kind, externalId]);
    switch (event.type) {
      case 'user.message':
        this.add({ ...base, turnId: event.turnId, kind: 'user', text: capTextBytes(event.text, MAX_TEXT_FIELD_BYTES), origin: event.origin });
        break;
      case 'text.delta':
      case 'thinking.delta': {
        const key = keyFor(event.type, event.messageId);
        const entry = this.pending.get(key);
        if (event.type === 'text.delta') {
          if (entry?.item.kind === 'assistant') {
            if (!entry.item.markdown.endsWith(TRUNCATION_SUFFIX)) {
              entry.item = { ...entry.item, markdown: capTextBytes(entry.item.markdown + event.delta, MAX_TEXT_FIELD_BYTES) };
            }
          } else {
            this.add({ ...base, turnId: event.turnId, kind: 'assistant', markdown: capTextBytes(event.delta, MAX_TEXT_FIELD_BYTES) }, key);
          }
        } else {
          if (entry?.item.kind === 'thinking') {
            if (!entry.item.text.endsWith(TRUNCATION_SUFFIX)) {
              entry.item = { ...entry.item, text: capTextBytes(entry.item.text + event.delta, MAX_TEXT_FIELD_BYTES) };
            }
          } else {
            this.add({ ...base, turnId: event.turnId, kind: 'thinking', text: capTextBytes(event.delta, MAX_TEXT_FIELD_BYTES), summarized: event.summarized }, key);
          }
        }
        break;
      }
      case 'tool.started':
        this.add({ ...base, turnId: event.turnId, kind: 'tool', toolKind: event.kind, name: event.name,
          title: event.title, input: clipped(event.input, CHAT_LIMITS.toolInputChars), status: 'interrupted',
          output: '', exitCode: null, changes: [] }, keyFor('tool', event.toolCallId));
        break;
      case 'tool.delta': {
        const entry = this.pending.get(keyFor('tool', event.toolCallId));
        if (entry?.item.kind !== 'tool') break;
        const field = event.stream;
        const limit = field === 'input' ? CHAT_LIMITS.toolInputChars : CHAT_LIMITS.toolOutputChars;
        entry.item = { ...entry.item, [field]: clipped(entry.item[field] + event.delta, limit) };
        break;
      }
      case 'tool.completed': {
        const key = keyFor('tool', event.toolCallId);
        const entry = this.pending.get(key);
        if (entry?.item.kind !== 'tool') break;
        entry.item = { ...entry.item, status: event.status, exitCode: event.exitCode,
          output: clipped(event.output || entry.item.output, CHAT_LIMITS.toolOutputChars),
          changes: event.changes.map(change => ({ ...change, diff: change.diff && clipped(change.diff, CHAT_LIMITS.diffChars) })) };
        this.finish(key);
        break;
      }
      case 'approval.requested':
        this.add({ ...base, turnId: event.turnId, kind: 'approval', approvalKind: event.kind,
          title: event.title, outcome: 'expired' }, keyFor('approval', event.approvalId));
        break;
      case 'approval.resolved': {
        const key = keyFor('approval', event.approvalId);
        const entry = this.pending.get(key);
        const result = { outcome: event.outcome, ...(event.decidedBy === undefined ? {} : { decidedBy: event.decidedBy }) };
        if (entry?.item.kind === 'approval') entry.item = { ...entry.item, ...result };
        else if (hiddenRequest !== undefined && event.decidedBy !== undefined) {
          this.add({ ...base, kind: 'approval', turnId: event.turnId,
            approvalKind: hiddenRequest.kind, title: hiddenRequest.title, ...result });
        }
        this.finish(key);
        break;
      }
      case 'media.generated':
        this.add({ ...base, turnId: event.turnId, kind: 'media', path: event.path, mime: event.mime });
        break;
      case 'turn.completed':
        this.finishTurn(event.turnId);
        this.add({ ...base, turnId: event.turnId, kind: 'turn-end', stopReason: event.stopReason, usage: event.usage });
        break;
      case 'turn.error':
        if (event.turnId !== null) this.finishTurn(event.turnId);
        this.add({ ...base, kind: 'notice', level: 'error', text: event.message });
        break;
      case 'session.notice':
        if (event.code !== 'hook') this.add({ ...base, kind: 'notice', level: event.level, text: event.text });
        break;
      case 'session.exited':
        this.finishTurn();
        break;
    }
  }
}
