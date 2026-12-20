import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { CliId } from '../../../contracts/cli-adapter';
import type { AiId, HubEvent, SessionState } from '../../../contracts/hub-events';
import type { FailoverQuotaSnapshots } from '../failover/candidate-ranker';
import {
  createHeadChatBridge,
  HEAD_CHAT_BUSY_MESSAGE,
  HEAD_CHAT_DISCORD_BUSY_MESSAGE,
  HEAD_CHAT_PC_BUSY_MESSAGE,
  HEAD_CHAT_TRUNCATION,
  parseDiscordCallMarker,
  resolveProjectApprovalChannel,
  resolveProjectChatChannel,
} from '../remote-approval/discord/head-chat-bridge';
import { createDriveBackupService, createDriveTokenStore } from '../drive-backup';
import type { AppUpdateStatePayload, AwayModeSettings, GateChoice, GateOpenedPayload, GlobalAppSettings, IpcEventChannel, IpcEventMap, ModelSwitchStatePayload, PersonalPlansConfig, PreviewOfficeParseResponse, ProjectBackgroundStatus, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import { createAwayMonitor, type AwayPowerMonitor } from '../away/away-monitor';
import { appendHandoverLog, createHeadFailoverStateStore, HEAD_SNAPSHOT_DIR_NAME, loadHeadSnapshot, RoleFailoverService, saveHeadSnapshot, type HeadAppSnapshot } from '../failover';
import { createSafetyClassifier } from '../failover/safety-classifier';
import { createCliSafetyClassifierRunner, listAvailableClassifierClis } from '../failover/safety-classifier-runner';
import { AI_TO_CLI, AUTO_DISPATCH_DEPT_FALLBACK_ACTION, INITIAL_SCAN_MS, planAutoDispatch, taskDepartmentFor, type TaskIssuedEvent } from './auto-dispatch';
import type { ChatSessionIdentity } from '../chat/chat-service';
import { createDispatchLedger } from './dispatch-ledger';
import { createReviewQueue, type ActiveHeadTarget } from './review-queue';
import { createAwayNotice } from './away-notice';
import { hubReplayStorage, openHubReplayCursor } from './hub-replay-cursor';
import { createReportReminder } from './report-reminder';
import { createChoiceMarkerGuard, type ChoiceGuardIdentity } from './choice-marker-guard'; // TASK-117 임시 장치(DEC-135)
import { createRemoteApprovalService, createTotpStore, extractDiscordNotices, extractUserChoiceBlock, type UnifiedItem } from '../remote-approval';
import { createTotpSession } from '../remote-approval/totp-session';
import { createDiscordRemote, takeDiscordBotToken } from '../remote-approval/discord'; // TASK-119 임시 장치(DEC-147·DEC-149)
import { createDiscordRest, maskSecrets } from '../remote-approval/discord/rest';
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
  buildMainProgressReportRequest, buildProgressAutoResumePrompt, createProgressReportRelay,
} from '../chat/progress-report-relay';
import { createDynamicModelCatalog } from '../models/dynamic-catalog';
import { evaluateInboundMessage } from '../chat/inbound-policy';
import { ChatStore } from '../chat-store';
import { evaluatePreflight, watchHub } from '../hub-watcher';
import { precheckReport } from '../hub-watcher/report-precheck';
import { runRollingArchive } from '../hub-watcher/rolling-archive';
import { taskRejectionCodeFromDetail } from '../hub-watcher/task-parser';
import { buildChildEnv, getPathValue } from '../pty/env';
import { createTaskkillTreeKiller } from '../pty/kill-tree';
import { detectApiKeys, isApiTokenFallbackAvailable } from '../protocol/core/api-token-env';
import { createDefaultTreeKiller } from '../protocol/core/process-runner';
import { nodePtySpawn } from '../pty/node-pty-spawn';
import { readRegistryPathDirs } from '../pty/registry-path';
import { createExecutableResolver } from '../pty/resolve';
import { resolveComSpec, system32Path, windowsBuild } from '../pty/runtime';
import { PtySessionManager } from '../pty/session-manager';
import type { ExecFileLike } from '../pty/types';
import { decideExternalOpen } from '../preview/open-external';
import { parseDocxBuffer, parseXlsxBuffer } from '../preview/office-parsers';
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
import { createOverloadDetector } from '../org/overload-detector';
import { createUpdaterService, type FetchLike, type SpawnLike, type UpdateState } from '../updater';
import { createSetupSessionHost } from './setup-session-host';
import { createProjectActions } from '../projects/project-actions';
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
import { probeAllCliQuotas } from '../protocol/quota-probe';
import { probeDeepSeekQuota } from '../quota/deepseek-quota';
import { probeGrokQuota } from '../protocol/quota-probe';
import { GROK_EXECUTABLE_NAMES } from '../chat/driver-factory';
import { resolveProvider } from '../deepseek';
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
import { createDispatchQueue, dispatchQueueStorage } from './dispatch-queue';
import { preflightWithContracts, schedulePreflightRetry } from './dispatch-preflight';
import type { InvokeHandlers, SendHandlers } from './guard';
import { createHubProjection } from './hub-projection';
import { isSensitiveProjectDir, type SensitiveDirEnv } from './project-guard';
import { createQuotaService } from './quota-service';
import { createSessionService } from './session-service';
import { createSetupHost, type HostExec, type HostSpawn } from './setup-host';
import { createChatHeadBridge, createChatSessionControl, createShutdownController, loadResumeEvidenceSync } from '../shutdown'; // TASK-180(Q-27:2)
import { DEFAULT_RESUME_SIDECAR_PATH } from '../shutdown/types';
import { parseResumeSidecar } from '../shutdown/resume-sidecar';
import { combineRestartHandover, formatResumeHandover, mergeResumeTargets, type ResumeTarget } from '../restart/resume-targets';
import { collectResumeDispatchJobs, runResumeDispatchSubmissions } from '../chat/resume-dispatch';
import { setComputerUseEstopFile, writeClaudeDesktopMcpConfig } from '../computer-use/config'; // TASK-185(DEC-264): 가벼운 설정 모듈만(MCP 서버·윈도 백엔드는 불러오지 않는다)
import { createComputerUseControlGuard } from '../computer-use/control-guard';
import { ESTOP_ENV, LEASE_ENV, LEASE_SESSION_ENV } from '../computer-use/types';
import { takeUpdateToken } from '../updater/service';
const TASK_START_PATTERN = /^\s*(TASK-\d{3}(?:-(?:R|H)\d+)?)\s*(?:진행해|시작해|수행해)/;

/**
 * 메인 프로세스 서비스 조립(TASK-019 REQ-1). Electron 객체(창·대화상자·shell)는 index.ts가 주입한다.
 * - 세션: ChatService와 보조 터미널의 PtySessionManager
 * - 프로젝트: userData/projects.json, 열기·생성 시 허브 워처 → 투영 → 체이닝 엔진
 * - 설치: 호스트 러너(허용 명령만) + 번들 MinGit 우선 진단
 * - 감사: userData/audit.jsonl(메타데이터만)
 */

export type PushFn = <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;

export interface AppServicesOptions {
  readonly awayPower?: AwayPowerMonitor;
  readonly userDataDir: string;
  readonly resourcesPath: string;
  readonly push: PushFn;
  readonly showNotification?: (title: string, body: string) => void;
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

const runVersionOnce: VersionRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: VERSION_PROBE_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve(versionExecResultFromCallback(error, stdout, stderr));
    });
  });
/** 어댑터는 probeVersion에서 재시도한다. Grok 공장 경로는 같은 실행기에 재시도를 씌운다. */
const runVersion: VersionRunner = withVersionProbeRetry(runVersionOnce);

/** 설치·버전 확인용: 셸 없이, 숨김 창, 시간 제한. stdout+stderr를 합쳐 돌려준다. */
const hostExec: HostExec = (file, args, options) =>
  new Promise((resolve) => {
    execFile(file, [...args], { timeout: options.timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: `${stdout}${stderr}` });
    });
  });

