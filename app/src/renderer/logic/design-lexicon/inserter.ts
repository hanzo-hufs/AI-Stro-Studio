/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 프롬프트 삽입기 & 한국어 조사 보정기.
 *
 * - `fixKoreanParticle`: `labelKo`의 마지막 한글 음절 받침 유무와 ㄹ받침 예외(`으로/로`)를
 *   반영해 `을↔를`, `이↔가`, `은↔는`, `과↔와`, `으로↔로`를 자동 보정한다.
 * - `applyLexiconTerm`: `'replace'`(키워드 자연 치환) 및 `'append'`(문장/커서 끝 추가) 지원.
 */
import type {
  AppliedLexiconTerm,
  LexiconInsertMode,
  LexiconMatch,
  LexiconTerm,
} from './types';

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;
const JONGSEONG_COUNT = 28;
const RIEUL_JONGSEONG = 8;

interface BatchimInfo {
  readonly hasBatchim: boolean;
  readonly isRieul: boolean;
}

function inspectLastHangulBatchim(labelKo: string): BatchimInfo | null {
  for (let i = labelKo.length - 1; i >= 0; i -= 1) {
    const code = labelKo.charCodeAt(i);
    if (code >= HANGUL_BASE && code <= HANGUL_END) {
      const jong = (code - HANGUL_BASE) % JONGSEONG_COUNT;
      return {
        hasBatchim: jong !== 0,
        isRieul: jong === RIEUL_JONGSEONG,
      };
    }
  }
  return null;
}

/**
 * 용어 한글명(`labelKo`)의 마지막 한글 음절 받침에 맞게 한국어 조사를 자동 보정한다.
 * - `을↔를`, `이↔가`, `은↔는`, `과↔와`, `으로↔로`(ㄹ받침은 `로`) 보정
 * - `에`, `에서`, `도`, `만`, `의`, `처럼`, `같이`, `부터`, `까지` 등은 원형 유지
 */
export function fixKoreanParticle(labelKo: string, particle: string): string {
  if (!particle) return '';

  const info = inspectLastHangulBatchim(labelKo);
  if (info === null) return particle;

  switch (particle) {
    case '을':
    case '를':
      return info.hasBatchim ? '을' : '를';
    case '이':
    case '가':
      return info.hasBatchim ? '이' : '가';
    case '은':
    case '는':
      return info.hasBatchim ? '은' : '는';
    case '과':
    case '와':
      return info.hasBatchim ? '과' : '와';
    case '으로':
    case '로':
      return info.hasBatchim && !info.isRieul ? '으로' : '로';
    default:
      return particle;
  }
}

/**
 * 선택된 디자인 용어를 입력 텍스트에 자연스럽게 삽입한다.
 * - `mode === 'replace'` (기본): `match.stemStart ~ match.tokenEnd`를
 *   `${term.promptPhrase}${fixedParticle}`로 치환한다.
 * - `mode === 'append'`: 지정 커서(생략 시 문장 끝)에 공백을 정돈해 `term.promptPhrase`를 덧붙인다.
 */
export function applyLexiconTerm(
  text: string,
  match: LexiconMatch,
  term: LexiconTerm,
  mode: LexiconInsertMode = 'replace',
  cursor?: number,
): AppliedLexiconTerm {
  if (mode === 'append') {
    const insertPos =
      cursor !== undefined && Number.isFinite(cursor)
        ? Math.max(0, Math.min(text.length, Math.floor(cursor)))
        : text.length;

    const before = text.slice(0, insertPos);
    const after = text.slice(insertPos);
    const needLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const needTrailingSpace = after.length > 0 && !/^\s/.test(after);

    const inserted = `${needLeadingSpace ? ' ' : ''}${term.promptPhrase}${needTrailingSpace ? ' ' : ''}`;
    const nextText = `${before}${inserted}${after}`;
    const nextCursor = before.length + (needLeadingSpace ? 1 : 0) + term.promptPhrase.length;

    return {
      text: nextText,
      cursor: nextCursor,
    };
  }

  const start = Math.max(0, Math.min(text.length, match.stemStart));
  const end = Math.max(start, Math.min(text.length, match.tokenEnd));
  const fixedParticle = fixKoreanParticle(term.labelKo, match.particle);
  const inserted = `${term.promptPhrase}${fixedParticle}`;
  const nextText = `${text.slice(0, start)}${inserted}${text.slice(end)}`;

  return {
    text: nextText,
    cursor: start + inserted.length,
  };
}
