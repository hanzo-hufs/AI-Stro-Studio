import { describe, expect, it } from 'vitest';
import { parseClaudeRecord } from '../../../src/main/transcript/claude-jsonl';
import { toContractResult } from '../../../src/main/transcript/types';

// 픽스처는 SCHEMA_NOTES.md §2 키 구조로 만든 합성 레코드다(실제 대화 기록 아님).
const T = '2026-12-11T00:00:00.000Z';
const line = (o: unknown): string => JSON.stringify(o);

describe('claude L1 파서', () => {
  it('문자열 content의 user 레코드를 user 이벤트로 바꾼다', () => {
    const out = parseClaudeRecord(line({ type: 'user', timestamp: T, message: { role: 'user', content: '안녕 한글 테스트' } }));
    expect(out).toEqual({ kind: 'events', events: [{ type: 'user', text: '안녕 한글 테스트', at: T }] });
  });

  it('isMeta user 레코드는 무시한다', () => {
    const out = parseClaudeRecord(line({ type: 'user', isMeta: true, timestamp: T, message: { role: 'user', content: 'x' } }));
    expect(out.kind).toBe('ignored');
  });

  it('tool_result를 toolResult 이벤트로, 오류 여부와 1줄 요약을 담는다', () => {
    const out = parseClaudeRecord(
      line({
        type: 'user',
        timestamp: T,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: '첫 줄\n둘째 줄' }] },
      }),
    );
    expect(out).toEqual({
      kind: 'events',
      events: [{ type: 'toolResult', callId: 'toolu_1', isError: true, summary: '첫 줄 둘째 줄', at: T }],
    });
  });

  it('assistant의 text·thinking·tool_use와 모델, 응답 끝 경계를 순서대로 만든다', () => {
    const out = parseClaudeRecord(
      line({
        type: 'assistant',
        timestamp: T,
        message: {
          model: 'claude-opus-5-5',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [
            { type: 'thinking', thinking: '생각' },
            { type: 'text', text: '# 답변' },
            { type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'npm test', description: '테스트' } },
          ],
        },
      }),
    );
    expect(out).toEqual({
      kind: 'events',
      events: [
        { type: 'modelObserved', model: 'claude-opus-5-5', effort: null, at: T },
        { type: 'thinking', summary: '생각', at: T },
        { type: 'assistant', markdown: '# 답변', at: T },
        { type: 'tool', callId: 'toolu_2', name: 'Bash', summary: 'npm test', at: T },
        { type: 'turnBoundary', phase: 'end', at: T },
      ],
    });
  });

  it('합성 모델(<synthetic>)은 modelObserved로 내지 않는다', () => {
    const out = parseClaudeRecord(
      line({ type: 'assistant', timestamp: T, message: { model: '<synthetic>', content: [{ type: 'text', text: 'a' }] } }),
    );
    expect(out).toEqual({ kind: 'events', events: [{ type: 'assistant', markdown: 'a', at: T }] });
  });

  it('system 레코드는 level을 매핑하고 모르는 level은 info로 둔다', () => {
    expect(parseClaudeRecord(line({ type: 'system', subtype: 'api_error', level: 'error', content: 'API 오류', timestamp: T }))).toEqual({
      kind: 'events',
      events: [{ type: 'system', level: 'error', text: 'API 오류', at: T }],
    });
    const info = parseClaudeRecord(line({ type: 'system', subtype: 'informational', level: 'suggestion', content: '알림', timestamp: T }));
    expect(info).toEqual({ kind: 'events', events: [{ type: 'system', level: 'info', text: '알림', at: T }] });
  });

  it('가독성 뷰에 쓰지 않는 유형과 모르는 유형은 ignored, 계약 parse는 null이다', () => {
    for (const type of ['attachment', 'api-request', 'custom-title', 'queue-operation', 'brand-new-type']) {
      const out = parseClaudeRecord(line({ type, timestamp: T }));
      expect(out.kind).toBe('ignored');
      expect(toContractResult(out)).toBeNull();
    }
  });

  it('깨진 JSON·type 없음·message 없는 대화 레코드는 malformed이며 예외를 던지지 않는다', () => {
    expect(parseClaudeRecord('{"type":"user","mess').kind).toBe('malformed');
    expect(parseClaudeRecord('[1,2]').kind).toBe('malformed');
    expect(parseClaudeRecord(line({ timestamp: T })).kind).toBe('malformed');
    expect(parseClaudeRecord(line({ type: 'assistant', timestamp: T })).kind).toBe('malformed');
  });

  it('빈 줄은 ignored다', () => {
    expect(parseClaudeRecord('   ').kind).toBe('ignored');
  });
});
