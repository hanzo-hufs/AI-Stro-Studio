import { z } from 'zod';
import type { GlobalAppSettings, IpcInvokeChannel, IpcSendChannel, PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';

/**
 * 채널별 요청 스키마(strict: 정의 밖 키는 거부). 렌더러는 신뢰 경계 밖이므로 형식·길이·열거값을 모두 여기서 막는다.
 * project:create는 C-02 ProjectCreateRequest 본문을 registry가 다시 검증하므로 객체 여부와 선택 필드 `setupModel?`만 본다.
 */
const noControl = (max: number) => z.string().min(1).max(max).refine((v) => !/[\x00-\x1f\x7f]/.test(v), '제어 문자는 허용하지 않습니다.');
const id = noControl(128);
const filePath = noControl(32_767);
const attachmentPath = noControl(4_096);
const cli = z.enum(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
const role = z.enum(['Head', 'Body']);
const selection = z.strictObject({ model: z.string().max(120), effort: z.string().max(32).nullable() });
const resumeMode = z.enum(['auto', 'fresh']);
const empty = z.strictObject({});
const sessionKey = { projectId: id, roleKey: id };
const session = z.strictObject({ sessionId: id });
const inputPart = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('image'), path: filePath }),
  // TASK-135: 원본 경로 첨부는 경로만 받는다(이름·크기·비밀 경고·없음 표시는 메인이 경로를 다시 검사해 채운다 — 렌더러 값은 믿지 않는다).
  z.strictObject({ type: z.literal('file'), path: attachmentPath }),
  z.strictObject({ type: z.literal('folder'), path: attachmentPath }),
]);
const projectRuleFileName = z.enum(['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md']);
const projectRoleString = z.string().refine((value) => !/\p{Cc}/u.test(value), '제어 문자는 허용하지 않습니다.');
const projectRoleId = projectRoleString.min(1).max(128);
const projectRoleText = projectRoleString.pipe(z.string().trim().min(1).max(240));

export const PROJECT_ROLE_SCHEMA = z.strictObject({
  rank: role,
  dept: projectRoleText,
  cli,
  model: projectRoleText,
  effort: projectRoleText,
  scope: projectRoleText.optional(),
  group: projectRoleText.optional(),
}).refine(
  // TASK-139 가정 ①: 딥시크는 Body(실무) 역할만 맡는다 — Head(지휘자) 후보에서 제외.
  (spec) => !((spec.cli === 'deepseek' || spec.cli === 'grok') && spec.rank === 'Head'),
  '딥시크·Grok은 Head 역할을 맡을 수 없습니다(실무 Body 전용).',
) satisfies z.ZodType<ProjectRoleSpec>;

export const PROJECT_ROLES_SCHEMA = z.array(PROJECT_ROLE_SCHEMA).min(1).max(30).refine(
  (roles) => roles.filter(({ rank }) => rank === 'Head').length === 1,
  'Head를 한 명 지정해야 합니다.',
);

export const PERSONAL_PLANS_SCHEMA = z.strictObject({
  claude: z.enum(['ultra', 'max', 'pro', 'disabled']),
  codex: z.enum(['pro_500', 'pro_200', 'pro_100', 'plus', 'go', 'free', 'disabled']),
  gemini: z.enum(['ultra_20x', 'ultra_5x', 'pro', 'plus', 'free', 'disabled']),
  copilot: z.enum(['pro_plus', 'pro_student', 'pro', 'free', 'disabled']).optional(),
  deepseek: z.enum(['pay-as-you-go', 'disabled']).optional(),
  grok: z.enum(['pay-as-you-go', 'pro', 'disabled']).optional(),
}) satisfies z.ZodType<PersonalPlansConfig>;

export const DEFAULT_OFFICE_SEASON_MODE = 'auto';
/** DEC-60: 저장값이 없으면 모든 세션(Head·Body)이 능동적 처리로 시작한다. 사용자가 프로젝트·전역에서 고른 값이 우선. */
export const DEFAULT_PERMISSION_MODE = 'proactive' as const;
export const DEFAULT_HEAD_FAILOVER_SETTINGS = {
  enabled: true,
  takeoverMode: 'confirm' as const,
  autoReturnOnRecovery: true,
  candidatePriority: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'] as const,
  handoverRecentTurns: 10,
};

