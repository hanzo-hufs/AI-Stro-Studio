/**
 * TASK-180 REQ-2·3(Q-27:2 · DEC-95 · DEC-263): `app-services.ts`·`index.ts`의 안전 종료 배선.
 * - 실제 `createAppServices`로 `app:shutdown-start`/`app:shutdown-cancel` 핸들러를 호출해 진행 푸시·표식 파일·종료 훅을 확인한다(CLI 프로세스·워처는 모의).
 * - 구조 규칙(C-02 보안 규칙 2): 안전 종료 진입점은 사용자 클릭 핸들러와 창 닫기·before-quit 판정뿐이다 — 체이닝·자동 배정 등 내부 호출처 0건.
 */
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ShutdownProgressPayload } from '../../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

async function setup() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-shutdown-wiring-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({ close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined }));
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => { throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.'); });
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  const push = vi.fn<PushFn>();
  const hooks = { cleanupPreview: vi.fn(), quit: vi.fn() };
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push, showNotification: vi.fn(), shutdownHooks: hooks,
    getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  const pushed = () => push.mock.calls.flatMap(([channel, payload]) => channel === 'app:shutdown-progress' ? [payload as ShutdownProgressPayload] : []);
  return {
    root, userDataDir, services, hooks, pushed, invoke: services.handlers.invoke,
    /** 종료 흐름이 서비스를 이미 정리한 경우(훅 호출 뒤)에는 dispose를 되풀이하지 않는다. */
    async close(disposeServices: boolean) { if (disposeServices) await services.dispose(); home.mockRestore(); await rm(root, { recursive: true, force: true }); },
  };
}

describe('app:shutdown-* 핸들러(실제 서비스 배선)', () => {
  it('열린 세션이 없으면 hasActiveSessions=false, 종료 흐름은 시작 전(isActive=false)이다 — index.ts가 모달 없이 바로 종료하는 근거', async () => {
    const t = await setup();
    try {
      expect(t.services.shutdown.hasActiveSessions()).toBe(false);
      expect(t.services.shutdown.isActive()).toBe(false);
    } finally { await t.close(true); }
  });

  it('app:shutdown-cancel: 시작 전에는 not-running과 idle 상태를 돌려준다', async () => {
    const t = await setup();
    try {
      const result = await t.invoke['app:shutdown-cancel']({});
      expect(result).toMatchObject({ ok: false, reason: 'not-running', progress: { flow: 'idle' } });
    } finally { await t.close(true); }
  });

  it('app:shutdown-start: 흐름이 시작되고 진행 상태가 app:shutdown-progress로 푸시되며, 끝나면 정리 뒤 종료 훅이 한 번 불린다', async () => {
    const t = await setup();
    try {
      const result = await t.invoke['app:shutdown-start']({});
      expect(result).toMatchObject({ ok: true, started: true, progress: { flow: 'running', kind: 'normal' } });
      expect(t.services.shutdown.isActive()).toBe(true);
      await vi.waitFor(() => expect(t.hooks.quit).toHaveBeenCalledTimes(1), { timeout: 15_000 });
      const pushed = t.pushed();
      expect(pushed.length).toBeGreaterThan(3);
      expect(pushed[0]?.flow).toBe('running');
      expect(pushed.at(-1)?.flow).toBe('finished');
      expect(t.hooks.cleanupPreview).toHaveBeenCalledTimes(1);
      // 열린 프로젝트가 없으므로 인수인계서는 userData/shutdown 폴백에 남는다(프로젝트 폴더를 건드리지 않는다).
      const handover = await readFile(path.join(t.userDataDir, 'shutdown', 'RESTART_HANDOVER.md'), 'utf8');
      expect(handover.length).toBeGreaterThan(0);
      // 같은 흐름 중복 시작은 새 흐름을 만들지 않는다.
      expect(await t.invoke['app:shutdown-start']({})).toMatchObject({ ok: true, started: false });
      expect(t.hooks.quit).toHaveBeenCalledTimes(1);
    } finally { await t.close(false); }
  });

  it('app:shutdown-start({force:true}): 즉시 강제 종료 표식을 남기고 정리·종료한다', async () => {
    const t = await setup();
    try {
      const result = await t.invoke['app:shutdown-start']({ force: true });
      expect(result).toMatchObject({ ok: true, started: true, progress: { flow: 'forced', kind: 'forced', forcedMarkerWritten: true } });
      await vi.waitFor(() => expect(t.hooks.quit).toHaveBeenCalledTimes(1), { timeout: 15_000 });
      const marker = JSON.parse(await readFile(path.join(t.userDataDir, 'shutdown', 'RESTART_FORCED.json'), 'utf8')) as { kind: string };
      expect(marker.kind).toBe('forced');
    } finally { await t.close(false); }
  });

  it('서비스 정리는 겹쳐 불러도 한 번만 돈다(안전 종료의 정리 단계와 빠른 종료가 겹치는 경우)', async () => {
    const t = await setup();
    try {
      const first = t.services.dispose();
      expect(t.services.dispose()).toBe(first);
      await first;
      expect(t.services.dispose()).toBe(first);
    } finally { await t.close(false); }
  });

  it('force는 정확히 true일 때만 강제다(문자열은 일반 시작으로 본다)', async () => {
    const t = await setup();
    try {
      const result = await t.invoke['app:shutdown-start']({ force: 'true' } as unknown as { force?: boolean });
      expect(result.progress.kind).toBe('normal');
      await vi.waitFor(() => expect(t.hooks.quit).toHaveBeenCalledTimes(1), { timeout: 15_000 });
    } finally { await t.close(false); }
  });
});

