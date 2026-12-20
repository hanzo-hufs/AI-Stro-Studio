import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type {
  CliQuotaPayload,
  HeadFailoverSettings,
  PersonalPlansConfig,
  ProjectSummary,
  RoleFailoverStatePayload,
} from '../../../contracts/ipc-channels';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';

const CLI_IDS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot'];
const RESET_BASE = '2026-12-15T00:00:00.000Z';

export interface FailoverScenario {
  readonly id: string;
  readonly description: string;
  readonly project: ProjectSummary;
  readonly settings: HeadFailoverSettings;
  readonly quotas: Readonly<Record<CliId, CliQuotaPayload>>;
  readonly states: readonly RoleFailoverStatePayload[];
  readonly details?: Readonly<Record<string, unknown>>;
  readonly transcript?: readonly ChatTranscriptItem[];
}

function project(
  id: string,
  plans: PersonalPlansConfig = {
    claude: 'max',
    codex: 'plus',
    gemini: 'pro',
    copilot: 'pro_student',
  },
): ProjectSummary {
  return {
    id,
    name: `Failover fixture ${id}`,
    initials: 'FF',
    dirPath: `C:\\fixtures\\${id}`,
    kitVersion: '1.0',
    orgPreset: 'B',
    plans,
    roles: [
      { rank: 'Head', dept: '기획', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '코어', cli: 'claude', model: 'sonnet', effort: 'high' },
      { rank: 'Body', dept: '백엔드', cli: 'codex', model: 'sol', effort: 'medium' },
      { rank: 'Body', dept: '테스트', cli: 'copilot', model: 'auto', effort: 'medium' },
    ],
    hasHub: true,
    hasGit: true,
    lastOpenedAt: '2026-12-15T00:00:00.000Z',
    permissionMode: 'ask',
  };
}

function settings(
  takeoverMode: HeadFailoverSettings['takeoverMode'] = 'confirm',
  candidatePriority: readonly CliId[] = ['agy', 'claude', 'codex', 'copilot'],
): HeadFailoverSettings {
  return {
    enabled: true,
    takeoverMode,
    autoReturnOnRecovery: true,
    candidatePriority,
    handoverRecentTurns: 10,
  };
}

function quota(
  cli: CliId,
  condition: CliQuotaPayload['condition'],
  remainingPct: number,
  resetsAt: string | null = '2026-12-15T04:00:00.000Z',
  disabled = false,
): CliQuotaPayload {
  const window = {
    windowLabel: '5h' as const,
    remainingPct,
    usedPct: 100 - remainingPct,
    resetsAt,
  };
  return {
    cli,
    detectedAt: '2026-12-15T00:00:00.000Z',
    installed: !disabled,
    loggedIn: disabled ? null : true,
    detectedPlan: disabled ? null : 'fixture-plan',
    rawPlanLabel: disabled ? null : 'Fixture plan',
    fiveHour: disabled ? null : window,
    weekly: disabled ? null : { ...window, windowLabel: 'weekly' },
    condition,
    source: disabled ? 'unavailable' : 'cli-live',
    error: null,
  };
}

function quotas(
  overrides: Partial<Record<CliId, CliQuotaPayload>>,
): Readonly<Record<CliId, CliQuotaPayload>> {
  const defaults: Record<CliId, CliQuotaPayload> = {
    claude: quota('claude', 'fresh', 80),
    codex: quota('codex', 'fresh', 100),
    agy: quota('agy', 'fresh', 80),
    copilot: quota('copilot', 'fresh', 80),
    deepseek: { ...quota('deepseek', 'exhausted', 0), installed: false, loggedIn: false },
    grok: { ...quota('grok', 'exhausted', 0), installed: false, loggedIn: false },
  };
  for (const cli of CLI_IDS) {
    if (overrides[cli]) defaults[cli] = overrides[cli];
  }
  return defaults;
}

