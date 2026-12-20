import { describe, expect, it } from 'vitest';
import { parseCodexRecord } from '../../../src/main/transcript/codex-jsonl';

// 픽스처는 SCHEMA_NOTES.md §3 키 구조로 만든 합성 레코드다(실제 대화 기록 아님).
const T = '2026-12-11T00:00:00.000Z';
const rec = (type: string, payload: unknown): string => JSON.stringify({ timestamp: T, type, payload });

describe('codex L1 파서', () => {
  it('user·assistant 메시지를 각각 user·assistant 이벤트로 바꾸고 developer는 무시한다', () => {
    expect(parseCodexRecord(rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '질문' }] }))).toEqual({
      kind: 'events',
      events: [{ type: 'user', text: '질문', at: T }],
    });
    expect(
      parseCodexRecord(rec('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '답' }, { type: 'output_text', text: '변' }] })),
    ).toEqual({ kind: 'events', events: [{ type: 'assistant', markdown: '답\n변', at: T }] });
    expect(parseCodexRecord(rec('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'x' }] })).kind).toBe('ignored');
  });

  it('reasoning은 요약만 thinking으로 쓰고 encrypted_content는 쓰지 않는다', () => {
    const out = parseCodexRecord(
      rec('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: '요약' }], encrypted_content: 'SECRET-BLOB' }),
    );
    expect(out).toEqual({ kind: 'events', events: [{ type: 'thinking', summary: '요약', at: T }] });
    expect(JSON.stringify(out)).not.toContain('SECRET-BLOB');
    expect(parseCodexRecord(rec('response_item', { type: 'reasoning', summary: [], encrypted_content: 'x' })).kind).toBe('ignored');
  });

  it('function_call·custom_tool_call과 출력이 tool·toolResult가 된다', () => {
    expect(
      parseCodexRecord(rec('response_item', { type: 'function_call', name: 'shell', call_id: 'call_1', arguments: '{"command":"npm test"}' })),
    ).toEqual({ kind: 'events', events: [{ type: 'tool', callId: 'call_1', name: 'shell', summary: 'npm test', at: T }] });
    expect(
      parseCodexRecord(rec('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'call_2', input: '*** Begin Patch\n...' })),
    ).toEqual({ kind: 'events', events: [{ type: 'tool', callId: 'call_2', name: 'apply_patch', summary: '*** Begin Patch ...', at: T }] });
    expect(parseCodexRecord(rec('response_item', { type: 'function_call_output', call_id: 'call_1', output: '통과\n끝' }))).toEqual({
      kind: 'events',
      events: [{ type: 'toolResult', callId: 'call_1', isError: false, summary: '통과 끝', at: T }],
    });
    expect(parseCodexRecord(rec('response_item', { type: 'custom_tool_call_output', call_id: 'call_2', output: 'ok' })).kind).toBe('events');
  });

  it('arguments가 JSON이 아니면 원문 1줄로 요약한다', () => {
    const out = parseCodexRecord(rec('response_item', { type: 'function_call', name: 'shell', call_id: 'c', arguments: 'not json' }));
    expect(out).toEqual({ kind: 'events', events: [{ type: 'tool', callId: 'c', name: 'shell', summary: 'not json', at: T }] });
  });

  it('task_started·task_complete는 턴 경계, turn_context는 모델·effort 관찰이다', () => {
    expect(parseCodexRecord(rec('event_msg', { type: 'task_started', turn_id: 't' }))).toEqual({
      kind: 'events',
      events: [{ type: 'turnBoundary', phase: 'start', at: T }],
    });
    expect(parseCodexRecord(rec('event_msg', { type: 'task_complete', turn_id: 't' }))).toEqual({
      kind: 'events',
      events: [{ type: 'turnBoundary', phase: 'end', at: T }],
    });
    expect(parseCodexRecord(rec('turn_context', { model: 'gpt-6-astra', effort: 'xhigh', cwd: 'C:/w' }))).toEqual({
      kind: 'events',
      events: [{ type: 'modelObserved', model: 'gpt-6-astra', effort: 'xhigh', at: T }],
    });
  });

  it('session_meta·token_count·world_state·모르는 유형은 ignored다', () => {
    expect(parseCodexRecord(rec('session_meta', { id: 'u', cwd: 'C:/w' })).kind).toBe('ignored');
    expect(parseCodexRecord(rec('event_msg', { type: 'token_count' })).kind).toBe('ignored');
    expect(parseCodexRecord(rec('world_state', {})).kind).toBe('ignored');
    expect(parseCodexRecord(rec('future_type', {})).kind).toBe('ignored');
  });

  it('깨진 JSON·type 없음·payload 없음은 malformed다', () => {
    expect(parseCodexRecord('{"type":').kind).toBe('malformed');
    expect(parseCodexRecord(JSON.stringify({ timestamp: T, payload: {} })).kind).toBe('malformed');
    expect(parseCodexRecord(JSON.stringify({ timestamp: T, type: 'response_item' })).kind).toBe('malformed');
  });
});