// ── 구조 검증: 내부 호출처 0건 ─────────────────────────────────────────────────────────────

const MAIN = path.resolve(__dirname, '../../../src/main');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sources(full) : full.endsWith('.ts') ? [full] : [];
  });
}
const rel = (file: string) => path.relative(MAIN, file).replaceAll('\\', '/');

describe('구조: 안전 종료 진입점은 사용자 클릭·창 닫기/before-quit뿐(C-02 보안 규칙 2)', () => {
  const all = sources(MAIN).map(file => ({ file: rel(file), text: readFileSync(file, 'utf8') }));

  it('`app:shutdown-start`/`cancel` 채널 이름은 채널 표·스키마·preload 다리·핸들러 정의 밖의 어떤 메인 코드도 쓰지 않는다(주석 제외)', () => {
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');
    const users = all.filter(({ text }) => /app:shutdown-(start|cancel)/.test(code(text))).map(({ file }) => file).sort();
    expect(users).toEqual(['ipc/app-services.ts', 'ipc/channels.ts', 'ipc/schemas.ts', 'preload.ts', 'remote-host/rpc-policy.ts']);
  });

  it('`services.shutdown.start`는 index.ts의 창 닫기·before-quit 두 곳에서만 호출된다', () => {
    const callers = all.flatMap(({ file, text }) => [...text.matchAll(/shutdown\.start\(/g)].map(() => file));
    expect(callers).toEqual(['index.ts', 'index.ts']);
    const index = all.find(({ file }) => file === 'index.ts')!.text;
    const closeBlock = index.slice(index.indexOf("win.on('close'"), index.indexOf("win.on('closed'"));
    const quitBlock = index.slice(index.indexOf("app.on('before-quit'"), index.indexOf("app.on('window-all-closed'"));
    expect(closeBlock).toContain('shutdown.start(false)');
    expect(quitBlock).toContain('shutdown.start(false)');
    expect(index).not.toMatch(/shutdown\.start\(true\)/); // 강제 종료는 사용자 모달에서만(IPC)
  });

  it('체이닝·자동 배정·리뷰 큐·실패 대체 모듈은 안전 종료 컨트롤러(shutdown 인덱스·controller·orchestrator)를 가져오지 않는다(순수 마스킹 유틸 shutdown/mask는 허용)', () => {
    const forbidden = /^(chain-engine|failover|projects)\/|^ipc\/(auto-dispatch|chain-bridge|review-queue|dispatch-|report-reminder|choice-marker-guard)/;
    const controllerImport = /from '(\.\.\/)+shutdown(\/index|\/controller|\/orchestrator)?'/;
    const offenders = all.filter(({ file, text }) => forbidden.test(file) && controllerImport.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('창 닫기와 before-quit는 같은 판정 함수(currentQuitDecision → decideQuit)를 쓰고, 종료 훅은 정리 완료 표시 뒤 실제 종료한다', () => {
    const index = all.find(({ file }) => file === 'index.ts')!.text;
    expect(index.match(/currentQuitDecision\(/g)?.length).toBeGreaterThanOrEqual(3); // 정의 + 창 닫기 + before-quit
    expect(index).toContain('decideQuit(');
    expect(index).toContain('quit: () => { quitCleanupDone = true; app.quit(); }');
  });

  it('창이 없으면 안전 종료를 시작하지 않는다(화면 없는 종료 흐름 방지), 안전 종료 중에는 자동 배정 큐를 멈춘다', () => {
    const index = all.find(({ file }) => file === 'index.ts')!.text;
    expect(index).toMatch(/hasActiveSessions: mainWindow !== null && !mainWindow\.isDestroyed\(\)/);
    const services = all.find(({ file }) => file === 'ipc/app-services.ts')!.text;
    expect(services).toMatch(/isPaused: id => stopped \|\| disposed \|\| shutdownRunning\(\)/);
  });
});
