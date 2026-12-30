/**
 * TASK-749: 단일스레드 tinyasr.wasm 세션.
 * 모델·VAD는 gzip으로 배포되므로 로드 전에 푼다. tinyasr_load는 비압축 .tzf / onnx만 받는다.
 * push/finish가 돌려주는 JSON 문자열은 세션 소유이며 다음 호출 전까지만 유효하다.
 */

export const TINYASR_ASSET_PATHS = {
  wasm: './tinyasr/tinyasr.wasm',
  vad: './tinyasr/silero_vad.onnx.gz',
  model: './tinyasr/ko.tzf.gz',
} as const;

/** 0이면 라이브러리 기본값 4. 지시서 예시와 같이 4를 쓴다. */
export const TINYASR_BEAM = 4;

export interface TinyAsrWord {
  readonly text?: string;
  readonly join?: boolean;
}

export interface TinyAsrEvent {
  readonly type?: string;
  readonly words?: readonly TinyAsrWord[];
  readonly open?: readonly TinyAsrWord[];
  readonly tail?: readonly TinyAsrWord[];
}

export interface TinyAsrWorkerIn {
  readonly type: 'start' | 'audio' | 'stop' | 'dispose';
  readonly assetBase?: string;
  readonly samples?: Float32Array;
}

export interface TinyAsrWorkerOut {
  readonly type: 'ready' | 'events' | 'stopped' | 'error';
  readonly events?: readonly TinyAsrEvent[];
  readonly message?: string;
}

