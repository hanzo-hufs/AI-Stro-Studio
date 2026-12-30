import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANDROID_ESTOP_ENV,
  DEFAULT_AVD_NAME,
  DEFAULT_SYSTEM_IMAGE,
  USB_DEBUGGING_GUIDE,
  captureDeviceScreen,
  dumpEmulatorUiHierarchy,
  inputEmulatorTap,
  inputEmulatorText,
  installAndroidEmulator,
  installApkToDevice,
  isEmulatorSerial,
  isValidAdbSerial,
  launchAndroidApp,
  listAdbDevices,
  parseAdbDevicesOutput,
  probeAndroidEmulatorEnv,
  readDeviceLogcat,
  redactLogcatSecrets,
  runAndroidEmulatorMcpStdio,
  startAndroidAvd,
  stopAndroidEmulator,
  type CommandRunner,
  type DetachedSpawner,
} from '../../src/main/android-emulator/index.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const ADB_DEVICES_FIXTURE = [
  'List of devices attached',
  '* daemon started successfully',
  'emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1',
  'R3CT123456             device product:dm1qxxx model:SM_S911N device:dm1q transport_id:2',
  'emulator-5556          offline product:sdk_gphone64_x86_64 model:Pixel_7 device:emu64xa',
  '',
].join('\n');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempEstopFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'aistro-android-estop-'));
  tempDirs.push(dir);
  const estopPath = path.join(dir, 'ESTOP');
  writeFileSync(estopPath, 'STOP', 'utf8');
  return estopPath;
}

async function runMcpSession(
  requests: readonly object[],
  env: Readonly<NodeJS.ProcessEnv>,
  runner: CommandRunner,
): Promise<Array<Record<string, unknown>>> {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', chunk => chunks.push(Buffer.from(chunk)));

  const done = runAndroidEmulatorMcpStdio(input, output, env, {
    adbPath: 'C:\\Sdk\\platform-tools\\adb.exe',
    runner,
  });

  for (const req of requests) {
    input.write(`${JSON.stringify(req)}\n`);
  }
  input.end();
  await done;

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>);
}

