import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, PersonalPlansConfig, RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { PROACTIVE_CASES, SCENARIO_CONFIRM_TAKEOVER_AND_AUTO_RETURN, SCENARIO_TRANSCRIPT_HANDOVER } from '../../fixtures/failover';
import {
  BRIEF_MAX_KIB,
  buildReturnBrief,
  buildTakeoverBrief,
  classifyModelTier,
  createHeadFailoverStateStore,
  evaluateProactiveApproval,
  HANDOVER_BRIEF_MAX_BYTES,
  isOriginalHeadRecovered,
  matchEquivalentModel,
  selectActingRoleCandidate,
  appendHandoverLog,
  type PersistedRoleFailover,
} from '../../../src/main/failover';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ai-stro-failover-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const cliIds = ['claude', 'codex', 'agy', 'copilot'] as const;

function quota(
  cli: CliId,
  condition: CliQuotaPayload['condition'] = 'fresh',
  remainingPct = 80,
  updates: Partial<CliQuotaPayload> = {},
): CliQuotaPayload {
  const window = { windowLabel: '5h' as const, remainingPct, usedPct: 100 - remainingPct, resetsAt: null };
  return {
    cli,
    detectedAt: '2026-12-15T00:00:00.000Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'fixture-plan',
    rawPlanLabel: 'Fixture plan',
    fiveHour: window,
    weekly: { ...window, windowLabel: 'weekly' },
    condition,
    source: 'cli-live',
    error: null,
    ...updates,
  };
}

function snapshots(
  overrides: Partial<Record<CliId, CliQuotaPayload>> = {},
): Readonly<Record<CliId, CliQuotaPayload>> {
  const values: Record<CliId, CliQuotaPayload> = {
    claude: quota('claude'),
    codex: quota('codex'),
    agy: quota('agy'),
    copilot: quota('copilot'),
    deepseek: { ...quota('deepseek'), installed: false, loggedIn: false },
    grok: { ...quota('grok'), installed: false, loggedIn: false },
  };
  for (const cli of cliIds) if (overrides[cli]) values[cli] = overrides[cli];
  return values;
}

const plans: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro_student',
};

function headState(): RoleFailoverStatePayload {
  return SCENARIO_CONFIRM_TAKEOVER_AND_AUTO_RETURN.states[1]!;
}

function appendFakeSecrets(items: readonly ChatTranscriptItem[]): readonly ChatTranscriptItem[] {
  return items.map((item) => {
    if (item.kind === 'assistant' && item.turnId === 'turn-14') {
      return { ...item, markdown: `${item.markdown} dev@example.com sk-test-dummy-1234567890` };
    }
    return item;
  });
}

