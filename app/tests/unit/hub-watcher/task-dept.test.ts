/**
 * TASK-097 REQ-1: 지시서 머리 필드 `담당 부서`를 읽어 `task.issued`의 선택 필드 `dept`로 낸다(없으면 키 자체가 없다).
 * 대상: app/src/main/hub-watcher/task-parser.ts `parseTask`. 기존 파서 시험은 수정하지 않고 이 파일에만 추가한다.
 */
import { describe, expect, it } from 'vitest';
import { parseTask } from '../../../src/main/hub-watcher/task-parser';

function task(extraHeader: string, body = ''): string {
  return [
    '# 지시서: [TASK-097] 시험용',
    '',
    '- **작업 ID:** `TASK-097`',
    '- **작업 크기:** `M`',
    '- **의존 등급:** `D0`',
    ...(extraHeader === '' ? [] : [extraHeader]),
    '- **참조 계약:** `해당 없음`',
    '',
    '---',
    '',
    '## 1. 배경',
    body,
  ].join('\n');
}

function dept(extraHeader: string, body = ''): string | undefined {
  const parsed = parseTask(task(extraHeader, body), 'claude', 'TASK-097');
  expect(parsed).not.toBeNull();
  return (parsed!.event as { dept?: string }).dept;
}

describe('REQ-1 `담당 부서` 파싱', () => {
  it('백틱 + 기울임 괄호 설명이 붙은 형태에서 첫 토큰(부서 이름)만', () => {
    expect(dept('- **담당 부서:** `UI 개발팀` *(사유: 화면 작업)*')).toBe('UI 개발팀');
  });

  it('꾸밈 없는 값 · 굵게 · 괄호 설명 · 콜론이 굵은 글씨 안에 있는 표기', () => {
    expect(dept('- **담당 부서:** UI 개발팀')).toBe('UI 개발팀');
    expect(dept('- **담당 부서:** **UI 개발팀**')).toBe('UI 개발팀');
    expect(dept('- **담당 부서:** UI 개발팀 (화면 담당)')).toBe('UI 개발팀');
    expect(dept('- **담당 부서:** UI 개발팀 *(사유)*')).toBe('UI 개발팀');
    expect(dept('- **담당 부서**: `코어 개발팀`')).toBe('코어 개발팀');
    expect(dept('  - **담당 부서:**   `QA팀`   ')).toBe('QA팀');
  });

  it('줄이 없거나 값이 비어 있거나 "해당 없음"이면 dept 키 자체가 없다', () => {
    for (const header of ['', '- **담당 부서:**', '- **담당 부서:** ``', '- **담당 부서:** 해당 없음', '- **담당 부서:** `해당 없음` *(기본 배정)*', '- **담당 부서:** 없음', '- **담당 부서:** *(미정)*']) {
      const parsed = parseTask(task(header), 'claude', 'TASK-097')!;
      expect('dept' in parsed.event, JSON.stringify(header)).toBe(false);
    }
  });

  it('머리 필드가 아닌 본문 문장·코드 블록·인용·두 번 적힌 필드는 읽지 않는다', () => {
    const header = '';
    expect(dept(header, '- **담당 부서:** `UI 개발팀`')).toBeUndefined();
    expect(dept(header, '담당 부서: UI 개발팀')).toBeUndefined();
    expect(dept(header, '```\n- **담당 부서:** `UI 개발팀`\n```')).toBeUndefined();
    expect(dept(header, '> - **담당 부서:** `UI 개발팀`')).toBeUndefined();
    // 같은 필드가 머리에 두 번 있으면 모호하므로 부서 지정을 무시한다(기존 중복 필드 처리와 같음).
    expect(dept('- **담당 부서:** `UI 개발팀`\n- **담당 부서:** `코어 개발팀`')).toBeUndefined();
  });

  it('머리 구간 안의 코드 블록·인용에 적힌 필드도 읽지 않는다(머리 필드는 일반 줄만)', () => {
    const withHeaderLine = (line: string) => [
      '# 지시서: [TASK-097] 시험용', '', '- **작업 ID:** `TASK-097`', '- **작업 크기:** `M`', '- **의존 등급:** `D0`', ...line.split('\n'), '', '## 1. 배경', '',
    ].join('\n');
    for (const block of ['```\n- **담당 부서:** `UI 개발팀`\n```', '> - **담당 부서:** `UI 개발팀`', '    - **담당 부서:** `UI 개발팀`', '~~~\n- **담당 부서:** `UI 개발팀`\n~~~']) {
      const parsed = parseTask(withHeaderLine(block), 'claude', 'TASK-097')!;
      expect('dept' in parsed.event, JSON.stringify(block)).toBe(false);
    }
    // 대조: 같은 줄이 일반 머리 줄이면 읽는다.
    expect((parseTask(withHeaderLine('- **담당 부서:** `UI 개발팀`'), 'claude', 'TASK-097')!.event as { dept?: string }).dept).toBe('UI 개발팀');
  });

  it('너무 길거나 제어·서식 문자(줄 구분·제로폭 등)가 든 값은 지정 없음으로 본다', () => {
    const odd = [`- **담당 부서:** \`${'가'.repeat(121)}\``, '- **담당 부서:** `UI​개발팀`', '- **담당 부서:** `UI 개발팀`', '- **담당 부서:** `UI\u0007개발팀`', '- **담당 부서:** `UI‮개발팀`'];
    for (const header of odd) expect(dept(header), JSON.stringify(header)).toBeUndefined();
    expect(dept(`- **담당 부서:** \`${'가'.repeat(120)}\``)).toBe('가'.repeat(120));
  });

  it('공백이 아주 긴 한 줄도 빠르게 끝난다(이차 시간 방지)', () => {
    const started = Date.now();
    // 값은 앞 256자만 읽으므로 `A`로 끝난다(값 자체보다 "빨리 끝나는가"가 이 시험의 요점).
    expect(dept(`- **담당 부서:** A${' '.repeat(200_000)}B`)).toBe('A');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('담당 부서가 없으면 제목만 추가한다', () => {
    const parsed = parseTask(task(''), 'claude', 'TASK-097')!;
    expect(parsed.event).toStrictEqual({ type: 'task.issued', ai: 'claude', taskId: 'TASK-097', size: 'M', dep: 'D0', recommendedModel: null, contracts: [], title: '시험용' });
  });

  it('dept가 있어도 다른 필드는 그대로', () => {
    const parsed = parseTask(task('- **담당 부서:** `UI 개발팀`'), 'claude', 'TASK-097')!;
    expect(parsed.event).toStrictEqual({ type: 'task.issued', ai: 'claude', taskId: 'TASK-097', size: 'M', dep: 'D0', recommendedModel: null, contracts: [], dept: 'UI 개발팀', title: '시험용' });
  });
});
