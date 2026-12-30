import { DesktopPolicyError, POLICY_REASON } from './allowed-window';
import {
  BUTTONS, cleanWindows, CONTROL_CHAR, DesktopBackendError, DESKTOP_KEYS, DESKTOP_SERVER_NAME, isRecord, LEASE_HELD_MESSAGE,
  LEASE_SESSION_ENV, MAX_PNG_BYTES,
  type DesktopAction, type DesktopBackend,
} from './types';
import type { Readable, Writable } from 'node:stream';
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { OverlayPreviewAction, SkydiveOverlayInput } from './skydive-hybrid';

export const SKYDIVE_PORT_ENV = 'AISTRO_SKYDIVE_PORT';
export const SKYDIVE_TOKEN_ENV = 'AISTRO_SKYDIVE_TOKEN';

function previewFor(action: OverlayPreviewAction): SkydiveOverlayInput {
  if (action.name !== 'desktop_type') return action;
  const textLength = action.text.length;
  return { name: action.name, textLength, label: `텍스트 입력 (${textLength}자)` };
}

/** Electron과 stdio 자식 프로세스 사이에서 승인된 세션의 조작 예정 정보만 받는다. */
export async function startSkydiveActionBridge(
  authorize: (sessionId: string, preview: SkydiveOverlayInput) => string | null,
  onError: (error: Error) => void,
) {
  const secret = randomBytes(32);
  const sessionToken = (sessionId: string) => createHmac('sha256', secret).update(sessionId).digest('hex');
  const server = createServer({ requestTimeout: 2000, headersTimeout: 2000 }, async (req, res) => {
    const sessionId = req.headers['x-aistro-session'];
    const length = Number(req.headers['content-length']);
    const authorization = req.headers.authorization;
    if (req.method !== 'POST' || req.url !== '/' || typeof sessionId !== 'string'
        || !authorization || !/^Bearer [a-f0-9]{64}$/.test(authorization)
        || !timingSafeEqual(Buffer.from(authorization.slice(7), 'hex'), Buffer.from(sessionToken(sessionId), 'hex'))
        || !Number.isInteger(length) || length < 1 || length > 512) {
      res.writeHead(403, { Connection: 'close' }).end();
      return;
    }
    try {
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) body += chunk;
      const data: unknown = JSON.parse(body);
      if (!isRecord(data)) throw new Error();
      let preview: SkydiveOverlayInput;
      if (data.name === 'desktop_type' && integer(data.textLength, { minimum: 1, maximum: 500 })) {
        preview = { name: data.name, textLength: data.textLength, label: `텍스트 입력 (${data.textLength}자)` };
      } else {
        const { name, ...args } = data;
        const action = typeof name === 'string' ? parseAction(name, args) : null;
        if (!action || !isPreviewAction(action) || action.name === 'desktop_type') throw new Error();
        preview = action;
      }
      const denial = authorize(sessionId, preview);
      res.writeHead(denial === null ? 204 : 409).end(denial ?? undefined);
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      server.on('error', onError);
      resolve();
    });
  });
  server.unref();
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Skydive 주소를 사용할 수 없습니다.');
  return {
    sessionEnv: (sessionId: string) => ({
      [SKYDIVE_PORT_ENV]: String(address.port), [SKYDIVE_TOKEN_ENV]: sessionToken(sessionId),
    }),
    close() { server.close(); server.closeAllConnections(); },
  };
}

