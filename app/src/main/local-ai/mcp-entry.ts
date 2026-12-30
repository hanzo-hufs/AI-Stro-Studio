import type { Readable, Writable } from 'node:stream';
import { runDesktopMcpStdio } from '../computer-use/mcp-server.js';
import { runLocalAiHelper } from './helper-tool.js';
import { validateLocalAiEndpoint } from './provider.js';

// V2-BE-14: 입력 상한(파일 수 50, 프롬프트 32 KiB).
export const MAX_HELPER_FILES = 50;
export const MAX_HELPER_PROMPT_BYTES = 32 * 1024;

const tool = {
  name: 'local_ai_helper',
  description: '작업 공간의 지정 파일을 로컬 AI로 읽고 요약합니다.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', minLength: 1, maxLength: MAX_HELPER_PROMPT_BYTES },
      paths: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: MAX_HELPER_FILES },
      maxFiles: { type: 'integer', minimum: 1, maximum: MAX_HELPER_FILES, default: 20 },
    },
    required: ['prompt', 'paths'],
    additionalProperties: false,
  },
};
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
type RpcId = string | number | null;
const result = (id: RpcId, value: object) => ({ jsonrpc: '2.0', id, result: value } as const);
const error = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } } as const);
const toolResult = (id: RpcId, text: string, isError = false) => result(id, { content: [{ type: 'text', text }], isError });

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function handleLocalAiMcpMessage(message: unknown, env: Readonly<NodeJS.ProcessEnv>) {
  if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return error(null, -32600, '잘못된 JSON-RPC 요청입니다.');
  }
  if (!Object.hasOwn(message, 'id')) return undefined;
  const { id, method, params = {} } = message;
  if (id !== null && typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) {
    return error(null, -32600, '잘못된 요청 ID입니다.');
  }
  if (!record(params)) return error(id, -32602, '요청 인자는 객체여야 합니다.');
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return error(id, -32602, '프로토콜 버전이 필요합니다.');
    return result(id, {
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'ai-stro-local-ai-helper', version: '1.0.0' },
    });
  }
  if (method === 'ping') return result(id, {});
  if (method === 'tools/list') return result(id, { tools: [tool] });
  if (method !== 'tools/call') return error(id, -32601, '지원하지 않는 메서드입니다.');
  if (params.name !== tool.name) return error(id, -32602, '등록되지 않은 도구입니다.');
  const args = params.arguments;
  if (!record(args) || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
    return toolResult(id, '도구 인자가 올바르지 않습니다.', true);
  }
  const { prompt, paths, maxFiles } = args;
  if (typeof prompt !== 'string' || !prompt.trim() || !Array.isArray(paths)
    || !paths.every(path => typeof path === 'string' && path.trim())
    || (maxFiles !== undefined && (typeof maxFiles !== 'number' || !Number.isSafeInteger(maxFiles) || maxFiles < 1))
    || (maxFiles !== undefined && maxFiles > MAX_HELPER_FILES)) {
    return toolResult(id, 'prompt, paths 또는 maxFiles의 형식이 올바르지 않습니다.', true);
  }
  if (Buffer.byteLength(prompt, 'utf8') > MAX_HELPER_PROMPT_BYTES) {
    return toolResult(id, 'prompt 길이가 상한을 초과했습니다.', true);
  }

  const {
    AISTRO_LOCAL_AI_WORKSPACE: workspaceRoot, AISTRO_LOCAL_AI_ENDPOINT: url, AISTRO_LOCAL_AI_MODEL: model,
    AISTRO_LOCAL_AI_KIND: kind, AISTRO_LOCAL_AI_API_KEY: apiKey,
  } = env;
  if (!workspaceRoot?.trim() || !url?.trim() || !model?.trim() || !kind?.trim()) {
    return toolResult(id, '작업 공간, 엔드포인트, 모델, 종류의 AISTRO_LOCAL_AI 환경변수가 필요합니다.', true);
  }
  if (kind !== 'ollama' && kind !== 'lmstudio' && kind !== 'openai-compatible') {
    return toolResult(id, 'AISTRO_LOCAL_AI_KIND 설정값이 올바르지 않습니다.', true);
  }
  try {
    validateLocalAiEndpoint(url);
    const cappedFiles = Math.min(maxFiles ?? 20, MAX_HELPER_FILES);
    const text = await runLocalAiHelper({ workspaceRoot, endpoint: { url, kind, apiKey }, model, prompt, paths, maxFiles: cappedFiles });
    return toolResult(id, text);
  } catch (failure) {
    const message = failure instanceof Error && !('code' in failure)
      ? failure.message : '작업 공간 파일을 읽거나 로컬 AI에 연결할 수 없습니다.';
    return toolResult(id, message, true);
  }
}

export function runLocalAiMcpStdio(input: Readable, output: Writable, env: Readonly<NodeJS.ProcessEnv>): Promise<void> {
  // V2-BE-20: stdio 세션에서만 initialize 선행을 강제한다(직접 단위 테스트는 기존 호환 유지).
  let initialized = false;
  return runDesktopMcpStdio(input, output, {
    async handleLine(line) {
      let message: unknown;
      try { message = JSON.parse(line); }
      catch { return error(null, -32700, 'JSON을 해석할 수 없습니다.'); }
      const method = typeof message === 'object' && message !== null ? (message as { method?: unknown; id?: unknown }).method : undefined;
      if (method === 'tools/call' && !initialized) {
        const id = (message as { id?: unknown }).id;
        const rpcId: RpcId = typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id)) ? id : null;
        return error(rpcId, -32002, 'initialize 이후에만 도구를 호출할 수 있습니다.');
      }
      const verdict = await handleLocalAiMcpMessage(message, env);
      if (method === 'initialize' && verdict !== undefined && 'result' in verdict) initialized = true;
      return verdict;
    },
  });
}

if (require.main === module) {
  void runLocalAiMcpStdio(process.stdin, process.stdout, process.env).catch(() => { process.exitCode = 1; });
}