function state(
  projectId: string,
  status: RoleFailoverStatePayload['status'],
  actingCli: CliId | null,
  updates: Partial<RoleFailoverStatePayload> = {},
): RoleFailoverStatePayload {
  const actingProviderSessionKey = actingCli ? `head-acting:${actingCli}` : null;
  const actingModel: ModelSelection | null = actingCli
    ? { model: actingCli === 'copilot' ? 'auto' : `${actingCli}-fixture`, effort: 'medium' }
    : null;
  return {
    projectId,
    scope: 'Head',
    roleKey: 'role-0',
    status,
    originalCli: 'agy',
    originalModel: null,
    actingCli,
    actingModel,
    actingProviderSessionKey,
    hotSwapped: status === 'acting' || status === 'return-pending',
    reason: status === 'normal' ? null : 'fixture-reason',
    originalResetsAt: null,
    startedAt: status === 'acting' || status === 'return-pending' ? RESET_BASE : null,
    updatedAt: RESET_BASE,
    ...updates,
  };
}

const longAssistantOutput = `긴 출력 더미. 실제 데이터가 아닙니다. ${'반복 출력 샘플입니다. '.repeat(900)}`;

export const SCENARIO_TRANSCRIPT_HANDOVER: readonly ChatTranscriptItem[] = [
  { kind: 'user', id: 'turn-01-user', at: RESET_BASE, turnId: 'turn-01', text: '테스트 사용자 dev@example.com', origin: 'user' },
  { kind: 'assistant', id: 'turn-02-assistant', at: RESET_BASE, turnId: 'turn-02', markdown: '가짜 토큰 `sk-test-dummy-1234567890`은 마스킹 테스트용입니다.' },
  { kind: 'user', id: 'turn-03-user', at: RESET_BASE, turnId: 'turn-03', text: '두 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-04-assistant', at: RESET_BASE, turnId: 'turn-04', markdown: '두 번째 응답' },
  { kind: 'user', id: 'turn-05-user', at: RESET_BASE, turnId: 'turn-05', text: '세 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-06-assistant', at: RESET_BASE, turnId: 'turn-06', markdown: '세 번째 응답' },
  { kind: 'user', id: 'turn-07-user', at: RESET_BASE, turnId: 'turn-07', text: '네 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-08-assistant', at: RESET_BASE, turnId: 'turn-08', markdown: '네 번째 응답' },
  { kind: 'user', id: 'turn-09-user', at: RESET_BASE, turnId: 'turn-09', text: '다섯 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-10-assistant', at: RESET_BASE, turnId: 'turn-10', markdown: '다섯 번째 응답' },
  { kind: 'user', id: 'turn-11-user', at: RESET_BASE, turnId: 'turn-11', text: '여섯 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-12-assistant', at: RESET_BASE, turnId: 'turn-12', markdown: '여섯 번째 응답' },
  { kind: 'user', id: 'turn-13-user', at: RESET_BASE, turnId: 'turn-13', text: '일곱 번째 질문', origin: 'user' },
  { kind: 'assistant', id: 'turn-14-assistant', at: RESET_BASE, turnId: 'turn-14', markdown: '일곱 번째 응답' },
  { kind: 'assistant', id: 'turn-15-assistant-long', at: RESET_BASE, turnId: 'turn-15', markdown: longAssistantOutput },
];

export const SCENARIO_CONFIRM_TAKEOVER_AND_AUTO_RETURN: FailoverScenario = {
  id: 'confirm-takeover-and-auto-return',
  description: 'Gemini 한도 소진으로 Claude가 취임하고, 대행 중 BUSY이면 복구를 예약해 IDLE_PROMPT에서 원대복귀한다.',
  project: project('confirm-return'),
  settings: settings('confirm'),
  quotas: quotas({
    agy: quota('agy', 'exhausted', 0),
    claude: quota('claude', 'fresh', 65),
  }),
  states: [
    state('confirm-return', 'takeover-pending', 'claude'),
    state('confirm-return', 'acting', 'claude'),
    state('confirm-return', 'return-pending', 'claude', { originalResetsAt: '2026-12-15T01:00:00.000Z' }),
    state('confirm-return', 'normal', null),
  ],
  details: {
    originalHeadRecoveryPct: 25,
    actingSessionStateAtReturnRequest: 'BUSY',
    returnAtSessionState: 'IDLE_PROMPT',
    transition: ['normal', 'takeover-pending', 'acting', 'return-pending', 'normal'],
  },
};

