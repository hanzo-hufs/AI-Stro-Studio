import { describe, expect, it } from 'vitest';
import { parseTask, parseTaskTitle } from '../../../src/main/hub-watcher/task-parser';

describe('TASK-151 작업 제목', () => {
  const id = 'TASK-132';
  const fields = ['- **작업 ID:** TASK-132', '- **작업 크기:** M', '- **의존 등급:** D0'];

  it('첫 H1의 작업 ID와 마크다운 표식을 걷어내고 제어문자와 BiDi를 제거한다', () => {
    const heading = '# **지시서:** [TASK-132] — **한 줄**' + '\t' + '\x60요약\x60 \u202E\u0007 · 안정화';
    expect(parseTaskTitle([heading, '# 뒤의 제목'], id)).toBe('한 줄 요약 · 안정화');
    expect(parseTask([heading, ...fields].join('\n'), 'codex', id)?.event.title).toBe('한 줄 요약 · 안정화');
    expect(parseTaskTitle(['# TASK-132: 실제 제목'], id)).toBe('실제 제목');
  });

  it('코드펜스와 제목 없는 지시서는 투영하지 않으며 유니코드 기준 80자를 지킨다', () => {
    for (const heading of [[], ['# 지시서: [TASK-132]'], ['~~~md', '# 가짜 제목', '~~~']]) {
      expect(parseTask([...heading, ...fields, '## 본문'].join('\n'), 'codex', id)?.event).not.toHaveProperty('title');
    }
    expect(parseTaskTitle(['# ' + '🧩'.repeat(81)], id)).toBe('🧩'.repeat(79) + '…');
  });
});

describe('사용자 지정 배정 머리말', () => {
  const parse = (header: string, body = '') => parseTask([
    '# 지시서', '- **작업 ID:** TASK-132', '- **작업 크기:** M', '- **의존 등급:** D0',
    header, '---', '## 본문', body,
  ].join('\n'), 'claude', 'TASK-132');

  it.each(['사용자 지정', '`사용자 지정`'])('머리말 %s를 내부 메타데이터에만 기록한다', value => {
    const result = parse(`- **배정 방식:** ${value}`);
    expect(result?.assignmentMode).toBe('user-pinned');
    expect(result?.event).not.toHaveProperty('assignmentMode');
  });

  it('본문과 중복 머리말은 지정으로 인정하지 않는다', () => {
    const field = '- **배정 방식:** 사용자 지정';
    expect(parse('', field)?.assignmentMode).toBeUndefined();
    expect(parse(`${field}\n${field}`)?.assignmentMode).toBeUndefined();
  });
});