export const DEFAULT_AUTO_DISPATCH = true;
export const DEFAULT_SAFETY_CLASSIFIER_ENABLED = true;
export const DEFAULT_CLAUDE_CODE_MODE = false;
export const DEFAULT_QUOTA_POLL_INTERVAL_SEC = 180;

const permissionMode = z.enum(['ask', 'accept-edits', 'proactive', 'plan']);
const sessionPermissionMode = z.enum(['ask', 'accept-edits', 'proactive', 'plan', 'full-access']);
const headFailoverSettings = z.strictObject({
  bodyPriority: z.array(cli).max(6).refine(list => new Set(list).size === list.length, '후보 우선순위에 중복 AI를 넣을 수 없습니다.').optional(),
  enabled: z.boolean(),
  takeoverMode: z.enum(['confirm', 'auto', 'manual']),
  autoReturnOnRecovery: z.boolean(),
  candidatePriority: z.array(cli).min(1).max(6).refine(
    (list) => new Set(list).size === list.length,
    '후보 우선순위에 중복 AI를 넣을 수 없습니다.',
  ),
  handoverRecentTurns: z.number().int().min(1).max(30),
});

/** TASK-118(DEC-133·DEC-139): 임시 장치 원격 승인. 생략 = 꺼짐. 계정 ID는 짧은 안전 문자만(공백·제어문자·긴 문장 불가). */
const remoteApprovalProjectChannels = z.strictObject({
  channelId: z.string().regex(/^\d{17,20}$/).optional(),
  chatChannelId: z.string().regex(/^\d{17,20}$/).optional(),
});

const remoteApprovalSettings = z.strictObject({
  unifiedConfirm: z.boolean().optional(),
  secondFactor: z.enum(['pc-code', 'totp']).optional(),
  enabled: z.boolean(),
  allowedUserIds: z.array(z.string().regex(/^[A-Za-z0-9_.:@-]{1,64}$/)).max(20),
  autoRejectMinutes: z.number().int().min(5).max(1440),
  /** TASK-134: 승인 카드를 올리는 서버 채널 ID(숫자 17~20자리). 생략하면 보내지 않는다. */
  channelId: z.string().regex(/^\d{17,20}$/).optional(),
  /** 3.9.0 (DEC-536 · DEC-537): 디스코드 실시간 Head 양방향 대화 브리지(생략 = false). */
  chatBridgeEnabled: z.boolean().optional(),
  /** 3.9.0 (DEC-536 · DEC-537): 실시간 대화 전용 채널 ID(생략 시 `channelId` 공용). */
  chatChannelId: z.string().regex(/^\d{17,20}$/).optional(),
  /** 3.10.0 (DEC-542): 자리비움 중에만 디스코드 실시간 대화 허용(생략 = false). */
  chatBridgeAwayOnly: z.boolean().optional(),
  /** 3.10.0 (DEC-545 · Q-359): 프로젝트별 디스코드 송신/대화 채널 오버라이드(최대 64개 프로젝트). */
  projectChannels: z.record(
    id.refine((key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype'),
    remoteApprovalProjectChannels,
  ).refine((value) => Object.keys(value).length <= 64).optional(),
});

const awayModeSettings = z.strictObject({
  active: z.boolean(),
  source: z.enum(['manual', 'system-lock', 'lid-close']),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  autoOnScreenLock: z.boolean().optional(),
  autoOnLidClose: z.boolean().optional(),
  updatedAt: z.iso.datetime({ offset: true }),
});

const apiTokenMode = z.enum(['off', 'on-exhausted', 'always']);
const apiTokenModes = z.strictObject({
  claude: apiTokenMode.optional(),
  codex: apiTokenMode.optional(),
  grok: apiTokenMode.optional(),
});
const computerUseSettings = z.strictObject({
  claude: z.boolean().optional(),
  codex: z.boolean().optional(),
  grok: z.boolean().optional(),
  agy: z.boolean().optional(),
  copilot: z.boolean().optional(),
});
const devModeCliOverride = z.strictObject({
  executablePath: filePath.optional(),
  extraArgs: z.array(noControl(256)).max(16).optional(),
});
const devModePolicyException = z.strictObject({
  id: id,
  projectId: id,
  kind: z.enum(['command-prefix', 'path-prefix']),
  pattern: noControl(240),
  reason: noControl(300),
  createdAt: z.iso.datetime({ offset: true }),
});
const developerModeSettings = z.strictObject({
  enabled: z.boolean(),
  policyExceptions: z.array(devModePolicyException).max(64).optional(),
  cliOverrides: z
    .strictObject({
      claude: devModeCliOverride.optional(),
      codex: devModeCliOverride.optional(),
      agy: devModeCliOverride.optional(),
      copilot: devModeCliOverride.optional(),
      deepseek: devModeCliOverride.optional(),
      grok: devModeCliOverride.optional(),
    })
    .optional(),
});

const driveBackupSettings = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(['local-folder', 'google-drive']),
  localFolderPath: filePath.optional(),
  googleDriveFolderId: noControl(128).optional(),
  minFileSizeMb: z.number().int().min(1).max(10_240),
  excludePatterns: z.array(noControl(120)).max(32).optional(),
});

