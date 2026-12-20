/**
 * TASK-082: 배정 대기열(dispatch-queue)에 올라가 순서를 기다리는 지시서를 세션 대화의 알림에서 읽어 낸다.
 * 메인(`app/src/main/ipc/dispatch-queue.ts`)이 추가·실패·제거 때 세션 대화에 남기는 알림 문구가 신호이므로
 * 아래 패턴은 그 문구와 짝이다(문구가 바뀌면 `tests/unit/renderer/queued-tasks.test.ts`가 실패해 알려 준다).
 * 숨김만 담당한다: 목록에서 빼 줄 뿐 새로 만들거나 되살리지 않는다. 알림 이력이 절삭돼 안 보이면 카드는 그대로 보인다.
 */

import type { ChatViewItem } from './chat-stream';
import { taskStartIds } from './task-lifecycle';

const TASK_ID = String.raw`(TASK-\d{3}(?:-(?:R|H)\d+)?)`;

/** `📥 TASK-XXX 배정 대기열 N번째로 추가됨 (…)` */
export const QUEUE_ADDED_PATTERN = new RegExp(`^📥 ${TASK_ID} 배정 대기열 \\d+번째로 추가됨`);
/** `⚠ TASK-XXX 배정 대기열 처리 실패 — …` */
export const QUEUE_FAILED_PATTERN = new RegExp(`^⚠ ${TASK_ID} 배정 대기열 처리 실패`);
/** `⚠ TASK-XXX 배정 대기열에서 제거됨 — …` */
export const QUEUE_REMOVED_PATTERN = new RegExp(`^⚠ ${TASK_ID} 배정 대기열에서 제거됨`);

interface Timed {
  readonly at: number;
  readonly order: number;
  readonly item: ChatViewItem;
}

/**
 * 여러 세션의 대화 항목을 합쳐 "지금 대기열에서 기다리는 지시서 ID 집합"을 구한다.
 * 같은 ID는 시간순으로 마지막 신호가 우선: 추가됨 → 대기 중, 실패·제거됨 → 대기 아님.
 * 대기열에서 나와 시작된 지시서(`TASK-XXX 진행해` 사용자·체인 메시지가 추가 알림 뒤에 나타남)도 대기 아님으로 본다
 * (같은 ID가 나중에 다시 발행돼 카드가 필요한데 옛 "추가됨" 알림 때문에 가려지는 일을 막는다).
 */
export function queuedTaskIds(items: readonly ChatViewItem[]): ReadonlySet<string> {
  const timeline: Timed[] = items
    .filter((item) => item.kind === 'notice' || item.kind === 'user')
    .map((item, order) => ({ at: Number.isNaN(Date.parse(item.at)) ? 0 : Date.parse(item.at), order, item }))
    .sort((a, b) => a.at - b.at || a.order - b.order);
  const queued = new Set<string>();
  for (const { item } of timeline) {
    if (item.kind === 'notice') {
      const addedId = QUEUE_ADDED_PATTERN.exec(item.text)?.[1];
      if (addedId !== undefined) {
        queued.add(addedId);
        continue;
      }
      const gone = QUEUE_FAILED_PATTERN.exec(item.text)?.[1] ?? QUEUE_REMOVED_PATTERN.exec(item.text)?.[1];
      if (gone !== undefined) queued.delete(gone);
    } else if (item.kind === 'user' && (item.origin === 'user' || item.origin === 'chain')) {
      for (const id of taskStartIds(item.text)) queued.delete(id);
    }
  }
  return queued;
}

/** 배정 컨펌 카드 목록에서 대기열에 있는 지시서를 뺀다. 뺄 것이 없으면 같은 배열을 그대로 돌려준다. */
export function hideQueuedTasks<T extends { readonly taskId: string }>(issued: readonly T[], items: readonly ChatViewItem[]): readonly T[] {
  if (issued.length === 0) return issued;
  const queued = queuedTaskIds(items);
  if (queued.size === 0) return issued;
  const visible = issued.filter((task) => !queued.has(task.taskId));
  return visible.length === issued.length ? issued : visible;
}
