import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AiStroIpcBridge, IpcEventChannel, IpcInvokeChannel, IpcSendChannel } from '../../contracts/ipc-channels';
import type { AiStroBridge } from '../shared/bridge';

// 샌드박스 preload는 실행 시 electron만 불러온다. 채널 목록의 일치는 단위 테스트에서 확인한다.
export const PRELOAD_INVOKE_CHANNELS = Object.freeze([
  'session:create', 'session:kill',
  'chat:open', 'chat:history', 'chat:send', 'chat:interrupt', 'chat:new', 'chat:close',
  'chat:set-permission-mode', 'chat:surface-switch', 'chat:stage-image', 'chat:pick-attachments', 'chat:inspect-attachments', 'chat:undo', 'model:switch-request',
  'queue:list', 'task:dispatch-confirm', 'chain:policy-get', 'chain:policy-update',
  'setup:api-key-set', 'setup:api-key-clear', 'setup:helper-send', 'setup:helper-abort',
  'preview:list', 'preview:read', 'preview:parse-office', 'preview:open-external', 'preview:show-view', 'preview:set-bounds', 'preview:close-view', 'hub:work-tree', 'setup:diagnose', 'setup:install-cli', 'setup:cancel-install', 'setup:login-cli',
  'project:export-pick-dest', 'project:export', 'project:import-pick-file', 'project:import-inspect', 'project:import',
  'project:list', 'project:pick-dir', 'project:inspect-dir', 'project:create', 'project:open',
  'project:rules-read', 'project:rules-write', 'project:plans-update', 'project:delete',
  'project:roles-update', 'project:role-proposal-decide', 'project:restructure-apply', 'project:set-permission-mode',
  'quota:probe', 'settings:global-read', 'settings:global-update',
  'remote-approval:totp-status', 'remote-approval:totp-begin', 'remote-approval:totp-confirm', 'remote-approval:totp-reset',
  'activity:summary', 'project:bg-status',
  'role:failover-state', 'role:failover-trigger', 'role:failover-return',
  'app:shutdown-start', 'app:shutdown-cancel',
  'app:update-state', 'app:update-check', 'app:update-download', 'app:update-install',
  'setup-session:recommend', 'setup-session:state', 'setup-session:action',
  'mcp-toolbox:state', 'mcp-toolbox:set-enabled', 'mcp-toolbox:add-custom', 'mcp-toolbox:remove-custom', 'mcp-toolbox:set-role-bindings', 'mcp-toolbox:test-connection',
  'chat:send-mention',
  'shell:run-code-block', 'shell:abort-code-block',
  'chat:compact', 'chat:commands', 'computer-use:grant',
  'chat:queued-sync', 'chat:queued-list', 'chat:queued-mutate',
  'model:catalog',
  'dev-mode:diagnostics', 'dev-mode:reset-defaults', 'dev-mode:apply-exception',
  'drive-backup:scan', 'drive-backup:run', 'drive-backup:list', 'drive-backup:restore', 'drive-backup:set-google-token', 'drive-backup:clear-google-token',
  'remote-host:install-cloudflared',
  'remote-host:auto-setup-quick-gist',
  'remote-client:session-load',
  'remote-client:session-save',
  'remote-client:session-clear',
  'remote-host:commander-lease',
  'remote-host:emulator-mirror',
  'remote-host:status',
  'remote-host:config-update',
  'remote-host:pair-begin',
  'remote-host:devices-list',
  'remote-host:device-revoke',
  'plugins:list',
  'plugins:scan-pc',
  'plugins:import-pc',
  'plugins:install',
  'plugins:toggle',
  'plugins:move-scope',
  'plugins:remove',
  'local-ai:probe',
  'remote-host:device-trust-set',
  'remote-host:usb-pair',
  'android-builder:status',
  'android-builder:install-toolchain',
  'android-builder:remove-toolchain',
  'android-builder:build-apk',
  'android-emulator:status',
  'android-emulator:install',
  'android-emulator:start',
  'android-emulator:stop',
  'android-emulator:install-apk',
  'android-emulator:scrcpy-status',
  'android-emulator:scrcpy-install',
  'android-emulator:scrcpy-start',
  'android-emulator:scrcpy-stop',
  'android-emulator:scrcpy-input',
  'android-emulator:apk-inspect',
  'computer-use:skydive-confirm',
  'peer-agent:list',
  'peer-agent:dispatch',
  'peer-agent:local-status',
  'peer-agent:local-config',
  'peer-agent:local-exec',
  'remote-client:install-windows-update',
] as const satisfies readonly IpcInvokeChannel[]);
export const PRELOAD_SEND_CHANNELS = Object.freeze([
  'session:input', 'session:resize', 'session:ack', 'chat:approval-decide',
  'model:switch-decide', 'gate:decide', 'chain:estop',
] as const satisfies readonly IpcSendChannel[]);
export const PRELOAD_EVENT_CHANNELS = Object.freeze([
  'project:transfer-progress',
  'session:output', 'session:state', 'chat:event', 'chat:surface-state', 'model:switch-state', 'queue:changed',
  'hub:event', 'gate:opened', 'chain:estop-state', 'setup:progress', 'setup:helper-chunk', 'project:role-proposals', 'quota:state',
  'activity:recorded', 'project:bg-status-changed',
  'role:failover-changed', 'head:review-queued', 'remote-approval:challenge', 'remote-approval:status', 'away:changed', 'project:restructure-state', 'app:shutdown-progress',
  'android-emulator:scrcpy-frame',
  'app:update-changed', 'setup-session:changed', 'chat:blocker-ping-changed',
  'chat:queued-updated', 'chat:queued-command',
  'computer-use:state',
  'computer-use:overlay',
  'remote-host:changed',
  'remote-host:emulator-frame',
  'android-builder:progress',
  'peer-agent:changed',
  'push:head-notify', 'chat:approval-expired',
] as const satisfies readonly IpcEventChannel[]);

