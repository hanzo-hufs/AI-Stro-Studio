import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_LIMITS } from '../../../contracts/protocol-engine';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { TranscriptAggregator } from '../../../src/main/chat-store/transcript-aggregator';

const base = { sessionId: 's', turnId: 't', at: '2026-12-14T00:00:00Z' };
const message = { ...base, type: 'text.delta', messageId: 'm', delta: '한', seq: 1 } as const;
const end = { ...base, type: 'turn.completed', seq: 3, stopReason: 'end_turn', usage: null } as const;

describe('완성된 대화 기록', () => {
  it('새 저장소 인스턴스에서 조립된 답변과 턴 종료를 공급자 연결 없이 읽는다', async () => {
    const { ChatStore } = await import('../../../src/main/chat-store/index');
    const dir = await mkdtemp(join(tmpdir(), 'aistro-transcript-test-'));
    try {
      const store = new ChatStore(dir);
      await store.upsertSession({ projectId: 'project', roleKey: 'role', cli: 'codex' });
      const aggregator = new TranscriptAggregator(item => store.appendItem('project', 'role', item));
      await aggregator.accept(message);
      await aggregator.accept(end);
      await store.flush();
      const restored = await new ChatStore(dir).readPage('project', 'role', null);
      expect(restored.items).toMatchObject([{ kind: 'assistant', markdown: '한' }, { kind: 'turn-end' }]);
      expect(restored.hasMore).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('원래 표시 순서를 보존하고 도구 입력·출력·diff의 길이를 제한한다', async () => {
    const items: ChatTranscriptItem[] = [];
    const transcript = new TranscriptAggregator(async item => { items.push(item); });
    const events: NormalizedChatEvent[] = [
      { ...base, seq: 1, type: 'user.message', text: '설명해', origin: 'user', attachments: [] },
      { ...base, seq: 2, type: 'thinking.delta', messageId: 'thought', delta: '요약', summarized: true, estimatedTokens: null },
      { ...base, seq: 3, type: 'tool.started', kind: 'edit', name: 'edit', title: '수정', input: '',
        toolCallId: 'tool', paths: [], parentToolCallId: null, subagentLabel: null },
      { ...base, seq: 4, type: 'tool.delta', toolCallId: 'tool', stream: 'input', delta: 'i'.repeat(CHAT_LIMITS.toolInputChars + 1) },
      { ...base, seq: 5, type: 'tool.completed', toolCallId: 'tool', status: 'completed', exitCode: 0,
        output: 'o'.repeat(CHAT_LIMITS.toolOutputChars + 1),
        changes: [{ path: 'x', kind: 'add', diff: 'd'.repeat(CHAT_LIMITS.diffChars + 1) }] },
      { ...base, seq: 6, type: 'media.generated', mediaId: 'img', kind: 'image', mime: 'image/png',
        path: '/tmp/demo.png', toolCallId: null, origin: 'provider-event' },
      { ...end, seq: 7 },
    ];
    for (const event of events) await transcript.accept(event);
    expect(items.map(item => item.kind)).toEqual(['user', 'thinking', 'tool', 'media', 'turn-end']);
    const tool = items[2];
    if (tool?.kind !== 'tool') throw new Error('missing tool');
    expect(tool.input).toHaveLength(CHAT_LIMITS.toolInputChars);
    expect(tool.output).toHaveLength(CHAT_LIMITS.toolOutputChars);
    expect(tool.changes[0]?.diff).toHaveLength(CHAT_LIMITS.diffChars);
  });

  it('조각을 합치고 동일 이벤트 재전달과 재시도에서 중복을 방지한다', async () => {
    const items: ChatTranscriptItem[] = [];
    let fail = true;
    const aggregator = new TranscriptAggregator(async item => {
      if (item.kind === 'turn-end' && fail) { fail = false; throw new Error('disk'); }
      items.push(item);
    });
    await Promise.all([aggregator.accept(message), aggregator.accept({ ...message, seq: 2, delta: '글' })]);
    expect(items).toEqual([]);
    await expect(aggregator.accept(end)).rejects.toThrow('disk');
    await aggregator.accept(end);
    expect(items.map(i => i.kind)).toEqual(['assistant', 'turn-end']);
    expect(items[0]).toMatchObject({ markdown: '한글' });
  });

  it('미완료 도구와 승인을 세션 종료 시 마감하고 승인 상세 및 훅 출력은 저장하지 않는다', async () => {
    const items: ChatTranscriptItem[] = [];
    const aggregator = new TranscriptAggregator(async item => { items.push(item); });
    const events: NormalizedChatEvent[] = [
      { ...base, seq: 1, type: 'session.notice', level: 'info', code: 'hook', text: 'private', gateRule: null },
      { ...base, seq: 2, type: 'tool.started', kind: 'edit', name: 'Write', title: '편집', input: '',
        toolCallId: 'x', paths: [], parentToolCallId: null, subagentLabel: null },
      { ...base, seq: 3, type: 'approval.requested', approvalId: '0', toolCallId: 'x', kind: 'file-change',
        toolName: 'Write', title: '파일 편집', detail: 'private', changes: [], allowed: ['deny'], gateRules: ['G-03'] },
      { ...base, seq: 4, type: 'session.exited', reason: 'crash', exitCode: 1, signal: null },
    ];
    for (const event of events) await aggregator.accept(event);
    expect(items).toMatchObject([{ kind: 'tool', status: 'interrupted' }, { kind: 'approval', outcome: 'expired' }]);
    expect(JSON.stringify(items)).not.toContain('private');
  });

  it('decidedBy: full-access 승인 항목을 정상 저장하고, 영구 스키마 오류가 후속 대화를 막지 않는다', async () => {
    const { itemSchema } = await import('../../../src/main/chat-store/validation');
    const saved: ChatTranscriptItem[] = [];
    const aggregator = new TranscriptAggregator(async (item) => {
      if (item.kind === 'user' && item.text === 'POISON') {
        const err = new Error('schema fail');
        err.name = 'ZodError';
        throw err;
      }
      saved.push(itemSchema.parse(item));
    });

    await aggregator.accept({
      ...base, seq: 1, type: 'approval.resolved', turnId: 't1', approvalId: 'a1',
      outcome: 'allow-once', decidedBy: 'full-access',
    }, {
      ...base, seq: 0, type: 'approval.requested', turnId: 't1', approvalId: 'a1', toolCallId: null,
      kind: 'command', toolName: 'Bash', title: '명령 실행', detail: '', changes: [], allowed: ['allow-once'], gateRules: ['G-03'],
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ kind: 'approval', decidedBy: 'full-access', outcome: 'allow-once' });

    await expect(aggregator.accept({
      ...base, seq: 2, type: 'user.message', turnId: 't2', text: 'POISON', origin: 'user', attachments: [],
    })).rejects.toThrow('schema fail');

    await aggregator.accept({
      ...base, seq: 3, type: 'user.message', turnId: 't3', text: '후속 정상 메시지', origin: 'user', attachments: [],
    });
    expect(saved.some((it) => it.kind === 'user' && it.text === '후속 정상 메시지')).toBe(true);
  });
});