/** 로그인: 보이는 새 콘솔(detached)로 띄우고 기다리지 않는다. 셸 없음. */
const spawnDetached: HostSpawn = (file, args, cwd) =>
  new Promise((resolve) => {
    try {
      const child = spawn(file, [...args], { cwd, detached: true, stdio: 'ignore', windowsHide: false, shell: false });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });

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
  // TASK-119 임시 장치: 디스코드 봇 토큰은 여기서 한 번 읽고 환경에서 지운다(아래에서 만드는 자식 프로세스 환경 `env`가 물려받지 못하게 가장 먼저).
  const discordToken = takeDiscordBotToken(process.env);
  // SEC-107: 업데이트 토큰도 여기서 한 번 읽고 환경에서 지워 자식 프로세스 상속을 차단한다.
  const updateToken = takeUpdateToken(process.env);
  const platform = process.platform;
  const registryDirs = platform === 'win32' ? await readRegistryPathDirs(execFileText, process.env, system32Path(process.env, 'reg.exe')).catch(() => []) : [];
  const env = buildChildEnv(process.env, registryDirs, platform);
  const pathExt = platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD') : '';
  let resolver = createExecutableResolver(getPathValue(env, platform).split(path.delimiter), isFile, pathExt);
  /** 설치 직후 새 PATH(레지스트리)를 다시 읽어 실행 파일 탐색을 갱신한다. */
  async function refreshResolver(): Promise<void> {
    if (platform !== 'win32') return;
    const dirs = await readRegistryPathDirs(execFileText, process.env, system32Path(process.env, 'reg.exe')).catch(() => registryDirs);
    resolver = createExecutableResolver(getPathValue(buildChildEnv(process.env, dirs, platform), platform).split(path.delimiter), isFile, pathExt);
  }
  const resolveExecutable = (name: string) => resolver(name);
  const comSpec = resolveComSpec(env);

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
  const dispatchLedger = createDispatchLedger({
    userDataDir: options.userDataDir,
    onUnreadable: error => recordError('dispatch.ledger', error),
  });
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
  const settings = createGlobalSettings({
    userDataDir: options.userDataDir,
    onThemeChanged: options.onGlobalThemeChanged,
    onAwayModeChanged: next => {
      const previous = awayMode;
      awayMode = next;
      if (next.active !== true) awayHeadProgressTurns.clear();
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
  const activity = createActivityStore({ userDataDir: options.userDataDir });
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
        publishModelSwitch(state, async approve => {
          if (!sessions.list().some(session => session.id === state.sessionId && session.state !== 'EXITED')) return false;
          await sessions.switchDecide({ switchId: state.switchId, approve });
          return true;
        });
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
  const store = new ChatStore(options.userDataDir);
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
  const localVerifyEntryPath = path.resolve(__dirname, '../mcp-toolbox/local-verify-entry.js').replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
  const mcpToolboxStore = createMcpToolboxStore({
    userDataDir: options.userDataDir,
    onError: (scope, error) => recordError(scope, error),
  });
  let mcpToolboxState: McpToolboxState = emptyMcpToolboxState();
  /** E-STOP 표식 쓰기는 순서대로 한 줄로 처리한다(켬/끔이 뒤바뀌어 마지막 상태와 어긋나지 않게). */
  let estopWrites: Promise<void> = Promise.resolve();
  let activeCuGrantCardKey: string | null = null;
  const cuGuard = createComputerUseControlGuard({
    isEstopActive: () => stopped || disposed,
    onStateChange: (state) => {
      if (disposed) return;
      options.push('computer-use:state', state);
      if (state.active === true && state.grant === null && state.holder !== null) {
        const holder = state.holder;
        const key = 'cu-grant:' + holder.sessionId + ':' + holder.acquiredAt;
        if (activeCuGrantCardKey !== key) {
          if (activeCuGrantCardKey !== null) discord.resolveUnified(activeCuGrantCardKey);
          activeCuGrantCardKey = key;
          offerUnified({
            key,
            kind: 'gate',
            ruleId: 'G-08',
            summary: '화면 제어 1회 허가 요청 · ' + holder.dept,
            sessionId: holder.sessionId,
            submit: async approve => {
              if (stopped || disposed) return false;
              if (!approve) {
                cuGuard.releaseForSession(holder.sessionId);
                return true;
              }
              const current = cuGuard.getState();
              if (!current.active || current.holder?.sessionId !== holder.sessionId || current.holder.acquiredAt !== holder.acquiredAt) {
                return false;
              }
              const granted = cuGuard.grantOnce({
                sessionId: holder.sessionId,
                projectId: holder.projectId,
                roleKey: holder.roleKey,
                dept: holder.dept,
                cli: holder.cli,
                taskId: null,
                grantedAt: nowIso(),
              }, 'remote-totp');
              return granted.granted;
            },
          });
        }
      } else if (activeCuGrantCardKey !== null) {
        const prev = activeCuGrantCardKey;
        activeCuGrantCardKey = null;
        discord.resolveUnified(prev);
      }
    },
    leaseFilePath,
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
  const createDriver = createProtocolDriverFactory({
    isEstopActive: () => stopped || disposed,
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
    deepseekProfileDir: path.join(options.userDataDir, 'deepseek-profile'), // TASK-138: 격리 CLAUDE_CONFIG_DIR(사용자의 ~/.claude와 분리)
    grokProfileDir: path.join(options.userDataDir, 'grok-profile'), // TASK-156: 격리 GROK_HOME(사용자의 ~/.grok과 분리, failClosed 훅 설정 포함)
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
  const driveTokenStore = createDriveTokenStore({ userData: options.userDataDir, encryption: totpEncryption });
  const driveBackupService = createDriveBackupService({
    userData: options.userDataDir, tokenStore: driveTokenStore, isEstopActive: () => stopped || disposed,
  });
  const discordNoticeRest = discordToken === null ? null : createDiscordRest({
    token: discordToken,
    fetch: (url, init) => globalThis.fetch(url, init),
    sleep: (ms) => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref(); }),
  });
  /** TASK-461(DEC-545 · Q-359): 현재 활성 프로젝트의 디스코드 승인/대화 채널 오버라이드를 반영한 유효 설정을 돌려준다(미설정 시 전역 폴백). */
  const effectiveRemoteApprovalSettings = () => {
    if (remoteApprovalSettings === undefined) return undefined;
    const activeProjectId = active?.project.id ?? null;
    const channelId = resolveProjectApprovalChannel(remoteApprovalSettings, activeProjectId);
    const chatChannelId = resolveProjectChatChannel(remoteApprovalSettings, activeProjectId);
    return {
      ...remoteApprovalSettings,
      channelId: channelId ?? remoteApprovalSettings.channelId,
      chatChannelId: chatChannelId ?? remoteApprovalSettings.chatChannelId,
    };
  };
  const remoteApproval = createRemoteApprovalService({
    settings: () => effectiveRemoteApprovalSettings(),
    isStopped: () => stopped || disposed,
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
    challenge: payload => { options.push('remote-approval:challenge', payload); discord.noteChallenge(payload); }, // 코드는 화면 신호에만 — 전송 계층은 남은 시도 횟수만 읽는다
    audit: record => writeAudit({ ...record }),
    ...(discordNoticeRest === null ? {} : {
      postNotice: async (channelId, message) => {
        await discordNoticeRest.createMessage(channelId, {
          content: message.content,
          allowed_mentions: message.allowed_mentions,
        });
        return true;
      },
    }),
  });
  // TASK-119 임시 장치 — 제거 후보: 디스코드 DM 전송(개인 메시지 알림·허용/거절 버튼·코드 입력 창). 토큰이 없으면 아무것도 하지 않는다.
  const headChatBridge = discordNoticeRest === null ? null : createHeadChatBridge({
    settings: () => disposed ? undefined : remoteApprovalSettings,
    getActiveProjectId: () => active?.project.id ?? null,
    botUserId: () => null,
    isEstopActive: () => stopped || disposed,
    isAwayActive: () => awayMode?.active === true,
    askHead: askDiscordHead,
    ...(discordToken === null ? {} : { maskTransportToken: (text: string) => maskSecrets(text, discordToken) }),
    rest: discordNoticeRest,
    now: Date.now,
    audit: record => writeAudit({ ...record }),
    onError: () => recordError('remote.discord.progress', new Error('Discord 진행 현황 중계 실패')),
  });
  const discord = createDiscordRemote({
    token: discordToken,
    headChat: {
      askHead: askDiscordHead, isEstopActive: () => stopped || disposed,
      isAwayActive: () => awayMode?.active === true, audit: record => writeAudit({ ...record }),
    },
    onStatus: payload => options.push('remote-approval:status', payload),
    unified: { verifyTotp: totp.verify, totpSession, challenge: payload => options.push('remote-approval:challenge', payload) },
    isTotpSessionActive: totpSession.isActive,
    core: remoteApproval,
    settings: () => effectiveRemoteApprovalSettings(),
    audit: record => writeAudit({ ...record }),
    onError: (scope, error) => recordError(scope, error),
  });
  const pendingHeadChoices = new Map<string, string>();
  const dispatchCardKey = (projectId: string, taskId: string) => JSON.stringify(['dispatch', projectId, taskId]);
  const gateCardKey = (gateId: string) => 'gate:' + gateId;
  const modelCardKey = (switchId: string) => 'model:' + switchId;

  function canOfferDiscord(): boolean {
    return awayMode?.active === true
      || (remoteApprovalSettings?.chatBridgeEnabled === true && remoteApprovalSettings.chatBridgeAwayOnly !== true);
  }

  function offerUnified(item: UnifiedItem): void {
    if (!canOfferDiscord()) return;
    const away = awayMode?.active === true && (item.kind === 'choice' || item.kind === 'gate');
    void discord.offerUnified(away ? { ...item, away } : item)
      .catch(() => recordError('remote.discord.unified', new Error('통합 컨펌 카드 전송 실패')));
  }

  function closeHeadChoice(sessionId: string): void {
    const key = pendingHeadChoices.get(sessionId);
    if (key !== undefined) discord.resolveUnified(key);
    pendingHeadChoices.delete(sessionId);
  }

  const resumeAllow = new Map<string, Map<string, ResumeTarget>>();
  const resumeDone = new Map<string, Set<string>>();

  const blockerPingRelay = createBlockerPingRelay({ now: () => Date.now() });
  const progressReportRelay = createProgressReportRelay({ now: () => Date.now() });
  const pendingProgressAutoResume = new Map<string, { readonly taskId: string | null; readonly prompt: string }>();
  const pendingReportPrechecks = new Map<string, string>();
  const activeBodyTasks = new Map<string, { readonly projectId: string; readonly taskId: string }>();
  const rollingArchiveInflight = new Set<string>();
  const PRECHECK_TASK_RE = /\b(TASK-\d{3}(?:-(?:R|H)\d+)?)\b/;
  function consumePrecheck(projectId: string | undefined, text: string): string {
    if (!projectId) return text;
    const taskId = PRECHECK_TASK_RE.exec(text)?.[1];
    if (!taskId) return text;
    const key = `${projectId}\0${taskId}`;
    const line = pendingReportPrechecks.get(key);
    if (!line) return text;
    pendingReportPrechecks.delete(key);
    return `${text}\n${line}`;
  }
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
  const dynamicModelCatalog = createDynamicModelCatalog({
    userDataDir: options.userDataDir,
    execAgyModels: (timeoutMs) => new Promise((resolve) => {
      const command = resolveExecutable('agy.exe') ?? resolveExecutable('agy.cmd') ?? resolveExecutable('agy');
      if (command === null) {
        resolve({ ok: false, stdout: '', error: 'agy-not-found' });
        return;
      }
      execFile(command, ['models'], {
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

  function publishModelSwitch(payload: ModelSwitchStatePayload, submit: (approve: boolean) => Promise<boolean>): void {
    options.push('model:switch-state', payload);
    const key = modelCardKey(payload.switchId);
    if (payload.status === 'awaiting-approval') {
      offerUnified({ key, kind: 'model-switch', sessionId: payload.sessionId, summary: payload.from.model + ' → ' + payload.to.model,
        submit: async approve => !stopped && !disposed && submit(approve) });
    } else if (payload.status !== 'requested') discord.resolveUnified(key);
  }
  const chat = new ChatService({
    store,
    getDeveloperMode: () => developerMode,
    deepseekConfigDir: path.join(options.userDataDir, 'deepseek-profile'), // TASK-139: 딥시크 대화 이어받기 확인(격리 프로필 안의 jsonl)
    approvalDelegationUserDataDir: options.userDataDir,
    push: (channel, payload) => {
      if (channel === 'chat:surface-state') {
        const { projectId, roleKey, sessionId, state, surface } = payload as IpcEventMap['chat:surface-state'];
        if (surface === 'chat' && sessionId !== null && state !== null) {
          dispatchRunner.onSessionState(projectId, roleKey, sessionId, state);
        }
      }
      if (channel === 'chat:event') {
        const { sessionId, events } = payload as IpcEventMap['chat:event'];
        for (const event of events) if (event.type === 'session.bound') {
          const identity = chat.sessionIdentity(sessionId);
          const runtime = identity === null ? undefined : runtimes.get(identity.projectId);
          if (identity !== null && runtime?.startupTimer != null) runtime.restartBindings.set(identity.roleKey, event.resumed);
        }
        // TASK-118(DEC-133·DEC-139) 임시 장치: 앱 화면 클릭 등으로 카드가 해결되거나 턴·세션이 끝나면 열린 원격 요청을 닫는다.
        // (턴이 끝나면 채팅 서비스가 해결 이벤트 없이 그 턴의 카드를 버리므로 낡은 요청이 새 카드에 적용되지 않게 같이 닫는다.)
        for (const event of events) {
          discord.observeEvent(sessionId, event, () => chat.sessionIdentity(sessionId)?.cli ?? null); // TASK-119: 웹 결과가 들어온 턴 추적(채팅 서비스의 같은 정보는 비공개)
          observeDiscordHeadTurn(sessionId, event);
          if (event.type === 'approval.resolved') {
            discord.noteResolved(sessionId, event.approvalId, event.decidedBy ?? 'unknown'); // TASK-119: DM을 "앱에서 처리됨"으로
            remoteApproval.onResolved(sessionId, event.approvalId, event.decidedBy ?? 'unknown');
          } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
            discord.noteTurnEnded(sessionId);
            remoteApproval.onTurnEnded(sessionId);
          } else if (event.type === 'session.exited') {
            discord.noteSessionEnded(sessionId);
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
    // DEC-51: 프로젝트에 권한 모드가 없을 때의 전역 기본값.
    defaultPermissionMode: async () => (await settings.read()).settings.defaultPermissionMode ?? null,
    // DEC-55 ②: 턴 종료 · 한도 오류 → 15초 디바운스 재감지.
    onTurnSignal: () => quota.signal(),
    // DEC-56: return-pending 역할이 IDLE_PROMPT가 되면 원대복귀.
    onChatState: (identity, state, sessionId) => {
      failover.onChatState(identity, state);
      if (identity.rank === 'Body') reportReminder.onState(sessionId, state);
      if (identity.rank === 'Head') choiceGuard.onState(sessionId, state); // TASK-117 임시 장치(DEC-135)
      if (identity.rank === 'Head' && state === 'EXITED') closeHeadChoice(sessionId);
      if (identity.rank === 'Head' && state === 'IDLE_PROMPT' && identity.projectId === active?.project.id) {
        runEffect('away.notice', awayNotice.flush());
        scheduleRollingArchive(identity.projectId);
      }
      if (identity.rank === 'Body' && (state === 'IDLE_PROMPT' || state === 'EXITED')) {
        activeBodyTasks.delete(sessionId);
      }
      if (state === 'IDLE_PROMPT' && identity.rank === 'Body') {
        dispatchQueue.onIdle(identity.projectId, identity.roleKey);
        flushProgressAutoResume(identity, sessionId);
      }
    },
    onDispatchReady: identity => dispatchQueue.onIdle(identity.projectId, identity.roleKey),
    onChatInput: (identity, event) => {
      if (identity.rank === 'Body') {
        reportReminder.onInput(identity.projectId, event.sessionId, event.text, event.origin);
        const taskMatch = TASK_START_PATTERN.exec(event.text)?.[1] ?? PRECHECK_TASK_RE.exec(event.text)?.[1];
        if (taskMatch) activeBodyTasks.set(event.sessionId, { projectId: identity.projectId, taskId: taskMatch });
      }
      if (identity.rank === 'Head') choiceGuard.onInput(event.sessionId); // TASK-117 임시 장치(DEC-135)
      if (identity.rank === 'Head') closeHeadChoice(event.sessionId);
    },
    onHeadAssistantText: (identity, text, webTainted = false) => {
      applyHeadResumeMarker(identity, text);
      ingestHeadProgressRequests(identity, text);
      deliverDiscordNotices(text, webTainted);
    },
    onBodyAssistantText: (identity, text, webTainted = false) => {
      ingestBodyBlockerPings(identity, text);
      ingestBodyProgressReports(identity, text);
      deliverDiscordNotices(text, webTainted);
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
    push: payload => publishModelSwitch(payload, approve => models.decide(payload.switchId, approve)),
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
  const dispatchQueue = createDispatchQueue({
    runner: dispatchRunner,
    storage: dispatchStorage,
    // TASK-180: 안전 종료가 진행 중이면 새 지시서를 자동 배정하지 않는다(중단한 Body가 다시 바빠져 인수인계서와 어긋나는 것을 막는다). 취소하면 다시 흐른다.
    isPaused: id => stopped || disposed || shutdownRunning() || removingProjects.has(id) || !runtimes.has(id),
    quotaBlocked: cli => {
      try {
        const key = cli === 'gemini' ? 'agy' : cli;
        const snapshot = latestQuota?.[key as keyof FailoverQuotaSnapshots];
        return snapshot?.condition === 'exhausted';
      } catch {
        return false;
      }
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
  const dispatchConfirm: InvokeHandlers['task:dispatch-confirm'] = async request => {
    const result = (await dispatchQueue.submit(request)).response;
    if (result.ok) discord.resolveUnified(dispatchCardKey(request.projectId, request.taskId));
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
    readonly owner: 'discord' | 'app';
    readonly projectId: string;
    turnId: string | null;
    readonly token: symbol;
    readonly startedAt: number;
    inFlight: boolean;
  }
  const STALE_APP_SPEAKER_MS = 10_000;
  const AWAY_PROGRESS_MAX_CHARS = 6_000;
  const AWAY_PROGRESS_COOLDOWN_MS = 10_000;
  const activeHeadSpeaker = new Map<string, ActiveHeadSpeaker>();
  const discordHeadTurns = new Map<string, {
    readonly projectId: string;
    turnId: string | null;
    exited: boolean;
    readonly turns: Map<string, { readonly chunks: string[]; length: number; truncated: boolean; result?: string }>;
    readonly finish: (text: string) => void;
  }>();
  const awayHeadProgressTurns = new Map<string, { turnId: string; readonly chunks: string[]; length: number }>();
  let lastAwayProgressSentAt = 0;

  function clearHeadSpeaker(sessionId: string): void {
    activeHeadSpeaker.delete(sessionId);
    awayHeadProgressTurns.delete(sessionId);
  }

  function reclaimStaleAppSpeaker(sessionId: string, state: SessionState | null | undefined): ActiveHeadSpeaker | undefined {
    const lock = activeHeadSpeaker.get(sessionId);
    if (lock === undefined) return undefined;
    if (lock.owner === 'app' && !lock.inFlight && state === 'IDLE_PROMPT'
      && (lock.turnId === null || Date.now() - lock.startedAt >= STALE_APP_SPEAKER_MS)) {
      activeHeadSpeaker.delete(sessionId);
      return undefined;
    }
    return lock;
  }

  function observeDiscordHeadTurn(sessionId: string, event: Parameters<typeof discord.observeEvent>[1]): void {
    if (event.type === 'session.exited') {
      activeHeadSpeaker.delete(sessionId);
      awayHeadProgressTurns.delete(sessionId);
    } else if (event.type === 'turn.started') {
      const lock = activeHeadSpeaker.get(sessionId);
      if (lock !== undefined && lock.turnId === null && event.turnId !== null) lock.turnId = event.turnId;
    } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
      const lock = activeHeadSpeaker.get(sessionId);
      if (lock !== undefined && lock.turnId !== null && lock.turnId === event.turnId) {
        activeHeadSpeaker.delete(sessionId);
      }
    }
    const pending = discordHeadTurns.get(sessionId);
    if (pending === undefined) {
      if (event.type === 'session.exited' || event.type === 'turn.error') {
        awayHeadProgressTurns.delete(sessionId);
        return;
      }
      if (stopped || disposed || shutdownIsActive()) {
        awayHeadProgressTurns.delete(sessionId);
        return;
      }
      const activeProjectId = active?.project.id;
      if (activeProjectId === undefined || activeHeadOf(activeProjectId)?.sessionId !== sessionId) return;
      if (event.type === 'text.delta' && event.turnId !== null) {
        let buf = awayHeadProgressTurns.get(sessionId);
        if (buf === undefined || buf.turnId !== event.turnId) {
          buf = { turnId: event.turnId, chunks: [], length: 0 };
          awayHeadProgressTurns.set(sessionId, buf);
        }
        const remaining = AWAY_PROGRESS_MAX_CHARS - buf.length;
        if (remaining > 0) {
          const chunk = event.delta.slice(0, remaining);
          if (chunk.length > 0) buf.chunks.push(chunk);
          buf.length += chunk.length;
        }
      } else if (event.type === 'turn.completed' && event.turnId !== null) {
        const buf = awayHeadProgressTurns.get(sessionId);
        awayHeadProgressTurns.delete(sessionId);
        if (buf === undefined || buf.turnId !== event.turnId || headChatBridge === null) return;
        const text = buf.chunks.join('').replace(/[\uD800-\uDBFF]$/, '').trim();
        if (!text) return;
        const callMarker = parseDiscordCallMarker(text);
        if (callMarker !== null && (callMarker.kind === 'explicit' || awayMode?.active === true)) {
          // SEC-03: explicit 호출 시 응답 본문 800자 자동 첨부를 제거하고 짧은 reason(최대 300자)만 전송한다.
          runEffect('remote.discord.call', headChatBridge.callUser(callMarker.reason.slice(0, 300)));
          return;
        }
        if (awayMode?.active !== true) return;
        const now = Date.now();
        if (now - lastAwayProgressSentAt < AWAY_PROGRESS_COOLDOWN_MS) return;
        lastAwayProgressSentAt = now;
        runEffect('remote.discord.progress', headChatBridge.relayProgress(`[진행 현황]\n${text}`));
      }
      return;
    }
    if (event.type === 'session.exited') {
      pending.exited = true;
      pending.finish('Head 세션이 종료되었습니다.');
      return;
    }
    if (event.type !== 'text.delta' && event.type !== 'turn.completed' && event.type !== 'turn.error') return;
    const { turnId } = event;
    if (turnId === null || (pending.turnId !== null && pending.turnId !== turnId)) return;
    const turn = pending.turns.get(turnId) ?? { chunks: [], length: 0, truncated: false };
    pending.turns.set(turnId, turn);
    if (event.type === 'text.delta') {
      const remaining = 12_000 - turn.length;
      const chunk = event.delta.slice(0, remaining);
      if (chunk.length > 0) turn.chunks.push(chunk);
      turn.length += chunk.length;
      turn.truncated ||= event.delta.length > remaining;
    } else {
      turn.result = event.type === 'turn.error' ? 'Head가 응답을 완료하지 못했습니다.'
        : (turn.chunks.join('').replace(/[\uD800-\uDBFF]$/, '') + (turn.truncated ? HEAD_CHAT_TRUNCATION : '')) || 'Head가 텍스트 응답을 남기지 않았습니다.';
      if (pending.turnId === turnId) pending.finish(turn.result);
    }
  }

  async function askDiscordHead(text: string): Promise<string> {
    const projectId = active?.project.id;
    if (projectId === undefined) return '앱에서 프로젝트를 먼저 열어 주세요.';
    const head = activeHeadOf(projectId);
    if (head?.sessionId == null || head.state === 'EXITED') return '앱에서 Head 세션을 먼저 열어 주세요.';
    const { sessionId } = head;
    const speaker = reclaimStaleAppSpeaker(sessionId, head.state);
    if (speaker?.owner === 'discord' || discordHeadTurns.has(sessionId)) return HEAD_CHAT_DISCORD_BUSY_MESSAGE;
    if (speaker?.owner === 'app' || head.state !== 'IDLE_PROMPT') return HEAD_CHAT_PC_BUSY_MESSAGE;
    if (shutdownIsActive()
      || restructure.isFrozen(projectId)) return HEAD_CHAT_BUSY_MESSAGE;

    let resolve!: (text: string) => void;
    const promise = new Promise<string>(finish => { resolve = finish; });
    const timer = setTimeout(() => resolve('Head 응답 대기 시간이 지났습니다.'), 600_000);
    timer.unref();
    const token = Symbol('discord-head-speaker');
    const lock: ActiveHeadSpeaker = {
      owner: 'discord', projectId, turnId: null, token, startedAt: Date.now(), inFlight: true,
    };
    const pending: NonNullable<ReturnType<typeof discordHeadTurns.get>> = {
      projectId, turnId: null, exited: false, turns: new Map(), finish: resolve,
    };
    activeHeadSpeaker.set(sessionId, lock);
    discordHeadTurns.set(sessionId, pending);
    try {
      const parts = [{ type: 'text', text }] as const;
      const sendParts = injectDeepResearchProtocol(parts, currentDeepResearchMode);
      const result = await chat.send(sessionId, sendParts);
      lock.inFlight = false;
      if (!result.accepted) return result.reason === 'busy' || result.reason === 'awaiting-approval'
        ? HEAD_CHAT_PC_BUSY_MESSAGE : HEAD_CHAT_BUSY_MESSAGE;
      lock.turnId = result.turnId;
      markTaskStarted(sessionId, parts);
      pending.turnId = result.turnId;
      const answer = pending.turns.get(result.turnId)?.result;
      if (answer !== undefined && !pending.exited) resolve(answer);
      const reply = await promise;
      return active?.project.id === projectId ? reply : '응답을 기다리는 동안 활성 프로젝트가 변경되었습니다.';
    } finally {
      lock.inFlight = false;
      clearTimeout(timer);
      if (discordHeadTurns.get(sessionId) === pending) discordHeadTurns.delete(sessionId);
      if (activeHeadSpeaker.get(sessionId)?.token === token) activeHeadSpeaker.delete(sessionId);
    }
  }
  // TASK-178: 개편 제안을 제안 수락 경로로 받을 때도 직전 구성 스냅샷을 남긴다(`restructure`는 아래에서 만들어지므로 지연 참조).
  const roleProposals = createRoleProposalService({ projects, onError: recordError, beforeRestructure: (id, roles, proposalId) => restructure.recordSnapshot(id, roles, proposalId) });
  const gateOwners = new Map<string, { projectId: string; payload: GateOpenedPayload; timer: ReturnType<typeof setTimeout> }>();
  const maxGates = 256;
  const gateLifetimeMs = 5 * 60_000;
  let stopped = false;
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
    isComplete: (projectId, taskId) => runtimes.get(projectId)?.hub.reportState(taskId) === 'COMPLETE',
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

  async function offerHeadChoice(identity: ChoiceGuardIdentity, sessionId: string, turnId: string): Promise<void> {
    if (awayMode?.active !== true || remoteApprovalSettings?.enabled !== true || remoteApprovalSettings.unifiedConfirm === false || !discord.active) return;
    const key = JSON.stringify(['choice', sessionId, turnId]);
    if (pendingHeadChoices.get(sessionId) === key) return;
    closeHeadChoice(sessionId);
    pendingHeadChoices.set(sessionId, key);
    for (let attempt = 0; attempt < 8; attempt++) {
      if (disposed || pendingHeadChoices.get(sessionId) !== key) return;
      const texts = await readTurnAnswer(identity, turnId);
      if (pendingHeadChoices.get(sessionId) !== key || disposed) return;
      if (texts !== null) {
        const choice = texts.map(extractUserChoiceBlock).find(block => block !== null);
        if (!choice) { pendingHeadChoices.delete(sessionId); return; }
        offerUnified({ key, kind: 'choice', choice, sessionId, submit: async value => {
          if (stopped || disposed || pendingHeadChoices.get(sessionId) !== key || chat.sessionIdentity(sessionId)?.rank !== 'Head') return false;
          return (await chat.send(sessionId, [{ type: 'text', text: value }])).accepted;
        } });
        return;
      }
      await new Promise<void>(resolve => { setTimeout(resolve, 250).unref(); });
    }
    if (pendingHeadChoices.get(sessionId) === key) pendingHeadChoices.delete(sessionId);
  }

  // TASK-118: 원격 승인 설정은 시작 때 한 번 읽어 동기 사본에 담는다(서비스는 위에서 먼저 만들어 두었다). 이후는 설정 갱신 때 바뀐다.
  const startupSettings = (await settings.read()).settings;
  remoteApprovalSettings = startupSettings.remoteApproval;
  awayMode = startupSettings.awayMode;
  apiTokenModes = startupSettings.apiTokenModes;
  developerMode = startupSettings.developerMode;
  computerUseSettings = startupSettings.computerUse;
  currentSafetyClassifierEnabled = startupSettings.safetyClassifierEnabled !== false;
  currentClaudeCodeMode = startupSettings.claudeCodeMode === true;
  currentDeepResearchMode = startupSettings.deepResearchMode === true;
  mcpToolboxState = await mcpToolboxStore.readState();
  void dynamicModelCatalog.refreshAgyModels().catch(() => undefined);
  syncComputerUseEstop(stopped); // TASK-185: 시작 때 표식을 현재 E-STOP 상태(꺼짐)에 맞춘다 — 앱이 비정상 종료하며 남긴 정지 표식도 여기서 정리된다
  discord.sync(); // TASK-119: 설정이 켜져 있고 토큰이 있을 때만 연결한다
  awayMonitor.start(awayMode);
  if (awayMode !== undefined) options.push('away:changed', awayMode);

  // TASK-259·266: 단일 세션 반복 과부하 관측. 진단 스냅샷이 나올 때만 보고, 3중 보수 조건이 맞으면 유휴 Head에만 브리프를 보낸다.
  const overloadDetector = createOverloadDetector({
    userDataDir: options.userDataDir,
    onError: (scope, error) => recordError(scope, error),
  });
  let setupSessionHost: ReturnType<typeof createSetupSessionHost> | undefined;
  let updater: ReturnType<typeof createUpdaterService> | undefined;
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
      await refreshResolver();
      const [cli, deepseek, grok] = await Promise.all([
        probeAllCliQuotas({ commands: {
          claude: resolveExecutable('claude.exe'),
          codex: resolveExecutable('codex.cmd'),
          agy: resolveExecutable('agy.exe'),
          copilot: resolveExecutable('copilot.cmd') ?? resolveExecutable('copilot.exe'),
        }, ghCommand: resolveExecutable('gh.exe'), baseEnv: env, platform }),
        // TASK-138: 딥시크(5번째 AI) 잔액·가용 — 키가 없으면 네트워크 없이 바로 `exhausted`. 던지지 않는다.
        probeDeepSeekQuota({ env, claudeInstalled: resolveExecutable('claude.exe') !== null }),
        // TASK-156: Grok(6번째 AI) 한도 — `grok usage --json`(0토큰). 미설치면 실행하지 않고, 어떤 경우도 던지지 않는다.
        probeGrokQuota({ command: GROK_EXECUTABLE_NAMES.map((name) => resolveExecutable(name)).find((found): found is string => found !== null) ?? null, baseEnv: env, platform }),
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
      latestQuota = snapshots;
      for (const snapshot of Object.values(snapshots)) {
        if (snapshot != null && snapshot.condition === 'exhausted') chat.invalidateApprovalReviews('quota', snapshot.cli);
      }
      if (!disposed) {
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
    isQuotaFallbackAvailable: cli => isApiTokenFallbackAvailable({
      cli,
      mode: cli === 'claude' || cli === 'codex' || cli === 'grok' ? apiTokenModes?.[cli] ?? 'off' : 'off',
      exhausted: latestQuota?.[cli]?.condition === 'exhausted',
      keyPresent: cli === 'claude' || cli === 'codex' || cli === 'grok' ? detectApiKeys(env)[cli] : false,
    }),
  });

  /** 지금 지휘권을 쥔 Head 채팅 세션(인플레이스 대행이면 같은 role 슬롯의 대행 드라이버). */
  function activeHeadOf(projectId: string): ActiveHeadTarget | null {
    const project = runtimes.get(projectId)?.project;
    const index = project?.roles.findIndex(role => role.rank === 'Head') ?? -1;
    if (index < 0) return null;
    const runtime = chat.roleRuntime(projectId, `role-${index}`);
    return runtime === null ? { sessionId: null, state: null } : { sessionId: runtime.sessionId, state: runtime.state };
  }

  // ── DEC-52 Body 보고서 완료 → 활성 Head 대기열 ────────────────────
  const reviewQueue = createReviewQueue({
    isStopped: () => stopped,
    activeHead: activeHeadOf,
    send: (sessionId, text) => {
      const identity = chat.sessionIdentity(sessionId);
      const enriched = consumePrecheck(identity?.projectId, text);
      return chat.sendInternal(sessionId, [{ type: 'text', text: enriched }], 'chain');
    },
    push: payload => {
      if (disposed) return false;
      const enriched = consumePrecheck(payload.projectId, payload.prompt);
      options.push('head:review-queued', enriched === payload.prompt ? payload : { ...payload, prompt: enriched });
    },
    notice: ({ projectId, ai }, level, text) => {
      const project = runtimes.get(projectId)?.project;
      const matches = project?.roles.flatMap((role, index) => {
        if (role.rank !== 'Body' || role.cli !== cliByAi[ai]) return [];
        const id = chat.roleRuntime(projectId, `role-${index}`)?.sessionId;
        return id == null ? [] : [id];
      });
      if (matches?.length === 1) chat.appendNotice(matches[0]!, level, text);
    },
    reportDigest: async (projectId, ai, taskId) => {
      const root = runtimes.get(projectId)?.project.dirPath;
      if (root === undefined) return null;
      const bytes = await readFile(path.join(root, '_ai_hub', ai, 'reports', `${taskId}_report.md`)).catch(() => null);
      return bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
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

  function statusClosed(runtime: ActiveProjectRuntime, taskId: string): boolean {
    const row = runtime.watcher.snapshot()?.status?.rows.find(entry => entry.id === taskId);
    return row !== undefined && CLOSED_STATUS.has(row.state);
  }

  function taskClosed(runtime: ActiveProjectRuntime, taskId: string): boolean {
    return runtime.hub.isClosed(taskId) || statusClosed(runtime, taskId);
  }

  const deptFallbackLogged = new Set<string>();
  /** TASK-178: 개편 동결 중 보류한 자동 배정(프로젝트별, 개편이 끝나면 다시 시도). */
  const heldDispatches = new Map<string, TaskIssuedEvent[]>();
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

  /** DEC-52: 새로 발행된 비크리티컬 지시서를 담당 Body에 자동 배정(모델 자동 적용 + `TASK-XXX 진행해`). */
  async function autoDispatchTask(runtime: ActiveProjectRuntime, event: TaskIssuedEvent, attempt = 0): Promise<void> {
    const projectId = runtime.project.id;
    if (disposed || shutdownIsActive() || runtimes.get(projectId) !== runtime) return;
    if (runtime.hub.reportState(event.taskId) === 'COMPLETE') {
      writeDispatchSkipped(projectId, event.taskId, 'report-complete');
      return;
    }
    if (taskClosed(runtime, event.taskId)) {
      writeDispatchSkipped(projectId, event.taskId, 'closed');
      return;
    }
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
    const assignmentMode = runtime.watcher.snapshot()?.tasks.find(task => task.event.taskId === event.taskId && task.event.ai === event.ai)?.assignmentMode;
    const dispatchInputs: Parameters<typeof planAutoDispatch>[0] = {
      event, autoDispatch: current.autoDispatch, stopped, preflightEligible,
      ...(assignmentMode === undefined ? {} : { assignmentMode }),
      roles: runtime.project.roles,
      isHighCost: (cli, selection) => requiresHighCostApproval(cli, null, selection),
      // TASK-139 DEC-194: 딥시크는 잔액이 `exhausted`(< $0.20, 키 없음 포함)면 대행 후보 유무와 관계없이 자동 배정에서 뺀다(종량제라 다른 AI로 갈아끼우지 않는다).
      // TASK-156 DEC-191: Grok도 한도가 `exhausted`면 자동 배정에서 뺀다(Body 전용이라 대행 후보 유무와 별개).
      canComplete: cli => cli === 'deepseek'
        ? latestQuota?.deepseek?.condition !== 'exhausted'
        : cli === 'grok'
          ? latestQuota?.grok?.condition !== 'exhausted'
          : failover.canComplete(projectId, runtime.project.plans, cli, current.headFailover?.candidatePriority, current.headFailover?.bodyPriority),
      isActing: roleKey => chat.roleRuntime(projectId, roleKey)?.actingSessionKey != null,
      actingCli: roleKey => {
        const live = chat.roleRuntime(projectId, roleKey);
        return live?.actingSessionKey != null ? live.cli : null;
      },
      actingSelection: roleKey => chat.roleRuntime(projectId, roleKey)?.selection ?? null,
    };
    const decision = planAutoDispatch(dispatchInputs);
    // TASK-097: 지시서의 `담당 부서`를 못 찾아 첫 Body로 폴백한 사실은 `reasons`에 섞지 않고 별도 감사 줄로 남긴다(재시작 점검이 `reasons`를 정확히 비교한다).
    // 사전 점검 재시도(5·15·45초)마다 같은 줄이 쌓이지 않게 지시서당 한 번만 남긴다.
    if (decision.notes?.includes('dept-not-found') === true && !deptFallbackLogged.has(`${projectId}:${event.taskId}`)) {
      deptFallbackLogged.add(`${projectId}:${event.taskId}`);
      writeAudit({ kind: 'dispatch', at: nowIso(), action: AUTO_DISPATCH_DEPT_FALLBACK_ACTION, projectId, taskId: event.taskId, ok: decision.plan !== null });
    }
    if (decision.plan === null) {
      writeAudit({ kind: 'dispatch', at: nowIso(), action: 'auto-dispatch-skip', projectId, taskId: event.taskId, reasons: decision.reasons.join(',') });
      // DEC-74: 지시서 파일이 STATUS 행보다 먼저 생기는 등 사전 점검만 일시적으로 못 넘은 경우 짧게 다시 확인한다(5초·15초·45초).
      schedulePreflightRetry(attempt, decision.reasons, next => {
        void autoDispatchTask(runtime, event, next).catch(error => recordError('hub.auto-dispatch-retry', error));
      });
      // 수동 확인이 생략할 수 있는 조건만 완화한다. 계약·정지·쿼터·고비용 검사는 유지한다.
      const manual = planAutoDispatch({ ...dispatchInputs, autoDispatch: true, event: { ...event, size: 'M', dep: 'D0' } }).plan;
      if (manual !== null && !taskClosed(runtime, event.taskId)) {
        offerUnified({ key: dispatchCardKey(projectId, event.taskId), kind: 'dispatch', taskId: event.taskId, ai: event.ai,
          ...(event.title === undefined ? {} : { title: event.title }), submit: async approve => {
            if (!approve) return true;
            if (disposed || stopped || runtimes.get(projectId) !== runtime || taskClosed(runtime, event.taskId)
                || !await preflightWithContracts(runtime, event) || taskClosed(runtime, event.taskId)) return false;
            const { response } = await dispatchQueue.submit({
              projectId, taskId: event.taskId, roleKey: manual.roleKey, selection: manual.selection, allowHighCost: false,
            }, manual.cli);
            return response.ok;
          } });
      }
      return;
    }
    const roleKey = decision.plan.roleKey;
    const { response, outcome } = await dispatchQueue.submit({ projectId, taskId: event.taskId, roleKey, selection: decision.plan.selection, allowHighCost: false }, decision.plan.cli);
    writeAudit({ kind: 'dispatch', at: nowIso(), action: 'auto-dispatch', projectId, taskId: event.taskId, ok: response.ok, reasons: outcome });
    if (outcome === 'ok' || outcome === 'queued') {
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

  /** TASK-234: Head 어시스턴트 턴의 RESUME-TASKS 마커만 기존 chain 배정 경로로 다시 보낸다. 함수 선언이라 ChatService 생성 시점에도 이름으로 묶인다. */
  function applyHeadResumeMarker(identity: ChatSessionIdentity, text: string): void {
    if (identity.rank !== 'Head') return;
    const runtime = runtimes.get(identity.projectId);
    const allowed = resumeAllow.get(identity.projectId) ?? new Map();
    const already = resumeDone.get(identity.projectId) ?? new Set<string>();
    resumeDone.set(identity.projectId, already);
    const closed = new Set<string>();
    if (runtime) {
      for (const row of runtime.watcher.snapshot()?.status?.rows ?? []) {
        if (CLOSED_STATUS.has(row.state) || runtime.hub.isClosed(row.id)) closed.add(row.id);
      }
    }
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
        const { response, outcome } = await dispatchQueue.submit({
          projectId: job.projectId, taskId: job.taskId, roleKey: job.roleKey, selection: job.selection, allowHighCost: false,
        }, job.cli);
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

  function deliverDiscordNotices(text: string, webTainted = false): void {
    if (stopped || disposed || webTainted) return;
    for (const notice of extractDiscordNotices(text)) {
      void remoteApproval.sendNotice(notice, { webTainted }).catch(error => recordError('remote.discord.notice', error));
    }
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
    if (head === undefined) return;
    for (const ping of accepted) {
      chat.appendNotice(head.id, 'info', `[막힘 ${ping.taskId}] ${ping.dept}: ${ping.reason} → ${ping.need}`);
    }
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
    if (spec.rank === 'Head' && headSessionId !== null) {
      const speaker = reclaimStaleAppSpeaker(headSessionId, live.state);
      if (speaker?.owner === 'discord') return fail('held', spec.dept, 'discord-chat-busy');
    }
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
      ? { owner: 'app', projectId: request.projectId, turnId: null, token, startedAt: Date.now(), inFlight: true }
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
    if (identity.rank === 'Head' && event.type === 'turn.completed' && event.stopReason === 'end_turn' && event.turnId !== null) {
      runEffect('remote.discord.choice', offerHeadChoice(identity, event.sessionId, event.turnId));
    }
    runEffect('activity.chat', (async () => {
      const project = runtimes.get(identity.projectId)?.project ?? await projects.find(identity.projectId);
      if (project === null) return;
      const dept = department(project, identity.cli, identity);
      if (event.type === 'approval.requested') {
        if (canOfferDiscord()) {
          void discord.offerApproval({ sessionId: event.sessionId, event, actualReasons: ['mode-not-proactive'], workspaceRoot: project.dirPath,
            cli: identity.cli, dept, away: awayMode?.active === true })
            .catch(error => recordError('remote.discord.offer', error));
        }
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

  const TASK_REJECTED_ACTION = 'task-rejected';
  const TASK_AUDIT_PATH = /^_ai_hub\/[a-z]+\/tasks\/(TASK-\d{3}(?:-(?:R|H)\d+)?)\.md$/;
  /** TASK-198 REQ-2: 지시서 거부(필수 필드·참조 계약)를 감사 로그에 한 줄 남긴다. 같은 파일·같은 값이 반복 감시되면 다시 남기지 않는다. */
  function noteTaskRejection(runtime: ActiveProjectRuntime, event: Extract<HubEvent, { type: 'hub.warning' }>): void {
    if (event.code !== 'READ_FAILED') return;
    const code = taskRejectionCodeFromDetail(event.detail);
    if (code === null) return;
    const taskId = TASK_AUDIT_PATH.exec(event.path.replace(/\\/g, '/'))?.[1];
    if (taskId === undefined) return;
    // 본문·토큰·경로 밖 정보는 남기지 않는다(작업 ID와 사유 코드만). 값은 detail에만 있으므로 비교 키로만 써서 값이 바뀔 때만 기록한다.
    const marker = `${event.path}\n${event.detail}`;
    if (runtime.rejectionLogged.get(taskId) === marker) return;
    runtime.rejectionLogged.set(taskId, marker);
    writeAudit({ kind: 'dispatch', at: nowIso(), action: TASK_REJECTED_ACTION, projectId: runtime.project.id, taskId, ok: false, reasons: code });
    const head = activeHeadOf(runtime.project.id);
    if (head?.sessionId) {
      chat.appendNotice(head.sessionId, 'warning', `⚠ 지시서 자동 배정 거절 (${taskId}): ${code}`);
    }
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
      if (event.type === 'task.issued') {
        if (!taskClosed(runtime, event.taskId)) await autoDispatchTask(runtime, event);
      } else if (!statusClosed(runtime, event.taskId)) {
        if (event.state === 'COMPLETE') {
          const reportPath = path.join(runtime.project.dirPath, '_ai_hub', event.ai, 'reports', `${event.taskId}_report.md`);
          const taskPath = path.join(runtime.project.dirPath, '_ai_hub', event.ai, 'tasks', `${event.taskId}.md`);
          const [reportText, taskText] = await Promise.all([
            readFile(reportPath, 'utf8').catch(() => null),
            readFile(taskPath, 'utf8').catch(() => null),
          ]);
          if (reportText !== null) {
            const check = precheckReport({ taskId: event.taskId, reportText, taskText });
            pendingReportPrechecks.set(`${projectId}\0${event.taskId}`, check.summaryLine);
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
      forgetGate(payload.gateId, false);
      scheduleBackgroundStatus();
    }, gateLifetimeMs);
    timer.unref();
    gateOwners.set(payload.gateId, { projectId, payload, timer });
    if (active === runtime) options.push('gate:opened', payload);
    const challengeSession = payload.sessionId ?? chat.chainSessions(projectId).find(session => session.role === 'Head')?.id;
    offerUnified({ key: gateCardKey(payload.gateId), kind: 'gate', ruleId: payload.ruleId,
      summary: safeGateSummary(payload),
      expiresInMs: gateLifetimeMs, ...(challengeSession === undefined ? {} : { sessionId: challengeSession }),
      submit: async approve => !stopped && !disposed && decideGate(payload.gateId, approve ? 'send' : 'hold') });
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

  function safeGateSummary(payload: GateOpenedPayload): string {
    const labels: Readonly<Record<string, string>> = {
      'G-01': '보고 결과가 부분완료 또는 차단됨', 'G-02': '추천 모델 확인', 'G-03': 'CLI 작업 승인', 'G-04': '사용자 질문 확인',
      'G-05': 'Git 상태 변경', 'G-06': '허용 작업 범위 이탈', 'G-07': '계약 불일치', 'G-08': '민감 작업 요청',
      'G-09': '설치 요청', 'G-10': '작업 보류 또는 대체', 'G-11': '대형 작업 또는 선행 작업 대기',
      'G-12': '대기열 또는 미검수 한도 도달', 'G-13': '반복 처리 감지', 'G-14': '보고서 형식 또는 상태 점검',
      'G-15': '현황판 또는 계약 스냅샷 불일치', 'G-16': '계정 또는 로그인 점검', 'G-17': '보고 상태 또는 CLI 확인',
      'G-18': '사용자 지정 배정 확인', 'G-19': '모델 승격 또는 고비용 모델 확인',
    };
    return [payload.taskId, labels[payload.ruleId] ?? '민감 작업 확인', payload.dryRun ? '모의 실행' : null].filter(Boolean).join(' · ');
  }

  function forgetGate(gateId: string, resolved = true): void {
    const owner = gateOwners.get(gateId);
    if (owner !== undefined) clearTimeout(owner.timer);
    gateOwners.delete(gateId);
    if (resolved) discord.resolveUnified(gateCardKey(gateId));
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
        // DEC-52 보고 대기열이 이미 Head에 보냈거나 적재한 작업이면 A-1 자동 검토 알림을 다시 보내지 않는다.
        if (projectId !== null && reviewQueue.handledTask(projectId, notice.taskId)) return true;
        const target = chat.modelContext(notice.sessionId);
        if (target === null) return sessions.notifyReview(notice);
        const adapter = adapters.get(target.cli);
        if (!adapter || target.state !== 'IDLE_PROMPT') return false;
        const text = adapter.formatTrigger('review', notice.taskId);
        runEffect('chat.review', chat.sendInternal(notice.sessionId, [{ type: 'text', text }], 'chain'));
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

  function stopChains(next: boolean): void {
    stopped = next;
    syncComputerUseEstop(next); // TASK-185: 긴급 정지를 누르는 즉시 표식 파일에도 반영한다(해제 시 지운다)
    if (next) chat.invalidateApprovalReviews('stopped');
    policyControl.estop(next);
    for (const runtime of runtimes.values()) runtime.chain.estop(next);
    if (next) {
      for (const pending of [...discordHeadTurns.values()]) pending.finish('긴급 정지로 대화가 중단되었습니다.');
      discordHeadTurns.clear();
      activeHeadSpeaker.clear();
      awayHeadProgressTurns.clear();
      forgetGates();
      setupSessionHost?.abortAll();
      void codeBlockRunner.abortAll();
      cuGuard.onEstopActivated();
    } else {
      dispatchQueue.resume();
      chat.retryRestartChecks();
      runEffect('away.notice', awayNotice.flush());
    }
    options.push('chain:estop-state', { active: next });
    scheduleBackgroundStatus();
  }

  async function closeRuntime(projectId: string): Promise<void> {
    dispatchRunner.forgetProject(projectId);
    chat.removeRestartCheck(projectId);
    const runtime = runtimes.get(projectId);
    if (runtime === undefined) return;
    runtimes.delete(projectId);
    if (runtime.startupTimer !== null) clearTimeout(runtime.startupTimer);
    runtime.hub.cancelPendingQueue();
    const snapshotTimer = headSnapshotTimers.get(projectId); // TASK-174: 닫는 프로젝트의 대기 중인 스냅샷 갱신·중복 판정 키 정리
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    headSnapshotTimers.delete(projectId);
    lastHeadSnapshotKeys.delete(projectId);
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
    for (const [sid, pending] of [...discordHeadTurns]) {
      if (pending.projectId === projectId) {
        discordHeadTurns.delete(sid);
        pending.finish('Head 세션이 종료되었습니다.');
      }
    }
    for (const [sid, lock] of [...activeHeadSpeaker]) {
      if (lock.projectId === projectId) activeHeadSpeaker.delete(sid);
    }
    for (const sid of [...awayHeadProgressTurns.keys()]) {
      if (chat.sessionIdentity(sid)?.projectId === projectId) awayHeadProgressTurns.delete(sid);
    }
    runtime.chain.estop(true);
    forgetGates(projectId);
    if (active === runtime) {
      active = null;
      discord.sync();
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
        }, queueCoalesceMs: 50, shouldPublishQueue: () => !disposed && active === runtime });
        const processHubEvent = async (current: ActiveProjectRuntime, event: HubEvent): Promise<void> => {
          if (runtimes.get(project.id) !== current) return;
          if (current.startupTimer !== null && !restartScanned.has(project.id) && event.type === 'hub.warning') {
            current.restartWarnings.set(`${event.code}:${event.path}`, { code: event.code, path: event.path });
          }
          if (event.type === 'task.issued') current.rejectionLogged.delete(event.taskId);
          else if (event.type === 'hub.warning') noteTaskRejection(current, event);
          await noteHubActivity(current, event);
          await current.chain.observe(event);
          scheduleHeadSnapshot(project.id); // TASK-174: 허브 상태 변경(STATUS·보고서·지시서) 뒤 스냅샷 갱신(디바운스)
          if ((event.type === 'report.state' || event.type === 'status.changed') && taskClosed(current, event.taskId)) {
            discord.resolveUnified(dispatchCardKey(project.id, event.taskId));
            if (blockerPingRelay.resolveForTask(project.id, event.taskId)) {
              options.push('chat:blocker-ping-changed', { projectId: project.id, pings: blockerPingRelay.list(project.id) });
            }
          }
          if (event.type === 'status.changed' && (event.to === '취소됨' || event.to === '대체됨')) {
            for (const [sessionId, entry] of [...activeBodyTasks]) {
              if (entry.projectId !== project.id || entry.taskId !== event.taskId) continue;
              const live = chat.modelContext(sessionId);
              if (live?.state === 'BUSY') {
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
        const startupTimer = setTimeout(() => {
          const current = runtimes.get(project.id);
          if (current?.watcher !== watcher) return;
          current.queue = current.queue.then(async () => {
            if (runtimes.get(project.id) !== current) return;
            current.startupTimer = null;
            await flushInitialScanSkips(current);
            // STATUS와 보고서 투영이 준비된 뒤 최신 파일을 처리한다.
            for (const delivery of [...current.startupDeliveries.values()].sort((a, b) => (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0))) {
              queueHubDelivery(current, delivery, 'replay');
            }
            current.startupDeliveries.clear();
            void checkStartup(current).catch(error => recordError('restart.scan', error));
          }).catch(error => recordError('hub.replay', error));
        }, INITIAL_SCAN_MS);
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
      discord.sync();
      runEffect('away.notice', awayNotice.flush());
      if (previous !== runtime) {
        options.getPreviewHost?.()?.close();
        options.onProjectChanged?.();
        options.push('queue:changed', { items: runtime.hub.queue() });
        for (const owner of gateOwners.values()) {
          if (owner.projectId === project.id) options.push('gate:opened', owner.payload);
        }
      }
      runtime.stopProposals = roleProposals.watch(project.id, project.dirPath, proposals => {
        if (active === runtime) options.push('project:role-proposals', { projectId: project.id, proposals });
      });
      if (newlyOpened) await dispatchQueue.restore(project.id, (await projects.find(project.id))?.roleKeys);
      scheduleBackgroundStatus();
      orgDiagnostics.request(project.id); // TASK-106: 프로젝트를 연 직후 1회(이후는 디바운스)
      void probeQuota().catch(error => recordError('quota.probe', error));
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
  });
  const installer = createSetupInstaller({
    run: host.runInstall,
    installAgy: host.installAgy,
    login: host.login,
    verify: async (id) => {
      await refreshResolver();
      const exe = await host.locate(id);
      if (exe === null) return null;
      const result = await host.runVersion(exe, ['--version']);
      return result.exitCode === 0 ? (VERSION.exec(result.stdout)?.[0] ?? null) : null;
    },
    onProgress: (event) => options.push('setup:progress', event),
  });
  async function diagnoseNow() {
    await refreshResolver();
    return diagnoseSetup({
      locate: host.locate, run: host.runVersion, bundledGit, env,
      deepseekKeyDetected: () => resolveProvider({ env }) !== null,
      locateGrok: async () => GROK_EXECUTABLE_NAMES.map((name) => resolveExecutable(name)).find((found): found is string => found !== null) ?? null,
    });
  }

  const safeOrigin = (value: string): string | null => {
    try {
      return new URL(value).origin;
    } catch {
      return null;
    }
  };

  const previewRoots = (): string[] =>
    active === null ? [attachmentsDir(options.userDataDir)] : [active.project.dirPath, ...chat.previewRoots(active.project.id), attachmentsDir(options.userDataDir)];

  const projectActions = createProjectActions({
    projects,
    closeProjectSessions: async project => {
      removingProjects.add(project.id);
      await dispatchQueue.closeProject(project.id);
      await chat.closeProject(project.id);
      await closeRuntime(project.id);
    },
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
      runEffect('dispatch.roles', dispatchQueue.restore(project.id, registered?.roleKeys));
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

  const changeRoles: InvokeHandlers['project:roles-update'] = request =>
    serializeProjectEdit(request.projectId, async () => {
      if (restructure.isFrozen(request.projectId)) {
        return { ok: false, project: null, error: '조직 개편이 진행 중입니다. 개편이 끝난 뒤 다시 시도해 주세요.' };
      }
      return chat.reconfigureRoles(request.projectId, async settle => {
        const result = await projects.updateRoles(request.projectId, request.roles, (_prior, next) =>
          settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`)));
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
      const result = await roleProposals.decide(request, (_prior, next) =>
        settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`)));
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
    try { await dispatchQueue.restore(projectId, nextKeys); }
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
        if (result.ok) await finishRestructure(job.projectId, priorRoles, priorKeys, mcpPlan).catch(error => recordError('restructure.finish', error, { projectId: job.projectId }));
        return { ok: result.ok, project, error: result.error };
      }
      const result = await projects.updateRoles(job.projectId, job.roles, afterSave);
      const project = await refreshRoleSummary(result.project);
      if (result.ok) await finishRestructure(job.projectId, priorRoles, priorKeys).catch(error => recordError('restructure.finish', error, { projectId: job.projectId }));
      return { ok: result.ok, project, error: result.error };
    })),
    push: state => { safePush('project:restructure-state', state); },
    onThaw: projectId => {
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
    bindRoles: async (projectId, roles) => {
      if (restructure.isFrozen(projectId)) {
        return { ok: false, project: null, error: '조직 개편이 진행 중입니다. 개편이 끝난 뒤 다시 시도해 주세요.' };
      }
      return serializeProjectEdit(projectId, () => chat.reconfigureRoles(projectId, async settle => {
        const result = await projects.updateRoles(projectId, roles, (_prior, next) =>
          settle(next.roleKeys ?? next.roles.map((_, index) => `role-${index}`)));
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

  async function runDispose(): Promise<void> {
    active?.hub.cancelPendingQueue();
    disposed = true;
    for (const wake of [...turnWaiters.values()]) wake();
    turnWaiters.clear();
    cuGuard.dispose();
    const abortTimer = { handle: undefined as ReturnType<typeof setTimeout> | undefined };
    await Promise.race([
      Promise.resolve().then(() => codeBlockRunner.abortAll()).catch(() => undefined),
      new Promise<void>(resolve => { abortTimer.handle = setTimeout(resolve, 1_500); abortTimer.handle.unref?.(); }),
    ]).finally(() => { if (abortTimer.handle !== undefined) clearTimeout(abortTimer.handle); });
    updater?.dispose();
    setupSessionHost?.dispose();
    syncComputerUseEstop(true); // TASK-185: 앱을 닫을 때는 정지 표식을 남겨, 남아 있을 수 있는 데스크톱 MCP가 즉시 멈추게 한다(다음 시작 때 정리)
    restructure.dispose(); // TASK-178: 예약된 개편·상태 정리
    for (const timer of headSnapshotTimers.values()) clearTimeout(timer); // TASK-174: 대기 중인 스냅샷 갱신 취소
    headSnapshotTimers.clear();
    awayMonitor.dispose();
    awayNotice.dispose();
    discord.dispose(); // TASK-119 임시 장치(DEC-147·DEC-149): 게이트웨이를 정상 종료하고 타이머를 모두 취소
    for (const pending of [...discordHeadTurns.values()]) pending.finish('Head 세션이 종료되었습니다.');
    discordHeadTurns.clear();
    activeHeadSpeaker.clear();
    awayHeadProgressTurns.clear();
    remoteApproval.dispose(); // TASK-118 임시 장치(DEC-133·DEC-139)
    totp.dispose();
    totpSession.clear();
    dispatchQueue.dispose();
    reportReminder.dispose();
    choiceGuard.dispose(); // TASK-117 임시 장치(DEC-135)
    pendingHeadChoices.clear();
    quota.dispose();
    // TASK-180: 안전 종료 컨트롤러는 여기서 닫지 않는다 — 정리 단계가 이 함수를 부르는 중이고, 마지막 진행 상태(정리 완료·종료)도 화면에 가야 한다.
    await activation;
    await Promise.all([...runtimes.keys()].map(closeRuntime));
    await chat.dispose().catch(error => recordError('chat.dispose', error));
    await dispatchQueue.flush();
    await orgDiagnostics.dispose(); // TASK-106: 대기 타이머 정리·진행 중인 쓰기 마무리
    await sessions.disposeAll().catch(() => undefined);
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
        const closed = new Set<string>();
        if (runtime) {
          for (const row of runtime.watcher.snapshot()?.status?.rows ?? []) {
            if (CLOSED_STATUS.has(row.state) || runtime.hub.isClosed(row.id)) closed.add(row.id);
          }
        }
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

  async function sendUserChat(request: Parameters<InvokeHandlers['chat:send']>[0]) {
    const { sessionId, parts } = request;
    const identity = chat.sessionIdentity(sessionId);
    const liveState = identity ? chat.roleRuntime(identity.projectId, identity.roleKey)?.state : undefined;
    const speaker = reclaimStaleAppSpeaker(sessionId, liveState);
    if (speaker?.owner === 'discord') {
      const message = '디스코드 무전기 대화 진행 중입니다. 응답 완료 후 입력해 주세요.';
      return { accepted: false, reason: 'busy', message, error: message } as const;
    }
    if (speaker?.owner === 'app') return { accepted: false, reason: 'busy' } as const;
    const reserve = identity?.rank === 'Head' && identity.projectId === active?.project.id;
    const token = Symbol('app-head-speaker');
    const lock: ActiveHeadSpeaker | null = reserve
      ? { owner: 'app', projectId: identity.projectId, turnId: null, token, startedAt: Date.now(), inFlight: true }
      : null;
    if (lock !== null) activeHeadSpeaker.set(sessionId, lock);
    let accepted = false;
    try {
      const sendParts = identity?.rank === 'Head'
        ? injectDeepResearchProtocol(parts, currentDeepResearchMode)
        : parts;
      const result = await chat.send(sessionId, sendParts);
      if (result.accepted) {
        accepted = true;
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
    'chat:open': request => chat.open(request),
    'chat:history': request => chat.history(request),
    'chat:send': sendUserChat,
    'chat:interrupt': request => {
      clearHeadSpeaker(request.sessionId);
      return chat.interrupt(request.sessionId);
    },
    'chat:new': request => {
      const live = chat.roleRuntime(request.projectId, request.roleKey);
      if (live?.sessionId) clearHeadSpeaker(live.sessionId);
      return chat.newChat(request);
    },
    'chat:close': request => {
      clearHeadSpeaker(request.sessionId);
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
      const saved = await projects.updatePermissionMode(request.projectId, request.mode);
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
          const parsed = parseXlsxBuffer(read.data);
          if (!parsed.ok) return officeParseFail('parse-failed', parsed.error);
          return { ok: true, kind: 'xlsx', sheets: parsed.sheets, totalSheets: parsed.totalSheets };
        }
        if (ext === '.docx') {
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
    'setup:diagnose': () => diagnoseNow(),
    'setup:install-cli': async (request) => {
      // 이 채널은 사용자가 설치 버튼을 눌렀을 때만 온다(C-02 보안 규칙) → 승인으로 본다.
      const result = await installer.install(request.tool, true);
      if (!result.ok) recordError('setup.install', new Error(result.message), { tool: request.tool });
      writeAudit({ kind: 'setup', at: nowIso(), action: 'install', tool: request.tool, ok: result.ok });
      return result;
    },
    'setup:login-cli': async (request) => {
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
    'project:delete': request => serializeProjectEdit(request.projectId, async () => {
      try {
        const result = await projectActions.deleteProject(request);
        if (result.ok) setupSessionHost?.remove(request.projectId);
        return result;
      } finally {
        removingProjects.delete(request.projectId);
      }
    }),
    // DEC-505(C-02 3.7.0): 읽기 전용 동적 모델 카탈로그. forceRefresh는 agy models 재조회, 그 외는 캐시 스냅샷.
    'model:catalog': async request => {
      try {
        if (request.forceRefresh === true) {
          return await dynamicModelCatalog.refreshAgyModels();
        }
        return dynamicModelCatalog.getSnapshot();
      } catch {
        return dynamicModelCatalog.getSnapshot();
      }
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
        apiTokenModes = result.settings.apiTokenModes;
        developerMode = result.settings.developerMode;
        computerUseSettings = result.settings.computerUse; // TASK-185: 다음에 만드는 세션부터 적용된다(이미 떠 있는 세션의 인자는 바뀌지 않는다)
        currentSafetyClassifierEnabled = result.settings.safetyClassifierEnabled !== false;
        currentClaudeCodeMode = result.settings.claudeCodeMode === true;
        currentDeepResearchMode = result.settings.deepResearchMode === true;
        discord.sync({ retryFatal: true });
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
      return driveBackupService.scanLargeFiles({
        workspaceRoot: project.dirPath, includePaths: request.includePaths,
        minFileSizeMb: request.minFileSizeMb ?? config?.minFileSizeMb, excludePatterns: config?.excludePatterns,
      });
    },
    'drive-backup:run': async request => {
      const project = await trustedProject(request.projectId);
      const config = (await settings.read()).settings.driveBackup;
      const result = project && config?.enabled
        ? await driveBackupService.runBackup({ ...request, workspaceRoot: project.dirPath, settings: config })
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
      if (config && (config.mode !== 'local-folder' || config.localFolderPath)) {
        return driveBackupService.listBackups({ ...request, workspaceRoot: project.dirPath, settings: config });
      }
      return { ok: true, records: [], hasGoogleToken: driveTokenStore.hasToken(),
        encryptionAvailable: driveTokenStore.encryptionAvailable(), error: null };
    },
    'drive-backup:restore': async request => {
      const project = await trustedProject(request.projectId);
      const config = (await settings.read()).settings.driveBackup;
      const result = project && config?.enabled
        ? await driveBackupService.restoreBackup({ ...request, workspaceRoot: project.dirPath, settings: config })
        : { ok: false, restoredPath: null, verifiedSha256: false,
          error: project ? '드라이브 백업이 비활성화되어 있습니다.' : '등록된 프로젝트를 찾을 수 없습니다.' };
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-restore', ok: result.ok });
      return result;
    },
    'drive-backup:set-google-token': async request => {
      const ok = driveTokenStore.save(request);
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-set-google-token', ok });
      return { ok, hasToken: driveTokenStore.hasToken(), error: ok ? null : 'Google 인증 정보를 암호화 저장할 수 없습니다.' };
    },
    'drive-backup:clear-google-token': async () => {
      const ok = driveTokenStore.clear();
      await audit.write({ kind: 'project', at: nowIso(), action: 'drive-backup-clear-google-token', ok });
      return { ok };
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
      discord.resolveUnified(modelCardKey(payload.switchId));
      void models.decide(payload.switchId, payload.approve).then(handled => {
        if (!handled) return sessions.switchDecide(payload);
      }).catch(() => undefined);
    },
    'gate:decide': payload => {
      decideGate(payload.gateId, payload.choice);
    },
    'chain:estop': payload => stopChains(payload.active),
  };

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
