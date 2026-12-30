export { createDesktopMcpServer, runDesktopMcpStdio } from './mcp-server';
export { createWinDesktopBackend } from './win-desktop-backend';
export { createGuardedDesktopBackend } from './guard';
export {
  computerUseLeaseDenial,
  createComputerUseControlGuard,
  parseComputerUseLease,
  readComputerUseLeaseSync,
  type ComputerUseControlGuard, type ComputerUseControlGuardDeps, type ComputerUseGrantResult, type ComputerUseLeasePayload, type ComputerUseLockResult,
} from './control-guard';
export {
  DesktopPolicyError, POLICY_REASON, allowedWindows, isAllowedWindow, isElectronDevExecutable, isInstalledAppExecutable,
} from './allowed-window';
export { isComputerUseEstopActive, setComputerUseEstopFile, writeClaudeDesktopMcpConfig } from './config';
export {
  DESKTOP_SERVER_NAME, ESTOP_ENV, LEASE_ENV, LEASE_HELD_MESSAGE, LEASE_NOT_GRANTED_MESSAGE, LEASE_SESSION_ENV,
  type DesktopBackend,
} from './types';
export * from './skydive-hybrid';
