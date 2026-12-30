/**
 * TASK-485 REQ-2: 원격 호스트 RPC 채널 3등급 정책 분류기.
 * 정본: `docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md` §1.2~1.4.
 * 목록에 없는 채널은 fail-closed 원칙으로 `FORBIDDEN`이다.
 */
import type { DeviceTrustTier } from '../../../contracts/ipc-channels';

export type RemoteRpcPolicy = 'ALLOW' | 'TOTP_REQUIRED' | 'LOCAL_ONLY' | 'FORBIDDEN';

function policySet(values: readonly string[]): ReadonlySet<string> {
  return new Set(values);
}

/** Invoke 채널 중 항상 `ALLOW`인 목록(Phase 1-B `local-ai:probe`, 중단 예외 `shell:abort-code-block` 포함). */
export const REMOTE_INVOKE_ALLOW_CHANNELS: ReadonlySet<string> = policySet([
  // 세션 중단 (1) — 생성(`session:create`)은 TOTP_REQUIRED
  'session:kill',
  // 채팅 조회·전송 (13)
  'chat:open', 'chat:history', 'chat:send', 'chat:interrupt', 'chat:new', 'chat:close',
  'chat:surface-switch', 'chat:stage-image', 'chat:inspect-attachments', 'chat:undo',
  'chat:send-mention', 'chat:compact', 'chat:commands',
  'chat:queued-list', 'chat:queued-mutate',
  // 모델 전환·카탈로그 (2)
  'model:switch-request', 'model:catalog',
  // 대기열·체이닝 (3) — 정책 변경(`chain:policy-update`)은 TOTP_REQUIRED
  'queue:list', 'task:dispatch-confirm', 'chain:policy-get',
  // 프리뷰 조회 (3)
  'preview:list', 'preview:read', 'preview:parse-office',
  // 작업 트리·첫 실행 진단 (2)
  'hub:work-tree', 'setup:diagnose',
  // 프로젝트 조회·생성·열기 (10) — 규칙 쓰기(`project:rules-write`)는 TOTP_REQUIRED
  'project:list', 'project:inspect-dir', 'project:create', 'project:open', 'project:rules-read',
  'project:plans-update', 'project:roles-update', 'project:role-proposal-decide',
  'project:restructure-apply', 'project:bg-status',
  // 한도·설정 조회 (3)
  'quota:probe', 'settings:global-read', 'activity:summary',
  // OTP 관리 조회 (1)
  'remote-approval:totp-status',
  // 권한대행 (3)
  'role:failover-state', 'role:failover-trigger', 'role:failover-return',
  // 앱 업데이터 조회 (2)
  'app:update-state', 'app:update-check',
  // Set-UP 오케스트레이터 (3)
  'setup-session:recommend', 'setup-session:state', 'setup-session:action',
  // MCP 도구함 조회·테스트 (2)
  'mcp-toolbox:state', 'mcp-toolbox:test-connection',
  // 코드 블록 중단 (1) — 실행(`shell:run-code-block`)과 달리 중단이므로 상시 허용
  'shell:abort-code-block',
  // 개발자 모드 진단 (1)
  'dev-mode:diagnostics',
  // 드라이브 백업 조회 (2)
  'drive-backup:scan', 'drive-backup:list',
  // Phase 1-B 추가 채널 (1)
  'plugins:list',
  'local-ai:probe',
  'remote-host:commander-lease', 'remote-host:emulator-mirror',
]);

