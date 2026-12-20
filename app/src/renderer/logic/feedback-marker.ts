import { sanitizeDisplayText } from './readable';

export interface FeedbackMarker {
  readonly title: string;
  readonly summary: string | null;
}

export interface ParsedFeedbackMarker {
  readonly feedback: FeedbackMarker;
  readonly markdown: string;
}

export interface FeedbackItemInput {
  readonly number: number;
  readonly text: string;
  readonly imageCount: number;
}

export const FEEDBACK_MAX_ITEMS = 10;
export const FEEDBACK_MAX_IMAGES = 5;
export const FEEDBACK_TEXT_MAX = 4000;

function cleanString(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return sanitizeDisplayText(value, limit).trim();
}

function parseBlock(text: string): FeedbackMarker | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== 'string' || record.title.trim().length === 0 || record.title.trim().length > 160) return null;
  if (record.summary !== undefined && (typeof record.summary !== 'string' || record.summary.trim().length > 500)) return null;
  const title = cleanString(record.title, 160);
  if (!title) return null;
  let summary: string | null = null;
  if (record.summary !== undefined) {
    summary = cleanString(record.summary, 500);
    if (summary === null) return null;
  }
  return { title, summary };
}

export function parseFeedbackMarker(markdown: string): ParsedFeedbackMarker | null {
  const lines = markdown.split('\n');
  let fenced = false;
  let firstValidIndex = -1;
  let firstValid: FeedbackMarker | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const start = line.indexOf('<!-- FEEDBACK:');
    if (start < 0) continue;
    const end = line.indexOf('-->', start);
    if (end < 0 || line.slice(0, start).trim() !== '' || line.slice(end + 3).trim() !== '') continue;
    const parsed = parseBlock(line.slice(start + '<!-- FEEDBACK:'.length, end).trim());
    if (!parsed) continue;
    if (firstValidIndex < 0) {
      firstValidIndex = i;
      firstValid = parsed;
    } else {
      lines[i] = '';
    }
  }
  if (firstValidIndex < 0 || !firstValid) return null;
  lines[firstValidIndex] = '';
  return { feedback: firstValid, markdown: lines.join('\n').trim() };
}

export function feedbackMarkerMarkdown(markdown: string): string {
  return parseFeedbackMarker(markdown)?.markdown ?? markdown;
}

export interface FeedbackHistoryItem {
  readonly kind: string;
  readonly markdown?: string;
  readonly text?: string;
}

export function isFeedbackAlreadySent(
  items: readonly FeedbackHistoryItem[],
  cardIndex: number,
  title: string,
): boolean {
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= items.length) return false;
  const card = items[cardIndex];
  if (!card || card.kind !== 'assistant') return false;
  if (parseFeedbackMarker(card.markdown ?? '')?.feedback.title !== title) return false;
  for (let i = cardIndex + 1; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    if (item.kind === 'assistant') {
      const next = parseFeedbackMarker(item.markdown ?? '');
      if (next?.feedback.title === title) return false;
    }
    if (item.kind === 'user') {
      const firstLine = (item.text ?? '').split('\n')[0]?.trim();
      if (firstLine === `[초안 피드백: ${sanitizeDisplayText(title, 160).trim()}]`) return true;
    }
  }
  return false;
}

export function composeFeedbackText(title: string, items: readonly FeedbackItemInput[]): string {
  const safeTitle = sanitizeDisplayText(title, 160).trim();
  if (!safeTitle) return '';
  const lines = [`[초안 피드백: ${safeTitle}]`];
  let imageIndex = 1;
  for (const item of items) {
    if (item.number < 1 || item.number > FEEDBACK_MAX_ITEMS) continue;
    const text = sanitizeDisplayText(item.text, FEEDBACK_TEXT_MAX).trim();
    const imageCount = Math.max(0, Math.min(FEEDBACK_MAX_IMAGES, Math.floor(item.imageCount)));
    if (!text && imageCount === 0) continue;
    const imageLabel = imageCount > 0
      ? ` (이미지 ${Array.from({ length: imageCount }, () => imageIndex++).join(', ')})`
      : '';
    lines.push(text ? `사항 ${item.number}${imageLabel}: ${text}` : `사항 ${item.number}${imageLabel}`);
  }
  return lines.length === 1 ? '' : lines.join('\n');
}