export const MAX_RPC_FRAME_BYTES = 32 * 1024;
const PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const coordinate = { type: 'integer', minimum: 0, maximum: 16_384 };
const coordinates = { x: coordinate, y: coordinate };
const width = { type: 'integer', minimum: 640, maximum: 1_920, default: 1_280 };
const delta = { type: 'integer', minimum: -2_400, maximum: 2_400 };
const schema = (properties: object, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

const tools = [
  { name: 'desktop_screenshot', description: 'AI-Stro 허용 창(최전면)만 PrintWindow로 캡처하고 너비에 맞춰 축소합니다. 결과 텍스트의 화면 원점·크기·DPI·축소 배율을 보세요. 클릭·스크롤은 이미지 좌표가 아니라 축소하지 않은 화면 픽셀 좌표입니다. 허용 창이 없거나 캡처에 실패하면 화면 전체로 되돌아가지 않습니다.', inputSchema: schema({ maxWidth: width }) },
  { name: 'desktop_list_windows', description: 'AI-Stro 허용 창만 제목과 축소하지 않은 화면 픽셀 좌표로 조회합니다.', inputSchema: schema({}) },
  { name: 'desktop_click', description: '축소하지 않은 Windows 화면 픽셀 좌표를 클릭합니다. 그 좌표의 최상위 창이 AI-Stro 허용 창일 때만 실행됩니다.', inputSchema: schema({
    ...coordinates, button: { type: 'string', enum: BUTTONS, default: 'left' }, doubleClick: { type: 'boolean', default: false },
  }, ['x', 'y']) },
  { name: 'desktop_type', description: '포커스 창이 AI-Stro 허용 창일 때만 일반 텍스트를 입력합니다.', inputSchema: schema({
    text: { type: 'string', minLength: 1, maxLength: 500, pattern: '^[^\\x00-\\x1f\\x7f]+$' },
  }, ['text']) },
  { name: 'desktop_key', description: '포커스 창이 AI-Stro 허용 창일 때만 허용된 키 또는 단축키를 누릅니다.', inputSchema: schema({ key: { type: 'string', enum: DESKTOP_KEYS } }, ['key']) },
  { name: 'desktop_scroll', description: '축소하지 않은 Windows 화면 픽셀 좌표에서 마우스 휠을 스크롤합니다. 그 좌표의 최상위 창이 AI-Stro 허용 창일 때만 실행됩니다. 양수는 아래 방향입니다.',
    inputSchema: schema({ ...coordinates, deltaY: delta }, ['x', 'y', 'deltaY']) },
] satisfies { name: DesktopAction['name']; description: string; inputSchema: ReturnType<typeof schema> }[];

function integer(value: unknown, limits: { minimum: number; maximum: number }): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= limits.minimum && value <= limits.maximum;
}

/** UTF-8 줄 프레이밍. 긴 입력은 메모리에 쌓거나 실행하지 않고 다음 줄에서 복구한다. */
export async function runDesktopMcpStdio(input: Readable, output: Writable, server: ReturnType<typeof createDesktopMcpServer>): Promise<void> {
  const frame = Buffer.alloc(MAX_RPC_FRAME_BYTES);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let used = 0;
  let overflow = false;
  let outputClosed = false;
  let rejectWrite: ((err: Error) => void) | null = null;
  // CRASH-A08: 소비자가 stdout 파이프를 닫아도 미처리 error 이벤트로 크래시하지 않고 안전 종료한다.
  const handleOutputStop = (err?: Error) => {
    outputClosed = true;
    const pending = rejectWrite;
    rejectWrite = null;
    if (!input.destroyed) input.destroy();
    pending?.(err ?? new Error('Output stream closed'));
  };
  output.on('error', handleOutputStop);
  output.on('close', handleOutputStop);
  try {
    for await (const raw of input) {
      if (outputClosed) break;
      const chunk: Buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string);
      let start = 0;
      while (start < chunk.length) {
        if (outputClosed) return;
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
          try { line = decoder.decode(frame.subarray(0, used)); }
          catch { reply = error(null, -32700, 'Invalid UTF-8'); }
          if (line !== undefined) reply = await server.handleLine(line);
        }
        used = 0;
        overflow = false;
        if (reply !== undefined) {
          if (outputClosed || output.destroyed || output.writableEnded) return;
          try {
            await new Promise<void>((resolve, reject) => {
              rejectWrite = reject;
              output.write(JSON.stringify(reply) + '\n', failure => {
                rejectWrite = null;
                if (failure) reject(failure);
                else resolve();
              });
            });
          } catch {
            // 출력 파이프가 닫혔거나 쓰기 실패 시 안전하게 종료한다.
            outputClosed = true;
            return;
          }
        }
      }
    }
  } catch {
    // outputClosed로 인한 input.destroy() 등 스트림 종료 오류는 안전하게 삼킨다.
    if (!outputClosed) throw new Error('MCP stdio input loop failed');
  } finally {
    rejectWrite = null;
    output.off('error', handleOutputStop);
    output.off('close', handleOutputStop);
    // Writable이 write 콜백 오류 직후 nextTick에 방출하는 지연 error 이벤트로 크래시하지 않게 흡수한다.
    if (outputClosed) output.on('error', () => undefined);
  }
}

