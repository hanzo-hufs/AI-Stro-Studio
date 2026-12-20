/**
 * 양방향 JSON-RPC 클라이언트(전송 계층과 분리).
 *
 * 두 가지 봉투를 지원한다(C-07 `ProtocolEnvelope`).
 * - 'jsonrpc-2.0': 보내는 메시지에 `"jsonrpc":"2.0"`을 넣는다 (agy acp)
 * - 'jsonrpc-lite': `jsonrpc` 필드가 없다 (codex app-server)
 *
 * 규칙(설계서 §3-5)
 * - 받은 요청의 id는 자료형까지 그대로 돌려준다. agy는 문자열 `"1"`, codex는 숫자 `0`을 쓴다(실측).
 * - 앱이 보낸 요청의 id 표와 CLI가 보낸 요청의 id 표를 따로 둔다.
 * - 받은 요청 하나에는 한 번만 응답한다.
 * - 닫을 때 대기 중인 요청을 모두 거절하고 타이머를 남기지 않는다.
 */

import { encodeNdjsonLine } from './ndjson-framer';

export type JsonRpcFlavor = 'jsonrpc-2.0' | 'jsonrpc-lite';
export type JsonRpcId = string | number;

export const JSONRPC_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

/** 'remote': 상대가 오류로 응답함. 'timeout': 제한 시간 초과. 'closed': 클라이언트가 닫혔거나 보내지 못함. */
export type JsonRpcErrorKind = 'remote' | 'timeout' | 'closed';

export class JsonRpcError extends Error {
  readonly kind: JsonRpcErrorKind;
  readonly code: number | null;
  readonly data: unknown;

  constructor(kind: JsonRpcErrorKind, message: string, code: number | null = null, data: unknown = undefined) {
    super(message);
    this.name = 'JsonRpcError';
    this.kind = kind;
    this.code = code;
    this.data = data;
  }
}

export interface JsonRpcInboundRequest {
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params: unknown;
}

export interface JsonRpcNotification {
  readonly method: string;
  readonly params: unknown;
}

export type JsonRpcProtocolErrorKind = 'invalid-message' | 'unknown-response-id' | 'handler-failed';

export interface JsonRpcProtocolError {
  readonly kind: JsonRpcProtocolErrorKind;
  /** 메시지 본문을 담지 않는 설명. */
  readonly message: string;
}

export interface JsonRpcClientOptions {
  readonly flavor: JsonRpcFlavor;
  /** JSON 한 줄(개행 포함)을 전송한다. 보내지 못했으면 false를 돌려준다. */
  send(line: string): boolean | void;
  onRequest?(request: JsonRpcInboundRequest): void;
  onNotification?(notification: JsonRpcNotification): void;
  onProtocolError?(error: JsonRpcProtocolError): void;
  /** `request()`에 제한 시간을 주지 않았을 때 쓰는 값(ms). 0 이하는 기한 없음. */
  readonly defaultTimeoutMs?: number;
  /** 앱이 보내는 첫 요청의 id. 기본 1. */
  readonly firstId?: number;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: JsonRpcError) => void;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