describe('REQ-1: adb 기기 탐지 · USB/에뮬레이터 APK 설치 · 캡처 · logcat', () => {
  it('adb devices -l 출력을 emulator와 usb-device로 정확히 분류한다', async () => {
    const devices = parseAdbDevicesOutput(ADB_DEVICES_FIXTURE);
    expect(devices).toHaveLength(3);
    expect(devices[0]).toEqual({
      serial: 'emulator-5554',
      state: 'device',
      kind: 'emulator',
      product: 'sdk_gphone64_x86_64',
      model: 'sdk_gphone64_x86_64',
      device: 'emu64xa',
    });
    expect(devices[1]).toEqual({
      serial: 'R3CT123456',
      state: 'device',
      kind: 'usb-device',
      product: 'dm1qxxx',
      model: 'SM_S911N',
      device: 'dm1q',
    });
    expect(devices[2]?.kind).toBe('emulator');
    expect(devices[2]?.state).toBe('offline');

    expect(isValidAdbSerial('R3CT123456')).toBe(true);
    expect(isValidAdbSerial('-evil')).toBe(false);
    expect(isValidAdbSerial('bad;rm -rf /')).toBe(false);
    expect(isEmulatorSerial('emulator-5554')).toBe(true);
    expect(isEmulatorSerial('R3CT123456')).toBe(false);
  });

  it('USB 실기기 및 에뮬레이터에 1클릭 .apk 설치가 동작하고 위험 입력을 차단한다', async () => {
    const runner = vi.fn<CommandRunner>(async () => ({
      stdout: 'Performing Streamed Install\nSuccess\n',
      stderr: '',
      stdoutBuffer: Buffer.from('Success'),
    }));

    const usbResult = await installApkToDevice({
      adbPath: 'adb',
      serial: 'R3CT123456',
      apkPath: 'C:\\builds\\app-release.apk',
      runner,
      env: {},
    });
    expect(usbResult).toEqual({
      ok: true,
      serial: 'R3CT123456',
      kind: 'usb-device',
      output: 'Performing Streamed Install\nSuccess',
    });
    expect(runner).toHaveBeenCalledWith(
      'adb',
      ['-s', 'R3CT123456', 'install', '-r', 'C:\\builds\\app-release.apk'],
      expect.objectContaining({ timeoutMs: 120_000 }),
    );

    // 비-.apk, 경로 탈출(..), 제어문자, 잘못된 시리얼 차단
    await expect(installApkToDevice({
      adbPath: 'adb',
      serial: 'R3CT123456',
      apkPath: 'C:\\builds\\malware.exe',
      runner,
      env: {},
    })).rejects.toThrow(/\.apk/);

    await expect(installApkToDevice({
      adbPath: 'adb',
      serial: 'R3CT123456',
      apkPath: '..\\secret\\app.apk',
      runner,
      env: {},
    })).rejects.toThrow(/\.\./);

    await expect(installApkToDevice({
      adbPath: 'adb',
      serial: 'R3CT123456',
      apkPath: 'C:\\builds\\app\n.apk',
      runner,
      env: {},
    })).rejects.toThrow(/제어문자/);

    await expect(installApkToDevice({
      adbPath: 'adb',
      serial: '-s-injected',
      apkPath: 'C:\\builds\\app.apk',
      runner,
      env: {},
    })).rejects.toThrow(/시리얼/);
  });

  it('앱 실행(launchAndroidApp), 스크린샷 캡처(PNG 검증), logcat 비밀 마스킹을 검증한다', async () => {
    const runner = vi.fn<CommandRunner>(async (_file, args) => {
      if (args.includes('monkey')) {
        return { stdout: 'Events injected: 1', stderr: '', stdoutBuffer: Buffer.from('Events injected: 1') };
      }
      if (args.includes('screencap')) {
        return { stdout: '', stderr: '', stdoutBuffer: PNG_BYTES };
      }
      if (args.includes('logcat')) {
        const log = [
          'D/Auth: Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.sig1234567890',
          'I/Net: api_key=sk-test-1234567890abcdef token=secret_tok_987654321',
          'I/Google: key=AIzaSyD-1234567890abcdefghijklmno',
          'I/App: normal log line',
        ].join('\n');
        return { stdout: log, stderr: '', stdoutBuffer: Buffer.from(log) };
      }
      return { stdout: '', stderr: '', stdoutBuffer: Buffer.alloc(0) };
    });

    await expect(launchAndroidApp({
      adbPath: 'adb',
      serial: 'R3CT123456',
      packageName: 'com.example.myapp',
      runner,
      env: {},
    })).resolves.toEqual({ ok: true, output: 'Events injected: 1' });

    await expect(launchAndroidApp({
      adbPath: 'adb',
      serial: 'R3CT123456',
      packageName: 'com.example;rm -rf /',
      runner,
      env: {},
    })).rejects.toThrow(/패키지명/);

    const shot = await captureDeviceScreen({ adbPath: 'adb', serial: 'emulator-5554', runner, env: {} });
    expect(shot.mimeType).toBe('image/png');
    expect(shot.base64).toBe(PNG_BYTES.toString('base64'));
    expect(shot.bytes).toBe(PNG_BYTES.byteLength);

    const logcat = await readDeviceLogcat({ adbPath: 'adb', serial: 'emulator-5554', lines: 9999, runner, env: {} });
    expect(runner).toHaveBeenCalledWith('adb', ['-s', 'emulator-5554', 'logcat', '-d', '-t', '500'], expect.any(Object));
    expect(logcat).toContain('Bearer [REDACTED]');
    expect(logcat).not.toContain('sk-test-1234567890abcdef');
    expect(logcat).not.toContain('secret_tok_987654321');
    expect(logcat).not.toContain('AIzaSyD-1234567890abcdefghijklmno');
    expect(logcat).toContain('normal log line');
    expect(redactLogcatSecrets('password=mySuperSecret123')).toBe('password=[REDACTED]');
  });

  it('에뮬레이터 전용 제어 함수는 USB 실기기 시리얼을 즉시 거부하고 범위 검증을 강제한다', async () => {
    const runner = vi.fn<CommandRunner>(async (_file, args) => {
      if (args.includes('uiautomator')) {
        return {
          stdout: '<?xml version="1.0"?><hierarchy><node text="OK" /></hierarchy>UI hierchary dumped to: /dev/tty',
          stderr: '',
          stdoutBuffer: Buffer.alloc(0),
        };
      }
      return { stdout: '', stderr: '', stdoutBuffer: Buffer.alloc(0) };
    });

    await expect(inputEmulatorTap({ adbPath: 'adb', serial: 'R3CT123456', x: 100, y: 200, runner, env: {} }))
      .rejects.toThrow(/USB 실기기/);
    await expect(inputEmulatorText({ adbPath: 'adb', serial: 'R3CT123456', text: 'hello', runner, env: {} }))
      .rejects.toThrow(/USB 실기기/);
    await expect(dumpEmulatorUiHierarchy({ adbPath: 'adb', serial: 'R3CT123456', runner, env: {} }))
      .rejects.toThrow(/USB 실기기/);

    // 좌표·텍스트 범위 검증
    await expect(inputEmulatorTap({ adbPath: 'adb', serial: 'emulator-5554', x: -1, y: 10, runner, env: {} }))
      .rejects.toThrow(/좌표/);
    await expect(inputEmulatorTap({ adbPath: 'adb', serial: 'emulator-5554', x: 9000, y: 10, runner, env: {} }))
      .rejects.toThrow(/좌표/);
    await expect(inputEmulatorText({ adbPath: 'adb', serial: 'emulator-5554', text: 'a'.repeat(257), runner, env: {} }))
      .rejects.toThrow(/텍스트/);
    await expect(inputEmulatorText({ adbPath: 'adb', serial: 'emulator-5554', text: 'line1\nline2', runner, env: {} }))
      .rejects.toThrow(/텍스트/);

    // 정상 에뮬레이터 호출
    await inputEmulatorTap({ adbPath: 'adb', serial: 'emulator-5554', x: 320, y: 640, runner, env: {} });
    await inputEmulatorText({ adbPath: 'adb', serial: 'emulator-5554', text: 'hello world', runner, env: {} });
    const xml = await dumpEmulatorUiHierarchy({ adbPath: 'adb', serial: 'emulator-5554', runner, env: {} });
    expect(xml).toBe('<?xml version="1.0"?><hierarchy><node text="OK" /></hierarchy>');
    expect(runner).toHaveBeenCalledWith('adb', ['-s', 'emulator-5554', 'shell', 'input', 'text', 'hello%sworld'], expect.any(Object));
  });
});

