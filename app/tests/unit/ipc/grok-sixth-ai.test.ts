/**
 * TASK-156 REQ-1·2·5: 6번째 AI Grok Build의 메인 배선 — 계약 6종 식별자·맵, 세션 저장 검증(엔진 grok-acp), 허브 폴더·지시서 파서·정규식,
 * 드라이버 팩토리(미설치·프로필 없음 안내), 자동 배정·한도 소진 제외, 권한대행 후보(Body 전용·최하위권), 역할 스키마(Body 전용),
 * 프로젝트 문서·폴더(GROK.md), 진단(설치 여부·버전만), 한도·QUOTA_STATE.json(구독형 4종 형식 유지), 대기열 저장.
 * 실제 grok 실행·외부 호출·인증 정보 없음.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_IDS, HIGH_COST_RULES, SUBSCRIPTION_CLI_IDS, SUPPORTED_EFFORTS } from '../../../contracts/cli-adapter';
import { AI_IDS } from '../../../contracts/hub-events';
import type { CliQuotaPayload, PersonalPlansConfig, ProjectCreateRequest, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { PROTOCOL_ENGINE_BY_CLI } from '../../../contracts/protocol-engine';
import { sessionSchema } from '../../../src/main/chat-store/validation';
import { createProtocolDriverFactory, GROK_MISSING } from '../../../src/main/chat/driver-factory';
import { selectActingRoleCandidate, type FailoverQuotaSnapshots } from '../../../src/main/failover/candidate-ranker';
import { resolveFailoverSettings } from '../../../src/main/failover/role-failover-service';
import { parseTask } from '../../../src/main/hub-watcher/task-parser';
import { AI_TO_CLI, parseRecommendedModel, planAutoDispatch, type TaskIssuedEvent } from '../../../src/main/ipc/auto-dispatch';
import { findTaskFile } from '../../../src/main/ipc/dispatch-confirm';
import { dispatchQueueStorage } from '../../../src/main/ipc/dispatch-queue';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';
import { normalizeSelection } from '../../../src/main/ipc/model-ids';
import { createQuotaService } from '../../../src/main/ipc/quota-service';
import { PERSONAL_PLANS_SCHEMA, PROJECT_ROLE_SCHEMA } from '../../../src/main/ipc/schemas';
import { createProjectService } from '../../../src/main/projects/registry';
import { diagnoseSetup } from '../../../src/main/setup/diagnose';
import { initialDirectories, initialDocuments, initialRootDocuments } from '../../../src/main/setup/project-documents';

function snap(cli: CliQuotaPayload['cli'], condition: CliQuotaPayload['condition'] = 'fresh', extra: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return { cli, detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, condition, source: 'cli-live', error: null, ...extra };
}

describe('식별자 전파(REQ-1)', () => {
  it('CliId 6종 목록과 맵 키 집합에 grok이 들어 있고, 구독형 4종은 deepseek·grok을 뺀다', () => {
    expect([...CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect([...SUBSCRIPTION_CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot']);
    for (const map of [HIGH_COST_RULES, SUPPORTED_EFFORTS, PROTOCOL_ENGINE_BY_CLI]) expect(Object.keys(map).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(PROTOCOL_ENGINE_BY_CLI.grok).toBe('grok-acp');
    expect(AI_TO_CLI.grok).toBe('grok');
    expect([...AI_IDS]).toContain('grok');
  });

  it('Grok 모델 이름은 슬러그 규칙을 따르고(grok-4.6), 지원하지 않는 추론 수준은 거절한다', () => {
    expect(normalizeSelection('grok', { model: 'grok-4.6', effort: 'medium' })).toEqual({ model: 'grok-4.6', effort: 'medium' });
    expect(() => normalizeSelection('grok', { model: 'grok-4.6', effort: 'ultra' })).toThrow('지원하지 않는 추론 수준입니다.');
  });
});

describe('세션 저장 검증(REQ-2 · 이전 기록 호환)', () => {
  const session = (over: Record<string, unknown> = {}) => ({
    projectId: 'p1', roleKey: 'role-1', cli: 'grok', engine: 'grok-acp', providerSessionId: null, model: 'grok-4.6', effort: 'medium', kickoffSent: false,
    historyFile: 'h-0123456789abcdef.jsonl', itemCount: 0, createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:00:00.000Z', ...over,
  });

  it('cli grok + 엔진 grok-acp 기록을 받고, 엔진이 어긋나면 거절한다. 이전 5종 기록은 그대로 통과한다', () => {
    expect(sessionSchema.safeParse(session()).success).toBe(true);
    expect(sessionSchema.safeParse(session({ engine: 'claude-stream-json' })).success).toBe(false);
    expect(sessionSchema.safeParse(session({ cli: 'claude', engine: 'grok-acp' })).success).toBe(false);
    expect(sessionSchema.safeParse(session({ cli: 'claude', engine: 'claude-stream-json' })).success).toBe(true);
    expect(sessionSchema.safeParse(session({ cli: 'deepseek', engine: 'claude-stream-json' })).success).toBe(true);
  });
});

describe('허브 폴더·지시서 파서(REQ-2)', () => {
  const text = [
    '# 지시서: [TASK-951] Grok 시험', '',
    '- **작업 ID:** `TASK-951`', '- **담당 AI:** `grok`', '- **작업 크기:** `S`', '- **의존 등급:** `D0`',
    '- **참조 계약:** `해당 없음`', '- **권장 모델 / 추론 수준:** `grok-4.6 + medium`', '',
  ].join('\n');

  it('parseTask가 폴더 기준 ai=grok 이벤트를 만든다', () => {
    expect(parseTask(text, 'grok', 'TASK-951')?.event).toMatchObject({ type: 'task.issued', ai: 'grok', taskId: 'TASK-951', size: 'S', dep: 'D0', recommendedModel: 'grok-4.6 + medium' });
  });

  it('지시서 파일 찾기: _ai_hub/grok/tasks 를 우선 보고, 다른 AI 이름으로 찾아도 grok 폴더에서 우회 배정으로 찾는다', async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ai-stro-gk-hub-')));
    try {
      await mkdir(path.join(dir, '_ai_hub', 'grok', 'tasks'), { recursive: true });
      await writeFile(path.join(dir, '_ai_hub', 'grok', 'tasks', 'TASK-952.md'), '# x');
      expect(await findTaskFile(dir, 'grok', 'TASK-952')).toEqual({ owner: 'grok', relativePath: '_ai_hub/grok/tasks/TASK-952.md', rerouted: false });
      expect(await findTaskFile(dir, 'claude', 'TASK-952')).toMatchObject({ owner: 'grok', rerouted: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('대기열 투영: AI 순서는 …→deepseek→grok, AI별 순번은 따로 센다', () => {
    const hub = createHubProjection({ push: vi.fn() });
    const issue = (ai: 'codex' | 'deepseek' | 'grok', taskId: string) => hub.handle({ type: 'task.issued', ai, taskId, size: 'S', dep: 'D0', recommendedModel: null, contracts: [] } as unknown as TaskIssuedEvent);
    issue('grok', 'TASK-953');
    issue('deepseek', 'TASK-954');
    issue('grok', 'TASK-955');
    issue('codex', 'TASK-956');
    expect(hub.queue().map((q) => [q.ai, q.taskId, q.position])).toEqual([['codex', 'TASK-956', 1], ['deepseek', 'TASK-954', 1], ['grok', 'TASK-953', 1], ['grok', 'TASK-955', 2]]);
  });
});

describe('드라이버 팩토리(REQ-2)', () => {
  const base = { adapters: new Map(), env: { PATH: 'x', DEEPSEEK_API_KEY: 'sk-test-secret-0123456789abcdef' }, homeDir: 'C:\\home', platform: 'win32' as const };

  it('grok 실행 파일이 없으면 한국어 안내로 거절하고, 프로필 위치가 없어도 거절한다', () => {
    expect(() => createProtocolDriverFactory({ ...base, resolveExecutable: () => null, grokProfileDir: 'C:\\profile' })('grok')).toThrow(GROK_MISSING);
    expect(() => createProtocolDriverFactory({ ...base, resolveExecutable: (name) => (name === 'grok.exe' ? 'C:\\bin\\grok.exe' : null) })('grok')).toThrow('Grok 프로필 위치가 정해지지 않았습니다.');
  });

  it('실행 파일과 프로필이 있으면 드라이버를 만든다(grok.exe 우선, grok.cmd 대체)', () => {
    const asked: string[] = [];
    const driver = createProtocolDriverFactory({ ...base, resolveExecutable: (name) => { asked.push(name); return name === 'grok.cmd' ? 'C:\\bin\\grok.cmd' : null; }, grokProfileDir: 'C:\\profile' })('grok');
    expect(asked).toEqual(['grok.exe', 'grok.cmd']);
    expect(driver).toBeDefined();
  });
});

describe('자동 배정(REQ-2)', () => {
  const roles: ProjectRoleSpec[] = [
    { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
    { rank: 'Body', dept: '코드 보조팀', cli: 'grok', model: 'grok-4.6', effort: 'medium' },
  ];
  const event = { type: 'task.issued', ai: 'grok', taskId: 'TASK-957', size: 'S', dep: 'D0', recommendedModel: '`grok-4.6` + high', contracts: [] } as unknown as TaskIssuedEvent;
  const base = { event, autoDispatch: true, stopped: false, preflightEligible: true, roles, isHighCost: () => false, canComplete: () => true };

  it('담당 AI grok 지시서는 grok Body 역할로 배정되고 권장 모델(grok-4.6 + high)을 쓴다', () => {
    expect(parseRecommendedModel('grok', '`grok-4.6` + high')).toEqual({ model: 'grok-4.6', effort: 'high' });
    const decision = planAutoDispatch(base);
    expect(decision.reasons).toEqual([]);
    expect(decision.plan).toEqual({ roleKey: 'role-1', cli: 'grok', selection: { model: 'grok-4.6', effort: 'high' } });
  });

  it('한도 소진(완주 불가)이면 자동 배정에서 빠지고, grok Body가 없으면 배정하지 않는다', () => {
    expect(planAutoDispatch({ ...base, canComplete: () => false })).toMatchObject({ plan: null, reasons: ['cannot-complete'] });
    expect(planAutoDispatch({ ...base, roles: [roles[0]!] })).toMatchObject({ plan: null, reasons: ['no-body-role'] });
  });
});

describe('권한대행 후보(REQ-2 · Body 전용 불변)', () => {
  const plans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'pro' };
  const exhaustedAll = (grok: CliQuotaPayload | null): FailoverQuotaSnapshots => ({
    claude: snap('claude', 'exhausted'), codex: snap('codex', 'exhausted'), agy: snap('agy', 'exhausted'), copilot: snap('copilot', 'exhausted'), ...(grok === null ? {} : { grok: grok as never }),
  });
  const input = (over: Partial<Parameters<typeof selectActingRoleCandidate>[0]> = {}): Parameters<typeof selectActingRoleCandidate>[0] => ({
    scope: 'Body', originalRoleKey: 'role-1', originalCli: 'claude', plans, snapshots: exhaustedAll(snap('grok')), priority: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'], ...over,
  });

  it('Head·Body 권한대행 후보가 되고(DEC-259), 요금제가 꺼졌거나 소진·조회 전이면 후보가 아니다', () => {
    expect(selectActingRoleCandidate(input())).toMatchObject({ cli: 'grok', roleKey: 'body-acting:role-1:grok' });
    expect(selectActingRoleCandidate(input({ scope: 'Head' }))).toMatchObject({ cli: 'grok', roleKey: 'head-acting:grok' });
    expect(selectActingRoleCandidate(input({ plans: { ...plans, grok: 'disabled' } }))).toBeNull();
    expect(selectActingRoleCandidate(input({ plans: { claude: 'max', codex: 'plus', gemini: 'pro' } }))).toBeNull(); // 미지정 = 꺼짐
    expect(selectActingRoleCandidate(input({ snapshots: exhaustedAll(snap('grok', 'exhausted')) }))).toBeNull();
    expect(selectActingRoleCandidate(input({ snapshots: exhaustedAll(null) }))).toBeNull();
  });

  it('다른 AI가 쓸 수 있으면 grok은 최하위권이다(사용자가 직접 고른 경우만 앞선다)', () => {
    const snapshots: FailoverQuotaSnapshots = { ...exhaustedAll(snap('grok')), codex: snap('codex', 'tired') };
    expect(selectActingRoleCandidate(input({ snapshots }))?.cli).toBe('codex');
    expect(selectActingRoleCandidate(input({ snapshots, preferredCli: 'grok' }))?.cli).toBe('grok');
  });

  it('명시한 Body 우선순위로 Grok·DeepSeek를 재정렬하고 Head에는 적용하지 않는다', () => {
    const snapshots: FailoverQuotaSnapshots = {
      ...exhaustedAll(snap('grok')), deepseek: snap('deepseek'), codex: snap('codex'),
    };
    const enabledPlans = { ...plans, deepseek: 'pay-as-you-go' as const };
    expect(selectActingRoleCandidate(input({ snapshots, plans: enabledPlans, bodyPriority: ['grok', 'deepseek', 'codex'] }))?.cli).toBe('grok');
    expect(selectActingRoleCandidate(input({ snapshots, plans: enabledPlans, bodyPriority: ['deepseek', 'grok', 'codex'] }))?.cli).toBe('deepseek');
    expect(selectActingRoleCandidate(input({ snapshots, plans: enabledPlans, scope: 'Head', bodyPriority: ['grok', 'deepseek'] }))?.cli).toBe('codex');
    expect(selectActingRoleCandidate(input({ snapshots, plans: enabledPlans, scope: 'Head', priority: ['grok', 'deepseek', 'codex'] }))?.cli).toBe('grok');
    expect(selectActingRoleCandidate(input({ snapshots, plans: enabledPlans, priority: ['codex'] }))?.cli).toBe('codex');
  });

  it('권한대행 후보 순위 정규화는 deepseek·grok을 끝에 붙인다(저장된 4종 설정도 그대로 읽힌다)', () => {
    const resolved = resolveFailoverSettings({ enabled: true, takeoverMode: 'confirm', autoReturnOnRecovery: true, candidatePriority: ['codex', 'claude'], handoverRecentTurns: 10 });
    expect(resolved.candidatePriority).toEqual(['codex', 'claude', 'agy', 'copilot', 'deepseek', 'grok']);
  });
});

describe('역할 스키마·요금제 스키마·프로젝트 생성(REQ-2)', () => {
  const body: ProjectRoleSpec = { rank: 'Body', dept: '코드 보조팀', cli: 'grok', model: 'grok-4.6', effort: 'medium' };

  it('grok은 Body만 받는다', () => {
    expect(PROJECT_ROLE_SCHEMA.safeParse(body).success).toBe(true);
    expect(PROJECT_ROLE_SCHEMA.safeParse({ ...body, rank: 'Head' }).success).toBe(false);
  });

  it('요금제 스키마: grok은 선택 필드(pro·pay-as-you-go·disabled), 기존 5종 저장 파일은 그대로 통과한다', () => {
    const five = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled' };
    expect(PERSONAL_PLANS_SCHEMA.safeParse(five).success).toBe(true);
    for (const grok of ['pro', 'pay-as-you-go', 'disabled']) expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...five, grok }).success).toBe(true);
    expect(PERSONAL_PLANS_SCHEMA.safeParse({ ...five, grok: 'max' }).success).toBe(false);
  });

  let scratch: string;
  beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-gk-')); });
  afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

  const request = (plans: PersonalPlansConfig, roles: ProjectRoleSpec[]): ProjectCreateRequest => ({
    mode: 'new', name: 'Techno', dirPath: path.join(scratch, 'project'), kitVersion: '1.0.0', initGit: false, topic: 'Grok 시험', orgPreset: 'A', plans, roles,
  });
  const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
  const on: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro', grok: 'pro' };

  it('프로젝트를 만들면 grok 허브 폴더와 GROK.md가 생기고 ROSTER에 grok 행이 들어간다', async () => {
    const service = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => on });
    const created = await service.create(request(on, [head, body]));
    expect(created.project, created.error ?? '').not.toBeNull();
    const dir = path.join(scratch, 'project');
    expect((await stat(path.join(dir, '_ai_hub', 'grok', 'tasks'))).isDirectory()).toBe(true);
    expect((await stat(path.join(dir, '_ai_hub', 'grok', 'reports'))).isDirectory()).toBe(true);
    expect(await readFile(path.join(dir, 'GROK.md'), 'utf8')).toContain('Grok 실무진(Body)');
    expect(await readFile(path.join(dir, '_ai_hub', '00_plan', 'ROSTER.md'), 'utf8')).toContain('| grok | Body | 코드 보조팀 |');
  });

  it('grok Head·꺼진 grok Body는 만들 수 없다', async () => {
    const service = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => on });
    expect((await service.create(request(on, [{ ...body, rank: 'Head' }, { ...head, rank: 'Body' }]))).project).toBeNull();
    expect((await service.create(request({ ...on, grok: 'disabled' }, [head, body]))).project).toBeNull();
  });
});

describe('프로젝트 문서(REQ-2)', () => {
  const req: ProjectCreateRequest = {
    mode: 'new', name: 'Techno', dirPath: 'C:\\work\\techno', kitVersion: '1.0.0', initGit: false, topic: '시험', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro', grok: 'pro' },
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
      { rank: 'Body', dept: '코드 보조팀', cli: 'grok', model: 'grok-4.6', effort: 'medium' },
    ],
  };

  it('GROK.md는 정체성·Body 전용·허브 경로·완료 마커를 담고, 다른 AI 지침에는 Grok 정체성이 섞이지 않는다', () => {
    const doc = initialRootDocuments(req)['GROK.md'];
    for (const part of ['Grok 실무진(Body)', '따르지 않고', '_ai_hub/grok/tasks/', '_ai_hub/grok/reports/', '<!-- REPORT-COMPLETE: <작업ID> -->']) expect(doc, part).toContain(part);
    expect(initialRootDocuments(req)['CLAUDE.md']).not.toContain('Grok 실무진(Body)');
  });

  it('허브 폴더와 START·ROSTER에 grok이 들어간다', () => {
    expect(initialDirectories).toContain('grok/tasks');
    expect(initialDirectories).toContain('grok/reports');
    expect(initialRootDocuments(req)['START.md']).toContain('`grok`');
    expect(initialDocuments(req)['ROSTER.md']).toContain('| Grok |');
  });
});

describe('진단: 설치 여부·버전만(REQ-2)', () => {
  const locate = async (name: string) => (name === 'claude' || name === 'git' ? path.resolve('bin', name) : null);
  const run = async () => ({ exitCode: 0, stdout: 'grok 0.9.1' });

  it('grok 항목은 installed·version뿐이고 로그인 정보는 없다', async () => {
    const result = await diagnoseSetup({ locate, run, locateGrok: async () => path.resolve('bin', 'grok') });
    expect(Object.keys(result.grok ?? {}).sort()).toEqual(['installed', 'version']);
    expect(result.grok?.installed).toBe(true);
    expect((await diagnoseSetup({ locate, run, locateGrok: async () => null })).grok).toEqual({ installed: false, version: null });
  });

  it('감지 함수가 없으면 항목이 없고(기존 응답 모양), 던지면 미설치로 본다', async () => {
    expect(Object.keys(await diagnoseSetup({ locate, run }))).not.toContain('grok');
    expect((await diagnoseSetup({ locate, run, locateGrok: async () => { throw new Error('boom'); } })).grok?.installed).toBe(false);
  });
});

describe('한도·대기열 저장(REQ-2)', () => {
  it('grok은 구독형 실시간 한도 갱신(recordLiveQuota)을 받지 않는다(전용 프로브가 따로 본다)', async () => {
    const push = vi.fn();
    const probe = async () => ({ claude: snap('claude'), codex: snap('codex'), agy: snap('agy'), copilot: snap('copilot') }) as never;
    const service = createQuotaService({ probe, settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }), push, onWriteError: () => undefined });
    await service.recordLiveQuota('grok', { fiveHour: { remainingPct: 5, resetsAt: null } } as never);
    expect(push).not.toHaveBeenCalled();
    service.dispose();
  });

  it('QUOTA_STATE.json에는 구독형 4종만 남고 grok은 남지 않는다', async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ai-stro-gk-quota-')));
    try {
      await mkdir(path.join(dir, '_ai_hub', '00_plan'), { recursive: true });
      const grok = snap('grok', 'tired', { fiveHour: { remainingPct: 20, resetsAt: null } as never }) as never;
      const probe = async () => ({ claude: snap('claude'), codex: snap('codex'), agy: snap('agy'), copilot: snap('copilot'), grok }) as never;
      const service = createQuotaService({ probe, settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }), push: () => undefined, onWriteError: (e) => { throw e; } });
      await service.read(true, dir);
      service.dispose();
      const written = await readFile(path.join(dir, '_ai_hub', '00_plan', 'QUOTA_STATE.json'), 'utf8');
      expect(Object.keys((JSON.parse(written) as { snapshots: object }).snapshots).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
      expect(written).not.toContain('grok');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('배정 대기열 저장 파일의 cli grok 항목을 읽는다(재시작 뒤에도 대기열이 살아난다)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-stro-gk-queue-'));
    try {
      const item = { projectId: 'p1', taskId: 'TASK-958', roleKey: 'role-1', stableRole: 'role-1', cli: 'grok', selection: { model: 'grok-4.6', effort: 'medium' }, allowHighCost: false, queuedAt: 1 };
      await writeFile(path.join(dir, 'dispatch-queue.json'), JSON.stringify([item]));
      const loaded = await dispatchQueueStorage(dir).load();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]).toMatchObject({ cli: 'grok', taskId: 'TASK-958' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
