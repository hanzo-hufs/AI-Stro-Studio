import type { ReadableTurnEvent } from '../../../contracts/cli-adapter';
import { isRecord, oneLine, safeJson, str, summarizeToolInput, summarizeToolOutput } from './text-utils';
import { eventsOrIgnored, IGNORED, MALFORMED, type ParseOutcome } from './types';

/**
 * codex L1 파서: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl 한 줄({timestamp, type, payload}) → ReadableTurnEvent[].
 * 매핑 근거: app/spikes/transcript/SCHEMA_NOTES.md §3·§5.
 * reasoning은 요약(summary)만 쓰고 encrypted_content는 읽지 않는다.
 */

export function parseCodexRecord(line: string): ParseOutcome {
  const trimmed = line.trim();
  if (trimmed === '') return IGNORED;
  const record = safeJson(trimmed);
  if (!isRecord(record)) return MALFORMED;
  const type = str(record['type']);
  const payload = record['payload'];
  if (type === undefined || !isRecord(payload)) return MALFORMED;
  const at = str(record['timestamp']) ?? '';
  const payloadType = str(payload['type']);

  switch (type) {
    case 'response_item':
      return parseResponseItem(payloadType, payload, at);
    case 'event_msg':
      if (payloadType === 'task_started') return eventsOrIgnored([{ type: 'turnBoundary', phase: 'start', at }]);
      if (payloadType === 'task_complete') return eventsOrIgnored([{ type: 'turnBoundary', phase: 'end', at }]);
      return IGNORED;
    case 'turn_context': {
      const model = str(payload['model']);
      if (model === undefined || model === '') return IGNORED;
      return eventsOrIgnored([{ type: 'modelObserved', model, effort: str(payload['effort']) ?? null, at }]);
    }
    default:
      return IGNORED;
  }
}

function contentTexts(content: unknown, itemType: string): string[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((item): item is Record<string, unknown> => isRecord(item) && item['type'] === itemType)
    .map((item) => str(item['text']) ?? '')
    .filter((t) => t.trim() !== '');
}

const ATTACHMENT_TYPE = /^(?:input|output)_(image|file|audio)$/;
const ATTACHMENT_LABEL: Readonly<Record<string, string>> = { image: '이미지', file: '파일', audio: '오디오' };

/** 비텍스트 첨부(이미지·파일·오디오)는 본문 데이터 없이 종류별 개수만 요약한다(TASK-017 §4-3). */
function attachmentSummary(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const counts = new Map<string, number>();
  for (const item of content) {
    const kind = isRecord(item) ? ATTACHMENT_TYPE.exec(str(item['type']) ?? '')?.[1] : undefined;
    if (kind !== undefined) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, n]) => `[${ATTACHMENT_LABEL[kind]} 첨부 ${n}개]`);
}

function messageBody(content: unknown, textType: string): string | null {
  const parts = [...contentTexts(content, textType), ...attachmentSummary(content)];
  return parts.length > 0 ? parts.join('\n') : null;
}

const EXIT_CODE_LINE = /^Exit code:\s*(-?\d+)\s*$/m;

function failedRecord(value: Record<string, unknown>): boolean {
  const metadata = value['metadata'];
  const exitCode = isRecord(metadata) ? metadata['exit_code'] : value['exit_code'];
  if (typeof exitCode === 'number' && exitCode !== 0) return true;
  if (value['success'] === false) return true;
  const status = str(value['status'])?.toLowerCase();
  if (status === 'failed' || status === 'error') return true;
  const error = value['error'];
  return error !== undefined && error !== null && error !== false && error !== '';
}

/**
 * 도구 결과 판정: 출력(문자열 JSON · 객체)이나 페이로드의 exit_code≠0 · success:false · status failed · error,
 * 또는 첫 줄이 "Exit code: N"(N≠0)인 텍스트 출력이면 실패로 본다(TASK-017 §4-3).
 */
function toolResult(payload: Record<string, unknown>, at: string): ReadableTurnEvent {
  const raw = payload['output'];
  const parsed = typeof raw === 'string' && /^\s*[{[]/.test(raw) ? safeJson(raw) : raw;
  const output = parsed === undefined ? raw : parsed;
  let isError = failedRecord(payload) || (isRecord(output) && failedRecord(output));
  if (!isError && typeof output === 'string') {
    const head = EXIT_CODE_LINE.exec(output.split('\n', 1)[0] ?? '');
    isError = head !== null && Number(head[1]) !== 0;
  }
  return { type: 'toolResult', callId: str(payload['call_id']) ?? '', isError, summary: summarizeToolOutput(output), at };
}

function parseResponseItem(payloadType: string | undefined, payload: Record<string, unknown>, at: string): ParseOutcome {
  switch (payloadType) {
    case 'message': {
      const role = str(payload['role']);
      if (role === 'user') {
        const text = messageBody(payload['content'], 'input_text');
        return text !== null ? eventsOrIgnored([{ type: 'user', text, at }]) : IGNORED;
      }
      if (role === 'assistant') {
        const markdown = messageBody(payload['content'], 'output_text');
        return markdown !== null ? eventsOrIgnored([{ type: 'assistant', markdown, at }]) : IGNORED;
      }
      return IGNORED;
    }
    case 'reasoning': {
      const texts = contentTexts(payload['summary'], 'summary_text');
      return texts.length > 0 ? eventsOrIgnored([{ type: 'thinking', summary: texts.join('\n'), at }]) : IGNORED;
    }
    case 'function_call': {
      const args = str(payload['arguments']);
      const parsed = args === undefined ? undefined : safeJson(args);
      const event: ReadableTurnEvent = {
        type: 'tool',
        callId: str(payload['call_id']) ?? '',
        name: str(payload['name']) ?? '',
        summary: args === undefined ? '' : summarizeToolInput(parsed ?? args),
        at,
      };
      return eventsOrIgnored([event]);
    }
    case 'custom_tool_call':
      return eventsOrIgnored([
        {
          type: 'tool',
          callId: str(payload['call_id']) ?? '',
          name: str(payload['name']) ?? '',
          summary: oneLine(str(payload['input']) ?? ''),
          at,
        },
      ]);
    case 'function_call_output':
    case 'custom_tool_call_output':
      return eventsOrIgnored([toolResult(payload, at)]);
    default:
      return IGNORED;
  }
}
