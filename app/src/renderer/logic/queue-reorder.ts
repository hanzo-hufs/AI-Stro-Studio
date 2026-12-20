import type { QueuedMessage } from '../data/useStudio';

export type QueuedMoveDirection = 'up' | 'down';

export function moveQueuedMessage(
  queue: readonly QueuedMessage[],
  fromIndex: number,
  toIndex: number,
): readonly QueuedMessage[] {
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return [...queue];
  if (fromIndex < 0 || fromIndex >= queue.length) return [...queue];
  if (toIndex < 0 || toIndex >= queue.length) return [...queue];
  if (fromIndex === toIndex) return [...queue];

  const next = [...queue];
  const item = next[fromIndex];
  if (!item) return [...queue];
  next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next;
}

export function moveQueuedMessageByDirection(
  queue: readonly QueuedMessage[],
  index: number,
  direction: QueuedMoveDirection,
): readonly QueuedMessage[] {
  const toIndex = direction === 'up' ? index - 1 : index + 1;
  return moveQueuedMessage(queue, index, toIndex);
}
