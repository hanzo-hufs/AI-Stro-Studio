/**
 * 한글 IME 안전 입력 가드.
 * compositionstart~compositionend 사이(또는 keydown.isComposing / keyCode 229)의 Enter는
 * 조합 확정용이므로 전송하지 않는다 → 중복 전송 방지.
 * 전송 페이로드의 source는 항상 'user'(C-02 보안 규칙).
 */

import type { IpcSendMap } from '../../../contracts/ipc-channels';

export interface ImeKeyLike {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface ImeGuard {
  compositionStart(): void;
  compositionEnd(): void;
  isComposing(): boolean;
  shouldSubmit(event: ImeKeyLike): boolean;
}

const IME_PROCESS_KEYCODE = 229;

export function createImeGuard(): ImeGuard {
  let composing = false;
  return {
    compositionStart() {
      composing = true;
    },
    compositionEnd() {
      composing = false;
    },
    isComposing() {
      return composing;
    },
    shouldSubmit(event) {
      if (event.key !== 'Enter' || event.shiftKey) return false;
      if (composing || event.isComposing === true || event.keyCode === IME_PROCESS_KEYCODE) return false;
      return true;
    },
  };
}

export function buildUserInput(sessionId: string, text: string): IpcSendMap['session:input'] | null {
  if (text.trim() === '') return null;
  return { sessionId, data: `${text}\r`, source: 'user' };
}
