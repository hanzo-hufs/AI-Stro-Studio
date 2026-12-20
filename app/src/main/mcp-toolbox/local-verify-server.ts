/**
 * TASK-280 REQ-3: 내장 무료 로컬 검증 MCP — JSON-RPC 2.0 순수 핸들러.
 * 워크스페이스 내부 + realpath 탈출 차단 + E-STOP fail-closed. 외부 npm 0개.
 */
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  FILE_HASH_MAX_BYTES,
  JSON_VALIDATE_MAX_BYTES,
  LOCAL_VERIFY_SERVER_NAME,
  LOCAL_VERIFY_TOOL_NAMES,
  MAX_RPC_FRAME_BYTES,
  WORKSPACE_STATS_MAX_FILES,
  isRecord,
  type LocalVerifyToolName,
} from './types';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const schema = (properties: object, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});

export const LOCAL_VERIFY_TOOLS = [
  {
    name: 'workspace_stats',
    description: '워크스페이스 파일 수·확장자 상위 분포·총 크기를 요약합니다. .git과 node_modules는 제외하고 최대 2,000개 파일만 봅니다.',
    inputSchema: schema({}),
  },
  {
    name: 'file_hash',
    description: '워크스페이스 내부 파일 1개의 SHA-256 해시·바이트 크기·BOM/CR 여부를 검사합니다. 50 MB를 넘기면 거부합니다.',
    inputSchema: schema({ path: { type: 'string', minLength: 1, maxLength: 4_096 } }, ['path']),
  },
  {
    name: 'json_validate',
    description: '워크스페이스 내부 JSON 파일의 문법과 최상위 키 수를 검사합니다. 5 MB를 넘기면 거부합니다.',
    inputSchema: schema({ path: { type: 'string', minLength: 1, maxLength: 4_096 } }, ['path']),
  },
] as const;

type RpcId = string | number | null;
const response = (id: RpcId, result: object) => ({ jsonrpc: '2.0' as const, id, result });
const error = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } });
type RpcReply = ReturnType<typeof response> | ReturnType<typeof error>;
const toolResult = (text: string, isError = false) => ({
  content: [{ type: 'text' as const, text }], isError,
});
const toolError = (message: string) => toolResult(message, true);

export interface LocalVerifyServerDeps {
  readonly workspaceRoot: string;
  readonly isEstopActive: () => boolean | Promise<boolean>;
}