describe('model tier matcher', () => {
  it('classifies the four tiers and maps every tier to all four CLIs', () => {
    const classifications = [
      ['claude', { model: 'claude-haiku-4', effort: 'medium' }, 'light'],
      ['codex', { model: 'gpt-6.2-sol', effort: 'medium' }, 'standard'],
      ['agy', { model: 'gemini-4-neon', effort: 'high' }, 'high'],
      ['copilot', { model: 'auto', effort: 'xhigh' }, 'flagship'],
      ['claude', { model: 'claude-fable-5-2', effort: 'high' }, 'flagship'],
      ['codex', { model: 'gpt-6.2-astra', effort: 'medium' }, 'flagship'],
      ['agy', { model: 'gemini-4-neon', effort: 'max' }, 'flagship'],
      ['copilot', { model: 'claude-opus-4.6', effort: 'medium' }, 'high'],
      ['codex', { model: 'gpt-6-luna', effort: 'medium' }, 'light'],
      ['agy', { model: 'gemini-4-hydrogen', effort: 'medium' }, 'light'],
      ['claude', { model: 'claude-sonnet-5-5', effort: 'low' }, 'light'],
      ['codex', { model: 'gpt-6.2-sol', effort: 'none' }, 'light'],
    ] as const;
    for (const [cli, selection, tier] of classifications) {
      expect(classifyModelTier(cli, selection)).toBe(tier);
    }
    expect(classifyModelTier('codex', { model: 'gpt-6.2-astra', effort: 'ultra' })).toBe('flagship');
    expect(classifyModelTier('claude', null)).toBe('standard');

    for (const tier of ['light', 'standard', 'high', 'flagship'] as const) {
      const originalSelection = tier === 'flagship'
        ? { model: 'claude-fable-5-2', effort: 'high' }
        : tier === 'high'
          ? { model: 'claude-sonnet-5-5', effort: 'high' }
          : tier === 'light'
            ? { model: 'claude-haiku-4', effort: 'medium' }
            : { model: 'claude-sonnet-5-5', effort: 'medium' };
      for (const targetCli of cliIds) {
        const match = matchEquivalentModel({
          originalCli: 'claude',
          originalSelection,
          targetCli,
          allowHighCost: true,
        });
        expect(match.tier).toBe(tier);
        expect(match.matchedTier).toBe(tier);
        const expected = {
          claude: {
            light: 'haiku',
            standard: 'claude-sonnet-5-5',
            high: 'claude-sonnet-5-5',
            flagship: 'claude-fable-5-2',
          },
          codex: {
            light: 'gpt-6-luna',
            standard: 'gpt-6.2-sol',
            high: 'gpt-6.2-sol',
            flagship: 'gpt-6.2-astra',
          },
          agy: {
            light: 'gemini-4-hydrogen',
            standard: 'gemini-4-neon',
            high: 'gemini-4-neon',
            flagship: 'gemini-4-neon',
          },
          copilot: {
            light: 'auto',
            standard: 'auto',
            high: 'claude-sonnet-4.6',
            flagship: 'claude-opus-4.6',
          },
        } as const;
        expect(match.selection.model).toBe(expected[targetCli][tier]);
      }
    }
  });

  it('keeps flagship upgrades behind the G-19 allowHighCost opt-in', () => {
    const match = matchEquivalentModel({
      originalCli: 'agy',
      originalSelection: { model: 'gemini-4-neon', effort: 'xhigh' },
      targetCli: 'codex',
    });
    expect(match).toEqual({
      tier: 'flagship',
      matchedTier: 'high',
      selection: { model: 'gpt-6.2-sol', effort: 'high' },
      downgradedFromFlagship: true,
    });
    expect(matchEquivalentModel({
      originalCli: 'agy',
      originalSelection: { model: 'gemini-4-neon', effort: 'xhigh' },
      targetCli: 'codex',
      allowHighCost: true,
    }).selection).toEqual({ model: 'gpt-6.2-astra', effort: 'high' });
  });
});

describe('acting role candidate ranker', () => {
  it('selects separate Head and Body slots, honors eligibility and matches original performance', () => {
    const input = {
      originalRoleKey: 'role-4',
      originalCli: 'codex' as const,
      originalSelection: { model: 'gpt-6.2-sol', effort: 'high' },
      plans,
      snapshots: snapshots({ claude: quota('claude', 'tired', 45), agy: quota('agy', 'fresh', 70) }),
      priority: ['claude', 'agy', 'copilot'] as const,
    };
    const head = selectActingRoleCandidate(input);
    const body = selectActingRoleCandidate({ ...input, scope: 'Body' });

    expect(head?.cli).toBe('agy');
    expect(head?.roleKey).toBe('head-acting:agy');
    expect(body?.roleKey).toBe('body-acting:role-4:agy');
    expect(body?.selection).toEqual({ model: 'gemini-4-neon', effort: 'high' });

    const preferred = selectActingRoleCandidate({ ...input, preferredCli: 'claude' });
    expect(preferred?.cli).toBe('claude');
  });

  it('returns null when all alternatives are unavailable and only recovers at a valid 5% threshold', () => {
    const allExhausted = snapshots({
      claude: quota('claude', 'exhausted', 0),
      codex: quota('codex', 'exhausted', 0),
      agy: quota('agy', 'exhausted', 0),
      copilot: quota('copilot', 'exhausted', 0),
    });
    expect(selectActingRoleCandidate({
      originalRoleKey: 'role-0',
      originalCli: 'agy',
      plans,
      snapshots: allExhausted,
      priority: cliIds,
    })).toBeNull();

    const original = quota('agy', 'fresh', 3);
    expect(isOriginalHeadRecovered(original)).toBe(false);
    expect(isOriginalHeadRecovered(quota('agy', 'fresh', 5))).toBe(true);
    expect(isOriginalHeadRecovered(quota('agy', 'exhausted', 100))).toBe(false);
    expect(isOriginalHeadRecovered(quota('agy', 'fresh', 101))).toBe(false);
    expect(isOriginalHeadRecovered(original, 101)).toBe(false);

    const ranked = selectActingRoleCandidate({
      originalRoleKey: 'role-0',
      originalCli: 'agy',
      plans: { ...plans, claude: 'disabled', codex: 'disabled', copilot: 'disabled' },
      snapshots: snapshots({ claude: quota('claude'), codex: quota('codex'), copilot: quota('copilot') }),
      priority: cliIds,
    });
    expect(ranked).toBeNull();

    const installedFallback = selectActingRoleCandidate({
      originalRoleKey: 'role-0',
      originalCli: 'agy',
      plans,
      snapshots: snapshots({
        claude: quota('claude', 'fresh', 80, { installed: false }),
        codex: quota('codex', 'fresh', 80, { loggedIn: false }),
      }),
      priority: ['claude', 'codex', 'copilot'],
      originalSelection: { model: 'gemini-4-neon', effort: 'xhigh' },
    });
    expect(installedFallback?.cli).toBe('copilot');
    expect(installedFallback?.matchedTier).toBe('high');
    expect(installedFallback?.downgradedFromFlagship).toBe(true);
  });
});

