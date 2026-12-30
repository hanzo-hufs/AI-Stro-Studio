/**
 * TASK-505 REQ-2: 인앱 선택적 Android 빌드 도구 엔진 공개 타입.
 * 계약 타입(`AndroidToolchainStatus` · `AndroidBuildProgressPayload`)은 C-02 3.13.0 정본을 재사용한다.
 */
export type {
  AndroidBuildPhase,
  AndroidBuildProgressPayload,
  AndroidToolchainStatus,
} from '../../../contracts/ipc-channels';

/** 설치된 Android 빌드 도구의 디스크 경로(내부·테스트 공용). */
export interface AndroidToolchainPaths {
  readonly root: string;
  readonly jdkDir: string;
  readonly sdkDir: string;
  readonly stateFile: string;
  readonly downloadsDir: string;
}

export interface AndroidBuildState {
  readonly lastApkPath: string | null;
  readonly lastBuiltAt: string | null;
  readonly lastError: string | null;
}

export interface AndroidRunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly input?: string;
  readonly timeoutMs?: number;
}

export interface AndroidRunResult {
  readonly stdout: string;
  readonly stderr: string;
}

/** 셸 없이(`shell: false`) 외부 명령을 실행하는 테스트 주입용 실행기. */
export type AndroidCommandRunner = (
  file: string,
  args: readonly string[],
  options?: AndroidRunOptions,
) => Promise<AndroidRunResult>;

/** 공식 호스트 검증을 거친 HTTPS 파일 다운로더(테스트 주입용). */
export type AndroidFileDownloader = (
  url: string,
  destFile: string,
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void,
) => Promise<void>;

export type AndroidProgressFn = (progress: {
  readonly phase: import('../../../contracts/ipc-channels').AndroidBuildPhase;
  readonly percent: number;
  readonly message: string;
}) => void;

/** 다운로드 허용 호스트 화이트리스트(리다이렉트 대상도 매 홉 재검증). */
export const ANDROID_DOWNLOAD_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'api.adoptium.net',
  'github.com',
  'objects.githubusercontent.com',
  'dl.google.com',
]);

export const JDK_DOWNLOAD_URL =
  'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse';
export const ANDROID_CMDLINE_TOOLS_URL =
  'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip';

export const ANDROID_SDK_PACKAGES: readonly string[] = [
  'platform-tools',
  'platforms;android-35',
  'build-tools;35.0.0',
];

export const ESTIMATED_DOWNLOAD_MB = 450;
