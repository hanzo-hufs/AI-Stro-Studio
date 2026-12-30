/**
 * TASK-260 REQ-1 (DEC-442, Q-284:1): 업데이터 서비스.
 * - checkForUpdates(): 감지·알림만 한다. 설치 파일을 자동으로 받지 않는다.
 * - downloadUpdate(): 사용자 클릭 뒤에만 `userData/updates/` 로 스트림 저장(진행률·500MB 상한·SHA-256 검증).
 * - installUpdate(): 검증된 로컬 .exe 를 확인하고 안전 종료 콜백을 먼저 끝낸 뒤 설치기를 셸 없이 기동한다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { renameWithRetry } from '../projects/atomic-file';
import {
  MAX_BLOCKMAP_GZIP_BYTES,
  downloadWithBlockmap,
  parseBlockmap,
  readLimitedBytes,
} from './blockmap';
import { assertAllowedUrl, fetchLatestRelease, safeFetch } from './github-releases';
import { compareSemver, isNewerVersion, normalizeVersion } from './semver';
import {
  CHECK_INTERVAL_MS,
  DEFAULT_REPO,
  INSTALLER_NAME_PATTERN,
  MAX_INSTALLER_BYTES,
  UpdateSecurityError,
  type FetchLike,
  type SpawnedChild,
  type SpawnLike,
  type UpdateReason,
  type UpdateRelease,
  type UpdateState,
} from './types';

export interface UpdaterDeps {
  readonly currentVersion: string;
  /** Electron `app.getPath('userData')`. 이 아래 `updates/` 에만 쓴다. */
  readonly userDataDir: string;
  /** 앱의 기존 안전 종료 프로토콜. `false` 를 돌려주거나 던지면 설치기를 띄우지 않는다. */
  readonly runSafeShutdown: () => Promise<boolean | void>;
  /** 설치기를 띄운 직후 호출(예: `app.quit()`). */
  readonly onInstallerLaunched?: () => void;
  readonly fetch?: FetchLike;
  readonly spawn?: SpawnLike;
  readonly repo?: string;
  /** 기본값은 환경변수 AISTRO_UPDATE_TOKEN. 읽기 헤더로만 쓰고 어디에도 남기지 않는다. */
  readonly token?: string | null;
  readonly platform?: NodeJS.Platform;
  /** true 면 기대 SHA-256 을 확인할 수 없는 릴리스는 받지 않는다(기본 true: fail-closed). */
  readonly requireChecksum?: boolean;
  readonly intervalMs?: number;
  readonly stallTimeoutMs?: number;
  /** 시험용으로만 낮춘다. 기본 500MB. */
  readonly maxInstallerBytes?: number;
  readonly checkTimeoutMs?: number;
  readonly now?: () => Date;
}

export interface InstallResult {
  readonly ok: boolean;
  readonly reason: UpdateReason | null;
  readonly message: string;
}

export type UpdateListener = (state: UpdateState) => void;

const UA = { 'User-Agent': 'AI-Stro-Updater' };

/**
 * SEC-107: 앱 시작 시 `process.env.AISTRO_UPDATE_TOKEN`을 메모리에 1회 회수하고 환경에서 지운다.
 * 이후 실행되는 CLI·MCP 자식 프로세스로 토큰이 상속되지 않게 한다.
 */