/** Invoke 채널 중 기본 `TOTP_REQUIRED`인 목록(동적 하향 예외 2종 포함, 기본값 기준). */
export const REMOTE_INVOKE_TOTP_CHANNELS: ReadonlySet<string> = policySet([
  // 채팅 권한 승격 (1) — `ask`/`plan` 하향만 동적 예외
  'chat:set-permission-mode',
  // 프로젝트 고위험 (3)
  'project:delete', 'project:set-permission-mode', 'project:rules-write',
  // PTY 세션 생성 · 체이닝 정책 변경 (2) — TASK-743 SEC-GM13
  'session:create', 'chain:policy-update',
  // 전역 설정 변경 (1) — UI/자리비움 안전 필드만 동적 예외
  'settings:global-update',
  // MCP 도구함 변경 (4)
  'mcp-toolbox:set-enabled', 'mcp-toolbox:add-custom', 'mcp-toolbox:remove-custom', 'mcp-toolbox:set-role-bindings',
  // 코드 블록 실행 (1)
  'shell:run-code-block',
  // Computer Use 허가 (1)
  'computer-use:grant',
  // 개발자 모드 변경 (2)
  'dev-mode:reset-defaults', 'dev-mode:apply-exception',
  // 드라이브 백업 실행 (2)
  'plugins:import-pc', 'plugins:install', 'plugins:toggle', 'plugins:move-scope', 'plugins:remove',
  'drive-backup:run', 'drive-backup:restore',
]);

/** Invoke 채널 중 메인 PC 로컬 전용(원격 절대 차단). */
export const REMOTE_INVOKE_LOCAL_ONLY_CHANNELS: ReadonlySet<string> = policySet([
  // 채팅 로컬 픽커 (1)
  'computer-use:skydive-confirm',
  'chat:pick-attachments', 'chat:queued-sync',
  // 프리뷰 로컬 OS/뷰 (4)
  'preview:open-external', 'preview:show-view', 'preview:set-bounds', 'preview:close-view',
  // CLI 설치·중단·로그인 (3)
  'setup:install-cli', 'setup:cancel-install', 'setup:login-cli',
  'setup:api-key-set', 'setup:api-key-clear', 'setup:helper-send', 'setup:helper-abort',
  // 프로젝트 폴더 픽커 (1)
  'project:pick-dir',
  'project:export-pick-dest', 'project:export', 'project:import-pick-file', 'project:import-inspect', 'project:import',
  // OTP 등록·초기화 (3)
  'remote-approval:totp-begin', 'remote-approval:totp-confirm', 'remote-approval:totp-reset',
  // 안전 종료 (2)
  'app:shutdown-start', 'app:shutdown-cancel',
  // 앱 업데이터 실행 (2)
  'app:update-download', 'app:update-install',
  // Google OAuth 토큰 (2)
  'remote-host:install-cloudflared',
  'remote-host:auto-setup-quick-gist',
  'remote-client:session-load', 'remote-client:session-save', 'remote-client:session-clear',
  'remote-host:status', 'remote-host:config-update', 'remote-host:pair-begin',
  'remote-host:devices-list', 'remote-host:device-revoke', 'plugins:scan-pc',
  'drive-backup:set-google-token', 'drive-backup:clear-google-token',
  // 3.13.0 (DEC-562 · DEC-563): 원격 기기 자가 승격·메인 PC Android 빌드 도구 조작 원천 차단 (5)
  'remote-host:device-trust-set',
  // 3.19.0 (DEC-610): 물리 USB 바로 연결은 메인 PC 사용자 클릭 전용 (1)
  'remote-host:usb-pair',
  'android-builder:status', 'android-builder:install-toolchain',
  'android-builder:remove-toolchain', 'android-builder:build-apk',
  // 3.14.0: 로컬 에뮬레이터 및 기기 제어 (5)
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
  // 3.25.0: 피어 제어와 설치기 실행은 각 PC의 로컬 화면에서만 부른다 (6)
  'peer-agent:list',
  'peer-agent:dispatch',
  'peer-agent:local-status',
  'peer-agent:local-config',
  'peer-agent:local-exec',
  'remote-client:install-windows-update',
]);

/**
 * TASK-505 REQ-1: `readonly`(관제 전용) 신뢰 등급 기기가 원격 호출할 수 있는 Invoke 채널.
 * 모두 `REMOTE_INVOKE_ALLOW_CHANNELS`에 속하는 순수 조회·읽기 채널만 담는다.
 */
export const REMOTE_READONLY_INVOKE_CHANNELS: ReadonlySet<string> = policySet([
  'project:list', 'project:rules-read', 'project:bg-status', 'hub:work-tree',
  'chat:history', 'chat:commands', 'chat:queued-list', 'model:catalog', 'queue:list',
  'preview:list', 'preview:read', 'preview:parse-office',
  'quota:probe', 'activity:summary', 'settings:global-read',
  'plugins:list', 'drive-backup:scan', 'drive-backup:list',
  'app:update-state', 'role:failover-state', 'setup-session:state',
  'mcp-toolbox:state', 'chain:policy-get', 'remote-approval:totp-status',
]);