const globalSettings = z.strictObject({
  awayMode: awayModeSettings.optional(),
  apiTokenModes: apiTokenModes.optional(),
  computerUse: computerUseSettings.optional(),
  developerMode: developerModeSettings.optional(),
  driveBackup: driveBackupSettings.optional(),
  deepResearchMode: z.boolean().optional(),
  language: z.enum(['ko', 'en']).optional(),
  autoListFormat: z.boolean().optional(),
  theme: z.enum(['nocturne', 'paper']),
  defaultStartView: z.enum(['office', 'chat']),
  officeTimeMode: z.enum(['auto', 'day', 'sunset', 'night']),
  officeSeasonMode: z.enum(['auto', 'default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal']),
  // TASK-221(DEC-324 · Q-229 · C-02 2.22.0): 이름표 숨김 2필드(선택, 생략 = false 표시).
  officeHideBotNames: z.boolean().optional(),
  officeHideRoomNames: z.boolean().optional(),
  officeAnimation: z.enum(['2fps', 'static']),
  defaultPermissionMode: permissionMode.optional(),
  headFailover: headFailoverSettings.optional(),
  autoDispatch: z.boolean().optional(),
  // TASK-275(DEC-456 · DEC-463 · Q-290:2 · C-02 3.2.0): 2단계 6-AI 경량 AI 안전 분류기 ON/OFF(생략 = true 기본 ON).
  safetyClassifierEnabled: z.boolean().optional(),
  // v1.6.0 (Q-290:2 · DEC-457 · C-02 3.3.0): Claude Code 실험 Code Mode 토글(생략 = false 기본 OFF).
  claudeCodeMode: z.boolean().optional(),
  quotaPollIntervalSec: z.number().int().min(60).max(900).optional(),
  remoteApproval: remoteApprovalSettings.optional(),
  quotaTiredMaxPct: z.number().min(0).max(100),
  quotaOverheatedMaxPct: z.number().min(0).max(100),
  allowAutoRecommendHighCost: z.boolean(),
  fallbackPlans: PERSONAL_PLANS_SCHEMA,
  planOverrides: PERSONAL_PLANS_SCHEMA.partial().optional(),
  notifications: z.strictObject({
    onApproval: z.boolean(),
    onReportComplete: z.boolean(),
    onQuotaAlert: z.boolean(),
  }),
  defaultProjectsDir: z.union([z.literal(''), filePath]),
  terminalFontSize: z.number().positive(),
});

const parsedGlobalSettings = globalSettings.extend({
  officeSeasonMode: globalSettings.shape.officeSeasonMode.default(DEFAULT_OFFICE_SEASON_MODE),
  // TASK-221: 새 필드가 없는 옛 저장 파일도 오류 없이 false(표시)로 읽는다.
  officeHideBotNames: globalSettings.shape.officeHideBotNames.default(false),
  officeHideRoomNames: globalSettings.shape.officeHideRoomNames.default(false),
  defaultPermissionMode: permissionMode.default(DEFAULT_PERMISSION_MODE),
  headFailover: headFailoverSettings.default(() => ({
    ...DEFAULT_HEAD_FAILOVER_SETTINGS,
    candidatePriority: [...DEFAULT_HEAD_FAILOVER_SETTINGS.candidatePriority],
  })),
  autoDispatch: z.boolean().default(DEFAULT_AUTO_DISPATCH),
  safetyClassifierEnabled: z.boolean().default(DEFAULT_SAFETY_CLASSIFIER_ENABLED),
  claudeCodeMode: z.boolean().default(DEFAULT_CLAUDE_CODE_MODE),
  quotaPollIntervalSec: z.number().int().min(60).max(900).default(DEFAULT_QUOTA_POLL_INTERVAL_SEC),
}) satisfies z.ZodType<GlobalAppSettings>;

