import type { IpcInvokeChannel, IpcInvokeMap, IpcSendChannel, IpcSendMap } from '../../../contracts/ipc-channels';
import { INVOKE_CHANNELS, SEND_CHANNELS } from './channels';
import { INVOKE_SCHEMAS, SEND_SCHEMAS } from './schemas';

/**
 * IPC 공통 가드(TASK-019 REQ-1).
 * 1) 발신자: 메인 창 WebContents id 일치 + 메인 프레임 + 앱 문서 URL(배포 file:// 또는 개발 루프백 origin).
 * 2) 요청: 채널별 zod strict 스키마.
 * 응답형 활동·백그라운드 조회도 같은 가드를 거친다. 메인 발신 이벤트는 등록하지 않는다.
 * 둘 중 하나라도 실패하면 invoke는 거부(throw), send는 조용히 버린다. 처리기에는 검증된 값만 간다.
 */

export interface SenderFacts {
  readonly senderId: number;
  readonly frameIsMain: boolean;
  readonly frameUrl: string | null;
}

export interface SenderPolicy {
  readonly expectedSenderId: () => number | null;
  readonly isAppUrl: (url: string) => boolean;
}

export function isTrustedIpcSender(facts: SenderFacts, policy: SenderPolicy): boolean {
  const expected = policy.expectedSenderId();
  return expected !== null && facts.senderId === expected && facts.frameIsMain && facts.frameUrl !== null && policy.isAppUrl(facts.frameUrl);
}

/** 앱 문서 URL 판정: 배포 문서는 해시·쿼리를 뗀 정확한 file URL, 개발 서버는 정확한 origin만. */
export function createAppUrlMatcher(rendererFileUrl: string, devOrigin: string | null): (url: string) => boolean {
  const fileTarget = new URL(rendererFileUrl);
  return (value) => {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    if (devOrigin !== null) return url.origin === devOrigin;
    try {
      return url.protocol === 'file:' && url.host === fileTarget.host && decodeURIComponent(url.pathname).toLowerCase() === decodeURIComponent(fileTarget.pathname).toLowerCase();
    } catch {
      return false; // 잘못된 퍼센트 인코딩(보안 리뷰 L2)
    }
  };
}

/** Electron IpcMainInvokeEvent/IpcMainEvent에서 판정에 필요한 사실만 뽑는다. */
export function senderFactsFromEvent(event: unknown): SenderFacts | null {
  const e = event as { sender?: { id?: unknown }; senderFrame?: { url?: unknown; parent?: unknown } | null } | null;
  const senderId = e?.sender?.id;
  if (typeof senderId !== 'number') return null;
  const frame = e?.senderFrame ?? null;
  return {
    senderId,
    frameIsMain: frame !== null && frame.parent === null,
    frameUrl: frame !== null && typeof frame.url === 'string' ? frame.url : null,
  };
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
}

export type InvokeHandlers = {
  readonly [C in IpcInvokeChannel]: (request: IpcInvokeMap[C]['request']) => Promise<IpcInvokeMap[C]['response']>;
};
export type SendHandlers = { readonly [C in IpcSendChannel]: (payload: IpcSendMap[C]) => void };

export interface RegisterOptions {
  readonly isTrusted: (event: unknown) => boolean;
  readonly handlers: { readonly invoke: InvokeHandlers; readonly send: SendHandlers };
  readonly onRejected?: (channel: string, reason: 'sender' | 'schema' | 'handler') => void;
}

export function registerIpcHandlers(ipcMain: IpcMainLike, options: RegisterOptions): void {
  // 검증 실패 시 채널과 실패 종류만 남긴다. API 키를 포함한 입력값은 전달하지 않는다.
  for (const channel of INVOKE_CHANNELS) {
    const schema = INVOKE_SCHEMAS[channel];
    const handler = options.handlers.invoke[channel] as (request: unknown) => Promise<unknown>;
    ipcMain.handle(channel, async (event, request) => {
      if (!options.isTrusted(event)) {
        options.onRejected?.(channel, 'sender');
        throw new Error('허용되지 않은 발신자입니다.');
      }
      const parsed = schema.safeParse(request);
      if (!parsed.success) {
        options.onRejected?.(channel, 'schema');
        throw new Error('요청 형식이 올바르지 않습니다.');
      }
      return handler(parsed.data);
    });
  }
  for (const channel of SEND_CHANNELS) {
    const schema = SEND_SCHEMAS[channel];
    const handler = options.handlers.send[channel] as (payload: unknown) => void;
    ipcMain.on(channel, (event, payload) => {
      if (!options.isTrusted(event)) {
        options.onRejected?.(channel, 'sender');
        return;
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        options.onRejected?.(channel, 'schema');
        return;
      }
      try {
        handler(parsed.data);
      } catch {
        options.onRejected?.(channel, 'handler');
      }
    });
  }
}