/** Send 채널 중 항상 `ALLOW`인 목록. */
export const REMOTE_SEND_ALLOW_CHANNELS: ReadonlySet<string> = policySet([
  'session:resize', 'session:ack', 'model:switch-decide',
]);

/** Send 채널 중 항상 `TOTP_REQUIRED`인 목록. PTY 입력은 임의 명령 실행과 같다(TASK-743 SEC-GM13). */
const REMOTE_SEND_TOTP_CHANNELS: ReadonlySet<string> = policySet(['session:input']);

/** Send 채널 중 payload에 따라 등급이 갈리는 목록. `chain:estop`은 발동만 상시 허용(`Q-375`)이다. */
export const REMOTE_SEND_CONDITIONAL_CHANNELS: ReadonlySet<string> = policySet([
  'chat:approval-decide', 'gate:decide', 'chain:estop',
]);

/** 원격 WS로 푸시 허용되는 이벤트 채널 29개(`remote-approval:challenge` 제외). */
export const REMOTE_EVENT_ALLOW_CHANNELS: ReadonlySet<string> = policySet([
  'session:output', 'session:state', 'chat:event', 'chat:surface-state', 'model:switch-state',
  'queue:changed', 'hub:event', 'gate:opened', 'chain:estop-state', 'setup:progress',
  'project:role-proposals', 'quota:state', 'activity:recorded', 'project:bg-status-changed',
  'role:failover-changed', 'head:review-queued', 'remote-approval:status', 'away:changed',
  'project:restructure-state', 'app:shutdown-progress', 'app:update-changed', 'setup-session:changed',
  'remote-host:changed', 'remote-host:emulator-frame',
  'chat:blocker-ping-changed', 'computer-use:state', 'chat:queued-updated',
  // 3.26.0 (DEC-678): Head 직접 푸시 · 승인 만료 안내
  'push:head-notify', 'chat:approval-expired',
]);

/** 원격 이벤트 전송에서 차단하는 로컬 전용 채널. */
export const REMOTE_EVENT_BLOCKED_CHANNELS: ReadonlySet<string> = policySet([
  'remote-approval:challenge', 'computer-use:overlay', 'chat:queued-command', 'setup:helper-chunk',
  'peer-agent:changed',
]);

