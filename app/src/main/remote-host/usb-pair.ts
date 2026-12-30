import {
  defaultCommandRunner,
  isValidAdbSerial,
  listAdbDevices,
} from '../android-emulator/adb.js';
import {
  AndroidEmulatorSecurityError,
  assertNotEstop,
  type CommandRunner,
} from '../android-emulator/types.js';
import type { RemoteHostBeginPairingOptions, RemoteHostPairingOffer } from './service.js';

/**
 * DEC-610(Q-403) REQ-2: 물리 USB 바로 연결.
 * `adb reverse` + `aistro://pair?d=<base64url>` 딥링크로 QR·OTP·Wi-Fi 없이 페어링을 시작한다.
 * 외부 npm 0 · `shell: false`(execFile) · 오류/로그에 `pairSecret`·딥링크 원문을 남기지 않는다.
 */

export const USB_PAIR_PACKAGE_IDS = ['com.aistro.tablet', 'studio.aistro.mobile'] as const;
export type UsbPairPackageId = (typeof USB_PAIR_PACKAGE_IDS)[number];

const ADB_TIMEOUT_MS = 15_000;

export interface UsbPairParams {
  readonly adbPath: string;
  /** 원격 호스트가 실제로 듣는 포트. `adb reverse`와 `u` 주소에 사용한다. */
  readonly port: number;
  readonly beginPairing: (options: RemoteHostBeginPairingOptions) => RemoteHostPairingOffer;
  readonly serial?: string;
  readonly packageId?: UsbPairPackageId;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface UsbPairResult {
  readonly ok: boolean;
  readonly serial?: string;
  readonly packageId?: string;
  readonly port?: number;
  readonly error?: string;
}

function fail(error: string): UsbPairResult {
  return { ok: false, error };
}

function isUsbPairPackageId(value: unknown): value is UsbPairPackageId {
  return typeof value === 'string' && (USB_PAIR_PACKAGE_IDS as readonly string[]).includes(value);
}

/** `pm list packages <id>` 출력에서 접두 일치(예: `.debug`)를 배제하고 정확히 같은 패키지만 설치로 본다. */
function isPackageListed(stdout: string, packageId: string): boolean {
  return stdout.split(/\r?\n/).some((line) => line.trim() === `package:${packageId}`);
}

export function buildUsbPairDeepLink(qrPayload: string): string {
  return `aistro://pair?d=${Buffer.from(qrPayload, 'utf8').toString('base64url')}`;
}

export async function runUsbPair(params: UsbPairParams): Promise<UsbPairResult> {
  const env = params.env ?? process.env;
  const runner = params.runner ?? defaultCommandRunner;
  const { adbPath, port } = params;

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return fail('원격 호스트 포트를 확인할 수 없습니다. 원격 호스트를 먼저 켜 주세요.');
  }
  if (params.serial !== undefined && !isValidAdbSerial(params.serial)) {
    return fail('유효하지 않은 USB 기기 시리얼입니다.');
  }
  if (params.packageId !== undefined && !isUsbPairPackageId(params.packageId)) {
    return fail('지원하지 않는 앱 패키지입니다.');
  }

  try {
    assertNotEstop(env);
    const connected = (await listAdbDevices(adbPath, runner, env))
      .filter((device) => device.state === 'device' && device.kind === 'usb-device');

    let serial: string;
    if (params.serial !== undefined) {
      if (!connected.some((device) => device.serial === params.serial)) {
        return fail('지정한 USB 기기를 찾을 수 없습니다. 케이블 연결과 USB 디버깅 허용을 확인하세요.');
      }
      serial = params.serial;
    } else if (connected.length === 0) {
      return fail('USB로 연결된 기기가 없습니다. 케이블 연결과 USB 디버깅 허용을 확인하세요.');
    } else if (connected.length > 1) {
      return fail('USB 기기가 2대 이상입니다. 기기를 하나만 연결하거나 시리얼을 지정하세요.');
    } else {
      serial = connected[0]!.serial;
    }

    const candidates: readonly UsbPairPackageId[] = params.packageId
      ? [params.packageId]
      : USB_PAIR_PACKAGE_IDS;
    let packageId: UsbPairPackageId | undefined;
    for (const candidate of candidates) {
      const listed = await runner(
        adbPath,
        ['-s', serial, 'shell', 'pm', 'list', 'packages', candidate],
        { timeoutMs: ADB_TIMEOUT_MS, env },
      );
      if (isPackageListed(listed.stdout, candidate)) {
        packageId = candidate;
        break;
      }
    }
    if (packageId === undefined) {
      return fail('기기에 AI-Stro 앱이 설치되어 있지 않습니다. 먼저 APK를 설치하세요.');
    }

    await runner(
      adbPath,
      ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`],
      { timeoutMs: ADB_TIMEOUT_MS, env },
    );

    const offer = params.beginPairing({ defaultTrustTier: 'trusted', usbUrl: `http://127.0.0.1:${port}` });
    const deepLink = buildUsbPairDeepLink(offer.qrPayload);
    // adb는 인자를 기기 셸로 다시 합쳐 실행하므로 `?`가 글롭되지 않게 작은따옴표로 감싼다(base64url에는 따옴표가 없다).
    await runner(
      adbPath,
      ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${deepLink}'`, packageId],
      { timeoutMs: ADB_TIMEOUT_MS, env },
    );

    return { ok: true, serial, packageId, port };
  } catch (error) {
    // execFile 오류 메시지에는 딥링크(페어링 시크릿 포함)가 담기므로 정적 문구만 반환한다.
    if (error instanceof AndroidEmulatorSecurityError) return fail(error.message);
    return fail('USB 바로 연결에 실패했습니다. 케이블·USB 디버깅 허용·앱 설치 상태를 확인하세요.');
  }
}
