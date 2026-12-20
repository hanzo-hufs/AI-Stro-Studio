import { describe, expect, it } from 'vitest';
import { AnsiFallbackParser, stripAnsi } from '../../../src/main/transcript/ansi-fallback';

const T = '2026-12-11T00:00:00.000Z';

describe('ANSI 제거', () => {
  it('CSI 색상·커서 이동, OSC 제목, 문자셋 전환을 지운다', () => {
    expect(stripAnsi('\x1b[1;32m초록\x1b[0m \x1b[2K\x1b[3A끝')).toBe('초록 끝');
    expect(stripAnsi('\x1b]0;제목\x07본문')).toBe('본문');
    expect(stripAnsi('\x1b]8;;http://x\x1b\\링크\x1b]8;;\x1b\\')).toBe('링크');
    expect(stripAnsi('\x1b(B가\x1b7나\x1b8')).toBe('가나');
  });
});

describe('L2 ANSI 폴백 파서', () => {
  it('완결된 줄을 모아 flush 때 assistant 블록 하나로 낸다(한글 유지)', () => {
    const p = new AnsiFallbackParser();
    p.feed('\x1b[33m첫 줄\x1b[0m\r\n둘째 ');
    p.feed('줄\n');
    expect(p.flush(T)).toEqual([{ type: 'assistant', markdown: '첫 줄\n둘째 줄', at: T }]);
    expect(p.flush(T)).toEqual([]);
  });

  it('캐리지 리턴 덮어쓰기와 백스페이스를 반영한다', () => {
    const p = new AnsiFallbackParser();
    p.feed('진행 10%\r진행 100%\n');
    p.feed('abc\b\bX\n');
    expect(p.flush(T)).toEqual([{ type: 'assistant', markdown: '진행 100%\naX', at: T }]);
  });

  it('TUI 테두리 문자·빈 줄·글자 없는 줄을 버리고 같은 줄 반복(재그리기)은 한 번만 남긴다', () => {
    const p = new AnsiFallbackParser();
    p.feed('╭──────╮\n│ 내용 │\n│ 내용 │\n╰──────╯\n\n⠋ ⠙\n');
    expect(p.flush(T)).toEqual([{ type: 'assistant', markdown: '내용', at: T }]);
  });

  it('개행 없는 마지막 줄(입력 프롬프트)은 flush에 넣지 않는다', () => {
    const p = new AnsiFallbackParser();
    p.feed('결과\n> ');
    expect(p.flush(T)).toEqual([{ type: 'assistant', markdown: '결과', at: T }]);
  });

  it('개행 없는 한 줄은 maxLineChars에서 자른다(메모리 상한)', () => {
    const p = new AnsiFallbackParser({ maxLineChars: 5 });
    p.feed('abcdefghij\n');
    expect(p.flush('t')).toEqual([{ type: 'assistant', markdown: 'abcde', at: 't' }]);
  });

  it('보관 줄 수 상한을 넘으면 오래된 줄부터 버린다', () => {
    const p = new AnsiFallbackParser({ maxLines: 3 });
    p.feed('a1\na2\na3\na4\na5\n');
    expect(p.flush(T)).toEqual([{ type: 'assistant', markdown: 'a3\na4\na5', at: T }]);
  });
});