/** 숫자 0과 문자열 "0"을 구분하는 표 키. */
function idKey(id: JsonRpcId): string {
  return `${typeof id === 'number' ? 'n' : 's'}:${id}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class JsonRpcClient {
  private readonly options: JsonRpcClientOptions;
  private readonly pending = new Map<string, PendingRequest>();
  /** CLI가 보낸 요청 중 아직 응답하지 않은 것. */
  private readonly openInbound = new Map<string, JsonRpcId>();
  private nextId: number;
  private closed = false;

  constructor(options: JsonRpcClientOptions) {
    this.options = options;
    const first = options.firstId ?? 1;
    if (!Number.isInteger(first) || first < 0) throw new RangeError(`firstId가 올바르지 않습니다: ${first}`);
    this.nextId = first;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get openInboundCount(): number {
    return this.openInbound.size;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * 요청을 보내고 응답을 기다린다.
   * @param timeoutMs 0 이하면 기한 없음(턴 전체가 한 요청인 agy `session/prompt` 같은 경우).
   */
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new JsonRpcError('closed', `닫힌 연결입니다: ${method}`));
    const id = this.nextId;
    this.nextId += 1;
    const key = idKey(id);
    // Node 타이머는 2^31-1 ms를 넘는 값을 1 ms로 바꾼다. 넘는 값은 한계에 맞춘다.
    const limit = Math.min(timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMER_MS);

    return new Promise<T>((resolve, reject) => {
      const timer =
        limit > 0
          ? setTimeout(() => {
              this.pending.delete(key);
              reject(new JsonRpcError('timeout', `응답 제한 시간(${limit}ms)을 넘었습니다: ${method}`));
            }, limit)
          : null;
      this.pending.set(key, { method, resolve: resolve as (value: unknown) => void, reject, timer });
      if (!this.transmit(this.envelope({ id, method, ...(params === undefined ? {} : { params }) }))) {
        if (timer) clearTimeout(timer);
        this.pending.delete(key);
        reject(new JsonRpcError('closed', `요청을 보내지 못했습니다: ${method}`));
      }
    });
  }

  notify(method: string, params?: unknown): boolean {
    if (this.closed) return false;
    return this.transmit(this.envelope({ method, ...(params === undefined ? {} : { params }) }));
  }

  /** CLI가 보낸 요청에 결과로 응답한다. 열려 있지 않은 id면 보내지 않고 false. */
  respond(id: JsonRpcId, result: unknown): boolean {
    return this.answer(id, { result: result === undefined ? null : result });
  }

  /** CLI가 보낸 요청에 오류로 응답한다. */
  respondError(id: JsonRpcId, code: number, message: string, data?: unknown): boolean {
    return this.answer(id, { error: { code, message, ...(data === undefined ? {} : { data }) } });
  }

  /** 줄 분리기가 해석한 JSON 값 하나를 넣는다. 예외를 던지지 않는다. */
  handleMessage(value: unknown): void {
    if (this.closed) return;
    if (!isRecord(value)) {
      this.protocolError('invalid-message', 'JSON-RPC 메시지가 객체가 아닙니다.');
      return;
    }
    const { id, method } = value;
    if (method !== undefined) {
      if (typeof method !== 'string') {
        this.protocolError('invalid-message', 'method가 문자열이 아닙니다.');
        return;
      }
      if (id === undefined || id === null) {
        this.dispatch(() => this.options.onNotification?.({ method, params: value['params'] }));
        return;
      }
      if (!isJsonRpcId(id)) {
        this.protocolError('invalid-message', '요청의 id가 문자열·숫자가 아닙니다.');
        return;
      }
      this.openInbound.set(idKey(id), id);
      // 받은 요청을 미응답으로 두면 상대가 끝없이 기다린다. 처리할 수 없으면 오류로 답한다(오류 응답은 허용이 아니다).
      const onRequest = this.options.onRequest;
      if (!onRequest) {
        this.respondError(id, JSONRPC_ERROR.methodNotFound, 'Method not found');
        return;
      }
      if (!this.dispatch(() => onRequest({ id, method, params: value['params'] }))) {
        // 처리기가 응답한 뒤에 실패했으면 이미 닫힌 id라 보내지 않는다.
        this.respondError(id, JSONRPC_ERROR.internalError, 'Internal error');
      }
      return;
    }
    if (!isJsonRpcId(id) || !('result' in value || 'error' in value)) {
      this.protocolError('invalid-message', 'method도 result·error도 없는 메시지입니다.');
      return;
    }
    const key = idKey(id);
    const entry = this.pending.get(key);
    if (!entry) {
      this.protocolError('unknown-response-id', '보낸 적 없거나 이미 끝난 요청의 응답입니다.');
      return;
    }
    this.pending.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    if ('error' in value && value['error'] !== undefined && value['error'] !== null) {
      const error = isRecord(value['error']) ? value['error'] : {};
      const code = typeof error['code'] === 'number' ? error['code'] : null;
      const message = typeof error['message'] === 'string' ? error['message'] : `${entry.method} 요청이 오류로 끝났습니다.`;
      entry.reject(new JsonRpcError('remote', message, code, error['data']));
      return;
    }
    entry.resolve(value['result']);
  }

  /** 대기 중인 요청을 모두 거절하고 더 받지도 보내지도 않는다. */
  close(reason = '연결이 닫혔습니다.'): void {
    if (this.closed) return;
    this.closed = true;
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.openInbound.clear();
    for (const entry of entries) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new JsonRpcError('closed', `${reason} (${entry.method})`));
    }
  }

  private answer(id: JsonRpcId, body: Record<string, unknown>): boolean {
    if (this.closed) return false;
    const key = idKey(id);
    const original = this.openInbound.get(key);
    if (original === undefined) return false;
    this.openInbound.delete(key);
    return this.transmit(this.envelope({ id: original, ...body }));
  }

  private envelope(body: Record<string, unknown>): Record<string, unknown> {
    return this.options.flavor === 'jsonrpc-2.0' ? { jsonrpc: '2.0', ...body } : body;
  }

  private transmit(message: Record<string, unknown>): boolean {
    try {
      return this.options.send(encodeNdjsonLine(message)) !== false;
    } catch {
      return false;
    }
  }

  /** 처리기를 부른다. 예외가 났으면 false. */
  private dispatch(run: () => void): boolean {
    try {
      run();
      return true;
    } catch {
      this.protocolError('handler-failed', '메시지 처리기에서 예외가 났습니다.');
      return false;
    }
  }

  private protocolError(kind: JsonRpcProtocolErrorKind, message: string): void {
    try {
      this.options.onProtocolError?.({ kind, message });
    } catch {
      // 오류 처리기의 예외는 삼킨다(stdout 처리 경로에서 예외가 새면 프로세스가 죽는다).
    }
  }
}
