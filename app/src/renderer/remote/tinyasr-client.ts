/**
 * TASK-749: 마이크 PCM을 16kHz로 내려 tinyasr 워커에 보낸다.
 * 자산 URL은 번들된 워커 경로가 아니라 페이지 기준으로 푼다.
 */
import {
  transcriptFromEvents,
  type TinyAsrEvent,
  type TinyAsrWorkerIn,
  type TinyAsrWorkerOut,
} from './tinyasr-worker';

export const TINYASR_PREPARING_NOTICE = 'TinyASR 한국어 모델 준비 중...';
export const TINYASR_FALLBACK_NOTICE = 'TinyASR를 시작하지 못해 기기 기본 음성인식으로 전환했습니다.';

export const TINYASR_MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
};

export interface TinyAsrHandlers {
  readonly onPartial?: (text: string) => void;
  readonly onFinal?: (text: string) => void;
  readonly onRms?: (rmsDb: number) => void;
}

export interface TinyAsrClient {
  start(): Promise<void>;
  stop(): Promise<void>;
  dispose(): void;
}

export interface TinyAsrClientOptions {
  readonly assetBase?: string;
  readonly workerFactory?: () => Worker;
  readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
  readonly audioContextFactory?: () => AudioContext;
}

/** 선형 RMS를 dBFS로 계산한 뒤, 시트 파형이 이미 쓰는 0–10 구간으로 옮긴다. */
export function pcmRmsDb(samples: ArrayLike<number>): number {
  const count = samples.length;
  if (count === 0) return 0;
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const sample = samples[index] ?? 0;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / count);
  const dbfs = 20 * Math.log10(Math.max(rms, 1e-8));
  return Math.max(0, Math.min(10, (dbfs + 60) / 6));
}

export function downsampleTo16k(input: Float32Array, sampleRate: number): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || input.length === 0) return new Float32Array();
  if (sampleRate === 16000) return new Float32Array(input);
  const ratio = sampleRate / 16000;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let cursor = start; cursor < end; cursor += 1) {
      sum += input[cursor] ?? 0;
      count += 1;
    }
    out[index] = count > 0 ? sum / count : 0;
  }
  return out;
}

export function applyTinyAsrWorkerMessage(handlers: TinyAsrHandlers, events: readonly TinyAsrEvent[]): void {
  const { partial, finals } = transcriptFromEvents(events);
  for (const text of finals) handlers.onFinal?.(text);
  if (partial !== null) handlers.onPartial?.(partial);
}

function pageAssetBase(): string {
  const href = globalThis.location?.href;
  if (!href) throw new Error('tinyasr asset base');
  return new URL('./', href).href;
}

let sharedWorker: Worker | null = null;

function defaultWorker(): Worker {
  sharedWorker ??= new Worker(new URL('./tinyasr-worker.ts', import.meta.url), { type: 'module' });
  return sharedWorker;
}

export function createTinyAsrClient(handlers: TinyAsrHandlers, options: TinyAsrClientOptions = {}): TinyAsrClient {
  const worker = (options.workerFactory ?? defaultWorker)();
  const media = options.mediaDevices ?? globalThis.navigator?.mediaDevices;
  let audio: {
    context: AudioContext;
    stream: MediaStream;
    processor: ScriptProcessorNode;
    mute: GainNode;
  } | null = null;
  let running = false;
  let epoch = 0;
  const waiters = new Set<(message: TinyAsrWorkerOut) => void>();

  const onMessage = (event: MessageEvent<TinyAsrWorkerOut>) => {
    const data = event.data;
    if (data?.type === 'events' && data.events) applyTinyAsrWorkerMessage(handlers, data.events);
    for (const waiter of [...waiters]) waiter(data);
  };
  worker.addEventListener('message', onMessage as EventListener);

  function waitFor(type: TinyAsrWorkerOut['type']): Promise<TinyAsrWorkerOut> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(finish);
        reject(new Error('tinyasr timeout'));
      }, 180_000);
      function finish(message: TinyAsrWorkerOut): void {
        if (message.type !== type && message.type !== 'error') return;
        clearTimeout(timer);
        waiters.delete(finish);
        if (message.type === 'error') reject(new Error(message.message || 'tinyasr failed'));
        else resolve(message);
      }
      waiters.add(finish);
    });
  }

  function stopAudio(): void {
    running = false;
    const current = audio;
    audio = null;
    if (!current) return;
    current.processor.onaudioprocess = null;
    current.processor.disconnect();
    current.mute.disconnect();
    for (const track of current.stream.getTracks()) track.stop();
    void current.context.close().catch(() => undefined);
  }

  async function stop(): Promise<void> {
    epoch += 1;
    stopAudio();
    const stopped = waitFor('stopped');
    worker.postMessage({ type: 'stop' } satisfies TinyAsrWorkerIn);
    await stopped.catch(() => undefined);
  }

  return {
    async start(): Promise<void> {
      const token = ++epoch;
      const ready = waitFor('ready');
      worker.postMessage({
        type: 'start',
        assetBase: options.assetBase ?? pageAssetBase(),
      } satisfies TinyAsrWorkerIn);
      await ready;
      if (token !== epoch) throw new Error('cancelled');
      if (!media?.getUserMedia) throw new Error('microphone unavailable');
      const stream = await media.getUserMedia(TINYASR_MIC_CONSTRAINTS);
      if (token !== epoch) {
        for (const track of stream.getTracks()) track.stop();
        throw new Error('cancelled');
      }
      const context = (options.audioContextFactory ?? (() => new AudioContext({ sampleRate: 16000 })))();
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      processor.onaudioprocess = (event) => {
        if (!running) return;
        const input = event.inputBuffer.getChannelData(0);
        const pcm = downsampleTo16k(input, context.sampleRate);
        if (pcm.length === 0) return;
        handlers.onRms?.(pcmRmsDb(pcm));
        const copy = new Float32Array(pcm);
        worker.postMessage({ type: 'audio', samples: copy } satisfies TinyAsrWorkerIn, [copy.buffer]);
      };
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      audio = { context, stream, processor, mute };
      running = true;
    },
    stop,
    dispose(): void {
      stopAudio();
      worker.postMessage({ type: 'dispose' } satisfies TinyAsrWorkerIn);
      worker.removeEventListener('message', onMessage as EventListener);
    },
  };
}
