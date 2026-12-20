/**
 * TASK-180 REQ-1·3(Q-27:2 · DEC-95 · DEC-263): 안전 종료 컨트롤러.
 * 오케스트레이터(TASK-095)는 이미 검증돼 있으므로 여기서는 컨트롤러의 책임만 본다 —
 * 실행별 경로(프로젝트 루트 / userData 폴백)·진행 푸시·취소/강제 종료 계약·채팅 어댑터(세션 목록·Head 유휴 확인)·종료 판정 우선순위.
 */
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createChatHeadBridge, createChatSessionControl, createShutdownController, decideQuit, idleShutdownProgress, resolveShutdownPaths,
  type ShutdownChatPort, type ShutdownControllerDeps,
} from '../../../src/main/shutdown/controller';
import type { ShutdownProgress } from '../../../src/main/shutdown/types';
import { FAST, fakeFiles, fakeHead, fakeHooks, fakeSessions, session } from './fakes';

const ROOT = path.resolve('C:/work/project-a');
const FALLBACK = path.resolve('C:/profile/shutdown');

function setup(over: Partial<ShutdownControllerDeps> = {}) {
  const sessions = fakeSessions([session({ key: 'h1', role: 'Head', state: 'IDLE_PROMPT' }), session({ key: 'b1', state: 'BUSY', lastStep: '턴 진행 중' })]);
  const head = fakeHead();
  const files = fakeFiles();
  const hooks = fakeHooks();
  const progress: ShutdownProgress[] = [];
  const controller = createShutdownController({
    session: sessions, head, files, hooks, projectRoot: () => ROOT, fallbackDir: FALLBACK, hasOpenSessions: () => sessions.sessions.length > 0,
    onProgress: value => progress.push(value), timeouts: FAST, statusRevision: async () => 'rev-120', makeRunId: () => 'run-1', ...over,
  });
  return { controller, sessions, head, files, hooks, progress };
}

const flowOf = (progress: readonly ShutdownProgress[]) => progress.at(-1)?.flow;

