/**
 * TASK-280 REQ-3: ELECTRON_RUN_AS_NODE stdio 진입점.
 * 비밀 env 원문을 로그·응답에 쓰지 않는다.
 */
import { createLocalVerifyServer, isLocalVerifyEstopActive, runLocalVerifyStdio } from './local-verify-server';
import { LOCAL_VERIFY_ESTOP_ENV, LOCAL_VERIFY_WORKSPACE_ENV } from './types';

if (require.main === module) {
  const estopFilePath = process.env[LOCAL_VERIFY_ESTOP_ENV];
  const workspaceRoot = process.env[LOCAL_VERIFY_WORKSPACE_ENV] ?? '';
  process.stdout.on('error', () => { process.stdin.destroy(); });
  const server = createLocalVerifyServer({
    workspaceRoot,
    isEstopActive: () => isLocalVerifyEstopActive(estopFilePath),
  });
  void runLocalVerifyStdio(process.stdin, process.stdout, server).catch(() => {
    process.exitCode = 1;
  });
}
