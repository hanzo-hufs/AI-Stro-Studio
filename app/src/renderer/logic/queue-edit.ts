import type { QueuedMessage } from '../data/useStudio';
import { consumeHoldBypass, registerHoldBypass } from './user-choice';

export function normalizeQueuedEditText(text: string): string {
  return text.trim();
}

export function validateQueuedEditText(text: string, attachments: readonly unknown[]): string | null {
  const normalized = normalizeQueuedEditText(text);
  if (normalized !== '' || attachments.length > 0) return normalized;
  return null;
}

export function editQueuedMessageText(
  queue: readonly QueuedMessage[],
  id: string,
  newText: string,
): readonly QueuedMessage[] {
  const index = queue.findIndex((item) => item.id === id);
  if (index < 0) return [...queue];
  const message = queue[index];
  if (!message) return [...queue];
  const normalized = validateQueuedEditText(newText, message.attachments);
  if (normalized === null) return [...queue];
  const next = [...queue];
  next[index] = { ...message, text: normalized };
  return next;
}

export function migrateQueuedHoldBypass(oldText: string, newText: string): void {
  const oldValue = oldText.trim();
  const newValue = newText.trim();
  if (oldValue === '' || !consumeHoldBypass(oldValue)) return;
  if (newValue !== '') registerHoldBypass(newValue);
}

export function pruneEditingQueued(
  editingId: string | null,
  queue: readonly { readonly id: string }[],
): string | null {
  if (editingId === null) return null;
  return queue.some((item) => item.id === editingId) ? editingId : null;
}
