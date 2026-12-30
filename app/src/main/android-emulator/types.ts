import { existsSync } from 'node:fs';

export const ANDROID_EMULATOR_MCP_SERVER_NAME = 'ai_stro_android_emulator';
export const ANDROID_ESTOP_ENV = 'AISTRO_ESTOP_FILE';
export const ANDROID_ADB_PATH_ENV = 'AISTRO_ANDROID_ADB_PATH';

export type AndroidDeviceKind = 'emulator' | 'usb-device';

export interface AndroidConnectedDevice {
  readonly serial: string;
  readonly state: string;
  readonly kind: AndroidDeviceKind;
  readonly model?: string;
  readonly product?: string;
  readonly device?: string;
}

export interface AndroidEmulatorEnvStatus {
  readonly sdkPath: string | null;
  readonly adbPath: string | null;
  readonly emulatorPath: string | null;
  readonly avdManagerPath: string | null;
  readonly emulatorInstalled: boolean;
  readonly avds: readonly string[];
  readonly devices: readonly AndroidConnectedDevice[];
  readonly usbDebuggingGuide: readonly string[];
}

export interface CommandRunOptions {
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly input?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly cwd?: string;
}

export interface CommandRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBuffer: Buffer;
}

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandRunResult>;

export interface DetachedSpawnOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly cwd?: string;
}

export interface DetachedSpawnResult {
  readonly pid?: number;
}

export type DetachedSpawner = (
  file: string,
  args: readonly string[],
  options?: DetachedSpawnOptions,
) => DetachedSpawnResult;

export class AndroidEmulatorSecurityError extends Error {
  constructor(
    readonly code: 'estop' | 'invalid-serial' | 'usb-device-forbidden' | 'invalid-argument',
    message: string,
  ) {
    super(message);
    this.name = 'AndroidEmulatorSecurityError';
  }
}

export function isEstopActive(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  const estopFile = env[ANDROID_ESTOP_ENV]?.trim();
  if (!estopFile) return false;
  return existsSync(estopFile);
}

export function assertNotEstop(env: Readonly<NodeJS.ProcessEnv> = process.env): void {
  if (isEstopActive(env)) {
    throw new AndroidEmulatorSecurityError(
      'estop',
      'E-STOP 비상 정지가 활성화되어 Android 에뮬레이터 및 adb 명령을 즉시 차단했습니다.',
    );
  }
}
