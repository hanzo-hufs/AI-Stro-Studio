/**
 * TASK-139 REQ-1·2·6: 5번째 AI 딥시크의 메인 배선 — 식별자 전파(4종 맵 키 집합), 세션 저장 검증, 허브 폴더·지시서 파서, 자동 배정·한도 소진 제외,
 * 권한대행 후보(Body 전용·최하위·동의 시에만), 역할 스키마(Body 전용), 프로젝트 문서·폴더, 진단(키 감지 여부만), 대기열 저장.
 * 실제 키·외부 호출 없음. 키 값은 어떤 결과에도 나오지 않는다.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_IDS, HIGH_COST_RULES, SUBSCRIPTION_CLI_IDS, SUPPORTED_EFFORTS } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, PersonalPlansConfig, ProjectCreateRequest, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { PROTOCOL_ENGINE_BY_CLI } from '../../../contracts/protocol-engine';
import { sessionSchema } from '../../../src/main/chat-store/validation';
import { isOriginalRoleRecovered, selectActingRoleCandidate, type FailoverQuotaSnapshots } from '../../../src/main/failover/candidate-ranker';
import { resolveFailoverSettings } from '../../../src/main/failover/role-failover-service';
import { parseTask } from '../../../src/main/hub-watcher/task-parser';
import { AI_TO_CLI, parseRecommendedModel, planAutoDispatch, type TaskIssuedEvent } from '../../../src/main/ipc/auto-dispatch';
import { findTaskFile } from '../../../src/main/ipc/dispatch-confirm';
import { dispatchQueueStorage } from '../../../src/main/ipc/dispatch-queue';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';
import { normalizeSelection } from '../../../src/main/ipc/model-ids';
import { createQuotaService } from '../../../src/main/ipc/quota-service';
import { PROJECT_ROLE_SCHEMA } from '../../../src/main/ipc/schemas';
import { createProjectService } from '../../../src/main/projects/registry';
import { diagnoseSetup } from '../../../src/main/setup/diagnose';
import { initialDirectories, initialDocuments, initialRootDocuments } from '../../../src/main/setup/project-documents';

const SECRET = 'sk-test-secret-0123456789abcdef';

function snap(cli: CliQuotaPayload['cli'], condition: CliQuotaPayload['condition'] = 'fresh', extra: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return { cli, detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, condition, source: 'cli-live', error: null, ...extra };
}

describe('식별자 전파(REQ-1)', () => {
  it('CliId 목록과 맵 키 집합에 deepseek가 들어 있고(TASK-156 이후 grok까지 6종), 구독형 4종은 deepseek를 뺀다', () => {
    expect([...CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
    expect([...SUBSCRIPTION_CLI_IDS]).toEqual(['claude', 'codex', 'agy', 'copilot']);
    for (const map of [HIGH_COST_RULES, SUPPORTED_EFFORTS, PROTOCOL_ENGINE_BY_CLI]) expect(Object.keys(map).sort()).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(PROTOCOL_ENGINE_BY_CLI.deepseek).toBe('claude-stream-json');
    expect(AI_TO_CLI.deepseek).toBe('deepseek');
  });

  it('딥시크 모델 이름의 "/"는 그대로 두고(Deploy.com 모델), 지원하지 않는 추론 수준은 거절한다', () => {
    expect(normalizeSelection('deepseek', { model: 'deepseek-ai/deepseek-v4.1-flash-1214', effort: 'high' })).toEqual({ model: 'deepseek-ai/deepseek-v4.1-flash-1214', effort: 'high' });
    expect(normalizeSelection('deepseek', { model: 'DeepSeek-V4-Pro', effort: 'max' })).toEqual({ model: 'deepseek-v4-pro', effort: 'max' });
    expect(() => normalizeSelection('deepseek', { model: 'deepseek-flash', effort: 'ultra' })).toThrow('지원하지 않는 추론 수준입니다.');
  });
});

describe('세션 저장 검증(REQ-2 · 이전 기록 호환)', () => {
  const session = (over: Record<string, unknown> = {}) => ({
    projectId: 'p1', roleKey: 'role-1', cli: 'deepseek', engine: 'claude-stream-json', providerSessionId: null, model: 'deepseek-flash', effort: 'medium', kickoffSent: false,
    historyFile: 'h-0123456789abcdef.jsonl', itemCount: 0, createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:00:00.000Z', ...over,
  });

  it('cli deepseek + 엔진 claude-stream-json 기록을 받고, 엔진이 어긋나거나 모르는 cli는 거절한다(죽지 않고 safeParse 실패)', () => {
    expect(sessionSchema.safeParse(session()).success).toBe(true);
    expect(sessionSchema.safeParse(session({ engine: 'codex-app-server' })).success).toBe(false);
    expect(sessionSchema.safeParse(session({ cli: 'grok' })).success).toBe(false); // TASK-156: grok은 엔진 grok-acp여야 한다(claude-stream-json과 어긋남)
    // 이전 4종 기록은 그대로 통과한다.
    expect(sessionSchema.safeParse(session({ cli: 'claude' })).success).toBe(true);
  });
});

describe('허브 폴더·지시서 파서(REQ-2)', () => {
  const text = [
    '# 지시서: [TASK-901] 딥시크 시험', '',
    '- **작업 ID:** `TASK-901`', '- **담당 AI:** `deepseek`', '- **작업 크기:** `S`', '- **의존 등급:** `D0`',
    '- **참조 계약:** `해당 없음`', '- **권장 모델 / 추론 수준:** `deepseek-flash + medium`', '',
  ].join('\n');

  it('parseTask가 폴더 기준 ai=deepseek 이벤트를 만든다(담당 AI 머리 값과 무관)', () => {
    const parsed = parseTask(text, 'deepseek', 'TASK-901');
    expect(parsed?.event).toMatchObject({ type: 'task.issued', ai: 'deepseek', taskId: 'TASK-901', size: 'S', dep: 'D0', recommendedModel: 'deepseek-flash + medium' });
  });

  it('지시서 파일 찾기: _ai_hub/deepseek/tasks 를 우선 보고, 다른 AI 이름으로 찾아도 deepseek 폴더에서 우회 배정으로 찾는다', async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ai-stro-ds-hub-')));
    try {
      await mkdir(path.join(dir, '_ai_hub', 'deepseek', 'tasks'), { recursive: true });
      await writeFile(path.join(dir, '_ai_hub', 'deepseek', 'tasks', 'TASK-902.md'), '# x');
      expect(await findTaskFile(dir, 'deepseek', 'TASK-902')).toEqual({ owner: 'deepseek', relativePath: '_ai_hub/deepseek/tasks/TASK-902.md', rerouted: false });
      expect(await findTaskFile(dir, 'claude', 'TASK-902')).toMatchObject({ owner: 'deepseek', rerouted: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('대기열 투영: AI 순서는 claude→codex→gemini→copilot→deepseek, AI별 순번은 따로 센다', () => {
    const push = vi.fn();
    const hub = createHubProjection({ push });
    const issue = (ai: 'codex' | 'deepseek', taskId: string) => hub.handle({ type: 'task.issued', ai, taskId, size: 'S', dep: 'D0', recommendedModel: null, contracts: [] } as unknown as TaskIssuedEvent);
    issue('deepseek', 'TASK-903');
    issue('codex', 'TASK-904');
    issue('deepseek', 'TASK-905');
    expect(hub.queue().map((q) => [q.ai, q.taskId, q.position])).toEqual([['codex', 'TASK-904', 1], ['deepseek', 'TASK-903', 1], ['deepseek', 'TASK-905', 2]]);
  });
});

describe('자동 배정(REQ-2)', () => {
  const roles: ProjectRoleSpec[] = [
    { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
    { rank: 'Body', dept: '코드 보조팀', cli: 'deepseek', model: 'deepseek-flash', effort: 'medium' },
  ];
  const event = { type: 'task.issued', ai: 'deepseek', taskId: 'TASK-906', size: 'S', dep: 'D0', recommendedModel: '`deepseek-v4-pro` + high', contracts: [] } as unknown as TaskIssuedEvent;
  const base = { event, autoDispatch: true, stopped: false, preflightEligible: true, roles, isHighCost: () => false, canComplete: () => true };

  it('담당 AI deepseek 지시서는 deepseek Body 역할로 배정되고 권장 모델(deepseek-v4-pro + high)을 쓴다', () => {
    expect(parseRecommendedModel('deepseek', '`deepseek-v4-pro` + high')).toEqual({ model: 'deepseek-v4-pro', effort: 'high' });
    const decision = planAutoDispatch(base);
    expect(decision.reasons).toEqual([]);
    expect(decision.plan).toEqual({ roleKey: 'role-1', cli: 'deepseek', selection: { model: 'deepseek-v4-pro', effort: 'high' } });
  });

  it('한도 소진(완주 불가)이면 자동 배정에서 빠지고, deepseek Body가 없으면 배정하지 않는다', () => {
    expect(planAutoDispatch({ ...base, canComplete: () => false })).toMatchObject({ plan: null, reasons: ['cannot-complete'] });
    expect(planAutoDispatch({ ...base, roles: [roles[0]!] })).toMatchObject({ plan: null, reasons: ['no-body-role'] });
  });
});

describe('권한대행 후보(REQ-2 가정 ①②)', () => {
  const plans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go' };
  const exhaustedAll = (deepseek: CliQuotaPayload | null): FailoverQuotaSnapshots => ({
    claude: snap('claude', 'exhausted'), codex: snap('codex', 'exhausted'), agy: snap('agy', 'exhausted'), copilot: snap('copilot', 'exhausted'), ...(deepseek === null ? {} : { deepseek }),
  });
  const input = (over: Partial<Parameters<typeof selectActingRoleCandidate>[0]> = {}): Parameters<typeof selectActingRoleCandidate>[0] => ({
    scope: 'Body', originalRoleKey: 'role-1', originalCli: 'claude', plans, snapshots: exhaustedAll(snap('deepseek')), priority: ['agy', 'claude', 'codex', 'copilot', 'deepseek'], ...over,
  });

  it('Head·Body 권한대행 후보가 되고(DEC-259), 요금제가 꺼졌거나 잔액 소진·조회 전이면 후보가 아니다', () => {
    expect(selectActingRoleCandidate(input())).toMatchObject({ cli: 'deepseek', roleKey: 'body-acting:role-1:deepseek' });
    expect(selectActingRoleCandidate(input({ scope: 'Head' }))).toMatchObject({ cli: 'deepseek', roleKey: 'head-acting:deepseek' });
    expect(selectActingRoleCandidate(input({ plans: { ...plans, deepseek: 'disabled' } }))).toBeNull();
    expect(selectActingRoleCandidate(input({ plans: { claude: 'max', codex: 'plus', gemini: 'pro' } }))).toBeNull(); // 미지정 = 꺼짐
    expect(selectActingRoleCandidate(input({ snapshots: exhaustedAll(snap('deepseek', 'exhausted')) }))).toBeNull();
    expect(selectActingRoleCandidate(input({ snapshots: exhaustedAll(null) }))).toBeNull();
  });

  it('다른 AI가 쓸 수 있으면 딥시크는 최하위다(사용자가 직접 고른 경우만 앞선다)', () => {
    const snapshots: FailoverQuotaSnapshots = { ...exhaustedAll(snap('deepseek')), codex: snap('codex', 'tired') };
    expect(selectActingRoleCandidate(input({ snapshots }))?.cli).toBe('codex');
    expect(selectActingRoleCandidate(input({ snapshots, preferredCli: 'deepseek' }))?.cli).toBe('deepseek');
  });

  it('후보 모델은 flash(고난도 flagship만 v4-pro)이고, 원래 AI가 딥시크일 때 잔액이 회복되면 복귀 가능하다', () => {
    const picked = selectActingRoleCandidate(input());
    expect(picked?.selection.model).toBe('deepseek-flash');
    expect(isOriginalRoleRecovered(snap('deepseek', 'fresh'))).toBe(true);
    expect(isOriginalRoleRecovered(snap('deepseek', 'exhausted'))).toBe(false);
  });

  it('권한대행 후보 순위 정규화는 딥시크를 끝에 붙인다(저장된 4종 설정도 그대로 읽힌다)', () => {
    const resolved = resolveFailoverSettings({ enabled: true, takeoverMode: 'confirm', autoReturnOnRecovery: true, candidatePriority: ['codex', 'claude'], handoverRecentTurns: 10 });
    expect(resolved.candidatePriority).toEqual(['codex', 'claude', 'agy', 'copilot', 'deepseek', 'grok']);
  });
});

describe('역할 스키마·프로젝트 생성(REQ-2 · REQ-4)', () => {
  const body: ProjectRoleSpec = { rank: 'Body', dept: '코드 보조팀', cli: 'deepseek', model: 'deepseek-flash', effort: 'medium' };

  it('딥시크는 Body만 받는다', () => {
    expect(PROJECT_ROLE_SCHEMA.safeParse(body).success).toBe(true);
    expect(PROJECT_ROLE_SCHEMA.safeParse({ ...body, rank: 'Head' }).success).toBe(false);
  });

  let scratch: string;
  beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-ds-')); });
  afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

  const request = (plans: PersonalPlansConfig, roles: ProjectRoleSpec[]): ProjectCreateRequest => ({
    mode: 'new', name: 'Whale', dirPath: path.join(scratch, 'project'), kitVersion: '1.0.0', initGit: false, topic: '딥시크 시험', orgPreset: 'A', plans, roles,
  });
  const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
  const on: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro', deepseek: 'pay-as-you-go' };

  it('프로젝트를 만들면 deepseek 허브 폴더와 DEEPSEEK.md가 생기고 ROSTER에 deepseek 행이 들어간다', async () => {
    const service = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => on });
    const created = await service.create(request(on, [head, body]));
    expect(created.project, created.error ?? '').not.toBeNull();
    const dir = path.join(scratch, 'project');
    expect((await stat(path.join(dir, '_ai_hub', 'deepseek', 'tasks'))).isDirectory()).toBe(true);
    expect((await stat(path.join(dir, '_ai_hub', 'deepseek', 'reports'))).isDirectory()).toBe(true);
    const guide = await readFile(path.join(dir, 'DEEPSEEK.md'), 'utf8');
    expect(guide).toContain('Claude가 아닙니다');
    expect(await readFile(path.join(dir, '_ai_hub', '00_plan', 'ROSTER.md'), 'utf8')).toContain('| deepseek | Body | 코드 보조팀 |');
  });

  it('DEC-217: 프로젝트 요금제는 전역 정본을 따른다 — 전역에 딥시크가 없으면 꺼짐, 전역에서 켜면 기존 프로젝트에도 즉시 반영된다', async () => {
    let globalPlans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro' }; // 전역에는 deepseek 없음 = 꺼짐
    const service = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => globalPlans });
    const created = await service.create(request(on, [head, body]));
    expect(created.project, created.error ?? '').not.toBeNull();
    expect(created.project?.customPlansOverride).toBeUndefined();
    expect((await service.find(created.project!.id))?.plans.deepseek).toBeUndefined();
    expect((await service.list()).projects[0]?.plans.deepseek).toBeUndefined();
    globalPlans = { ...globalPlans, deepseek: 'pay-as-you-go' }; // 전역 설정에서 종량제를 켬
    expect((await service.find(created.project!.id))?.plans.deepseek).toBe('pay-as-you-go');
    expect((await service.list()).projects[0]?.plans.deepseek).toBe('pay-as-you-go');
  });

  it('딥시크 Head·꺼진 딥시크 Body는 만들 수 없다', async () => {
    const service = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => on });
    expect((await service.create(request(on, [{ ...body, rank: 'Head' }, { ...head, rank: 'Body' }]))).project).toBeNull();
    expect((await service.create(request({ ...on, deepseek: 'disabled' }, [head, body]))).project).toBeNull();
  });
});

describe('프로젝트 문서(REQ-2 · REQ-4)', () => {
  const req: ProjectCreateRequest = {
    mode: 'new', name: 'Whale', dirPath: 'C:\\work\\whale', kitVersion: '1.0.0', initGit: false, topic: '시험', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro', deepseek: 'pay-as-you-go' },
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
      { rank: 'Body', dept: '코드 보조팀', cli: 'deepseek', model: 'deepseek-flash', effort: 'medium' },
    ],
  };

  it('DEEPSEEK.md는 정체성(Claude 아님)·Body 전용·외부 전송 안내·허브 경로를 담고 키 값은 없다', () => {
    const doc = initialRootDocuments(req)['DEEPSEEK.md'];
    for (const part of ['DeepSeek 실무진(Body)', 'Claude가 아닙니다', 'CLAUDE.md', '따르지 않고', 'Head(지휘자) 역할을 맡지 않습니다', 'DeepSeek 서버로 전송됩니다', '_ai_hub/deepseek/tasks/', '_ai_hub/deepseek/reports/', '<!-- REPORT-COMPLETE: <작업ID> -->']) {
      expect(doc, part).toContain(part);
    }
    expect(doc).not.toMatch(/sk-[A-Za-z0-9]{8,}|DEEPSEEK_API_KEY=/);
    expect(initialRootDocuments(req)['CLAUDE.md']).not.toContain('DeepSeek 실무진(Body)'); // 다른 AI의 지침에 딥시크 정체성이 섞이지 않는다
  });

  it('허브 폴더와 START·ROSTER·역량표에 deepseek가 들어간다', () => {
    expect(initialDirectories).toContain('deepseek/tasks');
    expect(initialDirectories).toContain('deepseek/reports');
    expect(initialRootDocuments(req)['START.md']).toContain('`deepseek`');
    expect(initialRootDocuments(req)['START.md']).toContain('| B-02 | [ Whale : DeepSeek / Body ] | deepseek | Body | 코드 보조팀 | deepseek-flash + medium |');
    const docs = initialDocuments(req);
    expect(docs['ROSTER.md']).toContain('| DeepSeek | pay-as-you-go |');
    expect(docs['AI_CAPABILITIES.md']).toContain('| DeepSeek | pay-as-you-go | 미확인 |');
  });
});

describe('진단: 키 감지 여부만(REQ-2 · REQ-4)', () => {
  const locate = async (name: string) => (name === 'claude' || name === 'git' ? path.resolve('bin', name) : null);
  const run = async () => ({ exitCode: 0, stdout: 'version 2.1.332' });
  const deps = { locate, run, env: {} };

  it('deepseek 항목은 boolean 둘뿐이고 키 값·길이·앞 글자는 결과 어디에도 없다', async () => {
    const result = await diagnoseSetup({ ...deps, deepseekKeyDetected: () => SECRET.length > 0 });
    expect(result.deepseek).toEqual({ claudeInstalled: true, keyDetected: true });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain('sk-');
    expect((await diagnoseSetup({ ...deps, deepseekKeyDetected: () => false })).deepseek).toEqual({ claudeInstalled: true, keyDetected: false });
  });

  it('감지 함수가 없으면 항목이 없고(기존 응답 모양), 던지면 키 없음으로 본다', async () => {
    expect(Object.keys(await diagnoseSetup(deps))).not.toContain('deepseek');
    expect((await diagnoseSetup({ ...deps, deepseekKeyDetected: () => { throw new Error('boom'); } })).deepseek?.keyDetected).toBe(false);
    expect((await diagnoseSetup({ ...deps, locate: async () => null, deepseekKeyDetected: () => true })).deepseek).toEqual({ claudeInstalled: false, keyDetected: true });
  });
});

describe('한도·대기열 저장(REQ-3)', () => {
  it('딥시크는 실시간 한도 갱신(recordLiveQuota)을 받지 않는다(구독 막대가 없다)', async () => {
    const push = vi.fn();
    const probe = async () => ({ claude: snap('claude'), codex: snap('codex'), agy: snap('agy'), copilot: snap('copilot') }) as never;
    const service = createQuotaService({ probe, settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }), push, onWriteError: () => undefined });
    await service.recordLiveQuota('deepseek', { fiveHour: { remainingPct: 5, resetsAt: null } } as never);
    expect(push).not.toHaveBeenCalled();
    service.dispose();
  });

  it('QUOTA_STATE.json에는 구독형 4종만 남고 딥시크 잔액 문구는 남지 않는다', async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ai-stro-ds-quota-')));
    try {
      await mkdir(path.join(dir, '_ai_hub', '00_plan'), { recursive: true });
      const deepseek = snap('deepseek', 'tired', { rawPlanLabel: '잔액 약 $0.85', detectedPlan: 'pay-as-you-go' }) as never;
      const probe = async () => ({ claude: snap('claude'), codex: snap('codex'), agy: snap('agy'), copilot: snap('copilot'), deepseek }) as never;
      const service = createQuotaService({ probe, settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }), push: () => undefined, onWriteError: (e) => { throw e; } });
      await service.read(true, dir);
      service.dispose();
      const written = await readFile(path.join(dir, '_ai_hub', '00_plan', 'QUOTA_STATE.json'), 'utf8');
      expect(Object.keys((JSON.parse(written) as { snapshots: object }).snapshots).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
      expect(written).not.toContain('deepseek');
      expect(written).not.toContain('잔액');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('배정 대기열 저장 파일의 cli deepseek 항목을 읽는다(재시작 뒤에도 대기열이 살아난다)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-stro-ds-queue-'));
    try {
      const item = { projectId: 'p1', taskId: 'TASK-907', roleKey: 'role-1', stableRole: 'role-1', cli: 'deepseek', selection: { model: 'deepseek-flash', effort: 'medium' }, allowHighCost: false, queuedAt: 1 };
      await writeFile(path.join(dir, 'dispatch-queue.json'), JSON.stringify([item]));
      const loaded = await dispatchQueueStorage(dir).load();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]).toMatchObject({ cli: 'deepseek', taskId: 'TASK-907' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
