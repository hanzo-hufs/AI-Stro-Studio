import type { AwayModeSettings } from '../../../contracts/ipc-channels';
import type { ActiveHeadTarget } from './review-queue';

export function buildAwayNotice(settings: AwayModeSettings): string {
  if (!settings.active) return [
    '[자리비움 모드 OFF] 사용자가 복귀했습니다.',
    '- 자리비움 중 완료한 작업 내역과 보류 중인 질문을 한 번에 모아 브리핑해 주세요.',
  ].join('\n');

  const end = new Date(settings.expiresAt ?? '');
  const status = Number.isNaN(end.getTime()) ? '직접 끌 때까지 유지'
    : `종료 예정 ${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  return [
    '[자리비움 모드 ON] 사용자가 자리를 비웠습니다.',
    `- 유지 기간: ${status}`,
    '- 자리비움 중에는 치명적이지 않은 작업을 자율적으로 판단해 진행하세요.',
    '- 사용자 판단이 필요한 질문은 지금 묻지 말고 복귀 시 일괄 보고할 수 있게 보류하세요.',
    '- 치명·고위험 작업(삭제·결제·배포·비밀값 등)은 기존 규칙대로 사용자 승인 없이 진행하지 마세요.',
  ].join('\n');
}

interface AwayNoticeDeps {
  readonly activeHead: () => ActiveHeadTarget | null;
  readonly isStopped: () => boolean;
  readonly send: (sessionId: string, text: string) => Promise<{ readonly accepted: boolean; readonly reason?: string }>;
  readonly onError: (error: unknown) => void;
}

export function createAwayNotice(deps: AwayNoticeDeps) {
  let pending: { settings: AwayModeSettings } | null = null;
  let sending = false;
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function flush(): Promise<boolean> {
    if (disposed || pending === null || deps.isStopped()) return false;
    if (sending) return true;
    const head = deps.activeHead();
    if (head?.sessionId == null || head.state !== 'IDLE_PROMPT') return false;
    const notice = pending;
    sending = true;
    let delivered = false;
    try {
      const result = await deps.send(head.sessionId, buildAwayNotice(notice.settings));
      if (pending === notice && result.accepted) {
        pending = null;
        delivered = true;
      }
      // 유휴 신호가 드라이버의 sendTurn 정리보다 먼저 올 수 있다.
      if (pending === notice && !result.accepted && result.reason === 'busy' && retry === undefined) {
        retry = setTimeout(() => {
          retry = undefined;
          void flush();
        }, 40);
        retry.unref();
      }
    } catch (error) {
      deps.onError(error);
    } finally {
      sending = false;
    }
    if (pending !== null && pending !== notice) {
      const followUp = await flush();
      return delivered || followUp;
    }
    return delivered;
  }

  return {
    changed(previous: AwayModeSettings | undefined, next: AwayModeSettings): Promise<void> {
      if ((previous?.active === true) === (next.active === true)) {
        if (pending?.settings.active === next.active) pending.settings = next;
        return Promise.resolve();
      }
      pending = { settings: next };
      return flush().then(() => undefined);
    },
    hasPending(): boolean {
      return !disposed && (pending !== null || sending);
    },
    flush,
    dispose(): void {
      disposed = true;
      pending = null;
      if (retry !== undefined) clearTimeout(retry);
    },
  };
}