function isError(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

export async function isLocalVerifyEstopActive(filePath: string | undefined): Promise<boolean> {
  try {
    if (!filePath) return true;
    if (!path.isAbsolute(filePath)) return true;
    await lstat(filePath);
    return true;
  } catch (failure) {
    if (!filePath || !isError(failure, 'ENOENT')) return true;
    return !await stat(path.dirname(filePath)).then((parent) => parent.isDirectory(), () => false);
  }
}

function inside(rootReal: string, candidateReal: string): boolean {
  const relative = path.relative(rootReal, candidateReal);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function resolveWorkspaceFile(workspaceRoot: string, relativePath: string): Promise<string | 'escape' | 'missing'> {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 4_096) return 'escape';
  if (relativePath.includes('\0') || /[\x00-\x1f\x7f]/.test(relativePath)) return 'escape';
  let rootReal: string;
  try {
    rootReal = await realpath(workspaceRoot);
  } catch {
    return 'missing';
  }
  const lexical = path.resolve(rootReal, relativePath);
  if (!inside(rootReal, lexical)) return 'escape';
  try {
    const real = await realpath(lexical);
    if (!inside(rootReal, real)) return 'escape';
    return real;
  } catch {
    return 'missing';
  }
}

type BomKind = 'utf-8' | 'utf-16le' | 'utf-16be' | null;

function inspectBom(bytes: Buffer): BomKind {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

async function workspaceStats(workspaceRoot: string): Promise<string> {
  let rootReal: string;
  try {
    rootReal = await realpath(workspaceRoot);
  } catch {
    throw new Error('missing-root');
  }
  const extCounts = new Map<string, number>();
  let files = 0;
  let totalBytes = 0;
  let truncated = false;

  async function walk(directory: string): Promise<void> {
    if (truncated || files >= WORKSPACE_STATS_MAX_FILES) {
      truncated = true;
      return;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated || files >= WORKSPACE_STATS_MAX_FILES) {
        truncated = true;
        return;
      }
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(directory, entry.name);
      let real: string;
      try {
        real = await realpath(full);
      } catch {
        continue;
      }
      if (!inside(rootReal, real)) continue;
      if (entry.isDirectory()) {
        await walk(real);
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      try {
        size = (await stat(real)).size;
      } catch {
        continue;
      }
      files += 1;
      totalBytes += size;
      const ext = path.extname(entry.name).toLowerCase() || '(none)';
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    }
  }

  await walk(rootReal);
  const topExtensions = [...extCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 12)
    .map(([ext, count]) => ({ ext, count }));
  const omitted = Math.max(0, extCounts.size - topExtensions.length);
  const pointerHint = truncated || omitted > 0
    ? `상위 ${topExtensions.length}종만 요약(생략 ${omitted}종). 원문 필요 시 해당 파일/구간만 부분 Read 권장`
    : '전체 확장자 요약. 원문 필요 시 해당 파일/구간만 부분 Read 권장';
  return JSON.stringify({ files, totalBytes, truncated, extensions: topExtensions, topExtensions, pointerHint });
}

async function fileHash(workspaceRoot: string, relativePath: string): Promise<string> {
  const resolved = await resolveWorkspaceFile(workspaceRoot, relativePath);
  if (resolved === 'escape') throw new Error('escape');
  if (resolved === 'missing') throw new Error('missing');
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('missing');
  if (info.size > FILE_HASH_MAX_BYTES) throw new Error('too-large');
  const bytes = await readFile(resolved);
  return JSON.stringify({
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    bom: inspectBom(bytes),
    hasCR: bytes.includes(0x0d),
  });
}

async function jsonValidate(workspaceRoot: string, relativePath: string): Promise<string> {
  const resolved = await resolveWorkspaceFile(workspaceRoot, relativePath);
  if (resolved === 'escape') throw new Error('escape');
  if (resolved === 'missing') throw new Error('missing');
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('missing');
  if (info.size > JSON_VALIDATE_MAX_BYTES) throw new Error('too-large');
  const text = await readFile(resolved, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('invalid-json');
  }
  const topLevelType = Array.isArray(parsed) ? 'array' : parsed === null ? 'null' : typeof parsed;
  const keyCount = isRecord(parsed) ? Object.keys(parsed).length : 0;
  return JSON.stringify({ valid: true, topLevelType, keyCount });
}

function toolPath(args: unknown): string | null {
  if (!isRecord(args) || typeof args.path !== 'string') return null;
  if (Object.keys(args).some((key) => key !== 'path')) return null;
  return args.path;
}

async function callTool(workspaceRoot: string, name: LocalVerifyToolName, args: unknown): Promise<string> {
  switch (name) {
    case 'workspace_stats':
      if (isRecord(args) && Object.keys(args).length > 0) throw new Error('invalid-args');
      return workspaceStats(workspaceRoot);
    case 'file_hash': {
      const relative = toolPath(args);
      if (relative === null) throw new Error('invalid-args');
      return fileHash(workspaceRoot, relative);
    }
    case 'json_validate': {
      const relative = toolPath(args);
      if (relative === null) throw new Error('invalid-args');
      return jsonValidate(workspaceRoot, relative);
    }
  }
}

function userMessage(code: string): string {
  switch (code) {
    case 'escape': return '경로가 워크스페이스 밖입니다.';
    case 'missing':
    case 'missing-root': return '파일을 찾을 수 없습니다.';
    case 'too-large': return '파일이 너무 큽니다.';
    case 'invalid-json': return 'JSON이 유효하지 않습니다.';
    case 'invalid-args': return '도구 인자가 유효하지 않습니다.';
    default: return '검증 작업을 수행할 수 없습니다.';
  }
}

export function createLocalVerifyServer(deps: LocalVerifyServerDeps) {
  let state: 'new' | 'initializing' | 'ready' = 'new';
  async function stopped(): Promise<boolean> {
    try {
      return await deps.isEstopActive() !== false;
    } catch {
      return true;
    }
  }
  return {
    async handleLine(line: string): Promise<RpcReply | undefined> {
      if (Buffer.byteLength(line) > MAX_RPC_FRAME_BYTES) return error(null, -32600, 'Request exceeds frame limit');
      let message: unknown;
      try {
        message = JSON.parse(line) as unknown;
      } catch {
        return error(null, -32700, 'Parse error');
      }
      if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return error(null, -32600, 'Invalid request');
      }
      if (!Object.hasOwn(message, 'id')) {
        if (message.method === 'notifications/initialized' && state === 'initializing') state = 'ready';
        return undefined;
      }
      const id = message.id;
      if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) {
        return error(null, -32600, 'Invalid request ID');
      }
      const params = message.params === undefined ? {} : message.params;
      if (!isRecord(params)) return error(id, -32602, 'Invalid params');
      if (message.method === 'initialize') {
        if (state !== 'new' || typeof params.protocolVersion !== 'string') {
          return error(id, -32602, 'Invalid initialization');
        }
        state = 'initializing';
        const protocolVersion = PROTOCOL_VERSIONS.includes(params.protocolVersion as typeof PROTOCOL_VERSIONS[number])
          ? params.protocolVersion
          : PROTOCOL_VERSIONS[0];
        return response(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: LOCAL_VERIFY_SERVER_NAME, version: '1.0.0' },
        });
      }
      if (message.method === 'ping') return response(id, {});
      if (state !== 'ready') return error(id, -32000, 'Server is not initialized');
      if (message.method === 'tools/list') return response(id, { tools: LOCAL_VERIFY_TOOLS });
      if (message.method !== 'tools/call') return error(id, -32601, 'Method not found');
      if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
      if (typeof params.name !== 'string' || !LOCAL_VERIFY_TOOL_NAMES.includes(params.name as LocalVerifyToolName)) {
        return error(id, -32602, 'Unknown tool');
      }
      try {
        const text = await callTool(
          deps.workspaceRoot,
          params.name as LocalVerifyToolName,
          params.arguments === undefined ? {} : params.arguments,
        );
        if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
        return response(id, toolResult(text));
      } catch (failure) {
        const code = failure instanceof Error ? failure.message : 'error';
        return response(id, toolError(userMessage(code)));
      }
    },
  };
}

export async function runLocalVerifyStdio(
  input: Readable,
  output: Writable,
  server: ReturnType<typeof createLocalVerifyServer>,
): Promise<void> {
  const frame = Buffer.alloc(MAX_RPC_FRAME_BYTES);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let used = 0;
  let overflow = false;
  for await (const raw of input) {
    const chunk: Buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string);
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf === -1 ? chunk.length : lf;
      if (used + end - start > frame.length) overflow = true;
      if (!overflow) {
        chunk.copy(frame, used, start, end);
        used += end - start;
      }
      start = end + 1;
      if (lf === -1) continue;
      let reply: RpcReply | undefined;
      if (overflow) reply = error(null, -32600, 'Request exceeds frame limit');
      else {
        let line: string | undefined;
        try {
          line = decoder.decode(frame.subarray(0, used));
        } catch {
          reply = error(null, -32700, 'Invalid UTF-8');
        }
        if (line !== undefined) reply = await server.handleLine(line);
      }
      used = 0;
      overflow = false;
      if (reply !== undefined) {
        await new Promise<void>((resolve, reject) => {
          output.write(`${JSON.stringify(reply)}\n`, (failure) => failure ? reject(failure) : resolve());
        });
      }
    }
  }
}
