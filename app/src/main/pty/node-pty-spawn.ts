import type * as NodePty from 'node-pty';
import type { EventEmitter } from 'node:events';
import type { PtySpawn } from './types';

let loaded: typeof NodePty | null = null;

/**
 * node-pty는 Electron ABI로 빌드된 네이티브 모듈이라 처음 쓸 때 지연 로드한다
 * (호스트 Node에서 도는 단위 테스트가 이 파일을 import하지 않게 분리).
 */
function nodePty(): typeof NodePty {
  loaded ??= require('node-pty') as typeof NodePty;
  return loaded;
}

export function logPtyWriteError(error: unknown): void {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code !== 'EAGAIN' && code !== 'EPIPE' && code !== 'EIO') {
    console.error('PTY 입력 실패', error);
  }
}

export const nodePtySpawn: PtySpawn = (file, args, options) => {
  const pty = nodePty().spawn(file, [...args], {
    name: options.name,
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: { ...options.env },
    useConptyDll: true,
  });
  // node-pty 1.1의 WindowsTerminal.write는 공개 출력 소켓과 별도의 입력 소켓을 쓴다.
  // exit 통지 뒤에도 지연된 write 오류가 올 수 있어 소켓의 수명 동안 유지한다.
  const terminal = pty as NodePty.IPty & { _agent?: { inSocket: EventEmitter } };
  terminal._agent?.inSocket.on('error', logPtyWriteError);
  return pty;
};
