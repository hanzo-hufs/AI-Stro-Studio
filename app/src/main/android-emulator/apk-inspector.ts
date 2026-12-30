/**
 * TASK-521 REQ-2: 로컬 .apk 메타데이터 인스펙터.
 * 외부 npm 의존성 0 — Node 내장 버퍼 스캔으로 ZIP EOCD/Central Directory를 검증하고,
 * SDK의 aapt2가 존재하면 shell: false(5초 타임아웃)로 패키지·버전·앱 라벨을 추가 추출한다.
 */
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  CONTROL_CHAR_RE,
  defaultCommandRunner,
  validateLocalApkPath,
} from './adb.js';
import {
  AndroidEmulatorSecurityError,
  assertNotEstop,
  type CommandRunner,
} from './types.js';

export const MAX_INSPECT_APK_BYTES = 512 * 1024 * 1024;
const AAPT2_TIMEOUT_MS = 5_000;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_EOCD_MIN_BYTES = 22;
const ZIP_EOCD_MAX_SEARCH_BYTES = ZIP_EOCD_MIN_BYTES + 65_535;
const DEX_ENTRY_RE = /^classes\d*\.dex$/;

export interface ApkInspectResult {
  readonly apkPath: string;
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly entryCount: number;
  readonly hasManifest: boolean;
  readonly hasDex: boolean;
  readonly hasCapacitorWeb: boolean;
  readonly packageName: string | null;
  readonly versionName: string | null;
  readonly versionCode: string | null;
  readonly appLabel: string | null;
  readonly minSdkVersion: string | null;
  readonly targetSdkVersion: string | null;
  readonly aapt2Used: boolean;
}

export interface InspectLocalApkParams {
  readonly apkPath: string;
  readonly sdkPath?: string | null;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (targetPath: string) => boolean;
}

export interface Aapt2BadgingInfo {
  readonly packageName: string | null;
  readonly versionName: string | null;
  readonly versionCode: string | null;
  readonly appLabel: string | null;
  readonly minSdkVersion: string | null;
  readonly targetSdkVersion: string | null;
}

interface ApkZipSummary {
  readonly entryCount: number;
  readonly hasManifest: boolean;
  readonly hasDex: boolean;
  readonly hasCapacitorWeb: boolean;
}

function getPathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function scanApkZipStructure(filePath: string, fileSizeBytes: number): ApkZipSummary {
  if (fileSizeBytes < ZIP_EOCD_MIN_BYTES) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '유효한 ZIP/APK 파일이 아닙니다(크기 부족).');
  }
  const fd = openSync(filePath, 'r');
  try {
    const tailLen = Math.min(fileSizeBytes, ZIP_EOCD_MAX_SEARCH_BYTES);
    const tailOffset = fileSizeBytes - tailLen;
    const tailBuf = Buffer.alloc(tailLen);
    const readTail = readSync(fd, tailBuf, 0, tailLen, tailOffset);
    if (readTail < ZIP_EOCD_MIN_BYTES) {
      throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 꼬리 영역을 읽지 못했습니다.');
    }

    let eocdPos = -1;
    for (let i = readTail - ZIP_EOCD_MIN_BYTES; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === ZIP_EOCD_SIG) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) {
      throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 중앙 디렉터리(EOCD)를 찾을 수 없습니다.');
    }

    const entryCount = tailBuf.readUInt16LE(eocdPos + 10);
    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    if (cdOffset + cdSize > fileSizeBytes) {
      throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 중앙 디렉터리 범위가 손상되었습니다.');
    }

    const cdBuf = Buffer.alloc(cdSize);
    if (cdSize > 0) {
      const readCd = readSync(fd, cdBuf, 0, cdSize, cdOffset);
      if (readCd < cdSize) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 중앙 디렉터리를 완전히 읽지 못했습니다.');
      }
    }

    let hasManifest = false;
    let hasDex = false;
    let hasCapacitorWeb = false;
    let offset = 0;

    for (let idx = 0; idx < entryCount; idx += 1) {
      if (offset + 46 > cdBuf.byteLength || cdBuf.readUInt32LE(offset) !== ZIP_CD_SIG) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 중앙 디렉터리 항목이 손상되었습니다.');
      }
      const nameLen = cdBuf.readUInt16LE(offset + 28);
      const extraLen = cdBuf.readUInt16LE(offset + 30);
      const commentLen = cdBuf.readUInt16LE(offset + 32);
      if (offset + 46 + nameLen > cdBuf.byteLength) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'APK ZIP 항목 이름이 버퍼 범위를 초과했습니다.');
      }
      const entryName = cdBuf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8').replaceAll('\\', '/');
      if (entryName === 'AndroidManifest.xml') hasManifest = true;
      else if (DEX_ENTRY_RE.test(entryName)) hasDex = true;
      else if (entryName === 'assets/public/index.html') hasCapacitorWeb = true;

      offset += 46 + nameLen + extraLen + commentLen;
    }

    return { entryCount, hasManifest, hasDex, hasCapacitorWeb };
  } finally {
    closeSync(fd);
  }
}

