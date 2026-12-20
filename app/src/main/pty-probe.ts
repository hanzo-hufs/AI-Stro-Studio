import type * as NodePty from 'node-pty';

export interface PtyProbeResult {
  readonly ok: boolean;
  readonly hasSpawn: boolean;
  readonly echoed: boolean;
  readonly exitCode: number | null;
  readonly error?: string;
}

const MARKER = 'AI-STRO-PTY-OK';
const TIMEOUT_MS = 10_000;

// node-pty 네이티브 모듈이 현재 런타임(Electron 메인)에서 로드되고,
// ConPTY로 짧은 명령을 실행해 출력을 돌려받는지 확인한다.
export function probeNodePty(): Promise<PtyProbeResult> {
  let pty: typeof NodePty;
  try {
    pty = require('node-pty') as typeof NodePty;
  } catch (err) {
    return Promise.resolve({ ok: false, hasSpawn: false, echoed: false, exitCode: null, error: String(err) });
  }
  if (typeof pty.spawn !== 'function') {
    return Promise.resolve({ ok: false, hasSpawn: false, echoed: false, exitCode: null, error: 'spawn 함수가 없습니다.' });
  }

  return new Promise((resolve) => {
    let output = '';
    const shell = process.env['ComSpec'] ?? 'cmd.exe';
    const proc = pty.spawn(shell, ['/d', '/c', `echo ${MARKER}`], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: process.env as Record<string, string>,
    });
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ ok: false, hasSpawn: true, echoed: output.includes(MARKER), exitCode: null, error: '시간 초과' });
    }, TIMEOUT_MS);
    proc.onData((chunk) => {
      output += chunk;
    });
    proc.onExit(({ exitCode }) => {
      clearTimeout(timer);
      const echoed = output.includes(MARKER);
      resolve({ ok: echoed && exitCode === 0, hasSpawn: true, echoed, exitCode });
    });
  });
}
