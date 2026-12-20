/**
 * preload가 노출한 C-02 IPC 브리지 접근. 단독·스모크 모드(preload에 ipc 없음)에서는 null → 데모 데이터로 동작.
 */

import type { AiStroIpcBridge } from '../../../contracts/ipc-channels';
import type { CliId } from '../../../contracts/cli-adapter';

export function getIpc(): AiStroIpcBridge | null {
  const host = globalThis as { readonly aiStro?: { readonly ipc?: AiStroIpcBridge } };
  return host.aiStro?.ipc ?? null;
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