export const SCENARIO_SKIP_DISABLED_AND_EXHAUSTED: FailoverScenario = {
  id: 'skip-disabled-and-exhausted',
  description: '소진된 1순위와 비활성화된 2순위를 건너뛰고 Copilot을 자동 선출한다.',
  project: project('skip-disabled', {
    claude: 'max',
    codex: 'disabled',
    gemini: 'pro',
    copilot: 'pro_student',
  }),
  settings: settings('auto', ['claude', 'codex', 'copilot', 'agy']),
  quotas: quotas({
    claude: quota('claude', 'exhausted', 0),
    codex: quota('codex', 'fresh', 100, '2026-12-15T04:00:00.000Z', true),
    copilot: quota('copilot', 'fresh', 70),
  }),
  states: [state('skip-disabled', 'acting', 'copilot')],
  details: { skippedCandidates: ['claude:exhausted', 'codex:disabled'], selectedCandidate: 'copilot' },
};

export const SCENARIO_ALL_EXHAUSTED: FailoverScenario = {
  id: 'all-exhausted',
  description: '활성화된 4개 CLI가 모두 소진되면 all-exhausted와 가장 빠른 초기화 시각을 표시한다.',
  project: project('all-exhausted'),
  settings: settings('auto'),
  quotas: quotas({
    claude: quota('claude', 'exhausted', 0, '2026-12-15T03:00:00.000Z'),
    codex: quota('codex', 'exhausted', 0, '2026-12-15T02:00:00.000Z'),
    agy: quota('agy', 'exhausted', 0, '2026-12-15T04:00:00.000Z'),
    copilot: quota('copilot', 'exhausted', 0, '2026-12-15T05:00:00.000Z'),
  }),
  states: [state('all-exhausted', 'all-exhausted', null, { originalResetsAt: null })],
  details: { nextResetCli: 'codex', nextResetAt: '2026-12-15T02:00:00.000Z' },
};

export const SCENARIO_CHATTERING_RECOVERY: FailoverScenario = {
  id: 'chattering-recovery',
  description: '원래 Head의 3% 반등은 복귀로 처리하지 않고 5% 이상부터 복구 절차를 시작한다.',
  project: project('chattering'),
  settings: settings('auto'),
  quotas: quotas({ agy: quota('agy', 'exhausted', 0) }),
  states: [
    state('chattering', 'acting', 'claude'),
    state('chattering', 'acting', 'claude'),
    state('chattering', 'return-pending', 'claude', { originalResetsAt: '2026-12-15T01:00:00.000Z' }),
  ],
  details: {
    originalHeadRecoveryReadings: [0, 3, 5],
    decisionAt3Pct: 'remain-acting',
    decisionAt5Pct: 'begin-return',
  },
};

export const SCENARIO_RESTART_RECOVERY: FailoverScenario = {
  id: 'restart-recovery',
  description: '앱 재시작 시 userData/head-failover.json의 acting 상태를 복원한다.',
  project: project('restart'),
  settings: settings('auto'),
  quotas: quotas({ agy: quota('agy', 'exhausted', 0) }),
  states: [state('restart', 'acting', 'claude')],
  details: {
    persistencePath: 'userData/head-failover.json',
    restoredAfterRestart: true,
  },
};

export const SCENARIO_TRANSCRIPT_HANDOVER_SCENARIO: FailoverScenario = {
  id: 'transcript-handover',
  description: '15개 대화 턴의 인계 입력으로 10턴 절삭·12KB 상한·민감 정보 마스킹을 검증한다.',
  project: project('transcript-handover'),
  settings: settings(),
  quotas: quotas({ agy: quota('agy', 'exhausted', 0) }),
  states: [state('transcript-handover', 'takeover-pending', 'claude')],
  details: { retainedRecentTurns: 10, maxBriefingBytes: 12 * 1024, maskingRequired: true },
  transcript: SCENARIO_TRANSCRIPT_HANDOVER,
};

export const FAILOVER_SCENARIOS: readonly FailoverScenario[] = [
  SCENARIO_CONFIRM_TAKEOVER_AND_AUTO_RETURN,
  SCENARIO_SKIP_DISABLED_AND_EXHAUSTED,
  SCENARIO_ALL_EXHAUSTED,
  SCENARIO_CHATTERING_RECOVERY,
  SCENARIO_RESTART_RECOVERY,
  SCENARIO_TRANSCRIPT_HANDOVER_SCENARIO,
];