export function takeUpdateToken(env: NodeJS.ProcessEnv | Record<string, string | undefined>): string | null {
  const raw = env['AISTRO_UPDATE_TOKEN'];
  delete env['AISTRO_UPDATE_TOKEN'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

export function createUpdaterService(deps: UpdaterDeps) {
  const platform = deps.platform ?? process.platform;
  const fetchImpl: FetchLike = deps.fetch ?? ((url, init) => (globalThis.fetch as unknown as FetchLike)(url, init));
  const spawnImpl: SpawnLike = deps.spawn ?? ((command, args, options) => nodeSpawn(command, [...args], options));
  const now = deps.now ?? (() => new Date());
  const requireChecksum = deps.requireChecksum !== false;
  const stallMs = deps.stallTimeoutMs ?? 60_000;
  const maxBytes = deps.maxInstallerBytes ?? MAX_INSTALLER_BYTES;
  const updatesDir = path.join(deps.userDataDir, 'updates');
  const listeners = new Set<UpdateListener>();

  let release: UpdateRelease | null = null;
  let installerPath: string | null = null;
  let downloadAbort: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  /** idle: 설치 가능 / running: installUpdate 진행 중 / launched: spawn 성공 후 재호출 금지 */
  let installGate: 'idle' | 'running' | 'launched' = 'idle';

  let state: UpdateState = {
    status: 'idle',
    reason: null,
    message: '아직 새 버전을 확인하지 않았어요.',
    currentVersion: deps.currentVersion,
    latestVersion: null,
    releaseUrl: null,
    releaseNotes: null,
    progressPct: 0,
    transferredBytes: 0,
    totalBytes: 0,
    checksumProvided: false,
    checksumVerified: false,
    differentialUsed: false,
    savedBytes: 0,
    checkedAt: null,
  };

  function setState(patch: Partial<UpdateState>): UpdateState {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        /* 듣는 쪽 오류가 엔진을 멈추지 않게 한다 */
      }
    }
    return state;
  }

  function fail(status: 'error' | 'not-available' | 'unsupported', reason: UpdateReason, message: string): UpdateState {
    return setState({ status, reason, message });
  }

  async function checkForUpdates(): Promise<UpdateState> {
    if (disposed || state.status === 'checking' || state.status === 'downloading' || state.status === 'downloaded') return state;
    if (platform !== 'win32') return fail('unsupported', 'platform', '이 운영체제에서는 자동 설치를 지원하지 않아요(Windows 전용).');
    if (!normalizeVersion(deps.currentVersion)) return fail('error', 'bad-response', '현재 앱 버전을 알 수 없어 확인하지 못했어요.');

    const checkingState = setState({ status: 'checking', reason: null, message: '새 버전을 확인하고 있어요…' });
    if (checkingState.status !== 'checking') return state;
    const token = deps.token === undefined ? process.env.AISTRO_UPDATE_TOKEN || null : deps.token;
    const checkedAt = now().toISOString();
    const outcome = await fetchLatestRelease({ fetch: fetchImpl, repo: deps.repo ?? DEFAULT_REPO, token, timeoutMs: deps.checkTimeoutMs });
    if (disposed || state !== checkingState) return state;
    if (outcome.kind === 'unavailable') {
      release = null;
      return setState({ status: outcome.status, reason: outcome.reason, message: outcome.message, latestVersion: null, releaseUrl: null, releaseNotes: null, checksumProvided: false, checkedAt });
    }
    const found = outcome.release;
    if (!isNewerVersion(found.version, deps.currentVersion)) {
      release = null; // 같은 버전·다운그레이드는 알리지 않는다
      return setState({ status: 'not-available', reason: 'up-to-date', message: '현재 최신 버전을 쓰고 있어요.', latestVersion: found.version, releaseUrl: found.htmlUrl, releaseNotes: null, checksumProvided: false, checkedAt });
    }
    release = found;
    return setState({
      status: 'available',
      reason: null,
      message: `새 버전 ${found.version}이(가) 나왔어요. 다운로드할까요?`,
      latestVersion: found.version,
      releaseUrl: found.htmlUrl,
      releaseNotes: found.notes,
      progressPct: 0,
      transferredBytes: 0,
      totalBytes: found.asset.size,
      checksumProvided: found.expectedSha256 !== null,
      checksumVerified: false,
      checkedAt,
    });
  }

  async function downloadUpdate(): Promise<UpdateState> {
    const retryDownload = state.status === 'downloaded' && state.reason === 'shutdown-aborted' && Boolean(release?.asset.url);
    if (disposed || installGate !== 'idle' || state.status === 'downloading' || (state.status === 'downloaded' && !retryDownload)) return state;
    if ((!retryDownload && state.status !== 'available' && state.status !== 'error') || !release?.asset.url) {
      return fail('error', 'not-ready', '먼저 새 버전을 확인해 주세요.');
    }
    const target = release;
    if (requireChecksum && !target.expectedSha256) return fail('error', 'checksum-missing', '릴리스에 검증용 체크섬이 없어 받지 않았어요.');

    // 파일 이름·경로 방어: 정해진 이름 패턴만, 경로 구분자·`..` 금지, updates 폴더 밖으로 못 나감
    const name = target.asset.name;
    const match = INSTALLER_NAME_PATTERN.exec(name);
    if (!match || match[1] !== target.version || path.basename(name) !== name || name.includes('..')) {
      return fail('error', 'unsafe-url', '설치 파일 이름이 올바르지 않아 받지 않았어요.');
    }
    const finalPath = path.join(updatesDir, name);
    if (!path.resolve(finalPath).startsWith(path.resolve(updatesDir) + path.sep)) {
      return fail('error', 'unsafe-url', '설치 파일 위치가 올바르지 않아 받지 않았어요.');
    }
    const partPath = makeUniqueTempPath(finalPath);

    const controller = new AbortController();
    downloadAbort = controller;
    setState({
      status: 'downloading',
      reason: null,
      message: '새 버전을 내려받는 중이에요…',
      progressPct: 0,
      transferredBytes: 0,
      totalBytes: target.asset.size,
      checksumVerified: false,
      differentialUsed: false,
      savedBytes: 0,
    });

    let handle: fs.FileHandle | null = null;
    let stall: ReturnType<typeof setTimeout> | null = null;
    const armStall = (): void => {
      if (stall) clearTimeout(stall);
      stall = setTimeout(() => controller.abort(), stallMs);
    };
    const cleanup = async (): Promise<void> => {
      if (stall) clearTimeout(stall);
      await handle?.close().catch(() => undefined);
      handle = null;
      await fs.rm(partPath, { force: true }).catch(() => undefined);
    };

    try {
      await fs.mkdir(updatesDir, { recursive: true });
      const dirStat = await fs.lstat(updatesDir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
        await cleanup();
        return fail('error', 'unsafe-url', '업데이트 디렉터리가 안전하지 않아 중단했어요.');
      }

      let cachedNewBlockmapBytes: Buffer | null = null;
      if (target.blockmapAsset) {
        const base = await findCachedBase(updatesDir, target.version);
        if (base) {
          armStall();
          try {
            const bmFetch = await safeFetch(target.blockmapAsset.url, { fetch: fetchImpl, headers: UA, signal: controller.signal });
            if (bmFetch.res.ok && bmFetch.res.body) {
              const rawNewBm = await readLimitedBytes(bmFetch.res, MAX_BLOCKMAP_GZIP_BYTES);
              const newBlockmap = parseBlockmap(rawNewBm, { maxInstallerBytes: maxBytes });
              cachedNewBlockmapBytes = rawNewBm;
              const rawOldBm = await readLocalBlockmapSidecar(base.blockmapPath);
              if (rawOldBm) {
                const oldBlockmap = parseBlockmap(rawOldBm, { maxInstallerBytes: maxBytes });

                let lastDiffPct = -1;
                const diffResult = await downloadWithBlockmap({
                  fetch: fetchImpl,
                  assetUrl: target.asset.url,
                  oldInstallerPath: base.installerPath,
                  oldBlockmap,
                  newBlockmap,
                  destPath: partPath,
                  maxBytes,
                  signal: controller.signal,
                  headers: { ...UA, Accept: 'application/octet-stream' },
                  onProgress: (transferredBytes, totalBytes) => {
                    armStall();
                    const pct = totalBytes > 0 ? Math.min(100, Math.floor((transferredBytes * 100) / totalBytes)) : 0;
                    if (pct !== lastDiffPct) {
                      lastDiffPct = pct;
                      setState({ progressPct: pct, transferredBytes, totalBytes });
                    }
                  },
                });

                if (controller.signal.aborted || disposed) {
                  await fs.rm(partPath, { force: true }).catch(() => undefined);
                  return disposed
                    ? state
                    : fail('error', 'download-failed', '내려받기가 취소되어 중단했어요.');
                }

                const verified = await verifyCandidateOnDisk(partPath, diffResult.totalBytes, target.expectedSha256, maxBytes);
                if (!verified || (target.expectedSha256 && diffResult.sha256 !== target.expectedSha256)) {
                  await fs.rm(partPath, { force: true }).catch(() => undefined);
                } else {
                  if (stall) clearTimeout(stall);
                  if (controller.signal.aborted || disposed) {
                    await fs.rm(partPath, { force: true }).catch(() => undefined);
                    return disposed
                      ? state
                      : fail('error', 'download-failed', '내려받기가 취소되어 중단했어요.');
                  }
                  await fs.rm(finalPath, { force: true }).catch(() => undefined);
                  await renameWithRetry(partPath, finalPath, (source, dest) => fs.rename(source, dest));
                  await saveBlockmapSidecar(finalPath, rawNewBm);
                  await pruneOldUpdates(updatesDir, name);
                  installerPath = finalPath;
                  const savedLabel = formatSavedBytes(diffResult.reuseBytes);
                  return setState({
                    status: 'downloaded',
                    reason: null,
                    message: `차분 패치 다운로드 완료 (${savedLabel} 절약)`,
                    progressPct: 100,
                    transferredBytes: diffResult.totalBytes,
                    totalBytes: diffResult.totalBytes,
                    checksumVerified: target.expectedSha256 !== null,
                    differentialUsed: true,
                    savedBytes: diffResult.reuseBytes,
                  });
                }
              }
            }
          } catch {
            // 차분 패치 실패·Range 미지원·체크섬 불일치·압축 폭탄 → 임시 파일 정리 후 전체 다운로드로 안전 폴백
            await fs.rm(partPath, { force: true }).catch(() => undefined);
            if (disposed) return state;
            if (controller.signal.aborted) {
              return fail('error', 'download-failed', '내려받기가 오래 멈춰 있어 중단했어요. 다시 시도해 주세요.');
            }
          }
        }
      }

      if (controller.signal.aborted || disposed) {
        await cleanup();
        return disposed
          ? state
          : fail('error', 'download-failed', '내려받기가 취소되어 중단했어요.');
      }

      armStall();
      const { res } = await safeFetch(target.asset.url, { fetch: fetchImpl, headers: { ...UA, Accept: 'application/octet-stream' }, signal: controller.signal });
      if (!res.ok || !res.body) {
        await cleanup();
        return fail('error', 'download-failed', '설치 파일을 내려받지 못했어요. 잠시 뒤 다시 시도해 주세요.');
      }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body.getReader().cancel().catch(() => undefined);
        await cleanup();
        return fail('error', 'too-large', '설치 파일이 허용 크기(500MB)를 넘어서 받지 않았어요.');
      }
      const total = Number.isFinite(declared) && declared > 0 ? declared : target.asset.size;
      setState({ totalBytes: total });

      handle = await fs.open(partPath, 'wx');
      const hash = createHash('sha256');
      const reader = res.body.getReader();
      let transferred = 0;
      let lastPct = -1;
      let lastEmitBytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        armStall();
        transferred += value.byteLength;
        if (transferred > maxBytes) {
          await reader.cancel().catch(() => undefined);
          await cleanup();
          return fail('error', 'too-large', '설치 파일이 허용 크기(500MB)를 넘어서 받다가 멈췄어요.');
        }
        await writeAllBytes(handle, value);
        hash.update(value);
        const pct = total > 0 ? Math.min(100, Math.floor((transferred * 100) / total)) : 0;
        if (pct !== lastPct || (total <= 0 && transferred - lastEmitBytes >= 1024 * 1024)) {
          lastPct = pct;
          lastEmitBytes = transferred;
          setState({ progressPct: pct, transferredBytes: transferred });
        }
      }
      if (stall) clearTimeout(stall);
      await handle.close();
      handle = null;

      if (Number.isFinite(declared) && declared > 0 && transferred !== declared) {
        await cleanup();
        return fail('error', 'download-failed', '내려받기가 중간에 끊겨 파일이 불완전해요. 다시 시도해 주세요.');
      }
      const digest = hash.digest('hex');
      if (target.expectedSha256 && digest !== target.expectedSha256) {
        await cleanup();
        installerPath = null;
        return fail('error', 'checksum-mismatch', '내려받은 파일이 배포본과 달라서 삭제했어요. 설치하지 않았어요.');
      }
      if (controller.signal.aborted || disposed) {
        await cleanup();
        return disposed
          ? state
          : fail('error', 'download-failed', '내려받기가 취소되어 중단했어요.');
      }
      const diskValid = await verifyCandidateOnDisk(partPath, transferred, target.expectedSha256, maxBytes);
      if (!diskValid) {
        await cleanup();
        installerPath = null;
        return fail('error', 'checksum-mismatch', '저장된 파일 무결성 검사에 실패해 삭제했어요. 설치하지 않았어요.');
      }
      await fs.rm(finalPath, { force: true }).catch(() => undefined);
      await renameWithRetry(partPath, finalPath, (source, dest) => fs.rename(source, dest));
      if (target.blockmapAsset) {
        if (cachedNewBlockmapBytes) {
          await saveBlockmapSidecar(finalPath, cachedNewBlockmapBytes);
        } else {
          await fetchAndSaveBlockmapSidecar(target.blockmapAsset.url, finalPath, fetchImpl, maxBytes, controller.signal);
        }
      }
      await pruneOldUpdates(updatesDir, name);
      installerPath = finalPath;
      return setState({
        status: 'downloaded',
        reason: null,
        message: target.expectedSha256 ? '내려받기가 끝났고 파일 검증도 통과했어요. 재시작해 설치할 수 있어요.' : '내려받기가 끝났어요(검증용 체크섬이 없어 파일 검증은 못 했어요).',
        progressPct: 100,
        transferredBytes: transferred,
        totalBytes: transferred,
        checksumVerified: target.expectedSha256 !== null,
        differentialUsed: false,
        savedBytes: 0,
      });
    } catch (error) {
      await cleanup();
      if (disposed) return state;
      if (error instanceof UpdateSecurityError) return fail('error', error.reason, error.message);
      return fail('error', 'download-failed', controller.signal.aborted ? '내려받기가 오래 멈춰 있어 중단했어요. 다시 시도해 주세요.' : '설치 파일을 내려받지 못했어요. 인터넷 연결을 확인해 주세요.');
    } finally {
      if (stall) clearTimeout(stall);
      if (downloadAbort === controller) downloadAbort = null;
    }
  }

  async function stageLocalBuildUpdate(input: { readonly version: string; readonly filePath: string }): Promise<UpdateState> {
    if (disposed || platform !== 'win32' || state.status === 'downloading' || installGate !== 'idle') return state;

    const sourcePath = path.resolve(input.filePath);
    const name = path.basename(sourcePath);
    const version = normalizeVersion(input.version);
    const match = INSTALLER_NAME_PATTERN.exec(name);
    release = null;
    installerPath = null;
    const initialState = {
      latestVersion: null, releaseUrl: null, releaseNotes: null,
      progressPct: 0, transferredBytes: 0, totalBytes: 0,
      checksumProvided: false, checksumVerified: false, differentialUsed: false, savedBytes: 0,
    };
    if (!version || match?.[0] !== name || match[1] !== version) {
      return setState({ ...initialState, status: 'error', reason: 'unsafe-url', message: '로컬 설치 파일 이름 또는 버전이 올바르지 않아요.' });
    }

    const finalPath = path.join(updatesDir, name);
    const partPath = makeUniqueTempPath(finalPath);
    setState({ ...initialState, status: 'downloading', reason: null, message: '로컬 설치 파일을 준비하고 있어요…' });
    try {
      const source = await fs.lstat(sourcePath);
      if (!source.isFile() || source.isSymbolicLink() || source.size <= 0) {
        return fail('error', 'file-missing', '로컬 설치 파일이 올바르지 않아요.');
      }
      if (source.size > maxBytes) {
        return fail('error', 'too-large', '로컬 설치 파일이 허용 크기를 넘었어요.');
      }
      await fs.mkdir(updatesDir, { recursive: true });
      const dirStat = await fs.lstat(updatesDir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
        return fail('error', 'unsafe-url', '업데이트 디렉터리가 안전하지 않아 중단했어요.');
      }
      await fs.copyFile(sourcePath, partPath, constants.COPYFILE_EXCL);
      const afterCopy = await fs.lstat(sourcePath);
      if (!afterCopy.isFile() || afterCopy.isSymbolicLink() ||
          afterCopy.dev !== source.dev || afterCopy.ino !== source.ino || afterCopy.size !== source.size ||
          afterCopy.mtimeMs !== source.mtimeMs || afterCopy.ctimeMs !== source.ctimeMs ||
          !await verifyCandidateOnDisk(partPath, source.size, null, maxBytes)) {
        throw new Error('로컬 설치 파일이 복사 중 변경되었어요.');
      }
      const digest = await hashFile(partPath);
      if (disposed) return state;
      await renameWithRetry(partPath, finalPath);
      await fs.rm(`${finalPath}.blockmap`, { force: true }).catch(() => undefined);
      await pruneOldUpdates(updatesDir, name);
      if (disposed) return state;

      release = {
        version, tagName: `v${version}`, htmlUrl: null, notes: '', publishedAt: null,
        asset: { name, url: '', size: source.size },
        expectedSha256: digest,
      };
      installerPath = finalPath;
      return setState({
        status: 'downloaded', reason: null, latestVersion: version,
        checksumProvided: true, checksumVerified: true,
        progressPct: 100, transferredBytes: source.size, totalBytes: source.size,
        message: `로컬 새 빌드(v${version})가 완료됐어요. 컨펌하면 안전하게 정리한 뒤 자동 업데이트해요.`,
      });
    } catch {
      return disposed ? state : fail('error', 'download-failed', '로컬 설치 파일을 준비하지 못했어요.');
    } finally {
      await fs.rm(partPath, { force: true }).catch(() => undefined);
    }
  }

  async function installUpdate(): Promise<InstallResult> {
    const notReady = (message: string): InstallResult => ({ ok: false, reason: 'not-ready', message });
    if (disposed) return notReady('업데이트 기능이 이미 종료되었어요.');
    if (installGate === 'running') return notReady('설치가 이미 진행 중이에요.');
    if (installGate === 'launched') return notReady('설치 프로그램을 이미 시작했어요.');
    if (state.status !== 'downloaded' || !installerPath || !release) return notReady('먼저 새 버전을 내려받아 주세요.');
    if (platform !== 'win32') return { ok: false, reason: 'platform', message: '이 운영체제에서는 자동 설치를 지원하지 않아요.' };

    const file = installerPath;
    const expectedSha = release.expectedSha256;
    const shutdownAborted = (error?: unknown): InstallResult => {
      const summary = describeInstallError(error);
      const message = `안전 종료가 중단되어 설치를 시작하지 않았어요.${summary} 작업을 저장한 뒤 다시 시도하거나 설치 파일을 다시 받으세요.`;
      setState({ reason: 'shutdown-aborted', message });
      return { ok: false, reason: 'shutdown-aborted', message };
    };
    installGate = 'running';
    try {
      // 받은 뒤 바뀌었을 수 있으므로 설치 직전에 파일 존재·크기·해시를 다시 확인한다
      const pre = await inspectInstaller(file, expectedSha);
      if (pre) return pre;

      // 1) 안전 종료 프로토콜을 먼저 끝낸다. 취소·실패하면 설치기는 띄우지 않는다.
      try {
        const proceed = await deps.runSafeShutdown();
        if (proceed === false) return shutdownAborted();
      } catch (error) {
        return shutdownAborted(error);
      }

      // 안전 종료 동안 파일이 교체됐을 수 있으므로 spawn 직전에 크기·해시를 한 번 더 확인한다
      const post = await inspectInstaller(file, expectedSha);
      if (post) return post;

      // 2) 셸 없이 설치기를 분리 실행한다. 비동기 'error' 가 오면 종료 콜백을 부르지 않는다.
      try {
        const child = spawnImpl(file, [], { detached: true, stdio: 'ignore', shell: false });
        const spawnError = await waitForSpawnResult(child);
        if (spawnError !== null) throw spawnError;
        child.unref();
      } catch (error) {
        const message = `설치 프로그램을 시작하지 못했어요.${describeInstallError(error)} 설치 파일을 다시 받으세요.`;
        fail('error', 'spawn-failed', message);
        return { ok: false, reason: 'spawn-failed', message };
      }
      try {
        deps.onInstallerLaunched?.();
      } catch {
        /* 종료 호출 실패는 설치기 기동 결과에 영향 없음 */
      }
      installGate = 'launched';
      return { ok: true, reason: null, message: '설치 프로그램을 시작했어요. 앱이 곧 종료돼요.' };
    } finally {
      if (installGate === 'running') installGate = 'idle';
    }
  }

  async function inspectInstaller(file: string, expectedSha256: string | null): Promise<InstallResult | null> {
    let stat;
    try {
      stat = await fs.lstat(file);
    } catch {
      fail('error', 'file-missing', '내려받은 설치 파일을 찾을 수 없어요. 다시 내려받아 주세요.');
      return { ok: false, reason: 'file-missing', message: state.message };
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maxBytes) {
      fail('error', 'file-missing', '내려받은 설치 파일이 올바르지 않아요. 다시 내려받아 주세요.');
      return { ok: false, reason: 'file-missing', message: state.message };
    }
    if (expectedSha256) {
      let digest: string;
      try {
        digest = await hashFile(file);
      } catch {
        fail('error', 'file-missing', '내려받은 설치 파일을 찾을 수 없어요. 다시 내려받아 주세요.');
        return { ok: false, reason: 'file-missing', message: state.message };
      }
      if (digest !== expectedSha256) {
        await fs.rm(file, { force: true }).catch(() => undefined);
        installerPath = null;
        fail('error', 'checksum-mismatch', '설치 직전 검사에서 파일이 달라져 삭제했어요. 설치하지 않았어요.');
        return { ok: false, reason: 'checksum-mismatch', message: state.message };
      }
    }
    return null;
  }

  function startScheduler(options: { readonly runImmediately?: boolean } = {}): void {
    if (disposed || timer) return;
    const tick = (): void => {
      if (state.status === 'checking' || state.status === 'downloading' || state.status === 'downloaded' || state.reason === 'spawn-failed') return;
      void checkForUpdates().catch(() => undefined);
    };
    if (options.runImmediately !== false) tick();
    timer = setInterval(tick, deps.intervalMs ?? CHECK_INTERVAL_MS);
    timer.unref?.();
  }

  function stopScheduler(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function dispose(): void {
    disposed = true;
    stopScheduler();
    downloadAbort?.abort();
    downloadAbort = null;
    listeners.clear();
  }

  return {
    getState: (): UpdateState => state,
    onChange(listener: UpdateListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    checkForUpdates,
    downloadUpdate,
    stageLocalBuildUpdate,
    installUpdate,
    startScheduler,
    stopScheduler,
    dispose,
  };
}

export type UpdaterService = ReturnType<typeof createUpdaterService>;

/** spawn 동기 예외는 호출 쪽에서 잡고, 비동기 'error'/'spawn'(+타임아웃)으로 기동 성공을 판정한다. */
const SPAWN_WAIT_TIMEOUT_MS = 3_000;

const installErrorLabels: Readonly<Record<string, string>> = {
  EACCES: '접근 권한이 없습니다.', EPERM: '운영체제가 작업을 허용하지 않았습니다.',
  ENOENT: '필요한 파일을 찾을 수 없습니다.', EBUSY: '다른 프로그램이 파일을 사용 중입니다.',
  ETIMEDOUT: '응답 시간이 초과됐습니다.', ENOSPC: '디스크 공간이 부족합니다.',
  ENOEXEC: '운영체제가 실행 파일 형식을 인식하지 못했습니다.', EINVAL: '운영체제가 실행 요청을 거부했습니다.',
};

function describeInstallError(error: unknown): string {
  if (error === undefined) return '';
  const { code, errno, message } = (error ?? {}) as NodeJS.ErrnoException;
  const known = typeof message === 'string' ? /\b(?:EACCES|EPERM|ENOENT|EBUSY|ETIMEDOUT|ENOSPC|ENOEXEC|EINVAL)\b/.exec(message)?.[0] : undefined;
  const reported = code ?? known ?? errno;
  if (typeof reported === 'number' && Number.isSafeInteger(reported)) return ` (OS 오류 ${reported})`;
  if (typeof reported !== 'string' || !/^E[A-Z0-9]{2,16}$/.test(reported)) return ' (시스템 오류)';
  return Object.hasOwn(installErrorLabels, reported) ? ` (${reported} · ${installErrorLabels[reported]})` : ` (${reported})`;
}

function waitForSpawnResult(child: SpawnedChild): Promise<Error | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(error);
    };
    const emitter = child as SpawnedChild & {
      once?: (event: 'error' | 'spawn', listener: (error?: Error) => void) => unknown;
    };
    if (typeof emitter.once === 'function') {
      emitter.once('error', error => finish(error ?? new Error()));
      emitter.once('spawn', () => finish(null));
      timer = setTimeout(() => finish(Object.assign(new Error(), { code: 'ETIMEDOUT' })), SPAWN_WAIT_TIMEOUT_MS);
      timer.unref?.();
      return;
    }
    finish(null);
  });
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

