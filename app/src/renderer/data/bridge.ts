/**
 * preload가 노출한 C-02 IPC 브리지 접근. 단독·스모크 모드(preload에 ipc 없음)에서는 null → 데모 데이터로 동작.
 */

export type { ProjectRecord, ProjectTransferManifest, ProjectTransferProgress } from '../../../contracts/ipc-channels';
import type { AiStroIpcBridge, SetupApiKeyProvider, SetupHelperChunk, SetupHelperRequest } from '../../../contracts/ipc-channels';
import type { CliId } from '../../../contracts/cli-adapter';
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';

export function getIpc(): AiStroIpcBridge | null {
  const host = globalThis as { readonly aiStro?: { readonly ipc?: AiStroIpcBridge } };
  return host.aiStro?.ipc ?? null;
}

interface IpcScope {
  readonly ipc: AiStroIpcBridge | null;
  readonly isRemote: boolean;
}

/** TASK-679: 화면 일부가 원격 PC의 브리지를 쓰도록 바꾸는 범위. 범위 밖은 항상 로컬 브리지다. */
const IpcScopeContext = createContext<IpcScope | null>(null);

export function IpcProvider({ value, isRemote = false, children }: {
  readonly value: AiStroIpcBridge | null;
  readonly isRemote?: boolean;
  readonly children?: ReactNode;
}) {
  const scope = useMemo(() => ({ ipc: value, isRemote }), [value, isRemote]);
  return createElement(IpcScopeContext.Provider, { value: scope }, children);
}

/** React 렌더 밖에서 훅·함수 컴포넌트를 직접 부르는 하네스 테스트에는 컨텍스트가 없다 — 그때는 로컬로 본다. */
function readIpcScope(): IpcScope | null {
  try {
    return useContext(IpcScopeContext);
  } catch {
    return null;
  }
}

/** 화면 컴포넌트·훅이 쓰는 브리지. Provider 밖에서는 getIpc()와 같다. */
export function useIpc(): AiStroIpcBridge | null {
  const scope = readIpcScope();
  return scope === null ? getIpc() : scope.ipc;
}

/** 지금 화면이 원격 PC를 조작하는지(로컬 전용 채널은 부르지 않는다). */
export function useIsRemoteIpc(): boolean {
  return readIpcScope()?.isRemote ?? false;
}

export function getSetupHelper() {
  const ipc = getIpc();
  if (!ipc) return null;
  return {
    setApiKey: (provider: SetupApiKeyProvider, value: string) => ipc.invoke('setup:api-key-set', { provider, value }),
    clearApiKey: (provider: SetupApiKeyProvider) => ipc.invoke('setup:api-key-clear', { provider }),
    send: (request: SetupHelperRequest) => ipc.invoke('setup:helper-send', request),
    abort: () => ipc.invoke('setup:helper-abort', {}),
    onChunk: (listener: (payload: SetupHelperChunk) => void) => ipc.on('setup:helper-chunk', listener),
  };
}

export async function pickAttachments(mode: 'file' | 'folder') {
  const ipc = getIpc();
  if (!ipc) throw new Error('앱에서 파일 또는 폴더를 선택해 주세요.');
  return ipc.invoke('chat:pick-attachments', { mode });
}

export function getRemoteTotp() {
  const ipc = getIpc();
  if (!ipc) return null;
  return {
    status: () => ipc.invoke('remote-approval:totp-status', {}),
    begin: () => ipc.invoke('remote-approval:totp-begin', {}),
    confirm: (code: string) => ipc.invoke('remote-approval:totp-confirm', { code }),
    reset: () => ipc.invoke('remote-approval:totp-reset', {}),
  };
}

export async function inspectAttachments(paths: readonly string[]) {
  const ipc = getIpc();
  if (!ipc) throw new Error('앱에서 첨부를 검사할 수 있습니다.');
  return ipc.invoke('chat:inspect-attachments', { paths });
}

/** Electron preload가 네이티브 파일 경로를 제공할 때만 검사 채널에 보낸다. */
export function droppedAttachmentPath(file: File): string | null {
  const host = globalThis as { readonly aiStro?: { readonly getPathForFile?: (file: File) => string } };
  return host.aiStro?.getPathForFile?.(file) || null;
}

export const CLI_GLYPH: Readonly<Record<CliId, string>> = { claude: 'C○', codex: 'X□', agy: 'G◇', copilot: 'P◇', deepseek: 'D≈', grok: 'K✕' };
export const CLI_LABEL: Readonly<Record<CliId, string>> = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' };

/** 사용자에게 보여 줄 오류 문구(IPC 머리말 제거). 구현은 window에 의존하지 않는 logic/error-text 에 둔다. */
export { errorText } from '../logic/error-text';

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ko-KR', { hour12: false });
}

/** 좁은 칸(한도 초기화 시각 등)용 HH:MM. */
export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
}
