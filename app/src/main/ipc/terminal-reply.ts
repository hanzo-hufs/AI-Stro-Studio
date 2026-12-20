/**
 * DEC-33 ②: 렌더러 xterm이 자동으로 내는 단말 질의 응답만 'terminal-reply'로 통과시킨다.
 * 허용: DA1 `ESC[?…c`, DA2 `ESC[>…c`, CPR `ESC[r;cR`, DECXCPR `ESC[?r;c(;p)R`, DSR 상태 `ESC[0n`.
 * 응답 여러 개가 붙어 온 경우는 허용하되, 그 밖의 문자는 한 글자도 섞일 수 없다.
 */
export const MAX_TERMINAL_REPLY_CHARS = 64;

const REPLY = String.raw`\x1b\[(?:\?\d{1,4}(?:;\d{1,4}){0,15}c|>\d{1,4}(?:;\d{1,6}){0,4}c|\d{1,5};\d{1,5}R|\?\d{1,5};\d{1,5}(?:;\d{1,3})?R|0n)`;
const STRICT_REPLY = new RegExp(`^(?:${REPLY})+$`);

export function isStrictTerminalReply(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TERMINAL_REPLY_CHARS && STRICT_REPLY.test(value);
}

/**
 * 터미널 초점 보고: CLI(또는 ConPTY)가 초점 추적(`ESC[?1004h`)을 켜면 xterm이 초점이 들어올 때 `ESC[I`,
 * 나갈 때 `ESC[O`를 스스로 보낸다. 사용자가 친 글자가 아니므로 사용자 활동·"작업 중" 판정에서 뺀다.
 * 그 밖의 문자가 한 글자라도 섞이면 초점 보고로 보지 않는다.
 */
const FOCUS_REPORT = /^(?:\x1b\[[IO]){1,8}$/;

export function isTerminalFocusReport(value: unknown): value is string {
  return typeof value === 'string' && FOCUS_REPORT.test(value);
}
