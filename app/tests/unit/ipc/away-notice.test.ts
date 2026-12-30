import { describe, expect, it, vi } from 'vitest';
import type { AwayModeSettings } from '../../../contracts/ipc-channels';
import { buildAwayNotice, createAwayNotice } from '../../../src/main/ipc/away-notice';
import type { ActiveHeadTarget } from '../../../src/main/ipc/review-queue';

const on: AwayModeSettings = { active: true, source: 'manual', expiresAt: null, autoOnScreenLock: true, updatedAt: '' };
const off: AwayModeSettings = { ...on, active: false };
const idle: ActiveHeadTarget = { sessionId: 'head', state: 'IDLE_PROMPT' };
const busy: ActiveHeadTarget = { ...idle, state: 'BUSY' };

function setup(initial: ActiveHeadTarget | null = idle) {
  let target = initial;
  const send = vi.fn<(sessionId: string, text: string) => Promise<{ accepted: boolean; reason?: string }>>()
    .mockResolvedValue({ accepted: true });
  const onError = vi.fn();
  const notice = createAwayNotice({ activeHead: () => target, isStopped: () => false, send, onError });
  return { notice, send, setTarget: (next: ActiveHeadTarget | null) => { target = next; } };
}

describe('자리비움 안내', () => {
  it('첫 수동 ON과 OFF를 각각 한 번 전달한다', async () => {
    const { notice, send } = setup();
    await notice.changed(undefined, on);
    await notice.changed(on, { ...on, updatedAt: 'new' });
    await notice.flush();
    await notice.changed(on, off);
    await notice.flush();
    expect(send.mock.calls).toEqual([['head', buildAwayNotice(on)], ['head', buildAwayNotice(off)]]);
  });

  it('응답 중에는 보류하고 전환 후 유휴 신호 때 새 대행 세션에 보낸다', async () => {
    const { notice, send, setTarget } = setup(busy);
    await notice.changed(off, on);
    expect(send).not.toHaveBeenCalled();
    setTarget({ ...idle, sessionId: 'acting-head' });
    await Promise.all([notice.flush(), notice.flush()]);
    expect(send).toHaveBeenCalledExactlyOnceWith('acting-head', buildAwayNotice(on));
  });

  it('세션이 없으면 최신 상태만 보관한다', async () => {
    const { notice, send, setTarget } = setup(null);
    await notice.changed(off, on);
    await notice.changed(on, off);
    expect(send).not.toHaveBeenCalled();
    setTarget(idle);
    await notice.flush();
    expect(send).toHaveBeenCalledExactlyOnceWith('head', buildAwayNotice(off));
  });

  it('시작 시 복원된 ON과 ON 상태에서의 타이머 설정 변경은 전환이 아니다', async () => {
    const { notice, send } = setup();
    await notice.flush();
    await notice.changed(on, { ...on, expiresAt: '2026-12-18T12:00:00.000Z' });
    expect(send).not.toHaveBeenCalled();
  });

  it('일시적 busy 응답 뒤 유휴 상태에서 다시 시도한다', async () => {
    vi.useFakeTimers();
    const { notice, send } = setup();
    try {
      send.mockResolvedValueOnce({ accepted: false, reason: 'busy' });
      await notice.changed(off, on);
      await vi.advanceTimersByTimeAsync(250);
      expect(send).toHaveBeenCalledTimes(2);
      await notice.flush();
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      notice.dispose();
      vi.useRealTimers();
    }
  });

  it('보내는 중 같은 활성 상태의 설정 변경은 중복 발송을 만들지 않는다', async () => {
    const { notice, send } = setup();
    const sending = notice.changed(off, on);
    await notice.changed(on, { ...on, updatedAt: 'new' });
    await sending;
    await notice.flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('기존 렌더러의 시작·복귀 문구를 그대로 생성한다', () => {
    const originalStart = [
      '[자리비움 모드 ON] 사용자가 자리를 비웠습니다.',
      '- 유지 기간: 직접 끌 때까지 유지',
      '- 자리비움 중에는 치명적이지 않은 작업을 자율적으로 판단해 진행하세요.',
      '- 사용자 판단이 필요한 질문은 지금 묻지 말고 복귀 시 일괄 보고할 수 있게 보류하세요.',
      '- 치명·고위험 작업(삭제·결제·배포·비밀값 등)은 기존 규칙대로 사용자 승인 없이 진행하지 마세요.',
    ].join('\n');
    expect(buildAwayNotice(on)).toBe(originalStart);
    expect(buildAwayNotice({ ...on, expiresAt: new Date(2026, 11, 18, 13, 30).toISOString() }))
      .toBe(originalStart.replace('직접 끌 때까지 유지', '종료 예정 13:30'));
    expect(buildAwayNotice(off)).toBe(
      '[자리비움 모드 OFF] 사용자가 복귀했습니다.\n- 자리비움 중 완료한 작업 내역과 보류 중인 질문을 한 번에 모아 브리핑해 주세요.',
    );
  });

  it('hasPending()과 flush() 반환값으로 대기 중인 자리비움 지시문을 예약 메시지보다 최우선 발송할 수 있다', async () => {
    const { notice, send, setTarget } = setup(busy);
    expect(notice.hasPending()).toBe(false);
    await notice.changed(off, on);
    expect(notice.hasPending()).toBe(true);
    expect(await notice.flush()).toBe(false);
    expect(notice.hasPending()).toBe(true);

    setTarget(idle);
    expect(await notice.flush()).toBe(true);
    expect(notice.hasPending()).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith('head', buildAwayNotice(on));
    expect(await notice.flush()).toBe(false);
  });
});
