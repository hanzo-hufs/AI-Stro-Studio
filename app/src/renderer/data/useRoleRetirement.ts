import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionState } from '../../../contracts/hub-events';
import type { ProjectRoleSpec, ProjectSummary, RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import type { QueuedMessage, StudioSession } from './useStudio';
import { saveRoles } from './roles';
import { useIpc } from './bridge';
import { canSwitchSurface, type ChatView } from '../logic/chat-stream';
import { pendingUserChoices } from '../logic/user-choice';
import { removeRole, type SlotUse } from '../logic/roles';
import {
  adoptRetireReport,
  buildHeadRetireReviewRequest,
  buildRetireFallbackSummary,
  buildRetireReportPrompt,
  canRetireRole,
  fallbackDetails,
  isRetirementActive,
  parseRetireDecision,
  transitionRetirement,
  type CanRetireRoleResult,
  type RoleRetirement,
} from '../logic/role-retire';

interface RetirementInput {
  readonly project: ProjectSummary | null;
  readonly demo: boolean;
  readonly sessions: readonly StudioSession[];
  readonly chats: Readonly<Record<string, ChatView>>;
  readonly states: Readonly<Record<string, SessionState | undefined>>;
  readonly queuedMessages: Readonly<Record<string, readonly QueuedMessage[]>>;
  readonly surfaces: Readonly<Record<string, 'chat' | 'terminal'>>;
  readonly roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>;
  readonly sendChat: (key: string, text: string) => boolean;
  readonly enqueueMessage: (key: string, text: string, id: string) => void;
  readonly cancelQueued: (key: string, messageId: string) => void;
  readonly startSession: (key: string, allowHighCost?: boolean) => Promise<void>;
  readonly setLocked: (projectId: string, key: string, locked: boolean) => void;
  readonly onProjectUpdated: (project: ProjectSummary) => void;
  readonly setNotice: (text: string) => void;
}

function scoped(projectId: string, roleKey: string): string {
  return `${projectId}\u0000${roleKey}`;
}

function roleIndex(roleKey: string): number {
  const match = /^role-(\d+)$/.exec(roleKey);
  return match ? Number(match[1]) : -1;
}

function slotUseFor(input: RetirementInput, index: number): SlotUse | null {
  const project = input.project;
  if (!project) return null;
  const busy: number[] = [];
  const live: number[] = [];
  const terminal: number[] = [];
  for (let i = 0; i < project.roles.length; i += 1) {
    const key = `role-${i}`;
    const session = input.sessions.find((item) => item.key === key);
    const view = input.chats[key];
    if (i > index && session?.sessionId && !view) return null;
    if (view && !canSwitchSurface(view)) busy.push(i);
    if (session?.sessionId && !view?.exited && view?.state !== 'EXITED') live.push(i);
    if (input.surfaces[key] === 'terminal') terminal.push(i);
  }
  return { busy, live, terminal };
}

function activeForProject(records: Readonly<Record<string, RoleRetirement>>, projectId: string): RoleRetirement[] {
  return Object.values(records).filter((record) => record.projectId === projectId && isRetirementActive(record));
}

/** TASK-731(GM15): 이미 판정한 Head 턴 키의 보관 상한. 이보다 오래된 턴은 다시 판정하지 않는다. */
export const PROCESSED_HEAD_TURN_LIMIT = 500;

/** 처리한 키를 더하고 상한을 넘으면 가장 먼저 넣은 키부터 지운다(Set 삽입 순서). */
export function rememberProcessedHeadTurn(processed: Set<string>, key: string, limit = PROCESSED_HEAD_TURN_LIMIT): void {
  processed.add(key);
  for (const oldest of processed) {
    if (processed.size <= limit) break;
    processed.delete(oldest);
  }
}

export function useRoleRetirement(input: RetirementInput) {
  const ipc = useIpc();
  const [records, setRecords] = useState<Readonly<Record<string, RoleRetirement>>>({});
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const inputRef = useRef(input);
  inputRef.current = input;
  const timers = useRef(new Map<string, number>());
  const processedHeadTurns = useRef(new Set<string>());

  const put = useCallback((request: RoleRetirement) => {
    const key = scoped(request.projectId, request.roleKey);
    const next = { ...recordsRef.current, [key]: request };
    recordsRef.current = next;
    setRecords(next);
  }, []);

  const changePhase = useCallback((request: RoleRetirement, phase: RoleRetirement['phase'], patch: Partial<RoleRetirement> = {}) => {
    const transitioned = transitionRetirement(request, phase);
    if (!transitioned) return null;
    const next = { ...transitioned, ...patch };
    put(next);
    return next;
  }, [put]);

  const getRequest = useCallback((retireId: string): RoleRetirement | null => {
    return Object.values(recordsRef.current).find((request) => request.retireId === retireId) ?? null;
  }, []);

  const clearTimer = useCallback((retireId: string) => {
    const timer = timers.current.get(retireId);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(retireId);
  }, []);

  const unlock = useCallback((request: RoleRetirement) => {
    inputRef.current.setLocked(request.projectId, request.roleKey, false);
    clearTimer(request.retireId);
  }, [clearTimer]);

  const eligibilityRef = useRef<Readonly<Record<string, CanRetireRoleResult>>>({});
  const eligibility = useMemo(() => {
    const project = input.project;
    if (!project) return {};
    const active = activeForProject(records, project.id);
    const out: Record<string, CanRetireRoleResult> = {};
    project.roles.forEach((role, index) => {
      const roleKey = `role-${index}`;
      const session = input.sessions.find((item) => item.key === roleKey);
      const view = input.chats[roleKey];
      out[roleKey] = canRetireRole({
        role,
        roleKey,
        roles: project.roles,
        state: input.states[roleKey],
        hasSession: session?.sessionId !== null && session?.sessionId !== undefined,
        isTerminal: input.surfaces[roleKey] === 'terminal',
        openApprovalCount: view?.openApprovals.length ?? 0,
        hasPendingChoice: pendingUserChoices(view).length > 0,
        queuedCount: input.queuedMessages[roleKey]?.length ?? 0,
        roleFailover: input.roleFailovers[roleKey],
        retirementInProgress: active.length > 0,
        slotUse: slotUseFor(input, index),
      });
    });
    // TASK-731(GM05): input은 렌더마다 새 객체다. 판정 내용이 같으면 참조를 유지해 사이드바 메모를 지킨다.
    if (JSON.stringify(out) !== JSON.stringify(eligibilityRef.current)) eligibilityRef.current = out;
    return eligibilityRef.current;
  }, [input, records]);

  const toFallback = useCallback((request: RoleRetirement, reason: string) => {
    if (request.phase !== 'reporting') return;
    const view = inputRef.current.chats[request.roleKey];
    const summary = buildRetireFallbackSummary({ role: request.role, ...fallbackDetails(view, reason) });
    const next = changePhase(request, 'fallback-pending', {
      report: summary,
      source: 'automatic-summary',
      fallbackReason: reason,
    });
    if (next) {
      clearTimer(request.retireId);
      inputRef.current.setNotice(`${request.role.dept} 부서 보고서를 자동 요약으로 대체했습니다. 진행 여부를 선택해 주세요.`);
    }
  }, [changePhase, clearTimer]);

  const queueHeadReview = useCallback((request: RoleRetirement, report: string, source: RoleRetirement['source']) => {
    const current = inputRef.current;
    const project = current.project;
    if (!project || !source) return false;
    const headIndex = project.roles.findIndex((role) => role.rank === 'Head');
    if (headIndex < 0) {
      current.setNotice('Head 역할을 찾지 못해 해체 확인 요청을 보낼 수 없습니다.');
      return false;
    }
    const headKey = `role-${headIndex}`;
    const prompt = buildHeadRetireReviewRequest({
      role: request.role,
      retireId: request.retireId,
      requestedAt: request.requestedAt,
      source,
      report,
    });
    const messageId = `retire-review-${request.retireId}`;
    current.enqueueMessage(headKey, prompt, messageId);
    const next = changePhase(request, 'awaiting-head', {
      report,
      source,
      headQueueMessageId: messageId,
      fallbackReason: source === 'automatic-summary' ? request.fallbackReason : null,
    });
    if (!next) return false;
    clearTimer(request.retireId);
    const head = current.sessions.find((session) => session.key === headKey);
    if (head?.sessionId === null) void current.startSession(headKey, false);
    return true;
  }, [changePhase, clearTimer]);

  const start = useCallback((roleKey: string, exhausted = false): boolean => {
    const current = inputRef.current;
    const project = current.project;
    if (!project) return false;
    const index = roleIndex(roleKey);
    const role = project.roles[index];
    const session = current.sessions.find((item) => item.key === roleKey);
    const view = current.chats[roleKey];
    const check = canRetireRole({
      role,
      roleKey,
      roles: project.roles,
      state: current.states[roleKey],
      hasSession: session?.sessionId !== null && session?.sessionId !== undefined,
      isTerminal: current.surfaces[roleKey] === 'terminal',
      openApprovalCount: view?.openApprovals.length ?? 0,
      hasPendingChoice: pendingUserChoices(view).length > 0,
      queuedCount: current.queuedMessages[roleKey]?.length ?? 0,
      roleFailover: current.roleFailovers[roleKey],
      retirementInProgress: activeForProject(recordsRef.current, project.id).length > 0,
      slotUse: slotUseFor(current, index),
    });
    if (!check.ok || !role) {
      current.setNotice(check.ok ? '부서를 찾을 수 없습니다.' : check.reason);
      return false;
    }
    let retireId: string;
    try {
      retireId = globalThis.crypto.randomUUID();
    } catch (error) {
      current.setNotice(`해체 ID를 만들지 못했습니다: ${error instanceof Error ? error.message : '암호학적 난수 생성에 실패했습니다.'}`);
      return false;
    }
    const request: RoleRetirement = {
      retireId,
      projectId: project.id,
      roleKey,
      role,
      phase: exhausted ? 'fallback-pending' : 'reporting',
      requestedAt: new Date().toISOString(),
      source: exhausted ? 'automatic-summary' : null,
      report: null,
      startItemIds: view?.items.map((item) => item.id) ?? [],
      headQueueMessageId: null,
      fallbackReason: exhausted ? 'Body 한도 소진' : null,
      error: null,
    };
    if (exhausted) {
      current.setLocked(project.id, roleKey, true);
      const report = buildRetireFallbackSummary({ role, ...fallbackDetails(view, 'Body 한도 소진') });
      put({ ...request, report });
      current.setNotice(`${role.dept} 부서의 한도가 소진되어 자동 요약을 준비했습니다.`);
      return true;
    }
    const sent = current.sendChat(roleKey, buildRetireReportPrompt(role));
    current.setLocked(project.id, roleKey, true);
    put(request);
    if (!sent) {
      toFallback(request, '보고서 요청 전송 실패');
      return true;
    }
    const timer = window.setTimeout(() => {
      const latest = getRequest(retireId);
      if (latest?.phase === 'reporting') toFallback(latest, '180초 안에 응답하지 않음');
    }, 180_000);
    timers.current.set(retireId, timer);
    return true;
  }, [getRequest, put, toFallback]);

  const continueWithFallback = useCallback((retireId: string) => {
    const request = getRequest(retireId);
    if (!request || request.phase !== 'fallback-pending' || request.report === null || request.source !== 'automatic-summary') return false;
    return queueHeadReview(request, request.report, 'automatic-summary');
  }, [getRequest, queueHeadReview]);

  const cancel = useCallback((retireId: string) => {
    const request = getRequest(retireId);
    if (!request || !['reporting', 'fallback-pending', 'awaiting-head', 'waiting-idle'].includes(request.phase)) return false;
    if (request.headQueueMessageId) {
      const project = inputRef.current.project;
      const headIndex = project?.roles.findIndex((role) => role.rank === 'Head') ?? -1;
      if (headIndex >= 0) inputRef.current.cancelQueued(`role-${headIndex}`, request.headQueueMessageId);
    }
    const next = changePhase(request, 'cancelled');
    if (!next) return false;
    unlock(next);
    inputRef.current.setNotice(`${request.role.dept} 부서 해체를 취소했습니다.`);
    return true;
  }, [changePhase, getRequest, unlock]);

  const removeAfterApproval = useCallback(async (request: RoleRetirement, from: 'awaiting-head' | 'waiting-idle' | 'failed') => {
    const current = inputRef.current;
    const project = current.project;
    if (!project || project.id !== request.projectId) return;
    const index = roleIndex(request.roleKey);
    const role = project.roles[index];
    if (!role || role.rank !== 'Body' || role.dept !== request.role.dept || role.cli !== request.role.cli) {
      const moving = from === 'awaiting-head' ? changePhase(request, 'removing') : from === 'waiting-idle' ? changePhase(request, 'removing') : changePhase(request, 'removing');
      if (moving) changePhase(moving, 'failed', { error: '부서 순서나 설정이 바뀌었습니다. 올바른 부서인지 확인한 뒤 다시 삭제해 주세요.' });
      return;
    }
    const session = current.sessions.find((item) => item.key === request.roleKey);
    const state = current.states[request.roleKey];
    if (session?.sessionId && (state === 'BUSY' || state === 'STARTING' || state === 'AWAITING_USER_TUI' || state === 'SWITCHING_MODEL' || state == null)) {
      if (from === 'awaiting-head') changePhase(request, 'waiting-idle');
      else if (from === 'failed') put({ ...request, error: '세션이 아직 대기 상태가 아닙니다. 완료 후 다시 시도해 주세요.' });
      return;
    }
    const removing = changePhase(request, 'removing');
    if (!removing) return;
    const result = removeRole(project.roles, index, slotUseFor(current, index));
    if (!result.ok) {
      changePhase(removing, 'failed', { error: result.error });
      current.setNotice(`부서 해체 실패: ${result.error}`);
      return;
    }
    const saved = await saveRoles(ipc, project, result.roles);
    if (!saved.ok || !saved.project) {
      const message = saved.error ?? '저장 결과를 확인하지 못했습니다.';
      changePhase(removing, 'failed', { error: message });
      current.setNotice(`부서 해체 저장 실패: ${message}`);
      return;
    }
    const done = changePhase(removing, 'done', { error: null });
    if (done) unlock(done);
    current.onProjectUpdated(saved.project);
    current.setNotice(`${request.role.dept} 부서를 해체했습니다. (Head 승인)`);
  }, [changePhase, ipc, unlock]);

  const retryDelete = useCallback((retireId: string) => {
    const request = getRequest(retireId);
    if (!request || request.phase !== 'failed') return false;
    void removeAfterApproval(request, 'failed');
    return true;
  }, [getRequest, removeAfterApproval]);

  useEffect(() => {
    const current = input;
    for (const request of Object.values(recordsRef.current)) {
      if (request.projectId !== current.project?.id || request.phase !== 'reporting') continue;
      const view = current.chats[request.roleKey];
      if (!view) continue;
      const priorIds = new Set(request.startItemIds);
      const failed = view.items.some((item) => item.kind === 'notice' && item.level === 'error' && !priorIds.has(item.id));
      if (failed) {
        toFallback(request, 'Body 응답 오류');
        continue;
      }
      const end = [...view.items].reverse().find((item) => item.kind === 'turn-end' && !priorIds.has(item.id));
      if (!end || end.kind !== 'turn-end') continue;
      const assistant = [...view.items].reverse().find((item) => item.kind === 'assistant' && item.turnId === end.turnId && !priorIds.has(item.id));
      if (end.stopReason === 'interrupted' || end.stopReason === 'refusal' || !assistant || assistant.kind !== 'assistant') {
        toFallback(request, 'Body가 보고서를 완료하지 못함');
        continue;
      }
      const report = adoptRetireReport(assistant.markdown);
      if (!report) {
        toFallback(request, 'Body 보고서가 비어 있음');
        continue;
      }
      queueHeadReview(request, report, 'body-report');
    }
  }, [input, queueHeadReview, toFallback]);

  useEffect(() => {
    const current = input;
    if (!current.project) return;
    const headIndex = current.project.roles.findIndex((role) => role.rank === 'Head');
    if (headIndex < 0) return;
    const headKey = `role-${headIndex}`;
    const view = current.chats[headKey];
    if (!view) return;
    // 상한보다 많은 턴을 훑으면 지워진 키가 매번 다시 처리되므로, 보관 상한만큼의 최근 턴만 본다.
    const ends = view.items.filter((item) => item.kind === 'turn-end').slice(-PROCESSED_HEAD_TURN_LIMIT);
    for (const end of ends) {
      const assistant = [...view.items].reverse().find((item) => item.kind === 'assistant' && item.turnId === end.turnId);
      if (!assistant || assistant.kind !== 'assistant') continue;
      const processedKey = `${current.project.id}:${assistant.id}`;
      if (processedHeadTurns.current.has(processedKey)) continue;
      rememberProcessedHeadTurn(processedHeadTurns.current, processedKey);
      const decision = parseRetireDecision(assistant.markdown);
      if (!decision) continue;
      const request = Object.values(recordsRef.current).find((item) =>
        item.projectId === current.project?.id && item.phase === 'awaiting-head' && item.retireId === decision.retireId);
      if (!request) continue;
      if (decision.decision === 'reject') {
        if (request.headQueueMessageId) current.cancelQueued(headKey, request.headQueueMessageId);
        const rejected = changePhase(request, 'rejected', { error: decision.reason || '사유 없음' });
        if (rejected) unlock(rejected);
        current.setNotice(`Head가 ${request.role.dept} 부서 해체를 보류했습니다: ${decision.reason || '사유 없음'}`);
        continue;
      }
      const session = current.sessions.find((item) => item.key === request.roleKey);
      const state = current.states[request.roleKey];
      if (session?.sessionId && (state === 'BUSY' || state === 'STARTING' || state === 'AWAITING_USER_TUI' || state === 'SWITCHING_MODEL' || state == null)) {
        changePhase(request, 'waiting-idle');
      } else {
        void removeAfterApproval(request, 'awaiting-head');
      }
    }
  }, [input, changePhase, unlock, removeAfterApproval]);

  useEffect(() => {
    for (const request of Object.values(records)) {
      if (request.projectId !== input.project?.id || request.phase !== 'waiting-idle') continue;
      const session = input.sessions.find((item) => item.key === request.roleKey);
      const state = input.states[request.roleKey];
      if (!session?.sessionId || state === 'IDLE_PROMPT' || state === 'EXITED') void removeAfterApproval(request, 'waiting-idle');
    }
  }, [records, input, removeAfterApproval]);

  useEffect(() => () => {
    for (const timer of timers.current.values()) window.clearTimeout(timer);
    timers.current.clear();
  }, []);

  const currentRequests = useMemo(
    () => input.project ? Object.values(records).filter((request) => request.projectId === input.project?.id) : [],
    [input.project, records],
  );

  const isLocked = useCallback((roleKey: string) => {
    const projectId = inputRef.current.project?.id;
    if (!projectId) return false;
    return activeForProject(recordsRef.current, projectId).some((request) => request.roleKey === roleKey);
  }, []);

  return {
    retirements: currentRequests,
    eligibility,
    start,
    continueWithFallback,
    cancel,
    retryDelete,
    isLocked,
  };
}
