/**
 * TASK-178(DEC-107 · DEC-260 · Q-25 · Q-32): 조직 개편 실행·예약·동결 엔진.
 *
 * - **사용자 클릭 전용(C-02 보안 규칙 2):** 진입점은 `project:restructure-apply` IPC 핸들러 하나다. 메인 내부 체이닝·자동 배정은 이 서비스를 부르지 않는다.
 *   (`onProjectIdle`은 사용자가 이미 `schedule`로 예약한 개편을 실행할 뿐 새 개편을 만들지 못한다.)
 * - **불가역 확인(Q-25):** `schedule`·`apply-now`는 `irreversibleAck === true`가 아니면 거부한다. 적용 직전 현재 역할 구성을 `userData/restructure/<안전한 id>-history.json`에
 *   원자 쓰기로 기록한다(역할 필드만, 비밀·대화 원문 0바이트, 최근 20건).
 * - **실행 동결(Q-32):** `running` 단계는 `frozen: true`다 — 신규 Body 자동 배정을 보류하고 앱 종료를 막는 가드(`isAnyFrozen`)에 쓰인다. 끝나면(`completed`·`failed`) 해제한다.
 * - **예약:** `schedule`은 프로젝트에 진행 중인 턴(BUSY)이 없으면 즉시 실행, 있으면 `scheduled`로 기다렸다가 `onProjectIdle`에서 자동 실행한다. `cancel`은 예약만 취소한다.
 * 실제 역할 변경(제안 상태 갱신·세션 재구성)은 호출부가 넘기는 `execute`가 맡는다(이 모듈은 파일·상태만 다룬다).
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IpcInvokeMap, ProjectRoleSpec, ProjectSummary, RestructureStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { PROJECT_ROLES_SCHEMA } from '../ipc/schemas';
import { writeFileAtomically } from './atomic-file';
import { cleanFeedback, isRestructureProposal } from './role-proposals';

export const RESTRUCTURE_DIR_NAME = 'restructure';
/** 스냅샷 기록 보관 개수(최근 순). */
export const RESTRUCTURE_HISTORY_MAX = 20;

type Apply = IpcInvokeMap['project:restructure-apply'];

/** 실행할 개편 한 건(호출부 `execute`가 받는다). `roles`는 이미 검증을 통과한 개편 후 구성이다. */
export interface RestructureJob {
  readonly projectId: string;
  readonly proposalId?: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly feedback?: string;
  /** TASK-185(감사 HIGH-1): 제안이 만들어질 때의 구성(`beforeRoles`). 비어 있지 않으면 실행 직전 현재 구성과 같아야 한다. */
  readonly beforeRoles?: readonly ProjectRoleSpec[];
}

/** 제안 이후 부서 구성이 바뀌어 개편안을 적용할 수 없을 때의 안내(한국어). */
export const RESTRUCTURE_DRIFT_MESSAGE = '제안 이후 부서 구성이 변경되었습니다. 최신 조직도를 기준으로 개편안을 다시 생성해 주세요.';

export interface RestructureExecuteResult {
  readonly ok: boolean;
  readonly project: ProjectSummary | null;
  readonly error: string | null;
}

export interface RestructureDeps {
  readonly userDataDir: string;
  readonly findProject: (projectId: string) => Promise<ProjectSummary | null>;
  readonly readProposals: (projectRoot: string) => Promise<readonly RoleProposalPayload[]>;
  /** 이 프로젝트에 진행 중인 턴(BUSY)이 있는가. */
  readonly hasBusySession: (projectId: string) => boolean;
  /**
   * 역할 변경을 실제로 적용한다(제안이 있으면 수락 처리까지). 던져도 서비스가 `failed`로 복구한다.
   * `before`는 서비스가 스냅샷을 남길 때 쓴 역할 구성이다 — 호출부가 프로젝트 편집 잠금 안에서 현재 역할이 이와 다른 것을 발견하면(그 사이 사용자가 직접 바꿈) 그 구성도 따로 기록해야 한다.
   */
  readonly execute: (job: RestructureJob, before: readonly ProjectRoleSpec[], signal: AbortSignal) => Promise<RestructureExecuteResult>;
  readonly executeTimeoutMs?: number;
  readonly push: (state: RestructureStatePayload) => void;
  readonly now?: () => Date;
  /** 동결이 풀린 직후(`completed`·`failed`) 호출 — 보류했던 자동 배정을 다시 시도하는 데 쓴다. */
  readonly onThaw?: (projectId: string) => void;
  readonly onError?: (scope: string, error: unknown, meta?: Readonly<Record<string, string>>) => void;
}

