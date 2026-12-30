/**
 * TASK-357 / TASK-359: v1.8.0 Wave 3 메인 — 중간보고 중계, ROLE_PROPOSALS mcpServerIds, 동적 모델 카탈로그, C-02 3.7.0 model:catalog.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPC, type PersonalPlansConfig, type ProjectRoleSpec, type RoleProposalPayload } from '../../../contracts/ipc-channels';
import { INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';
import {
  buildMainProgressReportRequest,
  buildProgressAutoResumePrompt,
  createProgressReportRelay,
  extractProgressReport,
  extractProgressReportRequests,
  formatProgressReportNotice,
} from '../../../src/main/chat/progress-report-relay';
import {
  classifyDynamicModel,
  createDynamicModelCatalog,
  parseAgyModelsOutput,
} from '../../../src/main/models/dynamic-catalog';
import { createRoleProposalService, readRoleProposals } from '../../../src/main/projects/role-proposals';
import { createProjectService } from '../../../src/main/projects/registry';

const APP_SERVICES = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');

const MARKER = (payload: object) => `<!-- PROGRESS-REPORT: ${JSON.stringify(payload)} -->`;
const REQUEST = (payload: object) => `<!-- REQUEST-PROGRESS-REPORT: ${JSON.stringify(payload)} -->`;

describe('REQ-1 progress-report-relay', () => {
  const sample = {
    taskId: 'TASK-357',
    stage: '파서 구현',
    editedFiles: ['progress-report-relay.ts'],
    remaining: 'app-services 연결',
    blocked: false,
  };

  it('코드펜스·인라인 코드 안의 마커는 무시하고 바깥 유효 마커만 파싱한다', () => {
    const text = [
      '예시는 아래와 같습니다:',
      '```markdown',
      MARKER({ taskId: 'TASK-999', stage: '예시', editedFiles: [], remaining: '없음', blocked: false }),
      '```',
      '~~~html',
      MARKER({ taskId: 'TASK-888', stage: '예시2', editedFiles: [], remaining: '없음', blocked: false }),
      '~~~',
      '인라인 `<!-- PROGRESS-REPORT: {"taskId":"TASK-111","stage":"숨김","editedFiles":[],"remaining":"x","blocked":false} -->`',
      MARKER(sample),
    ].join('\n');
    expect(extractProgressReport(text)).toEqual(sample);
  });

  it('제어문자를 제거하고 비밀값을 마스킹한다', () => {
    const parsed = extractProgressReport(MARKER({
      taskId: 'TASK-357',
      stage: '키 sk-abcdefghijklmnopqrstuvwxyz 확인\u0007',
      editedFiles: ['a.ts'],
      remaining: 'token=ghp_abcdefghijklmnopqrstuv',
      blocked: false,
    }));
    expect(parsed?.stage).toContain('[비밀값 마스킹]');
    expect(parsed?.stage).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(parsed?.stage).not.toContain('\u0007');
    expect(parsed?.remaining).toContain('[비밀값 마스킹]');
  });

  it('stage 공백·깨진 JSON·비객체는 null이다', () => {
    expect(extractProgressReport('')).toBeNull();
    expect(extractProgressReport('<!-- PROGRESS-REPORT: {broken json} -->')).toBeNull();
    expect(extractProgressReport('<!-- PROGRESS-REPORT: [1,2,3] -->')).toBeNull();
    expect(extractProgressReport(MARKER({ taskId: 'TASK-1', stage: '   ', editedFiles: [], remaining: 'x', blocked: false }))).toBeNull();
    expect(extractProgressReport(MARKER({ taskId: 'TASK-1', editedFiles: [], remaining: 'x', blocked: false }))).toBeNull();
  });

  it('buildMainProgressReportRequest는 작업 ID·마커·즉시 재개 지침을 포함한다', () => {
    const withTask = buildMainProgressReportRequest('TASK-357');
    expect(withTask).toContain('TASK-357');
    expect(withTask).toContain('<!-- PROGRESS-REPORT:');
    expect(withTask).toContain('코드펜스');
    expect(withTask).toContain('같은 턴');
    expect(withTask).toContain('즉시 이어서 진행');
    const withoutTask = buildMainProgressReportRequest(null);
    expect(withoutTask).toContain('"taskId":""');
    expect(withoutTask).toContain('즉시 이어서 진행');
  });

  it('formatProgressReportNotice는 Head 브리핑 문구를 만든다', () => {
    const formatted = formatProgressReportNotice({
      dept: '프론트엔드팀',
      cli: 'gemini',
      report: {
        taskId: 'TASK-355',
        stage: '버튼 구현 완료',
        editedFiles: ['SessionStage.tsx', 'Studio.tsx'],
        remaining: '단위 테스트 실행',
        blocked: false,
      },
    });
    expect(formatted).toContain('프론트엔드팀 (gemini)');
    expect(formatted).toContain('TASK-355');
    expect(formatted).toContain('버튼 구현 완료');
    expect(formatted).toContain('SessionStage.tsx, Studio.tsx');
    expect(formatted).toContain('단위 테스트 실행');
    expect(formatted).toContain('막힘 없음');
    const blocked = formatProgressReportNotice({
      dept: '백엔드팀',
      report: {
        taskId: 'TASK-356',
        stage: '빌드 검증',
        editedFiles: [],
        remaining: '오류 수정',
        blocked: true,
        blockerReason: '외부 권한 필요',
      },
    });
    expect(blocked).toContain('막힘 있음 (외부 권한 필요)');
    expect(blocked).toContain('수정 파일: 없음');
  });

  it('쿨다운 동안 같은 중간보고는 중계하지 않고, REPORT-COMPLETE가 없으면 1회만 자동 재개한다', () => {
    let now = 1_000;
    const relay = createProgressReportRelay({ now: () => now });
    const input = {
      sessionId: 'sess-1', projectId: 'p1', roleKey: 'role-1', dept: '백엔드', cli: 'grok',
      text: `진행 중\n${MARKER(sample)}`,
    };
    const first = relay.ingestBody(input);
    expect(first.notice).toContain('파서 구현');
    expect(first.shouldAutoResume).toBe(true);
    const second = relay.ingestBody(input);
    expect(second.notice).toBeNull();
    expect(second.shouldAutoResume).toBe(false);
    now += 31_000;
    const third = relay.ingestBody(input);
    expect(third.notice).not.toBeNull();
    expect(third.shouldAutoResume).toBe(true);
  });

  it('blocked:true 이거나 REPORT-COMPLETE가 있으면 자동 재개하지 않는다', () => {
    const relay = createProgressReportRelay({ now: () => 1 });
    const blocked = relay.ingestBody({
      sessionId: 's', projectId: 'p', roleKey: 'role-1', dept: 'd', cli: 'grok',
      text: MARKER({ ...sample, blocked: true, blockerReason: '환경' }),
    });
    expect(blocked.shouldAutoResume).toBe(false);
    expect(blocked.notice).toContain('막힘 있음');
    const done = relay.ingestBody({
      sessionId: 's2', projectId: 'p', roleKey: 'role-2', dept: 'd', cli: 'grok',
      text: `${MARKER(sample)}\n<!-- REPORT-COMPLETE: TASK-357 -->`,
    });
    expect(done.shouldAutoResume).toBe(false);
  });

  it('REQUEST-PROGRESS-REPORT는 Body roleKey만 받고 Head role-0은 거부한다', () => {
    const text = [
      REQUEST({ roleKey: 'role-0', taskId: 'TASK-357' }),
      REQUEST({ roleKey: 'role-1', taskId: 'TASK-357' }),
      '```',
      REQUEST({ roleKey: 'role-2', taskId: 'TASK-358' }),
      '```',
    ].join('\n');
    expect(extractProgressReportRequests(text)).toEqual([{ roleKey: 'role-1', taskId: 'TASK-357' }]);
    const relay = createProgressReportRelay({ now: () => 1 });
    expect(relay.ingestHead(text)).toEqual([{ roleKey: 'role-1', taskId: 'TASK-357' }]);
    expect(relay.ingestHead(text)).toEqual([]);
  });

  it('buildProgressAutoResumePrompt는 작업 ID와 완료 마커 안내를 포함한다', () => {
    expect(buildProgressAutoResumePrompt('TASK-357')).toContain('TASK-357');
    expect(buildProgressAutoResumePrompt('TASK-357')).toContain('REPORT-COMPLETE');
  });
});

describe('REQ-2 role-proposals mcpServerIds', () => {
  const plans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro' };
  const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
  const body: ProjectRoleSpec = { rank: 'Body', dept: '코어', cli: 'claude', model: 'claude-sonnet', effort: 'medium' };
  const NOW = '2026-12-20T00:30:00+09:00';
  let scratch: string;

  beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-t357-')); });
  afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

  const base = (over: Partial<RoleProposalPayload> = {}): RoleProposalPayload => ({
    proposalId: 'p-create', proposedBy: 'head', reason: '신설', role: body, status: 'pending', createdAt: NOW, ...over,
  });

  async function writeProposals(proposals: unknown, shape: 'array' | 'object' = 'array') {
    const dirPath = path.join(scratch, 'project');
    const projects = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => plans });
    const created = await projects.create({
      mode: 'new', name: 'Example', dirPath, kitVersion: '1.0.0', initGit: false, topic: 't', orgPreset: 'A', plans, roles: [head, body],
    });
    if (created.project === null) throw new Error(created.error ?? 'create failed');
    const file = path.join(dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(shape === 'array' ? proposals : { proposals }, null, 2), 'utf8');
    return { dirPath, projects, projectId: created.project.id };
  }

  it('유효한 mcpServerIds 목록을 읽고, 기존 필드만 있는 JSON은 하위 호환 통과한다', async () => {
    const withIds = await writeProposals([base({ mcpServerIds: ['github', 'local-verify', 'context7'] })]);
    const read = await readRoleProposals(withIds.dirPath);
    expect(read[0]?.mcpServerIds).toEqual(['github', 'local-verify', 'context7']);
    await rm(path.join(scratch, 'project'), { recursive: true, force: true });
    await rm(path.join(scratch, 'state'), { recursive: true, force: true });
    const legacy = await writeProposals([base()], 'object');
    const old = await readRoleProposals(legacy.dirPath);
    expect(old).toHaveLength(1);
    expect(old[0]?.mcpServerIds).toBeUndefined();
  });

  it('16개 초과 또는 위험 문자·공백이 있는 ID는 문서를 거부한다', async () => {
    const tooMany = await writeProposals([base({ mcpServerIds: Array.from({ length: 17 }, (_, i) => `srv${i}`) })]);
    expect(await readRoleProposals(tooMany.dirPath)).toEqual([]);
    await rm(path.join(scratch, 'project'), { recursive: true, force: true });
    await rm(path.join(scratch, 'state'), { recursive: true, force: true });
    const space = await writeProposals([base({ mcpServerIds: ['git hub'] })]);
    expect(await readRoleProposals(space.dirPath)).toEqual([]);
    await rm(path.join(scratch, 'project'), { recursive: true, force: true });
    await rm(path.join(scratch, 'state'), { recursive: true, force: true });
    const bad = await writeProposals([base({ mcpServerIds: ['github;rm'] })]);
    expect(await readRoleProposals(bad.dirPath)).toEqual([]);
  });

  it('decide는 mcpServerIds가 있어도 기존 수락 경로를 유지한다', async () => {
    const extra: ProjectRoleSpec = { rank: 'Body', dept: '신설팀', cli: 'claude', model: 'claude-sonnet', effort: 'medium' };
    const t = await writeProposals([base({ role: extra, mcpServerIds: ['github'] })]);
    const service = createRoleProposalService({ projects: t.projects });
    const result = await service.decide({ projectId: t.projectId, proposalId: 'p-create', decision: 'accept' });
    expect(result.ok, result.error ?? '').toBe(true);
    expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어', '신설팀']);
  });
});

describe('REQ-3 dynamic-catalog', () => {
  it('parseAgyModelsOutput은 표/줄에서 ID를 추출하고 gemini-4-helium을 정규화·중복 제거한다', () => {
    const stdout = [
      'ID                   Name',
      'gemini-4-helium-low  Helium',
      'gemini-helium-medium Helium',
      'gemini-4-neon-high   Neon',
      'not a model',
    ].join('\n');
    expect(parseAgyModelsOutput(stdout)).toEqual([
      'gemini-helium-low',
      'gemini-helium-medium',
      'gemini-4-neon-high',
    ]);
  });

  it('classifyDynamicModel은 등급과 G-19 고비용 fail-closed를 판정한다', () => {
    expect(classifyDynamicModel('agy', 'gemini-4-hydrogen-low')).toMatchObject({ tier: 'light', highCost: false });
    expect(classifyDynamicModel('agy', 'gemini-helium')).toMatchObject({ id: 'gemini-helium', tier: 'standard', highCost: false });
    expect(classifyDynamicModel('agy', 'gemini-4-carbon')).toMatchObject({ tier: 'high', highCost: false });
    expect(classifyDynamicModel('agy', 'gemini-4-neon-xhigh')).toMatchObject({ tier: 'flagship', highCost: true });
    expect(classifyDynamicModel('claude', 'claude-opus-4-6')).toMatchObject({ tier: 'flagship', highCost: true });
    expect(classifyDynamicModel('codex', 'gpt-6.2-astra')).toMatchObject({ highCost: true });
    expect(classifyDynamicModel('codex', 'unknown-orchestrator')).toMatchObject({ highCost: true });
    expect(classifyDynamicModel('agy', 'brand-new-model')).toMatchObject({ tier: 'standard', highCost: false });
    expect(classifyDynamicModel('copilot', 'gpt-5.4-max')).toMatchObject({ highCost: true });
    expect(classifyDynamicModel('agy', 'gemini-ultra')).toMatchObject({ highCost: true });
    expect(classifyDynamicModel('claude', 'claude-pro-max')).toMatchObject({ highCost: true });
  });

  it('캐시를 저장·복원하고, 파손 JSON은 빈 폴백이며 refresh 실패 시 기존 캐시를 유지한다', async () => {
    const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-catalog-'));
    try {
      const file = path.join(dir, 'model-catalog-cache.json');
      await writeFile(file, JSON.stringify({
        version: 1, updatedAt: '2026-12-20T00:00:00.000Z', providers: { agy: ['gemini-helium'] },
      }), 'utf8');
      const catalog = createDynamicModelCatalog({
        userDataDir: dir,
        now: () => new Date('2026-12-20T01:00:00.000Z'),
        execAgyModels: async () => ({ ok: false, stdout: '', error: 'timeout' }),
      });
      expect(catalog.getSnapshot().providers.agy?.[0]).toMatchObject({ id: 'gemini-helium', tier: 'standard' });
      const failed = await catalog.refreshAgyModels(50);
      expect(failed.providers.agy?.map((item) => item.id)).toEqual(['gemini-helium']);
      await catalog.ingestProviderModels('claude', ['claude-sonnet-4-6']);
      const saved = JSON.parse(await readFile(file, 'utf8')) as { providers: { claude: string[] } };
      expect(saved.providers.claude).toContain('claude-sonnet-4-6');

      const brokenDir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-catalog-bad-'));
      await writeFile(path.join(brokenDir, 'model-catalog-cache.json'), '{not json', 'utf8');
      const broken = createDynamicModelCatalog({
        userDataDir: brokenDir,
        execAgyModels: async () => ({ ok: true, stdout: 'gemini-4-helium-high\n' }),
      });
      expect(broken.getSnapshot().providers).toEqual({});
      const refreshed = await broken.refreshAgyModels();
      expect(refreshed.providers.agy?.map((item) => item.id)).toEqual(['gemini-helium-high']);
      await rm(brokenDir, { recursive: true, force: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('REQ-4 app-services 최소 배선', () => {
  it('중간보고 릴레이·동적 카탈로그·MCP 개편 연결 심볼이 있다', () => {
    expect(APP_SERVICES).toContain('createProgressReportRelay');
    expect(APP_SERVICES).toContain('ingestBodyProgressReports');
    expect(APP_SERVICES).toContain('ingestHeadProgressRequests');
    expect(APP_SERVICES).toContain('buildProgressAutoResumePrompt');
    expect(APP_SERVICES).toContain('buildMainProgressReportRequest');
    expect(APP_SERVICES).toContain('createDynamicModelCatalog');
    expect(APP_SERVICES).toContain('getDynamicModelCatalogSnapshot');
    expect(APP_SERVICES).toContain('applyRestructureMcpBindings');
    expect(APP_SERVICES).toContain('mcpServerIds');
    expect(APP_SERVICES).toContain("void dynamicModelCatalog.refreshAllProviders().catch(() => undefined)");
  });
});

describe('TASK-359 model:catalog (C-02 3.7.0)', () => {
  it('IPC.modelCatalog이 model:catalog이다', () => {
    expect(IPC.modelCatalog).toBe('model:catalog');
  });

  it('model:catalog 스키마는 {}와 { forceRefresh: true }를 통과하고 알 수 없는 키·잘못된 타입은 거부한다', () => {
    const schema = INVOKE_SCHEMAS['model:catalog'];
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ forceRefresh: true }).success).toBe(true);
    expect(schema.safeParse({ extra: 1 }).success).toBe(false);
    expect(schema.safeParse({ forceRefresh: 'yes' }).success).toBe(false);
  });
});