describe('handover brief builder', () => {
  it('builds Head/Body takeover and return briefs, masks secrets, trims turns and enforces the brief byte cap', async () => {
    const root = await temporaryDirectory();
    const planDir = path.join(root, '_ai_hub', '00_plan');
    await mkdir(planDir, { recursive: true });
    await Promise.all([
      writeFile(path.join(planDir, 'STATUS.md'), '현재 단계: Phase 1 진행 중', 'utf8'),
      writeFile(path.join(planDir, 'DECISION_LOG.md'), Array.from({ length: 7 }, (_, index) => `| DEC-${50 + index} | 결정 ${index} |`).join('\n'), 'utf8'),
      writeFile(path.join(planDir, 'ROSTER.md'), 'Head: Gemini / Body: Claude, Codex, Copilot', 'utf8'),
      writeFile(path.join(planDir, 'CONTRACTS.md'), '등록부 리비전: rev-11', 'utf8'),
    ]);

    const common = {
      projectRoot: root,
      originalCli: 'agy' as const,
      actingCli: 'claude' as const,
      originalRoleKey: 'role-0',
      actingRoleKey: 'head-acting:claude',
      recentItems: appendFakeSecrets(SCENARIO_TRANSCRIPT_HANDOVER),
    };
    const headTakeover = await buildTakeoverBrief(common);
    const headReturn = await buildReturnBrief(common);
    const bodyTakeover = await buildTakeoverBrief({
      ...common,
      scope: 'Body',
      originalRoleKey: 'role-4',
      actingRoleKey: 'body-acting:role-4:claude',
      activeTaskId: 'TASK-039-H1',
      originalReportPath: '_ai_hub/codex/reports/TASK-039_report.md',
      taskSummary: '중단된 작업을 안전하게 마무리합니다.',
      gitStatusShort: ' M app/src/main/failover/core.ts',
    });
    const bodyReturn = await buildReturnBrief({
      ...common,
      scope: 'Body',
      originalRoleKey: 'role-4',
      actingRoleKey: 'body-acting:role-4:claude',
      activeTaskId: 'TASK-039-H1',
      originalReportPath: '_ai_hub/codex/reports/TASK-039_report.md',
      taskSummary: '중단된 작업을 안전하게 마무리합니다.',
      gitStatusShort: ' M app/src/main/failover/core.ts',
    });

    for (const brief of [headTakeover, headReturn, bodyTakeover, bodyReturn]) {
      expect(Buffer.byteLength(brief, 'utf8')).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
      expect(brief).toContain('10턴');
      expect(brief).not.toContain('dev@example.com');
      expect(brief).not.toContain('sk-test-dummy-1234567890');
      expect(brief).toContain('[이메일 마스킹]');
      expect(brief).toContain('[비밀값 마스킹]');
    }
    expect(headTakeover).toContain('Phase 1 진행 중');
    expect(headTakeover).toContain('DEC-56');
    expect(headTakeover).toContain('rev-11');
    expect(headTakeover).toContain('## 교체 메타');
    expect(headTakeover).not.toContain('두 번째 질문');
    expect(headTakeover).toContain('일곱 번째 응답');
    const overflowItems: ChatTranscriptItem[] = [
      ...appendFakeSecrets(SCENARIO_TRANSCRIPT_HANDOVER),
      {
        kind: 'assistant', id: 'overflow', at: '2026-12-15T00:00:00.000Z', turnId: 'overflow',
        markdown: `상한확인 ${'나'.repeat(40_000)}`,
      },
    ];
    const overflowBrief = await buildTakeoverBrief({ ...common, recentItems: overflowItems, recentTurns: 30 });
    expect(Buffer.byteLength(overflowBrief, 'utf8')).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    expect(overflowBrief).toContain(`${BRIEF_MAX_KIB} KiB 상한`);
    expect(headReturn).toContain('원대복귀 브리핑');
    expect(bodyTakeover).toContain('TASK-039-H1');
    expect(bodyTakeover).toContain('_ai_hub/codex/reports/TASK-039_report.md');
    expect(bodyTakeover).toContain('git status');
    expect(bodyReturn).toContain('원대복귀 브리핑');

    const oneTurn = await buildTakeoverBrief({ ...common, recentTurns: 0 });
    expect(oneTurn).toContain('최근 대화:');
    expect(oneTurn).toContain('포함한 최근 대화: 1턴');
  });
});

