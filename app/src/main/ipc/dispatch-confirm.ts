import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import { hasCompleteMarker, type SessionState } from '../../../contracts/hub-events';
import type { IpcInvokeMap, ProjectSummary } from '../../../contracts/ipc-channels';
import type { IpcV2ChatInvokeMap, ModelChangeApproval } from '../../../contracts/protocol-engine';
import { normalizeSelection } from './model-ids';
import { shouldAutoAllowHighCostDispatch, type HighCostDispatchPolicy } from '../failover/custom-permission';

type Dispatch = IpcInvokeMap['task:dispatch-confirm'];
/** 자동 승인 설정은 메인 프로세스의 배정 호출자가 제공한다. */
export type DispatchRequest = Dispatch['request'] & HighCostDispatchPolicy;
export type DispatchResponse = Dispatch['response'];
type Open = IpcV2ChatInvokeMap['chat:open'];
type Send = IpcV2ChatInvokeMap['chat:send'];
const TASK_ID = /^TASK-\d{3,}(?:-(?:R|H)\d+)?$/;
export const INDEPENDENT_TASK_ID = /^TASK-\d{3,}$/;
export function isIndependentBodyTask(taskId: string): boolean {
  return INDEPENDENT_TASK_ID.test(taskId);
}
const ROLE_KEY = /^role-(0|[1-9]\d*)$/;
const HUB_AI_DIRS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;
type HubAiDir = (typeof HUB_AI_DIRS)[number];

interface LocatedTaskFile {
  readonly owner: HubAiDir;
  readonly relativePath: string;
  readonly rerouted: boolean;
}

type DispatchProject = ProjectSummary & { readonly roleKeys?: readonly string[] };
type ValidatedDispatch = { readonly error: string } | { readonly cli: CliId; readonly configuredCli: CliId; readonly stableRole: string;
  readonly selection: ModelSelection; readonly located: LocatedTaskFile; readonly taskFilePath: string };

export interface DispatchLiveRole {
  readonly ready: boolean;
  readonly sessionId: string | null;
  readonly state?: SessionState | null;
  readonly acting?: boolean;
  readonly actingCli?: CliId;
  readonly actingBinding?: object;
  readonly approvalCount?: number;
  readonly sending?: boolean;
}

type ReadLiveRole = () => DispatchLiveRole;

export async function findTaskFile(directory: string, preferredCli: CliId, taskId: string): Promise<LocatedTaskFile | null> {
  const root = await realpath(directory);
  const preferredOwner: HubAiDir = preferredCli === 'agy' ? 'gemini' : preferredCli;
  const candidates: HubAiDir[] = [preferredOwner, ...HUB_AI_DIRS.filter((d) => d !== preferredOwner)];
  const key = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  for (const owner of candidates) {
    const expected = path.join(root, '_ai_hub', owner, 'tasks', `${taskId}.md`);
    const actual = await realpath(expected).catch(() => null);
    if (actual !== null && key(actual) === key(expected) && (await stat(actual)).isFile()) {
      return {
        owner,
        relativePath: `_ai_hub/${owner}/tasks/${taskId}.md`,
        rerouted: owner !== preferredOwner,
      };
    }
  }
  return null;
}

