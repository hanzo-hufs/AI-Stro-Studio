import type { ReadableTurnEvent } from '../../../contracts/cli-adapter';

/**
 * L2 폴백: PTY 원본 출력에서 ANSI 제어열을 지우고 완결된 줄을 모아 assistant 블록으로 낸다.
 * L1(구조화 기록)이 없거나 깨졌을 때, 그리고 agy(본문이 protobuf BLOB)일 때 쓴다(DEC-28 ⑤).
 * 화면 재그리기 때문에 정확한 턴 구분은 불가능하므로 "유휴 시점(flush) 단위 블록"으로만 낸다.
 */

// CSI · OSC(BEL 또는 ST 종료) · DCS/SOS/PM/APC · 문자셋 지정 · 단일 ESC 명령 순서로 지운다.
const ANSI_PATTERN =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[()*+][0-9A-Za-z]|\x1b[@-Z\\-_]|\x1b[78=>]/g;
const BOX_DRAWING = /[─-╿▀-▟]/g;
const CONTROL_CHARS = /[\x00-\x07\x0b-\x1f\x7f]/g;
const HAS_CONTENT = /[\p{L}\p{N}]/u;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

export interface AnsiFallbackOptions {
  /** flush 전까지 보관할 최대 줄 수(넘으면 오래된 줄부터 버림). */
  readonly maxLines?: number;
  /** 개행 없는 한 줄의 최대 글자 수(넘는 부분은 버림). */
  readonly maxLineChars?: number;
}

export class AnsiFallbackParser {
  private current = '';
  private lines: string[] = [];
  private lastCommitted: string | null = null;
  private readonly maxLines: number;
  private readonly maxLineChars: number;

  constructor(options: AnsiFallbackOptions = {}) {
    this.maxLines = options.maxLines ?? 500;
    this.maxLineChars = options.maxLineChars ?? 16 * 1024;
  }

  feed(chunk: string): void {
    const text = stripAnsi(chunk);
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\n') {
        this.commit();
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') continue; // CRLF → 다음 \n에서 커밋
        this.current = ''; // 단독 CR: 같은 줄 덮어쓰기
      } else if (ch === '\b') {
        this.current = Array.from(this.current).slice(0, -1).join('');
      } else if (ch !== undefined && this.current.length < this.maxLineChars) {
        this.current += ch;
      }
    }
  }

  /** 유휴 시점에 모인 줄을 assistant 블록 하나로 낸다. 개행 없는 마지막 줄(입력 프롬프트)은 남겨 둔다. */
  flush(at: string): ReadableTurnEvent[] {
    if (this.lines.length === 0) return [];
    const markdown = this.lines.join('\n');
    this.lines = [];
    return [{ type: 'assistant', markdown, at }];
  }

  private commit(): void {
    const cleaned = this.current.replace(BOX_DRAWING, ' ').replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim();
    this.current = '';
    if (cleaned === '' || !HAS_CONTENT.test(cleaned) || cleaned === this.lastCommitted) return;
    this.lastCommitted = cleaned;
    this.lines.push(cleaned);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
  }
}