/** TASK-324 (DEC-478): 저장 파일의 `full-access` 전역 기본값은 파싱 전에 `proactive`로 되돌린다. IPC 갱신은 4종만 받아 거부한다. */
function coerceStoredGlobalPermissionMode(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const rec = value as Record<string, unknown>;
  if (rec.defaultPermissionMode !== 'full-access') return value;
  return { ...rec, defaultPermissionMode: 'proactive' };
}

export const GLOBAL_SETTINGS_SCHEMA = z.preprocess(coerceStoredGlobalPermissionMode, parsedGlobalSettings);

export const INVOKE_SCHEMAS = {
  'session:create': z.strictObject({
    cli, role, cwd: filePath, selection: selection.nullable(), allowHighCost: z.boolean().optional(),
    roleKey: id.optional(), resumeMode: resumeMode.optional(),
  }),
  'session:kill': session,
  'chat:open': z.strictObject({
    ...sessionKey, cli, role, selection: selection.nullable(), resumeMode,
    start: z.boolean(), allowHighCost: z.boolean().optional(),
  }),
  'chat:history': z.strictObject({ ...sessionKey, beforeItemId: id.nullable(), limit: z.number().int().positive() }),
  'chat:send': z.strictObject({ sessionId: id, parts: z.array(inputPart).max(120) }),
  'chat:interrupt': session,
  'chat:new': z.strictObject(sessionKey),
  'chat:close': session,
  'chat:set-permission-mode': z.strictObject({ sessionId: id, mode: sessionPermissionMode }),
  'chat:surface-switch': z.strictObject({ ...sessionKey, to: z.enum(['chat', 'terminal']) }),
  'chat:stage-image': z.strictObject({
    mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    // 5MB 원시 이미지의 base64는 약 6.7MB. 여유를 두어 8MB 문자열까지 허용.
    dataBase64: z.string().min(4).max(8 * 1024 * 1024),
    name: noControl(240).optional(),
  }),
  'chat:pick-attachments': z.strictObject({ mode: z.enum(['file', 'folder']) }),
  'chat:inspect-attachments': z.strictObject({ paths: z.array(attachmentPath).min(1).max(50) }),
  'chat:undo': z.strictObject({ ...sessionKey, revertFiles: z.boolean(), targetTurnId: id.optional() }),
  'model:switch-request': z.strictObject({ sessionId: id, to: selection }),
  'queue:list': empty,
  'task:dispatch-confirm': z.strictObject({
    ...sessionKey, taskId: z.string().regex(/^TASK-\d{3}(?:-(?:R|H)\d+)?$/),
    selection, allowHighCost: z.boolean().optional(),
  }),
  'chain:policy-get': empty,
  'chain:policy-update': z.strictObject({ dryRun: z.boolean().optional(), a2OptIn: z.boolean().optional() }),
  'preview:list': z.strictObject({ kinds: z.array(z.enum(['web', 'pdf', 'image', 'markdown', 'model3d', 'video', 'audio', 'text', 'code', 'spreadsheet', 'document', 'diagram'])).max(12).optional() }),
  'preview:read': z.strictObject({ path: filePath }),
  'preview:parse-office': z.strictObject({ path: filePath }),
  'preview:open-external': z.strictObject({ path: filePath }),
  'preview:show-view': z.strictObject({
    target: z.union([
      z.strictObject({ type: z.literal('file'), path: filePath }),
      z.strictObject({ type: z.literal('localhost'), url: z.string().min(1).max(2_048) }),
    ]),
    bounds: z.strictObject({
      x: z.number().int().min(0).max(16_384),
      y: z.number().int().min(0).max(16_384),
      width: z.number().int().min(0).max(16_384),
      height: z.number().int().min(0).max(16_384),
    }),
  }),
  'preview:set-bounds': z.strictObject({
    bounds: z.strictObject({
      x: z.number().int().min(0).max(16_384),
      y: z.number().int().min(0).max(16_384),
      width: z.number().int().min(0).max(16_384),
      height: z.number().int().min(0).max(16_384),
    }),
  }),
  'preview:close-view': empty,
  'hub:work-tree': z.strictObject({ projectId: id }),
  'setup:diagnose': empty,
  'setup:install-cli': z.strictObject({ tool: z.enum(['git', 'node', 'claude', 'codex', 'agy', 'copilot']) }),
  'setup:login-cli': z.strictObject({ tool: cli }),
  'project:list': empty,
  'project:pick-dir': z.strictObject({ defaultPath: filePath.optional() }),
  'project:inspect-dir': z.strictObject({ dirPath: filePath }),
  'project:create': z.looseObject({
    setupModel: z.strictObject({
      cli,
      model: z.string().min(1).max(120),
      effort: z.string().min(1).max(32),
    }).optional(),
  }),
  'project:open': z.strictObject({ dirPath: filePath }),
  'project:rules-read': z.strictObject({ projectId: id }),
  'project:rules-write': z.discriminatedUnion('mode', [
    z.strictObject({ projectId: id, mode: z.literal('common'), commonRules: z.string() }),
    z.strictObject({ projectId: id, mode: z.literal('single'), fileName: projectRuleFileName, content: z.string() }),
  ]),
  'project:plans-update': z.strictObject({ projectId: id, plans: PERSONAL_PLANS_SCHEMA.nullable() }),
  'project:delete': z.strictObject({ projectId: id, mode: z.enum(['unlist', 'trash']), confirmName: noControl(240) }),
  'project:roles-update': z.strictObject({ projectId: projectRoleId, roles: PROJECT_ROLES_SCHEMA }),
  'project:role-proposal-decide': z.strictObject({
    projectId: projectRoleId,
    proposalId: projectRoleId,
    decision: z.enum(['accept', 'reject']),
    overrideRole: PROJECT_ROLE_SCHEMA.optional(),
    irreversibleAck: z.boolean().optional(),
    feedback: z.string().max(1_000).refine((v) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v), '제어 문자는 허용하지 않습니다.').optional(),
  }),
  // 3.6.0(DEC-495): 프로젝트 단위 권한. 세션 모드와 같은 5종('full-access' 포함). 전역 기본값(`settings:global-update`)은 4종 제한 유지.
  'project:set-permission-mode': z.strictObject({ projectId: id, mode: sessionPermissionMode }),
  'project:restructure-apply': z.strictObject({
    projectId: projectRoleId,
    action: z.enum(['schedule', 'apply-now', 'cancel']),
    proposalId: projectRoleId.optional(),
    roles: PROJECT_ROLES_SCHEMA.optional(),
    irreversibleAck: z.boolean().optional(),
    feedback: z.string().max(1_000).refine((v) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v), '제어 문자는 허용하지 않습니다.').optional(),
  }),
  'quota:probe': z.strictObject({ forceRefresh: z.boolean().optional() }),
  'settings:global-read': empty,
  'settings:global-update': z.strictObject({ patch: globalSettings.partial() }),
  'remote-approval:totp-status': empty,
  'remote-approval:totp-begin': empty,
  'remote-approval:totp-confirm': z.strictObject({ code: z.string().trim().regex(/^[0-9]{6}$/) }),
  'remote-approval:totp-reset': empty,
  'activity:summary': z.strictObject({ projectId: id.nullish(), days: z.number().int().min(1).max(366).optional() }),
  'project:bg-status': empty,
  'role:failover-state': z.strictObject({ projectId: id }),
  'role:failover-trigger': z.strictObject({
    projectId: id,
    roleKey: id,
    candidateCli: cli.optional(),
    selection: selection.optional(),
    allowHighCost: z.boolean().optional(),
  }),
  'role:failover-return': z.strictObject({ projectId: id, roleKey: id, force: z.boolean().optional() }),
  'app:shutdown-start': z.strictObject({ force: z.boolean().optional() }),
  'app:shutdown-cancel': empty,
  'app:update-state': empty,
  'app:update-check': empty,
  'app:update-download': empty,
  'app:update-install': empty,
  'setup-session:recommend': z.strictObject({ plans: PERSONAL_PLANS_SCHEMA.optional() }),
  'setup-session:state': z.strictObject({ projectId: id }),
  'setup-session:action': z.strictObject({
    projectId: id,
    action: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('start'), topic: z.string().max(4_000).optional() }),
      z.strictObject({ type: z.literal('answer'), text: z.string().min(1).max(16_000) }),
      z.strictObject({ type: z.literal('revise-plan'), feedback: z.string().min(1).max(16_000) }),
      z.strictObject({ type: z.literal('confirm-plan') }),
      z.strictObject({ type: z.literal('set-org-mode'), mode: z.enum(['recommended', 'single-ai-split', 'single-ai-merged', 'custom']) }),
      z.strictObject({ type: z.literal('set-efficiency-stage'), stage: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]) }),
      z.strictObject({ type: z.literal('set-custom-roles'), roles: PROJECT_ROLES_SCHEMA }),
      z.strictObject({ type: z.literal('ack-notice') }),
      z.strictObject({ type: z.literal('apply'), transcript: z.string().max(200_000).optional() }),
      z.strictObject({ type: z.literal('abort') }),
    ]),
  }),
  'mcp-toolbox:state': z.strictObject({ projectId: id.nullish() }),
  'mcp-toolbox:set-enabled': z.strictObject({ serverId: id, enabled: z.boolean() }),
  'mcp-toolbox:add-custom': z.strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/),
    command: noControl(512),
    args: z.array(noControl(512)).max(32),
    requiredEnv: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).max(16).optional(),
    hasWriteTools: z.boolean().optional(),
  }),
  'mcp-toolbox:remove-custom': z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/) }),
  'mcp-toolbox:set-role-bindings': z.strictObject({
    projectId: id,
    roleKey: id,
    serverIds: z.array(id).max(32),
  }),
  'mcp-toolbox:test-connection': z.strictObject({
    serverId: id,
  }),
  'chat:send-mention': z.strictObject({
    projectId: id,
    targetRoleKey: id,
    text: z.string().min(1).max(32_000),
  }),
  'shell:run-code-block': z.strictObject({
    projectId: id,
    runId: id,
    language: noControl(32),
    code: z.string().min(1).max(16_384),
    confirmedHighRisk: z.boolean().optional(),
  }),
  'shell:abort-code-block': z.strictObject({
    runId: id,
  }),
  'chat:compact': z.strictObject({
    sessionId: id,
    instructions: z.string().max(4_000).optional(),
  }),
  'chat:commands': z.strictObject({
    sessionId: id,
  }),
  'computer-use:grant': z.strictObject({
    sessionId: id,
    action: z.enum(['grant', 'revoke']),
    taskId: id.nullable().optional(),
  }),
  'model:catalog': z.strictObject({ forceRefresh: z.boolean().optional() }),
  'dev-mode:diagnostics': z.strictObject({ projectId: id.nullish() }),
  'dev-mode:reset-defaults': empty,
  'dev-mode:apply-exception': z.strictObject({
    projectId: id,
    kind: z.enum(['command-prefix', 'path-prefix']),
    pattern: noControl(240),
    reason: noControl(300),
  }),
  'drive-backup:scan': z.strictObject({
    projectId: id,
    minFileSizeMb: z.number().int().min(1).max(10_240).optional(),
    includePaths: z.array(noControl(500)).max(64).optional(),
  }),
  'drive-backup:run': z.strictObject({
    projectId: id,
    relativePaths: z.array(noControl(500)).max(128).optional(),
  }),
  'drive-backup:list': z.strictObject({ projectId: id }),
  'drive-backup:restore': z.strictObject({
    projectId: id,
    backupId: id,
    relativePath: noControl(500),
  }),
  'drive-backup:set-google-token': z.strictObject({
    accessToken: noControl(4_096).optional(),
    refreshToken: noControl(4_096).optional(),
    clientId: noControl(512).optional(),
    clientSecret: noControl(512).optional(),
  }),
  'drive-backup:clear-google-token': empty,
} as const satisfies Record<IpcInvokeChannel, z.ZodType>;

export const SEND_SCHEMAS = {
  // 사용자 입력은 붙여넣기 포함 최대 64 KiB. 'automation' 같은 다른 source는 렌더러에서 올 수 없다.
  'session:input': z.strictObject({ sessionId: id, data: z.string().min(1).max(65_536), source: z.enum(['user', 'terminal-reply']) }),
  'session:resize': z.strictObject({ sessionId: id, cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(1000) }),
  'session:ack': z.strictObject({ sessionId: id, seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  'chat:approval-decide': z.strictObject({
    sessionId: id, approvalId: id, decision: z.enum(['allow-once', 'allow-session', 'deny', 'cancel']),
  }),
  'model:switch-decide': z.strictObject({ switchId: id, approve: z.boolean() }),
  'gate:decide': z.strictObject({ gateId: id, choice: z.enum(['send', 'hold', 'manual']) }),
  'chain:estop': z.strictObject({ active: z.boolean() }),
} as const satisfies Record<IpcSendChannel, z.ZodType>;
