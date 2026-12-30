import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANDROID_ESTOP_ENV,
  ANDROID_KEYCODE_APP_SWITCH,
  ANDROID_KEYCODE_BACK,
  ANDROID_KEYCODE_HOME,
  ANDROID_KEYCODE_POWER,
  SCRCPY_CONTROL_TYPE_INJECT_KEYCODE,
  SCRCPY_CONTROL_TYPE_INJECT_SCROLL_EVENT,
  SCRCPY_CONTROL_TYPE_INJECT_TEXT,
  SCRCPY_CONTROL_TYPE_INJECT_TOUCH_EVENT,
  SCRCPY_CONTROL_TYPE_ROTATE_DEVICE,
  SCRCPY_MAX_FRAME_BYTES,
  SCRCPY_SERVER_DOWNLOAD_URL,
  SCRCPY_SERVER_VERSION,
  createScrcpyMirrorSession,
  createScrcpyVideoStreamParser,
  encodeScrcpyControlMessage,
  inspectLocalApk,
  installScrcpyServer,
  parseAapt2Badging,
  probeScrcpyServer,
  startScreencapFallbackLoop,
  validateScrcpyDownloadUrl,
  type CommandRunner,
  type ScrcpyCodecMeta,
  type ScrcpyFileDownloader,
  type ScrcpyMirrorSessionState,
  type ScrcpyProcessSpawner,
  type ScrcpyVideoFrame,
} from '../../src/main/android-emulator/index.js';

const tempDirs: string[] = [];
const openServers: net.Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempEstopFile(): string {
  const dir = createTempDir('aistro-v201-estop-');
  const estopPath = path.join(dir, 'ESTOP');
  writeFileSync(estopPath, 'STOP', 'utf8');
  return estopPath;
}

/** 외부 의존성 없이 Store(method=0) 최소 유효 ZIP 버퍼를 조립한다. */
function buildMinimalZip(entries: ReadonlyArray<{ readonly name: string; readonly content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const localHeader = Buffer.alloc(30 + nameBuf.byteLength);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // method: store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(0, 14); // crc32 (metadata scan does not verify crc)
    localHeader.writeUInt32LE(entry.content.byteLength, 18);
    localHeader.writeUInt32LE(entry.content.byteLength, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBuf.byteLength);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(entry.content.byteLength, 20);
    centralHeader.writeUInt32LE(entry.content.byteLength, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, entry.content);
    centralParts.push(centralHeader);
    offset += localHeader.byteLength + entry.content.byteLength;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildScrcpyVideoHeader(deviceName: string, codecId: number, width: number, height: number): Buffer {
  const dummy = Buffer.from([0x00]);
  const nameBuf = Buffer.alloc(64);
  Buffer.from(deviceName, 'utf8').copy(nameBuf, 0, 0, 64);
  const codecMeta = Buffer.alloc(12);
  codecMeta.writeUInt32BE(codecId, 0);
  codecMeta.writeUInt32BE(width, 4);
  codecMeta.writeUInt32BE(height, 8);
  return Buffer.concat([dummy, nameBuf, codecMeta]);
}

function buildScrcpyFramePacket(ptsAndFlags: bigint, payload: Buffer): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ptsAndFlags, 0);
  header.writeUInt32BE(payload.byteLength, 8);
  return Buffer.concat([header, payload]);
}