describe('REQ-2: 에뮬레이터 환경 탐지 · 선택 설치 · AVD 시작/종료', () => {
  it('우선순위 경로에서 SDK 바이너리·AVD·기기를 탐지하고 USB 3단계 가이드를 반환한다', async () => {
    const sdkRoot = 'C:\\Users\\dev\\AppData\\Local\\Android\\Sdk';
    const existing = new Set([
      sdkRoot,
      `${sdkRoot}\\platform-tools\\adb.exe`,
      `${sdkRoot}\\emulator\\emulator.exe`,
      `${sdkRoot}\\cmdline-tools\\latest\\bin\\avdmanager.bat`,
    ]);

    const runner = vi.fn<CommandRunner>(async (file, args) => {
      if (file.endsWith('emulator.exe') && args[0] === '-list-avds') {
        return {
          stdout: 'AI_Stro_Pixel_API35\nPixel_7_Pro\n',
          stderr: '',
          stdoutBuffer: Buffer.alloc(0),
        };
      }
      if (file.endsWith('adb.exe') && args[0] === 'devices') {
        return { stdout: ADB_DEVICES_FIXTURE, stderr: '', stdoutBuffer: Buffer.alloc(0) };
      }
      return { stdout: '', stderr: '', stdoutBuffer: Buffer.alloc(0) };
    });

    const status = await probeAndroidEmulatorEnv({
      userDataDir: 'C:\\Users\\dev\\AppData\\Roaming\\AI-Stro',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      platform: 'win32',
      runner,
      exists: target => existing.has(target),
    });

    expect(status.sdkPath).toBe(sdkRoot);
    expect(status.adbPath).toBe(`${sdkRoot}\\platform-tools\\adb.exe`);
    expect(status.emulatorPath).toBe(`${sdkRoot}\\emulator\\emulator.exe`);
    expect(status.avdManagerPath).toBe(`${sdkRoot}\\cmdline-tools\\latest\\bin\\avdmanager.bat`);
    expect(status.emulatorInstalled).toBe(true);
    expect(status.avds).toEqual(['AI_Stro_Pixel_API35', 'Pixel_7_Pro']);
    expect(status.devices).toHaveLength(3);
    expect(status.usbDebuggingGuide).toEqual(USB_DEBUGGING_GUIDE);
    expect(status.usbDebuggingGuide).toHaveLength(3);
  });

  it('installAndroidEmulator가 sdkmanager와 avdmanager를 순차 호출하고 진행 상황을 보고한다', async () => {
    const sdkRoot = 'C:\\Sdk';
    const sdkMgr = `${sdkRoot}\\cmdline-tools\\latest\\bin\\sdkmanager.bat`;
    const avdMgr = `${sdkRoot}\\cmdline-tools\\latest\\bin\\avdmanager.bat`;
    const steps: string[] = [];

    const runner = vi.fn<CommandRunner>(async () => ({
      stdout: 'done',
      stderr: '',
      stdoutBuffer: Buffer.from('done'),
    }));

    const result = await installAndroidEmulator({
      sdkPath: sdkRoot,
      onProgress: p => steps.push(p.step),
      runner,
      platform: 'win32',
      exists: p => p === sdkMgr || p === avdMgr,
      env: {},
    });

    expect(result).toEqual({
      sdkPath: sdkRoot,
      avdName: DEFAULT_AVD_NAME,
      systemImage: DEFAULT_SYSTEM_IMAGE,
    });
    expect(steps).toEqual(['licenses', 'install', 'avd', 'done']);
    expect(runner).toHaveBeenNthCalledWith(
      2,
      sdkMgr,
      [`--sdk_root=${sdkRoot}`, 'emulator', DEFAULT_SYSTEM_IMAGE],
      expect.any(Object),
    );
    expect(runner).toHaveBeenNthCalledWith(
      3,
      avdMgr,
      ['create', 'avd', '--force', '-n', DEFAULT_AVD_NAME, '-k', DEFAULT_SYSTEM_IMAGE, '-d', 'pixel_7'],
      expect.any(Object),
    );

    await expect(installAndroidEmulator({
      sdkPath: sdkRoot,
      avdName: 'bad name; rm',
      runner,
      platform: 'win32',
      exists: () => true,
      env: {},
    })).rejects.toThrow(/AVD 이름/);
  });

  it('startAndroidAvd와 stopAndroidEmulator가 인자·에뮬레이터 전용 경계를 검증한다', async () => {
    const spawner = vi.fn<DetachedSpawner>(() => ({ pid: 4242 }));
    const started = startAndroidAvd({
      emulatorPath: 'C:\\Sdk\\emulator\\emulator.exe',
      avdName: 'AI_Stro_Pixel_API35',
      spawner,
      env: {},
    });
    expect(started).toEqual({ avdName: 'AI_Stro_Pixel_API35', pid: 4242, headless: false });
    expect(spawner).toHaveBeenCalledWith(
      'C:\\Sdk\\emulator\\emulator.exe',
      ['-avd', 'AI_Stro_Pixel_API35', '-no-snapshot-load'],
      expect.any(Object),
    );

    expect(() => startAndroidAvd({
      emulatorPath: 'C:\\Sdk\\emulator\\emulator.exe',
      avdName: '-evil-flag',
      spawner,
      env: {},
    })).toThrow(/AVD 이름/);

    const runner = vi.fn<CommandRunner>(async () => ({ stdout: 'OK', stderr: '', stdoutBuffer: Buffer.from('OK') }));
    await expect(stopAndroidEmulator({
      adbPath: 'adb',
      serial: 'emulator-5554',
      runner,
      env: {},
    })).resolves.toEqual({ ok: true, serial: 'emulator-5554' });
    expect(runner).toHaveBeenCalledWith('adb', ['-s', 'emulator-5554', 'emu', 'kill'], expect.any(Object));

    await expect(stopAndroidEmulator({
      adbPath: 'adb',
      serial: 'R3CT123456',
      runner,
      env: {},
    })).rejects.toThrow(/USB 실기기/);
  });
});

