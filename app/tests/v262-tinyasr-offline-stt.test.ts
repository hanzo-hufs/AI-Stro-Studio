/**
 * TASK-749: TinyASR 오프라인 한국어 STT 자산·WASM 스모크·폴백.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadVoiceBrainstormPrefs,
  saveVoiceBrainstormPrefs,
  VOICE_BRAINSTORM_PREFS_KEY,
} from '../src/renderer/components/voice/voice-brainstorm-prefs';
import {
  applyTinyAsrWorkerMessage,
  downsampleTo16k,
  pcmRmsDb,
  TINYASR_FALLBACK_NOTICE,
  TINYASR_MIC_CONSTRAINTS,
  TINYASR_PREPARING_NOTICE,
  type TinyAsrHandlers,
} from '../src/renderer/remote/tinyasr-client';
import {
  assembleWords,
  resolveTinyAsrAsset,
  runTinyAsrPcm,
  TINYASR_ASSET_PATHS,
  transcriptFromEvents,
} from '../src/renderer/remote/tinyasr-worker';
import {
  createVoiceBrainstormClient,
  type VoiceBrainstormPlugin,
} from '../src/renderer/remote/voice-brainstorm-native';
// @ts-expect-error 독립 Node 스크립트에는 선언 파일이 없다.
import { TINYASR_ASSETS } from '../scripts/fetch-tinyasr-assets.mjs';

const APP_ROOT = path.resolve(__dirname, '..');
const ASSET_NAMES = ['tinyasr.wasm', 'silero_vad.onnx.gz', 'ko.tzf.gz'] as const;
const EXPECTED = {
  'tinyasr.wasm': { size: 885977, sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7' },
  'silero_vad.onnx.gz': { size: 1936861, sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13' },
  'ko.tzf.gz': { size: 37771646, sha256: '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0' },
} as const;

async function sha256(relPath: string): Promise<{ size: number; sha256: string }> {
  const bytes = await readFile(path.join(APP_ROOT, relPath));
  return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function installStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  });
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TinyASR 자산·CSP', () => {
  it('고정 SHA-256과 모바일·태블릿 public 파일이 일치하고 재실행은 캐시 히트다', async () => {
    expect(TINYASR_ASSETS.map((asset: { name: string; sha256: string }) => [asset.name, asset.sha256])).toEqual(
      ASSET_NAMES.map((name) => [name, EXPECTED[name].sha256]),
    );
    for (const root of ['mobile/public/tinyasr', 'tablet/public/tinyasr']) {
      for (const name of ASSET_NAMES) {
        expect(await sha256(`${root}/${name}`)).toEqual(EXPECTED[name]);
      }
    }
    const result = spawnSync(process.execPath, ['scripts/fetch-tinyasr-assets.mjs'], {
      cwd: APP_ROOT,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('cache hit');
  });

  it('모바일·태블릿 CSP는 wasm-unsafe-eval과 worker-src만 열고 unsafe-eval은 없다', async () => {
    for (const relPath of ['mobile/index.html', 'tablet/index.html']) {
      const html = await readFile(path.join(APP_ROOT, relPath), 'utf8');
      expect(html).toContain("'wasm-unsafe-eval'");
      expect(html).toContain("worker-src 'self' blob:");
      expect(html).not.toMatch(/(?<![\w-])'unsafe-eval'/);
    }
    const notices = await readFile(path.join(APP_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('Apache-2.0');
    expect(notices).toContain('MIT');
    expect(notices).toContain('dkaraush/tinyasr');
    expect(notices).toContain('silero-vad');
  });
});

describe('TinyASR 이벤트·PCM', () => {
  it('partial·commit·replace 단어열을 부분 전사와 확정 전사로 조립한다', () => {
    expect(assembleWords([{ text: '안녕' }, { text: '하세요' }])).toBe('안녕 하세요');
    expect(assembleWords([{ text: '안' }, { text: '녕', join: true }])).toBe('안녕');
    expect(resolveTinyAsrAsset('https://localhost/', TINYASR_ASSET_PATHS.model)).toBe('https://localhost/tinyasr/ko.tzf.gz');
    expect(resolveTinyAsrAsset('https://localhost/', TINYASR_ASSET_PATHS.wasm)).toBe('https://localhost/tinyasr/tinyasr.wasm');
    expect(resolveTinyAsrAsset('https://localhost/', TINYASR_ASSET_PATHS.vad)).toBe('https://localhost/tinyasr/silero_vad.onnx.gz');

    const parsed = transcriptFromEvents([
      { type: 'partial', open: [{ text: '안' }], tail: [{ text: '녕', join: true }] },
      { type: 'commit', words: [{ text: '안녕하세요' }] },
      { type: 'eou' },
      { type: 'replace', words: [{ text: '수정' }] },
    ]);
    expect(parsed.finals).toEqual(['안녕하세요', '수정']);
    expect(parsed.partial).toBe('');

    const handlers: Required<Pick<TinyAsrHandlers, 'onPartial' | 'onFinal' | 'onRms'>> = {
      onPartial: vi.fn(),
      onFinal: vi.fn(),
      onRms: vi.fn(),
    };
    applyTinyAsrWorkerMessage(handlers, [{ type: 'partial', open: [{ text: '부분' }], tail: [] }]);
    expect(handlers.onPartial).toHaveBeenCalledWith('부분');
    applyTinyAsrWorkerMessage(handlers, [{ type: 'commit', words: [{ text: '확정' }] }]);
    expect(handlers.onFinal).toHaveBeenCalledWith('확정');
    expect(handlers.onPartial).toHaveBeenLastCalledWith('');
  });

  it('16kHz로 내리고 무음 RMS는 0이다', () => {
    expect(TINYASR_MIC_CONSTRAINTS.audio).toEqual({ channelCount: 1, echoCancellation: true, noiseSuppression: true });
    const input = new Float32Array([0, 1, 0, 1]);
    expect(downsampleTo16k(input, 32000)).toEqual(new Float32Array([0.5, 0.5]));
    expect(pcmRmsDb(new Float32Array(160))).toBe(0);
    expect(pcmRmsDb(new Float32Array(160).fill(0.2))).toBeGreaterThan(1);
  });
});

describe('아이디어 노트 STT 엔진', () => {
  it('기본 엔진은 tinyasr이고 os 선택만 저장된다', () => {
    installStorage();
    expect(loadVoiceBrainstormPrefs().sttEngine).toBe('tinyasr');
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), sttEngine: 'os' });
    expect(loadVoiceBrainstormPrefs().sttEngine).toBe('os');
    const raw = JSON.parse(globalThis.localStorage.getItem(VOICE_BRAINSTORM_PREFS_KEY) ?? '{}') as { sttEngine?: string };
    expect(raw.sttEngine).toBe('os');
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), sttEngine: 'tinyasr' });
    expect(loadVoiceBrainstormPrefs().sttEngine).toBe('tinyasr');
  });

  it('TinyASR 전사를 넘기고 초기화 실패 시 OS STT로 폴백한다', async () => {
    const handlers = { onPartial: vi.fn(), onFinal: vi.fn(), onRms: vi.fn(), onState: vi.fn() };
    let captured: TinyAsrHandlers = {};
    const tiny = {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      dispose: vi.fn(),
    };
    const plugin = {
      checkAudioPermission: vi.fn(async () => ({ granted: true, state: 'granted' })),
      requestAudioPermission: vi.fn(async () => ({ granted: true, state: 'granted' })),
      startListening: vi.fn(async () => undefined),
      stopListening: vi.fn(async () => undefined),
      speak: vi.fn(async () => undefined),
      stopSpeaking: vi.fn(async () => undefined),
      addListener: vi.fn(() => ({ remove: () => undefined })),
    } satisfies VoiceBrainstormPlugin;
    const client = createVoiceBrainstormClient({
      plugin,
      createTinyAsr: (next) => {
        captured = next;
        return tiny;
      },
    });
    await client.startListening({ sttEngine: 'tinyasr', primaryLang: 'ko-KR' }, handlers);
    expect(handlers.onState).toHaveBeenCalledWith({ state: 'listening', message: TINYASR_PREPARING_NOTICE });
    expect(handlers.onState).toHaveBeenLastCalledWith({ state: 'listening', message: '' });
    captured.onPartial?.('부분');
    captured.onFinal?.('확정');
    captured.onRms?.(4);
    expect(handlers.onPartial).toHaveBeenCalledWith('부분');
    expect(handlers.onFinal).toHaveBeenCalledWith('확정');
    expect(handlers.onRms).toHaveBeenCalledWith(4);
    expect(plugin.startListening).not.toHaveBeenCalled();
    await client.speak('질문');
    expect(plugin.speak).toHaveBeenCalledWith({ text: '질문', lang: 'ko-KR', rate: 1 });
    await client.stopListening();
    expect(tiny.stop).toHaveBeenCalled();

    tiny.start.mockRejectedValueOnce(new Error('wasm missing'));
    let recognitionStarted = false;
    class BrowserRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      start(): void { recognitionStarted = true; }
      abort(): void { /* 테스트 대역 */ }
    }
    const fallback = createVoiceBrainstormClient({
      plugin: null,
      webSpeechCtor: BrowserRecognition,
      createTinyAsr: () => tiny,
    });
    const onState = vi.fn();
    await fallback.startListening({ sttEngine: 'tinyasr' }, { onState });
    expect(recognitionStarted).toBe(true);
    expect(onState).toHaveBeenCalledWith({ state: 'listening', message: TINYASR_FALLBACK_NOTICE });
  });
});

describe('실제 tinyasr.wasm', () => {
  it('한국어 모델로 1초 무음을 넣고 유효한 JSON 이벤트를 돌려준다', async () => {
    const [wasmBytes, vadBytes, modelBytes] = await Promise.all(
      ASSET_NAMES.map((name) => readFile(path.join(APP_ROOT, 'mobile', 'public', 'tinyasr', name))),
    );
    const events = await runTinyAsrPcm(
      wasmBytes ?? Buffer.alloc(0),
      modelBytes ?? Buffer.alloc(0),
      vadBytes ?? Buffer.alloc(0),
      new Float32Array(16000),
    );
    expect(Array.isArray(events)).toBe(true);
    expect(() => JSON.parse(JSON.stringify(events))).not.toThrow();
    for (const event of events) {
      expect(typeof event.type).toBe('string');
    }
  }, 180_000);
});