const invokeSet = new Set<string>(PRELOAD_INVOKE_CHANNELS);
const sendSet = new Set<string>(PRELOAD_SEND_CHANNELS);
const eventSet = new Set<string>(PRELOAD_EVENT_CHANNELS);

function reject(kind: string, channel: unknown): never {
  throw new Error(`허용되지 않은 ${kind} 채널입니다: ${String(channel).slice(0, 64)}`);
}

const ipc: AiStroIpcBridge = {
  invoke(channel, request) {
    if (!invokeSet.has(channel)) reject('invoke', channel);
    return ipcRenderer.invoke(channel, request);
  },
  send(channel, payload) {
    if (!sendSet.has(channel)) reject('send', channel);
    ipcRenderer.send(channel, payload);
  },
  on(channel, listener) {
    if (!eventSet.has(channel)) reject('event', channel);
    if (typeof listener !== 'function') throw new TypeError('listener는 함수여야 합니다.');
    // 렌더러에는 Electron 이벤트 대신 계약의 payload만 전달한다.
    const wrapped = (_event: unknown, payload: unknown) => (listener as (value: unknown) => void)(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

/** 렌더러가 넘긴 값이 `File`인가(폴더 드롭도 `File`로 온다). 다른 영역(contextBridge 경계)에서 온 객체도 통과하도록 클래스 검사와 태그 검사를 둘 다 본다. */
function isFileObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (Object.prototype.toString.call(value) === '[object File]') return true;
  const FileClass = (globalThis as { File?: abstract new (...args: never[]) => object }).File;
  return typeof FileClass === 'function' && value instanceof FileClass;
}

/**
 * TASK-136-R1(DEC-127): 끌어다 놓은 `File`의 원본 경로. Electron 32+는 `File.path`를 없앴으므로 `webUtils.getPathForFile`로 얻는다.
 * 경로 문자열만 돌려주고 파일을 읽거나 IPC를 부르지 않는다. `File`이 아니거나 실패하면 빈 문자열(예외를 렌더러로 던지지 않는다 — 렌더러는 빈 값을 "경로 없음"으로 처리한다).
 * 이 경로는 렌더러가 `chat:inspect-attachments`로 보내 메인이 검사한다(20MB·비밀 경고·존재 확인·장치 경로 거부) — 여기서 검사를 건너뛰는 길은 없다.
 */
function pathForFile(file: unknown): string {
  if (!isFileObject(file)) return '';
  try {
    const found: unknown = webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]);
    return typeof found === 'string' ? found : '';
  } catch {
    return '';
  }
}

const bridge: AiStroBridge = {
  getPathForFile: pathForFile,
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
  },
  platform: process.platform,
  ipc: Object.freeze(ipc),
};

contextBridge.exposeInMainWorld('aiStro', bridge);
