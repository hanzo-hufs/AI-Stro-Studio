// node-pty 네이티브 모듈 로드 스모크 테스트.
// `npm run smoke:pty`로 실행하면 Electron 런타임(ELECTRON_RUN_AS_NODE=1) 안에서 돈다.
const MARKER = 'AI-STRO-PTY-OK';

const runtime = {
  electron: process.versions.electron ?? null,
  node: process.versions.node,
  modules: process.versions.modules,
  napi: process.versions.napi,
};

let pty;
try {
  pty = require('node-pty');
} catch (err) {
  console.error(JSON.stringify({ runtime, ok: false, stage: 'require', error: String(err) }));
  process.exit(1);
}

if (typeof pty.spawn !== 'function') {
  console.error(JSON.stringify({ runtime, ok: false, stage: 'spawn-missing' }));
  process.exit(1);
}

let output = '';
const proc = pty.spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `echo ${MARKER}`], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  cwd: process.cwd(),
  env: process.env,
});

const timer = setTimeout(() => {
  proc.kill();
  console.error(JSON.stringify({ runtime, ok: false, stage: 'timeout' }));
  process.exit(1);
}, 10000);

proc.onData((chunk) => {
  output += chunk;
});

proc.onExit(({ exitCode }) => {
  clearTimeout(timer);
  const echoed = output.includes(MARKER);
  const ok = echoed && exitCode === 0;
  console.log(JSON.stringify({ runtime, ok, hasSpawn: true, echoed, exitCode }));
  process.exit(ok ? 0 : 1);
});
