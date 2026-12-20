// Electron에 번들된 Node 런타임(ELECTRON_RUN_AS_NODE=1)으로 스크립트를 실행한다.
// npm 스크립트에서 운영체제와 무관하게 환경 변수를 넘기기 위한 얇은 실행기.
const { spawnSync } = require('node:child_process');
const electronPath = require('electron');

const script = process.argv[2];
if (!script) {
  console.error('사용법: node scripts/run-electron-node.cjs <script> [args...]');
  process.exit(1);
}

const result = spawnSync(electronPath, [script, ...process.argv.slice(3)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
process.exit(result.status ?? 1);