describe('REQ-1 컨트롤러: 정상 흐름', () => {
  it('열린 프로젝트 루트의 _ai_hub/00_plan에 인수인계서를 쓰고 5단계를 끝낸 뒤 종료 훅을 한 번 부른다', async () => {
    const t = setup();
    const started = t.controller.start(false);
    expect(started.started).toBe(true);
    expect(t.controller.isActive()).toBe(true);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    const handover = path.join(ROOT, '_ai_hub', '00_plan', 'RESTART_HANDOVER.md');
    expect(t.files.files.has(handover)).toBe(true);
    const last = t.controller.getProgress();
    expect(last.flow).toBe('finished');
    expect(last.steps.map(step => [step.id, step.status])).toEqual([
      ['handover', 'done'], ['suspend-bodies', 'done'], ['stop-sessions', 'done'], ['cleanup', 'done'], ['quit', 'done'],
    ]);
    expect(t.hooks.calls).toEqual(['preview', 'services', 'quit']); // 프리뷰 정리 → 서비스 정리 → 종료(오케스트레이터 순서)
    expect(t.sessions.calls).toContain('stop:b1');
    expect(t.controller.isActive()).toBe(false);
  });

  it('진행 상태가 바뀔 때마다 onProgress로 푸시된다(첫 푸시는 running, 마지막은 finished)', async () => {
    const t = setup();
    t.controller.start(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    expect(t.progress.length).toBeGreaterThan(5);
    expect(t.progress[0]?.flow).toBe('running');
    expect(flowOf(t.progress)).toBe('finished');
  });

  it('흐름 중 두 번째 시작은 새 흐름을 만들지 않는다(started:false), 종료 훅도 한 번뿐이다', async () => {
    const t = setup();
    expect(t.controller.start(false).started).toBe(true);
    expect(t.controller.start(false).started).toBe(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    expect(t.controller.start(false).started).toBe(false);
    expect(t.hooks.quitCount()).toBe(1);
  });

  it('열린 프로젝트가 없으면 인수인계서를 userData 폴백 폴더에 쓴다', async () => {
    const t = setup({ projectRoot: () => null });
    t.controller.start(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    expect(t.files.files.has(path.join(FALLBACK, 'RESTART_HANDOVER.md'))).toBe(true);
    expect([...t.files.files.keys()].some(file => file.startsWith(ROOT))).toBe(false);
  });

  it('시작 전에는 idle 상태이고, isActive는 false다', () => {
    const t = setup();
    expect(t.controller.getProgress()).toEqual(idleShutdownProgress());
    expect(t.controller.isActive()).toBe(false);
    expect(t.controller.hasActiveSessions()).toBe(true);
  });

  it('dispose 뒤에는 새 흐름도, 진행 푸시도 없다', () => {
    const t = setup();
    t.controller.dispose();
    expect(t.controller.start(false).started).toBe(false);
    expect(t.progress).toEqual([]);
  });
});

describe('REQ-1 컨트롤러: 취소', () => {
  it('S3(세션 종료) 시작 전에는 취소할 수 있고, 취소 뒤 세션은 그대로이며 다시 시작할 수 있다', async () => {
    const t = setup({ head: fakeHead('hang') });
    t.controller.start(false);
    const cancelled = t.controller.cancel();
    expect(cancelled.ok).toBe(true);
    await vi.waitFor(() => expect(flowOf(t.progress)).toBe('cancelled'));
    expect(t.sessions.calls.filter(call => call.startsWith('stop:'))).toEqual([]);
    expect(t.hooks.quitCount()).toBe(0);
    expect(t.controller.isActive()).toBe(false);
    expect(t.controller.start(false).started).toBe(true); // 취소된 흐름 뒤의 새 시작
  });

  it('S3가 시작된 뒤에는 too-late를 돌려주고 흐름은 계속된다', async () => {
    const t = setup();
    t.sessions.behave.b1 = { stop: 'hang' };
    t.controller.start(false);
    await vi.waitFor(() => expect(t.controller.getProgress().steps.find(step => step.id === 'stop-sessions')?.status).toBe('running'));
    const late = t.controller.cancel();
    expect(late).toMatchObject({ ok: false, reason: 'too-late' });
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
  });

  it('진행 중이 아니면 not-running이다(시작 전·끝난 뒤)', async () => {
    const t = setup();
    expect(t.controller.cancel()).toMatchObject({ ok: false, reason: 'not-running' });
    t.controller.start(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    expect(t.controller.cancel()).toMatchObject({ ok: false, reason: 'not-running' });
  });
});

describe('REQ-1 컨트롤러: 강제 종료', () => {
  it('시작 전 force:true는 즉시 강제 표식을 남기고 종료한다(응답에 표식 기록이 담긴다)', async () => {
    const t = setup();
    const result = t.controller.start(true);
    expect(result.started).toBe(true);
    expect(result.progress.flow).toBe('forced');
    expect(t.files.files.has(path.join(ROOT, '_ai_hub', '00_plan', 'RESTART_FORCED.json'))).toBe(true);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    expect(t.controller.isActive()).toBe(false);
  });

  it('진행 중(S3 정지 대기)에도 force:true가 먹고, 종료는 한 번이며 같은 실행으로 이어진다', async () => {
    const t = setup();
    t.sessions.behave.b1 = { stop: 'hang' };
    t.controller.start(false);
    await vi.waitFor(() => expect(t.controller.getProgress().steps.find(step => step.id === 'stop-sessions')?.status).toBe('running'));
    const forced = t.controller.start(true);
    expect(forced.progress.runId).toBe('run-1');
    expect(forced.progress.flow).toBe('forced');
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
    t.controller.start(true);
    expect(t.hooks.quitCount()).toBe(1);
  });

  it('강제 종료 중에는 취소가 not-running이고 isActive는 끝날 때까지 true다', async () => {
    const t = setup();
    t.hooks.hangServices = true;
    t.controller.start(true);
    expect(t.controller.isActive()).toBe(true);
    expect(t.controller.cancel()).toMatchObject({ ok: false, reason: 'not-running' });
  });
});

describe('REQ-1 컨트롤러: 경로·실패 격리', () => {
  it('경로 계산: 루트가 있으면 _ai_hub/00_plan, 없으면 폴백', () => {
    expect(resolveShutdownPaths(ROOT, FALLBACK)).toEqual({
      handover: path.join(ROOT, '_ai_hub', '00_plan', 'RESTART_HANDOVER.md'),
      forcedMarker: path.join(ROOT, '_ai_hub', '00_plan', 'RESTART_FORCED.json'),
      resumeSidecar: path.join(ROOT, '_ai_hub', '00_plan', 'RESTART_RESUME.json'),
    });
    expect(resolveShutdownPaths(null, FALLBACK)).toEqual({
      handover: path.join(FALLBACK, 'RESTART_HANDOVER.md'),
      forcedMarker: path.join(FALLBACK, 'RESTART_FORCED.json'),
      resumeSidecar: path.join(FALLBACK, 'RESTART_RESUME.json'),
    });
  });

  it('세션 어댑터가 실패해도(중단·저장·정지 모두) 종료를 영구히 막지 않는다', async () => {
    const t = setup();
    t.sessions.behave.b1 = { interrupt: 'fail', saveResumable: 'fail', stop: 'fail' };
    t.controller.start(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
  });

  it('진행 구독자가 던져도 흐름은 끝까지 간다', async () => {
    const t = setup({ onProgress: () => { throw new Error('화면 오류'); } });
    t.controller.start(false);
    await vi.waitFor(() => expect(t.hooks.quitCount()).toBe(1));
  });
});

// ── 채팅 어댑터 ──────────────────────────────────────────────────────────────────────────

function fakeChat(over: Partial<ShutdownChatPort> = {}): ShutdownChatPort & { readonly sent: { id: string; text: string; origin: string }[]; readonly calls: string[] } {
  const calls: string[] = [];
  const sent: { id: string; text: string; origin: string }[] = [];
  const runtimes: Record<string, ReturnType<ShutdownChatPort['roleRuntime']>> = {
    'p1:role-0': { rank: 'Head', cli: 'claude', sessionId: 'sess-head', state: 'IDLE_PROMPT', actingSessionKey: null, originalCli: null },
    'p1:role-1': { rank: 'Body', cli: 'codex', sessionId: 'sess-body', state: 'BUSY', actingSessionKey: 'acting-1', originalCli: 'gemini' },
    'p1:role-2': { rank: 'Body', cli: 'claude', sessionId: null, state: null, actingSessionKey: null, originalCli: null },
    'p1:role-3': { rank: 'Body', cli: 'claude', sessionId: 'sess-dead', state: 'EXITED', actingSessionKey: null, originalCli: null },
  };
  return {
    sent, calls,
    roleRuntime: (projectId, roleKey) => runtimes[`${projectId}:${roleKey}`] ?? null,
    dispatchRoleState: (_projectId, roleKey) => ({ approvalCount: roleKey === 'role-1' ? 2 : 0 }),
    activitySessions: () => [{}],
    modelContext: id => (id === 'sess-head' ? { state: 'IDLE_PROMPT' } : { state: 'BUSY' }),
    interrupt: async id => { calls.push(`interrupt:${id}`); },
    close: async id => { calls.push(`close:${id}`); },
    sendInternal: async (id, parts, origin) => { sent.push({ id, text: parts.map(part => part.text).join(''), origin }); return { accepted: true, turnId: 'turn-1' }; },
    ...over,
  };
}

const PROJECT = { id: 'p1', roles: [
  { rank: 'Head' as const, dept: '지휘실', cli: 'claude' }, { rank: 'Body' as const, dept: '코어 개발팀', cli: 'codex' },
  { rank: 'Body' as const, dept: '미사용', cli: 'claude' }, { rank: 'Body' as const, dept: '종료됨', cli: 'claude' },
] };

describe('REQ-1 SessionControl 어댑터', () => {
  it('열린 역할 세션만 ShutdownSessionInfo로 바꾼다(미시작·종료된 슬롯은 제외, 승인 대기·대리 수행 정보 포함)', () => {
    const chat = fakeChat();
    const control = createChatSessionControl({ chat, projects: () => [PROJECT], flush: async () => undefined });
    const list = control.list();
    expect(list.map(info => info.key)).toEqual(['sess-head', 'sess-body']);
    expect(list[0]).toMatchObject({ role: 'Head', dept: '지휘실', ai: 'claude', state: 'IDLE_PROMPT', pendingApprovals: 0, lastStep: null });
    expect(list[1]).toMatchObject({ role: 'Body', dept: '코어 개발팀', ai: 'codex', state: 'BUSY', pendingApprovals: 2, lastStep: '턴 진행 중' });
    expect(list[1]?.actingFor).toEqual({ originalAi: 'gemini', actingAi: 'codex' });
    expect(list[0]?.actingFor).toBeUndefined();
  });

  it('TASK-220: Body 세션 taskId가 비면 dispatch-ledger 증거로 채운다', () => {
    const chat = fakeChat();
    const control = createChatSessionControl({
      chat, projects: () => [PROJECT], flush: async () => undefined,
      resumeEvidence: () => ({
        ledger: [{ taskId: 'TASK-220', ai: 'codex', at: '2026-12-18T09:00:00.000Z' }],
        auditAccepted: [], queued: [], closed: new Set(),
      }),
    });
    const body = control.list().find(info => info.role === 'Body');
    expect(body).toMatchObject({ taskId: 'TASK-220', taskIdSource: 'dispatch-ledger', taskIdReason: 'dispatch-ledger' });
  });

  it('interrupt/stop은 세션 ID로 채팅 서비스에 전달하고, saveResumable은 저장소 flush다', async () => {
    const chat = fakeChat();
    const flush = vi.fn(async () => undefined);
    const control = createChatSessionControl({ chat, projects: () => [PROJECT], flush });
    await control.interrupt('sess-body');
    await control.saveResumable('sess-body');
    await control.stop('sess-body');
    expect(chat.calls).toEqual(['interrupt:sess-body', 'close:sess-body']);
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-1 HeadBridge 어댑터', () => {
  it('Head가 유휴(IDLE_PROMPT)일 때만 요약을 요청하고 origin은 handover이며, 응답 본문을 돌려준다', async () => {
    const chat = fakeChat();
    const awaitAnswer = vi.fn(async () => '요약 본문');
    const bridge = createChatHeadBridge({ chat, awaitAnswer });
    expect(await bridge.requestSummary({ headKey: 'sess-head', prompt: '요약해 줘', origin: 'handover' })).toBe('요약 본문');
    expect(chat.sent).toEqual([{ id: 'sess-head', text: '요약해 줘', origin: 'handover' }]);
    expect(awaitAnswer).toHaveBeenCalledWith('sess-head', 'turn-1');
  });

  it('Head가 바쁘면 보내지 않고 즉시 null/false(스킵)다', async () => {
    const chat = fakeChat();
    const awaitAnswer = vi.fn(async () => 'x');
    const bridge = createChatHeadBridge({ chat, awaitAnswer });
    expect(await bridge.requestSummary({ headKey: 'sess-body', prompt: 'p', origin: 'handover' })).toBeNull();
    expect(await bridge.notifyResume({ headKey: 'sess-body', text: 't', origin: 'handover' })).toBe(false);
    expect(chat.sent).toEqual([]);
    expect(awaitAnswer).not.toHaveBeenCalled();
  });

  it('전송이 거절되면 null이고, 재개 알림은 수락 여부를 그대로 돌려준다', async () => {
    const chat = fakeChat({ sendInternal: async () => ({ accepted: false }) });
    const bridge = createChatHeadBridge({ chat, awaitAnswer: async () => 'x' });
    expect(await bridge.requestSummary({ headKey: 'sess-head', prompt: 'p', origin: 'handover' })).toBeNull();
    expect(await bridge.notifyResume({ headKey: 'sess-head', text: 't', origin: 'handover' })).toBe(false);
  });
});

describe('종료 판정 우선순위(창 닫기·before-quit 공용)', () => {
  const base = { cleanupDone: false, restructureFrozen: false, shutdownActive: false, hasActiveSessions: true };
  it('정리가 끝났으면 무엇이든 그대로 진행(proceed)', () => {
    expect(decideQuit({ ...base, cleanupDone: true, restructureFrozen: true, shutdownActive: true })).toBe('proceed');
  });
  it('조직 개편 동결이 안전 종료보다 먼저다(TASK-178 가드 우선)', () => {
    expect(decideQuit({ ...base, restructureFrozen: true })).toBe('block-frozen');
    expect(decideQuit({ ...base, restructureFrozen: true, shutdownActive: true })).toBe('block-frozen');
    expect(decideQuit({ ...base, restructureFrozen: true, hasActiveSessions: false })).toBe('block-frozen');
  });
  it('안전 종료가 이미 진행 중이면 기다린다(새로 시작하지 않는다)', () => {
    expect(decideQuit({ ...base, shutdownActive: true })).toBe('wait');
  });
  it('열린 세션이 0건이면 모달 없이 바로 정리·종료(quick-quit)', () => {
    expect(decideQuit({ ...base, hasActiveSessions: false })).toBe('quick-quit');
  });
  it('열린 세션이 있고 아직 시작 전이면 안전 종료를 시작한다', () => {
    expect(decideQuit(base)).toBe('start-safe-shutdown');
  });
});