describe('REQ-1: scrcpy-server 다운로드 화이트리스트 · 설치/탐지 · H.264 프레이머 · 제어 패킷', () => {
  it('scrcpy 다운로드 URL 화이트리스트가 허용 호스트만 통과시키고 HTTP·사설망·비허용 호스트·자격증명을 차단한다', () => {
    expect(validateScrcpyDownloadUrl(SCRCPY_SERVER_DOWNLOAD_URL).hostname).toBe('github.com');
    expect(validateScrcpyDownloadUrl('https://objects.githubusercontent.com/some/path').hostname).toBe('objects.githubusercontent.com');
    expect(validateScrcpyDownloadUrl('https://release-assets.githubusercontent.com/some/path').hostname).toBe('release-assets.githubusercontent.com');

    expect(() => validateScrcpyDownloadUrl('http://github.com/Genymobile/scrcpy')).toThrow(/HTTPS/);
    expect(() => validateScrcpyDownloadUrl('https://evil.example.com/scrcpy-server')).toThrow(/허용되지 않은/);
    expect(() => validateScrcpyDownloadUrl('https://127.0.0.1/scrcpy-server')).toThrow(/사설망/);
    expect(() => validateScrcpyDownloadUrl('https://localhost/scrcpy-server')).toThrow(/사설망/);
    expect(() => validateScrcpyDownloadUrl('https://192.168.1.10/scrcpy-server')).toThrow(/사설망/);
    expect(() => validateScrcpyDownloadUrl('https://user:pass@github.com/file')).toThrow(/자격 증명/);
    expect(() => validateScrcpyDownloadUrl('https://github.com:8443/file')).toThrow(/포트/);
  });

  it('probeScrcpyServer와 installScrcpyServer가 DI 다운로더·SHA-256·원자적 교체·E-STOP을 검증한다', async () => {
    const userDataDir = createTempDir('aistro-scrcpy-dir-');
    const before = probeScrcpyServer(userDataDir);
    expect(before).toEqual({
      installed: false,
      version: SCRCPY_SERVER_VERSION,
      serverPath: null,
      fileSizeBytes: 0,
    });

    const fakePayload = Buffer.from('PK\x03\x04fake-scrcpy-server-jar-v3.1');
    const expectedHash = createHash('sha256').update(fakePayload).digest('hex');

    const downloader = vi.fn<ScrcpyFileDownloader>(async (_url, destFile) => {
      writeFileSync(destFile, fakePayload);
    });

    const installed = await installScrcpyServer({
      userDataDir,
      downloader,
      expectedSha256: expectedHash,
      env: {},
    });
    expect(installed.installed).toBe(true);
    expect(installed.version).toBe(SCRCPY_SERVER_VERSION);
    expect(installed.fileSizeBytes).toBe(fakePayload.byteLength);
    expect(installed.serverPath).toContain(`scrcpy-server-v${SCRCPY_SERVER_VERSION}`);
    expect(downloader).toHaveBeenCalledTimes(1);

    // SHA-256 불일치 시 차단
    await expect(installScrcpyServer({
      userDataDir,
      downloader,
      expectedSha256: '0'.repeat(64),
      env: {},
    })).rejects.toThrow(/SHA-256/);

    // E-STOP 활성 시 즉시 차단
    const estopPath = createTempEstopFile();
    await expect(installScrcpyServer({
      userDataDir,
      downloader,
      env: { [ANDROID_ESTOP_ENV]: estopPath },
    })).rejects.toThrow(/E-STOP/);
  });

  it('createScrcpyVideoStreamParser가 분할 청크에서도 codec meta와 config/keyframe/delta NAL을 정확히 조립하고 8MB 초과를 차단한다', () => {
    const metas: ScrcpyCodecMeta[] = [];
    const frames: ScrcpyVideoFrame[] = [];
    const parser = createScrcpyVideoStreamParser({
      onCodecMeta: meta => metas.push(meta),
      onFrame: frame => frames.push(frame),
    });

    const configNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1e]);
    const keyNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0x99]);
    const deltaNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x02]);

    const fullStream = Buffer.concat([
      buildScrcpyVideoHeader('Pixel_7_Pro', 0x68323634, 1080, 2400),
      buildScrcpyFramePacket(1n << 63n, configNal),
      buildScrcpyFramePacket((1n << 62n) | 16_666n, keyNal),
      buildScrcpyFramePacket(33_333n, deltaNal),
    ]);

    // 7바이트씩 잘게 쪼개서 partial chunk 조립 검증
    for (let i = 0; i < fullStream.byteLength; i += 7) {
      parser.push(fullStream.subarray(i, Math.min(i + 7, fullStream.byteLength)));
    }

    expect(metas).toEqual([{
      deviceName: 'Pixel_7_Pro',
      codecId: 0x68323634,
      width: 1080,
      height: 2400,
    }]);
    expect(frames).toEqual([
      { kind: 'config', ptsUs: 0, width: 1080, height: 2400, dataBase64: configNal.toString('base64') },
      { kind: 'keyframe', ptsUs: 16_666, width: 1080, height: 2400, dataBase64: keyNal.toString('base64') },
      { kind: 'delta', ptsUs: 33_333, width: 1080, height: 2400, dataBase64: deltaNal.toString('base64') },
    ]);

    // 8MB 초과 비정상 패킷 차단
    const oversizedHeader = Buffer.alloc(12);
    oversizedHeader.writeBigUInt64BE(50_000n, 0);
    oversizedHeader.writeUInt32BE(SCRCPY_MAX_FRAME_BYTES + 1, 8);
    expect(() => parser.push(oversizedHeader)).toThrow(/상한/);
  });

  it('encodeScrcpyControlMessage가 touch/scroll/keycode/text/rotate 바이너리 패킷을 정확히 인코딩한다', () => {
    expect(ANDROID_KEYCODE_HOME).toBe(3);
    expect(ANDROID_KEYCODE_BACK).toBe(4);
    expect(ANDROID_KEYCODE_POWER).toBe(26);
    expect(ANDROID_KEYCODE_APP_SWITCH).toBe(187);

    // touch (32B)
    const touchDown = encodeScrcpyControlMessage({
      type: 'touch', action: 'down', x: 540, y: 1200, width: 1080, height: 2400,
    });
    expect(touchDown.byteLength).toBe(32);
    expect(touchDown.readUInt8(0)).toBe(SCRCPY_CONTROL_TYPE_INJECT_TOUCH_EVENT);
    expect(touchDown.readUInt8(1)).toBe(0);
    expect(touchDown.readBigInt64BE(2)).toBe(-1n);
    expect(touchDown.readInt32BE(10)).toBe(540);
    expect(touchDown.readInt32BE(14)).toBe(1200);
    expect(touchDown.readUInt16BE(18)).toBe(1080);
    expect(touchDown.readUInt16BE(20)).toBe(2400);
    expect(touchDown.readUInt16BE(22)).toBe(0xffff);

    const touchUp = encodeScrcpyControlMessage({
      type: 'touch', action: 'up', x: 540, y: 1200, width: 1080, height: 2400,
    });
    expect(touchUp.readUInt8(1)).toBe(1);
    expect(touchUp.readUInt16BE(22)).toBe(0);

    // scroll (21B)
    const scroll = encodeScrcpyControlMessage({
      type: 'scroll', x: 300, y: 600, width: 1080, height: 2400, hScroll: 0.5, vScroll: -1,
    });
    expect(scroll.byteLength).toBe(21);
    expect(scroll.readUInt8(0)).toBe(SCRCPY_CONTROL_TYPE_INJECT_SCROLL_EVENT);
    expect(scroll.readInt32BE(1)).toBe(300);
    expect(scroll.readInt32BE(5)).toBe(600);
    expect(scroll.readUInt16BE(9)).toBe(1080);
    expect(scroll.readUInt16BE(11)).toBe(2400);
    expect(scroll.readInt16BE(13)).toBe(Math.round(0.5 * 0x7fff));
    expect(scroll.readInt16BE(15)).toBe(-0x7fff);

    // keycode (14B)
    const keycode = encodeScrcpyControlMessage({
      type: 'keycode', action: 'down', keycode: ANDROID_KEYCODE_BACK, metaState: 1,
    });
    expect(keycode.byteLength).toBe(14);
    expect(keycode.readUInt8(0)).toBe(SCRCPY_CONTROL_TYPE_INJECT_KEYCODE);
    expect(keycode.readUInt8(1)).toBe(0);
    expect(keycode.readUInt32BE(2)).toBe(ANDROID_KEYCODE_BACK);
    expect(keycode.readUInt32BE(10)).toBe(1);

    // text (제어문자 필터링 + 256자 상한)
    const textPkt = encodeScrcpyControlMessage({
      type: 'text', text: `hello\x00\n\tworld${'a'.repeat(300)}`,
    });
    expect(textPkt.readUInt8(0)).toBe(SCRCPY_CONTROL_TYPE_INJECT_TEXT);
    const decodedText = textPkt.subarray(5).toString('utf8');
    expect(decodedText.length).toBe(256);
    expect(decodedText.startsWith('helloworld')).toBe(true);
    expect(textPkt.readUInt32BE(1)).toBe(Buffer.byteLength(decodedText, 'utf8'));

    expect(() => encodeScrcpyControlMessage({ type: 'text', text: '\x00\x0a' })).toThrow(/비어 있습니다/);

    // rotate (1B)
    const rotate = encodeScrcpyControlMessage({ type: 'rotate' });
    expect(rotate.equals(Buffer.from([SCRCPY_CONTROL_TYPE_ROTATE_DEVICE]))).toBe(true);
  });

  it('실제 루프백 TCP 서버(127.0.0.1:0)로 createScrcpyMirrorSession E2E 스트리밍·제어·stop 정리 및 E-STOP 차단을 검증한다', async () => {
    const receivedControlChunks: Buffer[] = [];
    let controlResolve: (() => void) | null = null;
    const controlReceived = new Promise<void>((resolve) => { controlResolve = resolve; });

    const keyNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0xaa, 0xbb]);
    let connCount = 0;

    const server = net.createServer((socket) => {
      connCount += 1;
      if (connCount === 1) {
        // 첫 번째 소켓: 비디오 스트림 송신
        const header = buildScrcpyVideoHeader('Galaxy_S24', 0x68323634, 720, 1600);
        const pkt = buildScrcpyFramePacket((1n << 62n) | 10_000n, keyNal);
        socket.write(Buffer.concat([header, pkt]));
      } else {
        // 두 번째 소켓: 제어 패킷 수신
        socket.on('data', (chunk) => {
          receivedControlChunks.push(Buffer.from(chunk));
          controlResolve?.();
        });
      }
    });
    openServers.push(server);

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('루프백 포트 할당 실패');

    const adbCalls: string[][] = [];
    const runner = vi.fn<CommandRunner>(async (_file, args) => {
      adbCalls.push([...args]);
      return { stdout: 'ok', stderr: '', stdoutBuffer: Buffer.from('ok') };
    });

    const killFn = vi.fn(() => true);
    const spawner = vi.fn<ScrcpyProcessSpawner>(() => ({ pid: 9999, kill: killFn }));

    const frames: ScrcpyVideoFrame[] = [];
    const states: ScrcpyMirrorSessionState[] = [];
    let frameResolve: (() => void) | null = null;
    const frameReceived = new Promise<void>((resolve) => { frameResolve = resolve; });

    const session = createScrcpyMirrorSession({
      serial: 'R3CT123456', // UI 전용: USB 실기기 + 에뮬레이터 모두 허용
      adbPath: 'C:\\Sdk\\platform-tools\\adb.exe',
      serverPath: 'C:\\Users\\dev\\scrcpy-server-v3.1',
      tcpHost: '127.0.0.1',
      tcpPort: addr.port,
      runner,
      spawner,
      env: {},
      onFrame: (frame) => {
        frames.push(frame);
        frameResolve?.();
      },
      onState: state => states.push(state),
    });

    const started = await session.start();
    expect(started.port).toBe(addr.port);
    expect(session.isRunning()).toBe(true);

    await frameReceived;
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({
      kind: 'keyframe',
      ptsUs: 10_000,
      width: 720,
      height: 1600,
      dataBase64: keyNal.toString('base64'),
    });

    session.sendControl({ type: 'rotate' });
    await controlReceived;
    expect(Buffer.concat(receivedControlChunks).equals(Buffer.from([SCRCPY_CONTROL_TYPE_ROTATE_DEVICE]))).toBe(true);

    await session.stop();
    expect(session.isRunning()).toBe(false);
    expect(killFn).toHaveBeenCalledTimes(1);
    expect(adbCalls.some(args => args.includes('push'))).toBe(true);
    expect(adbCalls.some(args => args.includes('forward') && !args.includes('--remove'))).toBe(true);
    expect(adbCalls.some(args => args.includes('forward') && args.includes('--remove'))).toBe(true);
    expect(states.map(s => s.status)).toEqual(['starting', 'streaming', 'stopped']);

    // E-STOP 활성 시 세션 생성 즉시 차단
    const estopPath = createTempEstopFile();
    expect(() => createScrcpyMirrorSession({
      serial: 'emulator-5554',
      adbPath: 'adb',
      serverPath: 'C:\\scrcpy-server-v3.1',
      onFrame: () => undefined,
      env: { [ANDROID_ESTOP_ENV]: estopPath },
    })).toThrow(/E-STOP/);
  });

  it('adb forward가 서버 기동 전 빈 EOF로 연결을 끊어도 더미 바이트 수신까지 재시도해 스트림을 정상 연결한다', async () => {
    const keyNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x11, 0x22]);
    let connCount = 0;
    let controlResolve: (() => void) | null = null;
    const controlReceived = new Promise<void>((resolve) => { controlResolve = resolve; });

    const server = net.createServer((socket) => {
      connCount += 1;
      if (connCount <= 2) {
        // adb forward가 기기 내 scrcpy-server 기동 전 TCP 수락 직후 EOF로 닫는 실제 현상 재현
        socket.end();
        return;
      }
      if (connCount === 3) {
        const header = buildScrcpyVideoHeader('SM_S948N', 0x68323634, 1080, 2340);
        const pkt = buildScrcpyFramePacket((1n << 62n) | 20_000n, keyNal);
        socket.write(Buffer.concat([header, pkt]));
      } else {
        socket.on('data', () => controlResolve?.());
      }
    });
    openServers.push(server);

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('루프백 포트 할당 실패');

    const frames: ScrcpyVideoFrame[] = [];
    let frameResolve: (() => void) | null = null;
    const frameReceived = new Promise<void>((resolve) => { frameResolve = resolve; });

    const session = createScrcpyMirrorSession({
      serial: 'FAKE00DEVICE01',
      adbPath: 'C:\\Sdk\\platform-tools\\adb.exe',
      serverPath: 'C:\\Users\\dev\\scrcpy-server-v3.1',
      tcpHost: '127.0.0.1',
      tcpPort: addr.port,
      connectRetries: 5,
      connectRetryDelayMs: 20,
      runner: vi.fn<CommandRunner>(async () => ({ stdout: 'ok', stderr: '', stdoutBuffer: Buffer.from('ok') })),
      spawner: vi.fn<ScrcpyProcessSpawner>(() => ({ pid: 8888, kill: vi.fn(() => true) })),
      env: {},
      onFrame: (frame) => {
        frames.push(frame);
        frameResolve?.();
      },
    });

    try {
      await session.start();
      await frameReceived;
      session.sendControl({ type: 'rotate' });
      await controlReceived;
      expect(connCount).toBe(4); // EOF 2회 + video 1회 + control 1회
      expect(frames).toHaveLength(1);
      expect(frames[0]?.width).toBe(1080);
    } finally {
      await session.stop();
    }
  });

  it('startScreencapFallbackLoop가 PNG 폴백 프레임을 방출하고 stop()으로 정리한다', async () => {
    const pngBuf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0);
    pngBuf.writeUInt32BE(13, 8);
    pngBuf.write('IHDR', 12, 'ascii');
    pngBuf.writeUInt32BE(1080, 16);
    pngBuf.writeUInt32BE(2400, 20);

    const runner = vi.fn<CommandRunner>(async () => ({
      stdout: '',
      stderr: '',
      stdoutBuffer: pngBuf,
    }));

    let gotFrame: ScrcpyVideoFrame | null = null;
    const done = new Promise<void>((resolve) => {
      const handle = startScreencapFallbackLoop({
        serial: 'emulator-5554',
        adbPath: 'adb',
        intervalMs: 1000,
        runner,
        env: {},
        onFrame: (frame) => {
          gotFrame = frame;
          handle.stop();
          resolve();
        },
      });
    });

    await done;
    expect(gotFrame).not.toBeNull();
    expect(gotFrame!.kind).toBe('png-fallback');
    expect(gotFrame!.width).toBe(1080);
    expect(gotFrame!.height).toBe(2400);
    expect(gotFrame!.dataBase64).toBe(pngBuf.toString('base64'));
  });
});