// 외부에서 같은 보안 경계를 재사용할 수 있게 노출(Wave 2 IPC 배선용)
export { assertAllowedUrl };

const MAX_CACHED_INSTALLERS = 2;

function formatSavedBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function makeUniqueTempPath(targetPath: string): string {
  return `${targetPath}.part-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

async function writeAllBytes(handle: fs.FileHandle, chunk: Uint8Array): Promise<void> {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  let offset = 0;
  while (offset < buf.byteLength) {
    const { bytesWritten } = await handle.write(buf, offset, buf.byteLength - offset, null);
    if (bytesWritten <= 0) {
      throw new Error('임시 파일 쓰기 진행이 멈췄어요.');
    }
    offset += bytesWritten;
  }
}

async function verifyCandidateOnDisk(
  filePath: string,
  expectedSize: number,
  expectedSha256: string | null,
  maxBytes: number,
): Promise<boolean> {
  try {
    const st = await fs.lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > maxBytes) {
      return false;
    }
    if (expectedSize > 0 && st.size !== expectedSize) {
      return false;
    }
    if (expectedSha256) {
      const actualSha = await hashFile(filePath);
      if (actualSha !== expectedSha256) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function readLocalBlockmapSidecar(sidecarPath: string): Promise<Buffer | null> {
  try {
    const st = await fs.lstat(sidecarPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_BLOCKMAP_GZIP_BYTES) {
      return null;
    }
    return await fs.readFile(sidecarPath);
  } catch {
    return null;
  }
}

async function findCachedBase(
  updatesDir: string,
  excludeVersion: string,
): Promise<{ installerPath: string; blockmapPath: string; version: string } | null> {
  let entries: string[];
  try {
    entries = await fs.readdir(updatesDir);
  } catch {
    return null;
  }
  const entrySet = new Set(entries);
  const candidates: Array<{ name: string; version: string }> = [];
  for (const name of entries) {
    const match = INSTALLER_NAME_PATTERN.exec(name);
    if (!match) continue;
    const version = match[1]!;
    if (version === excludeVersion) continue;
    if (!entrySet.has(`${name}.blockmap`)) continue;
    candidates.push({ name, version });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareSemver(b.version, a.version));
  for (const chosen of candidates) {
    const installerPath = path.join(updatesDir, chosen.name);
    const blockmapPath = path.join(updatesDir, `${chosen.name}.blockmap`);
    try {
      const [instStat, bmStat] = await Promise.all([fs.lstat(installerPath), fs.lstat(blockmapPath)]);
      if (!instStat.isFile() || instStat.isSymbolicLink()) continue;
      if (!bmStat.isFile() || bmStat.isSymbolicLink() || bmStat.size > MAX_BLOCKMAP_GZIP_BYTES) continue;
      return { installerPath, blockmapPath, version: chosen.version };
    } catch {
      continue;
    }
  }
  return null;
}

async function saveBlockmapSidecar(installerFilePath: string, bytes: Buffer): Promise<void> {
  const sidecarPath = `${installerFilePath}.blockmap`;
  const tempPath = makeUniqueTempPath(sidecarPath);
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tempPath, 'wx');
    await writeAllBytes(handle, bytes);
    await handle.close();
    handle = null;
    await fs.rm(sidecarPath, { force: true }).catch(() => undefined);
    await renameWithRetry(tempPath, sidecarPath, (source, dest) => fs.rename(source, dest));
  } catch {
    await handle?.close().catch(() => undefined);
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function fetchAndSaveBlockmapSidecar(
  blockmapUrl: string,
  installerFilePath: string,
  fetchImpl: FetchLike,
  maxBytes: number,
  signal: AbortSignal,
): Promise<void> {
  try {
    const { res } = await safeFetch(blockmapUrl, { fetch: fetchImpl, headers: UA, signal });
    if (!res.ok || !res.body) return;
    const bytes = await readLimitedBytes(res, MAX_BLOCKMAP_GZIP_BYTES);
    parseBlockmap(bytes, { maxInstallerBytes: maxBytes });
    await saveBlockmapSidecar(installerFilePath, bytes);
  } catch {
    /* sidecar 저장 실패는 전체 다운로드 성공에 영향 없음 */
  }
}

async function pruneOldUpdates(updatesDir: string, keepFileName: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(updatesDir);
  } catch {
    return;
  }
  const installers: Array<{ name: string; version: string }> = [];
  for (const name of entries) {
    const match = INSTALLER_NAME_PATTERN.exec(name);
    if (!match) continue;
    installers.push({ name, version: match[1]! });
  }
  installers.sort((a, b) => compareSemver(b.version, a.version));
  const keep = new Set<string>([keepFileName]);
  for (const item of installers) {
    if (keep.size >= MAX_CACHED_INSTALLERS) break;
    keep.add(item.name);
  }
  for (const item of installers) {
    if (keep.has(item.name)) continue;
    await fs.rm(path.join(updatesDir, item.name), { force: true }).catch(() => undefined);
    await fs.rm(path.join(updatesDir, `${item.name}.blockmap`), { force: true }).catch(() => undefined);
  }
}
