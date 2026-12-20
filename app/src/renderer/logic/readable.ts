/**
 * 대화 화면 보조 판정(순수 함수).
 */

import type { ModelSwitchStatePayload } from '../../../contracts/ipc-channels';
import type { SessionState } from '../../../contracts/hub-events';
import type { ChatViewItem } from './chat-stream';

const NANOBANANA_RE = /nano[\s_-]?banana/i;
const HTTP_503_RE = /(^|\D)503(\D|$)/;

/** NanoBanana(이미지 생성) 503 서버 혼잡 → 원클릭 재시도 배너 대상. 오류 알림·실패한 도구만 본다. */
export function isNanoBanana503(item: ChatViewItem): boolean {
  let text: string;
  if (item.kind === 'notice' && item.level === 'error') text = item.text;
  else if (item.kind === 'tool' && item.status === 'failed') text = `${item.name} ${item.output}`;
  else return false;
  return NANOBANANA_RE.test(text) && HTTP_503_RE.test(text);
}

export function needsSwitchApproval(payload: ModelSwitchStatePayload): boolean {
  return payload.status === 'awaiting-approval';
}

export type Tone = 'run' | 'done' | 'warn' | 'err' | 'muted' | 'accent';

export const SESSION_STATE_VIEW: Readonly<Record<SessionState, { readonly label: string; readonly tone: Tone }>> = {
  STARTING: { label: '시작 중', tone: 'muted' },
  IDLE_PROMPT: { label: '입력 대기', tone: 'done' },
  BUSY: { label: '작업 중', tone: 'run' },
  AWAITING_USER_TUI: { label: '사용자 응답 필요', tone: 'warn' },
  PAUSED: { label: '일시 정지', tone: 'muted' },
  SWITCHING_MODEL: { label: '모델 전환 중', tone: 'accent' },
  EXITED: { label: '종료됨', tone: 'err' },
};

// BiDi 재정렬(U+202A~202E, U+2066~2069), 방향 표시(U+200E/200F, U+061C), 기타 C0/C1 제어 문자(줄바꿈·탭 제외).
// eslint-disable-next-line no-control-regex
const UNSAFE_DISPLAY_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * AI 영향 텍스트(승인 근거·보낼 문구)를 표시용으로 정화: 문구 위장에 쓰이는 제어·BiDi 문자를 U+FFFD로 드러내고 길이를 제한한다.
 * React 텍스트 노드로만 그리므로 XSS와는 무관하며, 사람이 읽는 승인 판단의 무결성을 위한 것이다.
 */
export function sanitizeDisplayText(text: string, maxChars: number): string {
  const cleaned = text.replace(UNSAFE_DISPLAY_CHARS, '\uFFFD');
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}… (${(cleaned.length - maxChars).toLocaleString('ko-KR')}자 생략)`;
}
