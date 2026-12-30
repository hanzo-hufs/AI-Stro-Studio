import { z } from 'zod';
import {
  CHAT_LIMITS, CHAT_STORE_SCHEMA_VERSION, PROTOCOL_ENGINE_BY_CLI, PROVIDER_SESSION_ID_PATTERN,
} from '../../../contracts/protocol-engine';

const id = z.string().min(1);
const at = z.iso.datetime({ offset: true });
const nullableText = z.string().nullable();
const tokenCount = z.number().int().nonnegative().nullable();
const capped = (limit: number) => z.string().transform((text) => text.slice(0, limit));

/** TASK-380 (`SEC-210`): 단일 텍스트 항목 상한(2 MiB). 초과 시 드롭 대신 안전 절단한다. */
export const MAX_TEXT_FIELD_BYTES = 2 * 1024 * 1024;
export const TRUNCATION_SUFFIX = '\n… [길이 상한으로 일부 생략됨]';
const TRUNCATION_SUFFIX_BYTES = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');

export function capTextBytes(text: string, maxBytes: number = MAX_TEXT_FIELD_BYTES): string {
  // ASCII 기준 최악(UTF-8 3바이트/코드유닛)으로도 상한 이내면 즉시 반환한다.
  if (text.length * 3 <= maxBytes) return text;
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const budget = Math.max(0, maxBytes - TRUNCATION_SUFFIX_BYTES);
  let candidate = text.length > budget ? text.slice(0, budget) : text;
  if (candidate.length > 0) {
    const last = candidate.charCodeAt(candidate.length - 1);
    if (candidate.length < text.length && last >= 0xd800 && last <= 0xdbff) {
      candidate = candidate.slice(0, -1);
    }
  }
  const buf = Buffer.from(candidate, 'utf8');
  if (buf.byteLength <= budget) return candidate + TRUNCATION_SUFFIX;
  let end = budget;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8') + TRUNCATION_SUFFIX;
}

const cappedBytes = (limit: number) => z.string().transform((text) => capTextBytes(text, limit));

/** TASK-135: 사용자 메시지에 원본 경로로 붙인 파일·폴더 메타(경로와 파일 정보만, 내용 없음). 기록에 없으면 생략되어 기존 기록과 호환된다. */
const pathAttachmentSchema = z.object({
  kind: z.enum(['file', 'folder']), path: z.string().max(4_096), name: z.string().max(4_096), ext: z.string().max(64).optional(), sizeBytes: z.number().int().nonnegative().optional(),
  mime: z.string().max(200).optional(), secretWarning: z.string().max(1_000).optional(), missing: z.boolean().optional(),
});

export const indexSchema = z.object({
  schemaVersion: z.literal(CHAT_STORE_SCHEMA_VERSION),
  sessions: z.array(z.unknown()),
});

export const sessionSchema = z.object({
  projectId: id, roleKey: id,
  // TASK-139: 딥시크(5번째 AI)는 엔진 `claude-stream-json`을 그대로 쓴다(아래 refine이 `PROTOCOL_ENGINE_BY_CLI`와 맞는지 본다).
  // TASK-156: Grok(6번째 AI)는 엔진 `grok-acp`.
  cli: z.enum(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']),
  engine: z.enum(['claude-stream-json', 'codex-app-server', 'agy-acp', 'copilot-acp', 'grok-acp']),
  providerSessionId: z.string().regex(PROVIDER_SESSION_ID_PATTERN).nullable(),
  model: nullableText, effort: nullableText, kickoffSent: z.boolean(),
  historyFile: z.string().regex(/^h-[0-9a-f]{16}\.jsonl$/),
  itemCount: z.number().int().nonnegative(),
  createdAt: at, updatedAt: at,
}).refine((session) => PROTOCOL_ENGINE_BY_CLI[session.cli] === session.engine);

const base = { id, at };
const turn = { ...base, turnId: id };
export const itemSchema = z.discriminatedUnion('kind', [
  z.object({ ...turn, kind: z.literal('user'), text: cappedBytes(MAX_TEXT_FIELD_BYTES), origin: z.enum(['user', 'kickoff', 'chain', 'handover', 'approval-review']), pathAttachments: z.array(pathAttachmentSchema).max(100).optional() }),
  z.object({ ...turn, kind: z.literal('assistant'), markdown: cappedBytes(MAX_TEXT_FIELD_BYTES) }),
  z.object({ ...turn, kind: z.literal('thinking'), text: cappedBytes(MAX_TEXT_FIELD_BYTES), summarized: z.boolean() }),
  z.object({
    ...turn, kind: z.literal('tool'), name: z.string(), title: z.string(),
    toolKind: z.enum(['read', 'edit', 'execute', 'search', 'fetch', 'mcp', 'subagent', 'image', 'plan', 'other']),
    input: capped(CHAT_LIMITS.toolInputChars), output: capped(CHAT_LIMITS.toolOutputChars),
    status: z.enum(['completed', 'failed', 'declined', 'interrupted']), exitCode: z.number().int().nullable(),
    changes: z.array(z.object({
      path: z.string(), kind: z.enum(['add', 'delete', 'update']), diff: capped(CHAT_LIMITS.diffChars).nullable(),
    })),
  }),
  z.object({ ...turn, kind: z.literal('media'), path: z.string(), mime: nullableText }),
  z.object({
    ...turn, kind: z.literal('approval'), title: z.string(),
    approvalKind: z.enum(['command', 'file-change', 'permissions', 'tool', 'question']),
    outcome: z.enum(['allow-once', 'allow-session', 'deny', 'cancel', 'expired']),
    decidedBy: z.enum(['user-click', 'proactive-policy', 'head-delegate', 'full-access', 'custom-permission']).optional(),
  }),
  z.object({
    ...turn, kind: z.literal('turn-end'), stopReason: z.enum(['end_turn', 'interrupted', 'max_tokens', 'refusal', 'other']),
    usage: z.object({
      inputTokens: tokenCount, outputTokens: tokenCount, cachedInputTokens: tokenCount,
      thinkingTokens: tokenCount, contextUsed: tokenCount, contextSize: tokenCount,
    }).nullable(),
  }),
  z.object({ ...base, kind: z.literal('notice'), level: z.enum(['info', 'warning', 'error']), text: z.string() }),
]);