async function taskHasCompletedReport(directory: string, owner: HubAiDir, taskId: string): Promise<boolean> {
  const root = await realpath(directory);
  const expected = path.join(root, '_ai_hub', owner, 'reports', `${taskId}_report.md`);
  try {
    const actual = await realpath(expected);
    const key = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
    if (key(actual) !== key(expected) || !(await stat(actual)).isFile()) return false;
    return hasCompleteMarker(await readFile(actual, 'utf8'), taskId);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** DEC-59: 배정 단계별 시간 상한. 넘으면 실패로 끝내고 역할 잠금을 푼다(이후 배정이 영구히 막히지 않게). */
export const DISPATCH_TIMEOUTS = { openMs: 60_000, setModelMs: 30_000, sendMs: 30_000 } as const;
export const DISPATCH_SETTLEMENT_MS = 5 * 60_000;

/** 대상 Body가 이 상태면 기다리지 않고 즉시 실패한다(이전 턴에 머물러 배정이 끝나지 않는 일을 막음). */
const BUSY_STATES: ReadonlySet<string> = new Set(['BUSY', 'AWAITING_USER_TUI', 'SWITCHING_MODEL', 'STARTING']);
const CLI_NAME: Readonly<Record<CliId, string>> = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' };

export type DispatchOutcome = 'ok' | 'busy' | 'stopped' | 'timeout' | 'rejected';
export interface DispatchResult { readonly response: DispatchResponse; readonly outcome: DispatchOutcome; }

export const dispatchTaskKey = (projectId: string, taskId: string) => JSON.stringify([projectId, taskId]);
export const dispatchRoleKey = (projectId: string, roleKey: string) => JSON.stringify([projectId, roleKey]);
export const validDispatchTarget = (taskId: string, roleKey: string) => TASK_ID.test(taskId) && ROLE_KEY.test(roleKey);

export interface DispatchDeps {
  getProject: (id: string) => Promise<DispatchProject | null>;
  isHighCost: (cli: CliId, selection: ModelSelection) => boolean;
  open: (request: Open['request']) => Promise<Open['response']>;
  setModel: (sessionId: string, selection: ModelSelection, approval: ModelChangeApproval) => Promise<boolean>;
  sendInternal: (sessionId: string, parts: Send['request']['parts'], origin: 'chain') => Promise<Send['response']>;
  /** E-STOP이 켜지면 착수 전송 직전에 멈춘다(자동 배정의 검사 후 경쟁 구간 방지). */
  isStopped?: () => boolean;
  /** DEC-431: 독립 Body 작업이면 CLI `--resume`만 끊고 UI 기록은 남긴다. */
  prepareIndependentTask?: (input: { readonly projectId: string; readonly roleKey: string; readonly taskId: string }) => Promise<{ error: string | null }>;
  isSessionAlive?: (sessionId: string) => boolean;
  onRoleAvailable?: (projectId: string, roleKey: string) => void;
}

class StepTimeout extends Error {}

/** 호출자의 대기 시간만 제한한다. 착수 전송의 수락 여부는 별도로 관찰한다. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new StepTimeout()), ms);
  });
  work.catch(() => undefined);
  return Promise.race([work, limit]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}

/**
 * 배정 실행기: 결과(IPC 응답)와 함께 왜 실패했는지(outcome)를 돌려준다.
 * AutoDispatch는 outcome === 'busy'면 대상 슬롯이 IDLE_PROMPT가 될 때 1회 재시도한다.
 */
export function createDispatchRunner(deps: DispatchDeps) {
  interface Attempt {
    state: 'starting' | 'checking';
    timer?: ReturnType<typeof setTimeout>;
  }
  interface ActiveSession {
    readonly projectId: string;
    readonly id: string;
    roleKey: string;
  }
  const tasks = new Map<string, Attempt>();
  const accepted = new Map<string, ActiveSession>();
  const sessions = new Map<string, ActiveSession>();
  const pending = new Map<string, Attempt>();

  function removeSession(session: ActiveSession): void {
    if (sessions.get(session.id) === session) sessions.delete(session.id);
    for (const [key, owner] of accepted) if (owner === session) accepted.delete(key);
  }

  function releaseChecking(projectId: string, roleKey: string): void {
    const lock = dispatchRoleKey(projectId, roleKey);
    const attempt = pending.get(lock);
    if (attempt?.state !== 'checking') return;
    clearTimeout(attempt.timer);
    if (pending.get(lock) === attempt) pending.delete(lock);
    for (const [key, owner] of [...tasks]) if (owner === attempt) tasks.delete(key);
    deps.onRoleAvailable?.(projectId, roleKey);
  }

  function revokeAccepted(projectId: string, taskId: string): boolean {
    const key = dispatchTaskKey(projectId, taskId);
    const owner = accepted.get(key);
    if (owner === undefined) return false;
    accepted.delete(key);
    return true;
  }

  function onSessionState(projectId: string, roleKey: string, sessionId: string, state: SessionState): void {
    const existing = sessions.get(sessionId);
    if (state === 'EXITED') {
      const slot = existing?.projectId === projectId ? existing.roleKey : roleKey;
      releaseChecking(projectId, slot);
      if (existing?.projectId === projectId) removeSession(existing);
    } else if (state === 'STARTING') {
      // 인플레이스 교체는 앱 세션 ID를 재사용하므로 새 드라이버가 시작될 때 소유권도 갱신한다.
      for (const session of sessions.values()) {
        if (session.projectId === projectId && (session.id === sessionId || session.roleKey === roleKey)) removeSession(session);
      }
      sessions.set(sessionId, { projectId, roleKey, id: sessionId });
    } else if (existing?.projectId === projectId) {
      // 이동한 역할은 세션을 유지한다. 위치만 다시 연결한다.
      existing.roleKey = roleKey;
    }
  }

  function forgetProject(projectId: string): void {
    for (const session of sessions.values()) if (session.projectId === projectId) removeSession(session);
  }

  function taskError({ projectId, taskId }: DispatchRequest): string | null {
    const key = dispatchTaskKey(projectId, taskId);
    const owner = accepted.get(key);
    if (owner !== undefined) {
      if (deps.isSessionAlive?.(owner.id) !== false) return '이미 착수된 지시서입니다.';
      // 교체 시작 전에 오류가 나면 새 STARTING 신호가 없을 수 있다.
      removeSession(owner);
    }
    switch (tasks.get(key)?.state) {
      case 'checking': return '지시서 착수 여부 확인 중입니다.';
      case 'starting': return '이 지시서의 배정이 진행 중입니다.';
      default: return null;
    }
  }

  async function validate(request: DispatchRequest, expectedCli?: CliId, expectedRole?: string, readLiveRole?: ReadLiveRole): Promise<ValidatedDispatch> {
    const slot = ROLE_KEY.exec(request.roleKey);
    if (!TASK_ID.test(request.taskId) || !slot) return { error: '지시서 ID 또는 역할 슬롯이 올바르지 않습니다.' } as const;
    const project = await deps.getProject(request.projectId);
    if (!project) return { error: '프로젝트를 찾을 수 없습니다.' } as const;
    const index = Number(slot[1]);
    const role = project.roles[index];
    const stableRole = project.roleKeys?.[index] ?? request.roleKey;
    const cli = readLiveRole?.().actingCli ?? role?.cli;
    if (role?.rank !== 'Body' || cli === undefined || (expectedCli !== undefined && cli !== expectedCli) || (expectedRole !== undefined && stableRole !== expectedRole)) {
      return { error: '작업을 배정할 Body 역할을 찾을 수 없습니다.' } as const;
    }
    const selection = normalizeSelection(cli, request.selection);
    if (!selection) return { error: '배정 모델을 지정하세요.' } as const;
    if (deps.isHighCost(cli, selection) && request.allowHighCost !== true && !shouldAutoAllowHighCostDispatch(request)) {
      return { error: 'G-19: 초고비용 모델은 사용자 승인이 필요합니다.' } as const;
    }
    const source = await findTaskFile(project.dirPath, role.cli, request.taskId);
    if (!source) return { error: `지시서 파일(${request.taskId}.md)을 프로젝트 _ai_hub에서 찾을 수 없습니다.` } as const;
    const located = { ...source, rerouted: source.owner !== (cli === 'agy' ? 'gemini' : cli) };
    if (await taskHasCompletedReport(project.dirPath, located.owner, request.taskId)) return { error: '이미 완료된 지시서입니다.' } as const;
    return { cli, configuredCli: role.cli, stableRole, selection, located, taskFilePath: path.join(project.dirPath, located.relativePath) };
  }

  async function run(request: DispatchRequest, expectedCli?: CliId, expectedRole?: string, beforeSend?: () => Promise<boolean>, readLiveRole?: ReadLiveRole): Promise<DispatchResult> {
    let sessionId: string | null = null;
    let outcome: DispatchOutcome = 'rejected';
    const fail = (error: string, why: DispatchOutcome = 'rejected') => {
      outcome = why;
      return { response: { ok: false, sessionId, error } as Dispatch['response'], outcome };
    };
    if (!validDispatchTarget(request.taskId, request.roleKey)) return fail('지시서 ID 또는 역할 슬롯이 올바르지 않습니다.');
    const taskKey = dispatchTaskKey(request.projectId, request.taskId);
    const roleKey = dispatchRoleKey(request.projectId, request.roleKey);
    const duplicate = taskError(request);
    if (duplicate !== null) return fail(duplicate);
    if (pending.has(roleKey)) return fail('이 역할에 대한 작업 배정이 진행 중입니다.', 'busy');
    if (deps.isStopped?.()) return fail('긴급 정지(E-STOP) 중이라 배정을 보류했습니다.', 'stopped');
    const attempt: Attempt = { state: 'starting' };
    tasks.set(taskKey, attempt);
    pending.set(roleKey, attempt);

    function release(): void {
      clearTimeout(attempt.timer);
      if (tasks.get(taskKey) === attempt) tasks.delete(taskKey);
      if (pending.get(roleKey) === attempt) pending.delete(roleKey);
    }

    function observe(sent: Send['response'], session: ActiveSession): Send['response'] {
      const wasChecking = attempt.state === 'checking' && pending.get(roleKey) === attempt;
      if (sent.accepted && sessions.get(session.id) === session) accepted.set(taskKey, session);
      release();
      if (wasChecking) deps.onRoleAvailable?.(request.projectId, request.roleKey);
      return sent;
    }

    let aiName = 'AI';
    let sending = false;
    let notifyAfterFailure = false;
    try {
      const initial = readLiveRole?.();
      const validated = await validate(request, expectedCli, expectedRole, readLiveRole);
      if ('error' in validated) return fail(validated.error);
      const { cli, configuredCli, selection, located } = validated;
      const sameTarget = (live: DispatchLiveRole) => (live.actingCli ?? configuredCli) === cli
        && live.actingBinding === initial?.actingBinding;
      const ready = (live: DispatchLiveRole) => sameTarget(live) && live.ready && !live.sending && !live.approvalCount;
      const canSend = () => {
        const live = readLiveRole?.();
        return live === undefined || (ready(live) && live.sessionId === sessionId);
      };
      const beforeOpen = readLiveRole?.();
      if (beforeOpen && !ready(beforeOpen)) {
        return fail('역할 전환 또는 이전 작업이 진행 중입니다.', 'busy');
      }
      aiName = CLI_NAME[cli];
      if (isIndependentBodyTask(request.taskId) && deps.prepareIndependentTask !== undefined) {
        const prepared = await withTimeout(deps.prepareIndependentTask({
          projectId: request.projectId, roleKey: request.roleKey, taskId: request.taskId,
        }), DISPATCH_TIMEOUTS.openMs);
        if (prepared.error) return fail(prepared.error, classifyPrepareError(prepared.error));
      }
      const opened = await withTimeout(deps.open({ projectId: request.projectId, roleKey: request.roleKey, cli: configuredCli, role: 'Body',
        selection: null, start: true, resumeMode: 'auto' }), DISPATCH_TIMEOUTS.openMs);
      sessionId = opened.sessionId;
      if (!sessionId || opened.error) return fail(opened.error ?? '채팅을 시작하지 못했습니다.');
      if (!canSend()) return fail('역할 전환 또는 이전 작업이 진행 중입니다.', 'busy');
      if (opened.state !== null && BUSY_STATES.has(opened.state)) {
        return fail(`${aiName}가 이전 작업을 아직 진행 중입니다. 끝난 뒤 다시 배정해 주세요.`, 'busy');
      }
      if (deps.isStopped?.() === true) return fail('긴급 정지(E-STOP) 중이라 모델을 변경하지 않았습니다.', 'stopped');
      // 현 계약의 승인 값은 직접 확인과 메인에서 검증한 사용자 자동 승인 설정을 전달한다.
      const approval = request.allowHighCost === true
        || (deps.isHighCost(cli, selection) && shouldAutoAllowHighCostDispatch(request));
      if (!await withTimeout(deps.setModel(sessionId, selection, approval ? 'user-click' : 'not-high-cost'), DISPATCH_TIMEOUTS.setModelMs)) {
        return fail('배정 모델로 전환하지 못했습니다.', canSend() ? 'rejected' : 'busy');
      }
      const current = await validate(request, cli, validated.stableRole, readLiveRole);
      if ('error' in current) return fail(current.error);
      if (current.located.relativePath !== located.relativePath) return fail('지시서 경로가 바뀌어 착수하지 않았습니다.');
      if (beforeSend !== undefined && !await beforeSend()) return fail('착수 요청이 보류됐습니다.', 'stopped');
      if (!canSend()) return fail('역할 전환 또는 이전 작업이 진행 중입니다.', 'busy');
      if (deps.isStopped?.() === true) return fail('긴급 정지(E-STOP) 중이라 착수 요청을 보내지 않았습니다.', 'stopped');
      if (accepted.has(taskKey)) return fail('이미 착수된 지시서입니다.');
      const prompt = located.rerouted
        ? `${request.taskId} 진행해 (우회 배정: 지시서 경로 ${located.relativePath})`
        : `${request.taskId} 진행해`;
      const session = sessions.get(sessionId) ?? { projectId: request.projectId, roleKey: request.roleKey, id: sessionId };
      sessions.set(sessionId, session);
      sending = true;
      const sendWork = deps.sendInternal(sessionId, [{ type: 'text', text: prompt }], 'chain').then(
        result => observe(result, session),
        error => {
          if (attempt.state === 'checking' && pending.get(roleKey) === attempt) {
            release();
            deps.onRoleAvailable?.(request.projectId, request.roleKey);
          }
          return Promise.reject(error);
        },
      );
      const sent = await withTimeout(sendWork, DISPATCH_TIMEOUTS.sendMs);
      if (sent.accepted) {
        outcome = 'ok';
        return { response: { ok: true, sessionId, error: null }, outcome };
      }
      return sent.reason === 'busy' || sent.reason === 'awaiting-approval'
        ? fail(`${aiName}가 이전 작업을 아직 진행 중입니다. 끝난 뒤 다시 배정해 주세요.`, 'busy')
        : fail('지시서 착수 요청이 거부됐습니다.');
    } catch (error) {
      if (error instanceof StepTimeout && sending && pending.get(roleKey) === attempt) {
        attempt.state = 'checking';
        attempt.timer = setTimeout(() => {
          release();
          deps.onRoleAvailable?.(request.projectId, request.roleKey);
        }, DISPATCH_SETTLEMENT_MS);
        attempt.timer.unref();
        return fail(`${aiName}의 지시서 착수 여부 확인 중입니다.`, 'timeout');
      }
      if (error instanceof StepTimeout) return fail(`${aiName}가 응답하지 않아 배정을 중단했습니다. 잠시 후 다시 시도해 주세요.`, 'timeout');
      notifyAfterFailure = sending && pending.get(roleKey) === attempt;
      return fail('지시서를 배정하지 못했습니다.');
    } finally {
      if (attempt.state !== 'checking') {
        release();
        if (notifyAfterFailure) deps.onRoleAvailable?.(request.projectId, request.roleKey);
      }
    }
  }
  return { run, validate, taskError, onSessionState, forgetProject, revokeAccepted,
    rolePending: (projectId: string, roleKey: string) => pending.has(dispatchRoleKey(projectId, roleKey)) };
}

function classifyPrepareError(error: string): DispatchOutcome {
  if (/E-STOP|긴급 정지/.test(error)) return 'stopped';
  if (/G-17|실행 파일/.test(error)) return 'rejected';
  if (/이전 작업|진행 중/.test(error)) return 'busy';
  return 'rejected';
}

export function createDispatchConfirm(deps: DispatchDeps) {
  const runner = createDispatchRunner(deps);
  return async ({ projectId, taskId, roleKey, selection, allowHighCost }: Dispatch['request']): Promise<Dispatch['response']> =>
    (await runner.run({ projectId, taskId, roleKey, selection, allowHighCost })).response;
}
