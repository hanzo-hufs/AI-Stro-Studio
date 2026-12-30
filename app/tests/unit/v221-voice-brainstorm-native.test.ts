import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Node CLI has no TypeScript declaration.
import { applyAndroidNativePatches } from '../../scripts/apply-android-native-patches.mjs';
import {
  createVoiceBrainstormClient,
  type VoiceBrainstormDependencies,
  type VoiceBrainstormPlugin,
} from '../../src/renderer/remote/voice-brainstorm-native';

afterEach(() => vi.unstubAllGlobals());

describe('Android 음성 브레인스토밍 패치', () => {
  it.each([
    ['mobile', 'studio.aistro.mobile'],
    ['tablet', 'com.aistro.tablet'],
  ])('%s 플러그인을 생성하고 두 번째 패치에서 모든 파일을 유지한다', (target, packageName) => {
    const appRoot = mkdtempSync(join(tmpdir(), 'aistro-voice-'));
    try {
      const android = join(appRoot, target, 'android');
      const main = join(android, 'app', 'src', 'main');
      const java = join(main, 'java', ...packageName.split('.'));
      mkdirSync(java, { recursive: true });
      const activity = join(java, 'MainActivity.java');
      const manifest = join(main, 'AndroidManifest.xml');
      writeFileSync(activity, `package ${packageName};
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {}
`);
      const existingQueries = target === 'tablet' ? `
    <uses-permission android:name='android.permission.RECORD_AUDIO' />
    <queries>
        <intent><action android:name='android.speech.RecognitionService' /></intent>
    </queries>` : '';
      writeFileSync(manifest, `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>${existingQueries}
</manifest>
`);
      const patch = () => applyAndroidNativePatches({ appRoot, targets: [target] });
      const snapshot = () => readdirSync(android, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), 'utf8')])
        .sort(([left], [right]) => String(left).localeCompare(String(right)));
      expect(patch()).toEqual([{ target, skipped: false }]);
      const first = snapshot();
      patch();
      expect(snapshot()).toEqual(first);

      const activitySource = readFileSync(activity, 'utf8');
      expect(activitySource).toMatch(/registerPlugin\(VoiceBrainstormPlugin\.class\);\s+registerPlugin\(SecureVaultPlugin\.class\);\s+super\.onCreate\(/);
      expect(activitySource.match(/VoiceBrainstormPlugin\.class/g)).toHaveLength(1);
      const manifestSource = readFileSync(manifest, 'utf8');
      expect(manifestSource.match(/android\.permission\.RECORD_AUDIO/g)).toHaveLength(1);
      expect(manifestSource.match(/android\.speech\.RecognitionService/g)).toHaveLength(1);
      expect(manifestSource.match(/android\.intent\.action\.TTS_SERVICE/g)).toHaveLength(1);
      expect(manifestSource.match(/<queries>/g)).toHaveLength(1);
      const plugin = readFileSync(join(java, 'VoiceBrainstormPlugin.java'), 'utf8');
      expect(plugin).toContain(`package ${packageName};`);
      for (const fragment of [
        'Build.VERSION.SDK_INT >= Build.VERSION_CODES.S',
        'Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU',
        'Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE',
        'createOnDeviceSpeechRecognizer', 'createSpeechRecognizer', 'EXTRA_SEGMENTED_SESSION',
        'EXTRA_ENABLE_FORMATTING', 'EXTRA_ENABLE_LANGUAGE_SWITCH', 'EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES',
        '"ko-KR"', '"en-US"', 'runOnUiThread', 'TextToSpeech', 'UtteranceProgressListener',
        'current.destroy()', 'tts.shutdown()', 'ui.removeCallbacks(restart)',
        'onEndOfSegmentedSession', 'ui.postDelayed(restart, 250)',
      ]) expect(plugin).toContain(fragment);
      expect(plugin).toMatch(/handleOnDestroy\(\)[\s\S]*?endRecognition\(\)[\s\S]*?tts\.shutdown\(\)/);
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});

type EventName = Parameters<VoiceBrainstormPlugin['addListener']>[0];
type EventHandler = Parameters<VoiceBrainstormPlugin['addListener']>[1];

function nativeMock() {
  const callbacks = new Map<EventName, EventHandler>();
  const removed = vi.fn((name: EventName) => { callbacks.delete(name); });
  const addListener: VoiceBrainstormPlugin['addListener'] = (name, callback) => {
    callbacks.set(name, callback as EventHandler);
    return { remove: () => removed(name) };
  };
  const plugin = {
    checkAudioPermission: vi.fn(async () => ({ granted: false, state: 'prompt' })),
    requestAudioPermission: vi.fn(async () => ({ granted: true, state: 'granted' })),
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(async () => {}),
    speak: vi.fn(async () => {}),
    stopSpeaking: vi.fn(async () => {}),
    addListener,
  } satisfies VoiceBrainstormPlugin;
  return { plugin, callbacks, removed };
}

describe('음성 브레인스토밍 클라이언트', () => {
  it('Capacitor 플러그인을 감지하고 권한·전사·음량·낭독을 연결한 뒤 리스너를 제거한다', async () => {
    const { plugin, callbacks, removed } = nativeMock();
    vi.stubGlobal('window', { Capacitor: { Plugins: { VoiceBrainstorm: plugin } } });
    const client = createVoiceBrainstormClient();
    expect(client.getCapabilities()).toEqual({ available: true, mode: 'native', ttsAvailable: true });
    expect(await client.ensureMicrophonePermission()).toEqual({ granted: true, state: 'granted' });
    expect(plugin.checkAudioPermission).toHaveBeenCalledOnce();
    expect(plugin.requestAudioPermission).toHaveBeenCalledOnce();
    plugin.checkAudioPermission.mockResolvedValueOnce({ granted: true, state: 'granted' });
    await client.ensureMicrophonePermission();
    expect(plugin.requestAudioPermission).toHaveBeenCalledOnce();

    const handlers = { onPartial: vi.fn(), onFinal: vi.fn(), onRms: vi.fn(), onState: vi.fn() };
    const options = { primaryLang: 'ko-KR', secondaryLangs: ['en-US'] };
    await client.startListening(options, handlers);
    expect(plugin.startListening).toHaveBeenCalledWith(options);
    callbacks.get('voicePartial')?.({ text: '부분' });
    callbacks.get('voiceFinal')?.({ text: '최종' });
    callbacks.get('voiceRms')?.({ rmsDb: -5 });
    callbacks.get('voiceState')?.({ state: 'listening' });
    expect(handlers.onPartial).toHaveBeenCalledWith('부분');
    expect(handlers.onFinal).toHaveBeenCalledWith('최종');
    expect(handlers.onRms).toHaveBeenCalledWith(-5);
    expect(handlers.onState).toHaveBeenCalledWith({ state: 'listening' });
    await client.speak('질문');
    expect(plugin.speak).toHaveBeenCalledWith({ text: '질문', lang: 'ko-KR', rate: 1 });
    await client.stopSpeaking();
    expect(plugin.stopSpeaking).toHaveBeenCalledOnce();
    await client.dispose();
    expect(plugin.stopListening).toHaveBeenCalledOnce();
    expect(plugin.stopSpeaking).toHaveBeenCalledTimes(2);
    expect(removed).toHaveBeenCalledTimes(4);
    expect(callbacks.size).toBe(0);
  });

  it('네이티브 종료 이벤트와 시작 실패에서 리스너를 제거한다', async () => {
    const { plugin, callbacks } = nativeMock();
    const client = createVoiceBrainstormClient({ plugin });
    const onState = vi.fn();
    await client.startListening({}, { onState });
    callbacks.get('voiceState')?.({ state: 'error', code: 9 });
    expect(onState).toHaveBeenLastCalledWith({ state: 'error', code: 9 });
    expect(callbacks.size).toBe(0);
    plugin.startListening.mockRejectedValueOnce(new Error('start failed'));
    await client.startListening({}, { onState });
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'error' }));
    expect(callbacks.size).toBe(0);
  });

  it('리스너 등록 도중 dispose를 호출하면 녹음을 시작하지 않고 등록 완료 후 해제한다', async () => {
    const { plugin } = nativeMock();
    const remove = vi.fn();
    let completeRegistration!: () => void;
    const registration = new Promise<{ remove: () => void }>((resolve) => {
      completeRegistration = () => resolve({ remove });
    });
    const addListener = vi.fn(() => registration);
    const client = createVoiceBrainstormClient({ plugin: { ...plugin, addListener } });
    const start = client.startListening({}, {});
    await Promise.resolve();
    expect(addListener).toHaveBeenCalledOnce();
    const dispose = client.dispose();
    completeRegistration();
    await dispose;
    expect(remove).toHaveBeenCalledOnce();
    await start;
    expect(plugin.startListening).not.toHaveBeenCalled();
  });

  it.each(['SpeechRecognition', 'webkitSpeechRecognition'])('%s 및 웹 낭독으로 폴백한다', async (name) => {
    type Recognition = InstanceType<NonNullable<VoiceBrainstormDependencies['webSpeechCtor']>>;
    let recognition!: Recognition;
    class BrowserRecognition implements Recognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: Recognition['onresult'] = null;
      onerror: Recognition['onerror'] = null;
      onend: Recognition['onend'] = null;
      start = vi.fn();
      abort = vi.fn();
      constructor() { recognition = this; }
    }
    class Utterance {
      lang = '';
      rate = 0;
      constructor(readonly text: string) {}
    }
    const synth = { speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal('window', { [name]: BrowserRecognition, SpeechSynthesisUtterance: Utterance });
    const client = createVoiceBrainstormClient({ plugin: null, speechSynthesis: synth });
    expect(client.getCapabilities()).toEqual({ available: true, mode: 'web-speech', ttsAvailable: true });
    expect(await client.ensureMicrophonePermission()).toEqual({ granted: true, state: 'granted' });
    const onPartial = vi.fn();
    const onFinal = vi.fn();
    const onState = vi.fn();
    await client.startListening({ primaryLang: 'en-US' }, { onPartial, onFinal, onState });
    expect(recognition).toMatchObject({ lang: 'en-US', continuous: true, interimResults: true });
    recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: 'part' } }, { isFinal: true, 0: { transcript: 'final' } }],
    });
    expect(onPartial).toHaveBeenCalledWith('part');
    expect(onFinal).toHaveBeenCalledWith('final');
    await client.speak('Question', { lang: 'en-US', rate: 1.2 });
    expect(synth.speak).toHaveBeenCalledWith({ text: 'Question', lang: 'en-US', rate: 1.2 });
    await client.stopListening();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(recognition.onresult).toBeNull();
    expect(onState).toHaveBeenLastCalledWith({ state: 'stopped' });
    await client.dispose();
    expect(synth.cancel).toHaveBeenCalledTimes(2);
  });

  it('브라우저 전역과 음성 기능이 없는 환경에서 한국어 오류를 제공한다', async () => {
    vi.stubGlobal('window', undefined);
    const client = createVoiceBrainstormClient({ plugin: null, webSpeechCtor: null, speechSynthesis: null });
    expect(client.getCapabilities()).toEqual({ available: false, mode: 'unsupported', ttsAvailable: false });
    const onState = vi.fn();
    await client.startListening({}, { onState });
    expect(onState).toHaveBeenCalledWith({ state: 'error', message: '이 환경에서는 음성 인식을 사용할 수 없습니다.' });
    await expect(client.speak('질문')).rejects.toThrow('이 환경에서는 음성 낭독을 사용할 수 없습니다.');
    await client.dispose();
  });
});
