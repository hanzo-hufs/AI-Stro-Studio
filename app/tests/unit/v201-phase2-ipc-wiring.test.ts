import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { previewKindFromPath } from '../../contracts/preview-viewer';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { createSetupSessionHost } from '../../src/main/ipc/setup-session-host';
import { classifyRemoteInvokeChannel, isRemoteEventAllowed } from '../../src/main/remote-host/rpc-policy';

it('accepts 64,000 characters and copies Set-UP references into the project', async () => {
  const schema = INVOKE_SCHEMAS['setup-session:action'];
  const text = 'a'.repeat(64_000);
  for (const action of [
    { type: 'start', topic: text }, { type: 'answer', text }, { type: 'revise-plan', feedback: text },
  ]) {
    expect(schema.safeParse({ projectId: 'sample', action }).success).toBe(true);
  }
  const files = [{ name: 'scope.txt', bytesBase64: Buffer.from('Goal: test the workflow').toString('base64') }];
  const request = { projectId: 'sample', action: { type: 'start', topic: text, attachments: files } } as const;
  expect(schema.safeParse(request).success).toBe(true);
  expect(schema.safeParse({ ...request, action: { ...request.action, topic: text + 'a' } }).success).toBe(false);
  expect(schema.safeParse({ ...request, action: { ...request.action, attachments: Array(11).fill(files[0]) } }).success).toBe(false);
  expect(classifyRemoteInvokeChannel('setup-session:action', request)).toBe('LOCAL_ONLY');

  const root = mkdtempSync(path.join(tmpdir(), 'aistro-setup-'));
  const project = { id: 'sample', name: 'Sample', dirPath: root, plans: {} } as ProjectSummary & { dirPath: string };
  const host = createSetupSessionHost({
    findProject: async () => project, pushChanged: vi.fn(), isStopped: () => false,
    globalPlans: vi.fn(), diagnose: vi.fn(), bindRoles: vi.fn(),
  });
  try {
    await expect(host.action(request)).resolves.toMatchObject({
      ok: true, state: { interview: { planDraft: { referenceFiles: ['docs/references/scope.txt'] } } },
    });
    expect(readFileSync(path.join(root, 'docs/references/scope.txt'), 'utf8')).toBe('Goal: test the workflow');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('inspects a local APK and rejects scrcpy startup during E-STOP', async () => {
  for (const suffix of ['scrcpy-status', 'scrcpy-install', 'scrcpy-start', 'scrcpy-stop', 'scrcpy-input', 'apk-inspect']) {
    expect(classifyRemoteInvokeChannel('android-emulator:' + suffix, {})).toBe('LOCAL_ONLY');
  }
  expect(isRemoteEventAllowed('android-emulator:scrcpy-frame')).toBe(false);
  expect(previewKindFromPath('app.apk')).toBe('apk');

  const root = mkdtempSync(path.join(tmpdir(), 'aistro-apk-'));
  const services = await createAppServices({
    userDataDir: root, resourcesPath: root, push: vi.fn<PushFn>(), updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  try {
    const apkPath = path.join(root, 'app.apk');
    const zipEnd = Buffer.alloc(22);
    zipEnd.writeUInt32LE(0x06054b50);
    writeFileSync(apkPath, zipEnd);
    await expect(services.handlers.invoke['android-emulator:apk-inspect']({ apkPath }))
      .resolves.toMatchObject({ ok: true, info: { fileName: 'app.apk', entryCount: 0 } });
    services.handlers.send['chain:estop']({ active: true });
    await expect(services.handlers.invoke['android-emulator:scrcpy-start']({ serial: 'emulator-5554' }))
      .resolves.toMatchObject({ ok: false });
  } finally {
    await services.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
