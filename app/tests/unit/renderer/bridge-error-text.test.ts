import { describe, expect, it } from 'vitest';
import { errorText } from '../../../src/renderer/logic/error-text';

/**
 * TASK-020 E2E 발견 버그 회귀: ipcRenderer.invoke 실패 문구에는 Electron이 붙이는
 * "Error invoking remote method '<채널>': <오류 종류>: " 머리말이 그대로 섞여 사용자에게 보였다.
 */
describe('errorText', () => {
  it('Electron IPC 머리말과 오류 종류 이름을 떼고 사람이 읽을 문장만 남긴다', () => {
    const raw = new Error("Error invoking remote method 'session:create': AdapterError: codex.cmd을(를) PATH에서 찾지 못했습니다.");
    expect(errorText(raw)).toBe('codex.cmd을(를) PATH에서 찾지 못했습니다.');
  });

  it('일반 Error 접두어만 붙은 IPC 오류도 정리한다', () => {
    const raw = new Error("Error invoking remote method 'project:create': Error: 등록된 프로젝트 폴더에서만 세션을 시작할 수 있습니다.");
    expect(errorText(raw)).toBe('등록된 프로젝트 폴더에서만 세션을 시작할 수 있습니다.');
  });

  it('IPC 머리말이 없는 오류와 문자열은 그대로 둔다', () => {
    expect(errorText(new Error('허용되지 않은 invoke 채널입니다: shell:exec'))).toBe('허용되지 않은 invoke 채널입니다: shell:exec');
    expect(errorText('문자열 오류')).toBe('문자열 오류');
    expect(errorText(new Error('Error: 콜론이 든 일반 문장: 그대로'))).toBe('Error: 콜론이 든 일반 문장: 그대로');
  });

  it('머리말만 있고 내용이 비면 원문을 돌려준다(빈 문구 방지)', () => {
    const raw = new Error("Error invoking remote method 'session:create': ");
    expect(errorText(raw)).toBe("Error invoking remote method 'session:create':");
  });
});
