/**
 * 사용자에게 보여 줄 오류 문구 정리(순수 함수 — window·IPC에 의존하지 않아 단위 테스트가 가능하다).
 */

// ipcRenderer.invoke 실패 시 Electron이 붙이는 머리말("Error invoking remote method '<채널>': <오류 종류>: ").
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/;

/** IPC 머리말은 떼고 본문만 남긴다(본문이 비면 원문 유지). */
export function errorText(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).trim();
  const body = raw.replace(IPC_ERROR_PREFIX, '').trim();
  return body === '' ? raw : body;
}
