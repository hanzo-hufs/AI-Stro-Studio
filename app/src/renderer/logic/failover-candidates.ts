/**
 * TASK-202(DEC-273 · DEC-299): ManualFailoverModal 후보 AI 카드 표시용 순수 함수 + 승인 센터 busyCount 계산.
 * - AI별 5시간·주간·월간 잔여 한도를 게이지 바와 % 숫자로 보여 준다. 데이터가 없는 창은 `미확인`(null)으로 두고 만들어 내지 않는다.
 * - DeepSeek은 종량제라 잔액 한 줄(`deepseekLine`)로 표시한다.
 * - 불가 사유(설정에서 꺼짐·미설치·로그인/키 없음·한도 소진)를 배지 문구로 돌려준다.
 * DOM·IPC에 의존하지 않는다.
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import type { ContextMenuAction } from '../components/common/ContextMenu';
import { isWorking } from './office';
import { deepseekLine, quotaWindows, type QuotaSnapshots } from './quota';
import { windowRemainingPct } from './quota-popover';
import { cliToAi, planIdOf } from './wizard';

export const FAILOVER_CANDIDATE_CLIS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok'];

export type FailoverQuotaWindowKey = '5h' | 'weekly' | 'monthly';

export interface FailoverQuotaBar {
  readonly key: FailoverQuotaWindowKey;
  readonly label: string;
  /** 남은 한도(%). null이면 자료 없음 → `미확인`. */
  readonly pct: number | null;
}

export interface FailoverCandidateView {
  readonly cli: CliId;
  /** 후보로 고를 수 있는가(요금제 켜짐·설치·로그인·비방전). */
  readonly available: boolean;
  /** 고를 수 없을 때의 사유 배지(가능하면 null). */
  readonly unavailableReason: string | null;
  /** 5시간·주간·월간 3창(자료 없는 창은 pct null). DeepSeek은 빈 배열. */
  readonly bars: readonly FailoverQuotaBar[];
  /** DeepSeek 전용 잔액 한 줄. 다른 AI는 null. */
  readonly balanceLine: string | null;
}

const WINDOW_LABELS: Readonly<Record<FailoverQuotaWindowKey, string>> = { '5h': '5시간', weekly: '주간', monthly: '월간' };
const WINDOW_KEYS: readonly FailoverQuotaWindowKey[] = ['5h', 'weekly', 'monthly'];

/** 후보 AI의 불가 사유(없으면 null). ManualFailoverModal의 기존 판정 규칙과 같다. */
export function candidateUnavailableReason(cli: CliId, plans: PersonalPlansConfig, quota: QuotaSnapshots | null): string | null {
  const q = quota?.[cli];
  if (planIdOf(cliToAi(cli), plans) === 'disabled') return '설정에서 꺼짐';
  if (q?.installed === false) return '미설치';
  if (q?.loggedIn === false) return cli === 'deepseek' ? 'API 키 없음' : '로그인 필요';
  if (q?.condition === 'exhausted') return '한도 소진';
  return null;
}

/** 한 후보의 한도 표시 정보(게이지 바 + %/미확인, DeepSeek은 잔액 한 줄). */
export function failoverCandidateView(cli: CliId, plans: PersonalPlansConfig, quota: QuotaSnapshots | null): FailoverCandidateView {
  const q = quota?.[cli];
  const reason = candidateUnavailableReason(cli, plans, quota);
  if (cli === 'deepseek') {
    return {
      cli,
      available: reason === null,
      unavailableReason: reason,
      bars: [],
      balanceLine: q === undefined ? '종량제 · 감지 전' : deepseekLine(q),
    };
  }
  const windows = quotaWindows(q);
  const byKey = new Map(windows.map((w) => [w.windowLabel, w] as const));
  const bars: FailoverQuotaBar[] = WINDOW_KEYS.map((key) => {
    const win = byKey.get(key);
    const pct = win === undefined ? null : windowRemainingPct(win);
    return { key, label: WINDOW_LABELS[key], pct: pct === null ? null : Math.round(pct) };
  });
  return { cli, available: reason === null, unavailableReason: reason, bars, balanceLine: null };
}

/** 원래 AI를 뺀 나머지 6-AI 후보 카드 목록(고정 순서). */
export function failoverCandidateViews(originalCli: CliId, plans: PersonalPlansConfig, quota: QuotaSnapshots | null): readonly FailoverCandidateView[] {
  return FAILOVER_CANDIDATE_CLIS.filter((cli) => cli !== originalCli).map((cli) => failoverCandidateView(cli, plans, quota));
}

/**
 * TASK-202(DEC-299): 작업 중 세션 수(`isWorking`: BUSY·AWAITING_USER_TUI). 상태가 확인되지 않은 세션(undefined)은 세지 않는다.
 * Studio와 ApprovalCenterView가 같은 규칙을 쓰도록 한 곳에 둔다.
 */
export function countBusySessions(
  sessions: readonly { readonly key: string }[],
  states: Readonly<Record<string, SessionState | undefined>>,
): number {
  let count = 0;
  for (const session of sessions) {
    const state = states[session.key];
    if (state !== undefined && isWorking(state)) count += 1;
  }
  return count;
}

export function manualFailoverActions(key: string, acting: boolean, retiring: boolean, open?: (key: string) => void, restore?: (key: string) => void): ContextMenuAction[] {
  if (!open || retiring) return [];
  return [
    { id: 'manual-failover', label: '권한대행 전환…', onSelect: () => open(key) },
    ...(acting && restore ? [{ id: 'return-original', label: '원래 AI로 복귀', onSelect: () => restore(key) }] : []),
  ];
}
