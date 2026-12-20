import { describe, expect, it } from 'vitest';
import { parseCodexRecord } from '../../../src/main/transcript/codex-jsonl';

// TASK-017 §4-3 보완(TASK-019 REQ-3). 픽스처는 SCHEMA_NOTES.md §3 키 구조로 만든 합성 레코드다(실제 대화 기록 아님).
const T = '2026-12-11T00:00:00.000Z';
const rec = (type: string, payload: unknown): string => JSON.stringify({ timestamp: T, type, payload });
const result = (payload: Record<string, unknown>) => {
  const out = parseCodexRecord(rec('response_item', { type: 'function_call_output', call_id: 'c1', ...payload }));
  if (out.kind !== 'events') throw new Error(`events가 아님: ${out.kind}`);
  const event = out.events[0];
  if (event?.type !== 'toolResult') throw new Error('toolResult가 아님');
  return event;
};

describe('codex 도구 결과 실패 판정', () => {
  it('출력 JSON의 metadata.exit_code·exit_code가 0이 아니면 isError', () => {
    expect(result({ output: JSON.stringify({ output: 'npm ERR! 실패', metadata: { exit_code: 1, duration_seconds: 0.4 } }) })).toMatchObject({ isError: true, summary: 'npm ERR! 실패' });
    expect(result({ output: { output: 'x', exit_code: 2 } }).isError).toBe(true);
    expect(result({ output: JSON.stringify({ output: '통과', metadata: { exit_code: 0 } }) })).toMatchObject({ isError: false, summary: '통과' });
  });

  it('오류 페이로드(error · success:false · status failed)는 isError', () => {
    expect(result({ output: { error: 'permission denied' } }).isError).toBe(true);
    expect(result({ output: 'ok', success: false }).isError).toBe(true);
    expect(result({ output: 'ok', status: 'failed' }).isError).toBe(true);
    expect(result({ output: JSON.stringify({ success: false, output: '거부됨' }) })).toMatchObject({ isError: true, summary: '거부됨' });
  });

  it('텍스트 형식 출력의 "Exit code: N"(N≠0)도 실패로 본다', () => {
    expect(result({ output: 'Exit code: 127\nWall time: 0.1 seconds\nOutput:\nnot found' }).isError).toBe(true);
    expect(result({ output: 'Exit code: 0\nWall time: 0.1 seconds\nOutput:\nok' }).isError).toBe(false);
    expect(result({ output: '평범한 출력 Exit code: 1 문장 중간' }).isError).toBe(false);
  });

  it('custom_tool_call_output도 같은 규칙을 따른다', () => {
    const out = parseCodexRecord(rec('response_item', { type: 'custom_tool_call_output', call_id: 'c2', output: JSON.stringify({ output: 'patch rejected', metadata: { exit_code: 1 } }) }));
    expect(out).toEqual({ kind: 'events', events: [{ type: 'toolResult', callId: 'c2', isError: true, summary: 'patch rejected', at: T }] });
  });
});

describe('codex 비텍스트 첨부 요약', () => {
  it('사용자 메시지의 이미지·파일 첨부를 개수로 요약해 텍스트 뒤에 붙인다(본문 데이터는 넣지 않음)', () => {
    const out = parseCodexRecord(rec('response_item', {
      type: 'message', role: 'user',
      content: [{ type: 'input_text', text: '이 화면 봐줘' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' }, { type: 'input_image', image_url: 'data:image/png;base64,BBBB' }],
    }));
    expect(out).toEqual({ kind: 'events', events: [{ type: 'user', text: '이 화면 봐줘\n[이미지 첨부 2개]', at: T }] });
    expect(JSON.stringify(out)).not.toContain('base64');
  });

  it('텍스트 없이 첨부만 있어도 사라지지 않고 요약으로 남는다', () => {
    expect(parseCodexRecord(rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_file', file_id: 'f1' }] }))).toEqual({
      kind: 'events',
      events: [{ type: 'user', text: '[파일 첨부 1개]', at: T }],
    });
  });

  it('어시스턴트의 비텍스트 출력도 개수로 요약한다', () => {
    expect(parseCodexRecord(rec('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '완료' }, { type: 'output_image', image_url: 'x' }] }))).toEqual({
      kind: 'events',
      events: [{ type: 'assistant', markdown: '완료\n[이미지 첨부 1개]', at: T }],
    });
  });
});
