import type { PromptDetection } from '../../../contracts/cli-adapter';

/**
 * 화면 감지 패턴(ANSI 제거 후 최근 출력 꼬리에 적용).
 * 주의: 대화형 TUI 화면은 TASK-015에서 실측하지 않았다(프롬프트 실행 금지). 초기 휴리스틱이며
 * 실제 화면 캡처로 보정해야 한다. 상태 머신은 3초 무출력 확인을 함께 쓴다(C-03 HUB_TIMING).
 * 정규식에 g 플래그를 쓰지 않는다(lastIndex 상태 공유 방지).
 */

const COMMON_USER_TUI: readonly RegExp[] = [
  /\[모델 확인 게이트\]/,
  /Fact-Forcing Gate/i,
  /Terms of Service/i,
  /Choose your color scheme/i,
  /↑\/↓\s*Navigate/i,
  /\[Previous\]\s+\[Done\]/i,
  /Do you trust (?:the files in )?this (?:folder|directory|workspace)/i,
  /Do you want to (?:proceed|make this edit|create|run|allow|overwrite)/i,
  /Would you like to (?:proceed|run|allow)/i,
  /\((?:y\/n|Y\/n|y\/N)\)|\[(?:y\/n|Y\/n|y\/N)\]/,
  /❯\s*1\.\s/,
  /Press Enter to (?:confirm|continue)/i,
  /(?:승인|허용)하시겠습니까/,
];

const COMMON_QUOTA_OR_AUTH: readonly RegExp[] = [
  /usage limit/i,
  /rate limit(?:ed)?/i,
  /quota (?:exceeded|reached|exhausted)/i,
  /credit balance is too low/i,
  /out of credits/i,
  /(?:please )?run \/login/i,
  /not logged in/i,
  /authentication (?:failed|expired|required)/i,
  /(?:session|token) (?:has )?expired/i,
  /\bunauthorized\b/i,
  /사용량 한도|한도에 도달|로그인이 필요|인증이 만료/,
];

const BOXED_PROMPT = /^\s*[│|]?\s*[>❯]\s*(?:(?:Type|Ask|Message|Send|Enter|무엇|메시지|지시)[^\r\n]*)?(?:[│|]\s*)?$/m;

export const CLAUDE_DETECTION: PromptDetection = {
  idlePrompt: [BOXED_PROMPT],
  userTuiRequired: COMMON_USER_TUI,
  quotaOrAuth: COMMON_QUOTA_OR_AUTH,
};

export const CODEX_DETECTION: PromptDetection = {
  idlePrompt: [/^\s*›\s?/m],
  userTuiRequired: COMMON_USER_TUI,
  quotaOrAuth: COMMON_QUOTA_OR_AUTH,
};

/** agy 1.5.29 실측: 입력 대기 화면 하단에 "? for shortcuts" 안내가 보인다(TASK-021, DEC-35). */
const AGY_SHORTCUTS_HINT = /\?\s+for\s+shortcuts/i;

export const AGY_DETECTION: PromptDetection = {
  idlePrompt: [BOXED_PROMPT, AGY_SHORTCUTS_HINT],
  userTuiRequired: COMMON_USER_TUI,
  quotaOrAuth: COMMON_QUOTA_OR_AUTH,
};

/** GitHub Copilot CLI 1.0.125 실측 기반 기본 프롬프트 감지. */
export const COPILOT_DETECTION: PromptDetection = {
  idlePrompt: [BOXED_PROMPT, /^\s*›\s?/m],
  userTuiRequired: COMMON_USER_TUI,
  quotaOrAuth: COMMON_QUOTA_OR_AUTH,
};
