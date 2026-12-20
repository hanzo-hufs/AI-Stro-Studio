import { isComputerUseEstopActive } from './config';
import { waitForComputerUseLeaseGrant } from './control-guard';
import { createGuardedDesktopBackend } from './guard';
import { createDesktopMcpServer, runDesktopMcpStdio } from './mcp-server';
import { ESTOP_ENV, LEASE_ENV, LEASE_HELD_MESSAGE, LEASE_SESSION_ENV } from './types';
import { createWinDesktopBackend } from './win-desktop-backend';

// 이 진입점은 Electron GUI 대신 ELECTRON_RUN_AS_NODE=1 별도 프로세스에서 실행된다.
if (require.main === module) {
  const estopFilePath = process.env[ESTOP_ENV];
  const leaseFilePath = process.env[LEASE_ENV];
  const leaseSessionId = process.env[LEASE_SESSION_ENV];
  process.stdout.on('error', () => { process.stdin.destroy(); });
  process.stdout.on('close', () => { process.stdin.destroy(); });
  const host = createWinDesktopBackend({ estopFilePath });
  const server = createDesktopMcpServer({
    backend: createGuardedDesktopBackend(host, { selfPid: process.pid, selfExe: process.execPath }),
    isEstopActive: () => isComputerUseEstopActive(estopFilePath),
    checkLease: async () => {
      if (typeof leaseFilePath !== 'string' || leaseFilePath === '' || typeof leaseSessionId !== 'string' || leaseSessionId === '') {
        return LEASE_HELD_MESSAGE;
      }
      return waitForComputerUseLeaseGrant(leaseFilePath, leaseSessionId, {
        isEstopActive: () => isComputerUseEstopActive(estopFilePath),
      });
    },
  });
  void runDesktopMcpStdio(process.stdin, process.stdout, server).catch(() => {
    process.exitCode = 1;
  });
}