export interface RestructureHistoryEntry {
  readonly at: string;
  readonly proposalId: string | null;
  readonly roles: readonly ProjectRoleSpec[];
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 경로 탈출이 불가능한 파일 이름 조각(안전한 id는 그대로, 아니면 SHA-256 앞 32자). */
export function safeHistoryId(projectId: string): string {
  return SAFE_ID.test(projectId) ? projectId : `h-${createHash('sha256').update(projectId, 'utf8').digest('hex').slice(0, 32)}`;
}

export function restructureHistoryPath(userDataDir: string, projectId: string): string {
  return path.join(userDataDir, RESTRUCTURE_DIR_NAME, `${safeHistoryId(projectId)}-history.json`);
}

/** 스냅샷에는 역할 필드만 남긴다(다른 값이 섞여 들어오지 못하게 필드를 직접 고른다). */
function pickRole(role: ProjectRoleSpec): ProjectRoleSpec {
  return {
    rank: role.rank, dept: role.dept, cli: role.cli, model: role.model, effort: role.effort,
    ...(role.scope === undefined ? {} : { scope: role.scope }),
    ...(role.group === undefined ? {} : { group: role.group }),
  };
}

/**
 * TASK-185(감사 HIGH-1): 제안 당시 구성(`beforeRoles`)과 지금 살아 있는 구성이 다른가.
 * `beforeRoles`가 없거나 비어 있으면 비교하지 않는다(false). 역할 필드(`rank`·`dept`·`cli`·`model`·`effort`·`scope`·`group`)만 순서대로 비교한다 —
 * 순서는 역할 슬롯(`role-N`)과 이어지므로 바뀌어도 다른 구성이다.
 */
export function rolesDrifted(beforeRoles: readonly ProjectRoleSpec[] | undefined, current: readonly ProjectRoleSpec[]): boolean {
  if (beforeRoles === undefined || beforeRoles.length === 0) return false;
  return JSON.stringify(beforeRoles.map(pickRole)) !== JSON.stringify(current.map(pickRole));
}

const TRANSIENT_READ_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const HISTORY_READ_RETRY_MS = [40, 120, 240] as const;

function isTransientIo(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && TRANSIENT_READ_CODES.has(code);
}

/** 저장된 스냅샷 기록(오래된 것 → 최신). 없거나 손상되면 빈 배열. 일시 잠금은 재시도 후 실패를 전파한다. */
export async function readRestructureHistory(userDataDir: string, projectId: string): Promise<readonly RestructureHistoryEntry[]> {
  const file = restructureHistoryPath(userDataDir, projectId);
  for (let attempt = 0; ; attempt += 1) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') return [];
      if (isTransientIo(error) && attempt < HISTORY_READ_RETRY_MS.length) {
        await new Promise((resolve) => { setTimeout(resolve, HISTORY_READ_RETRY_MS[attempt]!); });
        continue;
      }
      // 잠금 때문에 읽지 못한 기록을 빈 기록으로 보고 다음 스냅샷이 기존 이력을 덮어쓰지 않게 한다.
      if (isTransientIo(error)) throw error;
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item): RestructureHistoryEntry[] => {
        if (typeof item !== 'object' || item === null) return [];
        const row = item as Record<string, unknown>;
        const roles = PROJECT_ROLES_SCHEMA.safeParse(row['roles']);
        if (typeof row['at'] !== 'string' || !roles.success) return [];
        return [{ at: row['at'], proposalId: typeof row['proposalId'] === 'string' ? row['proposalId'] : null, roles: roles.data }];
      }).slice(-RESTRUCTURE_HISTORY_MAX);
    } catch {
      return [];
    }
  }
}

const TOTAL_STEPS = 3;