function persistedOf(payload: RoleFailoverStatePayload, actingSessionId: string | null): PersistedRoleFailover {
  return {
    scope: payload.scope,
    roleKey: payload.roleKey,
    originalCli: payload.originalCli,
    status: payload.status,
    actingCli: payload.actingCli,
    actingModel: payload.actingModel,
    actingSessionId,
    actingProviderSessionKey: payload.actingProviderSessionKey,
    originalModel: payload.originalModel,
    hotSwapped: payload.hotSwapped,
    reason: payload.reason,
    originalResetsAt: payload.originalResetsAt,
    startedAt: payload.startedAt,
    updatedAt: payload.updatedAt,
  };
}

describe('Head failover state store and handover log', () => {
  it('persists strict Head and Body state atomically and restores it in a fresh store instance', async () => {
    const userDataDir = await temporaryDirectory();
    const store = createHeadFailoverStateStore({ userDataDir });
    const head = persistedOf(headState(), 'session-claude-acting');
    const body: PersistedRoleFailover = {
      scope: 'Body',
      roleKey: 'role-4',
      originalCli: 'codex',
      status: 'acting',
      actingCli: 'claude',
      actingModel: { model: 'claude-sonnet-5-5', effort: 'high' },
      actingSessionId: 'session-body-acting',
      actingProviderSessionKey: 'body-acting:role-4:claude',
      originalModel: null,
      hotSwapped: true,
      reason: '한도 소진',
      originalResetsAt: null,
      startedAt: null,
      updatedAt: '2026-12-15T00:00:00.000Z',
    };

    await Promise.all([
      store.setRoleFailover(headState().projectId, head.roleKey, head),
      store.setRoleFailover(headState().projectId, 'role-4', body),
    ]);
    const reopened = createHeadFailoverStateStore({ userDataDir });
    const restored = await reopened.getRoleFailovers(headState().projectId);

    expect(restored[head.roleKey]).toEqual(head);
    expect(restored['role-4']).toEqual(body);
    expect(await readdir(userDataDir)).toContain('head-failover.json');
    await expect(reopened.setRoleFailover(headState().projectId, 'role-3', body)).rejects.toThrow(/roleKey/);
  });

  it('moves corrupt or non-strict JSON aside and starts from a valid empty snapshot', async () => {
    const userDataDir = await temporaryDirectory();
    await writeFile(path.join(userDataDir, 'head-failover.json'), JSON.stringify({
      schemaVersion: 1,
      projects: {},
      unexpected: true,
    }), 'utf8');
    const store = createHeadFailoverStateStore({ userDataDir });

    expect(await store.load()).toEqual({ schemaVersion: 2, projects: {} });
    const files = await readdir(userDataDir);
    expect(files.some((file) => file.startsWith('head-failover.corrupt-'))).toBe(true);
    expect(JSON.parse(await readFile(path.join(userDataDir, 'head-failover.json'), 'utf8'))).toEqual({
      schemaVersion: 2,
      projects: {},
    });
  });

  it('appends metadata only and rejects a symlinked HANDOVER_LOG target', async () => {
    const root = await temporaryDirectory();
    const planDir = path.join(root, '_ai_hub', '00_plan');
    await mkdir(planDir, { recursive: true });
    await appendHandoverLog({
      projectRoot: root,
      entry: {
        timestamp: '2026-12-15T00:00:00.000Z',
        scope: 'Body',
        event: 'takeover',
        originalCli: 'codex',
        actingCli: 'copilot',
        reason: 'dev@example.com sk-test-dummy-1234567890 Bearer abcdef123456',
      },
    });
    const logPath = path.join(planDir, 'HANDOVER_LOG.md');
    const log = await readFile(logPath, 'utf8');
    expect(log).toContain('| Body | takeover | codex | copilot |');
    expect(log).not.toContain('dev@example.com');
    expect(log).not.toContain('sk-test-dummy-1234567890');
    expect(log).not.toContain('Bearer abcdef123456');
    expect(log).not.toContain('대화 본문');

    const outside = path.join(root, 'outside.txt');
    await writeFile(outside, 'outside', 'utf8');
    await rm(logPath);
    const outsidePlanDir = path.join(root, 'outside-plan');
    await mkdir(outsidePlanDir);
    await rm(planDir, { recursive: true });
    try {
      await symlink(outsidePlanDir, planDir, 'junction');
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : null;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return;
      throw error;
    }
    await expect(appendHandoverLog({
      projectRoot: root,
      entry: {
        timestamp: '2026-12-15T00:00:00.000Z',
        scope: 'Head',
        event: 'return',
        originalCli: 'agy',
        actingCli: 'claude',
        reason: '복귀',
      },
    })).rejects.toThrow(/심볼릭 링크/);
    await rm(planDir, { recursive: true });
    await mkdir(planDir);
    await symlink(outsidePlanDir, logPath, 'junction');
    await expect(appendHandoverLog({
      projectRoot: root,
      entry: {
        timestamp: '2026-12-15T00:00:00.000Z',
        scope: 'Head',
        event: 'return',
        originalCli: 'agy',
        actingCli: 'claude',
        reason: '복귀',
      },
    })).rejects.toThrow(/일반 파일/);
    expect(await readFile(outside, 'utf8')).toBe('outside');
  });
});

describe('proactive approval policy', () => {
  it('matches all 20 fixture expectations with identical critical gates', () => {
    expect(PROACTIVE_CASES).toHaveLength(20);
    for (const event of PROACTIVE_CASES) {
      const result = evaluateProactiveApproval({
        permissionMode: 'proactive',
        event,
        workspaceRoot: 'C:\\workspace',
      });
      expect(result.autoApprove, event.id).toBe(event.expectedAutoApprove);
    }
  });

  it('never auto-approves outside proactive mode or critical requests', () => {
    const safeCase = PROACTIVE_CASES.find(({ id }) => id === 'workspace-file-edit')!;
    expect(evaluateProactiveApproval({
      permissionMode: 'ask',
      event: safeCase,
      workspaceRoot: 'C:\\workspace',
    })).toEqual({ autoApprove: false, reasons: ['mode-not-proactive'] });

    const critical = PROACTIVE_CASES.find(({ id }) => id === 'git-commit')!;
    const result = evaluateProactiveApproval({
      permissionMode: 'proactive',
      event: critical,
      workspaceRoot: 'C:\\workspace',
    });
    expect(result.autoApprove).toBe(false);
    expect(result.reasons).toContain('critical-gate:G-05');
  });
});
