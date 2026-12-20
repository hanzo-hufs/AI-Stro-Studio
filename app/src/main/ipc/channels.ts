import type { IpcEventChannel, IpcInvokeChannel, IpcSendChannel } from '../../../contracts/ipc-channels';

/**
 * C-02 3.9.0 채널 허용 목록(invoke 80 · send 7 · event 25 = 112).
 * invoke = 렌더러→메인 응답형, send = 렌더러→메인 단방향, event = 메인→렌더러 푸시.
 * `satisfies Record<채널, true>`로 계약 키가 하나라도 빠지거나 남으면 컴파일 오류가 난다.
 */
const INVOKE = {
  'session:create': true,
  'session:kill': true,
  'chat:open': true,
  'chat:history': true,
  'chat:send': true,
  'chat:interrupt': true,
  'chat:new': true,
  'chat:close': true,
  'chat:set-permission-mode': true,
  'chat:surface-switch': true,
  'chat:stage-image': true,
  'chat:pick-attachments': true,
  'chat:inspect-attachments': true,
  'chat:undo': true,
  'model:switch-request': true,
  'queue:list': true,
  'task:dispatch-confirm': true,
  'chain:policy-get': true,
  'chain:policy-update': true,
  'preview:list': true,
  'preview:read': true,
  'preview:parse-office': true,
  'preview:open-external': true,
  'preview:show-view': true,
  'preview:set-bounds': true,
  'preview:close-view': true,
  'hub:work-tree': true,
  'setup:diagnose': true,
  'setup:install-cli': true,
  'setup:login-cli': true,
  'project:list': true,
  'project:pick-dir': true,
  'project:inspect-dir': true,
  'project:create': true,
  'project:open': true,
  'project:rules-read': true,
  'project:rules-write': true,
  'project:plans-update': true,
  'project:delete': true,
  'project:roles-update': true,
  'project:role-proposal-decide': true,
  'project:restructure-apply': true,
  'project:set-permission-mode': true,
  'quota:probe': true,
  'settings:global-read': true,
  'settings:global-update': true,
  'remote-approval:totp-status': true,
  'remote-approval:totp-begin': true,
  'remote-approval:totp-confirm': true,
  'remote-approval:totp-reset': true,
  'activity:summary': true,
  'project:bg-status': true,
  'role:failover-state': true,
  'role:failover-trigger': true,
  'role:failover-return': true,
  'app:shutdown-start': true,
  'app:shutdown-cancel': true,
  'app:update-state': true,
  'app:update-check': true,
  'app:update-download': true,
  'app:update-install': true,
  'setup-session:recommend': true,
  'setup-session:state': true,
  'setup-session:action': true,
  'mcp-toolbox:state': true,
  'mcp-toolbox:set-enabled': true,
  'mcp-toolbox:add-custom': true,
  'mcp-toolbox:remove-custom': true,
  'mcp-toolbox:set-role-bindings': true,
  'mcp-toolbox:test-connection': true,
  'chat:send-mention': true,
  'shell:run-code-block': true,
  'shell:abort-code-block': true,
  'chat:compact': true,
  'chat:commands': true,
  'computer-use:grant': true,
  'model:catalog': true,
  'dev-mode:diagnostics': true,
  'dev-mode:reset-defaults': true,
  'dev-mode:apply-exception': true,
  'drive-backup:scan': true,
  'drive-backup:run': true,
  'drive-backup:list': true,
  'drive-backup:restore': true,
  'drive-backup:set-google-token': true,
  'drive-backup:clear-google-token': true,
} as const satisfies Record<IpcInvokeChannel, true>;

const SEND = {
  'session:input': true,
  'session:resize': true,
  'session:ack': true,
  'chat:approval-decide': true,
  'model:switch-decide': true,
  'gate:decide': true,
  'chain:estop': true,
} as const satisfies Record<IpcSendChannel, true>;

const EVENT = {
  'session:output': true,
  'session:state': true,
  'chat:event': true,
  'chat:surface-state': true,
  'model:switch-state': true,
  'queue:changed': true,
  'hub:event': true,
  'gate:opened': true,
  'chain:estop-state': true,
  'setup:progress': true,
  'project:role-proposals': true,
  'quota:state': true,
  'activity:recorded': true,
  'project:bg-status-changed': true,
  'role:failover-changed': true,
  'head:review-queued': true,
  'remote-approval:challenge': true,
  'remote-approval:status': true,
  'away:changed': true,
  'project:restructure-state': true,
  'app:shutdown-progress': true,
  'app:update-changed': true,
  'setup-session:changed': true,
  'chat:blocker-ping-changed': true,
  'computer-use:state': true,
} as const satisfies Record<IpcEventChannel, true>;

export const INVOKE_CHANNELS = Object.freeze(Object.keys(INVOKE) as IpcInvokeChannel[]);
export const SEND_CHANNELS = Object.freeze(Object.keys(SEND) as IpcSendChannel[]);
export const EVENT_CHANNELS = Object.freeze(Object.keys(EVENT) as IpcEventChannel[]);
export const ALL_CHANNELS = Object.freeze([...INVOKE_CHANNELS, ...SEND_CHANNELS, ...EVENT_CHANNELS]);

export function isInvokeChannel(value: unknown): value is IpcInvokeChannel {
  return typeof value === 'string' && Object.hasOwn(INVOKE, value);
}

export function isSendChannel(value: unknown): value is IpcSendChannel {
  return typeof value === 'string' && Object.hasOwn(SEND, value);
}

export function isEventChannel(value: unknown): value is IpcEventChannel {
  return typeof value === 'string' && Object.hasOwn(EVENT, value);
}