describe('REQ-2: .apk 메타데이터 인스펙터 (ZIP 스캔 · SHA-256 · aapt2 파싱)', () => {
  it('최소 유효 APK(ZIP)에서 엔트리·구성요소·SHA-256과 모의 aapt2 badging 메타를 정확히 추출한다', async () => {
    const workDir = createTempDir('aistro-apk-inspect-');
    const apkPath = path.join(workDir, 'sample-debug.apk');
    const sdkDir = path.join(workDir, 'sdk');
    const buildToolsDir = path.join(sdkDir, 'build-tools', '35.0.0');
    mkdirSync(buildToolsDir, { recursive: true });
    const aapt2Exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
    const aapt2Path = path.join(buildToolsDir, aapt2Exe);
    writeFileSync(aapt2Path, 'fake-aapt2');

    const zipBuf = buildMinimalZip([
      { name: 'AndroidManifest.xml', content: Buffer.from('<manifest/>') },
      { name: 'classes.dex', content: Buffer.from('dex\n035\0') },
      { name: 'assets/public/index.html', content: Buffer.from('<html></html>') },
      { name: 'resources.arsc', content: Buffer.from([1, 2, 3, 4]) },
    ]);
    writeFileSync(apkPath, zipBuf);
    const expectedSha256 = createHash('sha256').update(zipBuf).digest('hex');

    const badgingStdout = [
      "package: name='com.aistro.demo' versionCode='42' versionName='2.0.1' platformBuildVersionName='15'",
      "sdkVersion:'24'",
      "targetSdkVersion:'35'",
      "application-label:'AI-Stro Demo'",
    ].join('\n');

    const runner = vi.fn<CommandRunner>(async () => ({
      stdout: badgingStdout,
      stderr: '',
      stdoutBuffer: Buffer.from(badgingStdout),
    }));

    const result = await inspectLocalApk({
      apkPath,
      sdkPath: sdkDir,
      runner,
      env: {},
    });

    expect(result).toEqual({
      apkPath,
      fileName: 'sample-debug.apk',
      fileSizeBytes: zipBuf.byteLength,
      sha256: expectedSha256,
      entryCount: 4,
      hasManifest: true,
      hasDex: true,
      hasCapacitorWeb: true,
      packageName: 'com.aistro.demo',
      versionName: '2.0.1',
      versionCode: '42',
      appLabel: 'AI-Stro Demo',
      minSdkVersion: '24',
      targetSdkVersion: '35',
      aapt2Used: true,
    });
    expect(runner).toHaveBeenCalledWith(
      aapt2Path,
      ['dump', 'badging', apkPath],
      expect.objectContaining({ timeoutMs: 5_000 }),
    );
  });

  it('aapt2가 없거나 실패해도 ZIP 메타데이터와 SHA-256을 정상 반환한다', async () => {
    const workDir = createTempDir('aistro-apk-noaapt-');
    const apkPath = path.join(workDir, 'plain.apk');
    const zipBuf = buildMinimalZip([
      { name: 'AndroidManifest.xml', content: Buffer.from('m') },
      { name: 'classes.dex', content: Buffer.from('d') },
    ]);
    writeFileSync(apkPath, zipBuf);

    const failingRunner = vi.fn<CommandRunner>(async () => {
      throw new Error('aapt2 failed');
    });

    const res = await inspectLocalApk({
      apkPath,
      sdkPath: null,
      runner: failingRunner,
      env: {},
    });
    expect(res.entryCount).toBe(2);
    expect(res.hasManifest).toBe(true);
    expect(res.hasDex).toBe(true);
    expect(res.hasCapacitorWeb).toBe(false);
    expect(res.aapt2Used).toBe(false);
    expect(res.packageName).toBeNull();
    expect(failingRunner).not.toHaveBeenCalled();

    expect(parseAapt2Badging("package: name='com.foo.bar' versionCode='1' versionName='1.0'\napplication-label-ko:'테스트'")).toEqual({
      packageName: 'com.foo.bar',
      versionCode: '1',
      versionName: '1.0',
      appLabel: '테스트',
      minSdkVersion: null,
      targetSdkVersion: null,
    });
  });

  it('비-.apk 확장자, 경로 탈출(..), 손상된 ZIP, E-STOP을 즉시 거부한다', async () => {
    const workDir = createTempDir('aistro-apk-bad-');
    const badZipPath = path.join(workDir, 'corrupt.apk');
    writeFileSync(badZipPath, Buffer.from('this is not a zip file at all!'));

    await expect(inspectLocalApk({ apkPath: path.join(workDir, 'not-an-apk.zip'), env: {} }))
      .rejects.toThrow(/\.apk/);
    await expect(inspectLocalApk({ apkPath: '..\\outside.apk', env: {} }))
      .rejects.toThrow(/\.\./);
    await expect(inspectLocalApk({ apkPath: badZipPath, env: {} }))
      .rejects.toThrow(/EOCD/);

    const estopPath = createTempEstopFile();
    await expect(inspectLocalApk({
      apkPath: badZipPath,
      env: { [ANDROID_ESTOP_ENV]: estopPath },
    })).rejects.toThrow(/E-STOP/);
  });
});