function compareBuildToolsVersionsDesc(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).map(Number);
  const pb = b.split(/[^0-9]+/).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

/** SDK build-tools 하위에서 최신 버전의 aapt2 바이너리를 찾는다. */
export function findAapt2Binary(
  sdkPath: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
  exists: (targetPath: string) => boolean = existsSync,
): string | null {
  if (typeof sdkPath !== 'string' || !sdkPath.trim() || CONTROL_CHAR_RE.test(sdkPath)) {
    return null;
  }
  const trimmed = sdkPath.trim();
  if (trimmed.split(/[\\/]+/).includes('..')) {
    return null;
  }
  const p = getPathApi(platform);
  const exe = platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const buildToolsDir = p.join(trimmed, 'build-tools');
  if (!exists(buildToolsDir)) {
    return null;
  }
  let versions: string[];
  try {
    versions = readdirSync(buildToolsDir).sort(compareBuildToolsVersionsDesc);
  } catch {
    return null;
  }
  for (const version of versions) {
    const candidate = p.join(buildToolsDir, version, exe);
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** `aapt2 dump badging` 표준 출력을 파싱한다. */
export function parseAapt2Badging(stdout: string): Aapt2BadgingInfo {
  const pkgMatch = /^package:\s+name='([^']+)'/m.exec(stdout);
  const verCodeMatch = /^package:[^\r\n]*\bversionCode='([^']*)'/m.exec(stdout);
  const verNameMatch = /^package:[^\r\n]*\bversionName='([^']*)'/m.exec(stdout);
  const labelMatch =
    /^application-label:'([^']*)'/m.exec(stdout)
    ?? /^application-label-[^:]+:'([^']*)'/m.exec(stdout);
  const minSdkMatch = /^sdkVersion:'([^']+)'/m.exec(stdout);
  const targetSdkMatch = /^targetSdkVersion:'([^']+)'/m.exec(stdout);

  return {
    packageName: pkgMatch?.[1] || null,
    versionName: verNameMatch?.[1] || null,
    versionCode: verCodeMatch?.[1] || null,
    appLabel: labelMatch?.[1] || null,
    minSdkVersion: minSdkMatch?.[1] || null,
    targetSdkVersion: targetSdkMatch?.[1] || null,
  };
}

export async function inspectLocalApk(params: InspectLocalApkParams): Promise<ApkInspectResult> {
  const env = params.env ?? process.env;
  assertNotEstop(env);

  const safeApkPath = validateLocalApkPath(params.apkPath);
  const platform = params.platform ?? process.platform;
  const exists = params.exists ?? existsSync;
  const runner = params.runner ?? defaultCommandRunner;

  if (!existsSync(safeApkPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `APK 파일을 찾을 수 없습니다: ${safeApkPath}`);
  }
  const stat = statSync(safeApkPath);
  if (!stat.isFile()) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '지정한 APK 경로가 일반 파일이 아닙니다.');
  }
  if (stat.size <= 0 || stat.size > MAX_INSPECT_APK_BYTES) {
    throw new AndroidEmulatorSecurityError(
      'invalid-argument',
      `APK 파일 크기가 허용 범위(1~${MAX_INSPECT_APK_BYTES} bytes)를 벗어났습니다.`,
    );
  }

  const zipSummary = scanApkZipStructure(safeApkPath, stat.size);
  const sha256 = await computeFileSha256(safeApkPath);

  let badging: Aapt2BadgingInfo = {
    packageName: null,
    versionName: null,
    versionCode: null,
    appLabel: null,
    minSdkVersion: null,
    targetSdkVersion: null,
  };
  let aapt2Used = false;

  const aapt2Path = findAapt2Binary(params.sdkPath, platform, exists);
  if (aapt2Path) {
    try {
      const result = await runner(aapt2Path, ['dump', 'badging', safeApkPath], {
        timeoutMs: AAPT2_TIMEOUT_MS,
        env,
      });
      badging = parseAapt2Badging(result.stdout);
      aapt2Used = true;
    } catch {
      // aapt2 실행 실패/타임아웃 시에도 ZIP 메타데이터는 정상 반환한다.
      aapt2Used = false;
    }
  }

  const p = getPathApi(platform);
  return {
    apkPath: safeApkPath,
    fileName: p.basename(safeApkPath),
    fileSizeBytes: stat.size,
    sha256,
    entryCount: zipSummary.entryCount,
    hasManifest: zipSummary.hasManifest,
    hasDex: zipSummary.hasDex,
    hasCapacitorWeb: zipSummary.hasCapacitorWeb,
    packageName: badging.packageName,
    versionName: badging.versionName,
    versionCode: badging.versionCode,
    appLabel: badging.appLabel,
    minSdkVersion: badging.minSdkVersion,
    targetSdkVersion: badging.targetSdkVersion,
    aapt2Used,
  };
}
