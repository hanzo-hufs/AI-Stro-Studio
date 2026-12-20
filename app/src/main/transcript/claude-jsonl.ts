import type { ReadableTurnEvent } from '../../../contracts/cli-adapter';
import { clip, isRecord, oneLine, safeJson, str, summarizeToolInput, summarizeToolOutput } from './text-utils';
import { eventsOrIgnored, IGNORED, MALFORMED, type ParseOutcome } from './types';

/**
 * claude L1 파서: ~/.claude/projects/<인코딩된 cwd>/<sessionId>.jsonl 한 줄 → ReadableTurnEvent[].
 * 매핑 근거: app/spikes/transcript/SCHEMA_NOTES.md §2·§5.
 * 화면에 쓰는 유형은 user·assistant·system뿐이며 나머지(attachment, api-request 등)와 모르는 유형은 ignored.
 */

const THINKING_MAX_CHARS = 4000;
const SYNTHETIC_MODEL = '<synthetic>';

export function parseClaudeRecord(line: string): ParseOutcome {
  const trimmed = line.trim();
  if (trimmed === '') return IGNORED;
  const record = safeJson(trimmed);
  if (!isRecord(record)) return MALFORMED;
  const type = str(record['type']);
  if (type === undefined) return MALFORMED;
  const at = str(record['timestamp']) ?? '';
  switch (type) {
    case 'user':
      return parseUser(record, at);
    case 'assistant':
      return parseAssistant(record, at);
    case 'system':
      return parseSystem(record, at);
    default:
      return IGNORED;
  }
}

function parseUser(record: Record<string, unknown>, at: string): ParseOutcome {
  if (record['isMeta'] === true) return IGNORED;
  const message = record['message'];
  if (!isRecord(message)) return MALFORMED;
  const content = message['content'];
  if (typeof content === 'string') {
    return content.trim() === '' ? IGNORED : eventsOrIgnored([{ type: 'user', text: content, at }]);
  }
  if (!Array.isArray(content)) return MALFORMED;

  const texts: string[] = [];
  const results: ReadableTurnEvent[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    const itemType = str(item['type']);
    if (itemType === 'text') {
      const text = str(item['text']);
      if (text !== undefined && text.trim() !== '') texts.push(text);
    } else if (itemType === 'tool_result') {
      results.push({
        type: 'toolResult',
        callId: str(item['tool_use_id']) ?? '',
        isError: item['is_error'] === true,
        summary: summarizeToolOutput(item['content']),
        at,
      });
    }
  }
  const events: ReadableTurnEvent[] = texts.length > 0 ? [{ type: 'user', text: texts.join('\n'), at }, ...results] : results;
  return eventsOrIgnored(events);
}

function parseAssistant(record: Record<string, unknown>, at: string): ParseOutcome {
  const message = record['message'];
  if (!isRecord(message)) return MALFORMED;
  const content = message['content'];
  if (!Array.isArray(content)) return MALFORMED;

  const events: ReadableTurnEvent[] = [];
  const model = str(message['model']);
  if (model !== undefined && model !== '' && model !== SYNTHETIC_MODEL) {
    events.push({ type: 'modelObserved', model, effort: null, at });
  }
  for (const item of content) {
    if (!isRecord(item)) continue;
    const itemType = str(item['type']);
    if (itemType === 'text') {
      const text = str(item['text']);
      if (text !== undefined && text.trim() !== '') events.push({ type: 'assistant', markdown: text, at });
    } else if (itemType === 'thinking') {
      const thinking = str(item['thinking']);
      if (thinking !== undefined && thinking.trim() !== '') events.push({ type: 'thinking', summary: clip(thinking, THINKING_MAX_CHARS), at });
    } else if (itemType === 'tool_use') {
      events.push({
        type: 'tool',
        callId: str(item['id']) ?? '',
        name: str(item['name']) ?? '',
        summary: summarizeToolInput(item['input']),
        at,
      });
    }
  }
  const stopReason = str(message['stop_reason']);
  if (stopReason !== undefined && stopReason !== '') events.push({ type: 'turnBoundary', phase: 'end', at });
  return eventsOrIgnored(events);
}

function parseSystem(record: Record<string, unknown>, at: string): ParseOutcome {
  const rawLevel = str(record['level']);
  const level = rawLevel === 'warning' || rawLevel === 'error' ? rawLevel : 'info';
  const text = str(record['content']) ?? str(record['subtype']) ?? '';
  if (text.trim() === '') return IGNORED;
  return eventsOrIgnored([{ type: 'system', level, text: oneLine(text, 2000), at }]);
}