interface TinyAsrExports {
  readonly memory: WebAssembly.Memory;
  readonly tinyasr_alloc: (size: number) => number;
  readonly tinyasr_dealloc: (ptr: number, size: number) => void;
  readonly tinyasr_load: (
    modelPtr: number,
    modelLen: number,
    vadPtr: number,
    vadLen: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_free?: (models: number) => void;
  readonly tinyasr_clock: () => number;
  readonly tinyasr_session_new: (
    models: number,
    langPtr: number,
    clock: number,
    beam: number,
    lowCpu: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_session_push: (session: number, pcmPtr: number, sampleCount: number) => number;
  readonly tinyasr_session_finish: (session: number) => number;
  readonly tinyasr_session_free: (session: number) => void;
}

export function resolveTinyAsrAsset(assetBase: string, assetPath: string): string {
  return new URL(assetPath, assetBase).href;
}

export function assembleWords(words: readonly TinyAsrWord[] | undefined): string {
  if (!words || words.length === 0) return '';
  let out = '';
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const text = word?.text ?? '';
    if (!text) continue;
    if (text === '\n' || text === '\n\n') {
      out += text;
      continue;
    }
    if (index > 0 && word?.join !== true) out += ' ';
    out += text;
  }
  return out.trim();
}

/** partial은 직전 가설을 바꾼다. commit/replace는 확정 문장이다. 이벤트가 없으면 partial은 null이다. */
export function transcriptFromEvents(events: readonly TinyAsrEvent[]): { partial: string | null; finals: string[] } {
  let partial: string | null = null;
  const finals: string[] = [];
  for (const event of events) {
    if (event.type === 'partial') {
      partial = assembleWords([...(event.open ?? []), ...(event.tail ?? [])]);
    } else if (event.type === 'commit' || event.type === 'replace') {
      const text = assembleWords(event.words);
      if (text) finals.push(text);
      partial = '';
    }
  }
  return { partial, finals };
}

function toArrayBuffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export async function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
  const magic0 = bytes[0];
  const magic1 = bytes[1];
  if (magic0 !== 0x1f || magic1 !== 0x8b) return bytes;
  const stream = new Blob([toArrayBuffer(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readCString(memory: WebAssembly.Memory, ptr: number): string {
  if (!ptr) return '';
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  while (bytes[end]) end += 1;
  return new TextDecoder().decode(bytes.subarray(ptr, end));
}

function allocBytes(wasm: TinyAsrExports, bytes: Uint8Array): { ptr: number; len: number } {
  const ptr = wasm.tinyasr_alloc(bytes.length);
  if (!ptr) throw new Error('tinyasr_alloc failed');
  new Uint8Array(wasm.memory.buffer).set(bytes, ptr);
  return { ptr, len: bytes.length };
}

function callWithError(wasm: TinyAsrExports, size: number, run: (errPtr: number) => number): number {
  const errPtr = wasm.tinyasr_alloc(size);
  if (!errPtr) throw new Error('tinyasr_alloc failed');
  new Uint8Array(wasm.memory.buffer)[errPtr] = 0;
  try {
    const handle = run(errPtr);
    if (!handle) throw new Error(readCString(wasm.memory, errPtr) || 'tinyasr call failed');
    return handle;
  } finally {
    wasm.tinyasr_dealloc(errPtr, size);
  }
}

export async function instantiateTinyAsr(wasmBytes: Uint8Array): Promise<TinyAsrExports> {
  const bytes = toArrayBuffer(wasmBytes);
  const module = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(module, {
    env: { now: () => performance.now() / 1000 },
  });
  return instance.exports as unknown as TinyAsrExports;
}

export function loadTinyAsrModels(wasm: TinyAsrExports, model: Uint8Array, vad: Uint8Array): number {
  const modelBuf = allocBytes(wasm, model);
  const vadBuf = allocBytes(wasm, vad);
  try {
    return callWithError(wasm, 256, (errPtr) => wasm.tinyasr_load(
      modelBuf.ptr,
      modelBuf.len,
      vadBuf.ptr,
      vadBuf.len,
      errPtr,
      256,
    ));
  } finally {
    wasm.tinyasr_dealloc(modelBuf.ptr, modelBuf.len);
    wasm.tinyasr_dealloc(vadBuf.ptr, vadBuf.len);
  }
}

export function openTinyAsrSession(wasm: TinyAsrExports, models: number, lang = 'ko'): number {
  const langBuf = allocBytes(wasm, new TextEncoder().encode(`${lang}\0`));
  try {
    return callWithError(wasm, 512, (errPtr) => wasm.tinyasr_session_new(
      models,
      langBuf.ptr,
      wasm.tinyasr_clock(),
      TINYASR_BEAM,
      0,
      errPtr,
      512,
    ));
  } finally {
    wasm.tinyasr_dealloc(langBuf.ptr, langBuf.len);
  }
}

function parseEvents(wasm: TinyAsrExports, jsonPtr: number): TinyAsrEvent[] {
  if (!jsonPtr) return [];
  const parsed: unknown = JSON.parse(readCString(wasm.memory, jsonPtr) || '[]');
  if (!Array.isArray(parsed)) throw new Error('tinyasr events are not an array');
  return parsed as TinyAsrEvent[];
}

export function pushTinyAsrPcm(wasm: TinyAsrExports, session: number, pcm: Float32Array): TinyAsrEvent[] {
  const byteLength = pcm.length * 4;
  const ptr = wasm.tinyasr_alloc(byteLength);
  if (!ptr) throw new Error('tinyasr_alloc failed');
  new Float32Array(wasm.memory.buffer, ptr, pcm.length).set(pcm);
  try {
    return parseEvents(wasm, wasm.tinyasr_session_push(session, ptr, pcm.length));
  } finally {
    wasm.tinyasr_dealloc(ptr, byteLength);
  }
}

export function finishTinyAsrSession(wasm: TinyAsrExports, session: number): TinyAsrEvent[] {
  return parseEvents(wasm, wasm.tinyasr_session_finish(session));
}

/** 1초 무음 포함, 호출자가 준 PCM으로 세션을 한 번 돌리고 JSON 이벤트를 돌려준다. */
export async function runTinyAsrPcm(
  wasmBytes: Uint8Array,
  modelGz: Uint8Array,
  vadGz: Uint8Array,
  pcm: Float32Array,
): Promise<TinyAsrEvent[]> {
  const wasm = await instantiateTinyAsr(wasmBytes);
  const models = loadTinyAsrModels(wasm, await gunzipIfNeeded(modelGz), await gunzipIfNeeded(vadGz));
  const session = openTinyAsrSession(wasm, models, 'ko');
  try {
    const pushed = pushTinyAsrPcm(wasm, session, pcm);
    const finished = finishTinyAsrSession(wasm, session);
    return [...pushed, ...finished];
  } finally {
    wasm.tinyasr_session_free(session);
    wasm.tinyasr_free?.(models);
  }
}

interface WarmEngine {
  wasm: TinyAsrExports;
  models: number;
  session: number;
}

let warm: WarmEngine | null = null;
let warmLock: Promise<WarmEngine> | null = null;

async function fetchAsset(assetBase: string, assetPath: string): Promise<Uint8Array> {
  const response = await fetch(resolveTinyAsrAsset(assetBase, assetPath));
  if (!response.ok) throw new Error(`tinyasr asset ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function ensureWarm(assetBase: string): Promise<WarmEngine> {
  if (warm) return warm;
  warmLock ??= (async () => {
    const [wasmBytes, vadBytes, modelBytes] = await Promise.all([
      fetchAsset(assetBase, TINYASR_ASSET_PATHS.wasm),
      fetchAsset(assetBase, TINYASR_ASSET_PATHS.vad),
      fetchAsset(assetBase, TINYASR_ASSET_PATHS.model),
    ]);
    const wasm = await instantiateTinyAsr(wasmBytes);
    const models = loadTinyAsrModels(wasm, await gunzipIfNeeded(modelBytes), await gunzipIfNeeded(vadBytes));
    const engine = { wasm, models, session: 0 };
    warm = engine;
    return engine;
  })().catch((error: unknown) => {
    warmLock = null;
    throw error;
  });
  return warmLock;
}

function closeSession(engine: WarmEngine): TinyAsrEvent[] {
  if (!engine.session) return [];
  const events = finishTinyAsrSession(engine.wasm, engine.session);
  engine.wasm.tinyasr_session_free(engine.session);
  engine.session = 0;
  return events;
}

function post(message: TinyAsrWorkerOut): void {
  self.postMessage(message);
}

let queue: Promise<void> = Promise.resolve();

function enqueue(work: () => Promise<void>): Promise<void> {
  const run = queue.then(work, work);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

async function onWorkerMessage(message: TinyAsrWorkerIn): Promise<void> {
  if (message.type === 'dispose') {
    if (warm?.session) {
      warm.wasm.tinyasr_session_free(warm.session);
      warm.session = 0;
    }
    post({ type: 'stopped' });
    return;
  }
  if (message.type === 'stop') {
    const events = warm ? closeSession(warm) : [];
    if (events.length > 0) post({ type: 'events', events });
    post({ type: 'stopped' });
    return;
  }
  if (message.type === 'start') {
    const engine = await ensureWarm(message.assetBase || new URL('./', self.location.href).href);
    if (engine.session) closeSession(engine);
    engine.session = openTinyAsrSession(engine.wasm, engine.models, 'ko');
    post({ type: 'ready' });
    return;
  }
  if (message.type === 'audio' && warm?.session && message.samples) {
    const events = pushTinyAsrPcm(warm.wasm, warm.session, message.samples);
    if (events.length > 0) post({ type: 'events', events });
  }
}

function inDedicatedWorker(): boolean {
  const marker = (globalThis as { DedicatedWorkerGlobalScope?: abstract new () => object }).DedicatedWorkerGlobalScope;
  return typeof marker === 'function' && typeof self !== 'undefined' && self instanceof marker;
}

if (inDedicatedWorker()) {
  self.onmessage = (event: MessageEvent<TinyAsrWorkerIn>) => {
    void enqueue(() => onWorkerMessage(event.data)).catch((error: unknown) => {
      post({ type: 'error', message: error instanceof Error ? error.message : 'tinyasr failed' });
    });
  };
}
