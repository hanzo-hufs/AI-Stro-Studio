import type { DeviceTrustTier, HeadReviewQueuedPayload, IpcInvokeMap, ManagedPluginDto, RemoteHostStatusPayload } from '../../../contracts/ipc-channels';
import { createPluginStore, parseGitHubRepoSource, scanPcPlugins, type ManagedPluginEntry } from '../plugins/index';
import {
  normalizeDeviceTrustTier, summarizeRemoteHostDevices,
} from '../remote-host/index';
import {
  detectTailscaleIpv4, ensureSecretEndpointGist, installCloudflaredBinary, managedCloudflaredPath,
  probeGhCliAuth, readGhAuthToken,
  createRemoteClientSessionStore, createRemoteHostSecretPersistence, createRemoteHostService, evaluateRemoteHostPrerequisites, probeCloudflaredBinary, runUsbPair,
  createVoiceBrainstormRunner, type CloudflaredProbeResult, type RemoteHostService, type RemoteHostSnapshot,
} from '../remote-host/index';
import { commanderLeaseResponse } from '../remote-host/server';
import {
  buildAndroidApk, installAndroidToolchain, probeAndroidToolchain, removeAndroidToolchain,
  type AndroidToolchainStatus,
} from '../android-builder/index';
import {
  DEFAULT_AVD_NAME, USB_DEBUGGING_GUIDE, installAndroidEmulator, installApkToDevice,
  launchAndroidApp, probeAndroidEmulatorEnv, startAndroidAvd, stopAndroidEmulator,
  validateLocalApkPath, type AndroidEmulatorEnvStatus,
  createScrcpyMirrorSession, inspectLocalApk, installScrcpyServer, probeScrcpyServer,
  startScreencapFallbackLoop, type ScrcpyMirrorSession, type ScreencapFallbackLoopHandle, type ScrcpyVideoFrame,
} from '../android-emulator/index';
import { isInvokeChannel, isSendChannel } from './channels';
import { INVOKE_SCHEMAS, SEND_SCHEMAS } from './schemas';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, readFileSync, statSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { app, safeStorage, screen } from 'electron';
import type { CliId } from '../../../contracts/cli-adapter';
import type { AiId, HubEvent, SessionState } from '../../../contracts/hub-events';
import type { FailoverQuotaSnapshots } from '../failover/candidate-ranker';
import { buildLocalAiHelperMcpServer } from '../local-ai/body-helper-config';
import { probeLocalAiServers, validateLocalAiEndpoint, type LocalAiEndpoint } from '../local-ai/provider';
import type { AppUpdateStatePayload, AwayModeSettings, ComputerUseSkydivePolicy, ComputerUseStatePayload, GateChoice, GateOpenedPayload, GlobalAppSettings, IpcEventChannel, IpcEventMap, ModelSwitchStatePayload, PersonalPlansConfig, PreviewOfficeParseResponse, ProjectBackgroundStatus, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import { createAwayMonitor, type AwayPowerMonitor } from '../away/away-monitor';
import { appendHandoverLog, createHeadFailoverStateStore, HEAD_SNAPSHOT_DIR_NAME, loadHeadSnapshot, RoleFailoverService, saveHeadSnapshot, type HeadAppSnapshot } from '../failover';
import { createSafetyClassifier } from '../failover/safety-classifier';
import { createCliSafetyClassifierRunner, listAvailableClassifierClis } from '../failover/safety-classifier-runner';
import { AI_TO_CLI, AUTO_DISPATCH_DEPT_FALLBACK_ACTION, INITIAL_SCAN_MS, planAutoDispatch, selectBodyIndex, taskDepartmentFor, type TaskIssuedEvent } from './auto-dispatch';
import { headPushNotifications, type ChatSessionIdentity } from '../chat/chat-service';
import { parseResumeTasksMarker } from '../chat/resume-marker';
import { createDispatchLedger } from './dispatch-ledger';
import { createReviewQueue, reviewPrompt, type ActiveHeadTarget } from './review-queue';
import { createAwayNotice } from './away-notice';
import { hubReplayStorage, openHubReplayCursor } from './hub-replay-cursor';
import { createReportReminder } from './report-reminder';
import { createChoiceMarkerGuard, type ChoiceGuardIdentity } from './choice-marker-guard'; // TASK-117 임시 장치(DEC-135)
import { createRemoteApprovalService, createTotpStore } from '../remote-approval';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { createTotpSession } from '../remote-approval/totp-session';
import { wrapForWindows } from '../adapters/common';
import { VERSION_PROBE_TIMEOUT_MS, versionExecResultFromCallback, withVersionProbeRetry } from '../adapters/base';
import { createAdapterRegistry } from '../adapters/index';
import { nodeAdapterFs } from '../adapters/node-fs';
import type { AdapterDeps, VersionRunner } from '../adapters/types';
import { createChainEngine } from '../chain-engine';
import { attachmentsDir, ChatService, createProtocolDriverFactory, inspectAttachmentPaths, pickAndInspectAttachments, requiresHighCostApproval, stageChatImage, type ChatServiceDeps } from '../chat';
import { createCodeBlockRunner } from '../chat/code-block-runner';
import { createBlockerPingRelay } from '../chat/blocker-ping';
import { injectDeepResearchProtocol } from '../chat/deep-research';
import {
  buildMainProgressReportRequest, buildProgressAutoResumePrompt, createProgressReportRelay, extractProgressReportRequests,
} from '../chat/progress-report-relay';
import { createDynamicModelCatalog } from '../models/dynamic-catalog';
import { probeAcpLiveModels, probeClaudeLiveModels, probeCodexLiveModels, probeDeepSeekModelEntries } from '../models/provider-probes';
import { resolveSpawnTarget } from '../protocol/core/process-runner';
import { evaluateInboundMessage } from '../chat/inbound-policy';
import { ChatStore } from '../chat-store';
import { evaluatePreflight, watchHub } from '../hub-watcher';
import { precheckReport, VISUAL_PREVIEW_KINDS } from '../hub-watcher/report-precheck';
import { runRollingArchive } from '../hub-watcher/rolling-archive';
import { taskRejectionCodeFromDetail } from '../hub-watcher/task-parser';
import { buildChildEnv, getPathValue } from '../pty/env';
import { createTaskkillTreeKiller } from '../pty/kill-tree';
import { clearProviderApiKey, redactSetupApiKeys, setProviderApiKey, detectApiKeys, filterDriverEnvForCli, isApiTokenFallbackAvailable, mergeLiveUserApiEnv, readWindowsUserEnvValue, warmUserApiEnvCache } from '../protocol/core/api-token-env';
import { createDefaultTreeKiller } from '../protocol/core/process-runner';
import { nodePtySpawn } from '../pty/node-pty-spawn';
import { readRegistryPathDirs } from '../pty/registry-path';
import { createExecutableResolver } from '../pty/resolve';
import { resolveComSpec, system32Path, windowsBuild } from '../pty/runtime';
import { PtySessionManager } from '../pty/session-manager';
import type { ExecFileLike } from '../pty/types';
import { decideExternalOpen } from '../preview/open-external';
import { readPreviewFile } from '../preview/safe-path';
import {
  buildMcpToolboxView,
  buildRoleMcpServers,
  createMcpToolboxStore,
  emptyMcpToolboxState,
  testMcpServerConnection,
  writeMergedClaudeMcpConfig,
  type CustomServerSpec,
  type McpToolboxState,
} from '../mcp-toolbox';
import type { createIsolatedViewManager } from '../preview/isolated-view';
import { buildWorkTree } from '../hub-watcher/work-tree';
import { createProjectService, resolveGlobalPlansFromQuota, type GlobalPlanQuota } from '../projects/registry';
import { inspectProjectDir } from '../projects/organization';
import { needsSetupSession } from '../setup-session';
import { syncProjectRosterDocuments } from '../setup-session/apply';
import { createOverloadDetector } from '../org/overload-detector';
import { createLocalBuildWatcher, createUpdaterService, type FetchLike, type SpawnLike, type UpdateState } from '../updater';
import { createSetupSessionHost } from './setup-session-host';
import { createProjectActions } from '../projects/project-actions';
import { exportProjectBundle, importProjectBundle, inspectProjectBundle } from '../projects/project-transfer';
import { createRoleProposalService, isRestructureProposal, readRoleProposals } from '../projects/role-proposals';
import { createRestructureService, RESTRUCTURE_DRIFT_MESSAGE, rolesDrifted } from '../projects/restructure';
import {
  archiveRetiredSessions,
  BODY_HUB_FOLDERS,
  countGhostDispatchItems,
  countRosterRoleRows,
  diffRestructureRoles,
  ensureBodyHubFolders,
  formatRestructureNotice,
  hubFolderPresence,
  liveDisplayRoleKeys,
  readDispatchQueueFile,
  verifyPostRestructureCompatibility,
} from '../projects/retired-archive';
import { createGlobalSettings } from '../projects/global-settings';
import { openRestartState } from '../restart/state';
import { collectRestartScan, INITIAL_SCAN_SKIP_AUDIT_LIMIT, INITIAL_SCAN_SKIPS_FILE } from '../restart/collect';
import { restartStatusRows } from '../restart/status-rows';
import { RESTART_ITEM_TYPES, scanRestart } from '../restart/scan';
import { formatRestartCheck } from '../restart/report';
import { checkAppVersionUpgrade, extractVersionPatchNotes, formatVersionUpgradeHandover, markVersionBriefed } from '../restart/version-brief';
import { createActivityStore } from '../projects/activity-store';
import { writeFileAtomically } from '../projects/atomic-file';
import { createOrgDiagnostics } from '../org/diagnostics';
import { parseAgyUsageOutput, probeAllCliQuotas } from '../protocol/quota-probe';
import { probeDeepSeekQuota } from '../quota/deepseek-quota';
import { probeGrokQuota } from '../protocol/quota-probe';
import { GROK_EXECUTABLE_NAMES } from '../chat/driver-factory';
import { resolveProvider } from '../deepseek';
import { inspectSuspectedDeadlock } from '../deepseek/deadlock-ai-watcher';
import { createDeepSeekTurnMonitor } from '../deepseek/deadlock-turn-monitor';
import { CopilotAcpDriver } from '../protocol/drivers/copilot-acp';
import { diagnoseSetup } from '../setup/diagnose';
import { createSetupInstaller } from '../setup/installer';
import {
  applyDevModeException, buildDevModeDiagnostics, resetDevModeDefaults,
  validateDevModeCliOverride, validateDevModeException,
} from '../dev-mode';
import { createAuditLog } from './audit-log';
import { DEFAULT_CLAUDE_CODE_MODE } from './schemas';
import { createChainBridge } from './chain-bridge';
import { createChatModelSwitch } from './chat-model-switch';
import { createErrorLog } from './error-log';
import { createNotificationService } from './notification-service';
import { createDispatchRunner } from './dispatch-confirm';
import { shouldAutoAllowHighCostDispatch } from '../failover/custom-permission';
import { createDispatchQueue, dispatchQueueStorage } from './dispatch-queue';
import { preflightWithContracts } from './dispatch-preflight';
import type { InvokeHandlers, SendHandlers } from './guard';
import { createHubProjection } from './hub-projection';
import { isSensitiveProjectDir, type SensitiveDirEnv } from './project-guard';
import { createQuotaService } from './quota-service';
import { createSessionService } from './session-service';
import { createSetupHelperService } from '../setup/helper-service';
import { createSetupHost, type HostExec, type HostSpawn } from './setup-host';
import { createChatHeadBridge, createChatSessionControl, createShutdownController, loadResumeEvidenceSync } from '../shutdown'; // TASK-180(Q-27:2)
import { DEFAULT_RESUME_SIDECAR_PATH } from '../shutdown/types';
import { parseResumeSidecar } from '../shutdown/resume-sidecar';
import { combineRestartHandover, formatResumeHandover, mergeResumeTargets, type ResumeTarget } from '../restart/resume-targets';
import { collectResumeDispatchJobs, runResumeDispatchSubmissions } from '../chat/resume-dispatch';
import { setComputerUseEstopFile, writeClaudeDesktopMcpConfig } from '../computer-use/config'; // TASK-185(DEC-264): 가벼운 설정 모듈만(MCP 서버·윈도 백엔드는 불러오지 않는다)
import { createComputerUseControlGuard } from '../computer-use/control-guard';
import {
  createActionOverlayChannel, createHumanOverrideWatcher, createSkydiveSessionController,
  resolveLiveComputerUseProvider, type LiveVideoProvider,
} from '../computer-use/skydive-hybrid';
import { SKYDIVE_PORT_ENV, startSkydiveActionBridge } from '../computer-use/mcp-server';
import { ESTOP_ENV, LEASE_ENV, LEASE_SESSION_ENV } from '../computer-use/types';
import { takeUpdateToken } from '../updater/service';
import {
  createPeerExecutor, isHttpOrHttpsUrl, isSha256Hex,
  type InstallApkFromTicketInput, type PeerExecutorDeps, type ReceiveStagedFileInput,
} from '../remote-client/peer-executor';
import { evaluatePeerActionPolicy, normalizePeerAllowLevel, type PeerAllowLevel } from '../remote-host/peer-policy';
const TASK_START_PATTERN = /^\s*(TASK-\d{3,}(?:-(?:R|H)\d+)?)\s*(?:진행해|시작해|수행해)/;

const MODEL_CATALOG_START_DELAY_MS = 2_000;
const PEER_AGENT_CONFIG_FILE = 'peer-agent-config.json';
/** `peer-agent:local-exec` 전용 취소 액션. 호스트가 보내는 액션 목록(`PEER_ACTION_KINDS`)에는 없다. */
const PEER_CANCEL_ACTION = 'peer:cancel';
/** 앱 종료 정리 단계별 최대 대기(ms). 전체 종료 제한(index.ts 8초) 안에서 서로를 막지 않게 나눈다. */
const DISPOSE_PROCESS_TIMEOUT_MS = 3_000;
const DISPOSE_SERVICE_TIMEOUT_MS = 1_500;
const WINDOWS_UPDATE_FILENAME_RE = /^AI-Stro-Setup-[A-Za-z0-9._+-]{1,120}\.exe$/;
const WINDOWS_UPDATE_MAX_BYTES = 1024 * 1024 * 1024;
const WINDOWS_UPDATE_TIMEOUT_MS = 30 * 60_000;

/** 원격 클라이언트 PC 쪽 피어 에이전트: 허용 단계(기본 `off`) 영속화와 수신 액션 로컬 실행. */
export function createLocalPeerAgent(options: {
  readonly userDataDir: string;
  readonly appVersion: string;
  readonly isEstopActive: () => boolean;
  readonly executor?: Omit<PeerExecutorDeps, 'stagingRoot' | 'getClientAllowLevel'>;
}) {
  const configPath = path.join(options.userDataDir, PEER_AGENT_CONFIG_FILE);
  const readAllowLevel = (): PeerAllowLevel => {
    try {
      const stored = JSON.parse(readFileSync(configPath, 'utf8')) as { allowLevel?: unknown } | null;
      return normalizePeerAllowLevel(stored?.allowLevel);
    } catch {
      return 'off';
    }
  };
  const executor = createPeerExecutor({
    ...options.executor,
    stagingRoot: path.join(options.userDataDir, 'peer-staging'),
    getClientAllowLevel: readAllowLevel,
  });
  /** 실행 중인 작업(요청 ID → 중단기). E-STOP·앱 종료는 전부, `peer:cancel`은 해당 요청만 중단한다. */
  const running = new Map<string, AbortController>();

  return {
    abortAll(): void {
      for (const controller of running.values()) controller.abort();
    },

    async status() {
      const [info, adbDevices] = await Promise.all([executor.collectPeerStatus(), executor.listConnectedAdbDevices()]);
      return {
        hostname: info.hostname, platform: info.platform, appVersion: options.appVersion,
        allowLevel: info.clientAllowLevel, adbAvailable: info.adbAvailable, adbDevices,
      };
    },

    async setAllowLevel(level: unknown): Promise<{ ok: boolean; allowLevel: PeerAllowLevel; error?: string }> {
      if (normalizePeerAllowLevel(level) !== level) {
        return { ok: false, allowLevel: readAllowLevel(), error: '알 수 없는 원격 허용 단계입니다.' };
      }
      try {
        await mkdir(options.userDataDir, { recursive: true });
        await writeFile(`${configPath}.tmp`, JSON.stringify({ allowLevel: level }), 'utf8');
        await rename(`${configPath}.tmp`, configPath);
      } catch {
        return { ok: false, allowLevel: readAllowLevel(), error: '원격 허용 단계를 저장하지 못했습니다.' };
      }
      return { ok: true, allowLevel: readAllowLevel() };
    },

    async exec(input: {
      readonly requestId?: string;
      readonly action: string;
      readonly payload?: unknown;
      readonly approved?: boolean;
    }): Promise<{ ok: boolean; data?: unknown; error?: string }> {
      const requestId = input.requestId ?? randomUUID();
      // 취소는 위험을 줄이기만 하므로 허용 단계·E-STOP과 무관하게 먼저 처리한다.
      if (input.action === PEER_CANCEL_ACTION) {
        const target = running.get(requestId);
        target?.abort(PEER_CANCEL_ACTION);
        return { ok: true, data: { cancelled: target !== undefined } };
      }
      if (running.has(requestId)) return { ok: false, error: '같은 요청이 이미 실행 중입니다.' };
      // 프로젝트 권한은 호스트가 판정하지만 이 PC는 그 값을 믿지 않는다. 셸(R2)은 `full-auto`이거나 이 PC에서 승인했을 때만 실행한다.
      const policy = evaluatePeerActionPolicy({
        projectPermissionMode: 'proactive',
        clientAllowLevel: readAllowLevel(),
        estopActive: options.isEstopActive(),
        action: input.action,
        payload: input.payload,
      });
      if (policy.decision === 'deny' || (policy.decision === 'require-approval' && input.approved !== true)) {
        const unapprovedShell = policy.decision === 'require-approval' && policy.riskTier === 'R2';
        return { ok: false, error: unapprovedShell ? '셸 실행이 차단되었습니다: not-approved' : policy.reason };
      }
      const payload: object = typeof input.payload === 'object' && input.payload !== null ? input.payload : {};
      const controller = new AbortController();
      const { signal } = controller;
      running.set(requestId, controller);
      try {
        const outcome = await run(input.action, payload, input.approved === true, signal);
        if (!signal.aborted) return outcome;
        return {
          ok: false,
          error: signal.reason === PEER_CANCEL_ACTION
            ? '호스트의 취소 요청으로 작업을 중단했습니다.' : 'E-STOP 또는 앱 종료로 작업을 중단했습니다.',
        };
      } finally {
        running.delete(requestId);
      }
    },
  };

  async function run(
    action: string,
    payload: object,
    approved: boolean,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    switch (action) {
      case 'peer:status':
        return { ok: true, data: await executor.collectPeerStatus() };
      case 'peer:adb-devices':
        return { ok: true, data: await executor.listConnectedAdbDevices() };
      case 'peer:list-staging':
        return { ok: true, data: await executor.listStagedFiles() };
      case 'peer:adb-install-apk': {
        const result = await executor.installApkFromTicket(payload as InstallApkFromTicketInput, { signal });
        return result.ok ? { ok: true, data: result } : { ok: false, error: result.reason };
      }
      case 'peer:adb-launch-app': {
        const { serial, packageId } = payload as { serial: string; packageId: string };
        const result = await executor.launchApp(serial, packageId, signal);
        return result.ok ? { ok: true, data: result } : { ok: false, error: result.reason };
      }
      case 'peer:transfer-file': {
        const result = await executor.receiveStagedFile(payload as ReceiveStagedFileInput);
        return result.ok ? { ok: true, data: result } : { ok: false, error: result.reason };
      }
      case 'peer:exec-shell': {
        // payload 안의 `approved`는 믿지 않고 요청의 승인 값으로 덮어쓴다.
        const result = await executor.executePeerShellCommand({ ...(payload as { command: string }), approved }, { signal });
        if (result.blocked) return { ok: false, error: `셸 실행이 차단되었습니다: ${result.reason}` };
        return result.ok ? { ok: true, data: result } : { ok: false, data: result, error: '셸 명령이 실패했습니다.' };
      }
      default:
        return { ok: false, error: '이 PC에서 지원하지 않는 액션입니다.' };
    }
  }
}

function launchDetachedInstaller(filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(filePath, [], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** 저장된 페어링 정보에서 업데이트를 내려받아도 되는 호스트 주소. */
export interface PairedHostOrigins {
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string;
  readonly namedTunnelUrl?: string;
  /** Quick 터널 주소는 Gist로 그때그때 알아내므로 저장되지 않는다. */
  readonly gistId?: string;
}

const PRIVATE_HOST_RE = /^(?:localhost|\[::1\]|127(?:\.\d+){3}|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2})$/;

/** 업데이트 주소가 페어링된 호스트의 것인지 확인한다. 저장된 페어링이 없으면 사설망·Tailscale 주소만 허용한다. */
export function isPairedHostUpdateUrl(raw: string, paired: PairedHostOrigins | null): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  if (paired === null) return PRIVATE_HOST_RE.test(url.hostname);
  if (paired.gistId && url.protocol === 'https:' && url.port === '' && /^[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(url.hostname)) return true;
  return [paired.lanUrl, paired.tailscaleUrl, paired.namedTunnelUrl].some(base => {
    try {
      return base !== undefined && new URL(base).origin === url.origin;
    } catch {
      return false;
    }
  });
}

/** 설치 파일이 링크가 아닌 일반 파일이고 SHA-256이 그대로인지 확인한다. */
async function matchesInstaller(filePath: string, sha256: string): Promise<boolean> {
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex') === sha256.toLowerCase();
}

/** 보조 PC의 Windows 설치판을 페어링된 호스트에서 받아 SHA-256이 일치할 때만 실행한다. */
export async function installWindowsUpdate(
  request: { readonly url: string; readonly sha256: string; readonly filename: string },
  deps: {
    readonly fetchImpl?: typeof fetch;
    readonly launchWindowsInstaller?: (filePath: string) => Promise<void> | void;
    /** 설치 파일을 둘 전용 폴더. 앱은 `userData/updates`를 쓴다. */
    readonly updatesDir?: string;
    /** 시험용 상위 폴더(`updatesDir`가 없을 때만 쓴다). */
    readonly tmpDir?: string;
    /** 내려받기 전에 주소를 확인한다. */
    readonly isTrustedUrl?: (url: string) => boolean;
    /** 검증 뒤 실행 직전 단계(안전 종료 등). 이 단계가 끝난 다음 파일을 한 번 더 검증한다. 문자열을 돌려주면 그 사유로 실행하지 않는다. */
    readonly beforeLaunch?: () => Promise<string | null>;
  } = {},
): Promise<{ ok: boolean; filePath?: string; launched?: boolean; error?: string }> {
  const { url, sha256, filename } = request;
  if (!isHttpOrHttpsUrl(url)) return { ok: false, error: 'http(s) 다운로드 URL만 허용됩니다.' };
  if (!isSha256Hex(sha256)) return { ok: false, error: 'SHA-256은 64자 16진수여야 합니다.' };
  if (!WINDOWS_UPDATE_FILENAME_RE.test(filename) || filename.includes('..')) {
    return { ok: false, error: '안전한 AI-Stro 설치 파일명만 허용됩니다.' };
  }
  if (deps.isTrustedUrl && !deps.isTrustedUrl(url)) {
    return { ok: false, error: '페어링된 메인 PC의 주소가 아니라서 내려받지 않았습니다.' };
  }
  const dir = deps.updatesDir ?? (deps.tmpDir === undefined ? null : path.join(deps.tmpDir, 'aistro-updates'));
  if (dir === null) return { ok: false, error: '설치 파일을 저장할 폴더가 정해지지 않았습니다.' };
  const filePath = path.join(dir, filename);
  const partPath = path.join(dir, `${randomUUID()}.part`);
  try {
    await mkdir(dir, { recursive: true });
    const existing = await lstat(filePath).catch(() => null);
    if (!(await lstat(dir)).isDirectory() || (existing !== null && !existing.isFile())) {
      return { ok: false, error: '업데이트 폴더에 링크가 있어 중단했습니다.' };
    }
    const response = await (deps.fetchImpl ?? fetch)(url, {
      signal: AbortSignal.timeout(WINDOWS_UPDATE_TIMEOUT_MS), redirect: 'manual',
    });
    if (response.type === 'opaqueredirect' || response.redirected || (response.status >= 300 && response.status < 400)) {
      return { ok: false, error: '설치 파일 주소가 다른 곳으로 바뀌어 중단했습니다.' };
    }
    if (!response.ok || !response.body) {
      return { ok: false, error: `설치 파일 다운로드가 실패했습니다 (HTTP ${response.status}).` };
    }
    const hash = createHash('sha256');
    let bytes = 0;
    await pipeline(
      response.body as unknown as AsyncIterable<Uint8Array>,
      async function* (source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > WINDOWS_UPDATE_MAX_BYTES) throw new Error('too-large');
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(partPath, { flags: 'wx' }),
    );
    if (hash.digest('hex') !== sha256.toLowerCase()) {
      return { ok: false, error: '설치 파일 무결성(SHA-256) 검증에 실패했습니다.' };
    }
    await rename(partPath, filePath);
  } catch {
    return { ok: false, error: '설치 파일 다운로드에 실패했습니다.' };
  } finally {
    await unlink(partPath).catch(() => undefined);
  }
  try {
    const refused = await deps.beforeLaunch?.() ?? null;
    if (refused !== null) return { ok: false, filePath, launched: false, error: refused };
    if (!await matchesInstaller(filePath, sha256)) {
      return { ok: false, filePath, launched: false, error: '설치 파일이 검증 뒤에 바뀌어 실행하지 않았습니다.' };
    }
    await (deps.launchWindowsInstaller ?? launchDetachedInstaller)(filePath);
  } catch {
    return { ok: false, filePath, launched: false, error: '설치 파일을 실행하지 못했습니다.' };
  }
  return { ok: true, filePath, launched: true };
}

/**
 * 메인 프로세스 서비스 조립(TASK-019 REQ-1). Electron 객체(창·대화상자·shell)는 index.ts가 주입한다.
 * - 세션: ChatService와 보조 터미널의 PtySessionManager
 * - 프로젝트: userData/projects.json, 열기·생성 시 허브 워처 → 투영 → 체이닝 엔진
 * - 설치: 호스트 러너(허용 명령만) + 번들 MinGit 우선 진단
 * - 감사: userData/audit.jsonl(메타데이터만)
 */

export type PushFn = <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;

export interface AppServicesOptions {
  readonly deepSeekWatcher?: {
    readonly enableBackground?: boolean;
    readonly watch?: typeof inspectSuspectedDeadlock;
  };
  readonly resolveLiveComputerUseProvider?: (env: NodeJS.ProcessEnv) => LiveVideoProvider | null;
  readonly headRequestedSkydiveLive?: (sessionId: string) => boolean;
  readonly readComputerUseCursor?: () => { readonly x: number; readonly y: number } | undefined;
  readonly awayPower?: AwayPowerMonitor;
  /** 피어 실행기와 Windows 설치기의 실행·네트워크 의존성(시험 주입용). */
  readonly peerExecutor?: Omit<PeerExecutorDeps, 'stagingRoot' | 'getClientAllowLevel'>;
  readonly windowsUpdate?: Parameters<typeof installWindowsUpdate>[1];
  readonly userDataDir: string;
  readonly resourcesPath: string;
  readonly push: PushFn;
  readonly showNotification?: (title: string, body: string) => void;
  readonly pickExportDest?: (projectName: string) => Promise<IpcInvokeMap['project:export-pick-dest']['response']>;
  readonly pickImportFile?: () => Promise<IpcInvokeMap['project:import-pick-file']['response']>;
  readonly pickDirectory: (defaultPath: string | undefined) => Promise<{ readonly canceled: boolean; readonly dirPath: string | null }>;
  /**
   * TASK-135: 첨부할 파일/폴더 선택 대화상자. 생략하면 Electron `dialog`를 직접 연다(시험은 가짜를 넘긴다). 고른 경로 목록만 돌려준다 — 검사는 이 모듈이 한다.
   */
  readonly pickAttachments?: (mode: 'file' | 'folder') => Promise<{ readonly canceled: boolean; readonly paths: readonly string[] }>;
  /** 검증된 localhost URL만 넘어온다. */
  readonly openExternalUrl: (url: string) => Promise<void>;
  /** 검증된 허용 루트 안 파일만 넘어온다. 성공 시 빈 문자열(Electron shell.openPath 규약). */
  readonly openPath: (filePath: string) => Promise<string>;
  readonly trashItem: (dir: string) => Promise<void>;
  /** 프로젝트가 바뀌거나 닫힐 때(격리 프리뷰 뷰 정리 등). */
  readonly onProjectChanged?: () => void;
  readonly getPreviewHost?: () => (Pick<ReturnType<typeof createIsolatedViewManager>, 'show' | 'setBounds' | 'close'> & { readonly activeViewCount?: () => number }) | null;
  readonly onGlobalThemeChanged?: (theme: 'nocturne' | 'paper') => void;
  /**
   * TASK-180(Q-27:2): 안전 종료의 마지막 두 단계를 `index.ts`가 맡긴다. `cleanupPreview`는 격리 프리뷰 뷰 정리, `quit`은 실제 앱 종료
   * (`quitCleanupDone`을 세운 뒤 `app.quit()`). 생략하면(시험) 정리·종료는 아무 일도 하지 않는다.
   */
  readonly shutdownHooks?: { readonly cleanupPreview: () => void | Promise<void>; readonly quit: () => void };
  /**
   * TASK-266(DEC-451): GitHub Releases 업데이터. 시험·개발 실행은 `disabled`/`enableBackground`로 자동 타이머·네트워크를 끈다.
   * `onInstallerLaunched`는 설치기 spawn 성공 뒤에만 호출되며, 여기서만 `app.quit()`을 연결한다.
   */
  readonly updater?: {
    readonly disabled?: boolean;
    readonly enableBackground?: boolean;
    readonly currentVersion?: string;
    readonly onInstallerLaunched?: () => void;
    readonly fetch?: FetchLike;
    readonly spawn?: SpawnLike;
    readonly platform?: NodeJS.Platform;
    readonly token?: string | null;
  };
}

/** TASK-135: 기본 첨부 선택 대화상자(Electron). 앱 밖(시험)에서는 `dialog`가 없어 오류를 던지고 호출부가 안내 문구로 바꾼다. */
async function pickAttachmentsWithElectron(mode: 'file' | 'folder'): Promise<{ readonly canceled: boolean; readonly paths: readonly string[] }> {
  const electron = await import('electron');
  const { dialog, BrowserWindow } = electron;
  if (typeof dialog?.showOpenDialog !== 'function') throw new Error('파일 선택 창을 쓸 수 없는 환경입니다.');
  const properties: Electron.OpenDialogOptions['properties'] = mode === 'folder' ? ['openDirectory', 'multiSelections', 'dontAddToRecent'] : ['openFile', 'multiSelections', 'dontAddToRecent'];
  const owner = BrowserWindow.getFocusedWindow();
  const result = owner === null ? await dialog.showOpenDialog({ properties }) : await dialog.showOpenDialog(owner, { properties });
  return { canceled: result.canceled, paths: result.canceled ? [] : result.filePaths };
}

const EXEC_TIMEOUT_MS = 10_000;
const VERSION = /\b\d+\.\d+(?:\.\d+)+(?:[-+][\w.-]+)?\b/;

function isFile(p: string): boolean {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

/** 셸 없이 실행, 비정상 종료는 예외(레지스트리 PATH 조회·taskkill용). */
const execFileText: ExecFileLike = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: EXEC_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout });
    });
  });

