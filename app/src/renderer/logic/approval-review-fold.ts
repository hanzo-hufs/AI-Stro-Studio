import { sanitizeDisplayText } from './readable';
import type { ApprovalViewItem, ChatRenderEntry, ChatViewItem } from './chat-stream';

export interface ApprovalReviewFoldEntry {
  readonly kind: 'approval-review-fold';
  readonly id: string;
  readonly count: number;
  readonly items: readonly Extract<ChatViewItem, { kind: 'user' | 'assistant' }>[];
}

export type ApprovalReviewRenderEntry = ChatRenderEntry | ApprovalReviewFoldEntry;

function isReviewUser(entry: ChatRenderEntry | undefined): entry is Extract<ChatRenderEntry, { kind: 'item' }> & {
  readonly item: Extract<ChatViewItem, { kind: 'user' }>;
} {
  return entry?.kind === 'item' && entry.item.kind === 'user' && entry.item.origin === 'approval-review';
}

/** 검토 요청·같은 턴 응답을 접고, 연속된 검토 턴만 하나의 항목으로 묶는다. */
export function groupApprovalReviewItems(entries: readonly ChatRenderEntry[]): readonly ApprovalReviewRenderEntry[] {
  const assistantsByTurn = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    if (entry.kind === 'item' && entry.item.kind === 'assistant') {
      const indices = assistantsByTurn.get(entry.item.turnId) ?? [];
      indices.push(index);
      assistantsByTurn.set(entry.item.turnId, indices);
    }
  });

  const out: ApprovalReviewRenderEntry[] = [];
  const hiddenAssistantIds = new Set<string>();
  let index = 0;
  while (index < entries.length) {
    const entry = entries[index];
    if (!isReviewUser(entry)) {
      if (!entry) break;
      if (entry.kind !== 'item' || entry.item.kind !== 'assistant' || !hiddenAssistantIds.has(entry.item.id)) out.push(entry);
      index += 1;
      continue;
    }

    const startEntry = entry;
    const messages: Extract<ChatViewItem, { kind: 'user' | 'assistant' }>[] = [];
    let count = 0;
    while (true) {
      const current = entries[index];
      if (!isReviewUser(current)) break;
      const user = current.item;
      messages.push(user);
      count += 1;

      const assistantIndices = (assistantsByTurn.get(user.turnId) ?? []).filter((candidate) => candidate > index);
      const nextUserIndex = entries.findIndex((candidate, candidateIndex) => candidateIndex > index
        && candidate.kind === 'item' && candidate.item.kind === 'user');
      const matchingAssistants = assistantIndices.filter((candidate) => nextUserIndex < 0 || candidate < nextUserIndex);
      for (const candidate of matchingAssistants) {
        const assistantEntry = entries[candidate];
        if (assistantEntry?.kind !== 'item' || assistantEntry.item.kind !== 'assistant') continue;
        messages.push(assistantEntry.item);
        hiddenAssistantIds.add(assistantEntry.item.id);
      }

      const lastAssistantIndex = matchingAssistants[matchingAssistants.length - 1];
      const next = lastAssistantIndex === index + 1 ? lastAssistantIndex + 1 : index + 1;
      if (!isReviewUser(entries[next])) {
        index = next;
        break;
      }
      index = next;
    }

    out.push({ kind: 'approval-review-fold', id: `approval-review:${startEntry.item.id}`, count, items: messages });
  }
  return out;
}

export function headApprovalResultLine(approval: Pick<ApprovalViewItem, 'decidedBy' | 'outcome' | 'title'>): string | null {
  if (approval.decidedBy !== 'head-delegate') return null;

  let outcome: string;
  if (approval.outcome === 'allow-once' || approval.outcome === 'allow-session') outcome = '허용';
  else if (approval.outcome === 'deny') outcome = '거부';
  else return null;

  const title = approval.title.trim() ? sanitizeDisplayText(approval.title, 120).trim() : '';
  return `Head 승인${title ? ` · ${title}` : ''} · ${outcome}`;
}