describe('REQ-3: ai_stro_android_emulator 내장 MCP 보안 및 프로토콜 검증', () => {
  const createMockRunner = () => vi.fn<CommandRunner>(async (_file, args) => {
    if (args[0] === 'devices') {
      return { stdout: ADB_DEVICES_FIXTURE, stderr: '', stdoutBuffer: Buffer.from(ADB_DEVICES_FIXTURE) };
    }
    if (args.includes('screencap')) {
      return { stdout: '', stderr: '', stdoutBuffer: PNG_BYTES };
    }
    if (args.includes('uiautomator')) {
      return {
        stdout: '<?xml version="1.0"?><hierarchy><node text="Login" /></hierarchy>',
        stderr: '',
        stdoutBuffer: Buffer.alloc(0),
      };
    }
    if (args.includes('logcat')) {
      const log = 'I/Auth: Bearer supersecret_token_value_12345\nI/UI: clicked login';
      return { stdout: log, stderr: '', stdoutBuffer: Buffer.from(log) };
    }
    return { stdout: '', stderr: '', stdoutBuffer: Buffer.alloc(0) };
  });

  it('initialize 이전 tools/call 호출을 -32002 에러로 차단한다', async () => {
    const runner = createMockRunner();
    const responses = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'emulator_list', arguments: {} } },
      ],
      {},
      runner,
    );

    expect(responses).toHaveLength(1);
    expect(responses[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32002, message: 'initialize 이후에만 도구를 호출할 수 있습니다.' },
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('emulator_list에서 USB 실기기를 완전히 숨기고, USB 시리얼 대상 모든 도구 호출을 100% 거부한다', async () => {
    const runner = createMockRunner();
    const responses = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'emulator_list', arguments: {} } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'emulator_tap', arguments: { serial: 'R3CT123456', x: 10, y: 20 } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'emulator_screenshot', arguments: { serial: 'R3CT123456' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'emulator_logcat', arguments: { serial: 'R3CT123456', lines: 20 } } },
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'emulator_ui_dump', arguments: { serial: 'R3CT123456' } } },
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'emulator_text', arguments: { serial: 'R3CT123456', text: 'abc' } } },
      ],
      {},
      runner,
    );

    // tools/list 6종 확인
    const listRes = responses[1]?.result as { tools: Array<{ name: string }> };
    expect(listRes.tools.map(t => t.name)).toEqual([
      'emulator_list',
      'emulator_screenshot',
      'emulator_ui_dump',
      'emulator_tap',
      'emulator_text',
      'emulator_logcat',
    ]);

    // emulator_list 결과에 R3CT123456(USB 실기기)이 전혀 없어야 함
    const emuListRes = responses[2]?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(emuListRes.isError).toBe(false);
    const parsedList = JSON.parse(emuListRes.content[0]?.text ?? '{}') as { emulators: Array<{ serial: string }> };
    expect(parsedList.emulators.map(e => e.serial)).toEqual(['emulator-5554', 'emulator-5556']);
    expect(emuListRes.content[0]?.text).not.toContain('R3CT123456');

    // USB 실기기 대상 호출 5건 모두 거부(isError: true) 및 adb 실행 안 됨
    for (const idx of [3, 4, 5, 6, 7]) {
      const res = responses[idx]?.result as { isError: boolean; content: Array<{ text: string }> };
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text).toContain('USB 실기기');
    }
    // runner는 emulator_list의 `adb devices -l` 딱 1번만 호출되었어야 함
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('emulator-5554 대상 도구 호출과 logcat 비밀 마스킹이 정상 동작한다', async () => {
    const runner = createMockRunner();
    const responses = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'emulator_screenshot', arguments: { serial: 'emulator-5554' } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'emulator_ui_dump', arguments: { serial: 'emulator-5554' } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'emulator_tap', arguments: { serial: 'emulator-5554', x: 150, y: 300 } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'emulator_text', arguments: { serial: 'emulator-5554', text: 'test user' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'emulator_logcat', arguments: { serial: 'emulator-5554', lines: 50 } } },
      ],
      {},
      runner,
    );

    const shotRes = responses[1]?.result as { isError: boolean; content: Array<{ type: string; data?: string; mimeType?: string }> };
    expect(shotRes.isError).toBe(false);
    expect(shotRes.content[0]).toEqual({ type: 'image', data: PNG_BYTES.toString('base64'), mimeType: 'image/png' });

    const dumpRes = responses[2]?.result as { isError: boolean; content: Array<{ text: string }> };
    expect(dumpRes.isError).toBe(false);
    expect(dumpRes.content[0]?.text).toContain('<hierarchy>');

    const tapRes = responses[3]?.result as { isError: boolean };
    expect(tapRes.isError).toBe(false);

    const textRes = responses[4]?.result as { isError: boolean };
    expect(textRes.isError).toBe(false);

    const logRes = responses[5]?.result as { isError: boolean; content: Array<{ text: string }> };
    expect(logRes.isError).toBe(false);
    expect(logRes.content[0]?.text).toContain('Bearer [REDACTED]');
    expect(logRes.content[0]?.text).not.toContain('supersecret_token_value_12345');
  });

  it('AISTRO_ESTOP_FILE이 존재하면 모든 MCP 도구 호출과 adb 실행을 즉시 차단한다', async () => {
    const estopPath = createTempEstopFile();
    const runner = createMockRunner();
    const env = { [ANDROID_ESTOP_ENV]: estopPath };

    const responses = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'emulator_list', arguments: {} } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'emulator_tap', arguments: { serial: 'emulator-5554', x: 10, y: 10 } } },
      ],
      env,
      runner,
    );

    const r1 = responses[1]?.result as { isError: boolean; content: Array<{ text: string }> };
    const r2 = responses[2]?.result as { isError: boolean; content: Array<{ text: string }> };
    expect(r1.isError).toBe(true);
    expect(r1.content[0]?.text).toContain('E-STOP');
    expect(r2.isError).toBe(true);
    expect(r2.content[0]?.text).toContain('E-STOP');
    expect(runner).not.toHaveBeenCalled();

    // 직접 함수 호출도 E-STOP 차단 확인
    await expect(listAdbDevices('adb', runner, env)).rejects.toThrow(/E-STOP/);
  });
});