export function createRestructureService(deps: RestructureDeps) {
  const now = deps.now ?? (() => new Date());
  const executeTimeoutMs = deps.executeTimeoutMs ?? 60_000;
  const states = new Map<string, RestructureStatePayload>();
  const scheduledJobs = new Map<string, RestructureJob>();
  /** 같은 프로젝트의 apply 호출이 겹쳐 들어와도 한 번에 하나만 처리한다(검사 중 await 사이의 틈을 막는다). */
  const claimed = new Set<string>();
  const historyWrites = new Map<string, Promise<void>>();

  const idle = (projectId: string): RestructureStatePayload => ({ projectId, phase: 'idle', proposalId: null, summary: '', frozen: false, updatedAt: now().toISOString(), error: null });

  function reportError(scope: string, error: unknown, projectId: string): void {
    try { deps.onError?.(scope, error, { projectId }); }
    catch { /* 보고 콜백 오류와 개편 상태 전이를 분리한다. */ }
  }

  function thaw(projectId: string): void {
    try { deps.onThaw?.(projectId); }
    catch (error) { reportError('restructure.thaw', error, projectId); }
  }

  function publish(state: RestructureStatePayload): RestructureStatePayload {
    states.set(state.projectId, state);
    try { deps.push(state); }
    catch (error) { reportError('restructure.push', error, state.projectId); }
    return state;
  }

  function stateOf(projectId: string): RestructureStatePayload {
    return states.get(projectId) ?? idle(projectId);
  }

  /** 거부 응답: 상태 단계는 그대로 두고(실행 중이면 실행 중으로) 이유만 `error`에 싣는다. 상태 푸시는 하지 않는다. */
  function reject(projectId: string, message: string, project: ProjectSummary | null = null): Apply['response'] {
    return { ok: false, state: { ...stateOf(projectId), error: message }, project, error: message };
  }

  /** 직전 구성을 기록한다(같은 프로젝트의 쓰기는 한 줄로 잇는다). 기록에 실패하면 던진다. */
  async function recordSnapshot(projectId: string, roles: readonly ProjectRoleSpec[], proposalId: string | null = null): Promise<void> {
    const file = restructureHistoryPath(deps.userDataDir, projectId);
    const run = (historyWrites.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const history = await readRestructureHistory(deps.userDataDir, projectId);
      const entry: RestructureHistoryEntry = { at: now().toISOString(), proposalId, roles: roles.map(pickRole) };
      await writeFileAtomically(file, `${JSON.stringify([...history, entry].slice(-RESTRUCTURE_HISTORY_MAX), null, 2)}\n`);
    });
    historyWrites.set(projectId, run);
    try { await run; }
    finally { if (historyWrites.get(projectId) === run) historyWrites.delete(projectId); }
  }

  async function executeWithTimeout(job: RestructureJob, before: readonly ProjectRoleSpec[]): Promise<RestructureExecuteResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RestructureExecuteResult>((resolve) => {
      timer = setTimeout(() => {
        const message = '조직 개편 실행 시간이 초과되었습니다. 현재 역할 구성을 확인해 주세요.';
        resolve({ ok: false, project: null, error: message });
        controller.abort(new Error(message));
      }, executeTimeoutMs);
    });
    try { return await Promise.race([timeout, deps.execute(job, before, controller.signal)]); }
    finally { clearTimeout(timer); }
  }

  /** 동결 상태에서 역할 스냅샷을 기록하고 개편 결과에 따라 동결을 해제한다. */
  async function run(job: RestructureJob, before: ProjectSummary): Promise<Apply['response']> {
    const { projectId } = job;
    const proposalId = job.proposalId ?? null;
    const fail = (message: string, project: ProjectSummary | null = before): Apply['response'] => {
      const state = publish({ projectId, phase: 'failed', proposalId, summary: '조직 개편에 실패했습니다.', frozen: false, updatedAt: now().toISOString(), error: message });
      return { ok: false, state, project, error: message };
    };
    publish({ projectId, phase: 'running', proposalId, summary: '조직 개편을 실행하는 중입니다.', step: { current: 1, total: TOTAL_STEPS, label: '현재 역할 구성 기록' }, frozen: true, updatedAt: now().toISOString(), error: null });
    try {
      try { await recordSnapshot(projectId, before.roles, proposalId); }
      catch (error) {
        reportError('restructure.snapshot', error, projectId);
        return fail('현재 역할 구성을 기록하지 못해 개편을 중단했습니다. 역할은 바뀌지 않았습니다.');
      }
      publish({ projectId, phase: 'running', proposalId, summary: '조직 개편을 실행하는 중입니다.', step: { current: 2, total: TOTAL_STEPS, label: '새 역할 구성 적용' }, frozen: true, updatedAt: now().toISOString(), error: null });
      const result = await executeWithTimeout(job, before.roles);
      if (!result.ok) return fail(result.error ?? '조직 개편을 적용하지 못했습니다.', result.project ?? before);
      const state = publish({ projectId, phase: 'completed', proposalId, summary: '조직 개편이 완료되었습니다.', step: { current: TOTAL_STEPS, total: TOTAL_STEPS, label: '완료' }, frozen: false, updatedAt: now().toISOString(), error: null });
      return { ok: true, state, project: result.project ?? before, error: null };
    } catch (error) {
      reportError('restructure.execute', error, projectId);
      return fail('조직 개편 중 오류가 발생했습니다. 역할 구성을 확인해 주세요.');
    }
  }

  async function apply(request: Apply['request']): Promise<Apply['response']> {
    const { projectId, action } = request;
    if (action === 'cancel') {
      const current = stateOf(projectId);
      if (current.phase === 'running') return reject(projectId, '개편을 실행하는 중이라 취소할 수 없습니다.');
      // 예약이 막 실행에 들어가는 중(`onProjectIdle`이 작업을 꺼내 프로젝트를 읽는 사이)이면 취소할 수 없다 — "취소했다"고 답하고 실행해 버리는 어긋남을 막는다.
      if (claimed.has(projectId)) return reject(projectId, '조직 개편이 이미 시작되어 취소할 수 없습니다. 끝난 뒤 결과를 확인해 주세요.');
      if (current.phase === 'scheduled') {
        scheduledJobs.delete(projectId);
        const state = publish({ projectId, phase: 'idle', proposalId: null, summary: '예약된 조직 개편을 취소했습니다.', frozen: false, updatedAt: now().toISOString(), error: null });
        return { ok: true, state, project: await deps.findProject(projectId).catch(() => null), error: null };
      }
      return { ok: true, state: current, project: null, error: null };
    }
    if (action !== 'schedule' && action !== 'apply-now') return reject(projectId, '알 수 없는 개편 동작입니다.');

    // 실행 중이거나 다른 호출이 처리 중이면 거부한다(동결 중 중복 호출).
    if (stateOf(projectId).phase === 'running' || claimed.has(projectId)) return reject(projectId, '조직 개편이 이미 진행 중입니다. 끝난 뒤 다시 시도해 주세요.');
    claimed.add(projectId);
    let started = false;
    try {
      if (request.irreversibleAck !== true) return reject(projectId, '조직 개편은 되돌릴 수 없습니다. 불가역 확인이 있어야 실행하거나 예약할 수 있습니다.');
      if (action === 'schedule' && stateOf(projectId).phase === 'scheduled') return reject(projectId, '이미 예약된 조직 개편이 있습니다. 취소한 뒤 다시 예약해 주세요.');
      let project: ProjectSummary | null;
      try {
        project = await deps.findProject(projectId);
      } catch (error) {
        deps.onError?.('restructure.findProject', error, { projectId });
        return reject(projectId, '등록된 프로젝트를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.');
      }
      if (project === null) return reject(projectId, '등록된 프로젝트를 찾을 수 없습니다.');

      let target: unknown = request.roles;
      let proposalBefore: readonly ProjectRoleSpec[] | undefined;
      if (request.proposalId !== undefined) {
        let proposals: readonly RoleProposalPayload[];
        try {
          proposals = await deps.readProposals(project.dirPath);
        } catch (error) {
          deps.onError?.('restructure.readProposals', error, { projectId });
          return reject(projectId, '개편 제안을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.', project);
        }
        const proposal = proposals.find((item) => item.proposalId === request.proposalId && item.status === 'pending');
        if (proposal === undefined) return reject(projectId, '보류 중인 개편 제안을 찾을 수 없습니다.', project);
        if (!isRestructureProposal(proposal)) return reject(projectId, '부서 신설 제안은 제안 수락으로 처리합니다. 조직 개편 제안이 아닙니다.', project);
        // 감사 HIGH-1: 제안 뒤에 부서 구성이 바뀌었으면 덮어쓰지 않는다(예약·즉시 실행 모두 여기서 거른다).
        if (rolesDrifted(proposal.beforeRoles, project.roles)) return reject(projectId, RESTRUCTURE_DRIFT_MESSAGE, project);
        proposalBefore = proposal.beforeRoles;
        target ??= proposal.afterRoles;
      }
      if (target === undefined) return reject(projectId, '개편 후 역할 구성이 필요합니다(역할 목록 또는 개편 제안).', project);
      const parsed = PROJECT_ROLES_SCHEMA.safeParse(target);
      if (!parsed.success) return reject(projectId, '개편 후 역할은 1~30개이고 Head는 정확히 한 명이어야 합니다.', project);
      if (new Set(parsed.data.map((role) => role.dept.trim().toLowerCase())).size !== parsed.data.length) return reject(projectId, '부서명은 중복될 수 없습니다.', project);

      const feedback = cleanFeedback(request.feedback);
      const job: RestructureJob = {
        projectId, roles: parsed.data,
        ...(request.proposalId === undefined ? {} : { proposalId: request.proposalId }),
        ...(feedback === undefined ? {} : { feedback }),
        ...(proposalBefore === undefined || proposalBefore.length === 0 ? {} : { beforeRoles: proposalBefore }),
      };
      // 예약: 진행 중인 턴이 있으면 끝날 때까지 기다린다(없으면 바로 실행).
      if (action === 'schedule' && deps.hasBusySession(projectId)) {
        scheduledJobs.set(projectId, job);
        const state = publish({ projectId, phase: 'scheduled', proposalId: job.proposalId ?? null, summary: '진행 중인 작업이 끝나면 조직 개편을 자동으로 실행합니다.', frozen: false, updatedAt: now().toISOString(), error: null });
        return { ok: true, state, project, error: null };
      }
      scheduledJobs.delete(projectId); // 예약이 있었어도 지금 실행으로 대체한다
      started = true;
      return await run(job, project);
    } finally {
      claimed.delete(projectId);
      if (started) thaw(projectId);
    }
  }

  /** 프로젝트에 진행 중인 턴이 없어졌을 때 호출한다. 예약된 개편이 있으면 실행한다(없으면 아무것도 하지 않는다). */
  async function onProjectIdle(projectId: string): Promise<void> {
    const job = scheduledJobs.get(projectId);
    if (job === undefined || stateOf(projectId).phase !== 'scheduled' || claimed.has(projectId) || deps.hasBusySession(projectId)) return;
    scheduledJobs.delete(projectId);
    claimed.add(projectId);
    let started = false;
    try {
      let project: ProjectSummary | null;
      try {
        project = await deps.findProject(projectId);
      } catch (error) {
        deps.onError?.('restructure.idleProject', error, { projectId });
        publish({ projectId, phase: 'failed', proposalId: job.proposalId ?? null, summary: '조직 개편에 실패했습니다.', frozen: false, updatedAt: now().toISOString(), error: '등록된 프로젝트를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.' });
        return;
      }
      if (project === null) {
        publish({ projectId, phase: 'failed', proposalId: job.proposalId ?? null, summary: '조직 개편에 실패했습니다.', frozen: false, updatedAt: now().toISOString(), error: '등록된 프로젝트를 찾을 수 없습니다.' });
        return;
      }
      // 감사 HIGH-1: 예약해 두는 동안 부서 구성이 바뀌었다면 실행하지 않는다(역할은 그대로, 상태는 failed).
      if (rolesDrifted(job.beforeRoles, project.roles)) {
        publish({ projectId, phase: 'failed', proposalId: job.proposalId ?? null, summary: '조직 개편에 실패했습니다.', frozen: false, updatedAt: now().toISOString(), error: RESTRUCTURE_DRIFT_MESSAGE });
        return;
      }
      started = true;
      await run(job, project);
    } catch (error) {
      deps.onError?.('restructure.idle', error, { projectId });
      publish({ projectId, phase: 'failed', proposalId: job.proposalId ?? null, summary: '조직 개편에 실패했습니다.', frozen: false, updatedAt: now().toISOString(), error: '예약된 조직 개편을 실행하지 못했습니다.' });
    } finally {
      claimed.delete(projectId);
      if (started) thaw(projectId);
    }
  }

  return {
    apply,
    onProjectIdle,
    /** 개편 제안 수락 경로(`project:role-proposal-decide`)가 역할을 바꾸기 직전 같은 형식으로 스냅샷을 남기는 데 쓴다. */
    recordSnapshot,
    getState: stateOf,
    isFrozen: (projectId: string): boolean => stateOf(projectId).frozen,
    isAnyFrozen: (): boolean => [...states.values()].some((state) => state.frozen),
    hasScheduled: (projectId: string): boolean => scheduledJobs.has(projectId),
    dispose(): void {
      scheduledJobs.clear();
      states.clear();
    },
  };
}

export type RestructureService = ReturnType<typeof createRestructureService>;

/**
 * 앱 종료를 막아야 하는가(Q-32): 어느 프로젝트든 개편이 실행 중(동결)이면 true. `index.ts`의 `before-quit`가 쓴다.
 * 서비스가 아직 없으면(시작 전·이미 정리됨) 막지 않는다.
 */
export function shouldBlockQuit(service: Pick<RestructureService, 'isAnyFrozen'> | null | undefined): boolean {
  return service?.isAnyFrozen() === true;
}