function member<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && choices.some(choice => choice === value);
}

function parseAction(name: string, args: unknown): DesktopAction | null {
  const tool = tools.find(item => item.name === name);
  if (!tool || !isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) return null;
  switch (tool.name) {
    case 'desktop_screenshot': {
      const maxWidth = args.maxWidth === undefined ? width.default : args.maxWidth;
      return integer(maxWidth, width) ? { name: tool.name, maxWidth } : null;
    }
    case 'desktop_list_windows': return { name: tool.name };
    case 'desktop_click': {
      const { x, y, button = 'left', doubleClick = false } = args;
      return integer(x, coordinate) && integer(y, coordinate) && member(BUTTONS, button) && typeof doubleClick === 'boolean'
        ? { name: tool.name, x, y, button, doubleClick } : null;
    }
    case 'desktop_type': {
      const { text } = args;
      return typeof text === 'string' && text.length >= 1 && text.length <= 500 && !CONTROL_CHAR.test(text)
        ? { name: tool.name, text } : null;
    }
    case 'desktop_key': return member(DESKTOP_KEYS, args.key) ? { name: tool.name, key: args.key } : null;
    case 'desktop_scroll': {
      const { x, y, deltaY } = args;
      return integer(x, coordinate) && integer(y, coordinate) && integer(deltaY, delta)
        ? { name: tool.name, x, y, deltaY } : null;
    }
  }
}

type RpcId = string | number | null;
type ToolContent = { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: 'image/png' };
const response = (id: RpcId, result: object) => ({ jsonrpc: '2.0', id, result } as const);
const error = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } } as const);
type RpcReply = ReturnType<typeof response> | ReturnType<typeof error>;
const toolResult = (content: ToolContent | readonly ToolContent[], isError = false) => ({
  content: Array.isArray(content) ? [...content] : [content], isError,
});
const toolError = (message: string) => toolResult({ type: 'text', text: message }, true);

function pngData(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'object' && value !== null && 'data' in value && typeof value.data === 'string' ? value.data : '';
}

function pngCaption(value: unknown): string | null {
  return typeof value === 'object' && value !== null && 'text' in value && typeof value.text === 'string' && value.text !== '' ? value.text : null;
}

function isPreviewAction(action: DesktopAction): action is OverlayPreviewAction {
  return action.name !== 'desktop_screenshot' && action.name !== 'desktop_list_windows';
}

async function call(backend: DesktopBackend, action: DesktopAction) {
  switch (action.name) {
    case 'desktop_screenshot': {
      const shot = await backend.screenshot(action.maxWidth);
      const data = pngData(shot);
      if (data.length > Math.ceil(MAX_PNG_BYTES / 3) * 4 || !/^iVBORw0KGg[A-Za-z0-9+/]*={0,2}$/.test(data)
        || data.length % 4 !== 0 || Buffer.byteLength(data, 'base64') > MAX_PNG_BYTES) throw new Error('Invalid PNG');
      const caption = pngCaption(shot);
      const image: ToolContent = { type: 'image', mimeType: 'image/png', data };
      return caption === null ? toolResult(image) : toolResult([image, { type: 'text', text: caption }]);
    }
    case 'desktop_list_windows': {
      const windows = cleanWindows(await backend.listWindows());
      return toolResult({ type: 'text', text: JSON.stringify(windows) });
    }
    case 'desktop_click': await backend.click(action); break;
    case 'desktop_type': await backend.type(action.text); break;
    case 'desktop_key': await backend.key(action.key); break;
    case 'desktop_scroll': await backend.scroll(action); break;
  }
  return toolResult({ type: 'text', text: '완료' });
}

