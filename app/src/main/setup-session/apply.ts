/**
 * REQ-3: Step 3 잠금 자동 셋업 + E-STOP + Step 4 인계 브리프 (`Q-274`~`276`).
 * 워크스페이스 경계 안에서만 쓰고, 이미 있는 파일은 덮어쓰지 않는다.
 * 예외(TASK-535 · DEC-590): ROSTER.md·AI_DISPATCH_POLICY.md는 역할 관련 절만, AI 지침은 앱 관리 역할 블록만 최신 조직도로 맞춘다.
 */
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import type { PersonalPlansConfig, ProjectCreateRequest, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { writeFileAtomically } from '../projects/atomic-file';
import {
  initialAutoloadDocuments, initialDirectories, initialDocuments, initialRootDocuments, initialTemplateDocuments, roleScopeLines, syncRoleBlock, syncRosterDocument, upsertMarkdownSection,
} from '../setup/project-documents';
import { CLI_LABEL } from './catalog';
import { formatReadablePlanSummary } from './interview';
import { formatRosterBrief } from './org';
import type { SetupApplyStep, SetupApplyStepId, SetupPlanSummary, SetupSessionState } from './types';
import { SETUP_APPLY_STEP_IDS } from './types';
import { buildVendorGuidelinesMarkdown } from './vendor-guidelines';

export interface RunApplyInput {
  readonly dirPath: string;
  readonly projectName: string;
  readonly isStopped: () => boolean;
  readonly createSessions: (roles: readonly ProjectRoleSpec[]) => Promise<void> | void;
  readonly transcript: string;
}

export interface RunApplyResult {
  readonly state: SetupSessionState;
  readonly greeting: string;
  readonly written: readonly string[];
  readonly skippedExisting: readonly string[];
  /** 이미 있어서 새 지침을 쓰지 않은 AI 지침 파일(루트와 자동 로드 폴더). */
  readonly skippedRootFiles?: readonly string[];
}

function cell(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function contained(root: string, target: string): boolean {
  const relative = path.relative(pathKey(path.resolve(root)), pathKey(path.resolve(target)));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function assertInsideWorkspace(root: string, target: string): string {
  const base = path.resolve(root);
  const resolved = path.resolve(target);
  if (!contained(base, resolved)) {
    throw new Error('워크스페이스 밖 경로에는 쓸 수 없습니다.');
  }
  return resolved;
}

async function closestExistingAncestor(target: string): Promise<string> {
  let current = path.resolve(target);
  for (;;) {
    try {
      return await realpath(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw new Error('워크스페이스 밖 경로에는 쓸 수 없습니다.');
      current = parent;
    }
  }
}

/** 심볼릭 링크·정션이 워크스페이스 밖으로 빠져나가지 못하게, 가장 가까운 존재 조상의 realpath를 검사한다. */
export async function assertRealpathInsideWorkspace(root: string, target: string): Promise<string> {
  const resolved = assertInsideWorkspace(root, target);
  const realRoot = pathKey(await realpath(root));
  const realAncestor = pathKey(await closestExistingAncestor(resolved));
  if (!contained(realRoot, realAncestor)) {
    throw new Error('워크스페이스 밖 경로에는 쓸 수 없습니다.');
  }
  return resolved;
}

export async function setupPathExists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function writeNew(root: string, relative: string, content: string, written: string[], skipped: string[]): Promise<void> {
  const file = await assertRealpathInsideWorkspace(root, path.join(root, relative));
  await mkdir(path.dirname(file), { recursive: true });
  await assertRealpathInsideWorkspace(root, file);
  if (await setupPathExists(file)) {
    skipped.push(relative.replace(/\\/g, '/'));
    return;
  }
  await writeFileAtomically(file, content.endsWith('\n') ? content : `${content}\n`);
  written.push(relative.replace(/\\/g, '/'));
}

/** 키트는 앱에 들어 있으므로 앱 버전이 곧 최신 키트 버전이다(소스 실행과 dist 실행의 위치가 다르다). */
async function bundledKitVersion(): Promise<string> {
  for (const relative of ['../../..', '../../../..']) {
    try {
      const manifest = JSON.parse(await readFile(path.resolve(__dirname, relative, 'package.json'), 'utf8')) as { version?: unknown };
      if (typeof manifest.version === 'string' && manifest.version !== '') return 'v' + manifest.version;
    } catch {
      // 다음 후보를 읽는다.
    }
  }
  return '최신';
}

function kitRequest(
  projectName: string,
  dirPath: string,
  plans: PersonalPlansConfig,
  plan: SetupPlanSummary,
  roles: readonly ProjectRoleSpec[],
  kitVersion: string,
): ProjectCreateRequest {
  return {
    mode: 'open',
    name: projectName,
    dirPath,
    initGit: false,
    kitVersion,
    plans,
    topic: plan.goal || plan.topic,
    orgPreset: 'D',
    roles,
  };
}

export function pendingApplySteps(): SetupApplyStep[] {
  return SETUP_APPLY_STEP_IDS.map((id) => ({ id, status: 'pending' }));
}

export function markApplyStep(steps: readonly SetupApplyStep[], id: SetupApplyStepId, status: SetupApplyStep['status']): SetupApplyStep[] {
  return steps.map((step) => (step.id === id ? { ...step, status } : step));
}

export function abortRemaining(steps: readonly SetupApplyStep[], at: SetupApplyStepId): SetupApplyStep[] {
  let seen = false;
  return steps.map((step) => {
    if (step.id === at) {
      seen = true;
      return { ...step, status: 'aborted' };
    }
    if (!seen) return step;
    return step.status === 'pending' ? { ...step, status: 'aborted' } : step;
  });
}

export function buildHeadHandoverGreeting(input: {
  readonly projectName: string;
  readonly plan: SetupPlanSummary;
  readonly roles: readonly ProjectRoleSpec[];
}): string {
  const head = input.roles.find((role) => role.rank === 'Head');
  const session = head
    ? `[ ${cell(input.projectName)} : ${CLI_LABEL[head.cli]} / Head ]`
    : `[ ${cell(input.projectName)} : Head ]`;
  const bodies = input.roles.filter((role) => role.rank === 'Body');
  const bodyLines = bodies.length > 0
    ? bodies.map((role) => `  - **${role.dept}** (${CLI_LABEL[role.cli]} · ${role.model} + ${role.effort}): 대기 중`)
    : ['  - (실무 Body 없음 — Head 단독)'];
  return [
    `${session} 자동 인계 첫 인사`,
    '',
    `반갑습니다. 방금 Set-UP 세션으로부터 **${cell(input.projectName)}** 기획서(\`PLAN.md\`)와 조직도(\`ROSTER.md\`)를 인계받았습니다.`,
    '',
    '## PLAN.md 요약',
    '',
    `- **목표:** ${input.plan.goal || '(미기재)'}`,
    `- **대상:** ${input.plan.audience || '(미기재)'}`,
    `- **핵심 MVP:** ${input.plan.mvpFeatures.join(', ') || '(미기재)'}`,
    `- **스택/제약:** ${input.plan.stackAndConstraints || '(미기재)'}`,
    `- **제외 범위:** ${input.plan.outOfScope || '(명시 없음)'}`,
    '',
    '## ROSTER.md 요약',
    '',
    formatRosterBrief(input.roles),
    '',
    '대기 Body:',
    ...bodyLines,
    '',
    '첫 번째 마일스톤(설계 및 병렬 지시서 발행)을 바로 시작할까요?',
    '',
  ].join('\n');
}

function contractsStub(projectName: string): string {
  return [
    '# 계약 목록 (CONTRACTS)',
    '',
    `- **프로젝트:** ${cell(projectName)}`,
    '- **현황판 리비전:** `rev-1`',
    '',
    'Set-UP이 만든 초기 골격입니다. 공식 계약 등록·SHA-256 고정은 Head가 `_ai_hub/00_plan/CONTRACTS.md`에 이어 적습니다.',
    '',
  ].join('\n');
}

function planDocument(projectName: string, plan: SetupPlanSummary): string {
  return [
    `# PLAN.md — ${cell(projectName)} 기획 정본`,
    '',
    '> 임시 Set-UP 세션이 사용자 확정 요약을 저장한 문서입니다. Head는 이 파일과 `ROSTER.md`를 인계받아 시작합니다.',
    '',
    `- **프로젝트명:** ${cell(projectName)}`,
    '',
    formatReadablePlanSummary(plan).replace(/^# 이해한 기획 요약/m, '## 확정된 기획 요약'),
  ].join('\n');
}

const POLICY_ROLES_HEADING = '### 현재 프로젝트 편성별 배정 근거';
const POLICY_SCOPE_HEADING = '### 부서별 담당 범위';

function dispatchPolicyDocument(projectName: string, roles: readonly ProjectRoleSpec[]): string {
  const scopes = roleScopeLines(roles);
  return [
    `# AI_DISPATCH_POLICY.md — ${cell(projectName)} AI 배정 정책`,
    '',
    '> Set-UP 세션이 AI 회사 공식 최신 모델 가이드라인을 반영해 자동 생성한 배정 정책입니다.',
    '',
    `- **프로젝트명:** ${cell(projectName)}`,
    '',
    buildVendorGuidelinesMarkdown(roles),
    ...(scopes === null ? [] : [POLICY_SCOPE_HEADING, '', ...scopes, '']),
  ].join('\n');
}

/** 기존 배정 정책에서 편성 근거 표와 담당 범위 절만 새 역할로 맞춘다(사람이 쓴 글은 보존). */
function syncDispatchPolicy(content: string, roles: readonly ProjectRoleSpec[]): string {
  const table = buildVendorGuidelinesMarkdown(roles).split(`${POLICY_ROLES_HEADING}\n`)[1]!.split('\n### ')[0]!.trim().split('\n');
  return upsertMarkdownSection(upsertMarkdownSection(content, POLICY_ROLES_HEADING, '|', table), POLICY_SCOPE_HEADING, '-', roleScopeLines(roles));
}

export type RosterDocumentsInput = Pick<ProjectCreateRequest, 'name' | 'dirPath' | 'kitVersion' | 'plans' | 'orgPreset' | 'roles'>;

/**
 * TASK-535(DEC-590): 확정된 역할을 `ROSTER.md`·`AI_DISPATCH_POLICY.md`와 AI 지침의 앱 관리 역할 블록에 원자적으로 맞추고, 실제로 쓴 상대 경로를 돌려준다.
 * 허브(`_ai_hub/00_plan`)가 없는 프로젝트에는 아무것도 만들지 않는다.
 */
export async function syncProjectRosterDocuments(project: RosterDocumentsInput): Promise<string[]> {
  const root = path.resolve(project.dirPath);
  const plan = await assertRealpathInsideWorkspace(root, path.join(root, '_ai_hub', '00_plan'));
  if (!await setupPathExists(plan)) return [];
  const documents = [
    ['ROSTER.md', (current: string | null) => current === null
      ? initialDocuments({ ...project, mode: 'open', initGit: false, topic: '' })['ROSTER.md']
      : syncRosterDocument(current, project)],
    ['AI_DISPATCH_POLICY.md', (current: string | null) => current === null
      ? dispatchPolicyDocument(project.name, project.roles)
      : syncDispatchPolicy(current, project.roles)],
  ] as const;
  const written: string[] = [];
  for (const [name, render] of documents) {
    const file = await assertRealpathInsideWorkspace(root, path.join(plan, name));
    const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    // UTF-8이 아닌 문서는 깨뜨리지 않도록 던진다(fatal). BOM은 그대로 둔다.
    const current = bytes === null ? null : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const next = render(current);
    if (next === current) continue;
    await writeFileAtomically(file, next);
    written.push(`_ai_hub/00_plan/${name}`);
  }
  written.push(...await syncGuideRoleBlocks(root, project));
  return written;
}

/** 이미 있는 AI 지침의 역할 블록만 새 편성으로 바꾼다. 없는 파일은 만들지 않고, 블록이 없는 파일은 사용자의 것이므로 두고 간다. */
async function syncGuideRoleBlocks(root: string, project: RosterDocumentsInput): Promise<string[]> {
  const request = { ...project, mode: 'open', initGit: false, topic: '' } as const;
  const written: string[] = [];
  for (const [name, fresh] of Object.entries({ ...initialRootDocuments(request), ...initialAutoloadDocuments(request) })) {
    const file = path.join(root, name);
    let current: string;
    try {
      // 링크를 따라가 다른 곳의 파일을 고치지 않는다.
      if (pathKey(await realpath(file)) !== pathKey(path.join(await realpath(root), name)) || !(await lstat(file)).isFile()) continue;
      current = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file));
    } catch {
      // 없거나 읽을 수 없거나 UTF-8이 아닌 파일은 앱이 쓴 역할 블록으로 다루지 않는다.
      continue;
    }
    const next = syncRoleBlock(current, fresh);
    if (next === current) continue;
    await writeFileAtomically(file, next);
    written.push(name);
  }
  return written;
}

function transcriptDocument(projectName: string, transcript: string): string {
  const body = transcript.trim() === '' ? '(기록된 대화 없음)' : transcript.replace(/\r\n/g, '\n').trimEnd();
  return [
    `# SETUP_TRANSCRIPT.md — ${cell(projectName)} Set-UP 대화 아카이브`,
    '',
    '> 임시 Set-UP 세션은 퇴장했습니다. 원본 대화는 이 파일에만 보관합니다.',
    '',
    body,
    '',
  ].join('\n');
}

export async function executeApply(
  state: SetupSessionState,
  input: RunApplyInput,
): Promise<RunApplyResult> {
  const root = path.resolve(input.dirPath);
  const written: string[] = [];
  const skipped: string[] = [];
  const skippedRootFiles: string[] = [];
  const request = kitRequest(input.projectName, root, state.plans, state.interview.planDraft, state.org.roles, await bundledKitVersion());
  const hubDocs = initialDocuments(request);
  const rootDocs = { ...initialRootDocuments(request), ...initialAutoloadDocuments(request) };
  let steps = pendingApplySteps();

  const stopAt = (id: SetupApplyStepId): RunApplyResult => {
    const next: SetupSessionState = {
      ...state,
      step: 3,
      phase: 'aborted',
      locked: false,
      active: true,
      retired: false,
      applySteps: abortRemaining(markApplyStep(steps, id, 'aborted'), id),
      handoverPrompt: '',
      lastError: null,
    };
    return { state: next, greeting: '', written, skippedExisting: skipped, skippedRootFiles };
  };

  const abortPending = (): RunApplyResult => {
    const next: SetupSessionState = {
      ...state,
      step: 3,
      phase: 'aborted',
      locked: false,
      active: true,
      retired: false,
      applySteps: steps.map((step) => (step.status === 'pending' ? { ...step, status: 'aborted' } : step)),
      handoverPrompt: '',
      lastError: null,
    };
    return { state: next, greeting: '', written, skippedExisting: skipped, skippedRootFiles };
  };

  for (const id of SETUP_APPLY_STEP_IDS) {
    if (input.isStopped()) return stopAt(id);
    steps = markApplyStep(steps, id, 'running');

    if (id === 'hub-structure') {
      for (const folder of initialDirectories) {
        const dir = await assertRealpathInsideWorkspace(root, path.join(root, '_ai_hub', folder));
        await mkdir(dir, { recursive: true });
      }
      await writeNew(root, path.join('_ai_hub', '00_plan', 'STATUS.md'), hubDocs['STATUS.md'] ?? '', written, skipped);
      await writeNew(root, path.join('_ai_hub', '00_plan', 'DECISION_LOG.md'), hubDocs['DECISION_LOG.md'] ?? '', written, skipped);
      await writeNew(root, path.join('_ai_hub', '00_plan', 'CONTRACTS.md'), contractsStub(input.projectName), written, skipped);
      await writeNew(root, path.join('_ai_hub', '00_plan', 'HEAD_RULES.md'), hubDocs['HEAD_RULES.md'] ?? '', written, skipped);
      await writeNew(root, path.join('_ai_hub', '00_plan', 'AI_CAPABILITIES.md'), hubDocs['AI_CAPABILITIES.md'] ?? '', written, skipped);
      await writeNew(root, path.join('_ai_hub', '00_plan', 'HEAD_PLAYBOOK.md'), hubDocs['HEAD_PLAYBOOK.md'], written, skipped);
      for (const [filename, content] of Object.entries(initialTemplateDocuments())) {
        await writeNew(root, path.join('_ai_hub', 'templates', filename), content, written, skipped);
      }
    }

    if (id === 'plan-doc') {
      await writeNew(root, path.join('_ai_hub', '00_plan', 'PLAN.md'), planDocument(input.projectName, state.interview.planDraft), written, skipped);
    }

    if (id === 'roster-and-rules') {
      written.push(...await syncProjectRosterDocuments(request));
      for (const [filename, content] of Object.entries(rootDocs)) {
        await writeNew(root, filename, content, written, skippedRootFiles);
      }
      skipped.push(...skippedRootFiles);
    }

    if (id === 'bind-sessions') {
      await input.createSessions(state.org.roles);
    }

    if (id === 'archive-and-retire') {
      await writeNew(root, path.join('_ai_hub', '00_plan', 'SETUP_TRANSCRIPT.md'), transcriptDocument(input.projectName, input.transcript), written, skipped);
    }

    steps = markApplyStep(steps, id, 'done');
    if (input.isStopped()) return abortPending();
  }

  if (input.isStopped()) return abortPending();

  const greeting = buildHeadHandoverGreeting({
    projectName: input.projectName,
    plan: state.interview.planDraft,
    roles: state.org.roles,
  });
  const next: SetupSessionState = {
    ...state,
    step: 4,
    phase: 'completed',
    locked: false,
    active: false,
    retired: true,
    applySteps: steps,
    handoverPrompt: greeting,
    lastError: null,
  };
  return { state: next, greeting, written, skippedExisting: skipped, skippedRootFiles };
}