/** `settings:global-update`에서 원격 TOTP 없이 허용되는 UI/자리비움·운영·한도 안전 필드 화이트리스트. */
export const REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS: ReadonlySet<string> = policySet([
  'awayMode', 'theme', 'officeSeasonMode', 'officeAnimation', 'language',
  'defaultStartView', 'officeTimeMode', 'officeHideBotNames', 'officeHideRoomNames', 'autoListFormat',
  'showAndroidDockButton',
  // TASK-594 · DEC-625 · Q-414: 2안 — 운영 제어·한도 기준(보안·권한·결제·API 키·경로·원격은 TOTP_REQUIRED 유지)
  'notifications', 'deepResearchMode', 'autoDispatch', 'headFailover',
  'quotaPollIntervalSec', 'quotaTiredMaxPct', 'quotaOverheatedMaxPct',
  // C-02 3.21.0: 실험실 디자인·전문 용어 실시간 도우미 마스터 토글 및 활성 분야 팩 목록(UI 보조 전용)
  'experimentalDesignLexicon', 'experimentalDesignLexiconPacks',
]);

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readField(record: unknown, key: string): unknown {
  return isPlainRecord(record) && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function classifyGlobalSettingsUpdate(request: unknown): RemoteRpcPolicy {
  if (!isPlainRecord(request) || Object.keys(request).length !== 1) return 'TOTP_REQUIRED';
  const patch = readField(request, 'patch');
  if (!isPlainRecord(patch)) return 'TOTP_REQUIRED';
  const keys = Object.keys(patch);
  if (keys.length === 0) return 'ALLOW';
  return keys.every((key) => REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS.has(key)) ? 'ALLOW' : 'TOTP_REQUIRED';
}

/**
 * `PRELOAD_INVOKE_CHANNELS` 채널의 원격 실행 등급을 분류한다.
 * 목록에 없거나 알 수 없는 채널은 `FORBIDDEN`이다.
 */
export function classifyRemoteInvokeChannel(channel: string, request?: unknown): RemoteRpcPolicy {
  if (typeof channel !== 'string' || channel.length === 0) return 'FORBIDDEN';
  if (REMOTE_INVOKE_LOCAL_ONLY_CHANNELS.has(channel)) return 'LOCAL_ONLY';
  if (channel === 'setup-session:action' && readField(readField(request, 'action'), 'attachments') !== undefined) return 'LOCAL_ONLY';
  if (channel === 'chat:set-permission-mode') {
    const mode = readField(request, 'mode');
    return mode === 'ask' || mode === 'plan' ? 'ALLOW' : 'TOTP_REQUIRED';
  }
  if (channel === 'settings:global-update') return classifyGlobalSettingsUpdate(request);
  if (channel === 'local-ai:probe' && readField(request, 'customBaseUrl') !== undefined) return 'TOTP_REQUIRED';
  if (REMOTE_INVOKE_TOTP_CHANNELS.has(channel)) return 'TOTP_REQUIRED';
  if (REMOTE_INVOKE_ALLOW_CHANNELS.has(channel)) return 'ALLOW';
  return 'FORBIDDEN';
}

/**
 * `PRELOAD_SEND_CHANNELS` 채널의 원격 실행 등급을 분류한다.
 * - `chain:estop`: 해제(`active: false`)만 `TOTP_REQUIRED`, 그 외(발동)는 항상 `ALLOW`
 * - `session:input`: `TOTP_REQUIRED`
 * - `gate:decide`: `send`(또는 미지정) → `TOTP_REQUIRED`, `hold`/`manual` → `ALLOW`
 */
export function classifyRemoteSendChannel(channel: string, payload?: unknown,
  options?: { readonly approvalRequiresTotp?: boolean },
): RemoteRpcPolicy {
  if (typeof channel !== 'string' || channel.length === 0) return 'FORBIDDEN';
  if (channel === 'chain:estop') return readField(payload, 'active') === false ? 'TOTP_REQUIRED' : 'ALLOW';
  if (channel === 'gate:decide') {
    const decision = readField(payload, 'decision') ?? readField(payload, 'choice');
    return decision === 'hold' || decision === 'manual' ? 'ALLOW' : 'TOTP_REQUIRED';
  }
  if (channel === 'chat:approval-decide') {
    if (readField(payload, 'decision') === 'deny') return 'ALLOW';
    return options?.approvalRequiresTotp === false ? 'ALLOW' : 'TOTP_REQUIRED';
  }
  if (REMOTE_SEND_TOTP_CHANNELS.has(channel)) return 'TOTP_REQUIRED';
  if (REMOTE_SEND_ALLOW_CHANNELS.has(channel)) return 'ALLOW';
  return 'FORBIDDEN';
}

/** TASK-505 REQ-1: 원격 기기 신뢰 등급(`readonly`/`standard`/`trusted`) — C-02 3.13.0 계약 타입 재사용. */
export type { DeviceTrustTier };

/** 알 수 없는 값·미지정은 안전 기본값 `'standard'`로 해석한다. */
export function normalizeDeviceTrustTier(value: unknown): DeviceTrustTier {
  return value === 'readonly' || value === 'trusted' || value === 'standard' ? value : 'standard';
}

export function isRemoteReadonlyChannel(channel: string): boolean {
  return typeof channel === 'string' && REMOTE_READONLY_INVOKE_CHANNELS.has(channel);
}

/** 원격 WS 이벤트 푸시가 허용되는 채널인지 검사한다. `remote-approval:challenge`와 미등록 채널은 false. */
export function isRemoteEventAllowed(channel: string): boolean {
  return typeof channel === 'string' && REMOTE_EVENT_ALLOW_CHANNELS.has(channel);
}
