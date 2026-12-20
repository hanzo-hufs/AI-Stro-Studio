/** TASK-260 REQ-1: 업데이터 서비스 — 감지/다운로드/설치 순서·무결성·스케줄러 (app/src/main/updater/service.ts). */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpdaterService, type UpdaterDeps } from '../../../src/main/updater/service';
import type { SpawnLike, UpdateState } from '../../../src/main/updater/types';
import { API_URL, ASSET_URL, CDN_URL, fakeFetch, redirectTo, releaseJson, response, type Route } from './helpers';

const NAME = 'AI-Stro-Setup-1.5.0.exe';
const CONTENT = [new Uint8Array(400).fill(7), new Uint8Array(400).fill(8), new Uint8Array(200).fill(9)];
const FILE = Buffer.concat(CONTENT);
const SHA = createHash('sha256').update(FILE).digest('hex');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'aistro-updater-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function setup(options: { routes?: Record<string, Route>; assetOverrides?: Record<string, unknown>; deps?: Partial<UpdaterDeps> } = {}) {
  const assetRoute: Route = () => response(200, CONTENT, { 'content-length': String(FILE.length) });
  const { fetch, calls } = fakeFetch({
    [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${SHA}`, size: FILE.length, ...options.assetOverrides })),
    [ASSET_URL]: assetRoute,
    ...options.routes,
  });
  const order: string[] = [];
  const unref = vi.fn();
  const spawn = vi.fn<SpawnLike>(() => {
    order.push('spawn');
    return { unref };
  });
  const runSafeShutdown = vi.fn(async () => {
    order.push('shutdown');
  });
  const onInstallerLaunched = vi.fn(() => order.push('launched'));
  const service = createUpdaterService({
    currentVersion: '1.4.0',
    userDataDir: dir,
    fetch,
    spawn,
    runSafeShutdown,
    onInstallerLaunched,
    platform: 'win32',
    token: null,
    ...options.deps,
  });
  return { service, calls, order, spawn, unref, runSafeShutdown, onInstallerLaunched };
}

const updatesDir = (): string => path.join(dir, 'updates');

describe('checkForUpdates (감지·알림만)', () => {
  it('새 버전을 감지하면 available 이고 설치 파일은 절대 자동으로 받지 않는다', async () => {
    const { service, calls } = setup();
    const seen: string[] = [];
    service.onChange((s) => seen.push(s.status));
    const state = await service.checkForUpdates();
    expect(state).toMatchObject({ status: 'available', latestVersion: '1.5.0', checksumProvided: true, checksumVerified: false, totalBytes: FILE.length });
    expect(seen).toEqual(['checking', 'available']);
    expect(calls.map((c) => c.url)).toEqual([API_URL]);
    expect(existsSync(updatesDir())).toBe(false);
  });

  it('같은 버전·더 낮은 버전은 not-available(up-to-date)', async () => {
    const same = setup({ deps: { currentVersion: '1.5.0' } });
    expect(await same.service.checkForUpdates()).toMatchObject({ status: 'not-available', reason: 'up-to-date' });
    const newer = setup({ deps: { currentVersion: '1.6.0' } });
    expect(await newer.service.checkForUpdates()).toMatchObject({ status: 'not-available', reason: 'up-to-date' });
    expect(await newer.service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'not-ready' }); // 다운그레이드 받기 금지
  });

  it('비공개 404 는 크래시 없이 not-available, 401 은 unsupported, 윈도우가 아니면 unsupported', async () => {
    const p404 = setup({ routes: { [API_URL]: () => response(404, {}) } });
    expect(await p404.service.checkForUpdates()).toMatchObject({ status: 'not-available', reason: 'no-release' });
    const p401 = setup({ routes: { [API_URL]: () => response(401, {}) } });
    expect(await p401.service.checkForUpdates()).toMatchObject({ status: 'unsupported', reason: 'private-repo' });
    const mac = setup({ deps: { platform: 'darwin' } });
    expect(await mac.service.checkForUpdates()).toMatchObject({ status: 'unsupported', reason: 'platform' });
    expect(mac.calls).toHaveLength(0);
  });

  it('현재 버전 표기가 이상하면 요청 없이 error', async () => {
    const { service, calls } = setup({ deps: { currentVersion: 'dev-build' } });
    expect(await service.checkForUpdates()).toMatchObject({ status: 'error' });
    expect(calls).toHaveLength(0);
  });

  it('토큰은 상태·메시지·산출 파일 어디에도 남지 않는다', async () => {
    const token = 'ghp_TOPSECRET999';
    const { service, calls } = setup({ deps: { token } });
    const states: UpdateState[] = [];
    service.onChange((s) => states.push(s));
    await service.checkForUpdates();
    await service.downloadUpdate();
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${token}`);
    expect(calls.slice(1).every((c) => c.headers.Authorization === undefined)).toBe(true);
    expect(JSON.stringify(states)).not.toContain(token);
    expect(JSON.stringify(service.getState())).not.toContain(token);
  });

  it('onChange 구독 해제 후에는 알리지 않고, 듣는 쪽이 던져도 엔진은 계속 동작한다', async () => {
    const { service } = setup();
    const quiet = vi.fn();
    service.onChange(() => {
      throw new Error('listener boom');
    });
    const off = service.onChange(quiet);
    off();
    await expect(service.checkForUpdates()).resolves.toMatchObject({ status: 'available' });
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe('downloadUpdate (사용자 클릭 뒤에만)', () => {
  it('진행률 이벤트를 내고 파일을 저장하며 SHA-256 일치 시 downloaded', async () => {
    const { service, calls } = setup();
    await service.checkForUpdates();
    const events: UpdateState[] = [];
    service.onChange((s) => events.push(s));
    const state = await service.downloadUpdate();
    expect(state).toMatchObject({ status: 'downloaded', checksumVerified: true, progressPct: 100, transferredBytes: FILE.length, totalBytes: FILE.length });
    const downloading = events.filter((e) => e.status === 'downloading');
    expect(downloading.length).toBeGreaterThanOrEqual(2);
    expect(downloading.at(-1)!.transferredBytes).toBe(FILE.length);
    const pcts = downloading.map((e) => e.progressPct);
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(readFileSync(path.join(updatesDir(), NAME)).equals(FILE)).toBe(true);
    expect(readdirSync(updatesDir())).toEqual([NAME]); // .part 임시 파일 없음
    expect(calls.map((c) => c.url)).toEqual([API_URL, ASSET_URL]);
  });

  it('github.com → release-assets CDN 리다이렉트는 따라가되 안전 호스트만', async () => {
    const { service } = setup({ routes: { [ASSET_URL]: redirectTo(CDN_URL), [CDN_URL]: () => response(200, CONTENT, { 'content-length': String(FILE.length) }) } });
    await service.checkForUpdates();
    expect((await service.downloadUpdate()).status).toBe('downloaded');
  });

  it('다운로드가 악성 호스트로 리다이렉트되면 중단하고 파일을 남기지 않는다', async () => {
    const { service, calls } = setup({ routes: { [ASSET_URL]: redirectTo('https://evil.example.com/payload.exe') } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    expect(calls.some((c) => c.url.includes('evil.example.com'))).toBe(false);
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('SHA-256 불일치면 즉시 삭제하고 error(checksum-mismatch) — 설치 불가', async () => {
    const { service, spawn } = setup({ assetOverrides: { digest: `sha256:${'0'.repeat(64)}` } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'checksum-mismatch', checksumVerified: false });
    expect(readdirSync(updatesDir())).toEqual([]);
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'not-ready' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('체크섬이 없으면 기본(requireChecksum=true)은 차단하고, 명시적으로 false면 받되 verified=false', async () => {
    const strict = setup({ assetOverrides: { digest: undefined } });
    await strict.service.checkForUpdates();
    expect(strict.service.getState().checksumProvided).toBe(false);
    expect(await strict.service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'checksum-missing' });
    expect(strict.calls.some((c) => c.url === ASSET_URL)).toBe(false);

    const lenient = setup({ assetOverrides: { digest: undefined }, deps: { requireChecksum: false } });
    await lenient.service.checkForUpdates();
    expect(lenient.service.getState().checksumProvided).toBe(false);
    expect(await lenient.service.downloadUpdate()).toMatchObject({ status: 'downloaded', checksumVerified: false });
  });

  it('선언 크기(content-length)가 상한을 넘으면 본문을 받지 않는다', async () => {
    const { service } = setup({ deps: { maxInstallerBytes: 500 }, routes: { [ASSET_URL]: () => response(200, CONTENT, { 'content-length': '900' }) }, assetOverrides: { size: 400 } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'too-large' });
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('길이를 속이고 스트림이 상한을 넘기면 중간에 끊고 삭제', async () => {
    const { service } = setup({ deps: { maxInstallerBytes: 500 }, routes: { [ASSET_URL]: () => response(200, CONTENT) }, assetOverrides: { size: 400 } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'too-large' });
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('선언 길이보다 적게 받고 끊기면 불완전 파일로 보고 삭제', async () => {
    const { service } = setup({ routes: { [ASSET_URL]: () => response(200, CONTENT.slice(0, 1), { 'content-length': String(FILE.length) }) } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'download-failed' });
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('서버가 멈추면(stall) 중단하고 임시 파일을 지운다', async () => {
    const hanging: Route = (_call, init) => {
      const base = response(200, [], { 'content-length': String(FILE.length) });
      const reader = {
        read: () => new Promise<{ done: boolean; value?: Uint8Array }>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
        cancel: async () => undefined,
      };
      return { ...base, body: { getReader: () => reader } };
    };
    const { service } = setup({ deps: { stallTimeoutMs: 30 }, routes: { [ASSET_URL]: hanging } });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'download-failed' });
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('HTTP 오류·확인 전 호출·이중 호출을 안전하게 처리', async () => {
    const early = setup();
    expect(await early.service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'not-ready' });
    expect(early.calls).toHaveLength(0);

    const bad = setup({ routes: { [ASSET_URL]: () => response(500, '') } });
    await bad.service.checkForUpdates();
    expect(await bad.service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'download-failed' });

    const dup = setup();
    await dup.service.checkForUpdates();
    const [a, b] = await Promise.all([dup.service.downloadUpdate(), dup.service.downloadUpdate()]);
    expect(a.status === 'downloaded' || b.status === 'downloaded').toBe(true);
    expect(dup.calls.filter((c) => c.url === ASSET_URL)).toHaveLength(1);
  });

  it('받은 상태에서 다시 확인해도 요청 없이 현재 상태를 유지', async () => {
    const { service, calls } = setup();
    await service.checkForUpdates();
    await service.downloadUpdate();
    const before = calls.length;
    expect((await service.checkForUpdates()).status).toBe('downloaded');
    expect(calls).toHaveLength(before);
  });
});

describe('installUpdate (안전 종료 → 설치기 spawn)', () => {
  async function downloaded(options: Parameters<typeof setup>[0] = {}) {
    const ctx = setup(options);
    await ctx.service.checkForUpdates();
    await ctx.service.downloadUpdate();
    return ctx;
  }

  it('안전 종료가 끝난 뒤에 셸 없이 분리 실행하고, 그 다음에 종료 콜백을 부른다', async () => {
    const { service, order, spawn, unref } = await downloaded();
    const result = await service.installUpdate();
    expect(result).toMatchObject({ ok: true, reason: null });
    expect(order).toEqual(['shutdown', 'spawn', 'launched']);
    expect(spawn).toHaveBeenCalledWith(path.join(updatesDir(), NAME), [], { detached: true, stdio: 'ignore', shell: false });
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('내려받기 전·확인 전에는 설치기도 안전 종료도 시작하지 않는다', async () => {
    const fresh = setup();
    expect(await fresh.service.installUpdate()).toMatchObject({ ok: false, reason: 'not-ready' });
    await fresh.service.checkForUpdates();
    expect(await fresh.service.installUpdate()).toMatchObject({ ok: false, reason: 'not-ready' });
    expect(fresh.runSafeShutdown).not.toHaveBeenCalled();
    expect(fresh.spawn).not.toHaveBeenCalled();
  });

  it('안전 종료가 취소(false)되거나 실패(throw)하면 설치기를 띄우지 않는다', async () => {
    const cancelled = await downloaded({ deps: { runSafeShutdown: async () => false } });
    expect(await cancelled.service.installUpdate()).toMatchObject({ ok: false, reason: 'shutdown-aborted' });
    expect(cancelled.spawn).not.toHaveBeenCalled();
    expect(cancelled.service.getState().status).toBe('downloaded'); // 다시 시도 가능

    const failing = await downloaded({
      deps: {
        runSafeShutdown: async () => {
          throw new Error('boom');
        },
      },
    });
    expect(await failing.service.installUpdate()).toMatchObject({ ok: false, reason: 'shutdown-aborted' });
    expect(failing.spawn).not.toHaveBeenCalled();
  });

  it('받은 뒤 파일이 바뀌면(변조) 삭제하고 설치기를 띄우지 않는다', async () => {
    const { service, spawn, runSafeShutdown } = await downloaded();
    writeFileSync(path.join(updatesDir(), NAME), 'tampered');
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'checksum-mismatch' });
    expect(existsSync(path.join(updatesDir(), NAME))).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
    expect(runSafeShutdown).not.toHaveBeenCalled();
    expect(service.getState().status).toBe('error');
  });

  it('받은 파일이 사라졌으면 file-missing', async () => {
    const { service, spawn } = await downloaded();
    rmSync(path.join(updatesDir(), NAME));
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'file-missing' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('spawn 이 던지면 spawn-failed 로 보고하고 종료 콜백은 부르지 않는다', async () => {
    const { service, onInstallerLaunched } = await downloaded({
      deps: {
        spawn: () => {
          throw new Error('EACCES');
        },
      },
    });
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'spawn-failed' });
    expect(onInstallerLaunched).not.toHaveBeenCalled();
    expect(service.getState()).toMatchObject({ status: 'error', reason: 'spawn-failed' });
  });
});

describe('스케줄러 (6시간 주기)', () => {
  it('시작 즉시 1회 확인하고 6시간마다 반복하며 stop/dispose 로 정리된다', async () => {
    vi.useFakeTimers();
    const { service, calls } = setup();
    service.startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(1);
    // 한 번 확인한 뒤 available 이므로 다음 틱에서도 다시 확인한다(받는 중·받은 뒤에는 건너뜀)
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(2);
    service.stopScheduler();
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(2);

    service.startScheduler({ runImmediately: false });
    service.startScheduler({ runImmediately: false }); // 중복 시작은 무시
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(3);
    service.dispose();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(3);
  });

  it('받는 중·받은 뒤에는 주기 확인을 건너뛴다', async () => {
    vi.useFakeTimers();
    const { service, calls } = setup({ deps: { intervalMs: 1000 } });
    await service.checkForUpdates();
    await service.downloadUpdate();
    const before = calls.length;
    service.startScheduler({ runImmediately: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(before);
    service.dispose();
  });

  it('dispose 후에는 확인·내려받기·설치 호출이 아무 일도 하지 않는다', async () => {
    const { service, calls } = setup();
    service.dispose();
    await service.checkForUpdates();
    await service.downloadUpdate();
    expect(await service.installUpdate()).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });
});
