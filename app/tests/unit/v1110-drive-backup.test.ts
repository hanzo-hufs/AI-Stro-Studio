import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDriveBackupService, createDriveTokenStore, resolveAccessToken, scanLargeFiles } from '../../src/main/drive-backup';
import type { DriveBackupSettings } from '../../contracts/ipc-channels';
import { createAppServices } from '../../src/main/ipc/app-services';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DriveBackupPanel } from '../../src/renderer/components/settings/DriveBackupPanel';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('electron', async importOriginal => {
  const key = randomBytes(32);
  return { ...await importOriginal<object>(), safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decryptString: (value: Buffer) => {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    },
  } };
});

it('설정 화면이 백업 패널을 마운트하고 테마 규칙을 지킨다', () => {
  const view = readFileSync(new URL('../../src/renderer/components/views/SettingsView.tsx', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../../src/renderer/components/settings/DriveBackupPanel.tsx', import.meta.url), 'utf8');
  expect(view).not.toContain("tab === 'project-backup'");
  expect(view).toMatch(/<DriveBackupPanel\s+embedded[^>]*activeProjectId=\{projectId\}/);
  // 마스터 토글은 저장된 모드·폴더·최소 크기를 보존한 채 enabled만 바꿔 즉시 저장한다.
  expect(view).toMatch(/driveBackup: \{ \.\.\.\(settings\.driveBackup \?\? DRIVE_BACKUP_DEFAULTS\), enabled \}/);
  expect(panel).not.toMatch(/\bstyle\s*=|#[0-9a-f]{3,8}\b/i);
  const markup = renderToStaticMarkup(createElement(DriveBackupPanel, { activeProjectId: 'project', save: async () => null }));
  expect(markup).toContain('대용량 파일 스캔');
  expect(markup).toContain('폴더 찾아보기');
  expect(markup).toContain('백업 활성화');
  expect(markup).toContain('class="card"');
  const embedded = renderToStaticMarkup(createElement(DriveBackupPanel, { embedded: true, activeProjectId: 'project', save: async () => null }));
  expect(embedded).toContain('대용량 파일 스캔');
  expect(embedded).toContain('백업 설정 저장');
  expect(embedded).not.toContain('백업 활성화');
  expect(embedded).not.toContain('class="card"');
  expect(embedded).not.toContain('<h3>');
});

it('메인 IPC에서 설정 저장, 스캔, 선택 백업, 이력, 복원, 암호화 토큰 저장 및 삭제를 처리한다', async () => {
  const base = mkdtempSync(join(tmpdir(), 'drive-backup-ipc-'));
  const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(join(base, 'home'));
  vi.stubEnv('LOCALAPPDATA', join(base, 'local-app-data'));
  vi.stubEnv('APPDATA', join(base, 'roaming-app-data'));
  try {
    const userDataDir = join(base, 'profile');
    const dirPath = join(base, 'project');
    const destination = join(base, 'drive');
    mkdirSync(dirPath);
    mkdirSync(destination);
    const services = await createAppServices({
      userDataDir, resourcesPath: base, push: vi.fn(), trashItem: async () => undefined,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '',
      getPreviewHost: () => ({ show: vi.fn(), setBounds: vi.fn(), close: vi.fn(), activeViewCount: () => 0 }),
    });
    try {
      const { invoke, send } = services.handlers;
      const created = await invoke['project:create']({
        mode: 'open', name: 'workspace', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '검증', orgPreset: 'A', roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
        plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled' },
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const request = { projectId: created.project!.id };
      expect(await invoke['drive-backup:scan']({ projectId: 'missing' })).toMatchObject({ ok: false, files: [] });
      expect(await invoke['drive-backup:run'](request)).toMatchObject({ ok: false });
      expect(await invoke['settings:global-update']({ patch: { driveBackup: {
        enabled: true, mode: 'local-folder', localFolderPath: destination, minFileSizeMb: 1,
      } } })).toMatchObject({ ok: true });
      const payload = Buffer.alloc(1024 ** 2 + 1, 42);
      const file = join(dirPath, 'large.bin');
      writeFileSync(file, payload);
      writeFileSync(join(dirPath, '.env'), payload);
      expect(await invoke['drive-backup:scan'](request)).toMatchObject({
        ok: true, files: [{ relativePath: 'large.bin', sizeBytes: payload.length }], skippedSecrets: 1,
      });
      send['chain:estop']({ active: true });
      expect(await invoke['drive-backup:run'](request)).toMatchObject({ ok: false });
      send['chain:estop']({ active: false });
      const backup = await invoke['drive-backup:run']({ ...request, relativePaths: ['large.bin'] });
      expect(backup).toMatchObject({ ok: true, backedUpCount: 1 });
      expect(await invoke['drive-backup:list'](request)).toMatchObject({ ok: true, records: [backup.record] });
      rmSync(file);
      expect(await invoke['drive-backup:restore']({ ...request, backupId: backup.record!.backupId, relativePath: 'large.bin' }))
        .toMatchObject({ ok: true, verifiedSha256: true });
      expect(readFileSync(file).equals(payload)).toBe(true);
      const token = 'fixture-access-token';
      const tokenPath = join(userDataDir, 'drive-oauth.bin');
      expect(await invoke['drive-backup:set-google-token']({ accessToken: token })).toEqual({ ok: true, hasToken: true, error: null });
      expect(readFileSync(tokenPath).includes(Buffer.from(token))).toBe(false);
      expect(await invoke['drive-backup:list'](request)).toMatchObject({ hasGoogleToken: true, encryptionAvailable: true });
      expect(await invoke['drive-backup:clear-google-token']({})).toEqual({ ok: true });
      expect(await invoke['drive-backup:list'](request)).toMatchObject({ hasGoogleToken: false });
      const audit = readFileSync(join(userDataDir, 'audit.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(row => row.action?.startsWith('drive-backup-'));
      expect(audit).toHaveLength(6);
      expect(audit.every(row => Object.keys(row).sort().join(',') === 'action,at,kind,ok')).toBe(true);
    } finally { await services.dispose(); }
  } finally {
    vi.unstubAllEnvs();
    fakeHome.mockRestore();
    rmSync(base, { recursive: true, force: true });
  }
});

describe('대용량 파일 백업', () => {
  let base: string;
  let workspaceRoot: string;
  let userData: string;
  let localFolderPath: string;
  let tokenStore: ReturnType<typeof createDriveTokenStore>;
  let settings: DriveBackupSettings;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'ai-stro-backup-'));
    workspaceRoot = join(base, 'workspace');
    userData = join(base, 'user-data');
    localFolderPath = join(base, 'local');
    vi.stubEnv('LOCALAPPDATA', join(base, 'local-app-data'));
    vi.stubEnv('APPDATA', join(base, 'roaming-app-data'));
    mkdirSync(workspaceRoot);
    mkdirSync(localFolderPath);
    settings = { enabled: true, mode: 'local-folder', localFolderPath, minFileSizeMb: 1 };
    const key = randomBytes(32);
    tokenStore = createDriveTokenStore({
      userData,
      encryption: {
        isAvailable: () => true,
        encrypt(plaintext) {
          const nonce = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', key, nonce);
          const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
          return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
        },
        decrypt(bytes) {
          const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          cipher.setAuthTag(bytes.subarray(12, 28));
          return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it('크기와 강제 제외 규칙을 검사하고 명시한 안전한 소형 파일을 허용한다', () => {
    const large = Buffer.alloc(1024 * 1024, 42);
    writeFileSync(join(workspaceRoot, 'data.bin'), large);
    writeFileSync(join(workspaceRoot, 'small.txt'), '작은 파일');
    for (const name of ['.env', 'private.pem', 'id_rsa', 'credentials.json']) {
      writeFileSync(join(workspaceRoot, name), large);
    }
    for (const folder of ['.git', 'node_modules', 'external']) {
      const dir = folder === 'external' ? mkdirSync(join(base, folder), { recursive: true })! : mkdirSync(join(workspaceRoot, folder), { recursive: true })!;
      writeFileSync(join(dir, 'data.bin'), large);
    }
    symlinkSync(join(base, 'external'), join(workspaceRoot, 'linked'), 'junction');
    const scan = scanLargeFiles({ workspaceRoot, minFileSizeMb: 1 });
    expect(scan.ok).toBe(true);
    expect(scan.files.map(file => file.relativePath)).toEqual(['data.bin']);
    expect(scan.skippedSecrets).toBeGreaterThan(0);
    const explicit = scanLargeFiles({ workspaceRoot, minFileSizeMb: 1, includePaths: ['.env', 'small.txt', 'linked/data.bin'] });
    expect(explicit.files.map(file => file.relativePath)).toEqual(['small.txt']);
  });

  it('로컬 중복을 제거하고 원본을 복원하며 변조와 금지 경로를 거부한다', async () => {
    const service = createDriveBackupService({ userData, tokenStore, isEstopActive: () => false });
    const project = { workspaceRoot, projectId: 'project', settings };
    const original = Buffer.alloc(1024 * 1024, 7);
    const source = join(workspaceRoot, 'data.bin');
    writeFileSync(source, original);
    expect((await service.runBackup(project)).ok).toBe(true);
    const copied = await service.runBackup(project);
    expect(copied.deduplicatedCount).toBe(1);
    const record = copied.record!;
    const entry = record.files[0]!;
    rmSync(source);
    const restore = { ...project, backupId: record.backupId, relativePath: entry.relativePath };
    expect(await service.restoreBackup(restore)).toMatchObject({ ok: true, verifiedSha256: true });
    expect(readFileSync(source)).toEqual(original);
    const { readdirSync } = await import('node:fs');
    const backups = join(localFolderPath, 'AI-Stro-Backups');
    const blob = join(backups, readdirSync(backups)[0]!, 'blobs', entry.sha256);
    const altered = Buffer.from(original);
    altered[0] = 8;
    writeFileSync(blob, altered);
    expect(await service.restoreBackup(restore)).toMatchObject({ ok: false, verifiedSha256: false });
    expect(readFileSync(source)).toEqual(original);
    writeFileSync(join(workspaceRoot, '.env'), '보존');
    for (const relativePath of ['../escape', '.env', 'data.bin:stream']) {
      expect((await service.restoreBackup({ ...restore, relativePath })).ok).toBe(false);
    }
    expect(readFileSync(join(workspaceRoot, '.env'), 'utf8')).toBe('보존');
    expect((await service.runBackup({ ...project, settings: { ...settings, localFolderPath: workspaceRoot } })).ok).toBe(false);
  });

  it('Drive 청크 업로드와 무결성 검증 복원을 모의 실행한다', async () => {
    const original = Buffer.alloc(8 * 1024 * 1024 + 17, 17);
    const source = join(workspaceRoot, 'data.bin');
    writeFileSync(source, original);
    expect(tokenStore.save({ accessToken: 'drive-access' })).toBe(true);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { location: 'https://www.googleapis.com/upload/session' } }))
      .mockResolvedValueOnce(new Response(null, { status: 308, headers: { range: 'bytes=0-8388607' } }))
      .mockResolvedValueOnce(Response.json({ id: 'remote_123' }))
      .mockResolvedValueOnce(new Response(new Uint8Array(original)))
      .mockResolvedValueOnce(new Response(new Uint8Array(original.length)));
    const service = createDriveBackupService({ userData, tokenStore, fetchImpl, isEstopActive: () => false });
    const project = { workspaceRoot, projectId: 'project', settings: { ...settings, mode: 'google-drive' as const, googleDriveFolderId: 'folder_123' } };
    const result = await service.runBackup(project);
    expect(result.record?.files[0]?.remoteFileId).toBe('remote_123');
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable');
    for (const [index, range] of ['bytes 0-8388607/8388625', 'bytes 8388608-8388624/8388625'].entries()) {
      const init = fetchImpl.mock.calls[index + 1]?.[1];
      expect(init).toMatchObject({ method: 'PUT', redirect: 'manual' });
      expect(new Headers(init?.headers).get('Content-Range')).toBe(range);
    }
    rmSync(source);
    const restore = { ...project, backupId: result.record!.backupId, relativePath: 'data.bin' };
    expect((await service.restoreBackup(restore)).verifiedSha256).toBe(true);
    expect(readFileSync(source)).toEqual(original);
    expect(fetchImpl.mock.calls[3]?.[0]).toBe('https://www.googleapis.com/drive/v3/files/remote_123?alt=media');
    expect((await service.restoreBackup(restore)).ok).toBe(false);
    expect(readFileSync(source)).toEqual(original);
  }, 20_000);

  it('외부 세션 URL과 HTTP 리다이렉트를 거부하고 E-STOP에서 네트워크 요청을 시작하지 않는다', async () => {
    writeFileSync(join(workspaceRoot, 'data.bin'), '백업');
    tokenStore.save({ accessToken: 'drive-access' });
    let stopped = false;
    const evilUrl = 'https://evil.example.com/session';
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { location: evilUrl } }))
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: evilUrl } }));
    const service = createDriveBackupService({ userData, tokenStore, fetchImpl, isEstopActive: () => stopped });
    const project = { workspaceRoot, projectId: 'project', settings: { ...settings, mode: 'google-drive' as const, googleDriveFolderId: 'folder_123' } };
    const run = { ...project, relativePaths: ['data.bin'] };
    expect((await service.runBackup(run)).ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await service.runBackup(run)).ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    stopped = true;
    expect((await service.runBackup(run)).ok).toBe(false);
    expect((await service.restoreBackup({ ...project, backupId: 'existing', relativePath: 'data.bin' })).ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('토큰과 갱신 결과를 암호문으로 저장하고 삭제한다', async () => {
    const input = { refreshToken: 'test-refresh-value', clientId: 'test-client-id', clientSecret: 'test-client-secret' };
    expect(tokenStore.hasToken()).toBe(false);
    expect(tokenStore.save(input)).toBe(true);
    expect(tokenStore.hasToken()).toBe(true);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: 'updated-access-value' }));
    expect(await resolveAccessToken(tokenStore, fetchImpl)).toBe('updated-access-value');
    expect(fetchImpl).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.objectContaining({ redirect: 'error' }));
    const cipher = readFileSync(join(userData, 'drive-oauth.bin'));
    for (const secret of [...Object.values(input), 'updated-access-value']) expect(cipher.includes(secret)).toBe(false);
    expect(tokenStore.read()?.accessToken).toBe('updated-access-value');
    expect(tokenStore.clear()).toBe(true);
    expect(tokenStore.hasToken()).toBe(false);
    expect(() => readFileSync(join(userData, 'drive-oauth.bin'))).toThrow();
  });

  it('SEC-D01: 복원 스트림이 entry.sizeBytes를 초과하면 즉시 중단하고 임시 파일을 삭제한다', async () => {
    const original = Buffer.from('hello-world');
    const source = join(workspaceRoot, 'data.bin');
    writeFileSync(source, original);
    tokenStore.save({ accessToken: 'drive-access' });
    const oversized = Buffer.alloc(original.length + 1024, 9);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { location: 'https://www.googleapis.com/upload/session' } }))
      .mockResolvedValueOnce(Response.json({ id: 'remote_oversized' }))
      .mockResolvedValueOnce(new Response(new Uint8Array(oversized)));
    const service = createDriveBackupService({ userData, tokenStore, fetchImpl, isEstopActive: () => false });
    const project = { workspaceRoot, projectId: 'project', settings: { ...settings, mode: 'google-drive' as const, googleDriveFolderId: 'folder_123' } };
    const backed = await service.runBackup({ ...project, relativePaths: ['data.bin'] });
    expect(backed.ok).toBe(true);
    rmSync(source);
    const restored = await service.restoreBackup({ ...project, backupId: backed.record!.backupId, relativePath: 'data.bin' });
    expect(restored).toMatchObject({ ok: false, verifiedSha256: false });
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(workspaceRoot).filter(name => name.startsWith('.ai-stro-'))).toEqual([]);
  });

  it('SEC-D02: prod.env·.npmrc·id_ecdsa·vault.kdbx 등 소형 비밀 파일을 includePaths에서도 차단한다', () => {
    const secrets = ['prod.env', 'staging.env', '.npmrc', '.envrc', 'id_ecdsa', 'vault.kdbx', 'vpn.ovpn', 'app.keystore'];
    for (const name of secrets) writeFileSync(join(workspaceRoot, name), 'secret-data');
    writeFileSync(join(workspaceRoot, 'safe.txt'), 'ok');
    const scan = scanLargeFiles({ workspaceRoot, minFileSizeMb: 1, includePaths: [...secrets, 'safe.txt'] });
    expect(scan.ok).toBe(true);
    expect(scan.files.map(file => file.relativePath)).toEqual(['safe.txt']);
    expect(scan.skippedSecrets).toBe(secrets.length);
  });

  it('SEC-D03: 중첩 **/ 제외 패턴에서도 ReDoS 없이 50ms 이내로 완료한다', () => {
    const nested = join(workspaceRoot, 'a', 'b', 'c', 'd', 'e', 'f');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'x'.repeat(80) + '.bin'), Buffer.alloc(1024 * 1024, 1));
    const started = performance.now();
    const scan = scanLargeFiles({
      workspaceRoot,
      minFileSizeMb: 1,
      excludePatterns: ['**/**/**/**/**/**/**/**/**/**/**/nomatch'],
    });
    const elapsed = performance.now() - started;
    expect(scan.ok).toBe(true);
    expect(scan.files).toHaveLength(1);
    expect(elapsed).toBeLessThan(50);
  });

  it('SEC-D04: 루트 드라이브, LOCALAPPDATA/APPDATA, 앱 userData(상위/하위 포함) 로컬 백업 경로를 차단한다', async () => {
    const service = createDriveBackupService({ userData, tokenStore, isEstopActive: () => false });
    writeFileSync(join(workspaceRoot, 'data.bin'), Buffer.alloc(1024 * 1024, 3));
    const driveRoot = process.platform === 'win32' ? 'C:\\' : '/';
    const userDataSub = join(userData, 'sub');
    const localAppData = process.env.LOCALAPPDATA!;
    const appData = process.env.APPDATA!;
    mkdirSync(userDataSub, { recursive: true });
    mkdirSync(localAppData, { recursive: true });
    mkdirSync(appData, { recursive: true });
    for (const blocked of [driveRoot, userData, userDataSub, base, localAppData, appData]) {
      const result = await service.runBackup({
        workspaceRoot,
        projectId: 'project',
        settings: { ...settings, localFolderPath: blocked },
      });
      expect(result.ok, `should block ${blocked}`).toBe(false);
    }
  });

  it('SEC-D05: 5 MiB를 초과하거나 형식이 잘못된 manifest.json을 거부한다', async () => {
    const service = createDriveBackupService({ userData, tokenStore, isEstopActive: () => false });
    const project = { workspaceRoot, projectId: 'project', settings };
    writeFileSync(join(workspaceRoot, 'data.bin'), Buffer.alloc(1024 * 1024, 5));
    expect((await service.runBackup(project)).ok).toBe(true);
    const { readdirSync } = await import('node:fs');
    const backups = join(localFolderPath, 'AI-Stro-Backups');
    const manifestPath = join(backups, readdirSync(backups)[0]!, 'manifest.json');
    writeFileSync(manifestPath, ' '.repeat(5 * 1024 * 1024 + 16));
    expect(service.listBackups(project).ok).toBe(false);
  });

  it('SEC-D06: expiresAt 만료 60초 전 자동 갱신 및 401 응답 시 forceRefresh 1회 재시도를 수행한다', async () => {
    const now = Date.now();
    expect(tokenStore.save({
      accessToken: 'expiring-token',
      refreshToken: 'refresh-1',
      clientId: 'cid',
      clientSecret: 'csec',
      expiresAt: now + 30_000,
    })).toBe(true);
    const tokenFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ access_token: 'fresh-token', expires_in: 3600 }),
    );
    expect(await resolveAccessToken(tokenStore, tokenFetch, { now: () => now })).toBe('fresh-token');
    expect(tokenStore.read()?.expiresAt).toBe(now + 3_600_000);

    writeFileSync(join(workspaceRoot, 'tiny.bin'), 'abc');
    const driveFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'retried-token', expires_in: 3600 }))
      .mockResolvedValueOnce(new Response(null, { headers: { location: 'https://www.googleapis.com/upload/session' } }))
      .mockResolvedValueOnce(Response.json({ id: 'remote_retry_1' }));
    const service = createDriveBackupService({ userData, tokenStore, fetchImpl: driveFetch, isEstopActive: () => false });
    const result = await service.runBackup({
      workspaceRoot,
      projectId: 'project',
      settings: { ...settings, mode: 'google-drive', googleDriveFolderId: 'folder_123' },
      relativePaths: ['tiny.bin'],
    });
    expect(result.ok).toBe(true);
    expect(result.record?.files[0]?.remoteFileId).toBe('remote_retry_1');
    expect(new Headers(driveFetch.mock.calls[2]?.[1]?.headers).get('authorization')).toBe('Bearer retried-token');
  });
});