/** PowerShell은 콘솔 할당에만 쓴다. 로그인 실행 파일과 고정 인자를 리터럴로 전달한다. */
export function windowsLoginConsoleArgs(file: string, args: readonly string[], comSpec: string): string[] | null {
  const localPath = (value: string) => /^[a-z]:[\\/]/i.test(value) && !/["\x00-\x1f]/.test(value);
  if (!localPath(file)) return null;
  const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
  let argumentLine = '';
  if (file === comSpec && args[0] === '/d' && args[1] === '/c') {
    const scriptFile = args[2];
    const loginArgs = args.slice(3);
    if (scriptFile === undefined || !localPath(scriptFile) || !/\.(?:cmd|bat)$/i.test(scriptFile)
      || /[%!^&|<>()]/.test(scriptFile) || loginArgs.length > 1 || (loginArgs.length === 1 && loginArgs[0] !== 'login')) return null;
    argumentLine = '/d /s /c ""' + scriptFile + '"' + (loginArgs.length ? ' login' : '') + '"';
  } else {
    if (args.length > 2 || args.some((arg, i) => arg !== 'login' && !(i === 0 && localPath(arg)))
      || (args.length === 2 && args[0] === 'login')) return null;
    argumentLine = args.map(arg => arg === 'login' ? arg : '"' + arg + '"').join(' ');
  }
  const script = 'Start-Process -FilePath ' + literal(file)
    + (argumentLine === '' ? '' : ' -ArgumentList ' + literal(argumentLine))
    + ' -ErrorAction Stop';
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function toUpdatePayload(state: UpdateState): AppUpdateStatePayload {
  return {
    status: state.status,
    reason: state.reason,
    message: state.message,
    currentVersion: state.currentVersion,
    latestVersion: state.latestVersion,
    releaseUrl: state.releaseUrl,
    releaseNotes: state.releaseNotes,
    progressPct: state.progressPct,
    transferredBytes: state.transferredBytes,
    totalBytes: state.totalBytes,
    checksumProvided: state.checksumProvided,
    checksumVerified: state.checksumVerified,
    checkedAt: state.checkedAt,
  };
}

function officeParseFail(reason: Extract<PreviewOfficeParseResponse, { ok: false }>['reason'], error: string): PreviewOfficeParseResponse {
  return { ok: false, reason, error };
}

/** TASK-425(REQ-1): 마법사 2단계에서 사용자가 명시 변경한 요금제(특히 `disabled`)만 기존 `planOverrides`에 병합한다. */
export function computeWizardPlanOverrides(
  requested: Partial<PersonalPlansConfig> | undefined,
  baseline: PersonalPlansConfig,
  currentOverrides: GlobalAppSettings['planOverrides'],
): GlobalAppSettings['planOverrides'] | null {
  if (requested === undefined) return null;
  const next: Record<string, string> = { ...(currentOverrides ?? {}) };
  let changed = false;
  for (const key of ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const) {
    const reqVal = requested[key];
    if (reqVal === undefined) continue;
    if (reqVal !== baseline[key] || (currentOverrides?.[key] !== undefined && currentOverrides[key] !== reqVal)) {
      if (next[key] !== reqVal) {
        next[key] = reqVal;
        changed = true;
      }
    }
  }
  return changed ? (next as NonNullable<GlobalAppSettings['planOverrides']>) : null;
}

export async function createAppServices(options: AppServicesOptions) {
  let remoteHost: RemoteHostService | undefined;
  const rendererPush = options.push;
  const queuedChat = new Map<string, Map<string, IpcEventMap['chat:queued-updated']['items']>>();
  options = {
    ...options,
    push: (channel, payload) => {
      remoteHost?.publishEvent(channel, payload);
      rendererPush(channel, payload);
    },
  };
  // 구형 환경에 남아 있는 토큰을 자식 프로세스에 전달하지 않는다.
  delete process.env.AISTRO_DISCORD_BOT_TOKEN;
  // SEC-107: 업데이트 토큰도 여기서 한 번 읽고 환경에서 지워 자식 프로세스 상속을 차단한다.
  const updateToken = takeUpdateToken(process.env);
  const platform = process.platform;
  let registryDirs = platform === 'win32' ? await readRegistryPathDirs(execFileText, process.env, system32Path(process.env, 'reg.exe')).catch(() => []) : [];
  const env = buildChildEnv(process.env, registryDirs, platform);
  const processPathAtLaunch = process.env.PATH;
  const pathExt = platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD') : '';
  let resolver = createExecutableResolver(getPathValue(env, platform).split(path.delimiter), isFile, pathExt);
  let resolverRefreshId = 0;
  let appliedResolverRefreshId = 0;
  /** 설치 직후 새 PATH(레지스트리)를 다시 읽어 실행 파일 탐색을 갱신한다. */
  async function refreshResolver(): Promise<void> {
    if (platform !== 'win32') return;
    const refreshId = ++resolverRefreshId;
    const dirs = await readRegistryPathDirs(execFileText, process.env, system32Path(process.env, 'reg.exe')).catch(() => registryDirs);
    if (refreshId < appliedResolverRefreshId) return;
    appliedResolverRefreshId = refreshId;
    registryDirs = dirs;
    const nextPath = getPathValue(buildChildEnv({ PATH: processPathAtLaunch }, registryDirs, platform), platform);
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.Path = nextPath;
    process.env.PATH = nextPath;
    resolver = createExecutableResolver(nextPath.split(path.delimiter), isFile, pathExt);
  }
  const resolveExecutable = (name: string) => resolver(name);
  const comSpec = resolveComSpec(env);
  const grokProfileDir = path.join(options.userDataDir, 'grok-profile');
  const resolveGrokExecutable = () => GROK_EXECUTABLE_NAMES.map(resolveExecutable).find(found => found !== null) ?? null;
  let grokQuotaInFlight: ReturnType<typeof probeGrokQuota> | undefined;
  function probeIsolatedGrokQuota(): ReturnType<typeof probeGrokQuota> {
    grokQuotaInFlight ??= probeGrokQuota({
      command: disposed ? null : resolveGrokExecutable(), baseEnv: env, platform, grokHome: grokProfileDir, timeoutMs: 5_000,
    }).finally(() => { grokQuotaInFlight = undefined; });
    return grokQuotaInFlight;
  }

  const setupProcessEnv = () => filterDriverEnvForCli('codex', env, false);
  const runVersionOnce: VersionRunner = (command, args) =>
    new Promise(resolve => {
      execFile(command, [...args], { timeout: VERSION_PROBE_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', env: setupProcessEnv() }, (error, stdout, stderr) => {
        resolve(versionExecResultFromCallback(error, stdout, stderr));
      });
    });
  const runVersion = withVersionProbeRetry(runVersionOnce);
  const hostExec = (file: string, args: readonly string[], options: Parameters<HostExec>[2] & { readonly env?: NodeJS.ProcessEnv }): ReturnType<HostExec> =>
    new Promise(resolve => {
      const { signal } = options;
      let stopping: Promise<void> | undefined;
      // 신호가 있으면 제한 시간도 호출자가 신호로 알린다. 하위 프로세스까지 끝낸 뒤 결과를 돌려준다.
      const child = execFile(file, [...args], { ...(signal === undefined ? { timeout: options.timeoutMs } : {}), windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: options.env ?? setupProcessEnv() }, (error, stdout, stderr) => {
        signal?.removeEventListener('abort', stop);
        const result = { exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: stdout + stderr };
        void (stopping ?? Promise.resolve()).then(() => resolve(result));
      });
      function stop(): void {
        stopping ??= child.pid === undefined ? Promise.resolve() : killTree(child.pid).catch(error => {
          recordError('setup.cancel', error);
          child.kill();
        });
      }
      if (signal?.aborted === true) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    });
  const spawnDetached: HostSpawn = async (file, args, cwd, envOverride) => {
    const childEnv = { ...setupProcessEnv() };
    for (const [name, value] of Object.entries(envOverride ?? {})) {
      if (platform === 'win32') {
        for (const key of Object.keys(childEnv)) if (key.toUpperCase() === name.toUpperCase()) delete childEnv[key];
      }
      childEnv[name] = value;
    }
    if (platform === 'win32') {
      const launchArgs = windowsLoginConsoleArgs(file, args, comSpec);
      if (launchArgs === null) return false;
      const powershell = system32Path(env, 'WindowsPowerShell/v1.0/powershell.exe');
      return new Promise(resolve => {
        execFile(powershell, launchArgs, { cwd, env: childEnv, timeout: EXEC_TIMEOUT_MS, windowsHide: true, shell: false },
          error => resolve(error === null));
      });
    }
    return new Promise(resolve => {
      const child = spawn(file, [...args], { cwd, env: childEnv, detached: true, stdio: 'ignore', shell: false });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });
  };

  const auditLogPath = path.join(options.userDataDir, 'audit.jsonl');
  const audit = createAuditLog({ filePath: auditLogPath });
  const writeAudit = (record: Readonly<Record<string, string | number | boolean | null>>) => { void audit.write(record); };
  const errorLog = createErrorLog({ filePath: path.join(options.userDataDir, 'logs', 'error.log') });
  const recordError = (scope: string, error: unknown, meta?: Readonly<Record<string, string | number | boolean | null | undefined>>) => {
    void errorLog.record(scope, error, meta);
  };
  let disposed = false;
  const safePush: AppServicesOptions['push'] = (channel, payload) => {
    if (disposed) return;
    try { options.push(channel, payload); } catch (error) { recordError('ipc.push', error, { channel }); }
  };
  const nowIso = () => new Date().toISOString();
  const makeDispatchLedger = () => createDispatchLedger({
    userDataDir: options.userDataDir,
    onUnreadable: error => recordError('dispatch.ledger', error),
  });
  let dispatchLedger = makeDispatchLedger();
  const restartState = await openRestartState(options.userDataDir);
  writeAudit({ kind: 'restart', at: nowIso(), action: 'restart-detected', ...restartState.detection });

  // ── 프로젝트 ──────────────────────────────────────────────────────
  const bundledGit = path.join(options.resourcesPath, 'mingit', 'cmd', 'git.exe');
  const gitExecutable = () => (isFile(bundledGit) ? bundledGit : resolveExecutable('git.exe'));
  let awayMode: AwayModeSettings | undefined;
  const awayNotice = createAwayNotice({
    activeHead: () => active === null ? null : activeHeadOf(active.project.id),
    isStopped: () => stopped || disposed,
    send: (sessionId, text) => chat.sendInternal(sessionId, [{ type: 'text', text }], 'chain'),
    onError: error => recordError('away.notice', error),
  });
  async function prioritizeAwayNoticeForHead(projectId: string | undefined): Promise<boolean> {
    if (projectId === undefined || projectId !== active?.project.id || !awayNotice.hasPending()) return false;
    const sent = await awayNotice.flush();
    return sent || awayNotice.hasPending();
  }
  const settings = createGlobalSettings({
    userDataDir: options.userDataDir,
    onThemeChanged: options.onGlobalThemeChanged,
    onAwayModeChanged: next => {
      const previous = awayMode;
      awayMode = next;
      awayMonitor.sync(next);
      options.push('away:changed', next);
      runEffect('away.notice', awayNotice.changed(previous, next));
    },
  });
  const awayMonitor = createAwayMonitor({
    now: Date.now,
    ...(options.awayPower === undefined ? {} : { power: options.awayPower }),
    schedule: (task, delayMs) => {
      const timer = setTimeout(task, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    commit: async transition => {
      const result = await settings.updateAway(transition);
      if (!result.ok) throw new Error(result.error ?? '자리비움 상태 저장 실패');
    },
    onError: error => recordError('away.monitor', error),
    onReturn: current => {
      // 기존 채널의 동일 스냅샷 2회는 복귀 신호다. 첫 신호 전에 렌더러가 다시 열려도 감지한다.
      options.push('away:changed', current);
      options.push('away:changed', current);
    },
  });
  const notifications = createNotificationService({
    settings: async () => (await settings.read()).settings.notifications,
    show: options.showNotification,
  });
  let transferStateAccess: Promise<void> | null = null;
  function afterTransferWrite<Args extends unknown[], Result>(write: (...args: Args) => Promise<Result>) {
    return (...args: Args): Promise<Result> => transferStateAccess === null ? write(...args) : transferStateAccess.then(() => write(...args));
  }

  const activityStorage = createActivityStore({ userDataDir: options.userDataDir });
  const activity = {
    ...activityStorage,
    record: afterTransferWrite(activityStorage.record),
    recordHubEvent: afterTransferWrite(activityStorage.recordHubEvent),
  };
  const effects = new Set<Promise<void>>();
  function runEffect(scope: string, work: Promise<unknown>): void {
    const running = work.then(() => undefined, error => recordError(scope, error));
    effects.add(running);
    void running.then(() => effects.delete(running));
  }
  function recordActivity(input: Parameters<typeof activity.record>[0]): void {
    runEffect('activity.record', activity.record(input).then(event => options.push('activity:recorded', { event })));
  }
  // TASK-147(DEC-217): 마지막 실시간 감지 스냅샷(`quota:state`)을 담아 두고 전역 요금제 계산에 쓴다. `quota`는 아래에서 만들어지므로 지연 참조(초기화 순환 방지).
  let latestPlanQuota: GlobalPlanQuota | null = null;
  const projects = createProjectService({
    registryPath: path.join(options.userDataDir, 'projects.json'),
    // 렌더러 `resolveGlobalPlans`와 같은 우선순위: 수동 보정 > 실시간 감지(미설치 disabled·딥시크 자동 활성화 금지) > 폴백.
    globalPlans: async () => resolveGlobalPlansFromQuota(latestPlanQuota, (await settings.read()).settings),
    onError: (scope, error, meta) => recordError(scope, error, meta),
    initGit: (cwd) =>
      new Promise<void>((resolve, reject) => {
        const git = gitExecutable();
        if (git === null) return reject(new Error('git을 찾을 수 없습니다.'));
        execFile(git, ['init', '--quiet'], { cwd, timeout: 30_000, windowsHide: true }, (error, _stdout, stderr) => {
          if (error) {
            recordError('project.initGit', error, { cwd, git, stderr: stderr?.slice(0, 200) ?? null });
            reject(error);
          } else {
            resolve();
          }
        });
      }),
  });
  await projects.migratePermissionPolicies(path.join(options.userDataDir, 'project-permission-policies.json'));

  // TASK-328(DEC-487): 앱 기동 시점의 등록 프로젝트 유무. 이 세션에서 만든 첫 프로젝트는 완전 첫 설치로 본다.
  const existingProjectsAtBoot = (await projects.listRegistered().catch(() => [])).length > 0;
  const versionBriefStateFile = path.join(options.userDataDir, 'last-briefed-version.json');

  // 보안 리뷰 H1: 등록 폴더는 세션 cwd·프리뷰 루트가 되므로 민감 폴더(드라이브 루트·홈·시스템·AppData 등)는 받지 않는다.
  const sensitiveEnv: SensitiveDirEnv = {
    homeDir: os.homedir(),
    userDataDir: options.userDataDir,
    systemRoot: env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows',
    programFiles: [env['ProgramFiles'], env['ProgramFiles(x86)'], env['ProgramW6432']].filter((v): v is string => typeof v === 'string' && v !== ''),
    programData: env['ProgramData'] ?? 'C:\\ProgramData',
  };
  async function rejectSensitiveDir(input: unknown): Promise<string | null> {
    if (typeof input !== 'string' || isSensitiveProjectDir(input, sensitiveEnv)) return '프로젝트로 쓸 수 없는 폴더입니다(드라이브 루트·홈·시스템 폴더 제외).';
    const real = await realpath(input).catch(() => null);
    if (real !== null && isSensitiveProjectDir(real, sensitiveEnv)) return '프로젝트로 쓸 수 없는 폴더입니다(드라이브 루트·홈·시스템 폴더 제외).';
    return null;
  }

  async function isAllowedCwd(cwd: string): Promise<string | null> {
    try {
      if (await rejectSensitiveDir(cwd) !== null) return null;
      const real = pathKey(await realpath(cwd));
      const { projects: list } = await projects.list();
      return list.find((p) => pathKey(p.dirPath) === real)?.dirPath ?? null;
    } catch {
      return null;
    }
  }

  // ── 세션 ──────────────────────────────────────────────────────────
  const adapterDeps: AdapterDeps = {
    resolveExecutable,
    platform,
    osBuild: platform === 'win32' ? windowsBuild(os.release()) : null,
    homeDir: os.homedir(),
    env,
    comSpec,
    fs: nodeAdapterFs,
    runVersion: runVersionOnce,
  };
  const adapters = createAdapterRegistry(adapterDeps);
  const sessions = createSessionService({
    push: (channel, payload) => {
      if (channel === 'model:switch-state') {
        const state = payload as ModelSwitchStatePayload;
        publishModelSwitch(state);
      } else options.push(channel, payload);
    },
    adapters,
    isAllowedCwd,
    mtimeMs: async (file) => (await stat(file)).mtimeMs,
    audit: writeAudit,
  });
  const killTree = createTaskkillTreeKiller(execFileText, platform === 'win32' ? system32Path(env, 'taskkill.exe') : 'taskkill.exe');
  const manager = new PtySessionManager({
    spawn: nodePtySpawn,
    killTree,
    adapters,
    events: {
      ...sessions.events,
      onState(event) {
        sessions.events.onState?.(event);
        chat.onTerminalState(event.sessionId, event.to);
      },
      onWarning(event) {
        if (event.code === 'KILL_TREE_FAILED') chat.onTerminalKillFailure(event.sessionId);
      },
    },
  });
  sessions.bind(manager);
  const chatStorage = new ChatStore(options.userDataDir);
  const store = {
    readPage: chatStorage.readPage.bind(chatStorage),
    getSession: chatStorage.getSession.bind(chatStorage),
    listByProject: chatStorage.listByProject.bind(chatStorage),
    flush: chatStorage.flush.bind(chatStorage),
    appendItem: afterTransferWrite(chatStorage.appendItem.bind(chatStorage)),
    upsertSession: afterTransferWrite(chatStorage.upsertSession.bind(chatStorage)),
    clearProviderRef: afterTransferWrite(chatStorage.clearProviderRef.bind(chatStorage)),
    markKickoffSent: afterTransferWrite(chatStorage.markKickoffSent.bind(chatStorage)),
    resetSessionForNewChat: afterTransferWrite(chatStorage.resetSessionForNewChat.bind(chatStorage)),
    undoLastTurn: afterTransferWrite(chatStorage.undoLastTurn.bind(chatStorage)),
    undoToTurn: afterTransferWrite(chatStorage.undoToTurn.bind(chatStorage)),
    deleteProjectSessions: afterTransferWrite(chatStorage.deleteProjectSessions.bind(chatStorage)),
  };
  const removingProjects = new Set<string>();
  async function trustedProject(projectId: string) {
    if (removingProjects.has(projectId)) return null;
    const project = await projects.find(projectId);
    if (!project || await isAllowedCwd(project.dirPath) === null) return null;
    return project;
  }
  const getProject = trustedProject;
  let developerMode: GlobalAppSettings['developerMode'];
  let apiTokenModes: GlobalAppSettings['apiTokenModes'];
  // TASK-185(DEC-264 · Q-147): Computer Use(브라우저·데스크톱 제어) 동기 사본 — 시작 때 읽고 설정 갱신 때 바뀐다. 없으면(기본) 둘 다 꺼짐.
  let computerUseSettings: GlobalAppSettings['computerUse'];
  // TASK-499: 로컬 AI 설정 동기 사본 — Body 세션의 local_ai_helper MCP 자동 활성화에 쓴다(설정 갱신 때 바뀐다).
  let currentLocalAiSettings: GlobalAppSettings['localAi'];
  // TASK-275(DEC-456 · DEC-463 · Q-290:2): 2단계 6-AI 경량 AI 안전 분류기 ON/OFF 동기 사본(기본 true).
  let currentSafetyClassifierEnabled = true;
  // TASK-285(Q-290:2 · DEC-457): Claude Code Mode 전역 토글 동기 사본(기본 false).
  let currentClaudeCodeMode = DEFAULT_CLAUDE_CODE_MODE;
  // TASK-459(DEC-544 · Q-358: 1안): 딥리서치 자료조사 모드 전역 토글 동기 사본(기본 false).
  let currentDeepResearchMode = false;
  const safetyClassifier = createSafetyClassifier({
    getPlans: async () => resolveGlobalPlansFromQuota(latestPlanQuota, (await settings.read()).settings),
    getAvailableClis: () => listAvailableClassifierClis(resolveExecutable),
    runner: createCliSafetyClassifierRunner({ resolveExecutable, env, platform, killTree, comSpec }),
    now: () => Date.now(),
  });
  const computerUseDir = path.join(options.userDataDir, 'computer-use');
  const estopFilePath = path.join(computerUseDir, 'estop.flag');
  const leaseFilePath = path.join(computerUseDir, 'control-lease.json');
  const desktopMcpEntryPath = path.resolve(__dirname, '../computer-use/mcp-entry.js').replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
  const localAiMcpEntryPath = path.resolve(__dirname, '../local-ai/mcp-entry.js').replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
  const localVerifyEntryPath = path.resolve(__dirname, '../mcp-toolbox/local-verify-entry.js').replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
  const mcpToolboxStore = createMcpToolboxStore({
    userDataDir: options.userDataDir,
    onError: (scope, error) => recordError(scope, error),
  });
  let mcpToolboxState: McpToolboxState = emptyMcpToolboxState();
  /** E-STOP 표식 쓰기는 순서대로 한 줄로 처리한다(켬/끔이 뒤바뀌어 마지막 상태와 어긋나지 않게). */
  let estopWrites: Promise<void> = Promise.resolve();
  const overlay = createActionOverlayChannel();
  const unsubscribeOverlay = overlay.subscribe(event => {
    if (stopped || disposed || !skydive) return;
    options.push('computer-use:overlay', {
      id: event.id, action: event.kind, label: event.label, at: event.createdAtMs,
      ttlMs: event.expiresAtMs - event.createdAtMs,
      ...(event.x === undefined ? {} : { x: event.x }),
      ...(event.y === undefined ? {} : { y: event.y }),
    });
  });
  const readCursor = options.readComputerUseCursor ?? (() => {
    if (!screen || platform !== 'win32') return undefined;
    return screen.dipToScreenPoint(screen.getCursorScreenPoint());
  });
  let skydive: {
    readonly sessionId: string;
    readonly policy: ComputerUseSkydivePolicy;
    readonly controller: ReturnType<typeof createSkydiveSessionController>;
    readonly watcher: ReturnType<typeof createHumanOverrideWatcher>;
    readonly provider: LiveVideoProvider | null;
    readonly cursorTimer: ReturnType<typeof setInterval>;
    cursorTarget?: { readonly x: number; readonly y: number; readonly deadline: number };
  } | undefined;
  function clearSkydive(): void {
    if (!skydive) return;
    clearInterval(skydive.cursorTimer);
    skydive.controller.stop();
    overlay.clear();
    skydive = undefined;
  }
  function sampleSkydiveCursor(): void {
    if (!skydive || stopped || disposed) return;
    try {
      const point = readCursor();
      if (!point) return;
      const target = skydive.cursorTarget;
      if (target && target.deadline >= Date.now() && point.x === target.x && point.y === target.y) {
        skydive.watcher.recordAiCursor(point.x, point.y);
        delete skydive.cursorTarget;
      } else {
        skydive.watcher.observeCursor(point.x, point.y);
      }
    } catch {
      skydive.watcher.observeUserKeyInput();
    }
  }
  function withSkydive(state: ComputerUseStatePayload): ComputerUseStatePayload {
    const current = skydive?.controller.getState();
    return {
      ...state,
      skydive: {
        policy: skydive?.policy ?? computerUseSettings?.skydivePolicy ?? 'auto-hybrid',
        mode: stopped || disposed ? 'stopped' : current?.status ?? 'stopped',
        liveConfirmed: current?.status === 'active-live',
        humanOverridden: skydive?.watcher.isTriggered() ?? false,
        pendingReason: current?.status === 'awaiting-initial-confirm' ? current.initialDecision.reason
          : skydive && skydive.provider === null && skydive.policy !== 'diff-only'
            ? '라이브 API 미설정 — 절약형 Diff로 실행' : null,
      },
    };
  }
  const cuGuard = createComputerUseControlGuard({
    isEstopActive: () => stopped || disposed,
    onStateChange: (state) => {
      if (disposed) return;
      const sessionId = state.holder?.sessionId;
      if (skydive?.sessionId !== sessionId) {
        clearSkydive();
        if (sessionId !== undefined && !stopped) {
          const policy = computerUseSettings?.skydivePolicy ?? 'auto-hybrid';
          let provider: LiveVideoProvider | null = null;
          let headRequestedLive = false;
          try {
            provider = (options.resolveLiveComputerUseProvider ?? resolveLiveComputerUseProvider)(env);
            headRequestedLive = options.headRequestedSkydiveLive?.(sessionId) === true;
          } catch {
            provider = null;
          }
          const watcher = createHumanOverrideWatcher({
            graceMs: 0,
            onOverride: () => options.push('computer-use:state', withSkydive(cuGuard.getState())),
          });
          skydive = {
            sessionId,
            policy,
            watcher,
            provider,
            cursorTimer: setInterval(sampleSkydiveCursor, 25).unref(),
            controller: createSkydiveSessionController({
              userPolicy: policy,
              headRequestedLive,
              liveProvider: provider,
              isEstopActive: () => stopped || disposed,
              humanOverride: watcher,
            }),
          };
          sampleSkydiveCursor();
        }
      }
      options.push('computer-use:state', withSkydive(state));
    },
    leaseFilePath,
  });
  const skydiveBridge = await startSkydiveActionBridge((sessionId, preview) => {
    if (stopped || disposed) return 'E-STOP 상태입니다.';
    if (!skydive || skydive.sessionId !== sessionId || cuGuard.getState().grant?.sessionId !== sessionId) {
      return '화면 제어 허가가 필요합니다.';
    }
    sampleSkydiveCursor();
    const check = skydive.controller.canExecuteAction();
    if (!check.allowed) return check.reason;
    if ('x' in preview) {
      skydive.cursorTarget = { x: preview.x, y: preview.y, deadline: Date.now() + 10_000 };
    } else {
      delete skydive.cursorTarget;
    }
    overlay.emitActionPreview(preview);
    return null;
  }, error => recordError('computer-use.skydive-bridge', error)).catch(error => {
    recordError('computer-use.skydive-bridge', error);
    return null;
  });
  const localVerifyFor = (workspaceRoot: string | undefined) => (
    workspaceRoot !== undefined && path.isAbsolute(workspaceRoot) ? {
      execPath: process.execPath,
      entryScriptPath: localVerifyEntryPath,
      workspaceRoot,
      estopFilePath,
    } : undefined
  );
  const mcpToolboxView = (state: McpToolboxState) => buildMcpToolboxView({
    state,
    env: process.env,
    estop: stopped || disposed,
    projectId: active?.project.id ?? null,
    localVerify: localVerifyFor(active?.project.dirPath),
  });
  const pluginStore = createPluginStore({ userDataDir: options.userDataDir, resolveGit: gitExecutable });
  const createDriver = createProtocolDriverFactory({
    onAvailableModels: (cli, models) => {
      void dynamicModelCatalog.ingestProviderModels(cli, models).catch(() => undefined);
    },
    isEstopActive: () => stopped || disposed,
    resolvePluginDirs: (cli, context) => pluginStore.listActivePluginDirsSync({
      targetCli: cli,
      projectPath: context?.workspaceRoot ?? active?.project.dirPath,
    }),
    resolveCliOverride: cli => {
      if (developerMode?.enabled !== true || stopped || disposed) return undefined;
      const override = developerMode.cliOverrides?.[cli];
      if (!override?.executablePath) return undefined;
      if (!validateDevModeCliOverride(cli, override).ok) return undefined;
      try {
        const exePath = override.executablePath.trim();
        const stat = lstatSync(exePath);
        if (!stat.isSymbolicLink() && stat.isFile()) {
          return { executablePath: exePath };
        }
      } catch {
        return undefined;
      }
      return undefined;
    },
    resolveComputerUse: cli => computerUseSettings?.[cli] === true,
    computerUseMcpServer: sessionContext => ({
      name: 'ai_stro_desktop',
      command: process.execPath,
      args: [desktopMcpEntryPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        [ESTOP_ENV]: estopFilePath,
        [LEASE_ENV]: leaseFilePath,
        ...((sessionContext?.sessionId && skydiveBridge?.sessionEnv(sessionContext.sessionId))
          || { [SKYDIVE_PORT_ENV]: '0' }),
        ...(sessionContext?.sessionId ? { [LEASE_SESSION_ENV]: sessionContext.sessionId } : {}),
      },
    }),
    resolveRoleMcpServers: input => buildRoleMcpServers({
      estop: stopped || disposed,
      projectId: input.projectId,
      roleKey: input.roleKey,
      state: mcpToolboxState,
      env: process.env,
      localVerify: localVerifyFor(input.workspaceRoot),
    }).mcpServers,
    // TASK-499 (TASK-493 §6): Body 세션에만 local_ai_helper MCP를 자동 주입한다(Head는 null).
    localAiHelperMcpServer: sessionContext => buildLocalAiHelperMcpServer({
      role: sessionContext?.role,
      estopActive: stopped || disposed,
      settings: currentLocalAiSettings,
      workspaceRoot: sessionContext?.workspaceRoot ?? active?.project.dirPath ?? '',
      nodeExecutable: process.execPath,
      mcpEntryPath: localAiMcpEntryPath,
    }),
    resolveClaudeCodeMode: () => currentClaudeCodeMode,
    resolveRoleMcpContext: () => ({
      projectId: active?.project.id ?? '',
      roleKey: '',
      workspaceRoot: active?.project.dirPath ?? '',
    }),
    prepareRoleMcpConfig: input => writeMergedClaudeMcpConfig({
      estop: stopped,
      projectId: input.projectId,
      roleKey: input.roleKey,
      state: mcpToolboxState,
      env: process.env,
      localVerify: path.isAbsolute(input.workspaceRoot) ? {
        execPath: process.execPath,
        entryScriptPath: localVerifyEntryPath,
        workspaceRoot: input.workspaceRoot,
        estopFilePath,
      } : undefined,
      userDataDir: options.userDataDir,
      computerUse: input.computerUse,
      desktopMcpEntry: {
        execPath: process.execPath,
        entryScriptPath: desktopMcpEntryPath,
        estopFilePath,
        leaseFilePath,
      },
    }),
    prepareClaudeDesktopMcp: () => writeClaudeDesktopMcpConfig({
      userDataDir: options.userDataDir, execPath: process.execPath, entryScriptPath: desktopMcpEntryPath, estopFilePath, leaseFilePath,
    }),
    resolveExecutable, env, homeDir: os.homedir(), platform, adapters, killTree, comSpec,
    resolveLiveEnv: () => mergeLiveUserApiEnv(env, { platform }),
    claudeApiProfileDir: path.join(options.userDataDir, 'claude-api-profile'),
    deepseekProfileDir: path.join(options.userDataDir, 'deepseek-profile'), // TASK-138: 격리 CLAUDE_CONFIG_DIR(사용자의 ~/.claude와 분리)
    grokProfileDir, // TASK-156: 격리 GROK_HOME(사용자의 ~/.grok과 분리, failClosed 훅 설정 포함)
    runVersion,
    resolveApiTokenMode: cli => ({
      mode: apiTokenModes?.[cli] ?? 'off',
      exhausted: latestQuota?.[cli]?.condition === 'exhausted',
    }),
    onClaudeRateLimit: windows => {
      void quota.recordLiveQuota('claude', windows, active?.project.dirPath)
        .catch(error => recordError('quota.live', error));
    },
  });
  // TASK-118(DEC-133·DEC-139) 임시 장치 — 제거 후보: 임시 장치 원격 승인 서비스. 설정은 동기 사본으로 읽는다(아래에서 시작 때 읽고 설정 갱신 때 바꾼다).
  // 원격 요청을 여는 쪽(전송 수단)은 후속 작업이 `remoteApproval.open`을 부른다. 설정이 없으면(기본) 꺼짐이다.
  // 채팅 서비스의 푸시 연결이 이 서비스를 부르므로 채팅 서비스보다 먼저 만든다(결정 전달은 지연 호출이라 `chat`은 나중에 채워져도 된다).
  let remoteApprovalSettings: GlobalAppSettings['remoteApproval'];
  const totpSession = createTotpSession({ now: Date.now });
  const totpEncryption = {
    isAvailable: () => process.platform === 'win32' && safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext: string) => safeStorage.encryptString(plaintext),
    decrypt: (ciphertext: Buffer) => safeStorage.decryptString(ciphertext),
  };
  const totp = createTotpStore({
    filePath: path.join(options.userDataDir, 'remote-totp.bin'),
    now: Date.now,
    encryption: totpEncryption,
  });
  /** 드라이브 백업 화면을 처음 쓸 때만 모듈을 불러온다. */
  let driveBackupLoading: ReturnType<typeof loadDriveBackup> | undefined;
  async function loadDriveBackup() {
    const { createDriveBackupService, createDriveTokenStore } = await import('../drive-backup/index.js');
    const tokenStore = createDriveTokenStore({ userData: options.userDataDir, encryption: totpEncryption });
    return { tokenStore, service: createDriveBackupService({
      userData: options.userDataDir, tokenStore, isEstopActive: () => stopped || disposed,
    }) };
  }
  const driveBackup = () => driveBackupLoading ??= loadDriveBackup();
  const remoteApproval = createRemoteApprovalService({
    settings: () => remoteApprovalSettings,
    verifyTotp: totp.verify,
    totpSession,
    now: () => Date.now(),
    schedule: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); },
    decide: async (sessionId, approvalId, decision, token, turnId) => {
      const identity = chat.sessionIdentity(sessionId);
      const ok = await chat.decideRemoteApproval(sessionId, approvalId, decision, token, turnId);
      if (ok && identity !== null) runEffect('activity.remote-approval', recordApproval(identity)); // 클릭 결정과 같은 활동 기록
      return ok;
    },
    challenge: payload => options.push('remote-approval:challenge', payload),
    audit: record => writeAudit({ ...record }),
  });

  const resumeAllow = new Map<string, Map<string, ResumeTarget>>();
  const resumeDone = new Map<string, Set<string>>();

  /** 로그인하지 않은 AI라서 보류한 자동 배정(프로젝트별, 로그인이 확인되면 다시 시도). 한도 감지가 먼저 돌 수 있어 앞에서 만든다. */
  const loginHeldDispatches = new Map<string, { readonly cli: CliId; readonly event: TaskIssuedEvent }[]>();
  const blockerPingRelay = createBlockerPingRelay({ now: () => Date.now() });
  /** 웹 오염 Head 턴의 알림을 막는 동안만 들어 있는 프로젝트 ID. */
  const taintedHeadPushes = new Set<string>();
  const progressReportRelay = createProgressReportRelay({ now: () => Date.now() });
  const pendingProgressAutoResume = new Map<string, { readonly taskId: string | null; readonly prompt: string }>();
  const pendingReportPrechecks = new Map<string, string>();
  const activeBodyTasks = new Map<string, { readonly projectId: string; readonly taskId: string; readonly turnId: string; readonly isStart: boolean }>();
  const failedBodyStarts = new Map<string, string>();
  const preflightRetries = new Map<string, NodeJS.Timeout>();
  const autoDispatchAttempts = new Map<string, { dropped: boolean }>();
  const rollingArchiveInflight = new Set<string>();
  const PRECHECK_TASK_RE = /\b(TASK-\d{3,}(?:-(?:R|H)\d+)?)\b/;
  function scheduleRollingArchive(projectId: string): void {
    if (rollingArchiveInflight.has(projectId)) return;
    const runtime = runtimes.get(projectId);
    if (!runtime) return;
    const head = activeHeadOf(projectId);
    if (head?.state !== 'IDLE_PROMPT') return;
    rollingArchiveInflight.add(projectId);
    runEffect('hub.rolling-archive', runRollingArchive({
      projectDir: runtime.project.dirPath,
      isHeadIdle: true,
    }).finally(() => {
      rollingArchiveInflight.delete(projectId);
    }));
  }
  const modelProbeProcess = (cli: 'claude' | 'codex' | 'copilot' | 'grok') => ({
    cwd: os.homedir(), env: filterDriverEnvForCli(cli, env, true), platform, killTree, comSpec,
  });
  const modelProbeCommand = (...names: string[]) => {
    for (const name of names) {
      const command = resolveExecutable(name);
      if (command !== null) return command;
    }
    return null;
  };
  const dynamicModelCatalog = createDynamicModelCatalog({
    providerProbes: {
      claude: (timeoutMs) => probeClaudeLiveModels({
        ...modelProbeProcess('claude'), timeoutMs, command: modelProbeCommand('claude.exe', 'claude.cmd', 'claude'),
      }),
      codex: (timeoutMs) => probeCodexLiveModels({
        ...modelProbeProcess('codex'), timeoutMs, command: modelProbeCommand('codex.exe', 'codex.cmd', 'codex'),
      }),
      copilot: (timeoutMs) => probeAcpLiveModels({
        ...modelProbeProcess('copilot'), timeoutMs, command: modelProbeCommand('copilot.cmd', 'copilot.exe', 'copilot'),
      }, ['--acp', '--stdio', '--disable-builtin-mcps']),
      grok: (timeoutMs) => probeAcpLiveModels({
        ...modelProbeProcess('grok'), timeoutMs, command: modelProbeCommand(...GROK_EXECUTABLE_NAMES, 'grok'),
      }, ['agent', 'stdio']),
      deepseek: async (timeoutMs) => {
        const liveKey = process.env.DEEPSEEK_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim();
        const storedKey = !liveKey && platform === 'win32'
          ? await new Promise<string | undefined>((resolve) => {
            execFile(system32Path(env, 'reg.exe'), ['query', 'HKCU\\Environment', '/v', 'DEEPSEEK_API_KEY'], {
              timeout: Math.min(timeoutMs, 1_500), windowsHide: true, shell: false, encoding: 'utf8',
            }, (error, stdout) => resolve(error ? undefined : readWindowsUserEnvValue('DEEPSEEK_API_KEY', {
              execFileSync: () => stdout,
            })));
          })
          : undefined;
        const apiKey = liveKey || storedKey;
        const provider = resolveProvider({ env: { DEEPSEEK_API_KEY: apiKey } });
        return provider === null ? [] : probeDeepSeekModelEntries({
          apiKey: provider.apiKey, baseUrl: provider.baseUrl, timeoutMs,
        });
      },
    },
    userDataDir: options.userDataDir,
    execAgyModels: (timeoutMs) => new Promise((resolve) => {
      const command = resolveExecutable('agy.exe') ?? resolveExecutable('agy.cmd') ?? resolveExecutable('agy');
      if (command === null) {
        resolve({ ok: false, stdout: '', error: 'agy-not-found' });
        return;
      }
      const target = resolveSpawnTarget(command, ['models'], platform, comSpec);
      execFile(target.command, target.args, {
        timeout: timeoutMs, windowsHide: true, encoding: 'utf8', shell: false, maxBuffer: 1024 * 1024,
      }, (error, stdout) => {
        resolve({
          ok: error === null,
          stdout: String(stdout ?? ''),
          ...(error === null ? {} : { error: error.message }),
        });
      });
    }),
  });

  const pendingSwitches = new Map<string, Map<string, ModelSwitchStatePayload>>();

  function publishModelSwitch(payload: ModelSwitchStatePayload): void {
    const session = chat.sessionIdentity(payload.sessionId);
    const terminal = session === null ? sessions.list().find(item => item.id === payload.sessionId) : undefined;
    const ownerProjectId = session?.projectId ?? (terminal === undefined ? undefined : [...runtimes.values()]
      .find(runtime => pathKey(runtime.project.dirPath) === pathKey(terminal.cwd))?.project.id);
    if (ownerProjectId === undefined || removingProjects.has(ownerProjectId) || disposed) return;

    const pending = pendingSwitches.get(ownerProjectId) ?? new Map<string, ModelSwitchStatePayload>();
    if (payload.status === 'awaiting-approval') pending.set(payload.switchId, payload);
    else pending.delete(payload.switchId);
    if (pending.size > 0) pendingSwitches.set(ownerProjectId, pending);
    else pendingSwitches.delete(ownerProjectId);

    if (active?.project.id === ownerProjectId) options.push('model:switch-state', payload);
  }
  const deepSeekWatcherEnabled = options.deepSeekWatcher?.enableBackground
    ?? (options.deepSeekWatcher?.watch !== undefined || options.updater?.enableBackground === true);
  const resolveWatcherExecutable = platform === 'win32' ? resolveExecutable : (name: string) =>
    getPathValue(env, platform).split(path.delimiter).filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, name)).find(isFile) ?? null;
  const deepSeekTurnMonitor = createDeepSeekTurnMonitor({
    watch: options.deepSeekWatcher?.watch ?? inspectSuspectedDeadlock,
    watcherOptions: () => ({
      availableClis: (['claude', 'codex'] as const).filter(cli =>
        resolveWatcherExecutable(platform === 'win32' ? `${cli}.exe` : cli) !== null
        || (platform === 'win32' && cli === 'codex' && resolveExecutable('codex.cmd') !== null)),
      resolveExecutable: resolveWatcherExecutable,
    }),
    isActive: ({ projectId }) => !stopped && !disposed && !removingProjects.has(projectId) && runtimes.has(projectId),
    interrupt: async sessionId => (await chat.interrupt(sessionId)).interrupted,
    brief: async ({ projectId }, text) => {
      const headId = progressHeadSessionId(projectId);
      if (headId !== null) {
        chat.appendNotice(headId, 'warning', text);
        return;
      }
      const runtime = runtimes.get(projectId);
      const project = await projects.find(projectId);
      if (!project || !runtime || runtimes.get(projectId) !== runtime || stopped || disposed) return;
      const index = project.roles.findIndex(role => role.rank === 'Head');
      const head = project.roles[index];
      if (head === undefined) return;
      const roleKey = project.roleKeys?.[index] ?? `role-${index}`;
      if (await store.getSession(projectId, roleKey) === null) await store.upsertSession({ projectId, roleKey, cli: head.cli });
      if (runtimes.get(projectId) !== runtime || stopped || disposed) return;
      const currentHeadId = progressHeadSessionId(projectId);
      if (currentHeadId !== null) chat.appendNotice(currentHeadId, 'warning', text);
      else await store.appendItem(projectId, roleKey, { kind: 'notice', id: randomUUID(), at: nowIso(), level: 'warning', text });
    },
    onError: error => recordError('deepseek.deadlock-watcher', error),
  });
  const chat = new ChatService({
    importedHandoverUserDataDir: options.userDataDir,
    store,
    getDeveloperMode: () => developerMode,
    deepseekConfigDir: path.join(options.userDataDir, 'deepseek-profile'), // TASK-139: 딥시크 대화 이어받기 확인(격리 프로필 안의 jsonl)
    approvalDelegationUserDataDir: options.userDataDir,
    push: (channel, payload) => {
      if (channel === 'push:head-notify') {
        const { projectId } = payload as IpcEventMap['push:head-notify'];
        if (projectId !== undefined && taintedHeadPushes.has(projectId)) return;
      }
      if (channel === 'chat:surface-state') {
        const { projectId, roleKey, sessionId, state, surface } = payload as IpcEventMap['chat:surface-state'];
        if (surface === 'chat' && sessionId !== null && state !== null) {
          dispatchRunner.onSessionState(projectId, roleKey, sessionId, state);
        }
      }
      if (channel === 'chat:event') {
        const { sessionId, events } = payload as IpcEventMap['chat:event'];
        if (deepSeekWatcherEnabled) {
          const identity = chat.sessionIdentity(sessionId);
          for (const event of events) {
            if (event.type === 'turn.started' && identity?.rank === 'Body' && identity.cli === 'deepseek') {
              const task = activeBodyTasks.get(sessionId);
              const taskId = task?.taskId ?? event.turnId;
              const size = runtimes.get(identity.projectId)?.hub.task(taskId)?.size;
              deepSeekTurnMonitor.start({ projectId: identity.projectId, sessionId, taskId, ...(size === undefined ? {} : { size }) }, event.turnId);
            } else {
              deepSeekTurnMonitor.observe(sessionId, event);
            }
          }
        }
        for (const event of events) if (event.type === 'session.bound') {
          const identity = chat.sessionIdentity(sessionId);
          const runtime = identity === null ? undefined : runtimes.get(identity.projectId);
          if (identity !== null && typeof event.model === 'string' && event.model.trim()) {
            void dynamicModelCatalog.ingestProviderModels(identity.cli, [event.model]).catch(() => undefined);
          }
          if (identity !== null && runtime?.startupTimer != null) runtime.restartBindings.set(identity.roleKey, event.resumed);
        }
        // TASK-118(DEC-133·DEC-139) 임시 장치: 앱 화면 클릭 등으로 카드가 해결되거나 턴·세션이 끝나면 열린 원격 요청을 닫는다.
        // (턴이 끝나면 채팅 서비스가 해결 이벤트 없이 그 턴의 카드를 버리므로 낡은 요청이 새 카드에 적용되지 않게 같이 닫는다.)
        for (const event of events) {
          observeHeadSpeakerTurn(sessionId, event);
          if (event.type === 'approval.resolved') {
            remoteApproval.onResolved(sessionId, event.approvalId, event.decidedBy ?? 'unknown');
          } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
            remoteApproval.onTurnEnded(sessionId);
            if (event.type === 'turn.error' && (event.code === 'auth' || event.code === 'quota')) {
              const task = activeBodyTasks.get(sessionId);
              if (task?.isStart && (event.turnId === null || event.turnId === task.turnId)) {
                activeBodyTasks.delete(sessionId);
                failedBodyStarts.set(sessionId, task.turnId);
                runEffect('dispatch.start-failed', releaseFailedBodyStart(task.projectId, task.taskId));
              }
            }
          } else if (event.type === 'session.exited') {
            remoteApproval.onSessionEnded(sessionId);
          }
        }
      }
      options.push(channel, payload);
    },
    audit: writeAudit,
    homeDir: os.homedir(),
    getProject: async id => {
      const project = await getProject(id);
      return project ? { ...project, isNew: project.kickoffEligible === true } : null;
    },
    terminal: manager,
    onTerminalCreated: info => sessions.track(info),
    onStatusChange: () => scheduleBackgroundStatus(),
    onActivityEvent: (identity, event) => handleChatActivity(identity, event),
    customPermissionProfile: projectId => projects.permissionProfile(projectId),
    // DEC-51: 프로젝트에 권한 모드가 없을 때의 전역 기본값.
    defaultPermissionMode: async () => (await settings.read()).settings.defaultPermissionMode ?? null,
    // DEC-55 ②: 턴 종료 · 한도 오류 → 15초 디바운스 재감지.
    onTurnSignal: () => quota.signal(),
    // DEC-56: return-pending 역할이 IDLE_PROMPT가 되면 원대복귀.
    onChatState: (identity, state, sessionId) => {
      failover.onChatState(identity, state);
      if (identity.rank === 'Body') reportReminder.onState(sessionId, state);
      if (identity.rank === 'Head') choiceGuard.onState(sessionId, state); // TASK-117 임시 장치(DEC-135)
      if (identity.rank === 'Head' && state === 'IDLE_PROMPT') {
        flushHeadBlockerPings(identity.projectId, sessionId);
        queueMicrotask(() => {
          runEffect('restructure.head-wakeup', flushRestructureHeadWakeup(identity.projectId));
          runEffect('head.review-drain', drainHeadReviews(identity.projectId));
        });
      }
      if (identity.rank === 'Head' && state === 'IDLE_PROMPT' && identity.projectId === active?.project.id) {
        runEffect('away.notice', awayNotice.flush());
        scheduleRollingArchive(identity.projectId);
      }
      if (identity.rank === 'Body' && (state === 'IDLE_PROMPT' || state === 'EXITED')) {
        deepSeekTurnMonitor.end(sessionId);
        activeBodyTasks.delete(sessionId);
        if (state === 'EXITED') failedBodyStarts.delete(sessionId);
      }
      if (state === 'IDLE_PROMPT' && identity.rank === 'Body') {
        dispatchQueue.onIdle(identity.projectId, identity.roleKey);
        flushProgressAutoResume(identity, sessionId);
      }
    },
    onDispatchReady: identity => dispatchQueue.onIdle(identity.projectId, identity.roleKey),
    onChatInput: (identity, event) => {
      if (identity.rank === 'Body') {
        failedBodyStarts.delete(event.sessionId);
        reportReminder.onInput(identity.projectId, event.sessionId, event.text, event.origin);
        const start = TASK_START_PATTERN.exec(event.text)?.[1];
        const taskMatch = start ?? PRECHECK_TASK_RE.exec(event.text)?.[1];
        if (taskMatch) activeBodyTasks.set(event.sessionId, { projectId: identity.projectId, taskId: taskMatch, turnId: event.turnId, isStart: start !== undefined });
      }
      if (identity.rank === 'Head') choiceGuard.onInput(event.sessionId); // TASK-117 임시 장치(DEC-135)
    },
    onHeadAssistantText: (identity, text, webTainted) => {
      if (webTainted === true) {
        holdTaintedHeadMarkers(identity, text);
        return;
      }
      applyHeadResumeMarker(identity, text);
      ingestHeadProgressRequests(identity, text);
    },
    onBodyAssistantText: (identity, text) => {
      ingestBodyBlockerPings(identity, text);
      ingestBodyProgressReports(identity, text);
    },
    onTurnEnded: (sessionId, turnId) => {
      if (turnId !== null) {
        turnWaiters.get(`${sessionId}:${turnId}`)?.();
        return;
      }
      const prefix = `${sessionId}:`;
      for (const [key, wake] of [...turnWaiters]) if (key.startsWith(prefix)) wake();
    },
    computerUseGuard: {
      tryAcquireLock: holder => cuGuard.tryAcquireLock(holder),
      onTurnFinished: sessionId => cuGuard.onTurnFinished(sessionId),
      releaseForSession: sessionId => cuGuard.releaseForSession(sessionId),
    },
    // DEC-56: 역할 재배치 시 권한대행 상태 키(role-N)를 같은 자리로 옮긴다.
    // TASK-100(DEC-98): 재시작 뒤 저장된 권한대행 기록으로 슬롯을 대행 AI로 다시 연다(아래 failover는 이 생성 뒤에 만들어지지만 호출은 그 뒤에만 일어난다).
    failoverRestore: (projectId, roleKey, role) => failover.restoreInfo(projectId, roleKey, role),
    onRolesRemapped: (projectId, moves, removed) => {
      failover.remap(projectId, moves, removed);
      for (const roleKey of removed) blockerPingRelay.resolveForRole(projectId, roleKey);
      if (removed.length > 0) options.push('chat:blocker-ping-changed', { projectId, pings: blockerPingRelay.list(projectId) });
    },
    // E-STOP 중에는 능동적 처리 자동 컨펌도 멈춘다.
    isStopped: () => stopped,
    isAwayActive: () => awayMode?.active === true,
    isHeadQuotaExhausted: cli => latestQuota?.[cli]?.condition === 'exhausted',
    safetyClassifier,
    isSafetyClassifierEnabled: () => currentSafetyClassifierEnabled,
    createDriver: (cli, sessionContext) => {
      const driver = createDriver(cli, sessionContext);
      if (driver instanceof CopilotAcpDriver) driver.setOrphanApprovalAudit((sessionId, reason) => {
        writeAudit({ kind: 'chat', at: nowIso(), action: 'copilot-approval-cancelled', sessionId, cli: 'copilot', reason });
      });
      return driver;
    },
  });

  const models = createChatModelSwitch({
    context: id => chat.modelContext(id),
    isHighCostUpgrade: requiresHighCostApproval,
    setModel: (id, selection, approval) => chat.setModel(id, selection, approval),
    push: payload => publishModelSwitch(payload),
  });
  // DEC-67: 수동 컨펌과 AutoDispatch가 역할별 FIFO와 착수 기록을 공유한다.
  const dispatchRunner = createDispatchRunner({
    getProject,
    isHighCost: (cli, selection) => requiresHighCostApproval(cli, null, selection),
    open: request => chat.open(request),
    prepareIndependentTask: ({ projectId, roleKey, taskId }) => chat.prepareIndependentTaskSession(projectId, roleKey, taskId),
    setModel: (id, selection, approval) => chat.setModel(id, selection, approval),
    sendInternal: async (id, parts, origin) => {
      const result = await chat.sendInternal(id, parts, origin);
      if (result.accepted && failedBodyStarts.get(id) === result.turnId) {
        failedBodyStarts.delete(id);
        return { accepted: false, reason: 'not-started' } as const;
      }
      if (result.accepted) markTaskStarted(id, parts);
      return result;
    },
    isStopped: () => stopped || disposed,
    isSessionAlive: id => {
      const context = chat.modelContext(id);
      return context !== null && context.state !== 'EXITED';
    },
    onRoleAvailable: (projectId, roleKey) => dispatchQueue.onIdle(projectId, roleKey),
  });
  /** TASK-180: 안전 종료 진행 여부. 컨트롤러는 아래에서 만들어지므로 그 전(시작 단계)에는 false이고, 만든 직후 연결한다. */
  let shutdownIsActive: () => boolean = () => false;
  const shutdownRunning = (): boolean => shutdownIsActive();
  const dispatchStorage = dispatchQueueStorage(options.userDataDir);
  let transferRestore: Promise<void> | null = null;
  let restoringTransfer = false;
  const makeDispatchQueue = () => createDispatchQueue({
    runner: dispatchRunner,
    storage: dispatchStorage,
    // TASK-180: 안전 종료가 진행 중이면 새 지시서를 자동 배정하지 않는다(중단한 Body가 다시 바빠져 인수인계서와 어긋나는 것을 막는다). 취소하면 다시 흐른다.
    isPaused: id => stopped || disposed || shutdownRunning() || restoringTransfer || removingProjects.has(id) || !runtimes.has(id),
    quotaBlocked: cli => {
      const key = cli === 'gemini' ? 'agy' : cli;
      const snapshot = latestQuota?.[key as keyof FailoverQuotaSnapshots];
      return snapshot?.loggedIn === false || snapshot?.condition === 'exhausted';
    },
    autoRejection: async item => {
      const policy = await dispatchPolicyOf(item.projectId);
      if (requiresHighCostApproval(item.cli, null, item.selection)) {
        return shouldAutoAllowHighCostDispatch(policy) ? null : '고비용 모델 자동 전달이 꺼져 있습니다. 직접 배정해 주세요.';
      }
      return policy.permissionMode === 'custom' && policy.customProfile?.grants['ai-auto-dispatch'] !== true
        ? '사용자지정 권한에서 일반 지시서 자동 전달이 꺼져 있습니다. 직접 배정해 주세요.' : null;
    },
    onDropped: (item, reason) => {
      runEffect('dispatch.drop', removeDispatchRecord(item.projectId, item.taskId, item.cli));
      writeDispatchSkipped(item.projectId, item.taskId, reason);
    },
    roleState: (id, roleKey) => chat.dispatchRoleState(id, roleKey),
    onStall: ({ action, projectId, taskId, roleKey, reason, state, waitMs }) => {
      writeAudit({ kind: 'dispatch', at: nowIso(), action, projectId, taskId,
        reasons: JSON.stringify({ roleKey, reason, state, waitMs }) });
    },
    notice: async (item, level, text) => {
      const target = chat.roleRuntime(item.projectId, item.roleKey);
      if (target?.sessionId != null && (target.originalCli ?? target.cli) === item.cli) {
        chat.appendNotice(target.sessionId, level, text);
      } else {
        const key = { projectId: item.projectId, roleKey: item.stableRole };
        const saved = await store.getSession(key.projectId, key.roleKey);
        if (saved === null) await store.upsertSession({ ...key, cli: item.cli });
        await store.appendItem(key.projectId, key.roleKey, { kind: 'notice', id: randomUUID(), at: nowIso(), level, text });
      }
    },
    onError: error => recordError('dispatch.queue', error),
  });
  let dispatchQueue = makeDispatchQueue();

  async function submitDispatch(...args: Parameters<typeof dispatchQueue.submit>) {
    if (transferRestore !== null) await transferRestore;
    return dispatchQueue.submit(...args);
  }

  async function restoreDispatchProject(id: string, roleKeys?: readonly string[]) {
    if (transferRestore !== null) await transferRestore;
    await dispatchQueue.restore(id, roleKeys);
  }

  function restoreTransferState<T>(restore: () => Promise<T>): Promise<T> {
    const prior = transferRestore ?? Promise.resolve();
    const operation = prior.then(async () => {
      if (disposed || shutdownRunning()) throw new Error('앱 종료 중에는 프로젝트를 복원할 수 없습니다.');
      restoringTransfer = true;
      let restartQueue = false;
      let releaseWrites: (() => void) | undefined;
      try {
        await dispatchQueue.flush();
        await dispatchLedger.lookup('', 'codex', '');
        restartQueue = true;
        await dispatchQueue.close();
        transferStateAccess = new Promise<void>(resolve => { releaseWrites = resolve; });
        await Promise.all([store.flush(), activity.summary({ days: 1 })]);
        return await restore();
      } finally {
        chatStorage.invalidate();
        transferStateAccess = null;
        releaseWrites?.();
        restoringTransfer = false;
        if (restartQueue && !disposed) {
          dispatchLedger = makeDispatchLedger();
          const restoredQueue = makeDispatchQueue();
          dispatchQueue = restoredQueue;
          for (const id of runtimes.keys()) {
            runEffect('dispatch.transfer-restore', projects.find(id).then(project => restoredQueue.restore(id, project?.roleKeys)));
          }
        }
      }
    });
    const pending = operation.then(() => undefined, () => undefined);
    transferRestore = pending;
    void pending.then(() => { if (transferRestore === pending) transferRestore = null; });
    return operation;
  }

  const dispatchConfirm: InvokeHandlers['task:dispatch-confirm'] = async request => {
    const result = (await submitDispatch(request)).response;
    return result;
  };

  // ── 허브 · 체이닝 ─────────────────────────────────────────────────
  type ReviewEvent = Extract<HubEvent, { type: 'report.state' }> & { state: 'COMPLETE' | 'MALFORMED' };
  type DeliveryEvent = TaskIssuedEvent | ReviewEvent;
  interface HubDelivery { readonly event: DeliveryEvent; readonly modifiedAt: number | null; }
  interface ActiveProjectRuntime {
    project: ProjectSummary;
    readonly hub: ReturnType<typeof createHubProjection>;
    readonly chain: ReturnType<typeof createChainBridge>;
    readonly watcher: ReturnType<typeof watchHub>;
    queue: Promise<void>;
    deliveries: Promise<void>;
    stopProposals: () => void;
    readonly cursor: Awaited<ReturnType<typeof openHubReplayCursor>>;
    readonly startupDeliveries: Map<string, HubDelivery>;
    readonly restartWarnings: Map<string, Pick<Extract<HubEvent, { type: 'hub.warning' }>, 'code' | 'path'>>;
    /** TASK-198: 지시서 거부 감사 줄을 마지막으로 남긴 경고 문구(지시서 ID별). 같은 값 반복 감시 시 중복 기록 방지. */
    readonly rejectionLogged: Map<string, string>;
    readonly restartBindings: Map<string, boolean>;
    startupTimer: ReturnType<typeof setTimeout> | null;
  }
  const runtimes = new Map<string, ActiveProjectRuntime>();
  const restartScanned = new Set<string>();
  let active: ActiveProjectRuntime | null = null;
  interface ActiveHeadSpeaker {
    readonly projectId: string;
    turnId: string | null;
    readonly token: symbol;
    readonly startedAt: number;
    inFlight: boolean;
  }
  const STALE_APP_SPEAKER_MS = 10_000;
  const activeHeadSpeaker = new Map<string, ActiveHeadSpeaker>();
  /** 세션별로 마지막에 확인한 플러그인 리비전과 주입한 본문. 리비전이 같으면 디스크를 다시 읽지 않는다. */
  const injectedPluginContextBySession = new Map<string, { readonly revision: number; readonly context: string }>();

  function clearHeadSpeaker(sessionId: string): void {
    activeHeadSpeaker.delete(sessionId);
  }

  function reclaimStaleAppSpeaker(sessionId: string, state: SessionState | null | undefined): ActiveHeadSpeaker | undefined {
    const lock = activeHeadSpeaker.get(sessionId);
    if (lock === undefined) return undefined;
    if (!lock.inFlight && state === 'IDLE_PROMPT'
      && (lock.turnId === null || Date.now() - lock.startedAt >= STALE_APP_SPEAKER_MS)) {
      activeHeadSpeaker.delete(sessionId);
      return undefined;
    }
    return lock;
  }

  function observeHeadSpeakerTurn(sessionId: string, event: NormalizedChatEvent): void {
    if (event.type === 'session.exited') {
      activeHeadSpeaker.delete(sessionId);
      injectedPluginContextBySession.delete(sessionId);
    } else if (event.type === 'turn.started') {
      const lock = activeHeadSpeaker.get(sessionId);
      if (lock !== undefined && lock.turnId === null && event.turnId !== null) lock.turnId = event.turnId;
    } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
      const lock = activeHeadSpeaker.get(sessionId);
      if (lock !== undefined && lock.turnId !== null && lock.turnId === event.turnId) {
        activeHeadSpeaker.delete(sessionId);
      }
    }
  }
  // TASK-178: 개편 제안을 제안 수락 경로로 받을 때도 직전 구성 스냅샷을 남긴다(`restructure`는 아래에서 만들어지므로 지연 참조).
  const roleProposals = createRoleProposalService({ projects, onError: recordError, beforeRestructure: (id, roles, proposalId) => restructure.recordSnapshot(id, roles, proposalId) });
  const gateOwners = new Map<string, { projectId: string; payload: GateOpenedPayload; timer: ReturnType<typeof setTimeout> }>();
  const maxGates = 256;
  const gateLifetimeMs = 5 * 60_000;
  let stopped = false;
  let remoteSetupAbort = new AbortController();
  const codeBlockRunner = createCodeBlockRunner({
    isStopped: () => stopped,
    killTree: createDefaultTreeKiller(process.platform),
  });
  // TASK-180: 안전 종료의 Head 요약 턴이 끝나기를 기다리는 대기자(`handleChatActivity`가 `turn.completed`/`turn.error`로 깨운다).
  const turnWaiters = new Map<string, () => void>();
  const SHUTDOWN_ANSWER_WAIT_MS = 95_000;

  const cliByAi: Readonly<Record<AiId, CliId>> = { claude: 'claude', codex: 'codex', gemini: 'agy', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' };
  const reportReminder = createReportReminder({
    isStopped: () => stopped || disposed,
    isIdle: id => chat.modelContext(id)?.state === 'IDLE_PROMPT',
    isComplete: (projectId, taskId) => {
      const runtime = runtimes.get(projectId);
      return runtime !== undefined && taskClosed(runtime, taskId);
    },
    send: (id, text) => runEffect('report.reminder', chat.sendInternal(id, [{ type: 'text', text }], 'chain')),
  });
  // TASK-117(DEC-135) 임시 장치 — 제거 후보: Head가 선택 카드 마커 없이 올린 결정 질문(논안·1안·2안)을 한 번만 알려 다시 올리게 한다. 제거 방법은 choice-marker-guard.ts 머리 주석.
  const choiceGuard = createChoiceMarkerGuard({
    isStopped: () => stopped || disposed,
    canSend: id => {
      const identity = chat.sessionIdentity(id);
      if (identity === null || chat.modelContext(id)?.state !== 'IDLE_PROMPT') return false;
      const role = chat.dispatchRoleState(identity.projectId, identity.roleKey);
      return role.approvalCount === 0 && !role.sending && latestQuota?.[identity.cli]?.condition !== 'exhausted';
    },
    readTurnAnswer,
    // 보내기 경로·출처는 report.reminder와 같은 'chain'(사용자 답으로 치지 않고, 'handover'처럼 접힌 인계 브리핑으로 보이지도 않는다).
    send: async (id, text) => {
      const result = await chat.sendInternal(id, [{ type: 'text', text }], 'chain');
      return result.accepted ? result.turnId : null;
    },
    audit: writeAudit,
  });

  async function readTurnAnswer(identity: ChoiceGuardIdentity, turnId: string): Promise<readonly string[] | null> {
    const items = await chat.recentItems(identity.projectId, identity.roleKey, 200);
    if (!items.some(item => item.kind === 'turn-end' && item.turnId === turnId)) return null;
    return items.flatMap(item => item.kind === 'assistant' && item.turnId === turnId ? [item.markdown] : []);
  }


  // TASK-118: 원격 승인 설정은 시작 때 한 번 읽어 동기 사본에 담는다(서비스는 위에서 먼저 만들어 두었다). 이후는 설정 갱신 때 바뀐다.
  const startupSettings = (await settings.read()).settings;
  remoteApprovalSettings = startupSettings.remoteApproval;
  awayMode = startupSettings.awayMode;
  apiTokenModes = startupSettings.apiTokenModes;
  developerMode = startupSettings.developerMode;
  computerUseSettings = startupSettings.computerUse;
  currentLocalAiSettings = startupSettings.localAi;
  currentSafetyClassifierEnabled = startupSettings.safetyClassifierEnabled !== false;
  currentClaudeCodeMode = startupSettings.claudeCodeMode === true;
  currentDeepResearchMode = startupSettings.deepResearchMode === true;
  mcpToolboxState = await mcpToolboxStore.readState();
  const refreshModelCatalog = () => {
    if (!stopped && !disposed) void dynamicModelCatalog.refreshAllProviders().catch(() => undefined);
  };
  let modelCatalogStartTimer: ReturnType<typeof setTimeout> | undefined;
  const modelCatalogTimer = setInterval(refreshModelCatalog, 6 * 60 * 60 * 1_000);
  modelCatalogTimer.unref();
  syncComputerUseEstop(stopped); // TASK-185: 시작 때 표식을 현재 E-STOP 상태(꺼짐)에 맞춘다 — 앱이 비정상 종료하며 남긴 정지 표식도 여기서 정리된다
  options.push('remote-approval:status', { state: 'disabled', channelId: null, hasToken: false, updatedAt: nowIso() });
  awayMonitor.start(awayMode);
  if (awayMode !== undefined) options.push('away:changed', awayMode);

  // TASK-259·266: 단일 세션 반복 과부하 관측. 진단 스냅샷이 나올 때만 보고, 3중 보수 조건이 맞으면 유휴 Head에만 브리프를 보낸다.
  const overloadDetector = createOverloadDetector({
    userDataDir: options.userDataDir,
    onError: (scope, error) => recordError(scope, error),
  });
  let setupSessionHost: ReturnType<typeof createSetupSessionHost> | undefined;
  let updater: ReturnType<typeof createUpdaterService> | undefined;
  let localBuildWatcher: ReturnType<typeof createLocalBuildWatcher> | undefined;
  let suppressQuit = false;
  const shutdownWaiters = new Set<(progress: IpcEventMap['app:shutdown-progress']) => void>();

  // TASK-106: 조직 진단 지표(부서별 활동·대기·한도 소진 교체·요금제 변경 이력)를 `_ai_hub/00_plan/ORG_DIAGNOSTICS.json`으로 내보낸다.
  // 요청이 있을 때만(프로젝트 열기·보고서/지시서 기록·요금제 변경), 프로젝트당 최소 60초 간격, 같은 내용이면 쓰지 않는다. 실패해도 앱 흐름에 영향이 없다.
  const orgDiagnostics = createOrgDiagnostics({
    userDataDir: options.userDataDir,
    getProject: async projectId => {
      const project = runtimes.get(projectId)?.project ?? await projects.find(projectId);
      return project === null || project === undefined ? null : { id: project.id, dirPath: project.dirPath, roles: project.roles };
    },
    // 유효 요금제: 수동 보정 > CLI 감지 > 폴백. 원문 라벨은 CLI가 알린 값(`rawPlanLabel`). plan이 null이어도 반환한다.
    plans: async () => {
      const { settings: current } = await settings.read();
      const fallback: Readonly<Partial<Record<string, string>>> = { ...current.fallbackPlans };
      const overrides: Readonly<Partial<Record<string, string>>> = { ...current.planOverrides };
      return (['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const).map(key => {
        const override = overrides[key];
        const snapshot = latestQuota?.[key === 'gemini' ? 'agy' : key];
        const detected = snapshot?.detectedPlan ?? null;
        const fb = fallback[key] ?? null;
        const plan = override ?? detected ?? fb ?? null;
        const source = override ? 'override' as const : detected ? 'detected' as const : 'fallback' as const;
        const rawLabel = snapshot?.rawPlanLabel ?? null;
        return { cli: key, plan, source, rawLabel };
      });
    },
    onError: (scope, error) => recordError(scope, error),
    audit: writeAudit,
    onSnapshot: async snapshot => {
      const decision = await overloadDetector.observe(snapshot);
      if (!decision.triggered || decision.prompt === null || stopped) return;
      const head = activeHeadOf(snapshot.projectId);
      if (head?.sessionId == null || head.state !== 'IDLE_PROMPT') return;
      await chat.sendInternal(head.sessionId, [{ type: 'text', text: decision.prompt }], 'handover').catch(error => {
        recordError('org.overload.deliver', error, { projectId: snapshot.projectId });
      });
    },
  });
  /** 요금제를 관찰해 달라졌으면 열린 모든 프로젝트의 진단 파일 갱신을 요청한다. */
  async function observeOrgPlans(): Promise<void> {
    if (disposed || !(await orgDiagnostics.observePlans())) return;
    for (const projectId of runtimes.keys()) orgDiagnostics.request(projectId);
  }

  const quota = createQuotaService({
    probe: async () => {
      await Promise.all([refreshResolver(), warmUserApiEnvCache(platform)]);
      const [cli, deepseek, grok] = await Promise.all([
        probeAllCliQuotas({ commands: {
          claude: resolveExecutable('claude.exe'),
          codex: resolveExecutable('codex.cmd'),
          agy: resolveExecutable('agy.exe'),
          copilot: resolveExecutable('copilot.cmd') ?? resolveExecutable('copilot.exe'),
        }, ghCommand: resolveExecutable('gh.exe'), baseEnv: env, platform }),
        // TASK-138: 딥시크(5번째 AI) 잔액·가용 — 키가 없으면 네트워크 없이 바로 `exhausted`. 던지지 않는다.
        probeDeepSeekQuota({ env: mergeLiveUserApiEnv(env, { platform }), claudeInstalled: resolveExecutable('claude.exe') !== null }),
        // TASK-156: Grok(6번째 AI) 한도 — `grok usage --json`(0토큰). 미설치면 실행하지 않고, 어떤 경우도 던지지 않는다.
        probeIsolatedGrokQuota(),
      ]);
      return { ...cli, deepseek, grok };
    },
    settings: async () => (await settings.read()).settings,
    push: (channel, payload) => {
      if (disposed) return;
      options.push(channel, payload);
      if (channel !== 'quota:state') return;
      const { snapshots, deepseek, grok } = payload as IpcEventMap['quota:state'];
      latestPlanQuota = { ...snapshots, ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) };
      for (const snapshot of [...Object.values(snapshots), ...(grok === undefined ? [] : [grok])]) {
        const remaining = [snapshot.fiveHour?.remainingPct, snapshot.weekly?.remainingPct]
          .filter((value): value is number => value !== undefined);
        runEffect('notification.quota', notifications.notifyQuotaAlert(snapshot.cli, snapshot.condition,
          remaining.length === 0 ? null : Math.min(...remaining)));
      }
    },
    onWriteError: error => recordError('quota.write', error),
    // DEC-55 ①·④: 주기적 0토큰 감지(설정값 60~900초) + 열린 모든 프로젝트의 QUOTA_STATE.json 동기화.
    pollIntervalSec: async () => (await settings.read()).settings.quotaPollIntervalSec,
    projectRoots: () => [...runtimes.values()].map(runtime => runtime.project.dirPath),
    // DEC-55 ③ → DEC-56: 갱신될 때마다 권한대행 취임 제안·자동 원대복귀를 판단한다.
    onUpdated: snapshots => {
      const claudeNewlyExhausted = latestQuota?.claude?.condition !== 'exhausted'
        && snapshots.claude?.condition === 'exhausted';
      const queueUnblocked = (Object.keys(snapshots) as (keyof FailoverQuotaSnapshots)[]).some(cli => {
        const before = latestQuota?.[cli];
        const next = snapshots[cli];
        return (before?.loggedIn === false || before?.condition === 'exhausted')
          && next != null && next.loggedIn !== false && next.condition !== 'exhausted';
      });
      latestQuota = snapshots;
      for (const snapshot of Object.values(snapshots)) {
        if (snapshot != null && snapshot.condition === 'exhausted') chat.invalidateApprovalReviews('quota', snapshot.cli);
      }
      if (!disposed) {
        if (queueUnblocked) dispatchQueue.resume();
        releaseLoginHeldDispatches();
        if (claudeNewlyExhausted && apiTokenModes?.claude === 'on-exhausted') {
          runEffect('chat.claude-api-quota', chat.resetIdleSessionsForCli('claude'));
        }
        chat.retryRestartChecks();
        runEffect('failover.quota', failover.onQuotaUpdated(snapshots));
        runEffect('org.plans', observeOrgPlans());
      }
    },
    onProbeError: error => recordError('quota.poll', error),
  });
  const probeQuota = (force = false) => quota.read(force, active?.project.dirPath);

  // ── DEC-50 · DEC-53 · DEC-56 인플레이스 권한대행 ──────────────────
  let latestQuota: FailoverQuotaSnapshots | null = null;
  const failover = new RoleFailoverService({
    chat,
    getProject: async id => {
      const project = await getProject(id);
      return project === null ? null : { id: project.id, name: project.name, dirPath: project.dirPath, roles: project.roles, plans: project.plans };
    },
    settings: async () => (await settings.read()).settings,
    quota: () => latestQuota,
    isStopped: () => stopped,
    openProjects: () => [...runtimes.keys()],
    pushRole: state => { safePush('role:failover-changed', { state }); },
    notify: (projectName, message) => runEffect('notification.failover', notifications.notifyFailover(projectName, message)),
    store: createHeadFailoverStateStore({ userDataDir: options.userDataDir }),
    appendLog: appendHandoverLog,
    appSnapshot: headSnapshotForBrief, // TASK-174(DEC-144): 취임·복귀 직전에 최신 스냅샷을 만들어 브리핑 맨 위에 싣는다
    onError: (scope, error) => recordError(scope, error),
    isQuotaFallbackAvailable: cli => {
      if (cli !== 'claude' && cli !== 'codex' && cli !== 'grok') return false;
      const available = (keyPresent: boolean) => isApiTokenFallbackAvailable({
        cli, mode: apiTokenModes?.[cli] ?? 'off', exhausted: latestQuota?.[cli]?.condition === 'exhausted', keyPresent,
      });
      // 키 유무가 결과를 바꿀 때만 레지스트리를 확인한다.
      return available(false) || (available(true) && detectApiKeys(mergeLiveUserApiEnv(env, { platform }))[cli]);
    },
  });

  /** 지금 지휘권을 쥔 Head 채팅 세션(인플레이스 대행이면 같은 role 슬롯의 대행 드라이버). */
  function activeHeadOf(projectId: string): ActiveHeadTarget | null {
    const project = runtimes.get(projectId)?.project;
    const index = project?.roles.findIndex(role => role.rank === 'Head') ?? -1;
    if (index < 0) return null;
    const runtime = chat.roleRuntime(projectId, `role-${index}`);
    return runtime === null ? { sessionId: null, state: null } : { sessionId: runtime.sessionId, state: runtime.state };
  }

  // ── DEC-52 Body 보고서 완료 → Head 대기열 ─────────────────────────
  type ReviewSendResult = Awaited<ReturnType<ChatService['sendInternal']>>;
  const pendingHeadReviews = new Map<string, Map<string, HeadReviewQueuedPayload>>();
  const headReviewSends = new Map<string, Promise<ReviewSendResult>>();
  const headReviewReceipts = new Map<string, Map<string, Extract<ReviewSendResult, { accepted: true }>>>();

  function peekPrecheck(projectId: string, text: string) {
    const taskId = PRECHECK_TASK_RE.exec(text)?.[1];
    const key = projectId + '\0' + taskId;
    const line = taskId === undefined ? undefined : pendingReportPrechecks.get(key);
    return { key, line, text: line === undefined ? text : text + '\n' + line };
  }

  async function sendHeadReview(projectId: string, sessionId: string, text: string): Promise<ReviewSendResult> {
    if (stopped || disposed || await prioritizeAwayNoticeForHead(projectId)) return { accepted: false, reason: 'busy' };
    const runtime = runtimes.get(projectId);
    const taskId = PRECHECK_TASK_RE.exec(text)?.[1];
    if (disposed || stopped || runtime === undefined || (taskId !== undefined && statusClosed(runtime, taskId, true))) {
      return { accepted: false, reason: 'not-started' };
    }
    const check = peekPrecheck(projectId, text);
    const result = await chat.sendInternal(sessionId, [{ type: 'text', text: check.text }], 'chain');
    if (result.accepted && check.line !== undefined && pendingReportPrechecks.get(check.key) === check.line) {
      pendingReportPrechecks.delete(check.key);
    }
    return result;
  }

  function deliverPendingHeadReview(payload: HeadReviewQueuedPayload, sessionId: string): Promise<ReviewSendResult> {
    const { projectId, taskId } = payload;
    const key = projectId + '\0' + taskId;
    const sending = headReviewSends.get(key);
    if (sending !== undefined) return sending;
    const pending = pendingHeadReviews.get(projectId);
    const work = sendHeadReview(projectId, sessionId, reviewPrompt(taskId)).then(result => {
      if (result.accepted && pendingHeadReviews.get(projectId) === pending && pending?.get(taskId) === payload) {
        pending.delete(taskId);
        if (pending.size === 0) pendingHeadReviews.delete(projectId);
        const receipts = headReviewReceipts.get(projectId) ?? new Map();
        receipts.set(payload.prompt, result);
        if (receipts.size > 2_000) {
          const oldest = receipts.keys().next().value;
          if (oldest !== undefined) receipts.delete(oldest);
        }
        headReviewReceipts.set(projectId, receipts);
      }
      return result;
    }).finally(() => headReviewSends.delete(key));
    headReviewSends.set(key, work);
    return work;
  }

  async function drainHeadReviews(projectId: string): Promise<void> {
    const runtime = runtimes.get(projectId);
    const pending = pendingHeadReviews.get(projectId);
    if (runtime === undefined || pending === undefined || stopped || disposed) return;
    for (const payload of pending.values()) {
      if (runtimes.get(projectId) !== runtime || stopped || disposed) return;
      if (statusClosed(runtime, payload.taskId, true)) {
        pending.delete(payload.taskId);
        pendingReportPrechecks.delete(projectId + '\0' + payload.taskId);
        continue;
      }
      const head = activeHeadOf(projectId);
      if (head?.sessionId == null || head.state !== 'IDLE_PROMPT') break;
      if (!(await deliverPendingHeadReview(payload, head.sessionId)).accepted) break;
    }
    if (pending.size === 0 && pendingHeadReviews.get(projectId) === pending) pendingHeadReviews.delete(projectId);
  }

  const reviewQueue = createReviewQueue({
    isStopped: () => stopped,
    activeHead: projectId => {
      const head = activeHeadOf(projectId);
      return head === null || active?.project.id === projectId ? head : { sessionId: null, state: null };
    },
    send: async (sessionId, text) => {
      const identity = chat.sessionIdentity(sessionId);
      if (identity === null) return { accepted: false, reason: 'not-started' };
      const taskId = PRECHECK_TASK_RE.exec(text)?.[1];
      if (taskId !== undefined && pendingHeadReviews.get(identity.projectId)?.has(taskId)) return { accepted: false, reason: 'busy' };
      return sendHeadReview(identity.projectId, sessionId, text);
    },
    push: payload => {
      if (disposed) return false;
      const pending = pendingHeadReviews.get(payload.projectId) ?? new Map();
      const previous = pending.get(payload.taskId);
      const queued = { ...payload, prompt: previous?.prompt ?? peekPrecheck(payload.projectId, payload.prompt).text };
      pending.set(payload.taskId, queued);
      pendingHeadReviews.set(payload.projectId, pending);
      headReviewReceipts.get(payload.projectId)?.delete(queued.prompt);
      safePush('head:review-queued', queued);
      if (active?.project.id === payload.projectId) {
        runEffect('head.review-drain', drainHeadReviews(payload.projectId));
      }
    },
    notice: ({ projectId, ai, taskId }, level, text) => {
      const runtime = runtimes.get(projectId);
      if (runtime === undefined) return;
      const dept = runtime.watcher.snapshot()?.tasks.find(task => task.event.taskId === taskId && task.event.ai === ai)?.event.dept;
      const { index } = selectBodyIndex(runtime.project.roles, cliByAi[ai], dept);
      const id = index < 0 ? null : chat.roleRuntime(projectId, 'role-' + index)?.sessionId;
      if (id != null) chat.appendNotice(id, level, text);
    },
    reportDigest: async (projectId, ai, taskId) => {
      const runtime = runtimes.get(projectId);
      if (runtime === undefined) return null;
      const bytes = await readFile(path.join(runtime.project.dirPath, '_ai_hub', ai, 'reports', `${taskId}_report.md`)).catch(() => null);
      if (bytes === null || runtimes.get(projectId) !== runtime || statusClosed(runtime, taskId, true)) return null;
      return createHash('sha256').update(bytes).digest('hex');
    },
  });
  const CLOSED_STATUS = new Set(['검수완료', '취소됨', '대체됨']);
  // DEC-55 ①: 앱이 떠 있는 동안 0토큰 백그라운드 한도 감지를 주기적으로 돌린다(dispose에서 해제).
  quota.start();

  function preflightOf(runtime: ActiveProjectRuntime, taskId: string): boolean {
    const snapshot = runtime.watcher.snapshot();
    const task = snapshot?.tasks.find(entry => entry.event.taskId === taskId);
    if (snapshot === undefined || task === undefined || snapshot.status === undefined) return false;
    const supersededBy = snapshot.tasks.find(entry => entry.supersedes === taskId)?.event.taskId ?? null;
    return evaluatePreflight({ task, status: snapshot.status, supersededBy }).eligible;
  }

  function statusClosed(runtime: ActiveProjectRuntime, taskId: string, forReview = false): boolean {
    const snapshot = runtime.watcher.snapshot();
    const row = snapshot?.status?.rows.find(entry => entry.id === taskId);
    if (row !== undefined) return CLOSED_STATUS.has(row.state);
    if (snapshot?.archiveClosedRows?.some(entry => entry.id === taskId) === true) return true;
    if (!runtime.hub.isClosed(taskId)) return false;
    // 완료 보고서 자체도 자동 배정 관점에서는 작업을 닫는다. 검토는 상태표의 종결을 기준으로 한다.
    if (!forReview || runtime.hub.reportState(taskId) === null) return true;
    const projected = runtime.hub.task(taskId);
    return projected !== null && CLOSED_STATUS.has(projected.status);
  }

  function taskClosed(runtime: ActiveProjectRuntime, taskId: string): boolean {
    return runtime.hub.isClosed(taskId) || statusClosed(runtime, taskId);
  }

  function closedResumeTasks(runtime: ActiveProjectRuntime | undefined): Set<string> {
    const snapshot = runtime?.watcher.snapshot();
    const closed = new Set(snapshot?.archiveClosedRows?.map(row => row.id));
    for (const row of snapshot?.status?.rows ?? []) {
      if (CLOSED_STATUS.has(row.state)) closed.add(row.id);
      else closed.delete(row.id);
    }
    return closed;
  }

  const deptFallbackLogged = new Set<string>();
  /** TASK-178: 개편 동결 중 보류한 자동 배정(프로젝트별, 개편이 끝나면 다시 시도). */
  const heldDispatches = new Map<string, TaskIssuedEvent[]>();
  /** 사전 점검 최종 실패를 이미 알린 작업(`프로젝트\0작업`). */
  const preflightFailureNoticed = new Set<string>();

  function holdForLogin(runtime: ActiveProjectRuntime, event: TaskIssuedEvent, cli: CliId): void {
    const projectId = runtime.project.id;
    const held = loginHeldDispatches.get(projectId) ?? [];
    if (held.some(item => item.event.taskId === event.taskId)) return;
    loginHeldDispatches.set(projectId, [...held, { cli, event }]);
    const name = department(runtime.project, cli);
    noticeHead(runtime, `🔐 ${event.taskId} 자동 배정 보류: ${name}(${cli}) 로그인이 필요합니다. 로그인이 확인되면 자동으로 다시 배정합니다.`);
    safePush('push:head-notify', {
      id: randomUUID(), category: 'confirm', title: '로그인이 필요합니다',
      body: `${event.taskId}을(를) ${name}(${cli})에 배정하려면 로그인이 필요합니다. 로그인하면 자동으로 다시 배정합니다.`,
      projectId, at: nowIso(),
    });
  }

  function releaseLoginHeldDispatches(): void {
    for (const [projectId, held] of loginHeldDispatches) {
      const ready = held.filter(item => latestQuota?.[item.cli]?.loggedIn === true);
      if (ready.length === 0) continue;
      const waiting = held.filter(item => !ready.includes(item));
      if (waiting.length === 0) loginHeldDispatches.delete(projectId);
      else loginHeldDispatches.set(projectId, waiting);
      const runtime = runtimes.get(projectId);
      if (runtime === undefined) continue;
      noticeHead(runtime, `🔓 로그인을 확인해 보류한 작업을 다시 배정합니다: ${ready.map(item => item.event.taskId).join(', ')}`, 'info');
      for (const { event } of ready) {
        writeDispatchSkipped(projectId, event.taskId, 'login-resumed');
        runtime.deliveries = runtime.deliveries
          .then(() => autoDispatchTask(runtime, event))
          .catch(error => recordError('dispatch.login-resume', error));
      }
    }
  }

  const PREFLIGHT_RULE_TEXT = {
    'P-1': '현황판 상태가 발행됨이 아닙니다', 'P-2': '다른 지시서로 대체됐습니다',
    'P-3': '선행 작업이 끝나지 않았거나 크기·의존 등급이 자동 배정 대상이 아닙니다', 'P-4': '계약 파일의 버전·해시가 지시서와 다릅니다',
    'P-5': '현황판에서 작업 행이나 담당을 확인하지 못했습니다',
  } as const;

  /** 재확인 3회까지 실패한 사전 점검을 Head에 한 번 알린다. */
  function noticePreflightFailure(runtime: ActiveProjectRuntime, taskId: string, key: string): void {
    if (preflightFailureNoticed.has(key)) return;
    preflightFailureNoticed.add(key);
    const snapshot = runtime.watcher.snapshot();
    const task = snapshot?.tasks.find(entry => entry.event.taskId === taskId);
    const supersededBy = snapshot?.tasks.find(entry => entry.supersedes === taskId)?.event.taskId ?? null;
    const rule = task === undefined || snapshot?.status === undefined ? 'P-5'
      : evaluatePreflight({ task, status: snapshot.status, supersededBy }).rule ?? 'P-4';
    noticeHead(runtime, `⚠ ${taskId} 자동 배정 실패: 사전 점검을 3회 다시 확인했지만 통과하지 못했습니다(${rule}: ${PREFLIGHT_RULE_TEXT[rule]}). 현황판과 지시서를 고치면 다시 배정합니다.`);
  }

  /** 자동 배정이 따르는 프로젝트 권한 정책. */
  async function dispatchPolicyOf(projectId: string) {
    const project = await projects.find(projectId);
    const permissionMode = project?.permissionMode ?? (await settings.read()).settings.defaultPermissionMode ?? 'ask';
    return {
      permissionMode,
      ...(permissionMode === 'custom' && project?.customPermissionProfile ? { customProfile: project.customPermissionProfile } : {}),
      ...(project?.allowHighCostAutoDispatch === undefined ? {} : { allowHighCostAutoDispatch: project.allowHighCostAutoDispatch }),
    };
  }

  /** TASK-205: 시작 스캔 창 동안 건너뛴 작업 ID(프로젝트별, 창이 끝나면 한 줄로 요약). */
  const startupSkips = new Map<string, string[]>();
  /** TASK-205: 같은 작업·같은 건너뜀 사유 감사 줄이 반복 감시로 쌓이지 않게 한다. */
  const dispatchSkipLogged = new Set<string>();

  function writeDispatchSkipped(projectId: string, taskId: string, reason: string): void {
    const marker = `${projectId}:${taskId}:${reason}`;
    if (dispatchSkipLogged.has(marker)) return;
    dispatchSkipLogged.add(marker);
    writeAudit({ kind: 'dispatch', at: nowIso(), action: 'dispatch-skipped', projectId, taskId, reasons: reason });
  }

  async function persistInitialScanSkips(projectId: string, taskIds: readonly string[]): Promise<void> {
    const file = path.join(options.userDataDir, INITIAL_SCAN_SKIPS_FILE);
    let byProject: Record<string, string[]> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rows = (parsed as { byProject?: unknown })['byProject'];
        if (rows !== null && typeof rows === 'object' && !Array.isArray(rows)) {
          for (const [id, list] of Object.entries(rows as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue;
            byProject[id] = list.filter((item): item is string => typeof item === 'string');
          }
        }
      }
    } catch { /* 없거나 손상되면 이번 프로젝트 목록만 새로 쓴다. */ }
    const prior = byProject[projectId] ?? [];
    const seen = new Set(prior);
    const merged = [...prior];
    for (const id of taskIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(id);
    }
    byProject[projectId] = merged;
    await writeFileAtomically(file, `${JSON.stringify({ version: 1, byProject })}\n`);
  }

  async function flushInitialScanSkips(runtime: ActiveProjectRuntime): Promise<void> {
    const projectId = runtime.project.id;
    const skipped = startupSkips.get(projectId) ?? [];
    startupSkips.delete(projectId);
    if (skipped.length === 0) return;
    await persistInitialScanSkips(projectId, skipped).catch(error => recordError('dispatch.initial-scan-skips', error));
    await audit.write({
      kind: 'dispatch', at: nowIso(), action: 'skip-initial-scan', projectId, taskId: skipped[0]!,
      count: skipped.length, reasons: skipped.slice(0, INITIAL_SCAN_SKIP_AUDIT_LIMIT).join(','),
    });
  }

  function removeDispatchRecord(projectId: string, taskId: string, cli?: CliId): Promise<boolean> {
    const key = projectId + '\0' + taskId;
    const attempt = autoDispatchAttempts.get(key);
    if (attempt !== undefined) attempt.dropped = true;
    const runtime = runtimes.get(projectId);
    const ai = runtime?.watcher.snapshot()?.tasks.find(task => task.event.taskId === taskId)?.event.ai
      ?? runtime?.hub.task(taskId)?.ai ?? (cli === 'agy' ? 'gemini' : cli);
    return ai === undefined ? Promise.resolve(false) : dispatchLedger.remove(projectId, ai, taskId);
  }

  async function releaseFailedBodyStart(projectId: string, taskId: string): Promise<void> {
    runtimes.get(projectId)?.hub.clearDispatched(taskId);
    const revoked = dispatchRunner.revokeAccepted(projectId, taskId);
    try {
      await removeDispatchRecord(projectId, taskId);
    } finally {
      // 전송 결과와 오류 이벤트가 교차할 때 확인기가 등록한 착수도 해제한다.
      if (!revoked) dispatchRunner.revokeAccepted(projectId, taskId);
    }
  }

  function cancelPreflightRetry(key: string): void {
    clearTimeout(preflightRetries.get(key));
    preflightRetries.delete(key);
  }

  /** DEC-52: 새로 발행된 비크리티컬 지시서를 담당 Body에 자동 배정(모델 자동 적용 + `TASK-XXX 진행해`). */
  async function autoDispatchTask(runtime: ActiveProjectRuntime, event: TaskIssuedEvent, attempt = 0): Promise<void> {
    const projectId = runtime.project.id;
    if (disposed || shutdownIsActive() || runtimes.get(projectId) !== runtime) return;
    const key = projectId + '\0' + event.taskId;
    cancelPreflightRetry(key);
    if (autoDispatchAttempts.has(key)) return;
    const delivery = { dropped: false };
    autoDispatchAttempts.set(key, delivery);
    try {
      await runAutoDispatch(runtime, event, attempt, key, delivery);
    } finally {
      autoDispatchAttempts.delete(key);
    }
  }

  async function runAutoDispatch(runtime: ActiveProjectRuntime, event: TaskIssuedEvent, attempt: number, key: string, delivery: { dropped: boolean }): Promise<void> {
    const projectId = runtime.project.id;
    if (runtime.hub.reportState(event.taskId) === 'COMPLETE') {
      writeDispatchSkipped(projectId, event.taskId, 'report-complete');
      return;
    }
    if (taskClosed(runtime, event.taskId)) {
      writeDispatchSkipped(projectId, event.taskId, 'closed');
      return;
    }
    if (transferRestore !== null) await transferRestore;
    const listed = await dispatchLedger.lookup(projectId, event.ai, event.taskId);
    if (listed === 'hit') {
      writeDispatchSkipped(projectId, event.taskId, 'already-dispatched');
      return;
    }
    if (listed === 'unreadable') writeDispatchSkipped(projectId, event.taskId, 'ledger-unreadable');
    // TASK-178(Q-32): 조직 개편이 실행 중(동결)이면 신규 Body 자동 배정을 보류했다가 개편이 끝나면(`onThaw`) 다시 시도한다.
    if (restructure.isFrozen(projectId)) {
      const held = heldDispatches.get(projectId) ?? [];
      if (!held.some(item => item.taskId === event.taskId)) heldDispatches.set(projectId, [...held, event]);
      writeDispatchSkipped(projectId, event.taskId, 'frozen-held');
      return;
    }
    const { settings: current } = await settings.read();
    const preflightEligible = await preflightWithContracts(runtime, event);
    if (disposed || runtimes.get(projectId) !== runtime || taskClosed(runtime, event.taskId)) return;
    const assignmentMode = runtime.watcher.snapshot()?.tasks.find(task => task.event.taskId === event.taskId && task.event.ai === event.ai)?.assignmentMode;
    let loginRequiredCli: CliId | null = null;
    const policy = await dispatchPolicyOf(projectId);
    if (disposed || runtimes.get(projectId) !== runtime) return;
    const isUnauthenticated = (cli: CliId) => latestQuota?.[cli]?.loggedIn === false;
    const dispatchInputs: Parameters<typeof planAutoDispatch>[0] = {
      event, autoDispatch: current.autoDispatch, stopped, preflightEligible,
      ...(assignmentMode === undefined ? {} : { assignmentMode }),
      ...policy,
      roles: runtime.project.roles,
      isHighCost: (cli, selection) => requiresHighCostApproval(cli, null, selection),
      // TASK-139 DEC-194: 딥시크는 잔액이 `exhausted`(< $0.20, 키 없음 포함)면 대행 후보 유무와 관계없이 자동 배정에서 뺀다(종량제라 다른 AI로 갈아끼우지 않는다).
      // TASK-156 DEC-191: Grok도 한도가 `exhausted`면 자동 배정에서 뺀다(Body 전용이라 대행 후보 유무와 별개).
      canComplete: cli => {
        loginRequiredCli = isUnauthenticated(cli) ? cli : null;
        if (loginRequiredCli !== null) return false;
        if (cli === 'deepseek' || cli === 'grok') return latestQuota?.[cli]?.condition !== 'exhausted';
        return failover.canComplete(projectId, runtime.project.plans, cli, current.headFailover?.candidatePriority, current.headFailover?.bodyPriority);
      },
      isActing: roleKey => chat.roleRuntime(projectId, roleKey)?.actingSessionKey != null,
      actingCli: roleKey => {
        const live = chat.roleRuntime(projectId, roleKey);
        return live?.actingSessionKey != null ? live.cli : null;
      },
      actingSelection: roleKey => chat.roleRuntime(projectId, roleKey)?.selection ?? null,
    };
    const decision = planAutoDispatch(dispatchInputs);
    if (decision.plan !== null && isUnauthenticated(decision.plan.cli)) loginRequiredCli = decision.plan.cli;
    if (loginRequiredCli !== null) {
      writeDispatchSkipped(projectId, event.taskId, 'not-authenticated');
      // 로그인만 하면 배정할 수 있는 작업만 보류한다.
      if (decision.reasons.every(reason => reason === 'cannot-complete')) holdForLogin(runtime, event, loginRequiredCli);
      return;
    }
    // TASK-097: 지시서의 `담당 부서`를 못 찾아 첫 Body로 폴백한 사실은 `reasons`에 섞지 않고 별도 감사 줄로 남긴다(재시작 점검이 `reasons`를 정확히 비교한다).
    // 사전 점검 재시도(5·15·45초)마다 같은 줄이 쌓이지 않게 지시서당 한 번만 남긴다.
    if (decision.notes?.includes('dept-not-found') === true && !deptFallbackLogged.has(`${projectId}:${event.taskId}`)) {
      deptFallbackLogged.add(`${projectId}:${event.taskId}`);
      writeAudit({ kind: 'dispatch', at: nowIso(), action: AUTO_DISPATCH_DEPT_FALLBACK_ACTION, projectId, taskId: event.taskId, ok: decision.plan !== null });
    }
    if (decision.plan === null) {
      writeAudit({ kind: 'dispatch', at: nowIso(), action: 'auto-dispatch-skip', projectId, taskId: event.taskId, reasons: decision.reasons.join(',') });
      // DEC-74: 지시서 파일이 STATUS 행보다 먼저 생기는 등 사전 점검만 일시적으로 못 넘은 경우 짧게 다시 확인한다(5초·15초·45초).
      if (attempt < 3 && decision.reasons.length === 1 && decision.reasons[0] === 'preflight') {
        const timer = setTimeout(() => {
          preflightRetries.delete(key);
          runEffect('hub.auto-dispatch-retry', autoDispatchTask(runtime, event, attempt + 1));
        }, 5_000 * 3 ** attempt);
        timer.unref();
        preflightRetries.set(key, timer);
      } else if (decision.reasons.length === 1 && decision.reasons[0] === 'preflight') {
        noticePreflightFailure(runtime, event.taskId, key);
      }
      return;
    }
    preflightFailureNoticed.delete(key);
    const { roleKey, cli: planCli, selection } = decision.plan;
    // 대기한 항목은 착수 직전에 최신 정책으로 다시 판정한다(`autoRejection`).
    const allowHighCost = requiresHighCostApproval(planCli, null, selection) && shouldAutoAllowHighCostDispatch(policy);
    const { response, outcome } = await submitDispatch({ projectId, taskId: event.taskId, roleKey, selection, allowHighCost }, planCli, true);
    writeAudit({ kind: 'dispatch', at: nowIso(), action: 'auto-dispatch', projectId, taskId: event.taskId, ok: response.ok, reasons: outcome });
    if (outcome === 'ok' || outcome === 'queued') {
      if (transferRestore !== null) await transferRestore;
      if (delivery.dropped || runtimes.get(projectId) !== runtime) return;
      await dispatchLedger.record({
        projectId, ai: event.ai, taskId: event.taskId, at: nowIso(), outcome,
      }).catch(error => recordError('dispatch.ledger', error));
    }
  }

  /**
   * TASK-335: Body 세션이 `TASK-NNN 진행해/시작해/수행해`를 실제로 받았을 때 허브 투영에 착수를 알린다.
   * 자동·수동 배정, 재시작 RESUME-TASKS, 지연 대기열 전달은 모두 dispatchRunner의 sendInternal을 거치고, 사용자 직접 입력은 chat:send를 거친다.
   * 전달이 거부·보류된 경우에는 호출되지 않는다(accepted일 때만).
   */
  function markTaskStarted(sessionId: string, parts: readonly { readonly type: string; readonly text?: string }[]): void {
    const identity = chat.sessionIdentity(sessionId);
    if (identity === null || identity.rank !== 'Body') return;
    const hub = runtimes.get(identity.projectId)?.hub;
    if (hub === undefined) return;
    for (const part of parts) {
      const match = part.type === 'text' && part.text !== undefined ? TASK_START_PATTERN.exec(part.text) : null;
      if (match?.[1] !== undefined) {
        hub.markDispatched(match[1]);
        // Body가 새 작업·재개 지시를 받아 착수하면 해당 역할의 이전 막힘 배지를 자동 해제한다.
        if (blockerPingRelay.list(identity.projectId).some(p => !p.resolved && p.roleKey === identity.roleKey)) {
          blockerPingRelay.resolveForRole(identity.projectId, identity.roleKey);
          options.push('chat:blocker-ping-changed', { projectId: identity.projectId, pings: blockerPingRelay.list(identity.projectId) });
        }
      }
    }
  }

  /**
   * 웹에서 읽은 내용이 섞인 Head 턴의 마커는 외부 문서가 심은 지시일 수 있어 실행하지 않고 안내만 남긴다.
   * ChatService는 이 콜백 직후 같은 동기 구간에서 `push:head-notify`를 보내므로, 그 구간에만 해당 프로젝트의 알림을 막는다.
   */
  function holdTaintedHeadMarkers(identity: ChatSessionIdentity, text: string): void {
    const { projectId } = identity;
    const held = [
      ...(parseResumeTasksMarker(text).ids.length > 0 ? ['작업 재개(RESUME-TASKS)'] : []),
      ...(extractProgressReportRequests(text).length > 0 ? ['진행 보고 요청'] : []),
      ...(headPushNotifications(text).length > 0 ? ['알림(PUSH-NOTIFY)'] : []),
    ];
    if (held.length === 0) return;
    taintedHeadPushes.add(projectId);
    queueMicrotask(() => {
      taintedHeadPushes.delete(projectId);
      const sessionId = progressHeadSessionId(projectId);
      if (disposed || sessionId === null) return;
      chat.appendNotice(sessionId, 'warning',
        `웹에서 읽은 내용이 섞인 답변이라 ${held.join(' · ')} 실행을 보류했습니다. 내용을 확인한 뒤 필요하면 Head에게 다시 지시해 주세요.`);
    });
  }

  /** TASK-234: Head 어시스턴트 턴의 RESUME-TASKS 마커만 기존 chain 배정 경로로 다시 보낸다. 함수 선언이라 ChatService 생성 시점에도 이름으로 묶인다. */
  function applyHeadResumeMarker(identity: ChatSessionIdentity, text: string): void {
    if (identity.rank !== 'Head') return;
    const runtime = runtimes.get(identity.projectId);
    const allowed = resumeAllow.get(identity.projectId) ?? new Map();
    const already = resumeDone.get(identity.projectId) ?? new Set<string>();
    resumeDone.set(identity.projectId, already);
    const closed = closedResumeTasks(runtime);
    const jobs = collectResumeDispatchJobs({
      rank: identity.rank,
      projectId: identity.projectId,
      text,
      allowed,
      already,
      closed,
      roles: runtime?.project.roles ?? [],
      audit: row => writeAudit({ kind: 'dispatch', at: nowIso(), action: row.action, projectId: row.projectId, taskId: row.taskId, ok: row.ok, reasons: row.reasons }),
    });
    void runResumeDispatchSubmissions({
      jobs,
      already,
      submit: async job => {
        const allowHighCost = job.selection !== null && requiresHighCostApproval(job.cli, null, job.selection)
          && shouldAutoAllowHighCostDispatch(await dispatchPolicyOf(job.projectId));
        // 재개 배정은 고비용 허용만 정책을 따르므로 그때만 다시 판정한다.
        const { response, outcome } = await submitDispatch({
          projectId: job.projectId, taskId: job.taskId, roleKey: job.roleKey, selection: job.selection, allowHighCost,
        }, job.cli, allowHighCost);
        return { ok: response.ok, outcome };
      },
      sleep: ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref(); }),
      onAttempt: (job, attempt) => {
        writeAudit({ kind: 'dispatch', at: nowIso(), action: attempt.ok ? 'resume-dispatch' : 'resume-rejected',
          projectId: job.projectId, taskId: job.taskId, ok: attempt.ok, reasons: attempt.outcome });
        if (!attempt.ok && attempt.outcome === 'submit-failed') {
          recordError('chat.resume-marker', new Error('resume submit failed'), { taskId: job.taskId });
        }
      },
      onFinalFailure: (job, outcome) => {
        const head = chat.chainSessions(job.projectId).find(session => session.role === 'Head' && session.state !== 'EXITED');
        if (head !== undefined) {
          chat.appendNotice(head.id, 'warning', `${job.taskId} 재개 배정 실패: ${outcome}`);
        }
      },
    }).catch(error => recordError('chat.resume-marker', error));
  }


  // ── TASK-174(DEC-144): 앱 자체 상태 스냅샷 — 사용자 데이터 폴더(`userData/head-snapshots/`)에만 쓴다(프로젝트의 `_ai_hub/00_plan/`에는 쓰지 않는다) ──
  const headSnapshotDir = path.join(options.userDataDir, HEAD_SNAPSHOT_DIR_NAME);
  const headSnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastHeadSnapshotKeys = new Map<string, string>();
  const headSnapshotWrites = new Map<string, Promise<void>>();
  const HEAD_SNAPSHOT_DEBOUNCE_MS = 2_000;
  const SNAPSHOT_ACTIVE_STATES: ReadonlySet<string> = new Set(['발행됨', '보고수신', '보완필요']);

  /** 앱이 지금 직접 확인한 사실만 모은다(STATUS 행·열린 승인·역할 세션 상태·자리비움). 열려 있지 않은 프로젝트는 null. */
  function collectHeadSnapshot(projectId: string): HeadAppSnapshot | null {
    const runtime = runtimes.get(projectId);
    if (runtime === undefined) return null;
    const rows = runtime.watcher.snapshot()?.status?.rows ?? [];
    const activeRows = rows.filter(row => SNAPSHOT_ACTIVE_STATES.has(row.state));
    const activeTasks = activeRows.slice(0, 10).map(row => ({ id: row.id, ai: row.ai ?? '', status: row.state }));
    const recentCompleted = rows.filter(row => row.state === '검수완료').map(row => row.id).slice(-5);
    const roles = runtime.project.roles.map((spec, index) => {
      const live = chat.roleRuntime(projectId, `role-${index}`);
      const actingCli = live !== null && live.actingSessionKey !== null && live.cli !== spec.cli ? live.cli : null;
      return { dept: spec.dept, cli: spec.cli, rank: spec.rank, state: live?.state ?? '미시작', actingCli };
    });
    return {
      updatedAt: nowIso(),
      projectName: runtime.project.name,
      activeTasks,
      activeTotal: activeRows.length,
      recentCompleted,
      openApprovals: backgroundStatus().find(row => row.projectId === projectId)?.approvalCount ?? 0,
      roles,
      ...(awayMode === undefined ? {} : { awayActive: awayMode.active === true }),
    };
  }

  /** 지금 상태를 모아 저장한다(저장 실패는 오류 로그만 남기고 최신 스냅샷은 그대로 돌려준다). 내용이 직전 저장분과 같으면 다시 쓰지 않는다. */
  async function writeHeadSnapshot(projectId: string): Promise<HeadAppSnapshot | null> {
    const snapshot = collectHeadSnapshot(projectId);
    if (snapshot === null) return null;
    const key = JSON.stringify({ ...snapshot, updatedAt: '' });
    // 같은 프로젝트의 쓰기는 한 줄로 이어 붙인다(디바운스 쓰기와 취임 직전 쓰기가 겹쳐도 나중에 요청한 상태가 마지막에 남는다).
    const run = (headSnapshotWrites.get(projectId) ?? Promise.resolve()).then(async () => {
      if (lastHeadSnapshotKeys.get(projectId) === key) return;
      try {
        await saveHeadSnapshot(headSnapshotDir, projectId, snapshot);
        lastHeadSnapshotKeys.set(projectId, key);
      } catch (error) {
        recordError('head.snapshot', error);
      }
    });
    headSnapshotWrites.set(projectId, run);
    await run;
    if (headSnapshotWrites.get(projectId) === run) headSnapshotWrites.delete(projectId);
    return snapshot;
  }

  /** 허브·세션 상태가 바뀔 때마다 부르는 디바운스 갱신(2초 안의 연속 변경은 마지막 상태 한 번만 쓴다). */
  function scheduleHeadSnapshot(projectId: string): void {
    if (disposed || headSnapshotTimers.has(projectId) || !runtimes.has(projectId)) return;
    const timer = setTimeout(() => {
      headSnapshotTimers.delete(projectId);
      if (!disposed) runEffect('head.snapshot', writeHeadSnapshot(projectId));
    }, HEAD_SNAPSHOT_DEBOUNCE_MS);
    timer.unref();
    headSnapshotTimers.set(projectId, timer);
  }

  /** 권한대행 브리핑에 넣을 스냅샷: 열려 있는 프로젝트는 지금 상태로 갱신(전환 직전 안전 갱신)하고, 아니면 저장된 것을 읽는다. 어떤 경우에도 던지지 않는다. */
  async function headSnapshotForBrief(projectId: string): Promise<HeadAppSnapshot | null> {
    try {
      return (await writeHeadSnapshot(projectId)) ?? (await loadHeadSnapshot(headSnapshotDir, projectId));
    } catch (error) {
      recordError('head.snapshot', error);
      return null;
    }
  }

  function backgroundStatus(): ProjectBackgroundStatus[] {
    const projects = new Map<string, {
      busyCount: number; approvalCount: number; activeClis: Set<CliId>; watching: boolean;
    }>();
    const get = (projectId: string) => {
      const prior = projects.get(projectId);
      if (prior !== undefined) return prior;
      const entry = { busyCount: 0, approvalCount: 0, activeClis: new Set<CliId>(), watching: runtimes.has(projectId) };
      projects.set(projectId, entry);
      return entry;
    };
    for (const projectId of runtimes.keys()) get(projectId);
    for (const session of chat.activitySessions()) {
      const row = get(session.projectId);
      row.activeClis.add(session.cli);
      if (session.state === 'BUSY') row.busyCount++;
      row.approvalCount += session.approvalCount;
    }
    for (const gate of gateOwners.values()) get(gate.projectId).approvalCount++;
    return [...projects].map(([projectId, row]) => ({ projectId, ...row, activeClis: [...row.activeClis].sort() }));
  }

  let backgroundScheduled = false;
  let lastBackgroundStatus = '';
  function scheduleBackgroundStatus(): void {
    if (backgroundScheduled || disposed) return;
    backgroundScheduled = true;
    queueMicrotask(() => {
      backgroundScheduled = false;
      if (disposed) return;
      const projects = backgroundStatus();
      for (const row of projects) scheduleHeadSnapshot(row.projectId); // TASK-174: 세션 상태·승인 변화도 스냅샷에 반영(디바운스)
      // TASK-178: 진행 중인 턴이 없어진 프로젝트에 예약된 조직 개편이 있으면 실행한다(예약은 사용자가 이미 클릭으로 걸어 둔 것이다).
      for (const row of projects) {
        if (row.busyCount === 0 && restructure.hasScheduled(row.projectId)) runEffect('restructure.idle', restructure.onProjectIdle(row.projectId));
      }
      const key = JSON.stringify(projects);
      if (key === lastBackgroundStatus) return;
      lastBackgroundStatus = key;
      options.push('project:bg-status-changed', { projects });
    });
  }

  type Identity = NonNullable<ReturnType<typeof chat.sessionIdentity>>;
  function department(project: ProjectSummary, cli: CliId, identity?: Identity): string {
    const slot = identity?.roleKey.match(/^role-(\d+)$/)?.[1];
    const role = slot === undefined ? undefined : project.roles[Number(slot)];
    if (role?.cli === cli && (identity === undefined || role.rank === identity.rank)) return role.dept;
    return project.roles.find(candidate => candidate.cli === cli && candidate.rank === 'Body')?.dept ??
      project.roles.find(candidate => candidate.cli === cli)?.dept ?? '협업';
  }

  /**
   * TASK-097: 지시서 단위 활동·알림의 부서. 지시서에 `담당 부서`가 있으면 배정 규칙과 같은 선택(같은 CLI의 일치하는 Body, 못 찾으면 첫 Body)으로,
   * 없으면 기존처럼 같은 CLI 첫 Body 부서로 귀속한다(같은 AI의 Body가 둘이어도 첫 Body로 몰리지 않게).
   */
  function departmentOfTask(runtime: ActiveProjectRuntime | undefined, project: ProjectSummary, cli: CliId, taskId: string | null, issuedDept?: string): string {
    const wanted = issuedDept ?? (taskId === null ? undefined : runtime?.hub.task(taskId)?.dept);
    return (wanted === undefined ? null : taskDepartmentFor(project.roles, cli, wanted)) ?? department(project, cli);
  }

  function roleIndexOf(roleKey: string): number {
    const match = /^role-(0|[1-9]\d*)$/.exec(roleKey);
    return match === null ? -1 : Number(match[1]);
  }

  function mentionTargetState(state: SessionState | null): SessionState | 'offline' {
    return state === null || state === 'EXITED' ? 'offline' : state;
  }

  /** Head가 작업 중일 때 들어온 막힘 신호(프로젝트별). Head가 유휴가 되면 한 번 전달한다. */
  const pendingHeadBlockers = new Map<string, string[]>();

  function flushHeadBlockerPings(projectId: string, headSessionId: string): void {
    const ids = pendingHeadBlockers.get(projectId);
    if (ids === undefined) return;
    pendingHeadBlockers.delete(projectId);
    for (const ping of blockerPingRelay.list(projectId)) {
      if (ping.resolved || !ids.includes(ping.id)) continue;
      chat.appendNotice(headSessionId, 'info', `[막힘 ${ping.taskId}] ${ping.dept}: ${ping.reason} → ${ping.need}`);
    }
  }

  function ingestBodyBlockerPings(identity: ChatSessionIdentity, text: string): void {
    if (disposed) return;
    const project = runtimes.get(identity.projectId)?.project;
    const dept = project === undefined ? identity.roleKey : department(project, identity.cli, identity);
    const accepted = blockerPingRelay.ingest({
      projectId: identity.projectId, roleKey: identity.roleKey, dept, text,
    });
    if (accepted.length === 0) return;
    options.push('chat:blocker-ping-changed', { projectId: identity.projectId, pings: blockerPingRelay.list(identity.projectId) });
    const head = chat.chainSessions(identity.projectId).find(session => session.role === 'Head' && session.state === 'IDLE_PROMPT');
    pendingHeadBlockers.set(identity.projectId, [...(pendingHeadBlockers.get(identity.projectId) ?? []), ...accepted.map(ping => ping.id)]);
    if (head !== undefined) flushHeadBlockerPings(identity.projectId, head.id);
  }

  function progressHeadSessionId(projectId: string): string | null {
    const live = chat.chainSessions(projectId).find(session => session.role === 'Head' && session.state !== 'EXITED');
    if (live !== undefined) return live.id;
    return activeHeadOf(projectId)?.sessionId ?? null;
  }

  function ingestBodyProgressReports(identity: ChatSessionIdentity, text: string): void {
    if (disposed) return;
    const live = chat.roleRuntime(identity.projectId, identity.roleKey);
    const sessionId = live?.sessionId;
    if (sessionId === null || sessionId === undefined) return;
    const project = runtimes.get(identity.projectId)?.project;
    const dept = project === undefined ? identity.roleKey : department(project, identity.cli, identity);
    const result = progressReportRelay.ingestBody({
      sessionId, projectId: identity.projectId, roleKey: identity.roleKey, dept, cli: identity.cli, text,
    });
    if (result.notice !== null) {
      const headId = progressHeadSessionId(identity.projectId);
      if (headId !== null) chat.appendNotice(headId, 'info', result.notice);
    }
    if (!result.shouldAutoResume) return;
    const prompt = buildProgressAutoResumePrompt(result.report?.taskId ?? null);
    pendingProgressAutoResume.set(sessionId, { taskId: result.report?.taskId ?? null, prompt });
    if (live?.state === 'IDLE_PROMPT') flushProgressAutoResume(identity, sessionId);
  }

  function flushProgressAutoResume(identity: ChatSessionIdentity, sessionId: string): void {
    const pending = pendingProgressAutoResume.get(sessionId);
    if (pending === undefined) return;
    pendingProgressAutoResume.delete(sessionId);
    if (stopped || disposed || shutdownIsActive() || restructure.isFrozen(identity.projectId)) return;
    void chat.sendInternal(sessionId, [{ type: 'text', text: pending.prompt }], 'chain').catch(error => {
      recordError('chat.progress-auto-resume', error, { projectId: identity.projectId, roleKey: identity.roleKey });
    });
  }

  function ingestHeadProgressRequests(identity: ChatSessionIdentity, text: string): void {
    if (disposed || stopped || restructure.isFrozen(identity.projectId)) return;
    const requests = progressReportRelay.ingestHead(text);
    if (requests.length === 0) return;
    for (const request of requests) {
      const live = chat.roleRuntime(identity.projectId, request.roleKey);
      if (live === null || live.rank !== 'Body' || live.state !== 'BUSY' || live.sessionId === null) continue;
      const sessionId = live.sessionId;
      const prompt = buildMainProgressReportRequest(request.taskId);
      deepSeekTurnMonitor.end(sessionId);
      void chat.interrupt(sessionId).catch(() => undefined).then(() => {
        if (stopped || disposed || restructure.isFrozen(identity.projectId)) return;
        return chat.sendUserMention({
          projectId: identity.projectId,
          roleKey: request.roleKey,
          text: prompt,
          cli: live.cli,
          role: 'Body',
          enqueueIfBusy: true,
        });
      }).catch(error => {
        recordError('chat.progress-request-steer', error, { projectId: identity.projectId, roleKey: request.roleKey });
      });
    }
  }

  async function sendUserMention(request: { readonly projectId: string; readonly targetRoleKey: string; readonly text: string }): Promise<{
    readonly ok: boolean;
    readonly verdict: 'delivered' | 'held' | 'refused';
    readonly queued: boolean;
    readonly targetDept: string | null;
    readonly reason: string | null;
  }> {
    const fail = (verdict: 'held' | 'refused', targetDept: string | null, reason: string) =>
      ({ ok: false as const, verdict, queued: false, targetDept, reason });
    const project = await getProject(request.projectId);
    if (project === null) return fail('refused', null, 'unknown-project');
    const index = roleIndexOf(request.targetRoleKey);
    const spec = index >= 0 ? project.roles[index] : undefined;
    if (spec === undefined) return fail('refused', null, 'unknown-dept');
    const live = chat.dispatchRoleState(request.projectId, request.targetRoleKey);
    const headSessionId = spec.rank === 'Head' ? live.sessionId : null;
    const decision = evaluateInboundMessage({
      senderRole: 'user',
      targetRole: spec.rank === 'Head' ? 'head' : 'body',
      targetState: mentionTargetState(live.state),
      estopActive: stopped,
      frozen: restructure.isFrozen(request.projectId),
      hasPendingApproval: live.approvalCount > 0,
      forgedMarker: false,
    });
    if (decision.verdict !== 'delivered') return fail(decision.verdict, spec.dept, decision.reason);
    const reserve = spec.rank === 'Head' && !decision.queued && headSessionId !== null && request.projectId === active?.project.id;
    const token = Symbol('app-mention-speaker');
    const lock: ActiveHeadSpeaker | null = reserve
      ? { projectId: request.projectId, turnId: null, token, startedAt: Date.now(), inFlight: true }
      : null;
    if (lock !== null && headSessionId !== null) activeHeadSpeaker.set(headSessionId, lock);
    let deliveredNow = false;
    try {
      const mentionText = spec.rank === 'Head'
        ? (injectDeepResearchProtocol([{ type: 'text', text: request.text }], currentDeepResearchMode)[0]?.text ?? request.text)
        : request.text;
      const sent = await chat.sendUserMention({
        projectId: request.projectId,
        roleKey: request.targetRoleKey,
        text: mentionText,
        cli: spec.cli,
        role: spec.rank,
        enqueueIfBusy: decision.queued,
      });
      if (sent.error !== null && !sent.queued) return fail('refused', spec.dept, sent.error);
      deliveredNow = !sent.queued;
      return { ok: true, verdict: 'delivered', queued: sent.queued, targetDept: spec.dept, reason: null };
    } finally {
      if (lock !== null && headSessionId !== null) {
        lock.inFlight = false;
        if (!deliveredNow && activeHeadSpeaker.get(headSessionId)?.token === token) {
          activeHeadSpeaker.delete(headSessionId);
        }
      }
    }
  }

  function handleChatActivity(...[identity, event]: Parameters<NonNullable<ChatServiceDeps['onActivityEvent']>>): void {
    if (event.type === 'turn.completed' && event.turnId !== null) turnWaiters.get(`${event.sessionId}:${event.turnId}`)?.(); // TASK-180
    if (identity.rank === 'Head' && event.type === 'turn.completed') choiceGuard.onTurnCompleted(identity, event); // TASK-117 임시 장치(DEC-135)
    runEffect('activity.chat', (async () => {
      const project = runtimes.get(identity.projectId)?.project ?? await projects.find(identity.projectId);
      if (project === null) return;
      const dept = department(project, identity.cli, identity);
      if (event.type === 'approval.requested') {
        await notifications.notifyApproval(project.name, dept, '');
      } else {
        recordActivity({ projectId: project.id, projectName: project.name, dept, cli: identity.cli,
          kind: 'turn.completed', taskId: null, inputTokens: event.usage?.inputTokens ?? 0, outputTokens: event.usage?.outputTokens ?? 0,
          // TASK-178: 캐시 읽기 입력 토큰은 따로 기록한다(공급자가 알려 줄 때만; TASK-177의 activity-store가 영속화).
          ...(event.usage?.cachedInputTokens === undefined || event.usage.cachedInputTokens === null ? {} : { cachedInputTokens: event.usage.cachedInputTokens }) });
      }
    })());
  }

  function recordHubActivity(runtime: ActiveProjectRuntime, event: DeliveryEvent): Promise<{ readonly writeFailed: boolean }> {
    if (event.type === 'report.state' && event.state === 'MALFORMED') return Promise.resolve({ writeFailed: false });
    const { project } = runtime;
    const cli = cliByAi[event.ai];
    const reportComplete = event.type === 'report.state';
    const wasComplete = runtime.hub.reportState(event.taskId) === 'COMPLETE';
    const work = (async () => {
      const recorded = await activity.recordHubEvent({ projectId: project.id, projectName: project.name, cli,
        dept: departmentOfTask(runtime, project, cli, event.taskId, event.type === 'task.issued' ? event.dept : undefined), kind: reportComplete ? 'report.complete' : 'task.issued',
        taskId: event.taskId, inputTokens: 0, outputTokens: 0 }).catch(error => {
        recordError('activity.hub', error);
        if (reportComplete && !wasComplete) {
          runEffect('notification.report', notifications.notifyReportComplete(project.name, event.taskId, cli));
        }
        return 'failed' as const;
      });
      if (recorded === 'failed') return { writeFailed: true };
      if (recorded === null) return { writeFailed: false };
      options.push('activity:recorded', { event: recorded });
      orgDiagnostics.request(project.id); // TASK-106: 지시서 발행·보고서 완료가 기록되면 조직 진단 갱신 요청(디바운스)
      if (recorded.kind === 'report.complete') runEffect('notification.report', notifications.notifyReportComplete(project.name, event.taskId, cli));
      return { writeFailed: false };
    })();
    runEffect('activity.hub', work);
    return work;
  }

  /** Head 대화에 알림을 남긴다. Head가 꺼져 있으면 대화 기록에 저장해 다음에 열 때 보이게 한다. */
  function noticeHead(runtime: ActiveProjectRuntime, text: string, level: 'info' | 'warning' = 'warning'): void {
    const projectId = runtime.project.id;
    const head = activeHeadOf(projectId);
    if (head?.sessionId) {
      chat.appendNotice(head.sessionId, level, text);
      return;
    }
    const index = runtime.project.roles.findIndex(role => role.rank === 'Head');
    const role = runtime.project.roles[index];
    if (role === undefined) return;
    runEffect('hub.head-notice', (async () => {
      const registered = await projects.find(projectId);
      const roleKey = registered?.roleKeys?.[index] ?? 'role-' + index;
      if (await store.getSession(projectId, roleKey) === null) await store.upsertSession({ projectId, roleKey, cli: role.cli });
      if (runtimes.get(projectId) !== runtime || disposed) return;
      const sessionId = activeHeadOf(projectId)?.sessionId;
      if (sessionId != null) chat.appendNotice(sessionId, level, text);
      else await store.appendItem(projectId, roleKey, { kind: 'notice', id: randomUUID(), at: nowIso(), level, text });
    })());
  }

  /** 현황판에서 읽지 못한 작업 행을 Head에 알린다. 같은 내용이 반복 감시되면 다시 알리지 않는다. */
  function noteDroppedStatusRows(runtime: ActiveProjectRuntime, event: Extract<HubEvent, { type: 'hub.warning' }>): void {
    const text = /현황판 작업 행 \d+건을 읽지 못했습니다:.*$/.exec(event.detail)?.[0];
    if (text === undefined || runtime.rejectionLogged.get(event.path) === text) return;
    runtime.rejectionLogged.set(event.path, text);
    noticeHead(runtime, '⚠ ' + text);
  }

  const TASK_REJECTED_ACTION = 'task-rejected';
  const TASK_AUDIT_PATH = /^_ai_hub\/[a-z]+\/tasks\/(TASK-\d{3,}(?:-(?:R|H)\d+)?)\.md$/;
  /** TASK-198 REQ-2: 지시서 거부(필수 필드·참조 계약)를 감사 로그에 한 줄 남긴다. 같은 파일·같은 값이 반복 감시되면 다시 남기지 않는다. */
  function noteTaskRejection(runtime: ActiveProjectRuntime, event: Extract<HubEvent, { type: 'hub.warning' }>): void {
    if (event.code !== 'READ_FAILED') return;
    const code = taskRejectionCodeFromDetail(event.detail);
    if (code === null) return;
    const taskId = TASK_AUDIT_PATH.exec(event.path.replace(/\\/g, '/'))?.[1];
    if (taskId === undefined) return;
    // 원문 필드 값은 중복 판정에만 사용한다. 대화에는 문제 필드와 허용 형식을 남긴다.
    const marker = `${event.path}\n${event.detail}`;
    if (runtime.rejectionLogged.get(taskId) === marker) return;
    runtime.rejectionLogged.set(taskId, marker);
    writeAudit({ kind: 'dispatch', at: nowIso(), action: TASK_REJECTED_ACTION, projectId: runtime.project.id, taskId, ok: false, reasons: code });
    const field = / · 문제 필드: (.*?) · 읽힌 값: /.exec(event.detail)?.[1];
    const format = event.detail.slice(event.detail.lastIndexOf(' · 허용 형식: ') + 3);
    const text = '⚠ 지시서 자동 배정 거절 (' + taskId + ')\n' + (field === undefined ? code : '문제 필드: ' + field + '\n' + format);
    noticeHead(runtime, text);
  }

  function queueHubDelivery(runtime: ActiveProjectRuntime, delivery: HubDelivery, source: 'live' | 'replay', recorded?: Promise<{ readonly writeFailed: boolean }>): void {
    const { event, modifiedAt } = delivery;
    const projectId = runtime.project.id;
    runtime.deliveries = runtime.deliveries.then(async () => {
      if (recorded !== undefined && (await recorded).writeFailed) {
        writeDispatchSkipped(projectId, event.taskId, 'activity-write-failed');
      }
      if (disposed || runtimes.get(projectId) !== runtime) return;
      if (source === 'replay' && (modifiedAt === null || !runtime.cursor.shouldReplay(modifiedAt))) return;
      if (source === 'live' && modifiedAt !== null && runtime.cursor.isBeforePreviousCursor(modifiedAt)) return;
      if (event.type === 'task.issued') {
        if (!taskClosed(runtime, event.taskId)) await autoDispatchTask(runtime, event);
      } else if (!statusClosed(runtime, event.taskId, true)) {
        if (event.state === 'COMPLETE' || event.state === 'MALFORMED') {
          const reportPath = path.join(runtime.project.dirPath, '_ai_hub', event.ai, 'reports', `${event.taskId}_report.md`);
          const taskPath = path.join(runtime.project.dirPath, '_ai_hub', event.ai, 'tasks', `${event.taskId}.md`);
          const [reportText, taskText] = await Promise.all([
            readFile(reportPath, 'utf8').catch(() => null),
            readFile(taskPath, 'utf8').catch(() => null),
          ]);
          if (reportText !== null) {
            // 산출물 이벤트는 report.state 바로 뒤에 큐로 들어오므로 투영이 끝난 뒤 읽는다.
            await runtime.queue;
            const visualDeliverables = runtime.hub.previews(VISUAL_PREVIEW_KINDS).flatMap(entry =>
              entry.sourceTaskId === event.taskId && entry.source.type === 'file' ? [entry.source.path] : []).reverse();
            const check = precheckReport({ taskId: event.taskId, reportText, taskText, visualDeliverables });
            // MALFORMED 보고서는 기존처럼 사전검증 요약을 붙이지 않고 시각 초안 힌트만 전달한다.
            const line = event.state === 'COMPLETE' ? check.summaryLine : check.visualHint;
            if (line !== null) pendingReportPrechecks.set(`${projectId}\0${event.taskId}`, line);
          }
        }
        await reviewQueue.onReport({ projectId, ai: event.ai, taskId: event.taskId, reportStatus: event.state });
      }
      if (modifiedAt !== null) await runtime.cursor.advance(modifiedAt);
    }).catch(error => recordError('hub.delivery', error));
  }

  async function noteHubActivity(runtime: ActiveProjectRuntime, event: HubEvent): Promise<void> {
    const projectId = runtime.project.id;
    if (event.type === 'report.state' && event.state === 'COMPLETE') reportReminder.complete(projectId, event.taskId);
    if (event.type === 'status.changed' && runtime.startupTimer === null && (event.to === '발행됨' || event.to === '검수완료')) {
      if (event.to === '발행됨') cancelPreflightRetry(projectId + '\0' + event.taskId);
      runtime.deliveries = runtime.deliveries.then(async () => {
        if (runtime.startupTimer !== null || disposed || runtimes.get(projectId) !== runtime) return;
        const snapshot = runtime.watcher.snapshot();
        const issued = new Set(snapshot?.status?.rows.filter(row => row.state === '발행됨').map(row => row.id));
        for (const task of snapshot?.tasks ?? []) {
          if (issued.has(task.event.taskId) && !taskClosed(runtime, task.event.taskId)) await autoDispatchTask(runtime, task.event);
        }
      }).catch(error => recordError('hub.status-dispatch', error));
    }
    if (event.type === 'status.changed' && CLOSED_STATUS.has(event.to)) {
      cancelPreflightRetry(projectId + '\0' + event.taskId);
      pendingHeadReviews.get(projectId)?.delete(event.taskId);
      pendingReportPrechecks.delete(projectId + '\0' + event.taskId);
    }
    if (event.type !== 'task.issued' && !(event.type === 'report.state' && (event.state === 'COMPLETE' || event.state === 'MALFORMED'))) return;
    const deliveryEvent: DeliveryEvent = event.type === 'task.issued' ? event : { ...event, state: event.state as ReviewEvent['state'] };
    const recorded = recordHubActivity(runtime, deliveryEvent);
    const isTask = event.type === 'task.issued';
    const dir = isTask ? 'tasks' : 'reports';
    const file = `${event.taskId}${isTask ? '' : '_report'}.md`;
    const modifiedAt = await stat(path.join(runtime.project.dirPath, '_ai_hub', event.ai, dir, file)).then(info => info.mtimeMs, () => null);
    const delivery = { event: deliveryEvent, modifiedAt };
    if (runtime.startupTimer === null) {
      queueHubDelivery(runtime, delivery, 'live', isTask ? recorded : undefined);
    } else if (modifiedAt !== null && runtime.cursor.shouldReplay(modifiedAt)) {
      runtime.startupDeliveries.set(`${event.type}:${event.ai}:${event.taskId}`, delivery);
    } else {
      const skipped = startupSkips.get(projectId) ?? [];
      if (!skipped.includes(event.taskId)) startupSkips.set(projectId, [...skipped, event.taskId]);
    }
  }

  function gateOpened(projectId: string, payload: GateOpenedPayload): void {
    const runtime = runtimes.get(projectId);
    if (runtime === undefined) return;
    if (gateOwners.size >= maxGates) {
      const oldest = gateOwners.keys().next().value;
      if (oldest !== undefined) forgetGate(oldest);
    }
    const timer = setTimeout(() => {
      forgetGate(payload.gateId);
      safePush('chat:approval-expired', { sessionId: payload.sessionId ?? '', approvalId: payload.gateId, projectId, at: nowIso() });
      scheduleBackgroundStatus();
    }, gateLifetimeMs);
    timer.unref();
    gateOwners.set(payload.gateId, { projectId, payload, timer });
    if (active === runtime) options.push('gate:opened', payload);
    const identity = payload.sessionId === null ? null : chat.sessionIdentity(payload.sessionId);
    const cli = identity?.cli ?? (payload.taskId === null ? undefined : runtime.hub.task(payload.taskId)?.ai);
    const noticeCli = cli === 'gemini' ? 'agy' : cli;
    // TASK-097: 세션이 없는 게이트(체이닝)는 지시서의 `담당 부서`로 귀속한다.
    const dept = noticeCli === undefined ? '협업'
      : identity === null ? departmentOfTask(runtime, runtime.project, noticeCli, payload.taskId)
        : department(runtime.project, noticeCli, identity);
    runEffect('notification.gate', notifications.notifyApproval(runtime.project.name, dept, ''));
    scheduleBackgroundStatus();
  }

  function forgetGate(gateId: string): void {
    const owner = gateOwners.get(gateId);
    if (owner !== undefined) clearTimeout(owner.timer);
    gateOwners.delete(gateId);
  }

  function decideGate(gateId: string, choice: GateChoice): boolean {
    const owner = gateOwners.get(gateId);
    if (owner === undefined) return false;
    forgetGate(gateId);
    scheduleBackgroundStatus();
    const runtime = runtimes.get(owner.projectId);
    if (runtime === undefined) return false;
    const result = runtime.chain.decide({ gateId, choice });
    if (result !== 'APPROVED' && result !== 'MANUAL_ONLY') return choice === 'hold' && result === 'HELD';
    const target = owner.payload.sessionId === null ? null : chat.sessionIdentity(owner.payload.sessionId);
    const ai = owner.payload.taskId === null ? undefined : runtime.hub.task(owner.payload.taskId)?.ai;
    if (target !== null) runEffect('activity.gate', recordApproval(target, owner.payload.taskId));
    else if (ai !== undefined) {
      runEffect('activity.gate', recordApproval({ projectId: owner.projectId, roleKey: '', rank: 'Body',
        cli: cliByAi[ai] }, owner.payload.taskId));
    }
    return true;
  }

  function forgetGates(projectId?: string): void {
    for (const [gateId, owner] of gateOwners) if (projectId === undefined || owner.projectId === projectId) forgetGate(gateId);
  }

  const policyPath = path.join(options.userDataDir, 'chain-policy.json');
  const savedPolicy = await readFile(policyPath, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => undefined);

  function makeChain(hub: ReturnType<typeof createHubProjection>, projectId: string | null, policy: unknown) {
    const runtime = () => projectId === null ? undefined : runtimes.get(projectId);
    return createChainBridge({
      createEngine: options => createChainEngine({ ...options, ttlMs: gateLifetimeMs }),
      push: (channel, payload) => {
        if (channel === 'gate:opened' && projectId !== null) gateOpened(projectId, payload as GateOpenedPayload);
      },
      hub,
      sessions: () => {
        const project = runtime()?.project;
        if (project === undefined) return [];
        return [...chat.chainSessions(project.id), ...sessions.list().filter(item => pathKey(item.cwd) === pathKey(project.dirPath))];
      },
      projectId: () => runtime()?.project.id ?? null,
      digestOf: async taskId => {
        const task = hub.task(taskId);
        const root = runtime()?.project.dirPath;
        if (task === null || root === undefined) return null;
        const hash = createHash('sha256');
        const taskBytes = await readFile(path.join(root, '_ai_hub', task.ai, 'tasks', taskId + '.md')).catch(() => null);
        if (taskBytes === null) return null;
        hash.update('task\0').update(taskBytes);
        const report = await readFile(path.join(root, '_ai_hub', task.ai, 'reports', taskId + '_report.md')).catch(() => null);
        if (report !== null) hash.update('\0report\0').update(report);
        return hash.digest('hex');
      },
      preflightEligible: taskId => {
        const current = runtime();
        return current === undefined ? false : preflightOf(current, taskId);
      },
      // DEC-56: 활성 지휘 세션 1개만 리뷰 대상.
      activeHeadSessionId: () => (projectId === null ? null : activeHeadOf(projectId)?.sessionId ?? null),
      notifyReview: notice => {
        // 같은 보고서를 읽는 DEC-52 배달 결과를 받은 뒤 A-1 알림을 판단한다.
        const current = runtime();
        runEffect('chat.review', (current?.deliveries ?? Promise.resolve()).then(async () => {
          if (disposed || stopped || runtime() !== current) return;
          if (projectId !== null && reviewQueue.handledTask(projectId, notice.taskId)) return;
          const target = chat.modelContext(notice.sessionId);
          if (target === null) {
            sessions.notifyReview(notice);
            return;
          }
          const adapter = adapters.get(target.cli);
          if (!adapter || target.state !== 'IDLE_PROMPT') return;
          const text = adapter.formatTrigger('review', notice.taskId);
          await chat.sendInternal(notice.sessionId, [{ type: 'text', text }], 'chain');
        }));
        return true;
      },
      audit: record => writeAudit({ kind: 'chain', ...record }),
      ...(policy === undefined ? {} : { policy }),
    });
  }

  const controlHub = createHubProjection({ push: () => undefined });
  let policyControl: ReturnType<typeof makeChain>;
  try {
    policyControl = makeChain(controlHub, null, savedPolicy);
  } catch {
    policyControl = makeChain(controlHub, null, undefined);
  }

  let policyWrites = Promise.resolve();
  function updateChainPolicy(request: Parameters<typeof policyControl.policyUpdate>[0]) {
    const before = policyControl.policyGet().policyJson;
    const result = policyControl.policyUpdate(request);
    if (result.ok && result.policyJson !== before) {
      for (const runtime of runtimes.values()) runtime.chain.policyUpdate(request);
      forgetGates();
      scheduleBackgroundStatus();
      const write = policyWrites.then(() => writeFile(policyPath, result.policyJson + '\n', { encoding: 'utf8', mode: 0o600 }));
      policyWrites = write.catch(() => undefined);
      runEffect('chain.policy', write);
    }
    return result;
  }

  /**
   * TASK-185(DEC-264): 내장 데스크톱 MCP가 읽는 E-STOP 표식 파일을 앱의 긴급 정지 상태와 맞춘다.
   * 켜는 쪽(정지)은 표식 파일을 만들고, 끄는 쪽은 지운다 — 표식이 있거나 폴더가 없으면 MCP가 모든 화면·마우스·키보드 작업을 거부한다(fail-closed).
   */
  function syncComputerUseEstop(active: boolean): void {
    // 앱을 닫는 중에는 정지 표식을 지우지 않는다(종료 중 해제 요청이 늦게 와도 정지가 풀리지 않게).
    if (!active && disposed) return;
    const write = async (): Promise<void> => {
      await mkdir(computerUseDir, { recursive: true, mode: 0o700 });
      await setComputerUseEstopFile(estopFilePath, active);
    };
    estopWrites = estopWrites
      // 정지(켬) 쓰기는 한 번 더 시도한다 — 일시적 잠금(백신·동기화)으로 표식이 안 남아 MCP가 계속 동작하는 일을 줄인다. 그래도 실패하면 오류 기록을 남긴다.
      .then(() => active ? write().catch(() => new Promise<void>(resolve => { setTimeout(resolve, 150).unref(); }).then(write)) : write())
      .catch(error => recordError('computer-use.estop', error, { active }));
    runEffect('computer-use.estop', estopWrites);
  }

  /** E-STOP: 진행 중인 모든 턴을 중단한다. 한 세션의 실패가 다른 세션 중단을 막지 않는다. */
  function interruptBusyTurns(): void {
    for (const projectId of new Set(chat.activitySessions().map(session => session.projectId))) {
      for (const session of chat.chainSessions(projectId)) {
        if (session.state !== 'BUSY') continue;
        runEffect('estop.interrupt', chat.interrupt(session.id).catch(error => recordError('estop.interrupt', error, { projectId })));
      }
    }
  }

  function stopChains(next: boolean): void {
    stopped = next;
    if (next) deepSeekTurnMonitor.stop();
    syncComputerUseEstop(next);
    if (next) cuGuard.onEstopActivated();
    if (next) localPeerAgent.abortAll();
    if (next) installer.cancelInstall();
    if (next) interruptBusyTurns();
    if (next) remoteSetupAbort.abort();
    else if (remoteSetupAbort.signal.aborted) remoteSetupAbort = new AbortController();
    if (next) runEffect('android.scrcpy.stop', stopAndroidMirrors());
    if (next) chat.invalidateApprovalReviews('stopped');
    policyControl.estop(next);
    for (const runtime of runtimes.values()) runtime.chain.estop(next);
    if (next) {
      activeHeadSpeaker.clear();
      forgetGates();
      setupSessionHost?.abortAll();
      setupHelper.abort();
      void codeBlockRunner.abortAll();
    } else {
      dispatchQueue.resume();
      chat.retryRestartChecks();
      runEffect('away.notice', awayNotice.flush());
      for (const projectId of pendingHeadReviews.keys()) runEffect('head.review-drain', drainHeadReviews(projectId));
    }
    options.push('chain:estop-state', { active: next });
    scheduleBackgroundStatus();
  }

  async function closeRuntime(projectId: string): Promise<void> {
    deepSeekTurnMonitor.closeProject(projectId);
    for (const switchId of pendingSwitches.get(projectId)?.keys() ?? []) {
    }
    pendingSwitches.delete(projectId);
    dispatchRunner.forgetProject(projectId);
    chat.removeRestartCheck(projectId);
    const runtime = runtimes.get(projectId);
    if (runtime === undefined) return;
    runtimes.delete(projectId);
    pendingHeadReviews.delete(projectId);
    headReviewReceipts.delete(projectId);
    for (const key of preflightRetries.keys()) {
      if (key.startsWith(projectId + '\0')) cancelPreflightRetry(key);
    }
    if (runtime.startupTimer !== null) clearTimeout(runtime.startupTimer);
    runtime.hub.cancelPendingQueue();
    const snapshotTimer = headSnapshotTimers.get(projectId); // TASK-174: 닫는 프로젝트의 대기 중인 스냅샷 갱신·중복 판정 키 정리
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    headSnapshotTimers.delete(projectId);
    lastHeadSnapshotKeys.delete(projectId);
    loginHeldDispatches.delete(projectId);
    pendingHeadBlockers.delete(projectId);
    pendingRestructureHeadWakeup.delete(projectId);
    for (const key of preflightFailureNoticed) if (key.startsWith(projectId + '\0')) preflightFailureNoticed.delete(key);
    heldDispatches.delete(projectId); // TASK-178: 닫는 프로젝트의 보류 중인 자동 배정 정리
    startupSkips.delete(projectId);
    restartScanned.delete(projectId);
    reportReminder.clearProject(projectId);
    progressReportRelay.clearProject(projectId);
    blockerPingRelay.clearProject(projectId);
    rollingArchiveInflight.delete(projectId);
    for (const key of [...pendingReportPrechecks.keys()]) {
      if (key.startsWith(`${projectId}\0`)) pendingReportPrechecks.delete(key);
    }
    for (const [sid, entry] of [...activeBodyTasks]) {
      if (entry.projectId === projectId) activeBodyTasks.delete(sid);
    }
    failover.closeProject(projectId);
    for (const [sid, lock] of [...activeHeadSpeaker]) {
      if (lock.projectId === projectId) activeHeadSpeaker.delete(sid);
    }
    for (const sid of [...injectedPluginContextBySession.keys()]) {
      if (chat.sessionIdentity(sid)?.projectId === projectId) injectedPluginContextBySession.delete(sid);
    }
    runtime.chain.estop(true);
    forgetGates(projectId);
    if (active === runtime) {
      active = null;
      stopLocalBuildWatcher();
      options.getPreviewHost?.()?.close();
      options.onProjectChanged?.();
      safePush('queue:changed', { items: [] });
    }
    runtime.stopProposals();
    await runtime.watcher.close().catch(error => recordError('hub.close', error));
    await runtime.queue;
    await runtime.deliveries;
    scheduleBackgroundStatus();
  }

  function stopLocalBuildWatcher(): void {
    localBuildWatcher?.stop();
    localBuildWatcher = undefined;
  }

  /** 자가 개발 프로젝트의 새 설치 파일을 감시한다. 대상 판정은 감시자 내부 가드가 맡는다. */
  function startLocalBuildWatcher(workspaceRoot: string): void {
    stopLocalBuildWatcher();
    if (options.updater?.disabled === true || options.updater?.enableBackground !== true || disposed) return;
    localBuildWatcher = createLocalBuildWatcher({
      workspaceRoot,
      currentVersion: resolveAppVersion(),
      onBuildReady: async build => {
        if (!disposed) await updaterService.stageLocalBuildUpdate({ version: build.version, filePath: build.filePath });
      },
    });
    void localBuildWatcher.start().catch(() => undefined); // 감시 실패가 프로젝트 열기를 막지 않는다.
  }

  let activation: Promise<void> = Promise.resolve();

  function resolveAppVersion(): string {
    const hinted = options.updater?.currentVersion?.trim();
    if (hinted) return hinted;
    try {
      const version = app.getVersion();
      if (typeof version === 'string' && version.trim() !== '') return version.trim();
    } catch { /* vitest·미준비 Electron */ }
    for (const candidate of [
      path.resolve(__dirname, '../../../package.json'),
      path.resolve(__dirname, '../../../../package.json'),
      path.join(options.resourcesPath, 'app.asar', 'package.json'),
    ]) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
        if (parsed !== null && typeof parsed === 'object' && 'version' in parsed) {
          const version = (parsed as { version: unknown }).version;
          if (typeof version === 'string' && version.trim() !== '') return version.trim();
        }
      } catch { /* 다음 후보 */ }
    }
    return '0.0.0';
  }

  function readProductManualMarkdown(): string | null {
    const name = 'guide-product-manual.md';
    const candidates = [
      path.resolve(__dirname, '../../renderer/content', name),
      path.resolve(__dirname, '../../../renderer/content', name),
      path.resolve(__dirname, '../../../../src/renderer/content', name),
      path.join(options.resourcesPath, 'app.asar', 'dist', 'src', 'renderer', 'content', name),
      path.join(options.resourcesPath, 'app.asar', 'src', 'renderer', 'content', name),
    ];
    for (const candidate of candidates) {
      try {
        const text = readFileSync(candidate, 'utf8');
        if (text.trim() !== '') return text;
      } catch { /* 개발·asar 후보 실패는 patchNotes: null */ }
    }
    return null;
  }

  function takeVersionUpgradeHandover(): string | null {
    const currentVersion = resolveAppVersion();
    const checked = checkAppVersionUpgrade({
      stateFilePath: versionBriefStateFile,
      currentVersion,
      hasExistingProjects: existingProjectsAtBoot,
    });
    if (!checked.upgraded) {
      if (checked.previousVersion === null) markVersionBriefed(versionBriefStateFile, currentVersion);
      return null;
    }
    const manual = readProductManualMarkdown();
    const patchNotes = manual === null ? null : extractVersionPatchNotes(manual, currentVersion);
    const text = formatVersionUpgradeHandover({
      previousVersion: checked.previousVersion,
      currentVersion,
      patchNotes,
    });
    markVersionBriefed(versionBriefStateFile, currentVersion);
    return text;
  }

  async function checkStartup(runtime: ActiveProjectRuntime): Promise<void> {
    const projectId = runtime.project.id;
    if (disposed || restartScanned.has(projectId)) return;
    const snapshot = runtime.watcher.snapshot();
    const [registered, storedQueue] = await Promise.all([projects.find(projectId), dispatchStorage.load().catch(() => [])]);
    if (disposed || runtimes.get(projectId) !== runtime) return;
    const input = await collectRestartScan({
      root: runtime.project.dirPath, userDataDir: options.userDataDir, projectId, startedAt: restartState.startedAt, now: Date.now(),
      roles: runtime.project.roles.map((spec, index) => {
        const role = `role-${index}`;
        const taskOwner = spec.rank === 'Body' ? (spec.cli === 'agy' ? 'gemini' : spec.cli) : undefined;
        return { role, storageKey: registered?.roleKeys?.[index] ?? role, resumed: runtime.restartBindings.get(role), taskOwner };
      }),
      // TASK-244: 아카이브로 옮겨진 닫힌 작업도 닫힌 것으로 보게 상태표를 합친다(스캔·재개 대상 병합이 같은 값을 쓴다).
      statusRows: restartStatusRows(snapshot), warnings: [...runtime.restartWarnings.values()],
      issued: snapshot.tasks.map(task => task.event),
      queued: storedQueue.filter(item => item.projectId === projectId).map(item => ({ taskId: item.taskId,
        role: item.roleKey, queuedAt: item.queuedAt, state: chat.dispatchRoleState(projectId, item.roleKey).state })),
    });
    if (disposed || runtimes.get(projectId) !== runtime || restartScanned.has(projectId)) return;
    restartScanned.add(projectId);
    runtime.restartWarnings.clear();
    runtime.restartBindings.clear();
    const items = scanRestart(input);
    writeAudit({ kind: 'restart', at: nowIso(), action: 'restart-scan', itemCount: items.length,
      ...Object.fromEntries(RESTART_ITEM_TYPES.map(type => [type, items.filter(item => item.type === type).length])) });
    const sidecar = parseResumeSidecar(await readFile(path.join(runtime.project.dirPath, ...DEFAULT_RESUME_SIDECAR_PATH.split('/')), 'utf8').catch(() =>
      readFile(path.join(options.userDataDir, 'shutdown', 'RESTART_RESUME.json'), 'utf8').catch(() => null)));
    const targets = mergeResumeTargets({ sidecar, scan: items, tasks: input.tasks, statusRows: input.statusRows, reports: input.reports });
    if (targets.length > 0) resumeAllow.set(projectId, new Map(targets.map(target => [target.taskId, target])));
    const restartReport = combineRestartHandover(formatResumeHandover(targets), formatRestartCheck(items));
    chat.queueRestartCheck(projectId, combineRestartHandover(takeVersionUpgradeHandover(), restartReport));
  }

  function activate(project: ProjectSummary): Promise<void> {
    const next = activation.then(async () => {
      if (disposed || removingProjects.has(project.id)) return;
      let runtime = runtimes.get(project.id);
      const newlyOpened = runtime === undefined;
      if (runtime === undefined) {
        const cursor = await openHubReplayCursor(hubReplayStorage(options.userDataDir, project.id), Date.now(), error => recordError('hub.cursor', error));
        if (disposed || removingProjects.has(project.id)) return;
        const hub = createHubProjection({ push: (channel, payload) => {
          if (active?.project.id === project.id) options.push(channel, payload);
        }, bufferInitialIssued: true, queueCoalesceMs: 50, shouldPublishQueue: () => !disposed && active === runtime });
        const processHubEvent = async (current: ActiveProjectRuntime, event: HubEvent): Promise<void> => {
          if (runtimes.get(project.id) !== current) return;
          if (current.startupTimer !== null && !restartScanned.has(project.id) && event.type === 'hub.warning') {
            current.restartWarnings.set(`${event.code}:${event.path}`, { code: event.code, path: event.path });
          }
          if (event.type === 'task.issued') current.rejectionLogged.delete(event.taskId);
          else if (event.type === 'hub.warning') {
            noteTaskRejection(current, event);
            noteDroppedStatusRows(current, event);
          }
          await noteHubActivity(current, event);
          await current.chain.observe(event);
          scheduleHeadSnapshot(project.id); // TASK-174: 허브 상태 변경(STATUS·보고서·지시서) 뒤 스냅샷 갱신(디바운스)
          if ((event.type === 'report.state' || event.type === 'status.changed') && taskClosed(current, event.taskId)) {
            if (blockerPingRelay.resolveForTask(project.id, event.taskId)) {
              options.push('chat:blocker-ping-changed', { projectId: project.id, pings: blockerPingRelay.list(project.id) });
            }
          }
          if (event.type === 'status.changed' && (event.to === '취소됨' || event.to === '대체됨')) {
            for (const [sessionId, entry] of [...activeBodyTasks]) {
              if (entry.projectId !== project.id || entry.taskId !== event.taskId) continue;
              const live = chat.modelContext(sessionId);
              if (live?.state === 'BUSY') {
                deepSeekTurnMonitor.end(sessionId);
                void chat.interrupt(sessionId).catch(error => recordError('hub.cancel-interrupt', error));
                chat.appendNotice(sessionId, 'warning', '작업이 취소·대체되어 자동 중단되었습니다.');
              }
              activeBodyTasks.delete(sessionId);
            }
          }
        };
        const watcher = watchHub({
          root: project.dirPath,
          onEvent: event => queueMicrotask(() => {
            const current = runtimes.get(project.id);
            if (current?.watcher !== watcher) return;
            current.queue = current.queue.then(() => processHubEvent(current, event)).catch(error => recordError('hub.event', error));
          }),
          onStatusBatch: events => queueMicrotask(() => {
            const current = runtimes.get(project.id);
            if (current?.watcher !== watcher) return;
            current.queue = current.queue.then(async () => {
              for (const event of events) await processHubEvent(current, event);
            }).catch(error => recordError('hub.event', error));
          }),
        });
        const chain = makeChain(hub, project.id, JSON.parse(policyControl.policyGet().policyJson));
        chain.estop(stopped);
        const scanDeadline = performance.now() + 120_000;
        const finishInitialScan = () => {
          const current = runtimes.get(project.id);
          if (current?.watcher !== watcher) return;
          if (current.watcher.isInitialScanning?.() === true && performance.now() < scanDeadline) {
            current.startupTimer = setTimeout(finishInitialScan, 1_000);
            current.startupTimer.unref();
            return;
          }
          current.queue = current.queue.then(async () => {
            if (runtimes.get(project.id) !== current) return;
            current.startupTimer = null;
            current.hub.flushInitialIssued();
            await flushInitialScanSkips(current);
            // STATUS와 보고서 투영이 준비된 뒤 최신 파일을 처리한다.
            for (const delivery of [...current.startupDeliveries.values()].sort((a, b) => (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0))) {
              queueHubDelivery(current, delivery, 'replay');
            }
            current.startupDeliveries.clear();
            void checkStartup(current).catch(error => recordError('restart.scan', error));
          }).catch(error => recordError('hub.replay', error));
        };
        const startupTimer = setTimeout(finishInitialScan, INITIAL_SCAN_MS);
        startupTimer.unref();
        runtime = { project, hub, chain, watcher, queue: Promise.resolve(), deliveries: Promise.resolve(),
          stopProposals: () => undefined, cursor, startupDeliveries: new Map(), restartWarnings: new Map(), rejectionLogged: new Map(), restartBindings: new Map(), startupTimer };
        runtimes.set(project.id, runtime);
      }
      runtime.project = project;
      const previous = active;
      if (previous !== runtime) previous?.hub.cancelPendingQueue();
      previous?.stopProposals();
      active = runtime;
      runEffect('away.notice', awayNotice.flush());
      runEffect('head.review-drain', drainHeadReviews(project.id));
      if (previous !== runtime) {
        startLocalBuildWatcher(runtime.project.dirPath);
        options.getPreviewHost?.()?.close();
        options.onProjectChanged?.();
        options.push('queue:changed', { items: runtime.hub.queue() });
        for (const owner of gateOwners.values()) {
          if (owner.projectId === project.id) options.push('gate:opened', owner.payload);
        }
        for (const payload of pendingSwitches.get(project.id)?.values() ?? []) {
          options.push('model:switch-state', payload);
        }
      }
      runtime.stopProposals = roleProposals.watch(project.id, project.dirPath, proposals => {
        if (active === runtime) options.push('project:role-proposals', { projectId: project.id, proposals });
      });
      if (newlyOpened) await restoreDispatchProject(project.id, (await projects.find(project.id))?.roleKeys);
      scheduleBackgroundStatus();
      orgDiagnostics.request(project.id); // TASK-106: 프로젝트를 연 직후 1회(이후는 디바운스)
      runEffect('quota.probe', probeQuota());
    });
    activation = next.catch(() => undefined);
    return next;
  }

  // ── 설치 ──────────────────────────────────────────────────────────
  const host = createSetupHost({
    resolveExecutable,
    comSpec,
    systemRoot: path.dirname(path.dirname(system32Path(env, 'cmd.exe'))),
    homeDir: os.homedir(),
    exec: hostExec,
    spawnDetached,
    grokProfileDir,
  });
  const installer = createSetupInstaller({
    run: host.runInstall,
    runCancellable: host.runInstall,
    resolveInstaller: host.resolveInstaller,
    installAgy: host.installAgy,
    installAgyCancellable: host.installAgy,
    login: host.login,
    verify: async (id) => {
      await refreshResolver();
      const exe = await host.locate(id);
      if (exe === null) return null;
      const result = await host.runVersion(exe, ['--version']);
      return result.exitCode === 0 ? (VERSION.exec(result.stdout)?.[0] ?? null) : null;
    },
    onProgress: (event) => options.push('setup:progress', event),
    isStopped: () => stopped || disposed,
  });
  const helperWorkspaceDir = path.join(options.userDataDir, 'setup-helper-workspace');
  const setupHelperDriver = createProtocolDriverFactory({
    adapters, resolveExecutable, env, platform, killTree, comSpec, homeDir: os.homedir(), runVersion,
    resolveLiveEnv: () => {
      const live = mergeLiveUserApiEnv(env, { platform });
      // Gemini API 키는 구독용 도우미 드라이버에 넘기지 않는다.
      return Object.fromEntries(Object.entries(live).filter(([name]) =>
        !/^(?:GEMINI_API_KEY|GOOGLE_API_KEY|ANTHROPIC_BASE_URL|OPENAI_BASE_URL)$/i.test(name)));
    },
    deepseekProfileDir: path.join(options.userDataDir, 'deepseek-profile'),
    grokProfileDir,
  });

  async function diagnoseNow(checkLogin = false) {
    await Promise.all([refreshResolver(), warmUserApiEnvCache(platform)]);
    const liveEnv = mergeLiveUserApiEnv(env, { platform });
    return diagnoseSetup({
      locate: host.locate, run: host.runVersion, bundledGit, env: liveEnv,
      deepseekKeyDetected: () => resolveProvider({ env: liveEnv }) !== null,
      loginState: async (tool, executable) => {
        const cached = latestQuota?.[tool]?.loggedIn ?? null;
        if (!checkLogin && cached !== null) return cached;
        if (tool === 'agy') {
          const args = ['usage'];
          const launch = platform === 'win32' ? wrapForWindows(executable, args, comSpec) : { command: executable, args };
          const usage = await hostExec(launch.command, launch.args, { timeoutMs: 5_000 });
          return usage.exitCode === 0 ? parseAgyUsageOutput(usage.stdout, nowIso()).loggedIn : cached;
        }
        if (tool === 'copilot') {
          const snapshot = latestQuota?.copilot;
          if (snapshot?.loggedIn === true && snapshot.error === null) return true;
          const gh = resolveExecutable('gh.exe');
          return gh === null ? cached : probeGhCliAuth({ binaryPath: gh });
        }
        const args = tool === 'claude' ? ['auth', 'status'] : ['login', 'status'];
        const launch = platform === 'win32' ? wrapForWindows(executable, args, comSpec) : { command: executable, args };
        const auth = await hostExec(launch.command, launch.args, {
          timeoutMs: 5_000, env: filterDriverEnvForCli(tool, liveEnv, false),
        });
        if (auth.exitCode !== 0) return false;
        if (tool === 'codex') return /^Logged in using ChatGPT\s*$/i.test(auth.stdout.trim());
        const state = JSON.parse(auth.stdout);
        return state?.loggedIn === true && state.authMethod === 'claude.ai' && state.apiProvider === 'firstParty';
      },
      locateGrok: async () => resolveGrokExecutable(),
    });
  }

  const setupHelper = createSetupHelperService({
    diagnose: diagnoseNow,
    createDriver: setupHelperDriver,
    helperWorkspaceDir,
    isAvailable: () => !disposed && !stopped && !shutdownIsActive(),
    authenticatedGrok: async () => {
      const state = await probeIsolatedGrokQuota();
      return state.loggedIn === true;
    },
    createRedactor: () => {
      const live = mergeLiveUserApiEnv({ ...env }, { platform });
      return value => redactSetupApiKeys(redactSetupApiKeys(value, live), env);
    },
    onChunk: payload => {
      if (!disposed) {
        try { options.push('setup:helper-chunk', payload); } catch { /* 이벤트 내용은 로그에 남기지 않는다. */ }
      }
    },
  });

  const safeOrigin = (value: string): string | null => {
    try {
      return new URL(value).origin;
    } catch {
      return null;
    }
  };

  const previewRoots = (): string[] =>
    active === null ? [attachmentsDir(options.userDataDir)] : [active.project.dirPath, ...chat.previewRoots(active.project.id), attachmentsDir(options.userDataDir)];

  const pushTransfer = (payload: IpcEventMap['project:transfer-progress']) => options.push('project:transfer-progress', payload);

  async function closeProjectSessions(project: ProjectSummary) {
    if (transferRestore !== null) await transferRestore;
    removingProjects.add(project.id);
    deepSeekTurnMonitor.closeProject(project.id);
    await dispatchQueue.closeProject(project.id);
    await chat.closeProject(project.id);
    await closeRuntime(project.id);
  }

  function cleanupUnlistedProject(id: string) {
    setupSessionHost?.remove(id);
    pendingRosterNoticeByProject.delete(id);
    queuedChat.delete(id);
  }

  const projectActions = createProjectActions({
    projects,
    closeProjectSessions,
    deleteProjectSessions: id => store.deleteProjectSessions(id),
    trashItem: options.trashItem,
    validateProjectDir: async project => await rejectSensitiveDir(project.dirPath) === null,
    onError: recordError,
  });

  async function publicProject(project: ProjectSummary, roleKeys?: readonly string[]): Promise<ProjectSummary> {
    const stored = (await store.listByProject(project.id)).filter(session => session.providerSessionId !== null);
    const resumed = new Set(stored.map(session => session.roleKey));
    const savedSessionKeys = project.roles.flatMap((_, index) => {
      const publicKey = `role-${index}`;
      return resumed.has(roleKeys?.[index] ?? publicKey) ? [publicKey] : [];
    });
    return { ...project, savedSessionKeys };
  }

  async function refreshRoleSummary(project: ProjectSummary | null): Promise<ProjectSummary | null> {
    if (project === null) return null;
    const registered = await projects.find(project.id);
    const summary = await publicProject(project, registered?.roleKeys);
    const runtime = runtimes.get(project.id);
    if (runtime !== undefined) {
      runtime.project = summary;
      runEffect('dispatch.roles', restoreDispatchProject(project.id, registered?.roleKeys));
    }
    return summary;
  }

  // A delete holds the registry lock while closing sessions. Serialize it with role edits
  // before either operation can take the registry lock or the project's chat queue.
  const projectEdits = new Map<string, Promise<void>>();
  function serializeProjectEdit<T>(id: string, edit: () => Promise<T>): Promise<T> {
    const result = (projectEdits.get(id) ?? Promise.resolve()).then(edit);
    const tail = result.then(() => undefined, () => undefined);
    projectEdits.set(id, tail);
    void tail.then(() => {
      if (projectEdits.get(id) === tail) projectEdits.delete(id);
    });
    return result;
  }

  // ── TASK-535(DEC-590): 역할이 바뀌면 허브 문서를 맞추고, 다음 Head 전송에 한 번만 붙일 공지를 남긴다. ──
  type RoleSyncSource = 'setup' | 'settings' | 'proposal';
  /** `known`은 Head가 마지막으로 안 편성이다. 연속 수정해도 이 기준은 유지하고 최신 편성만 바꿔 공지를 한 건으로 합친다(글은 전송할 때 만든다). */
  interface PendingRosterNotice {
    readonly known: readonly ProjectRoleSpec[];
    readonly roles: readonly ProjectRoleSpec[];
    readonly source: RoleSyncSource;
  }
  const pendingRosterNoticeByProject = new Map<string, PendingRosterNotice>();

  function describeRoleChanges(before: readonly ProjectRoleSpec[], after: readonly ProjectRoleSpec[]): string[] {
    const same = (a: ProjectRoleSpec, b: ProjectRoleSpec) => a.rank === b.rank
      && (a.rank === 'Head' || a.dept.trim().toLowerCase() === b.dept.trim().toLowerCase());
    const prior = after.map(role => before.find(item => same(item, role)));
    // 이름이 바뀐 부서: 같은 자리의 Body가 양쪽 모두 짝이 없으면 같은 부서로 본다.
    after.forEach((role, index) => {
      const candidate = before[index];
      if (prior[index] === undefined && candidate?.rank === role.rank && !prior.includes(candidate)) prior[index] = candidate;
    });
    const fields = [['dept', '부서명'], ['cli', 'AI'], ['model', '모델'], ['effort', '추론'], ['scope', '담당 범위'], ['group', '팀 그룹']] as const;
    return [
      ...after.flatMap((role, index) => {
        const old = prior[index];
        if (old === undefined) return [`신설 · ${role.dept}`];
        const changes = fields.flatMap(([key, label]) => (old[key] ?? '') === (role[key] ?? '') ? [] : [`${label} ${old[key] || '(없음)'} → ${role[key] || '(없음)'}`]);
        return changes.length > 0 ? [`변경 · ${old.dept}: ${changes.join(', ')}`] : [];
      }),
      ...before.filter(role => !prior.includes(role)).map(role => `폐지 · ${role.dept}`),
    ];
  }

  /** 알릴 차이가 없으면(되돌린 경우) null. Set-UP 직후에는 편성이 그대로여도 최종 편성을 알린다. */
  function rosterNoticeText(projectId: string, { known, roles, source }: PendingRosterNotice): string | null {
    const changed = describeRoleChanges(known, roles);
    if (changed.length === 0 && source !== 'setup') return null;
    // 역할 글에 경계 문구가 있어도 블록이 일찍 닫히지 않게 여는 괄호를 JSON 이스케이프로 바꾼다.
    const json = JSON.stringify({ projectId, source, changed, roles }).replaceAll('[역할 변경 동기화', '\\u005b역할 변경 동기화');
    return `[역할 변경 동기화 시작]\n${json}\n[역할 변경 동기화 끝]`;
  }

  /** Head가 이 공지를 받았다. 전송 중에 역할이 또 바뀌었으면, 방금 받은 편성을 기준으로 다음 공지를 남긴다. */
  function consumeRosterNotice(projectId: string, delivered: PendingRosterNotice): void {
    const latest = pendingRosterNoticeByProject.get(projectId);
    if (latest === delivered) pendingRosterNoticeByProject.delete(projectId);
    else if (latest !== undefined) pendingRosterNoticeByProject.set(projectId, { ...latest, known: delivered.roles });
  }

  async function syncRoleChange(project: ProjectSummary, before: readonly ProjectRoleSpec[], source: RoleSyncSource): Promise<void> {
    pendingRosterNoticeByProject.set(project.id, { known: pendingRosterNoticeByProject.get(project.id)?.known ?? before, roles: project.roles, source });
    // 문서 쓰기가 실패해도 이미 저장된 역할은 되돌리지 않는다.
    await syncProjectRosterDocuments(project).catch(error => recordError('project.roster-sync', error, { projectId: project.id }));
  }

  /** 저장된 역할 편성이 바뀌었음을 모든 화면에 알린다(화면은 `completed`를 받으면 역할 목록을 다시 읽는다). 개편이 아니므로 Head는 깨우지 않는다. */
  function notifyRolesChanged(projectId: string, proposalId: string | null): void {
    safePush('project:restructure-state', {
      projectId, phase: 'completed', proposalId, summary: '역할 편성을 변경했습니다.', frozen: false, updatedAt: nowIso(), error: null,
    });
    // 예약된 개편이 있으면 그 상태 표시가 덮이지 않게 다시 보낸다.
    const current = restructure.getState(projectId);
    if (current.phase === 'scheduled') safePush('project:restructure-state', current);
  }

  const changeRoles: InvokeHandlers['project:roles-update'] = request =>
    serializeProjectEdit(request.projectId, async () => {
      if (restructure.isFrozen(request.projectId)) {
        return { ok: false, project: null, error: '조직 개편이 진행 중입니다. 개편이 끝난 뒤 다시 시도해 주세요.' };
      }
      return chat.reconfigureRoles(request.projectId, async settle => {
        let before: readonly ProjectRoleSpec[] = [];
        const result = await projects.updateRoles(request.projectId, request.roles, (prior, next) => {
          before = prior.roles;
          return settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`));
        });
        if (result.ok && result.project !== null) {
          await syncRoleChange(result.project, before, 'settings');
          notifyRolesChanged(result.project.id, null);
        }
        return { ...result, project: await refreshRoleSummary(result.project) };
      });
    });

  const decideRole: InvokeHandlers['project:role-proposal-decide'] = request =>
    serializeProjectEdit(request.projectId, () => chat.reconfigureRoles(request.projectId, async settle => {
      // TASK-185(감사 HIGH-1): 제안 수락 경로로 개편 제안을 받을 때도 제안 당시 구성(`beforeRoles`)과 지금 구성이 다르면 덮어쓰지 않는다(편집 잠금 안에서 확인).
      if (request.decision === 'accept') {
        const current = await projects.find(request.projectId);
        if (current !== null) {
          const pending = await readRoleProposals(current.dirPath);
          const target = pending.find(item => item.proposalId === request.proposalId && item.status === 'pending');
          if (target !== undefined && isRestructureProposal(target) && rolesDrifted(target.beforeRoles, current.roles)) {
            return { ok: false, project: await refreshRoleSummary(current), proposals: pending, error: RESTRUCTURE_DRIFT_MESSAGE };
          }
        }
      }
      let before: readonly ProjectRoleSpec[] = [];
      const result = await roleProposals.decide(request, (prior, next) => {
        before = prior.roles;
        return settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`));
      });
      if (request.decision === 'accept' && result.ok && result.project !== null) {
        await syncRoleChange(result.project, before, 'proposal');
        notifyRolesChanged(result.project.id, request.proposalId);
      }
      if (request.decision === 'reject') {
        await overloadDetector.recordRejection(request.projectId).catch(error => {
          recordError('org.overload.reject', error, { projectId: request.projectId });
        });
      }
      if (result.ok && active?.project.id === request.projectId) {
        options.push('project:role-proposals', { projectId: request.projectId, proposals: result.proposals });
      }
      return { ...result, project: await refreshRoleSummary(result.project) };
    }));

  // ── TASK-178(DEC-107 · DEC-260): 조직 개편 엔진. 진입점은 `project:restructure-apply`(사용자 클릭) 하나뿐이다. ──
  async function applyRestructureMcpBindings(
    projectId: string,
    stored: { readonly roles: readonly ProjectRoleSpec[] },
    nextKeys: readonly string[],
    priorKeys: readonly string[],
    mcpPlan: { readonly serverIds: readonly string[]; readonly proposalDept?: string },
  ): Promise<{ readonly summary: string | null; readonly warnings: readonly string[] }> {
    const warnings: string[] = [];
    const enabled: string[] = [];
    for (const serverId of mcpPlan.serverIds) {
      try {
        const result = await mcpToolboxStore.setServerEnabled(serverId, true);
        mcpToolboxState = result.state;
        if (!result.ok) warnings.push(`MCP ${serverId}: ${result.error}`);
        else enabled.push(serverId);
      } catch (error) {
        warnings.push(`MCP ${serverId}: 활성화 실패`);
        recordError('restructure.mcp-enable', error, { projectId, serverId });
      }
    }
    const addedBodyKeys = nextKeys.filter((key, index) => !priorKeys.includes(key) && stored.roles[index]?.rank === 'Body');
    const bindKeys = addedBodyKeys.length > 0
      ? addedBodyKeys
      : nextKeys.filter((key, index) => stored.roles[index]?.rank === 'Body' && stored.roles[index]?.dept === mcpPlan.proposalDept);
    for (const roleKey of bindKeys) {
      const existing = mcpToolboxState.roleBindings[projectId]?.[roleKey] ?? [];
      const merged = [...new Set([...existing, ...enabled])];
      try {
        const result = await mcpToolboxStore.setRoleBindings(projectId, roleKey, merged);
        mcpToolboxState = result.state;
        if (!result.ok) warnings.push(`MCP 연결(${roleKey}): ${result.error}`);
      } catch (error) {
        warnings.push(`MCP 연결(${roleKey}): 실패`);
        recordError('restructure.mcp-bind', error, { projectId, roleKey });
      }
    }
    writeAudit({ kind: 'project', at: nowIso(), action: 'restructure-mcp', projectId, ok: warnings.length === 0 });
    return { summary: enabled.length > 0 ? `연결 MCP: ${enabled.join(', ')}` : null, warnings };
  }

  async function finishRestructure(
    projectId: string,
    priorRoles: readonly ProjectRoleSpec[],
    priorKeys: readonly string[],
    mcpPlan?: { readonly serverIds: readonly string[]; readonly proposalDept?: string },
  ): Promise<void> {
    const stored = await projects.find(projectId);
    if (stored === null) return;
    const runtime = runtimes.get(projectId);
    const nextKeys = stored.roleKeys ?? stored.roles.map((_, index) => `role-${index}`);
    const removed = priorKeys.flatMap((key, index) => nextKeys.includes(key) ? [] : [{
      roleKey: key,
      dept: priorRoles[index]?.dept ?? key,
      cli: priorRoles[index]?.cli ?? 'claude',
      model: priorRoles[index]?.model ?? '',
    }]);
    const liveKeys = liveDisplayRoleKeys(stored.roles.length);
    const live = new Set(liveKeys);
    for (const ping of blockerPingRelay.list(projectId)) {
      if (!ping.resolved && !live.has(ping.roleKey)) blockerPingRelay.resolveForRole(projectId, ping.roleKey);
    }
    if (removed.length > 0) options.push('chat:blocker-ping-changed', { projectId, pings: blockerPingRelay.list(projectId) });

    let archives: string[] = [];
    const warnings: string[] = [];
    try {
      await ensureBodyHubFolders(stored.dirPath, stored.roles);
    } catch (error) {
      warnings.push(`허브 폴더: ${error instanceof Error ? error.message : '생성 실패'}`);
      recordError('restructure.hub-folders', error, { projectId });
    }
    try {
      const archived = await archiveRetiredSessions({
        workspaceRoot: stored.dirPath,
        userDataDir: options.userDataDir,
        projectId,
        slots: removed,
        restructureId: `restructure-${projectId.slice(0, 8)}`,
      });
      archives = [...archived.files];
      warnings.push(...archived.warnings);
    } catch (error) {
      warnings.push(`아카이브: ${error instanceof Error ? error.message : '실패'}`);
      recordError('restructure.archive', error, { projectId });
    }
    try { await restoreDispatchProject(projectId, nextKeys); }
    catch (error) { warnings.push('배정 대기열 복원 실패'); recordError('restructure.dispatch-restore', error, { projectId }); }

    const hubFolders = Object.fromEntries(await Promise.all(BODY_HUB_FOLDERS.map(async folder => [folder, await hubFolderPresence(stored.dirPath, folder)])));
    let rosterRoleCount: number | null = null;
    try {
      rosterRoleCount = countRosterRoleRows(await readFile(path.join(stored.dirPath, '_ai_hub', '00_plan', 'ROSTER.md'), 'utf8'));
    } catch { rosterRoleCount = null; }
    let ghostDispatchCount = 0;
    let dispatchRestored = true;
    try {
      ghostDispatchCount = countGhostDispatchItems(await readDispatchQueueFile(options.userDataDir), projectId, liveKeys);
    } catch {
      dispatchRestored = false;
    }
    const leftoverBlockerPings = blockerPingRelay.list(projectId).filter(ping => !ping.resolved && !live.has(ping.roleKey)).length;
    const runtimeRoles = runtime?.project.roles ?? stored.roles;
    const mentionTargetsMatch = runtimeRoles.length === stored.roles.length
      && runtimeRoles.every((role, index) => role.dept.trim().toLowerCase() === stored.roles[index]?.dept.trim().toLowerCase());
    const compat = verifyPostRestructureCompatibility({
      runtimeRoles,
      storedRoles: stored.roles,
      storedRoleKeys: nextKeys,
      hubFolders,
      watcherActive: runtime !== undefined,
      dispatchRestored,
      ghostDispatchCount,
      rosterRoleCount,
      mentionTargetsMatch,
      leftoverBlockerPings,
      leftoverReminders: 0,
    });
    writeAudit({ kind: 'project', at: nowIso(), action: 'restructure-compat', projectId, ok: compat.ok });
    let mcpSummary: string | null = null;
    if (mcpPlan !== undefined && mcpPlan.serverIds.length > 0) {
      try {
        const mcp = await applyRestructureMcpBindings(projectId, stored, nextKeys, priorKeys, mcpPlan);
        mcpSummary = mcp.summary;
        warnings.push(...mcp.warnings);
      } catch (error) {
        warnings.push('MCP 자동 연결 실패');
        recordError('restructure.mcp', error, { projectId });
      }
    }
    const noticeBase = formatRestructureNotice({
      ok: compat.ok,
      checks: compat.checks,
      diff: diffRestructureRoles(priorRoles, stored.roles),
      archives,
      warnings,
    });
    const notice = mcpSummary === null ? noticeBase : `${noticeBase}\n${mcpSummary}`;
    const head = activeHeadOf(projectId);
    if (head?.sessionId) chat.appendNotice(head.sessionId, compat.ok && warnings.length === 0 ? 'info' : 'warning', notice);
    else {
      const headIndex = stored.roles.findIndex(role => role.rank === 'Head');
      const storageKey = headIndex >= 0 ? nextKeys[headIndex] : undefined;
      const headRole = headIndex >= 0 ? stored.roles[headIndex] : undefined;
      if (storageKey !== undefined && headRole !== undefined) {
        try {
          if (await store.getSession(projectId, storageKey) === null) await store.upsertSession({ projectId, roleKey: storageKey, cli: headRole.cli });
          await store.appendItem(projectId, storageKey, { kind: 'notice', id: randomUUID(), at: nowIso(), level: 'info', text: notice });
        } catch (error) { recordError('restructure.head-notice', error, { projectId }); }
      }
    }
  }

  // ── TASK-735(DEC-687): 개편이 끝나면 Head를 자동 턴('chain')으로 한 번 깨운다. 개편 실행은 부르지 않는다(C-02 보안 규칙 2). ──
  const RESTRUCTURE_WAKEUP_TEXT = '조직개편이 완료되었습니다. 새 역할 편성을 확인하고 보류 중인 다음 작업을 이어서 진행해 주세요.';
  /** Head가 유휴가 되면 깨울 프로젝트. */
  const pendingRestructureHeadWakeup = new Set<string>();
  /** 프로젝트별로 마지막에 처리한 개편 완료(제안·완료 시각). 같은 완료를 다시 받아도 두 번 깨우지 않는다. */
  const handledRestructureCompletion = new Map<string, string>();
  const RESTRUCTURE_WAKEUP_RETRY_MS = 2_000;

  function queueRestructureHeadWakeup(state: IpcEventMap['project:restructure-state']): void {
    if (state.phase !== 'completed') return;
    const key = `${state.proposalId ?? ''}\0${state.updatedAt}`;
    if (handledRestructureCompletion.get(state.projectId) === key) return;
    handledRestructureCompletion.set(state.projectId, key);
    pendingRestructureHeadWakeup.add(state.projectId);
  }

  async function flushRestructureHeadWakeup(projectId: string): Promise<void> {
    if (!pendingRestructureHeadWakeup.has(projectId) || restructure.isFrozen(projectId)) return;
    const head = activeHeadOf(projectId);
    // 정지·종료 중이거나 살아 있는 Head가 없으면 깨우지 않는다. 편성 공지는 남아 다음 사용자 전송에 붙는다.
    if (stopped || disposed || shutdownIsActive() || head?.sessionId == null) {
      pendingRestructureHeadWakeup.delete(projectId);
      return;
    }
    if (head.state !== 'IDLE_PROMPT') return; // 유휴 전환(`onChatState`)에서 다시 온다.
    // 유휴인데 못 보내는 동안(사용자 전송 준비·자동 압축)에는 유휴 전환이 다시 오지 않을 수 있어 잠시 뒤 직접 재시도한다.
    const retryLater = (): void => {
      setTimeout(() => runEffect('restructure.head-wakeup', flushRestructureHeadWakeup(projectId)), RESTRUCTURE_WAKEUP_RETRY_MS).unref();
    };
    // 준비 중인 사용자 전송은 같은 편성 공지를 이미 담았을 수 있다. 겹치지 않게 그 뒤에 보낸다.
    if (activeHeadSpeaker.get(head.sessionId)?.inFlight === true) return retryLater();
    pendingRestructureHeadWakeup.delete(projectId);
    const rosterNotice = pendingRosterNoticeByProject.get(projectId);
    const noticeText = rosterNotice === undefined ? null : rosterNoticeText(projectId, rosterNotice);
    const text = noticeText === null ? RESTRUCTURE_WAKEUP_TEXT : `${RESTRUCTURE_WAKEUP_TEXT}\n\n${noticeText}`;
    const result = await chat.sendInternal(head.sessionId, [{ type: 'text', text }], 'chain');
    if (!result.accepted) {
      if (!runtimes.has(projectId)) return;
      pendingRestructureHeadWakeup.add(projectId);
      retryLater();
    } else if (rosterNotice !== undefined) consumeRosterNotice(projectId, rosterNotice);
  }

  const restructureMcpSnapshots = new Map<string, { readonly serverIds: readonly string[]; readonly proposalDept?: string }>();
  const restructure = createRestructureService({
    userDataDir: options.userDataDir,
    findProject: id => projects.find(id),
    readProposals: root => readRoleProposals(root),
    hasBusySession: id => chat.activitySessions().some(session => session.projectId === id && session.state === 'BUSY'),
    execute: (job, before) => serializeProjectEdit(job.projectId, () => chat.reconfigureRoles(job.projectId, async settle => {
      const afterSave = (_prior: unknown, next: { readonly roleKeys?: readonly string[]; readonly roles: readonly unknown[] }) =>
        settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`));
      // 편집 잠금 안에서 현재 역할을 다시 읽는다: 엔진이 스냅샷을 남긴 뒤 사용자가 역할을 직접 바꿨다면 바뀐 구성도 따로 기록해 변경 직전 상태를 잃지 않는다.
      const current = await projects.find(job.projectId);
      // TASK-185(감사 HIGH-1): 엔진 검사 뒤 이 잠금을 잡기까지의 사이에 구성이 바뀌었어도 제안 당시 구성과 다르면 덮어쓰지 않는다.
      if (current !== null && rolesDrifted(job.beforeRoles, current.roles)) return { ok: false, project: current, error: RESTRUCTURE_DRIFT_MESSAGE };
      if (current !== null && JSON.stringify(current.roles) !== JSON.stringify(before)) {
        try { await restructure.recordSnapshot(job.projectId, current.roles, job.proposalId ?? null); }
        catch (error) {
          recordError('restructure.snapshot', error, { projectId: job.projectId });
          return { ok: false, project: current, error: '현재 역할 구성을 기록하지 못해 개편을 중단했습니다. 역할은 바뀌지 않았습니다.' };
        }
      }
      const priorRoles = current?.roles ?? before;
      const priorKeys = current?.roleKeys ?? priorRoles.map((_, index) => `role-${index}`);
      let mcpPlan: { readonly serverIds: readonly string[]; readonly proposalDept?: string } | undefined;
      if (job.proposalId !== undefined && current !== null) {
        const snapshot = restructureMcpSnapshots.get(job.proposalId);
        if (snapshot !== undefined) {
          mcpPlan = snapshot;
          restructureMcpSnapshots.delete(job.proposalId);
        } else {
          const pending = await readRoleProposals(current.dirPath);
          const target = pending.find(item => item.proposalId === job.proposalId);
          if (target?.mcpServerIds !== undefined && target.mcpServerIds.length > 0) {
            mcpPlan = { serverIds: target.mcpServerIds, ...(target.role.dept === undefined ? {} : { proposalDept: target.role.dept }) };
          }
        }
      }
      if (job.proposalId !== undefined) {
        // 개편 제안이 있으면 제안 수락 경로로 적용한다(제안 상태 `accepted`·피드백 기록을 같은 저장에 묶는다). 스냅샷은 엔진이 이미 남겼다.
        const result = await roleProposals.decide({ projectId: job.projectId, proposalId: job.proposalId, decision: 'accept', irreversibleAck: true,
          ...(job.feedback === undefined ? {} : { feedback: job.feedback }) }, afterSave, { rolesOverride: job.roles, snapshotDone: true });
        if (result.ok && active?.project.id === job.projectId) options.push('project:role-proposals', { projectId: job.projectId, proposals: result.proposals });
        const project = await refreshRoleSummary(result.project);
        if (result.ok && project !== null) await syncRoleChange(project, priorRoles, 'proposal');
        if (result.ok) await finishRestructure(job.projectId, priorRoles, priorKeys, mcpPlan).catch(error => recordError('restructure.finish', error, { projectId: job.projectId }));
        return { ok: result.ok, project, error: result.error };
      }
      const result = await projects.updateRoles(job.projectId, job.roles, afterSave);
      const project = await refreshRoleSummary(result.project);
      if (result.ok && project !== null) await syncRoleChange(project, priorRoles, 'settings');
      if (result.ok) await finishRestructure(job.projectId, priorRoles, priorKeys).catch(error => recordError('restructure.finish', error, { projectId: job.projectId }));
      return { ok: result.ok, project, error: result.error };
    })),
    push: state => {
      safePush('project:restructure-state', state);
      queueRestructureHeadWakeup(state);
    },
    onThaw: projectId => {
      runEffect('restructure.head-wakeup', flushRestructureHeadWakeup(projectId));
      // 동결이 풀리면 보류했던 자동 배정을 runtime.deliveries 체인으로 직렬 재투입한다(CRASH-B24).
      const held = heldDispatches.get(projectId) ?? [];
      heldDispatches.delete(projectId);
      const runtime = runtimes.get(projectId);
      if (runtime === undefined) return;
      for (const event of held) {
        writeDispatchSkipped(projectId, event.taskId, 'frozen-resumed');
        runtime.deliveries = runtime.deliveries
          .then(() => autoDispatchTask(runtime, event))
          .catch(error => recordError('restructure.resume-dispatch', error));
      }
    },
    onError: (scope, error, meta) => recordError(scope, error, meta),
  });

  const setupHost = createSetupSessionHost({
    findProject: trustedProject,
    globalPlans: async () => resolveGlobalPlansFromQuota(latestPlanQuota, (await settings.read()).settings),
    diagnose: () => diagnoseNow().catch(() => undefined),
    pushChanged: state => { if (!disposed) options.push('setup-session:changed', state); },
    isStopped: () => stopped || disposed,
    onError: error => recordError('setup-session.snapshot', error),
    bindRoles: async (projectId, roles) => {
      if (restructure.isFrozen(projectId)) {
        return { ok: false, project: null, error: '조직 개편이 진행 중입니다. 개편이 끝난 뒤 다시 시도해 주세요.' };
      }
      return serializeProjectEdit(projectId, () => chat.reconfigureRoles(projectId, async settle => {
        let before: readonly ProjectRoleSpec[] = [];
        const result = await projects.updateRoles(projectId, roles, (prior, next) => {
          before = prior.roles;
          return settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`));
        });
        if (result.ok && result.project !== null) await syncRoleChange(result.project, before, 'setup');
        return { ok: result.ok, project: await refreshRoleSummary(result.project), error: result.error };
      }));
    },
  });
  setupSessionHost = setupHost;

  async function recordApproval(identity: Identity, taskId: string | null = null): Promise<void> {
    const project = runtimes.get(identity.projectId)?.project ?? await projects.find(identity.projectId);
    if (project === null) return;
    const event = await activity.record({ projectId: project.id, projectName: project.name, cli: identity.cli,
      // TASK-097: 세션 없이 지시서만으로 승인된 기록(roleKey '')은 지시서의 `담당 부서`로 귀속한다.
      dept: identity.roleKey === '' ? departmentOfTask(runtimes.get(project.id), project, identity.cli, taskId) : department(project, identity.cli, identity),
      kind: 'approval.decided', taskId, inputTokens: 0, outputTokens: 0 });
    options.push('activity:recorded', { event });
  }

  // ── TASK-180(Q-27:2 · DEC-95·DEC-263): 안전 종료 컨트롤러 ───────────────────────────
  // 진입점은 사용자의 `app:shutdown-*` 호출과 index.ts의 창 닫기·before-quit 판정뿐이다(체이닝·자동 배정은 부르지 않는다 — C-02 보안 규칙 2).
  /** 보낸 턴의 응답 본문을 기다린다(끝나지 않거나 읽지 못하면 null). 대기자는 항상 정리한다. */
  async function awaitShutdownAnswer(sessionId: string, turnId: string): Promise<string | null> {
    const identity = chat.sessionIdentity(sessionId);
    if (identity === null) return null;
    const key = `${sessionId}:${turnId}`;
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, SHUTDOWN_ANSWER_WAIT_MS);
      timer.unref();
      turnWaiters.set(key, () => { clearTimeout(timer); resolve(); });
    }).finally(() => turnWaiters.delete(key));
    const texts = await readTurnAnswer(identity, turnId).catch(() => null);
    return texts === null || texts.length === 0 ? null : texts.join('\n\n');
  }

  /** TASK-180: 안전 종료(정리 단계)·빠른 종료·시험 정리가 겹쳐 불러도 정리는 한 번만 돈다(같은 약속을 돌려준다). */
  let disposePromise: Promise<void> | null = null;
  function disposeServices(): Promise<void> {
    disposePromise ??= runDispose();
    return disposePromise;
  }

  /** 정리 한 단계를 정해진 시간까지만 기다린다. 늦거나 실패해도 다음 단계로 넘어간다. */
  async function disposeStep(name: string, task: Promise<unknown>, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      task.catch(error => recordError(`dispose.${name}`, error)),
      new Promise<void>(resolve => {
        timer = setTimeout(() => { recordError(`dispose.${name}`, new Error('dispose-timeout')); resolve(); }, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function runDispose(): Promise<void> {
    active?.hub.cancelPendingQueue();
    disposed = true;
    deepSeekTurnMonitor.stop();
    clearInterval(modelCatalogTimer);
    clearTimeout(modelCatalogStartTimer);
    clearSkydive();
    unsubscribeOverlay();
    skydiveBridge?.close();
    remoteSetupAbort.abort();
    localPeerAgent.abortAll();
    installer.cancelInstall();
    // PTY·외부 프로세스는 늦어질 수 있는 네트워크 서비스 정리를 기다리지 않고 곧바로 종료를 시작한다.
    const externalProcesses = Promise.all([
      disposeStep('pty', sessions.disposeAll(), DISPOSE_PROCESS_TIMEOUT_MS),
      disposeStep('code-block', Promise.resolve().then(() => codeBlockRunner.abortAll()), DISPOSE_SERVICE_TIMEOUT_MS),
      disposeStep('android-mirror', stopAndroidMirrors(), DISPOSE_SERVICE_TIMEOUT_MS),
    ]);
    const services = Promise.all([
      disposeStep('remote-host', hostTransition.then(stopRemoteHost).catch(() => { throw new Error('remote-host-stop-failed'); }), DISPOSE_SERVICE_TIMEOUT_MS),
      disposeStep('quota.grok', Promise.resolve(grokQuotaInFlight), DISPOSE_SERVICE_TIMEOUT_MS),
    ]);
    for (const wake of [...turnWaiters.values()]) wake();
    turnWaiters.clear();
    cuGuard.dispose();
    stopLocalBuildWatcher();
    updater?.dispose();
    setupSessionHost?.dispose();
    setupHelper.abort();
    syncComputerUseEstop(true); // TASK-185: 앱을 닫을 때는 정지 표식을 남겨, 남아 있을 수 있는 데스크톱 MCP가 즉시 멈추게 한다(다음 시작 때 정리)
    restructure.dispose(); // TASK-178: 예약된 개편·상태 정리
    for (const timer of headSnapshotTimers.values()) clearTimeout(timer); // TASK-174: 대기 중인 스냅샷 갱신 취소
    headSnapshotTimers.clear();
    awayMonitor.dispose();
    awayNotice.dispose();
    activeHeadSpeaker.clear();
    injectedPluginContextBySession.clear();
    remoteApproval.dispose(); // TASK-118 임시 장치(DEC-133·DEC-139)
    totp.dispose();
    totpSession.clear();
    dispatchQueue.dispose();
    reportReminder.dispose();
    choiceGuard.dispose(); // TASK-117 임시 장치(DEC-135)
    quota.dispose();
    // TASK-180: 안전 종료 컨트롤러는 여기서 닫지 않는다 — 정리 단계가 이 함수를 부르는 중이고, 마지막 진행 상태(정리 완료·종료)도 화면에 가야 한다.
    await disposeStep('activation', Promise.resolve(activation), DISPOSE_SERVICE_TIMEOUT_MS);
    await disposeStep('runtimes', Promise.all([...runtimes.keys()].map(closeRuntime)), DISPOSE_PROCESS_TIMEOUT_MS);
    await disposeStep('chat', chat.dispose(), DISPOSE_PROCESS_TIMEOUT_MS);
    await disposeStep('dispatch-queue', dispatchQueue.flush(), DISPOSE_SERVICE_TIMEOUT_MS);
    await disposeStep('org-diagnostics', orgDiagnostics.dispose(), DISPOSE_SERVICE_TIMEOUT_MS); // TASK-106: 대기 타이머 정리·진행 중인 쓰기 마무리
    await Promise.all([externalProcesses, services]);
    // 활성화가 끝나기 전에 새로 열린 PTY가 있으면 마저 종료한다.
    await disposeStep('pty', sessions.disposeAll(), DISPOSE_PROCESS_TIMEOUT_MS);
    const effectsDeadline = Date.now() + 2_500;
    while (effects.size > 0 && Date.now() < effectsDeadline) {
      const remaining = Math.max(1, effectsDeadline - Date.now());
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...effects]),
        new Promise<void>(resolve => { waitTimer = setTimeout(resolve, remaining); waitTimer.unref?.(); }),
      ]).finally(() => { if (waitTimer !== undefined) clearTimeout(waitTimer); });
    }
    await failover.flush().catch(error => recordError('failover.flush', error));
    failover.dispose();
    await restartState.close();
  }

  const shutdownController = createShutdownController({
    session: createChatSessionControl({
      chat,
      projects: () => [...runtimes.values()].map(runtime => ({ id: runtime.project.id, roles: runtime.project.roles })),
      flush: () => store.flush(),
      resumeEvidence: projectId => {
        const runtime = runtimes.get(projectId);
        const closed = closedResumeTasks(runtime);
        return loadResumeEvidenceSync({ userDataDir: options.userDataDir, projectId, closed });
      },
    }),
    head: createChatHeadBridge({ chat, awaitAnswer: awaitShutdownAnswer }),
    hooks: {
      cleanupServices: disposeServices,
      cleanupPreview: async () => { await options.shutdownHooks?.cleanupPreview(); },
      quit: () => { if (!suppressQuit) options.shutdownHooks?.quit(); },
    },
    projectRoot: () => (active ?? [...runtimes.values()][0] ?? null)?.project.dirPath ?? null,
    fallbackDir: path.join(options.userDataDir, 'shutdown'),
    hasOpenSessions: () => chat.activitySessions().length > 0,
    onProgress: progress => {
      // 종료 완료(finished/forced) 진행 알림은 dispose 직후에도 렌더러로 전달되어야 한다(try/catch로 파괴 창 예외만 격리).
      try { options.push('app:shutdown-progress', progress); } catch (error) { recordError('ipc.push', error, { channel: 'app:shutdown-progress' }); }
      for (const waiter of shutdownWaiters) waiter(progress);
    },
    statusRevision: async () => {
      const rev = (active ?? [...runtimes.values()][0] ?? null)?.watcher.snapshot()?.status?.rev;
      return typeof rev === 'number' ? `rev-${rev}` : null;
    },
  });
  shutdownIsActive = () => shutdownController.isActive();

  async function runSafeShutdown(): Promise<boolean> {
    suppressQuit = true;
    try {
      return await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          shutdownWaiters.delete(onProgress);
          resolve(ok);
        };
        const onProgress = (progress: IpcEventMap['app:shutdown-progress']) => {
          if (progress.flow === 'finished' || (progress.flow === 'forced' && progress.finishedAt !== null)) finish(true);
          else if (progress.flow === 'cancelled') finish(false);
        };
        shutdownWaiters.add(onProgress);
        const already = shutdownController.getProgress();
        if (already.flow === 'finished' || (already.flow === 'forced' && already.finishedAt !== null)) {
          finish(true);
          return;
        }
        if (already.flow === 'cancelled') {
          finish(false);
          return;
        }
        if (!shutdownController.isActive()) {
          const { started, progress } = shutdownController.start(false);
          if (progress.flow === 'finished' || (progress.flow === 'forced' && progress.finishedAt !== null)) finish(true);
          else if (progress.flow === 'cancelled') finish(false);
          else if (!started && !shutdownController.isActive()) finish(false);
        }
      });
    } finally {
      suppressQuit = false;
    }
  }

  const updaterService = createUpdaterService({
    currentVersion: options.updater?.currentVersion ?? '0.0.0',
    userDataDir: options.userDataDir,
    requireChecksum: true,
    runSafeShutdown,
    ...(options.updater?.onInstallerLaunched === undefined ? {} : { onInstallerLaunched: options.updater.onInstallerLaunched }),
    ...(options.updater?.fetch === undefined ? {} : { fetch: options.updater.fetch }),
    ...(options.updater?.spawn === undefined ? {} : { spawn: options.updater.spawn }),
    ...(options.updater?.platform === undefined ? {} : { platform: options.updater.platform }),
    token: options.updater?.token === undefined ? updateToken : options.updater.token,
  });
  updater = updaterService;
  updaterService.onChange(state => {
    if (!disposed) options.push('app:update-changed', toUpdatePayload(state));
  });
  if (options.updater?.disabled !== true && options.updater?.enableBackground === true) {
    updaterService.startScheduler();
  }

  async function pluginProjectPath(projectId?: string): Promise<string | undefined> {
    if (projectId === undefined) return undefined;
    const project = await trustedProject(projectId);
    if (!project) throw new Error('Unknown project');
    return project.dirPath;
  }
  function pluginDto(entry: ManagedPluginEntry): ManagedPluginDto {
    const { projectPath: _projectPath, sourceRef: _sourceRef, storageRelPath: _storageRelPath, ...dto } = entry;
    return dto;
  }
  async function scanManagedPcPlugins() {
    const existingSourceRefs = new Set((await pluginStore.listPlugins()).map(plugin => plugin.sourceRef));
    return scanPcPlugins({ existingSourceRefs });
  }

  const remoteHostEncryptionAvailable = () => safeStorage?.isEncryptionAvailable() === true
    && (platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
  const hostPersistence = createRemoteHostSecretPersistence(options.userDataDir, {
    isAvailable: remoteHostEncryptionAvailable,
    encrypt: plaintext => safeStorage.encryptString(plaintext),
    decrypt: ciphertext => safeStorage.decryptString(ciphertext),
  });
  let hostSnapshot: RemoteHostSnapshot | undefined;
  let remoteHostError: string | null = null;
  try {
    hostSnapshot = hostPersistence.load();
  } catch {
    remoteHostError = 'remote-host-storage-unavailable';
  }
  let hostTransition = Promise.resolve();
  const localPeerAgent = createLocalPeerAgent({
    userDataDir: options.userDataDir,
    appVersion: resolveAppVersion(),
    isEstopActive: () => stopped || disposed,
    executor: options.peerExecutor,
  });
  const managedTunnelPath = managedCloudflaredPath(options.userDataDir);
  let ghCliLoggedIn = false;

  function resolveGhBinary() {
    return resolveExecutable(platform === 'win32' ? 'gh.exe' : 'gh');
  }

  /** `gh auth login`이 발급하는 `gho_` 토큰은 만료될 수 있다. 비-`gho_` 값은 사용자가 직접 넣은 PAT로 본다. */
  function isExpiringGithubToken(token: string | undefined): boolean {
    return !token || token.startsWith('gho_');
  }

  async function resolveGistToken(): Promise<string | undefined> {
    const binaryPath = resolveGhBinary();
    const cliToken = binaryPath ? await readGhAuthToken({ binaryPath }) : null;
    // 조회를 기다리는 동안 설정이 바뀔 수 있으므로 저장 값은 그 뒤에 읽는다.
    const saved = hostSnapshot?.githubToken || undefined;
    if (!cliToken || !isExpiringGithubToken(saved)) return saved;
    if (hostSnapshot && cliToken !== saved) {
      try {
        const next = { ...hostSnapshot, githubToken: cliToken };
        hostPersistence.save(next);
        hostSnapshot = next;
      } catch {
        recordError('remote-host.gist-token', new Error('remote-host-token-save-failed'));
      }
    }
    return cliToken;
  }

  function queueRemoteSetup<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = remoteSetupAbort.signal;
    const operation = hostTransition.then(() => run(signal));
    hostTransition = operation.then(() => undefined, () => undefined);
    return operation;
  }
  let cloudflaredProbe: CloudflaredProbeResult = { installed: false, version: null };
  // TASK-505 REQ-2: 인앱 Android 빌드 도구 엔진 상태(진행 중 중복 실행 방지 + 마지막 상태 캐시).
  let androidEmulatorBusy = false;
  const androidEstopError = '비상 정지 중에는 Android 에뮬레이터·기기 명령을 실행할 수 없습니다.';
  let androidEmulatorStatus: AndroidEmulatorEnvStatus = {
    sdkPath: null, adbPath: null, emulatorPath: null, avdManagerPath: null,
    emulatorInstalled: false, avds: [], devices: [], usbDebuggingGuide: USB_DEBUGGING_GUIDE,
  };

  async function probeEmulatorStatus(): Promise<AndroidEmulatorEnvStatus> {
    // 탐색기는 userDataDir/android-toolchain/sdk를 첫 번째 후보로 사용한다.
    androidEmulatorStatus = await probeAndroidEmulatorEnv({ userDataDir: options.userDataDir });
    return androidEmulatorStatus;
  }

  function assertAndroidCommandsAllowed(): void {
    if (stopped || disposed) throw new Error(androidEstopError);
  }

  const clientSessionStore = createRemoteClientSessionStore({
    filePath: path.join(options.userDataDir, 'remote-client-session.bin'),
    safeStorage: {
      isEncryptionAvailable: () => platform === 'win32' && safeStorage.isEncryptionAvailable(),
      encryptString: plaintext => safeStorage.encryptString(plaintext),
      decryptString: ciphertext => safeStorage.decryptString(ciphertext),
    },
  });

  type RemoteMirror = { serial: string | null };
  let remoteMirror: RemoteMirror | undefined;
  const androidMirrors = new Map<string, {
    cancelled: boolean;
    remote?: RemoteMirror | undefined;
    session?: ScrcpyMirrorSession | undefined;
    fallback?: ScreencapFallbackLoopHandle;
    starting?: ReturnType<ScrcpyMirrorSession['start']> | undefined;
    cleanup?: Promise<void>;
  }>();

  async function stopAndroidMirrors(serial?: string): Promise<void> {
    if (serial === undefined || serial === remoteMirror?.serial) remoteMirror = undefined;
    await Promise.all([...androidMirrors].map(([key, mirror]) => {
      if (serial !== undefined && key !== serial) return;
      mirror.cancelled = true;
      mirror.cleanup ??= (async () => {
        mirror.fallback?.stop();
        await mirror.session?.stop();
        if (mirror.starting !== undefined) {
          await mirror.starting.catch(() => undefined);
          await mirror.session?.stop();
        }
      })().finally(() => androidMirrors.delete(key));
      return mirror.cleanup;
    }));
  }

  let androidBuilderBusy = false;
  let androidBuilderCachedStatus: AndroidToolchainStatus | null = null;

  function resolveAndroidAppRoot(): string {
    const candidates = [
      options.resourcesPath,
      path.resolve(__dirname, '../../..'),
      path.resolve(__dirname, '../../../..'),
      path.join(options.resourcesPath, 'app.asar'),
    ];
    for (const candidate of candidates) {
      try {
        if (isFile(path.join(candidate, 'mobile', 'package.json'))) return candidate;
      } catch { /* 다음 후보 */ }
    }
    return path.resolve(__dirname, '../../..');
  }

  function androidBuilderProgress(progress: { phase: import('../../../contracts/ipc-channels').AndroidBuildPhase; percent: number; message: string }): void {
    safePush('android-builder:progress', progress);
  }

  async function androidBuilderStatus(): Promise<AndroidToolchainStatus> {
    const appRoot = resolveAndroidAppRoot();
    const status = await probeAndroidToolchain({ appRoot, userDataDir: options.userDataDir });
    androidBuilderCachedStatus = status;
    return status;
  }

  async function refreshCloudflaredProbe(): Promise<CloudflaredProbeResult> {
    const resolved = resolveExecutable('cloudflared');
    cloudflaredProbe = await probeCloudflaredBinary({
      managedBinaryPath: managedTunnelPath,
      binaryPath: resolved ?? 'cloudflared',
    });
    return cloudflaredProbe;
  }

  function buildRemoteHostPrerequisites(snapshot: RemoteHostSnapshot | undefined) {
    return evaluateRemoteHostPrerequisites({
      tailscaleIpv4: detectTailscaleIpv4(),
      tailscaleUrl: remoteHost?.getStatus().tailscaleUrl ?? null,
      ghCliLoggedIn,
      totpEnrolled: totp.status().enrolled,
      encryptionAvailable: remoteHostEncryptionAvailable(),
      cloudflaredInstalled: cloudflaredProbe.installed,
      cloudflaredVersion: cloudflaredProbe.version,
      hasGithubToken: Boolean(snapshot?.githubToken),
      namedTunnelDomainSet: Boolean(snapshot?.namedTunnelDomain?.trim()),
      hasNamedTunnelToken: Boolean(snapshot?.namedTunnelToken),
    });
  }

  function remoteHostStatus(): RemoteHostStatusPayload {
    const status = remoteHost?.getStatus();
    const devices = summarizeRemoteHostDevices(hostSnapshot?.devices ?? []);
    return {
      enabled: hostSnapshot?.enabled ?? false,
      running: status?.running ?? false,
      tunnelMode: hostSnapshot?.tunnelMode ?? 'lan',
      lanUrl: status?.lanUrl ?? null,
      tailscaleUrl: status?.tailscaleUrl ?? null,
      namedTunnelDomain: hostSnapshot?.namedTunnelDomain || null,
      quickTunnelUrl: status?.quickTunnelUrl ?? null,
      gistId: hostSnapshot?.gistId || null,
      gistLastSyncAt: status?.lastGistSyncAt ?? null,
      connectedDevices: status?.deviceCount ?? 0,
      devices,
      lastError: remoteHostError ?? (status?.lastError ? 'remote-host-service-error' : null),
      hasNamedTunnelToken: Boolean(hostSnapshot?.namedTunnelToken),
      hasGithubToken: Boolean(hostSnapshot?.githubToken),
      encryptionAvailable: remoteHostEncryptionAvailable(),
      prerequisites: buildRemoteHostPrerequisites(hostSnapshot),
    };
  }
  const notifyRemoteHost = () => safePush('remote-host:changed', remoteHostStatus());

  async function stopRemoteHost(): Promise<void> {
    if (!remoteHost) return;
    const closing = remoteHost;
    const stream = remoteMirror;
    remoteHost = undefined;
    remoteMirror = undefined;
    await Promise.all([
      closing.stop(),
      stream?.serial ? stopAndroidMirrors(stream.serial) : undefined,
    ]);
  }

  const runVoiceBrainstormCompletion = createVoiceBrainstormRunner({
    resolveExecutable,
    getStopSignal: () => remoteSetupAbort.signal,
  });

  async function startRemoteHost(snapshot: RemoteHostSnapshot): Promise<void> {
    if (!snapshot.enabled || disposed) return;
    const host = createRemoteHostService({
      hostId: snapshot.hostId,
      getPreviewRoot: () => active?.project.dirPath,
      hostVersion: resolveAppVersion(),
      verifyTotp: code => totp.verify(code) === 'accepted',
      isEstop: () => stopped || disposed,
      runVoiceBrainstormCompletion,
      port: 48712,
      bindHost: '0.0.0.0',
      tunnelConfig: {
        mode: snapshot.tunnelMode === 'lan' ? 'none' : snapshot.tunnelMode,
        cloudflaredPath: isFile(managedTunnelPath) ? managedTunnelPath : resolveExecutable('cloudflared') ?? undefined,
        namedTunnelToken: snapshot.namedTunnelToken,
        namedTunnelUrl: snapshot.namedTunnelDomain ? `https://${snapshot.namedTunnelDomain}` : undefined,
      },
      gistConfig: snapshot.gistId ? {
        gistId: snapshot.gistId,
        token: snapshot.githubToken || undefined,
        encKey32: Buffer.from(snapshot.gistEncKeyBase64, 'base64'),
        resolveToken: resolveGistToken,
      } : undefined,
      devicePersistence: {
        load: () => hostSnapshot?.devices,
        save: devices => {
          if (!hostSnapshot) throw new Error('Remote host storage unavailable');
          const next = { ...hostSnapshot, devices };
          hostPersistence.save(next);
          hostSnapshot = next;
          queueMicrotask(notifyRemoteHost);
        },
      },
      invoke: async (channel, request) => {
        if (disposed || !isInvokeChannel(channel)) throw new Error('Unavailable IPC channel');
        const data = INVOKE_SCHEMAS[channel].parse(request);
        if (channel === 'plugins:install' && !parseGitHubRepoSource((data as { source: string }).source)) {
          throw new Error('Remote plugin installation requires a GitHub source');
        }
        const handler = invoke[channel] as (value: unknown) => Promise<unknown>;
        return handler(data);
      },
      send: (channel, payload) => {
        if (disposed || !isSendChannel(channel)) throw new Error('Unavailable IPC channel');
        const handler = send[channel] as (value: unknown) => void;
        handler(SEND_SCHEMAS[channel].parse(payload));
      },
      onStatusChanged: notifyRemoteHost,
    });
    remoteHost = host;
    host.onPeersChanged(peers => safePush('peer-agent:changed', { peers }));
    try {
      await host.start();
    } catch (error) {
      await stopRemoteHost();
      throw error;
    }
  }

  async function sendUserChat(request: Parameters<InvokeHandlers['chat:send']>[0]) {
    const { sessionId, parts } = request;
    const identity = chat.sessionIdentity(sessionId);
    const part = parts.length === 1 ? parts[0] : undefined;
    if (identity?.rank === 'Head' && part?.type === 'text') {
      const { projectId } = identity;
      const taskId = PRECHECK_TASK_RE.exec(part.text)?.[1];
      const payload = taskId === undefined ? undefined : pendingHeadReviews.get(projectId)?.get(taskId);
      const receipts = headReviewReceipts.get(projectId);
      const receipt = receipts?.get(part.text);
      if (receipt !== undefined) {
        receipts?.delete(part.text);
        return receipt;
      }
      if (payload?.prompt === part.text) {
        // 렌더러 예약 전송과 메인 드레인이 하나의 실제 전송 결과를 공유한다.
        const result = await deliverPendingHeadReview(payload, sessionId);
        if (result.accepted) headReviewReceipts.get(projectId)?.delete(part.text);
        return result;
      }
    }
    const liveState = identity ? chat.roleRuntime(identity.projectId, identity.roleKey)?.state : undefined;
    const speaker = reclaimStaleAppSpeaker(sessionId, liveState);
    if (speaker !== undefined) return { accepted: false, reason: 'busy' } as const;
    if (identity?.rank === 'Head' && await prioritizeAwayNoticeForHead(identity.projectId)) {
      return { accepted: false, reason: 'busy' } as const;
    }
    const reserve = identity?.rank === 'Head' && identity.projectId === active?.project.id;
    const token = Symbol('app-head-speaker');
    const lock: ActiveHeadSpeaker | null = reserve
      ? { projectId: identity.projectId, turnId: null, token, startedAt: Date.now(), inFlight: true }
      : null;
    if (lock !== null) activeHeadSpeaker.set(sessionId, lock);
    let accepted = false;
    try {
      const sendParts = identity?.rank === 'Head'
        ? injectDeepResearchProtocol(parts, currentDeepResearchMode)
        : parts;
      const project = identity ? await trustedProject(identity.projectId).catch(() => null) : null;
      const pluginRevision = pluginStore.getRevision();
      const injected = injectedPluginContextBySession.get(sessionId);
      // null = 이번 턴에는 확인할 것이 없거나 확인에 실패했다(다음 턴에 다시 본다).
      let pluginContext: string | null = null;
      if (project && identity && injected?.revision !== pluginRevision) {
        const input = { projectPath: project.dirPath, targetCli: identity.cli };
        try {
          // claude·deepseek는 세션 시작 시 --plugin-dir로 네이티브 마운트되므로 최초 턴 본문 주입을 생략한다.
          // 세션 도중 플러그인을 새로 켜거나 설치해 리비전이 바뀌면(injected !== undefined) 즉시 반영되도록 본문을 1회 넣는다.
          const mounted = injected === undefined
            && (identity.cli === 'claude' || identity.cli === 'deepseek')
            && pluginStore.listActivePluginDirsSync(input).length > 0;
          pluginContext = mounted ? '' : await pluginStore.buildActivePluginPromptContext(input);
        } catch {
          pluginContext = null;
        }
      }
      const shouldInjectPluginContext =
        pluginContext !== null && pluginContext !== '' && injected?.context !== pluginContext;
      const rosterNotice = identity?.rank === 'Head' ? pendingRosterNoticeByProject.get(identity.projectId) : undefined;
      const noticeText = identity && rosterNotice ? rosterNoticeText(identity.projectId, rosterNotice) : null;
      const result = await chat.send(sessionId, [
        ...sendParts,
        ...(shouldInjectPluginContext ? [{ type: 'text', text: `\n\n${pluginContext}` } as const] : []),
        ...(noticeText === null ? [] : [{ type: 'text', text: `\n\n${noticeText}` } as const]),
      ]);
      if (result.accepted) {
        accepted = true;
        if (identity !== null && rosterNotice !== undefined) consumeRosterNotice(identity.projectId, rosterNotice);
        if (pluginContext !== null) {
          injectedPluginContextBySession.set(sessionId, { revision: pluginRevision, context: pluginContext });
        }
        if (lock !== null) {
          lock.turnId = result.turnId;
          lock.inFlight = false;
        }
        markTaskStarted(sessionId, parts);
      }
      return result;
    } finally {
      if (lock !== null) {
        lock.inFlight = false;
        if (!accepted && activeHeadSpeaker.get(sessionId)?.token === token) activeHeadSpeaker.delete(sessionId);
      }
    }
  }

  let settingsWrites: Promise<unknown> = Promise.resolve();
  function queueSettingsWrite<T>(write: () => Promise<T>): Promise<T> {
    const result = settingsWrites.then(write);
    settingsWrites = result.catch(() => undefined);
    return result;
  }

  const invoke: InvokeHandlers = {
    'remote-client:session-load': async () => ({
      available: clientSessionStore.isAvailable(),
      session: clientSessionStore.load(),
    }),
    'remote-client:session-save': async ({ session }) => clientSessionStore.save(session),
    'remote-client:session-clear': async () => clientSessionStore.clear(),
    'remote-client:install-windows-update': async request => {
      const estopError = '비상 정지 중에는 설치 파일을 실행할 수 없습니다.';
      if (stopped || disposed) return { ok: false, error: estopError };
      const launch = options.windowsUpdate?.launchWindowsInstaller ?? launchDetachedInstaller;
      const paired = clientSessionStore.load();
      const quitForInstaller = options.updater?.onInstallerLaunched;
      const result = await installWindowsUpdate(request, {
        updatesDir: path.join(options.userDataDir, 'updates'),
        isTrustedUrl: url => isPairedHostUpdateUrl(url, paired),
        beforeLaunch: async () => {
          // 내려받거나 안전 종료하는 동안 E-STOP이 켜졌으면 실행하지 않는다.
          if (stopped || disposed) return estopError;
          // 설치기를 띄운 뒤 앱을 끌 수 있을 때만 세션을 먼저 안전하게 정리한다.
          if (quitForInstaller && !await runSafeShutdown()) return '안전 종료가 중단되어 설치를 시작하지 않았습니다.';
          return null;
        },
        ...options.windowsUpdate,
        launchWindowsInstaller: filePath => {
          if (stopped) throw new Error(estopError);
          return launch(filePath);
        },
      });
      if (result.launched === true) quitForInstaller?.();
      return result;
    },
    'peer-agent:list': async () => ({ peers: remoteHost?.listPeers() ?? [] }),
    'peer-agent:dispatch': async ({ deviceId, projectId, action, payload, apkTarget, approved, timeoutMs }) => {
      const host = remoteHost;
      if (!host) return { ok: false, error: '원격 호스트가 실행 중이 아닙니다.' };
      const project = await trustedProject(projectId);
      const rawPermissionMode = project?.permissionMode
        ?? (await settings.read()).settings.defaultPermissionMode ?? 'ask';
      const projectPermissionMode = rawPermissionMode === 'accept-edits' ? 'ask' : rawPermissionMode;
      let dispatchMode = projectPermissionMode;
      if (projectPermissionMode === 'custom') {
        // 실행 단계는 허용 항목을 모르므로 여기서 먼저 판정한다. 켜진 항목만 자동 허용하고 나머지는 승인 필요로 넘긴다.
        const custom = evaluatePeerActionPolicy({
          action, payload, projectPermissionMode, clientAllowLevel: 'full-with-approval', estopActive: stopped || disposed,
          ...(project?.customPermissionProfile ? { customGrants: project.customPermissionProfile.grants } : {}),
        });
        dispatchMode = custom.decision === 'allow' ? 'full-access' : 'ask';
        // 'ask'는 읽기 전용(R0) 액션을 자동 허용하므로 꺼진 항목은 여기서 막는다.
        if (custom.decision === 'require-approval' && custom.riskTier === 'R0' && approved !== true) {
          return { ok: false, decision: custom.decision, riskTier: custom.riskTier, error: custom.reason };
        }
      }
      const effectiveTimeoutMs = timeoutMs ?? (action === 'peer:adb-install-apk' ? 180_000 : undefined);
      let actionPayload = payload;
      if (action === 'peer:adb-install-apk' && apkTarget && !stopped && !disposed) {
        const apk = await host.issueApkDownloadUrlForPeer(deviceId, apkTarget);
        if (!apk) return { ok: false, error: '보낼 APK를 준비하지 못했습니다. 호스트의 APK 빌드 결과를 확인해 주세요.' };
        actionPayload = { ...payload, downloadUrl: apk.downloadUrl, expectedSha256: apk.expectedSha256, filename: apk.filename };
      }
      const { ok, decision, riskTier, result, reason, code } = await host.dispatchPeerAction({
        deviceId, action, payload: actionPayload, projectPermissionMode: dispatchMode,
        estopActive: stopped || disposed, approved, timeoutMs: effectiveTimeoutMs,
      });
      const error = reason ?? code;
      return { ok, decision, riskTier, ...(result !== undefined ? { result } : {}), ...(error ? { error } : {}) };
    },
    'peer-agent:local-status': () => localPeerAgent.status(),
    'peer-agent:local-config': ({ allowLevel }) => localPeerAgent.setAllowLevel(allowLevel),
    'peer-agent:local-exec': ({ requestId, action, payload, approved }) => localPeerAgent.exec({ requestId, action, payload, approved }),
    'remote-host:commander-lease': async ({ action }) => {
      const lease = remoteHost?.commanderLease;
      if (!lease || (action !== 'get' && action !== 'host-reclaim')) {
        return commanderLeaseResponse(lease?.getState() ?? {
          mode: 'shared', holder: null, acquiredAt: null, expiresAt: null,
        }, false, lease ? 'REMOTE_DEVICE_REQUIRED' : 'HOST_UNAVAILABLE');
      }
      return commanderLeaseResponse(action === 'host-reclaim' ? lease.reclaimByHost().state : lease.getState());
    },
    'remote-host:emulator-mirror': async ({ action, serial, maxFps, input }) => {
      type Response = IpcInvokeMap['remote-host:emulator-mirror']['response'];
      const status = (reason?: string): Response => {
        const activeSerial = remoteMirror?.serial ?? null;
        const mirror = activeSerial === null ? undefined : androidMirrors.get(activeSerial);
        const mode = !mirror?.cancelled && mirror?.session?.isRunning() ? 'scrcpy'
          : !mirror?.cancelled && mirror?.fallback?.isRunning() ? 'screencap' : 'idle';
        return { ok: reason === undefined, mode, running: mode !== 'idle', serial: activeSerial, ...(reason && { reason }) };
      };
      if (action === 'status') return status();
      const activeSerial = remoteMirror?.serial;
      if (action === 'stop') {
        if (serial !== undefined && serial !== activeSerial) return status('MIRROR_SERIAL_MISMATCH');
        remoteMirror = undefined;
        if (activeSerial) await stopAndroidMirrors(activeSerial);
        return status();
      }
      if (stopped || disposed) return status('ESTOP_ACTIVE');
      if (action === 'input') {
        if (!activeSerial || !input || (serial !== undefined && serial !== activeSerial)) return status('MIRROR_INPUT_UNAVAILABLE');
        const result = await invoke['android-emulator:scrcpy-input']({ serial: activeSerial, input });
        return status(result.ok ? undefined : 'MIRROR_INPUT_UNAVAILABLE');
      }
      if (remoteMirror) return status('MIRROR_ALREADY_STARTED');
      const stream: RemoteMirror = { serial: null };
      remoteMirror = stream;
      let started = false;
      try {
        const { devices } = await probeEmulatorStatus();
        if (remoteMirror !== stream || stopped || disposed) return status('MIRROR_START_CANCELLED');
        const emulator = devices.find(device => device.kind === 'emulator' && device.state === 'device'
          && (serial === undefined || serial === device.serial));
        if (!emulator || androidMirrors.has(emulator.serial)) {
          remoteMirror = undefined;
          return status(emulator ? 'MIRROR_ALREADY_STARTED' : 'EMULATOR_UNAVAILABLE');
        }
        stream.serial = emulator.serial;
        const result = await invoke['android-emulator:scrcpy-start']({
          serial: emulator.serial, maxSize: 1280, maxFps: maxFps ?? 15,
        });
        started = result.ok && remoteMirror === stream;
      } catch {
        // 비밀이나 호스트 경로가 섞인 내부 오류를 원격 응답에 전달하지 않는다.
      } finally {
        if (!started && remoteMirror === stream) remoteMirror = undefined;
      }
      return status(started ? undefined : 'MIRROR_START_FAILED');
    },
    'remote-host:status': async () => {
      const binaryPath = resolveGhBinary();
      await Promise.all([
        refreshCloudflaredProbe(),
        binaryPath ? probeGhCliAuth({ binaryPath }).then(loggedIn => { ghCliLoggedIn = loggedIn; }) : undefined,
      ]);
      if (!binaryPath) ghCliLoggedIn = false;
      return remoteHostStatus();
    },
    'remote-host:install-cloudflared': () => queueRemoteSetup(async signal => {
      if (stopped || disposed || signal.aborted) {
        return { ok: false, installed: false, version: null, binaryPath: null, reason: 'estop' };
      }
      const result = await installCloudflaredBinary({ userDataDir: options.userDataDir, signal });
      if (result.ok) cloudflaredProbe = { installed: result.installed, version: result.version };
      notifyRemoteHost();
      return signal.aborted ? { ...result, ok: false, reason: 'estop' } : result;
    }),
    'remote-host:auto-setup-quick-gist': request => queueRemoteSetup(async signal => {
      const result = (reason?: string) => {
        const status = remoteHostStatus();
        return {
          ok: reason === undefined,
          cloudflaredInstalled: cloudflaredProbe.installed,
          hasGithubToken: status.hasGithubToken,
          gistId: status.gistId,
          tailscaleUrl: status.tailscaleUrl ?? null,
          status,
          ...(reason ? { reason } : {}),
        };
      };
      try {
        if (stopped || disposed || signal.aborted) return result('estop');
        if (!hostSnapshot || !remoteHostEncryptionAvailable()) {
          return result('remote-host-storage-unavailable');
        }
        await refreshCloudflaredProbe();
        signal.throwIfAborted();
        if (!cloudflaredProbe.installed) {
          if (request.installCloudflared === false) return result('cloudflared-not-installed');
          const installed = await installCloudflaredBinary({ userDataDir: options.userDataDir, signal });
          if (installed.ok) cloudflaredProbe = { installed: true, version: installed.version };
          signal.throwIfAborted();
          if (!installed.ok) return result(installed.reason ?? 'cloudflared-install-failed');
        }
        const binaryPath = resolveGhBinary();
        const cliToken = binaryPath ? await readGhAuthToken({ binaryPath }) : null;
        ghCliLoggedIn = Boolean(cliToken);
        signal.throwIfAborted();
        const saved = hostSnapshot.githubToken;
        let githubToken = (isExpiringGithubToken(saved) && cliToken) || saved;
        if (!githubToken) return result('gh-auth-required');
        const ensureGist = (token: string) => ensureSecretEndpointGist({ token, gistId: hostSnapshot?.gistId, signal });
        let gistId: string;
        try {
          try {
            gistId = await ensureGist(githubToken);
          } catch (error) {
            if (signal.aborted || !cliToken || cliToken === githubToken) throw error;
            githubToken = cliToken;
            gistId = await ensureGist(githubToken);
          }
        } catch {
          return result(signal.aborted ? 'estop' : 'github-gist-setup-failed');
        }
        signal.throwIfAborted();
        const next = { ...hostSnapshot, gistId, githubToken, tunnelMode: 'quick' as const };
        hostPersistence.save(next);
        hostSnapshot = next;
        await stopRemoteHost();
        signal.throwIfAborted();
        await startRemoteHost(hostSnapshot);
        remoteHostError = null;
        return result();
      } catch {
        return result(signal.aborted ? 'estop' : 'remote-host-auto-setup-failed');
      } finally {
        notifyRemoteHost();
      }
    }),
    'remote-host:config-update': request => {
      const operation = hostTransition.then(async () => {
        try {
          if (disposed || !hostSnapshot) {
            throw new Error('Remote host storage unavailable');
          }
          const update = INVOKE_SCHEMAS['remote-host:config-update'].parse(request);
          const next = {
            ...hostSnapshot,
            enabled: update.enabled ?? hostSnapshot.enabled,
            tunnelMode: update.tunnelMode ?? hostSnapshot.tunnelMode,
            namedTunnelDomain: update.namedTunnelDomain ?? hostSnapshot.namedTunnelDomain,
            namedTunnelToken: update.namedTunnelToken ?? hostSnapshot.namedTunnelToken,
            githubToken: update.githubToken ?? hostSnapshot.githubToken,
            gistId: update.gistId ?? hostSnapshot.gistId,
          };
          if (next.enabled) {
            if (next.tunnelMode !== 'lan') {
              await refreshCloudflaredProbe();
            }
            const prerequisites = buildRemoteHostPrerequisites(next);
            if (!prerequisites.readyForMode[next.tunnelMode]) {
              const missing = prerequisites.missingByMode[next.tunnelMode];
              return {
                ok: false,
                status: remoteHostStatus(),
                error: `사전 준비 미완료: ${missing.join(', ')}`,
              };
            }
          }
          if (!remoteHostEncryptionAvailable()) {
            throw new Error('Remote host storage unavailable');
          }
          // Stop first so late device writes cannot overwrite the incoming configuration snapshot.
          await stopRemoteHost();
          next.devices = hostSnapshot.devices;
          hostPersistence.save(next);
          hostSnapshot = next;
          remoteHostError = null;
          await startRemoteHost(next);
          return { ok: true, status: remoteHostStatus() };
        } catch {
          remoteHostError = 'remote-host-config-failed';
          return { ok: false, status: remoteHostStatus(), error: remoteHostError };
        } finally {
          notifyRemoteHost();
        }
      });
      hostTransition = operation.then(() => undefined);
      return operation;
    },
    'remote-host:pair-begin': async () => {
      const status = remoteHost?.getStatus();
      if (disposed || !remoteHost || !status?.running) return { ok: false, error: 'remote-host-not-running' };
      if (!status.lanUrl && !status.tailscaleUrl && !status.quickTunnelUrl && !status.namedTunnelUrl) {
        return { ok: false, error: 'remote-host-endpoint-unavailable' };
      }
      const offer = remoteHost.beginPairing();
      return {
        ok: true, pairSessionId: offer.pairSessionId, pairingCode: offer.pairCode,
        expiresAt: new Date(offer.expiresAt).toISOString(), qrPayloadJson: offer.qrPayload,
      };
    },
    'remote-host:devices-list': async () => ({ devices: remoteHostStatus().devices }),
    'remote-host:device-revoke': async ({ deviceId }) => {
      await hostTransition;
      try {
        if (disposed || !hostSnapshot?.devices.some(device => device.deviceId === deviceId)) {
          return { ok: false, error: 'device-not-found' };
        }
        if (remoteHost?.getStatus().running) {
          remoteHost.revokeDevice(deviceId);
        } else {
          const next = { ...hostSnapshot, devices: hostSnapshot.devices.filter(device => device.deviceId !== deviceId) };
          hostPersistence.save(next);
          hostSnapshot = next;
        }
        notifyRemoteHost();
        return { ok: true };
      } catch {
        return { ok: false, error: 'device-revoke-failed' };
      }
    },
    'remote-host:usb-pair': async ({ serial, packageId }) => {
      // DEC-610(Q-403): 메인 PC 클릭 전용(LOCAL_ONLY). QR·OTP·Wi-Fi 없이 USB 딥링크로 바로 페어링한다.
      const status = remoteHost?.getStatus();
      if (disposed || !remoteHost || !status?.running || status.port === null) {
        return { ok: false, error: '원격 호스트가 꺼져 있습니다. 설정에서 원격 호스트를 먼저 켜 주세요.' };
      }
      const { adbPath } = await probeEmulatorStatus();
      if (adbPath === null) {
        return { ok: false, error: 'Android adb 실행 파일을 찾을 수 없습니다. Android 도구(에뮬레이터/빌더)를 먼저 설치하세요.' };
      }
      const host = remoteHost;
      return runUsbPair({
        adbPath, port: status.port, serial, packageId,
        beginPairing: pairingOptions => host.beginPairing(pairingOptions),
      });
    },
    'remote-host:device-trust-set': async ({ deviceId, trustTier }) => {
      await hostTransition;
      try {
        const tier: DeviceTrustTier = normalizeDeviceTrustTier(trustTier);
        if (disposed || !hostSnapshot?.devices.some(device => device.deviceId === deviceId)) {
          return { ok: false, error: 'device-not-found' };
        }
        if (remoteHost?.getStatus().running) {
          const updated = remoteHost.setDeviceTrustTier(deviceId, tier);
          if (!updated) return { ok: false, error: 'device-not-found' };
        } else {
          const next = {
            ...hostSnapshot,
            devices: hostSnapshot.devices.map(device => device.deviceId === deviceId ? { ...device, trustTier: tier } : device),
          };
          hostPersistence.save(next);
          hostSnapshot = next;
        }
        notifyRemoteHost();
        return { ok: true };
      } catch {
        return { ok: false, error: 'device-trust-set-failed' };
      }
    },
    'android-builder:status': async () => androidBuilderStatus(),
    'android-builder:install-toolchain': async () => {
      if (androidBuilderBusy) {
        const status = androidBuilderCachedStatus ?? await androidBuilderStatus();
        return { ok: false, status, error: 'android-builder-busy' };
      }
      androidBuilderBusy = true;
      try {
        const status = await installAndroidToolchain({
          appRoot: resolveAndroidAppRoot(), userDataDir: options.userDataDir, onProgress: androidBuilderProgress,
        });
        androidBuilderCachedStatus = status;
        return status.jdkInstalled && status.sdkInstalled && status.capacitorReady
          ? { ok: true, status }
          : { ok: false, status, error: 'android-toolchain-incomplete' };
      } catch (error) {
        const status = await androidBuilderStatus().catch(() => androidBuilderCachedStatus) ?? await androidBuilderStatus();
        return { ok: false, status, error: error instanceof Error ? error.message : String(error) };
      } finally {
        androidBuilderBusy = false;
      }
    },
    'android-builder:remove-toolchain': async () => {
      if (androidBuilderBusy) {
        const status = androidBuilderCachedStatus ?? await androidBuilderStatus();
        return { ok: false, status, error: 'android-builder-busy' };
      }
      androidBuilderBusy = true;
      try {
        const status = removeAndroidToolchain({
          appRoot: resolveAndroidAppRoot(), userDataDir: options.userDataDir, onProgress: androidBuilderProgress,
        });
        androidBuilderCachedStatus = status;
        return { ok: true, status };
      } catch (error) {
        const status = androidBuilderCachedStatus ?? await androidBuilderStatus();
        return { ok: false, status, error: error instanceof Error ? error.message : String(error) };
      } finally {
        androidBuilderBusy = false;
      }
    },
    'android-builder:build-apk': async () => {
      if (androidBuilderBusy) return { ok: false, error: 'android-builder-busy' };
      androidBuilderBusy = true;
      try {
        const result = await buildAndroidApk({
          appRoot: resolveAndroidAppRoot(),
          userDataDir: options.userDataDir,
          version: resolveAppVersion(),
          onProgress: androidBuilderProgress,
        });
        if (result.status) androidBuilderCachedStatus = result.status;
        return result.ok
          ? { ok: true, apkPath: result.apkPath, sha256: result.sha256, sizeBytes: result.sizeBytes }
          : { ok: false, error: result.error ?? 'android-build-failed' };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        androidBuilderBusy = false;
      }
    },
    'android-emulator:scrcpy-status': async () => ({ status: probeScrcpyServer(options.userDataDir) }),
    'android-emulator:scrcpy-install': async () => {
      try {
        assertAndroidCommandsAllowed();
        const status = await installScrcpyServer({ userDataDir: options.userDataDir });
        return { ok: status.installed, status };
      } catch (error) {
        return { ok: false, status: probeScrcpyServer(options.userDataDir), error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:scrcpy-start': async ({ serial, maxSize, maxFps = 60, bitRate }) => {
      try {
        assertAndroidCommandsAllowed();
        if (androidMirrors.has(serial)) return { ok: false, error: 'scrcpy-session-exists' };

        const mirror: NonNullable<ReturnType<typeof androidMirrors.get>> = {
          cancelled: false, remote: remoteMirror?.serial === serial ? remoteMirror : undefined,
        };
        androidMirrors.set(serial, mirror);
        try {
          const { adbPath } = await probeEmulatorStatus();
          assertAndroidCommandsAllowed();
          if (mirror.cancelled) return { ok: false, error: 'scrcpy-start-cancelled' };
          if (adbPath === null) return { ok: false, error: 'adb-not-found' };

          let videoConfig: ScrcpyVideoFrame | undefined;
          const publishRemoteFrame = (frame: ScrcpyVideoFrame) => safePush('remote-host:emulator-frame', {
            serial, format: frame.kind === 'png-fallback' ? 'png' : 'h264',
            isConfig: frame.kind === 'config', isKeyFrame: frame.kind === 'keyframe' || frame.kind === 'png-fallback',
            width: frame.width, height: frame.height, dataBase64: frame.dataBase64, at: Date.now(),
          });
          const onFrame = (frame: ScrcpyVideoFrame) => {
            if (mirror.cancelled || stopped || disposed) return;
            rendererPush('android-emulator:scrcpy-frame', { serial, ...frame });
            if (mirror.remote && remoteMirror === mirror.remote) {
              if (frame.kind === 'config') {
                videoConfig = frame;
                return;
              }
              if (frame.kind === 'keyframe' && videoConfig) publishRemoteFrame(videoConfig);
              publishRemoteFrame(frame);
            }
          };
          const status = probeScrcpyServer(options.userDataDir);
          if (status.installed && status.serverPath !== null) {
            let dimensions: { width: number; height: number } | undefined;
            try {
              mirror.session = createScrcpyMirrorSession({
                serial, adbPath, serverPath: status.serverPath, maxFps, onFrame,
                ...(maxSize === undefined ? {} : { maxSize }),
                ...(bitRate === undefined ? {} : { bitRate }),
                onCodecMeta: ({ width, height }) => { dimensions = { width, height }; },
              });
              mirror.starting = mirror.session.start();
              await mirror.starting;
              assertAndroidCommandsAllowed();
              if (mirror.cancelled) return { ok: false, error: 'scrcpy-start-cancelled' };
              return { ok: true, mode: 'scrcpy', ...dimensions };
            } catch {
              await mirror.session?.stop();
              mirror.session = undefined;
              assertAndroidCommandsAllowed();
              if (mirror.cancelled) return { ok: false, error: 'scrcpy-start-cancelled' };
            } finally {
              mirror.starting = undefined;
            }
          }
          mirror.fallback = startScreencapFallbackLoop({
            serial, adbPath, onFrame, ...(mirror.remote ? { intervalMs: 1000 / maxFps } : {}),
          });
          return { ok: true, mode: 'screencap-fallback' };
        } finally {
          if (!mirror.cancelled && !mirror.session?.isRunning() && !mirror.fallback?.isRunning()) {
            androidMirrors.delete(serial);
          }
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:scrcpy-stop': async ({ serial }) => {
      await stopAndroidMirrors(serial);
      return { ok: true };
    },
    'android-emulator:scrcpy-input': async ({ serial, input }) => {
      try {
        assertAndroidCommandsAllowed();
        const mirror = androidMirrors.get(serial);
        if (!mirror?.session || mirror.cancelled) return { ok: false, error: 'scrcpy-control-unavailable' };
        mirror.session.sendControl(input);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:apk-inspect': async ({ apkPath }) => {
      try {
        return { ok: true, info: await inspectLocalApk({
          apkPath, sdkPath: androidEmulatorStatus.sdkPath,
        }) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:status': async () => ({ status: await probeEmulatorStatus() }),
    'android-emulator:install': async ({ avdName = DEFAULT_AVD_NAME }) => {
      if (stopped || disposed) return { ok: false, status: androidEmulatorStatus, error: androidEstopError };
      if (androidEmulatorBusy) return { ok: false, status: androidEmulatorStatus, error: 'android-emulator-busy' };
      androidEmulatorBusy = true;
      try {
        const { sdkPath } = await probeEmulatorStatus();
        assertAndroidCommandsAllowed();
        if (sdkPath === null) throw new Error('Android SDK를 찾을 수 없습니다.');
        const installed = await installAndroidEmulator({
          sdkPath, avdName,
          onProgress: ({ step }) => { if (step !== 'done') assertAndroidCommandsAllowed(); },
        });
        const status = stopped || disposed ? androidEmulatorStatus : await probeEmulatorStatus();
        return { ok: true, status, avdName: installed.avdName };
      } catch (error) {
        return { ok: false, status: androidEmulatorStatus, error: error instanceof Error ? error.message : String(error) };
      } finally {
        androidEmulatorBusy = false;
      }
    },
    'android-emulator:start': async ({ avdName = DEFAULT_AVD_NAME }) => {
      try {
        assertAndroidCommandsAllowed();
        const { emulatorPath } = await probeEmulatorStatus();
        assertAndroidCommandsAllowed();
        if (emulatorPath === null) throw new Error('Android 에뮬레이터 실행 파일을 찾을 수 없습니다.');
        const started = startAndroidAvd({ emulatorPath, avdName });
        return { ok: true, pid: started.pid, avdName: started.avdName };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:stop': async ({ serial }) => {
      try {
        assertAndroidCommandsAllowed();
        const { adbPath } = await probeEmulatorStatus();
        assertAndroidCommandsAllowed();
        if (adbPath === null) throw new Error('Android adb 실행 파일을 찾을 수 없습니다.');
        await stopAndroidEmulator({ adbPath, serial });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'android-emulator:install-apk': async ({ serial, apkPath, launchPackage }) => {
      try {
        assertAndroidCommandsAllowed();
        const localApkPath = validateLocalApkPath(apkPath);
        const { adbPath } = await probeEmulatorStatus();
        assertAndroidCommandsAllowed();
        if (adbPath === null) throw new Error('Android adb 실행 파일을 찾을 수 없습니다.');
        const { output } = await installApkToDevice({ adbPath, serial, apkPath: localApkPath });
        if (launchPackage === undefined) return { ok: true, output };
        try {
          assertAndroidCommandsAllowed();
          await launchAndroidApp({ adbPath, serial, packageName: launchPackage });
          return { ok: true, output, launched: true };
        } catch (error) {
          return { ok: false, output, launched: false, error: error instanceof Error ? error.message : String(error) };
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    'plugins:list': async ({ scope, projectId }) => ({
      plugins: (await pluginStore.listPlugins({ scope, projectPath: await pluginProjectPath(projectId) })).map(pluginDto),
    }),
    'plugins:scan-pc': async () => ({
      candidates: (await scanManagedPcPlugins()).map(({ sourcePath: _sourcePath, ...candidate }) => candidate),
    }),
    'plugins:import-pc': async ({ candidateIds, scope, projectId }) => {
      try {
        const projectPath = await pluginProjectPath(projectId);
        const requested = new Set(candidateIds);
        const candidates = (await scanManagedPcPlugins()).filter(candidate => requested.has(candidate.candidateId));
        const imported = (await pluginStore.importFromPc({ candidates, scope, projectPath })).map(pluginDto);
        return { ok: true, imported, skipped: candidateIds.length - imported.length };
      } catch {
        return { ok: false, imported: [], skipped: candidateIds.length, error: 'plugin-import-failed' };
      }
    },
    'plugins:install': async ({ projectId, ...request }) => {
      try {
        const plugin = await pluginStore.installPlugin({ ...request, projectPath: await pluginProjectPath(projectId) });
        return { ok: true, plugin: pluginDto(plugin) };
      } catch {
        return { ok: false, error: 'plugin-install-failed' };
      }
    },
    'plugins:toggle': async ({ projectId, ...request }) => {
      try {
        const plugin = await pluginStore.setPluginEnabled({ ...request, projectPath: await pluginProjectPath(projectId) });
        return { ok: true, plugin: pluginDto(plugin) };
      } catch {
        return { ok: false, error: 'plugin-toggle-failed' };
      }
    },
    'plugins:move-scope': async ({ projectId, ...request }) => {
      try {
        const projectPath = await pluginProjectPath(projectId);
        if (!projectPath) return { ok: false, error: 'project-not-found' };
        const plugin = await pluginStore.movePluginScope({ ...request, projectPath });
        return { ok: true, plugin: pluginDto(plugin) };
      } catch {
        return { ok: false, error: 'plugin-move-failed' };
      }
    },
    'plugins:remove': async ({ projectId, ...request }) => {
      try {
        const { removed } = await pluginStore.removePlugin({ ...request, projectPath: await pluginProjectPath(projectId) });
        return removed ? { ok: true } : { ok: false, error: 'plugin-not-found' };
      } catch {
        return { ok: false, error: 'plugin-remove-failed' };
      }
    },

    'chat:open': request => chat.open(request),
    'chat:history': request => chat.history(request),
    'chat:send': sendUserChat,
    'chat:queued-sync': async ({ projectId, roleKey, items }) => {
      const byRole = queuedChat.get(projectId) ?? new Map();
      byRole.set(roleKey, items);
      queuedChat.set(projectId, byRole);
      safePush('chat:queued-updated', { projectId, roleKey, items });
      return { ok: true, count: items.length };
    },
    'chat:queued-list': async ({ projectId, roleKey }) => {
      const roles = queuedChat.get(projectId);
      const entries = [...(roles ?? [])].filter(([key]) => roleKey === undefined || key === roleKey);
      return { projectId, byRole: Object.fromEntries(entries) };
    },
    'chat:queued-mutate': async request => {
      if (stopped) return { ok: false, error: 'ESTOP_ACTIVE' };
      if (disposed) return { ok: false, error: 'UNAVAILABLE' };
      const { action, itemId, text, attachments } = request;
      const hasAttachments = action !== 'edit' && (attachments?.length ?? 0) > 0;
      if ((action === 'add' || action === 'edit' || action === 'force-send') && !text?.trim() && !hasAttachments) {
        return { ok: false, error: 'TEXT_REQUIRED' };
      }
      if ((action === 'edit' || action === 'remove' || action === 'send-now') && !itemId?.trim()) {
        return { ok: false, error: 'ITEM_ID_REQUIRED' };
      }
      if (active?.project.id !== request.projectId) {
        return { ok: false, error: '메인 PC가 현재 다른 프로젝트를 표시 중입니다. 메인 PC에서 같은 프로젝트를 연 뒤 다시 시도해 주세요.' };
      }
      rendererPush('chat:queued-command', request);
      return { ok: true };
    },
    'chat:interrupt': request => {
      deepSeekTurnMonitor.end(request.sessionId);
      clearHeadSpeaker(request.sessionId);
      return chat.interrupt(request.sessionId);
    },
    'chat:new': request => {
      const live = chat.roleRuntime(request.projectId, request.roleKey);
      if (live?.sessionId) {
        deepSeekTurnMonitor.end(live.sessionId);
        clearHeadSpeaker(live.sessionId);
        injectedPluginContextBySession.delete(live.sessionId);
      }
      return chat.newChat(request);
    },
    'chat:close': request => {
      deepSeekTurnMonitor.end(request.sessionId);
      clearHeadSpeaker(request.sessionId);
      injectedPluginContextBySession.delete(request.sessionId);
      return chat.close(request.sessionId);
    },
    'chat:set-permission-mode': async request => {
      const result = await chat.setPermissionMode(request.sessionId, request.mode);
      const identity = chat.sessionIdentity(request.sessionId);
      // DEC-51: 세션에 적용되면 프로젝트에도 영속 저장(재시작·새 세션·핫스왑 시 유지).
      if (result.ok && identity !== null) {
        const saved = await projects.updatePermissionMode(identity.projectId, request.mode);
        if (!saved.ok) recordError('project.permissionMode', new Error(saved.error ?? '권한 모드 저장 실패'), { projectId: identity.projectId });
        writeAudit({ kind: 'chat', at: nowIso(), action: 'permission-mode', projectId: identity.projectId, mode: request.mode, persisted: saved.ok });
        // DEC-495: 하위 호환 경로도 같은 프로젝트의 다른 실행 중 세션까지 전파해 세션 간 권한 어긋남을 막는다.
        const others = (await chat.setProjectPermissionMode(identity.projectId, request.mode)).failedSessionIds;
        if (others.length > 0) recordError('project.permissionMode.propagate', new Error('일부 세션에 권한 모드를 적용하지 못했습니다.'), { projectId: identity.projectId, failed: others.length });
      }
      return result;
    },
    // DEC-495(C-02 3.6.0): 사용자 클릭 전용(보안 규칙 2). 내부 체이닝·자동 배정·모델 출력 경로에서 호출하지 않는다.
    'project:set-permission-mode': async request => {
      const registered = await projects.find(request.projectId);
      if (registered === null) {
        return { ok: false, project: null, updatedSessionIds: [], failedSessionIds: [], error: '등록된 프로젝트를 찾을 수 없습니다.' };
      }
      const saved = await projects.updatePermissionMode(request.projectId, request.mode, request);
      if (!saved.ok) {
        recordError('project.permissionMode', new Error(saved.error ?? '권한 모드 저장 실패'), { projectId: request.projectId });
        return { ok: false, project: null, updatedSessionIds: [], failedSessionIds: [], error: saved.error ?? '권한 모드를 저장하지 못했습니다.' };
      }
      const { updatedSessionIds, failedSessionIds } = await chat.setProjectPermissionMode(request.projectId, request.mode);
      writeAudit({
        kind: 'chat', at: nowIso(), action: 'project-permission-mode', projectId: request.projectId, mode: request.mode,
        updatedCount: updatedSessionIds.length, failedCount: failedSessionIds.length,
      });
      const project = await refreshRoleSummary(await projects.find(request.projectId));
      return {
        ok: true, project, updatedSessionIds, failedSessionIds,
        error: failedSessionIds.length > 0 ? `${failedSessionIds.length}개 세션에는 즉시 적용하지 못했습니다.` : null,
      };
    },
    'chat:compact': request => chat.compactSession(request.sessionId, request.instructions),
    'chat:commands': async request => chat.getSessionCommands(request.sessionId),
    'computer-use:skydive-confirm': async ({ decision, source = 'user-click' }) => {
      const state = cuGuard.getState();
      if (stopped || disposed) return { ok: false, state: withSkydive(state), reason: 'estop' };
      if (source !== 'user-click' && source !== 'remote-totp') {
        return { ok: false, state: withSkydive(state), reason: 'invalid-origin' };
      }
      if (!skydive) return { ok: false, state: withSkydive(state), reason: 'not-started' };
      if (decision === 'resume-after-override') {
        if (source !== 'user-click') return { ok: false, state: withSkydive(state), reason: 'invalid-origin' };
        if (!skydive.watcher.isTriggered()) return { ok: false, state: withSkydive(state), reason: 'no-human-override' };
        delete skydive.cursorTarget;
        skydive.watcher.acknowledgeAndResume();
        sampleSkydiveCursor();
        const resumed = withSkydive(state);
        options.push('computer-use:state', resumed);
        return { ok: true, state: resumed };
      }
      const result = decision === 'confirm-live'
        ? skydive.controller.confirmLiveOnce(source)
        : skydive.controller.switchMode('fast-diff', source);
      const next = withSkydive(state);
      if (result.ok) options.push('computer-use:state', next);
      return result.ok ? { ok: true, state: next } : { ok: false, state: next, reason: result.reason };
    },
    'computer-use:grant': async request => {
      if (stopped) {
        cuGuard.onEstopActivated();
        return { ok: false, state: cuGuard.getState(), error: 'estop' };
      }
      const identity = chat.sessionIdentity(request.sessionId);
      if (identity === null) return { ok: false, state: cuGuard.getState(), error: 'not-started' };
      const project = await trustedProject(identity.projectId);
      const dept = project === null ? identity.roleKey : department(project, identity.cli, identity);
      if (request.action === 'revoke') {
        const stateBefore = cuGuard.getState();
        if (stateBefore.grant?.sessionId === request.sessionId) {
          const ok = cuGuard.revokeGrant(request.sessionId);
          return { ok, state: cuGuard.getState(), error: ok ? null : 'not-holder' };
        }
        if (stateBefore.holder?.sessionId === request.sessionId) {
          cuGuard.releaseForSession(request.sessionId);
          return { ok: true, state: cuGuard.getState(), error: null };
        }
        return { ok: false, state: cuGuard.getState(), error: 'not-holder' };
      }
      const at = nowIso();
      const lock = cuGuard.tryAcquireLock({
        sessionId: request.sessionId,
        projectId: identity.projectId,
        roleKey: identity.roleKey,
        dept,
        cli: identity.cli,
        acquiredAt: at,
      });
      if (!lock.acquired) {
        if (lock.reason === 'locked-by-other') return { ok: false, state: cuGuard.getState(), error: 'locked' };
        if (lock.reason === 'estop-active') return { ok: false, state: cuGuard.getState(), error: 'estop' };
        return { ok: false, state: cuGuard.getState(), error: 'invalid' };
      }
      const granted = cuGuard.grantOnce({
        sessionId: request.sessionId,
        projectId: identity.projectId,
        roleKey: identity.roleKey,
        dept,
        cli: identity.cli,
        taskId: request.taskId ?? null,
        grantedAt: at,
      }, 'user-click');
      if (!granted.granted) {
        const error = granted.reason === 'estop-active' ? 'estop' : 'invalid';
        return { ok: false, state: cuGuard.getState(), error };
      }
      return { ok: true, state: cuGuard.getState(), error: null };
    },
    'chat:surface-switch': request => chat.switchSurface(request),
    'chat:stage-image': request => stageChatImage(options.userDataDir, request),
    // TASK-135: 원본 경로 첨부(복사 없음). 고른·끌어다 놓은 경로는 `lstat`/`stat`만으로 검사하고, 실제 전송 때 chat:send가 다시 검사한다.
    'chat:pick-attachments': request => pickAndInspectAttachments(options.pickAttachments ?? pickAttachmentsWithElectron, request.mode,
      error => recordError('chat.pick-attachments', error, { mode: request.mode })),
    'chat:inspect-attachments': async request => ({ items: await inspectAttachmentPaths(request.paths) }),
    'chat:undo': request => chat.undo(request),
    'session:create': async (request) => {
      try {
        const cwd = await isAllowedCwd(request.cwd);
        const project = cwd && (await projects.list()).projects.find(entry => pathKey(entry.dirPath) === pathKey(cwd));
        if (!project) throw new Error('등록된 프로젝트 폴더에서만 세션을 시작할 수 있습니다.');
        const response = await chat.createTerminal(project.id, { ...request, cwd: project.dirPath });
        writeAudit({ kind: 'session', at: nowIso(), action: 'create', sessionId: response.sessionId, cli: request.cli, role: request.role });
        return response;
      } catch (error) {
        recordError('session.create', error, { cli: request.cli, role: request.role, cwd: request.cwd });
        throw error;
      }
    },
    'session:kill': (request) => sessions.kill(request.sessionId),
    'model:switch-request': async (request) => {
      try {
        if (chat.modelContext(request.sessionId) !== null) return await models.request(request.sessionId, request.to);
        return await sessions.switchRequest(request);
      } catch (error) {
        recordError('model.switchRequest', error, { sessionId: request.sessionId });
        throw error;
      }
    },
    'queue:list': async () => ({ items: active?.hub.queue() ?? [] }),
    'task:dispatch-confirm': dispatchConfirm,
    'chain:policy-get': async () => policyControl.policyGet(),
    'chain:policy-update': async request => updateChainPolicy(request),
    'preview:list': async request => ({ entries: active?.hub.previews(request.kinds) ?? [] }),
    'preview:read': (request) => readPreviewFile(previewRoots(), request.path),
    'preview:parse-office': async (request): Promise<PreviewOfficeParseResponse> => {
      try {
        const read = await readPreviewFile(previewRoots(), request.path);
        if (!read.ok) {
          if (read.reason === 'not-allowed') return officeParseFail('not-allowed', '허용된 경로가 아닙니다.');
          if (read.reason === 'not-found') return officeParseFail('not-found', '파일을 찾을 수 없습니다.');
          if (read.reason === 'too-large') return officeParseFail('too-large', '파일이 너무 큽니다.');
          if (read.reason === 'unsupported') return officeParseFail('unsupported', '지원하지 않는 오피스 형식입니다.');
          return officeParseFail('not-found', '파일을 읽을 수 없습니다.');
        }
        const ext = path.extname(request.path).toLowerCase();
        if (ext === '.xlsx') {
          const { parseXlsxBuffer } = await import('../preview/office-parsers.js');
          const parsed = parseXlsxBuffer(read.data);
          if (!parsed.ok) return officeParseFail('parse-failed', parsed.error);
          return { ok: true, kind: 'xlsx', sheets: parsed.sheets, totalSheets: parsed.totalSheets };
        }
        if (ext === '.docx') {
          const { parseDocxBuffer } = await import('../preview/office-parsers.js');
          const parsed = parseDocxBuffer(read.data);
          if (!parsed.ok) return officeParseFail('parse-failed', parsed.error);
          return { ok: true, kind: 'docx', blocks: parsed.blocks, truncated: parsed.truncated };
        }
        return officeParseFail('unsupported', '지원하지 않는 오피스 형식입니다.');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return officeParseFail('parse-failed', message.slice(0, 200));
      }
    },
    'preview:open-external': async (request) => {
      // URL은 허브가 감지한 localhost 미리보기 origin만(보안 리뷰 M1).
      const knownOrigins = new Set(
        (active?.hub.previews() ?? []).flatMap((entry) => (entry.source.type === 'localhost' ? [safeOrigin(entry.source.url)] : [])).filter((o): o is string => o !== null),
      );
      const decision = await decideExternalOpen(previewRoots(), request.path, knownOrigins);
      let opened = false;
      if (decision.type === 'url') opened = await options.openExternalUrl(decision.url).then(() => true, () => false);
      else if (decision.type === 'file') opened = (await options.openPath(decision.path).catch(() => 'failed')) === '';
      writeAudit({ kind: 'preview', at: nowIso(), action: 'open-external', ok: opened, reason: decision.type });
      return { opened };
    },
    'preview:show-view': async ({ target, bounds }) =>
      options.getPreviewHost?.()?.show(target, bounds) ?? { ok: false, reason: 'not-wired' },
    'preview:set-bounds': async ({ bounds }) => ({ ok: options.getPreviewHost?.()?.setBounds(bounds) ?? false }),
    'preview:close-view': async () => {
      options.getPreviewHost?.()?.close();
      return { ok: true };
    },
    'hub:work-tree': async ({ projectId }) => {
      const project = await trustedProject(projectId);
      if (project === null) {
        return { ok: false, topics: [], nodes: [], updatedAt: nowIso(), error: '프로젝트 폴더를 확인할 수 없습니다.' };
      }
      return buildWorkTree(project.dirPath);
    },
    'setup:api-key-set': async ({ provider, value }) => setProviderApiKey(provider, value, { mirrorEnv: env }),
    'setup:api-key-clear': async ({ provider }) => clearProviderApiKey(provider, { mirrorEnv: env }),
    'setup:helper-send': request => setupHelper.send(request),
    'setup:helper-abort': async () => setupHelper.abort(),
    'setup:diagnose': () => diagnoseNow(true),
    'setup:install-cli': async (request) => {
      // 이 채널은 사용자가 설치 버튼을 눌렀을 때만 온다(C-02 보안 규칙) → 승인으로 본다.
      const result = await installer.install(request.tool, true);
      if (!result.ok) recordError('setup.install', new Error(result.message), { tool: request.tool });
      writeAudit({ kind: 'setup', at: nowIso(), action: 'install', tool: request.tool, ok: result.ok });
      return result;
    },
    'setup:cancel-install': async ({ tool }) => {
      const cancelled = installer.cancelInstall(tool);
      writeAudit({ kind: 'setup', at: nowIso(), action: 'cancel-install', tool: tool ?? null, ok: cancelled });
      return { ok: true, cancelled };
    },
    'setup:login-cli': async (request) => {
      await refreshResolver();
      const result = await installer.openLogin(request.tool, true);
      if (!result.started) recordError('setup.login', new Error(result.message), { tool: request.tool });
      writeAudit({ kind: 'setup', at: nowIso(), action: 'login', tool: request.tool, ok: result.started });
      return result;
    },
    'project:list': async () => {
      const registered = await projects.listRegistered();
      return { projects: await Promise.all(registered.map(({ roleKeys, kickoffEligible: _kickoffEligible, ...project }) =>
        publicProject(project, roleKeys))) };
    },
    'project:pick-dir': (request) => options.pickDirectory(request.defaultPath),
    'project:inspect-dir': async (request) => {
      if (await rejectSensitiveDir(request.dirPath) !== null) {
        return { hasHub: false, orgPreset: null, roles: null, needsSetup: true };
      }
      const inspected = await inspectProjectDir(request.dirPath);
      return { ...inspected, needsSetup: await needsSetupSession(request.dirPath) };
    },
    'project:create': async (request) => {
      const refused = await rejectSensitiveDir((request as { dirPath?: unknown }).dirPath);
      if (refused !== null) {
        recordError('project.create.sensitive', new Error(refused), { dirPath: String((request as { dirPath?: unknown }).dirPath ?? '') });
        writeAudit({ kind: 'project', at: nowIso(), action: 'create', projectId: null, ok: false });
        return { ok: false, project: null, error: `${refused} [로그: ${errorLog.filePath}]` };
      }
      const result = await projects.create(request);
      if (result.ok && request.plans !== undefined) {
        const currentSettings = (await settings.read()).settings;
        const baselinePlans = resolveGlobalPlansFromQuota(latestPlanQuota, currentSettings);
        const nextOverrides = computeWizardPlanOverrides(request.plans, baselinePlans, currentSettings.planOverrides);
        if (nextOverrides !== null) {
          const updated = await settings.update({ patch: { planOverrides: nextOverrides } });
          if (updated.ok) runEffect('org.plans', observeOrgPlans());
          else recordError('project.create.planOverrides', new Error(updated.error ?? 'unknown'), { projectId: result.project?.id ?? null });
        }
      }
      const project = result.ok ? await refreshRoleSummary(result.project) : null;
      if (project !== null) await activate(project);
      else if (!result.ok) recordError('project.create.result', new Error(result.error ?? 'unknown'), { dirPath: String((request as { dirPath?: unknown }).dirPath ?? '') });
      writeAudit({ kind: 'project', at: nowIso(), action: 'create', projectId: result.project?.id ?? null, ok: result.ok });
      return result.ok ? { ...result, project } : { ...result, error: `${result.error ?? '프로젝트 생성 실패'} [로그: ${errorLog.filePath}]` };
    },
    'project:open': async (request) => {
      const refused = await rejectSensitiveDir(request.dirPath);
      if (refused !== null) {
        recordError('project.open.sensitive', new Error(refused), { dirPath: request.dirPath });
        writeAudit({ kind: 'project', at: nowIso(), action: 'open', projectId: null, ok: false });
        return { ok: false, project: null, error: `${refused} [로그: ${errorLog.filePath}]` };
      }
      const result = await projects.open(request.dirPath);
      const project = result.ok ? await refreshRoleSummary(result.project) : null;
      if (project !== null) await activate(project);
      else if (!result.ok) recordError('project.open.result', new Error(result.error ?? 'unknown'), { dirPath: request.dirPath });
      writeAudit({ kind: 'project', at: nowIso(), action: 'open', projectId: result.project?.id ?? null, ok: result.ok });
      return result.ok ? { ...result, project } : { ...result, error: `${result.error ?? '프로젝트 열기 실패'} [로그: ${errorLog.filePath}]` };
    },
    'project:rules-read': projectActions.readRules,
    'project:rules-write': projectActions.writeRules,
    'project:plans-update': async request => {
      const result = await projectActions.updatePlans(request);
      return { ...result, project: await refreshRoleSummary(result.project) };
    },
    'project:roles-update': changeRoles,
    'project:role-proposal-decide': decideRole,
    // TASK-178: 사용자 클릭에서만 들어온다(C-02 보안 규칙 2). 메인 내부 체이닝·자동 배정은 `restructure.apply`를 부르지 않는다.
    'project:restructure-apply': async request => {
      if (request.proposalId !== undefined) {
        if (request.action === 'cancel') {
          restructureMcpSnapshots.delete(request.proposalId);
        } else {
          const proj = await projects.find(request.projectId);
          if (proj !== null) {
            const pending = await readRoleProposals(proj.dirPath).catch(() => []);
            const target = pending.find(item => item.proposalId === request.proposalId);
            if (target?.mcpServerIds !== undefined && target.mcpServerIds.length > 0) {
              restructureMcpSnapshots.set(request.proposalId, {
                serverIds: [...target.mcpServerIds],
                ...(target.role.dept === undefined ? {} : { proposalDept: target.role.dept }),
              });
            } else {
              restructureMcpSnapshots.delete(request.proposalId);
            }
          }
        }
      }
      return restructure.apply(request);
    },
    'project:export-pick-dest': async ({ projectId }) => {
      const project = await projects.readTransferRecord(projectId);
      return project && options.pickExportDest ? options.pickExportDest(project.name) : { canceled: true, filePath: null };
    },
    'project:export': request => serializeProjectEdit(request.projectId, async () => {
      try {
        if (await trustedProject(request.projectId) === null) return { ok: false, error: '등록된 프로젝트를 확인할 수 없습니다.' };
        await Promise.all([store.flush(), dispatchQueue.flushSave()]);
        return await exportProjectBundle(request, {
          userDataDir: options.userDataDir, appVersion: resolveAppVersion(), projects, push: pushTransfer,
          unlist: async project => {
            const result = await projects.deleteProject(
              { projectId: project.id, mode: 'unlist', confirmName: project.name },
              closeProjectSessions, async () => undefined,
            );
            if (result.ok) cleanupUnlistedProject(project.id);
            return result;
          },
        });
      } finally { removingProjects.delete(request.projectId); }
    }),
    'project:import-pick-file': () => options.pickImportFile?.() ?? Promise.resolve({ canceled: true, filePath: null }),
    'project:import-inspect': request => inspectProjectBundle(request, projects),
    'project:import': request => importProjectBundle(request, {
      userDataDir: options.userDataDir, projects, push: pushTransfer,
      allowDestination: async destination => await rejectSensitiveDir(destination) === null,
      restoreTransaction: restoreTransferState,
    }),
    'project:delete': request => serializeProjectEdit(request.projectId, async () => {
      try {
        const result = await projectActions.deleteProject(request);
        if (result.ok) cleanupUnlistedProject(request.projectId);
        return result;
      } finally {
        removingProjects.delete(request.projectId);
      }
    }),
    // DEC-505(C-02 3.7.0): 읽기 전용 동적 모델 카탈로그. forceRefresh는 agy models 재조회, 그 외는 캐시 스냅샷.
    'model:catalog': async request => {
      if (request.forceRefresh === true && !stopped && !disposed) {
        return dynamicModelCatalog.refreshAllProviders();
      }
      return dynamicModelCatalog.getSnapshot();
    },
    'quota:probe': request => probeQuota(request.forceRefresh === true),
    'settings:global-read': () => settings.read(),
    'remote-approval:totp-status': async () => totp.status(),
    'remote-approval:totp-begin': async () => totp.begin(),
    'remote-approval:totp-confirm': async ({ code }) => totp.confirm(code),
    'remote-approval:totp-reset': async () => {
      const reset = totp.reset();
      if (reset.ok) totpSession.clear();
      return reset;
    },
    'settings:global-update': request => queueSettingsWrite(async () => {
      const dev = request.patch.developerMode;
      if (dev !== undefined) {
        const current = (await settings.read()).settings;
        const reject = (error: string) => ({ ok: false, settings: current, error });
        const exceptionIds = new Set<string>();
        const exceptionKeys = new Set<string>();
        const projectIds = new Set<string>();
        const exceptionKey = (projectId: string, kind: string, normalizedPattern: string) =>
          JSON.stringify([projectId, kind, normalizedPattern.toLowerCase()]);
        const existing = new Set((current.developerMode?.policyExceptions ?? []).flatMap(exception => {
          const validation = validateDevModeException(exception);
          return validation.ok ? [exceptionKey(exception.projectId, exception.kind, validation.normalizedPattern)] : [];
        }));
        for (const exception of dev.policyExceptions ?? []) {
          const validation = validateDevModeException(exception);
          if (!validation.ok) return reject(validation.error);
          const key = exceptionKey(exception.projectId, exception.kind, validation.normalizedPattern);
          if (exceptionIds.has(exception.id) || exceptionKeys.has(key)) return reject('중복 예외 규칙입니다.');
          if (dev.enabled !== true && !existing.has(key)) return reject('개발자 모드가 꺼져 있어 예외 규칙을 추가할 수 없습니다.');
          exceptionIds.add(exception.id);
          exceptionKeys.add(key);
          projectIds.add(exception.projectId);
        }
        for (const projectId of projectIds) {
          if (await trustedProject(projectId) === null) return reject('등록된 프로젝트를 찾을 수 없습니다.');
        }
        for (const [cli, override] of Object.entries(dev.cliOverrides ?? {})) {
          const validation = validateDevModeCliOverride(cli, override);
          if (!validation.ok) return { ok: false, settings: (await settings.read()).settings, error: validation.error };
        }
        if ((stopped || disposed) && dev.policyExceptions?.length) {
          return { ok: false, settings: (await settings.read()).settings, error: 'E-STOP 중에는 예외 규칙을 저장할 수 없습니다.' };
        }
      }
      const nextRemote = request.patch.remoteApproval;
      const activatesTotp = nextRemote?.secondFactor === 'totp'
        && (remoteApprovalSettings?.secondFactor !== 'totp' || (nextRemote.enabled && !remoteApprovalSettings.enabled));
      if (activatesTotp && !totp.status().enrolled) {
        return { ok: false, settings: (await settings.read()).settings, error: 'Google OTP를 먼저 등록하세요.' };
      }
      const result = await settings.update(request);
      if (result.ok) {
        const next = result.settings.remoteApproval;
        for (const userId of remoteApprovalSettings?.allowedUserIds ?? []) {
          if (!next?.allowedUserIds.includes(userId)) totpSession.revoke(userId);
        }
        remoteApprovalSettings = next;
        const claudeModeChanged = apiTokenModes?.claude !== result.settings.apiTokenModes?.claude;
        apiTokenModes = result.settings.apiTokenModes;
        if (claudeModeChanged) runEffect('chat.claude-api-mode', chat.resetIdleSessionsForCli('claude'));
        developerMode = result.settings.developerMode;
        computerUseSettings = result.settings.computerUse; // TASK-185: 다음에 만드는 세션부터 적용된다(이미 떠 있는 세션의 인자는 바뀌지 않는다)
        currentLocalAiSettings = result.settings.localAi; // TASK-499: 다음에 만드는 Body 세션부터 local_ai_helper MCP가 적용된다
        currentSafetyClassifierEnabled = result.settings.safetyClassifierEnabled !== false;
        currentClaudeCodeMode = result.settings.claudeCodeMode === true;
        currentDeepResearchMode = result.settings.deepResearchMode === true;
      }
      if (result.ok) runEffect('org.plans', observeOrgPlans()); // TASK-106: 요금제(`fallbackPlans`·`planOverrides`)가 바뀌면 이력에 남긴다
      if (result.ok && dev !== undefined) {
        await audit.write({ kind: 'project', at: nowIso(), action: 'dev-mode-update', ok: true });
      }
      return result;
    }),
    'activity:summary': request => activity.summary(request),
    'project:bg-status': async () => ({ projects: backgroundStatus() }),
    'role:failover-state': async request => ({ roles: await failover.list(request.projectId) }),
    'role:failover-trigger': request => failover.trigger(request),
    'role:failover-return': request => failover.returnRole(request),
    // TASK-180: 사용자 클릭(렌더러)에서만 온다. `force`는 정확히 `true`일 때만 강제 종료로 친다.
    'app:shutdown-start': async request => {
      // 조직 개편이 역할 구성을 바꾸는 동안(동결)에는 종료 흐름을 열지 않는다 — `before-quit`의 동결 가드와 같은 우선순위(TASK-178).
      if (restructure.isAnyFrozen()) return { ok: false, started: false, progress: shutdownController.getProgress() };
      const { started, progress } = shutdownController.start(request?.force === true);
      if (started) setupHelper.abort();
      return { ok: true, started, progress };
    },
    'app:shutdown-cancel': async () => {
      const result = shutdownController.cancel();
      return result.ok ? { ok: true, progress: result.progress } : { ok: false, reason: result.reason, progress: result.progress };
    },
    'app:update-state': async () => ({ state: toUpdatePayload(updaterService.getState()) }),
    'app:update-check': async () => ({ state: toUpdatePayload(await updaterService.checkForUpdates()) }),
    'app:update-download': async () => ({ state: toUpdatePayload(await updaterService.downloadUpdate()) }),
    'app:update-install': async () => {
      const result = await updaterService.installUpdate();
      return { ok: result.ok, state: toUpdatePayload(updaterService.getState()) };
    },
    'setup-session:recommend': request => setupHost.recommend(request.plans),
    'setup-session:state': request => setupHost.state(request.projectId),
    'setup-session:action': request => setupHost.action(request),
    'mcp-toolbox:state': async () => {
      mcpToolboxState = await mcpToolboxStore.readState();
      return { state: mcpToolboxView(mcpToolboxState) };
    },
    'mcp-toolbox:set-enabled': async (request) => {
      const result = await mcpToolboxStore.setServerEnabled(request.serverId, request.enabled);
      mcpToolboxState = result.state;
      return { ok: result.ok, state: mcpToolboxView(result.state), error: result.error };
    },
    'mcp-toolbox:add-custom': async (request) => {
      const spec: CustomServerSpec = {
        id: request.id,
        command: request.command,
        args: [...request.args],
        requiredEnv: request.requiredEnv === undefined ? [] : [...request.requiredEnv],
        hasWriteTools: request.hasWriteTools === true,
      };
      const result = await mcpToolboxStore.addCustomServer(spec);
      mcpToolboxState = result.state;
      return { ok: result.ok, state: mcpToolboxView(result.state), error: result.error };
    },
    'mcp-toolbox:remove-custom': async (request) => {
      const result = await mcpToolboxStore.removeCustomServer(request.id);
      mcpToolboxState = result.state;
      return { ok: result.ok, state: mcpToolboxView(result.state), error: result.error };
    },
    'mcp-toolbox:set-role-bindings': async (request) => {
      const result = await mcpToolboxStore.setRoleBindings(request.projectId, request.roleKey, request.serverIds);
      mcpToolboxState = result.state;
      return { ok: result.ok, state: mcpToolboxView(result.state), error: result.error };
    },
    'mcp-toolbox:test-connection': async (request) => {
      mcpToolboxState = await mcpToolboxStore.readState();
      return testMcpServerConnection({
        serverId: request.serverId,
        state: mcpToolboxState,
        env: process.env,
        estop: stopped || disposed,
        cwd: active?.project.dirPath ?? options.userDataDir,
        localVerify: localVerifyFor(active?.project.dirPath),
        platform,
        comSpec,
        killTree,
      });
    },
    'chat:send-mention': request => sendUserMention(request),
    'shell:run-code-block': async request => {
      const project = await trustedProject(request.projectId);
      if (project === null) {
        return {
          ok: false as const,
          runId: request.runId,
          blocked: true as const,
          reason: 'project-not-found',
          error: '프로젝트를 찾을 수 없습니다.',
        };
      }
      const result = await codeBlockRunner.run({
        runId: request.runId,
        language: request.language,
        code: request.code,
        workspaceRoot: project.dirPath,
        ...(request.confirmedHighRisk === undefined ? {} : { confirmedHighRisk: request.confirmedHighRisk }),
      });
      return { ...result, runId: request.runId };
    },
    'shell:abort-code-block': async request => {
      await codeBlockRunner.abort(request.runId);
      return { ok: true };
    },
    'dev-mode:diagnostics': async () => {
      const dev = (await settings.read()).settings.developerMode;
      return buildDevModeDiagnostics({
        enabled: dev?.enabled === true,
        activePreviewViews: options.getPreviewHost?.()?.activeViewCount?.() ?? 0,
        policyExceptionCount: dev?.policyExceptions?.length ?? 0,
        cliOverrideCount: Object.keys(dev?.cliOverrides ?? {}).length,
        errorLogPath: errorLog.filePath,
        auditLogPath,
        nowIso: nowIso(),
      });
    },
    'dev-mode:reset-defaults': () => queueSettingsWrite(async () => {
      const updated = await settings.update({ patch: { developerMode: resetDevModeDefaults() } });
      if (updated.ok) developerMode = updated.settings.developerMode;
      await audit.write({ kind: 'project', at: nowIso(), action: 'dev-mode-reset', ok: updated.ok });
      return { ok: updated.ok, settings: updated.settings, error: updated.error };
    }),
    'dev-mode:apply-exception': request => queueSettingsWrite(async () => {
      const current = (await settings.read()).settings;
      const project = !stopped && !disposed ? await trustedProject(request.projectId.trim()) : null;
      const applied = stopped || disposed
        ? { ok: false, settings: current, exception: null, error: 'E-STOP 중에는 예외 규칙을 적용할 수 없습니다.' }
        : project === null
          ? { ok: false, settings: current, exception: null, error: '등록된 프로젝트를 찾을 수 없습니다.' }
          : applyDevModeException(current, request, nowIso());
      const result = applied.ok
        ? await settings.update({ patch: { developerMode: applied.settings.developerMode } })
        : applied;
      if (result.ok) developerMode = result.settings.developerMode;
      await audit.write({ kind: 'project', at: nowIso(), action: 'dev-mode-apply-exception', ok: result.ok });
      return { ok: result.ok, settings: result.settings, error: result.error, exception: result.ok ? applied.exception : null };
    }),
    'drive-backup:scan': async request => {
      const project = await trustedProject(request.projectId);
      if (!project) return { ok: false, files: [], totalBytes: 0, skippedSecrets: 0, error: '등록된 프로젝트를 찾을 수 없습니다.' };
      const config = (await settings.read()).settings.driveBackup;
      return (await driveBackup()).service.scanLargeFiles({
        workspaceRoot: project.dirPath, includePaths: request.includePaths,
        minFileSizeMb: request.minFileSizeMb ?? config?.minFileSizeMb, excludePatterns: config?.excludePatterns,
      });
    },
    'drive-backup:run': async request => {
      const project = await trustedProject(request.projectId);
      const config = (await settings.read()).settings.driveBackup;
      const result = project && config?.enabled
        ? await (await driveBackup()).service.runBackup({ ...request, workspaceRoot: project.dirPath, settings: config })
        : { ok: false, backedUpCount: 0, deduplicatedCount: 0, totalBytes: 0, targetSummary: '', record: null,
          error: project ? '드라이브 백업이 비활성화되어 있습니다.' : '등록된 프로젝트를 찾을 수 없습니다.' };
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-run', ok: result.ok });
      return result;
    },
    'drive-backup:list': async request => {
      const project = await trustedProject(request.projectId);
      if (!project) return { ok: false, records: [], hasGoogleToken: false, encryptionAvailable: false,
        error: '등록된 프로젝트를 찾을 수 없습니다.' };
      const config = (await settings.read()).settings.driveBackup;
      const { service, tokenStore } = await driveBackup();
      if (config && (config.mode !== 'local-folder' || config.localFolderPath)) {
        return service.listBackups({ ...request, workspaceRoot: project.dirPath, settings: config });
      }
      return { ok: true, records: [], hasGoogleToken: tokenStore.hasToken(),
        encryptionAvailable: tokenStore.encryptionAvailable(), error: null };
    },
    'drive-backup:restore': async request => {
      const project = await trustedProject(request.projectId);
      const config = (await settings.read()).settings.driveBackup;
      const result = project && config?.enabled
        ? await (await driveBackup()).service.restoreBackup({ ...request, workspaceRoot: project.dirPath, settings: config })
        : { ok: false, restoredPath: null, verifiedSha256: false,
          error: project ? '드라이브 백업이 비활성화되어 있습니다.' : '등록된 프로젝트를 찾을 수 없습니다.' };
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-restore', ok: result.ok });
      return result;
    },
    'drive-backup:set-google-token': async request => {
      const { tokenStore } = await driveBackup();
      const ok = tokenStore.save(request);
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-set-google-token', ok });
      return { ok, hasToken: tokenStore.hasToken(), error: ok ? null : 'Google 인증 정보를 암호화 저장할 수 없습니다.' };
    },
    'drive-backup:clear-google-token': async () => {
      const ok = (await driveBackup()).tokenStore.clear();
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-clear-google-token', ok });
      return { ok };
    },
    'local-ai:probe': async (request) => {
      try {
        const current = (await settings.read()).settings.localAi;
        const endpoints: LocalAiEndpoint[] = [
          { kind: 'ollama', url: 'http://127.0.0.1:11434' },
          { kind: 'lmstudio', url: 'http://127.0.0.1:1234' },
        ];
        const seen = new Set(endpoints.map((ep) => ep.url.replace(/\/$/, '')));
        const appendCustom = (rawUrl: string | undefined, kind: LocalAiEndpoint['kind']) => {
          if (!rawUrl) return;
          const trimmed = rawUrl.trim().replace(/\/$/, '');
          if (trimmed === '' || seen.has(trimmed)) return;
          try {
            validateLocalAiEndpoint(trimmed);
            seen.add(trimmed);
            endpoints.push({ kind, url: trimmed });
          } catch {
            // 잘못된 URL은 무시한다(가드에서 이미 차단되지만 설정 폴백 안전망 유지).
          }
        };
        appendCustom(request.customBaseUrl, request.customBaseUrl && current?.baseUrl.replace(/\/$/, '') === request.customBaseUrl.trim().replace(/\/$/, '') ? current.provider : 'openai-compatible');
        appendCustom(current?.baseUrl, current?.provider ?? 'openai-compatible');
        const probed = await probeLocalAiServers({
          endpoints,
          ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
        });
        return {
          endpoints: probed.map((item, idx) => ({
            kind: item.kind,
            baseUrl: endpoints[idx]?.url ?? '',
            reachable: item.reachable,
            models: item.models.map((m) => (m.size === undefined ? { id: m.id } : { id: m.id, size: m.size })),
            ...(item.error === undefined ? {} : { error: item.error }),
          })),
        };
      } catch (error) {
        recordError('local-ai.probe', error);
        return { endpoints: [] };
      }
    },
  };

  const send: SendHandlers = {
    'chat:approval-decide': payload => {
      const identity = chat.sessionIdentity(payload.sessionId);
      runEffect('chat.approval', (async () => {
        if (await chat.decideApproval(payload.sessionId, payload.approvalId, payload.decision, 'user-click') && identity !== null) {
          await recordApproval(identity);
        }
      })());
    },
    'session:input': (payload) => sessions.input(payload),
    'session:resize': (payload) => sessions.resize(payload),
    'session:ack': (payload) => sessions.ack(payload),
    'model:switch-decide': payload => {
      void models.decide(payload.switchId, payload.approve).then(handled => {
        if (!handled) return sessions.switchDecide(payload);
      }).catch(() => undefined);
    },
    'gate:decide': payload => {
      decideGate(payload.gateId, payload.choice);
    },
    'chain:estop': payload => stopChains(payload.active),
  };

  if (hostSnapshot?.enabled) {
    try {
      await startRemoteHost(hostSnapshot);
    } catch {
      remoteHostError = 'remote-host-start-failed';
      notifyRemoteHost();
    }
  }

  return {
    handlers: { invoke, send },
    previewRoots,
    errorLogPath: errorLog.filePath,
    recordError,
    probeQuota,
    readGlobalTheme: async () => (await settings.read()).settings.theme,
    /** TASK-118 임시 장치(DEC-133·DEC-139): 원격 승인 서비스. 전송 수단(후속 작업)이 요청을 열고 결정을 전달한다. */
    remoteApproval,
    /** TASK-178(Q-32): 어느 프로젝트든 조직 개편이 실행 중(동결)이면 true — `index.ts`의 `before-quit`가 종료를 보류하는 데 쓴다. */
    isRestructureFrozen: (): boolean => restructure.isAnyFrozen(),
    /** TASK-357 (DEC-505): C-02 3.7.0 `model:catalog` 연결용 스냅샷. */
    getDynamicModelCatalogSnapshot: () => dynamicModelCatalog.getSnapshot(),
    /** 첫 모델 목록 조회. 창 로드가 끝난 뒤 불러 CLI 실행이 첫 화면과 겹치지 않게 한다. */
    scheduleModelCatalogRefresh(): void {
      if (disposed) return;
      clearTimeout(modelCatalogStartTimer);
      modelCatalogStartTimer = setTimeout(refreshModelCatalog, MODEL_CATALOG_START_DELAY_MS);
      modelCatalogStartTimer.unref();
    },
    /**
     * TASK-180(Q-27:2): 안전 종료. 창 닫기·`before-quit`가 `start(false)`로 흐름을 열고, 사용자가 모달에서 취소/강제 종료를 고른다(IPC와 같은 컨트롤러).
     * 내부(체이닝·자동 배정) 호출처는 두지 않는다.
     */
    shutdown: {
      start: (force = false) => shutdownController.start(force),
      cancel: () => shutdownController.cancel(),
      isActive: (): boolean => shutdownController.isActive(),
      hasActiveSessions: (): boolean => shutdownController.hasActiveSessions(),
    },
    /** 모든 프로젝트의 워처·세션과 기록 대기열을 닫는다(여러 번 불러도 한 번만 돈다). */
    dispose: disposeServices,
  };
}

export type AppServices = Awaited<ReturnType<typeof createAppServices>>;