export function createDesktopMcpServer(deps: {
  readonly backend: DesktopBackend;
  readonly isEstopActive: () => boolean | Promise<boolean>;
  /** 설정 시 조작 도구 직전 호출. 문자열이면 그 메시지로 거부, null이면 통과. */
  readonly checkLease?: () => Promise<string | null>;
  readonly onBeforeAction?: (event: SkydiveOverlayInput) => void | Promise<void>;
  readonly checkHumanOverride?: () => Promise<string | null>;
  readonly bridgeEnv?: NodeJS.ProcessEnv;
}) {
  const bridgeEnv = deps.bridgeEnv ?? process.env;
  const port = bridgeEnv[SKYDIVE_PORT_ENV];
  const token = bridgeEnv[SKYDIVE_TOKEN_ENV];
  const sessionId = bridgeEnv[LEASE_SESSION_ENV];
  let state: 'new' | 'initializing' | 'ready' = 'new';
  async function stopped(): Promise<boolean> {
    try { return await deps.isEstopActive() !== false; } catch { return true; }
  }
  return {
    async handleLine(line: string): Promise<RpcReply | undefined> {
      if (Buffer.byteLength(line) > MAX_RPC_FRAME_BYTES) return error(null, -32600, 'Request exceeds frame limit');
      let message: unknown;
      try { message = JSON.parse(line); }
      catch { return error(null, -32700, 'Parse error'); }
      if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return error(null, -32600, 'Invalid request');
      }
      if (!Object.hasOwn(message, 'id')) {
        if (message.method === 'notifications/initialized' && state === 'initializing') state = 'ready';
        return undefined;
      }
      const id = message.id;
      if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) return error(null, -32600, 'Invalid request ID');
      const params = message.params === undefined ? {} : message.params;
      if (!isRecord(params)) return error(id, -32602, 'Invalid params');
      if (message.method === 'initialize') {
        if (state !== 'new' || typeof params.protocolVersion !== 'string') return error(id, -32602, 'Invalid initialization');
        state = 'initializing';
        return response(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} }, serverInfo: { name: DESKTOP_SERVER_NAME, version: '1.0.0' },
        });
      }
      if (message.method === 'ping') return response(id, {});
      if (state !== 'ready') return error(id, -32000, 'Server is not initialized');
      if (message.method === 'tools/list') return response(id, { tools });
      if (message.method !== 'tools/call') return error(id, -32601, 'Method not found');
      if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
      if (typeof params.name !== 'string' || !tools.some(tool => tool.name === params.name)) return error(id, -32602, 'Unknown tool');
      const action = parseAction(params.name, params.arguments === undefined ? {} : params.arguments);
      if (!action) return response(id, toolError('도구 인자가 유효하지 않습니다.'));
      try {
        if (isPreviewAction(action)) {
          let lease: string | null;
          try { lease = await deps.checkLease?.() ?? null; }
          catch { lease = LEASE_HELD_MESSAGE; }
          if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
          if (lease) return response(id, toolError(lease));
          const override = await deps.checkHumanOverride?.();
          if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
          if (override) return response(id, toolError(override));
          const preview = previewFor(action);
          if (port !== undefined) {
            if (!token || !sessionId || !integer(Number(port), { minimum: 1, maximum: 65_535 })) {
              return response(id, toolError(LEASE_HELD_MESSAGE));
            }
            const approval = await fetch(`http://127.0.0.1:${port}/`, {
              method: 'POST', redirect: 'error', body: JSON.stringify(preview),
              headers: { Authorization: `Bearer ${token}`, 'X-Aistro-Session': sessionId },
              signal: AbortSignal.timeout(2000),
            });
            if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
            if (approval.status !== 204) {
              return response(id, toolError(approval.status === 409 ? await approval.text() : LEASE_HELD_MESSAGE));
            }
          }
          await deps.onBeforeAction?.(preview);
          const lateOverride = deps.onBeforeAction ? await deps.checkHumanOverride?.() : null;
          if (await stopped()) return response(id, toolError('E-STOP 상태입니다.'));
          if (lateOverride) return response(id, toolError(lateOverride));
        }
        const result = await call(deps.backend, action);
        if ((action.name === 'desktop_screenshot' || action.name === 'desktop_list_windows') && await stopped()) {
          return response(id, toolError('E-STOP 상태입니다.'));
        }
        return response(id, result);
      } catch (failure) {
        if (failure instanceof DesktopPolicyError) {
          return response(id, toolError(POLICY_REASON[failure.code]));
        }
        if (failure instanceof DesktopBackendError) {
          const message = failure.code === 'estop' ? 'E-STOP 상태입니다.' : 'Windows에서만 데스크톱 도구를 사용할 수 있습니다.';
          return response(id, toolError(message));
        }
        // 백엔드 예외나 표준 오류에 포함된 화면·텍스트·경로를 응답에 넣지 않는다.
        return response(id, toolError('데스크톱 작업을 수행할 수 없습니다.'));
      }
    },
  };
}
