/**
 * TASK-231(DEC-349): 채팅창 `■ 중단` 버튼의 결과가 사용자에게 조용히 사라지던 결함.
 * REQ-1 재현: 세션 미연결·`interrupted:false`·응답 없음이 아무 표시 없이 무시됨.
 * REQ-2 알림: 사유를 알리고, 접수되면 `중단 중…`을 보이고 턴이 끝나면 해제.
 * REQ-4 회귀: 응답 형태(`{ interrupted }`)·예약 강제 송신·바로 끼어들기 경로는 그대로.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  INTERRUPT_STALL_MS, INTERRUPT_TEXT, interruptDeclinedNotice, interruptStillPending, requestInterrupt,
} from '../../../src/renderer/data/useStudio';
import type { SessionState } from '../../../contracts/hub-events';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

function setup(overrides: Partial<Parameters<typeof requestInterrupt>[0]> = {}) {
  const order: string[] = [];
  const request = {
    sessionId: 's1' as string | null | undefined,
    state: 'BUSY' as SessionState | null,
    interrupt: vi.fn(async (_id: string) => { order.push('invoke'); return { interrupted: true }; }),
    onPending: vi.fn(() => { order.push('pending'); }),
    onSettled: vi.fn(() => { order.push('settled'); }),
    notify: vi.fn(),
    ...overrides,
  };
  return { request, order };
}

describe('REQ-1·2 중단 요청 결과를 숨기지 않는다', () => {
  it('세션이 연결되지 않았으면 요청하지 않고 사유를 알린다', async () => {
    for (const sessionId of [null, undefined, '']) {
      const { request } = setup({ sessionId });
      expect(await requestInterrupt(request)).toBe('unavailable');
      expect(request.interrupt).not.toHaveBeenCalled();
      expect(request.onPending).not.toHaveBeenCalled();
      expect(request.notify).toHaveBeenCalledWith(INTERRUPT_TEXT.notConnected);
    }
  });

  it('이미 종료된 세션은 요청하지 않고 알린다', async () => {
    const { request } = setup({ state: 'EXITED' });
    expect(await requestInterrupt(request)).toBe('unavailable');
    expect(request.interrupt).not.toHaveBeenCalled();
    expect(request.notify).toHaveBeenCalledWith(INTERRUPT_TEXT.exited);
  });

  it('접수되면(interrupted:true) 요청 전에 `중단 중…` 표시를 켜고, 알림 없이 표시를 유지한다', async () => {
    const { request, order } = setup();
    expect(await requestInterrupt(request)).toBe('pending');
    expect(order).toEqual(['pending', 'invoke']);
    expect(request.interrupt).toHaveBeenCalledExactlyOnceWith('s1');
    expect(request.onSettled).not.toHaveBeenCalled();
    expect(request.notify).not.toHaveBeenCalled();
  });

  it.each([
    ['STARTING', '시작'],
    ['SWITCHING_MODEL', '모델'],
    ['AWAITING_USER_TUI', '터미널'],
    ['IDLE_PROMPT', '중단할 수 있는 턴이 없'],
    [null, '중단할 수 있는 턴이 없'],
  ] as const)('interrupted:false(%s)는 표시를 해제하고 상태에 맞는 사유를 알린다', async (state, fragment) => {
    const { request, order } = setup({ state, interrupt: vi.fn(async () => ({ interrupted: false })) });
    expect(await requestInterrupt(request)).toBe('declined');
    expect(order).toEqual(['pending', 'settled']);
    expect(request.notify).toHaveBeenCalledTimes(1);
    expect(request.notify).toHaveBeenCalledWith(expect.stringContaining(fragment));
    expect(request.notify).toHaveBeenCalledWith(interruptDeclinedNotice(state));
  });

  it('요청이 거부·예외로 끝나면 표시를 해제하고 오류를 알린다', async () => {
    const { request, order } = setup({ interrupt: vi.fn(async () => { throw new Error('연결 끊김'); }) });
    expect(await requestInterrupt(request)).toBe('failed');
    expect(order).toEqual(['pending', 'settled']);
    expect(request.notify).toHaveBeenCalledWith(expect.stringContaining('중단 실패'));
    expect(request.notify).toHaveBeenCalledWith(expect.stringContaining('연결 끊김'));
  });
});

describe('REQ-2 응답 없음(시간 초과) 감시', () => {
  it('접수 뒤에도 턴이 BUSY이거나 열린 승인이 있으면 아직 끝나지 않은 것이다', () => {
    expect(interruptStillPending('BUSY', 0)).toBe(true);
    expect(interruptStillPending('IDLE_PROMPT', 1)).toBe(true);
    expect(interruptStillPending('AWAITING_USER_TUI', 0)).toBe(true);
  });

  it('턴이 끝났거나 세션이 종료·전환되면 표시를 풀어도 된다', () => {
    for (const state of ['IDLE_PROMPT', 'EXITED', 'STARTING', 'SWITCHING_MODEL', 'PAUSED', null] as const) {
      expect(interruptStillPending(state, 0), String(state)).toBe(false);
    }
  });

  it('감시 시간과 안내 문구는 고정이다(세션 종료 단서 포함)', () => {
    expect(INTERRUPT_STALL_MS).toBe(10_000);
    expect(INTERRUPT_TEXT.stalled).toContain('응답이 없습니다');
    expect(INTERRUPT_TEXT.stalled).toContain('[세션 종료]');
  });
});

describe('연결 구조 확인(DOM 없는 환경의 한계를 보완)', () => {
  it('useStudio의 interrupt는 requestInterrupt를 쓰고 진행 표시·감시 타이머를 관리한다', () => {
    const hook = src('data/useStudio.ts');
    const body = hook.slice(hook.indexOf('const interrupt = useCallback('), hook.indexOf('/** 사용자가 [세션 종료]를 눌렀을 때만'));
    expect(body).toContain('requestInterrupt(');
    expect(body).toContain('INTERRUPT_STALL_MS');
    expect(body).toContain('interruptStillPending(');
    // 코드 리뷰 반영: 늦게 도착한 응답이 이미 끝난 턴에 감시 타이머를 걸지 않고, 같은 틱 연타를 동기 표식으로 막는다.
    expect(body).toContain('interruptInFlight.current.has(scoped)');
    expect(body).toContain('window.clearTimeout(previous)');
    expect(hook).toContain('interrupting,');
    // 조용히 반환하던 기존 경로가 없다.
    expect(body).not.toMatch(/if \(ipc === null \|\| !sessionId\) return;/);
  });

  it('SessionStage는 진행 중 표시를 `중단 중…`으로 보이고 중복 클릭을 막는다', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).toContain('readonly interrupting?: boolean');
    expect(stage).toContain('중단 중…');
    expect(stage).toMatch(/disabled=\{retirementLocked \|\| onTerminal \|\| !interruptible \|\| interrupting\}/);
  });

  it('Studio는 훅의 진행 표시를 키별로 SessionStage에 넘긴다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('onInterrupt={data.interrupt}');
    expect(studio).toMatch(/interrupting=\{data\.interrupting\[/);
  });

  it('기존 경로 불변: 예약 강제 송신(dispatchQueuedNow)·바로 끼어들기의 chat:interrupt 호출은 그대로', () => {
    const hook = src('data/useStudio.ts');
    expect(hook).toContain("dispatchSteerInterrupt");
    expect(hook).toContain("STEER_INTERRUPT_FALLBACK_NOTICE");
    expect(hook).toContain("ipc.invoke('chat:interrupt', { sessionId })");
    expect(hook).toContain("진행 중인 턴을 중단하지 못했습니다. 예약 메시지는 유지됩니다.");
  });
});
