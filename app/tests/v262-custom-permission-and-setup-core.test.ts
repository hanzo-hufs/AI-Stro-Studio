import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../contracts/ipc-channels';
import type { ApprovalRequestedEvent } from '../contracts/protocol-engine';
import { triageApproval } from '../src/main/failover/approval-triage';
import {
  buildCustomPermissionPreset, CUSTOM_PERMISSION_CATEGORIES, customPermissionCategoryState,
  evaluateCustomPermissionApproval, normalizeCustomPermissionName, shouldAutoAllowHighCostDispatch,
  toggleCustomPermissionCategory,
} from '../src/main/failover/custom-permission';
import { planAutoDispatch, type AutoDispatchInput } from '../src/main/ipc/auto-dispatch';
import { createDispatchConfirm, createDispatchRunner, type DispatchDeps } from '../src/main/ipc/dispatch-confirm';
import { createGlobalSettings, recommendWritableProjectsDir } from '../src/main/projects/global-settings';
import { prepareQuickGistSetup } from '../src/main/remote-host/auto-setup';
import type { CloudflaredExecFileFn } from '../src/main/remote-host/prerequisites';
import { diagnoseSetup, DIAGNOSE_PROBE_TIMEOUT_MS } from '../src/main/setup/diagnose';
import { createSetupHelperService, parseSetupHelperReply } from '../src/main/setup/helper-service';
import { createSetupInstaller } from '../src/main/setup/installer';
import { createSetupSession, SetupSession } from '../src/main/setup-session/session';
import { createUpdaterService } from '../src/main/updater/service';

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aistro-v262-'));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const plans = { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'free' } as const;
const roles = [{ rank: 'Body', dept: '구현', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }] as const;
const approvalEvent: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-15T00:00:00.000Z', turnId: 't1',
  approvalId: 'a1', toolCallId: null, toolName: 'Bash', kind: 'command', title: '명령', detail: 'npm test',
  changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};

describe('사용자지정 권한', () => {
  it('6개 대주제의 19개 소주제를 제공하고 일괄 선택 상태를 계산한다', () => {
    expect(CUSTOM_PERMISSION_CATEGORIES).toHaveLength(6);
    const ids = CUSTOM_PERMISSION_CATEGORIES.flatMap(category => category.items.map(item => String(item.id)));
    expect(new Set(ids).size).toBe(19);
    expect(normalizeCustomPermissionName('   ')).toBe('사용자지정 권한');
    expect(Array.from(normalizeCustomPermissionName('😀'.repeat(33)))).toHaveLength(32);
    const ask = buildCustomPermissionPreset('ask');
    expect(customPermissionCategoryState(ask, 'files')).toBe('unchecked');
    expect(customPermissionCategoryState(buildCustomPermissionPreset('proactive'), 'files')).toBe('indeterminate');
    expect(customPermissionCategoryState(toggleCustomPermissionCategory(ask, 'files', true), 'files')).toBe('checked');
  });

  it('전체 선택에서도 안전선과 미분류 요청을 확인으로 보낸다', () => {
    const profile = buildCustomPermissionPreset('full-access');
    for (const reason of ['stopped', 'secret-file', 'protected-meta-path', 'obfuscated-command', 'web-content-tainted']) {
      expect(evaluateCustomPermissionApproval(profile, ['file-read'], [reason])).toBe('escalate');
    }
    expect(evaluateCustomPermissionApproval(profile, [])).toBe('escalate');
    expect(evaluateCustomPermissionApproval(profile, ['file-read'])).toBe('allow');
  });

  it('권한별 G-19 자동 전달 설정을 판정한다', () => {
    expect(shouldAutoAllowHighCostDispatch({})).toBe(false);
    expect(shouldAutoAllowHighCostDispatch({ permissionMode: 'full-access' })).toBe(true);
    expect(shouldAutoAllowHighCostDispatch({ permissionMode: 'full-access', allowHighCostAutoDispatch: false })).toBe(false);
    expect(shouldAutoAllowHighCostDispatch({ permissionMode: 'proactive', allowHighCostAutoDispatch: true })).toBe(true);
    expect(shouldAutoAllowHighCostDispatch({ permissionMode: 'custom', allowHighCostAutoDispatch: true })).toBe(false);
    expect(shouldAutoAllowHighCostDispatch({ customProfile: buildCustomPermissionPreset('full-access') })).toBe(true);
  });

  it('실제 승인 분류에서 기존 모드와 프로필 판정을 구분하고 잠금 사유를 보존한다', async () => {
    const workspaceRoot = await tempDir();
    const input = { event: approvalEvent, workspaceRoot, permissionMode: 'proactive' };
    const full = buildCustomPermissionPreset('full-access');
    expect(triageApproval(input)).toEqual({ route: 'auto', reasons: [] });
    expect(triageApproval({ ...input, customProfile: buildCustomPermissionPreset('ask') }).route).toBe('user');
    expect(triageApproval({ ...input, customProfile: full }).route).toBe('auto');
    expect(triageApproval({ ...input, customProfile: full, estopActive: true }).reasons).toContain('stopped');
    expect(triageApproval({ ...input, customProfile: full, webTainted: true }).route).toBe('user');
    for (const event of [
      { ...approvalEvent, detail: 'git push origin main' },
      { ...approvalEvent, detail: 'Get-Content .env' },
      { ...approvalEvent, detail: 'Get-Content .git/config' },
      { ...approvalEvent, detail: 'powershell -EncodedCommand AAAAAAAAAAAA' },
      { ...approvalEvent, detail: 'touch AGENTS.md' },
    ]) {
      expect(triageApproval({ ...input, event, customProfile: full }).route).toBe('user');
    }
    const edit = { ...approvalEvent, kind: 'file-change' as const, detail: 'file_path: notes.txt',
      changes: [{ kind: 'update' as const, path: 'notes.txt', diff: null }] };
    expect(triageApproval({ ...input, event: edit, customProfile: full }).route).toBe('auto');
    expect(triageApproval({ ...input, event: edit, customProfile: { ...full, grants: { 'file-read': true } } }).route).toBe('user');
  });

  it('자동 계획과 실행기에서 같은 G-19 정책을 적용하고 IPC 수동 경계는 유지한다', async () => {
    const input: AutoDispatchInput = {
      event: { type: 'task.issued', ai: 'claude', taskId: 'TASK-262', size: 'M', dep: 'D0', recommendedModel: null, contracts: [] },
      autoDispatch: true, preflightEligible: true, stopped: false, roles, isHighCost: () => true, canComplete: () => true,
    };
    expect(planAutoDispatch(input).reasons).toEqual(['high-cost']);
    expect(planAutoDispatch({ ...input, permissionMode: 'full-access' }).plan?.roleKey).toBe('role-0');
    expect(planAutoDispatch({ ...input, permissionMode: 'full-access', stopped: true }).reasons).toContain('estop');
    expect(planAutoDispatch({ ...input, customProfile: buildCustomPermissionPreset('full-access') }).plan).not.toBeNull();

    const dirPath = await tempDir();
    const tasks = path.join(dirPath, '_ai_hub', 'claude', 'tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'TASK-262.md'), '# 지시서');
    const project: ProjectSummary = {
      id: 'p1', dirPath, name: '테스트', initials: 'T', plans, roles, orgPreset: 'B',
      kitVersion: 'v1', hasHub: true, hasGit: false, lastOpenedAt: '2026-12-15T00:00:00.000Z',
    };
    const setModel = vi.fn<DispatchDeps['setModel']>(async () => true);
    const deps: DispatchDeps = {
      getProject: async () => project, isHighCost: () => true, setModel,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      sendInternal: async () => ({ accepted: true, turnId: 't1' }),
    };
    const request = { projectId: 'p1', taskId: 'TASK-262', roleKey: 'role-0', selection: { model: 'Sonnet 5.5', effort: 'high' } };
    const runner = createDispatchRunner(deps);
    expect((await runner.run(request)).response.error).toContain('G-19');
    const trustedRequest = { ...request, permissionMode: 'full-access' };
    expect((await createDispatchConfirm(deps)(trustedRequest)).error).toContain('G-19');
    expect((await runner.run(trustedRequest)).outcome).toBe('ok');
    expect(setModel).toHaveBeenCalledWith('s1', expect.any(Object), 'user-click');
  });
});

describe('클린 PC 설치·진단·도우미', () => {
  const install = (overrides: Partial<Parameters<typeof createSetupInstaller>[0]> = {}) => createSetupInstaller({
    run: async () => ({ exitCode: 0, stdout: '설치 완료' }), login: async () => true,
    verify: async () => '1.2.3', onProgress: () => undefined, ...overrides,
  });

  it('선행 도구, 특수문자, PowerShell 제한, 빈 오류 출력을 구분한다', async () => {
    expect(await install({ resolveInstaller: () => null }).install('codex', true))
      .toMatchObject({ reason: 'npm-not-found', prerequisite: 'node', message: expect.stringContaining('Node.js(npm)') });
    expect(await install({ resolveInstaller: () => null }).install('git', true))
      .toMatchObject({ reason: 'winget-not-found', manualUrl: 'https://aka.ms/getwinget' });
    const run = vi.fn(async () => ({ exitCode: 1, stdout: '' }));
    expect(await install({ run, resolveInstaller: () => path.resolve('bad&dir', 'npm.cmd') }).install('copilot', true))
      .toMatchObject({ reason: 'unsafe-path' });
    expect(run).not.toHaveBeenCalled();
    expect(await install({ run }).install('git', true)).toMatchObject({ reason: 'empty-output' });
    expect(await install({ installAgy: async () => { throw new Error('PSSecurityException'); } }).install('agy', true))
      .toMatchObject({ reason: 'powershell-blocked', message: expect.stringContaining('PowerShell') });
  });

  it('설치 중단 신호와 경과 이벤트를 전달하고 러너 정리 중 중복 설치를 막는다', async () => {
    vi.useFakeTimers();
    let finish: (() => void) | undefined;
    let activeSignal: AbortSignal | undefined;
    const progress = vi.fn();
    const api = install({ onProgress: progress, runCancellable: (_file, _args, signal) => {
      activeSignal = signal;
      return new Promise(resolve => { finish = () => resolve({ exitCode: null, stdout: '' }); });
    } });
    const pending = api.install('codex', true);
    await vi.advanceTimersByTimeAsync(1_050);
    expect(progress.mock.calls.at(-1)?.[0]).toMatchObject({ phase: 'installing', elapsedMs: expect.any(Number) });
    expect(api.cancelInstall('git')).toBe(false);
    expect(api.cancelInstall('codex')).toBe(true);
    expect(activeSignal?.aborted).toBe(true);
    expect(await pending).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(await api.install('git', true)).toMatchObject({ ok: false, message: '다른 설치가 진행 중입니다.' });
    finish?.();
    await Promise.resolve();
    expect(api.cancelInstall()).toBe(false);
  });

  it('설치됨, 미인증, 미탐지, 차단, 시간 초과를 분리하고 Claude 인증을 인정한다', async () => {
    vi.useFakeTimers();
    const options: Parameters<typeof diagnoseSetup>[0] = {
      locate: async id => id === 'node' ? null : path.resolve('bin', id),
      locateWinget: async () => path.resolve('bin', 'winget'),
      run: async file => {
        if (file.endsWith('codex')) return { exitCode: null, stdout: '', probeStatus: 'blocked' };
        if (file.endsWith('copilot')) return new Promise(() => undefined);
        return { exitCode: 0, stdout: 'v1.2.3' };
      },
      loginState: async () => false, env: {},
    };
    const pending = diagnoseSetup(options);
    await vi.advanceTimersByTimeAsync(DIAGNOSE_PROBE_TIMEOUT_MS);
    const status = await pending;
    expect(status).toMatchObject({ readyForFreeStart: false, wingetAvailable: true });
    expect(status.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'node', installed: false, probeStatus: 'not-found' }),
      expect.objectContaining({ id: 'codex', installed: true, loggedIn: null, probeStatus: 'blocked' }),
      expect.objectContaining({ id: 'copilot', installed: true, loggedIn: null, probeStatus: 'timeout' }),
      expect.objectContaining({ id: 'claude', installed: true, loggedIn: false, probeStatus: 'ok' }),
    ]));
    const login = diagnoseSetup({ ...options, loginState: async id => id === 'claude' });
    await vi.advanceTimersByTimeAsync(DIAGNOSE_PROBE_TIMEOUT_MS);
    expect((await login).readyForFreeStart).toBe(true);
  });

  it('Gemini, Node 선행 안내, 공급자별 API 키, 원격 PC와 실험실 카드를 제공한다', async () => {
    const service = createSetupHelperService({
      diagnose: () => diagnoseSetup({ locate: async () => null, run: async () => ({ exitCode: 1, stdout: '' }), env: {} }),
      createDriver: () => { throw new Error('내장 도우미는 드라이버를 시작하지 않습니다.'); },
      helperWorkspaceDir: await tempDir(), onChunk: () => undefined,
    });
    const send = (message: string) => service.send({ message, cli: 'builtin' });
    for (const message of ['CLI 설치 도와줘', '브라우저 로그인 방법', '제미니 설치']) {
      expect((await send(message)).actions[0]).toMatchObject({ kind: 'install-cli', tool: 'agy' });
    }
    expect((await send('코덱스 설치')).actions[0]).toMatchObject({ kind: 'install-cli', tool: 'node' });
    expect((await send('제미니 API 키')).actions[0]).toMatchObject({ provider: 'gemini', label: 'Gemini API 키 안전하게 입력' });
    expect((await send('PC↔PC 연결')).actions[0]).toMatchObject({ tab: 'remote-pc' });
    expect((await send('커스텀 테마 적용')).actions[0]).toMatchObject({ tab: 'labs' });
    expect(parseSetupHelperReply('<!-- HELPER-ACTION: {"kind":"open-settings-tab","tab":"labs","label":"실험실"} -->').actions)
      .toHaveLength(1);
  });
});

describe('Set-UP 상태와 전역 설정 복구', () => {
  it('인사말과 도움 질문을 입력해도 기획 축을 채우지 않는다', () => {
    const session = createSetupSession({ projectName: '테스트', plans, topic: '안녕하세요 뭘 하면 되나요?' });
    expect(session.getState()).toMatchObject({ phase: 'interviewing', interview: { clarityPct: 0, round: 0 } });
    const result = session.recordInterviewAnswer('모르겠어요');
    expect(result.state.interview).toMatchObject({ clarityPct: 0, round: 0, lastQuestion: expect.stringContaining('예를 들어') });
  });

  it('실패한 조직도를 스냅샷에서 복원하고 재시도 전 2단계 확인을 요구한다', () => {
    const session = createSetupSession({ projectName: '테스트', plans,
      topic: '목표: 일정 관리 웹 앱 만들기\n대상: 팀원\n핵심 기능: 일정 등록\n스택: React' });
    expect(session.confirmPlan().ok).toBe(true);
    expect(session.acknowledgeNotice().ok).toBe(true);
    expect(session.startApply().ok).toBe(true);
    const saved = session.exportSnapshot();
    const recovered = SetupSession.restoreSnapshot(saved);
    expect(recovered?.getState()).toMatchObject({ step: 2, phase: 'org-design', locked: false,
      org: { roles: session.getState().org.roles, noticeAcknowledged: false } });
    const failure = JSON.parse(saved);
    failure.state.phase = 'error';
    failure.state.lastError = '저장 실패';
    const retry = SetupSession.restoreSnapshot(JSON.stringify(failure))?.retry();
    expect(retry?.state).toMatchObject({ step: 2, phase: 'org-design', lastError: null,
      interview: session.getState().interview, org: { roles: session.getState().org.roles } });
    expect(SetupSession.restoreSnapshot('{"version":1,"state":{}}')).toBeNull();
  });

  it('설정의 정상 필드를 살리고 손상 원본의 바이트를 백업한다', async () => {
    const userDataDir = await tempDir();
    const service = createGlobalSettings({ userDataDir });
    const file = path.join(userDataDir, 'settings.json');
    const stored = { ...(await service.read()).settings, officeAnimation: '미지원', terminalFontSize: 19,
      notifications: { onApproval: false, onReportComplete: '깨진 값', onQuotaAlert: false }, obsolete: true };
    const raw = JSON.stringify(stored);
    await writeFile(file, raw);
    const [first, second] = await Promise.all([service.read(), service.read()]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ recoveredFromCorrupt: true, settings: { terminalFontSize: 19, officeAnimation: '2fps',
      notifications: { onApproval: false, onReportComplete: true, onQuotaAlert: false } } });
    const backups = (await readdir(userDataDir)).filter(name => /^settings\.json\.corrupt-\d+\.bak$/.test(name));
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(userDataDir, backups[0]!), 'utf8')).toBe(raw);
    expect(await readFile(file, 'utf8')).toBe(raw);
    expect(await service.update({ patch: { terminalFontSize: 20 } })).toMatchObject({ ok: true });
    expect(await service.read()).not.toHaveProperty('recoveredFromCorrupt');
    await writeFile(file, '{');
    expect(await service.read()).toMatchObject({ recoveredFromCorrupt: true });
    const documents = path.join(userDataDir, 'Documents');
    expect(recommendWritableProjectsDir(path.join(userDataDir, 'blocked'), userDataDir, documents,
      candidate => candidate === path.join(documents, 'AI-Stro'))).toBe(path.join(documents, 'AI-Stro'));
  });
});

describe('Quick+Gist와 PC 업데이터', () => {
  it.each(['gh-missing', 'gh-not-logged-in', 'cloudflared-download-failed'] as const)('%s 단계와 세부 원인을 반환한다', async stage => {
    const calls: string[] = [];
    const execFile: CloudflaredExecFileFn = (_file, args, _options, callback) => {
      calls.push(args[0]!);
      if (args[0] === '--version') {
        callback(stage === 'gh-missing' ? Object.assign(new Error(), { code: 'ENOENT' }) : null, 'gh version 2.0', '');
      } else callback(stage === 'gh-not-logged-in' ? new Error() : null, 'synthetic_test_token', '');
    };
    const fetchImpl = vi.fn<typeof fetch>(async () => { calls.push('download'); return new Response(null, { status: 503 }); });
    const result = await prepareQuickGistSetup({ userDataDir: await tempDir(), gh: { execFile },
      detectedCloudflared: { installed: false, version: null }, installCloudflared: true, fetchImpl });
    expect(result).toMatchObject({ ok: false, stage, detail: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('synthetic_test_token');
    if (stage === 'gh-missing') expect(calls).toEqual(['--version']);
    else if (stage === 'gh-not-logged-in') expect(calls).toEqual(['--version', 'auth']);
    else if (process.platform === 'win32' && process.arch === 'x64') {
      expect(calls).toEqual(['--version', 'auth', 'download']);
      expect(result).toMatchObject({ detail: 'http-503' });
    }
  });

  it.each(['shutdown-aborted', 'spawn-failed'] as const)('%s 원인과 안내를 상태에 남긴다', async reason => {
    const userDataDir = await tempDir();
    const filePath = path.join(userDataDir, 'AI-Stro-Setup-2.6.2.exe');
    await writeFile(filePath, '설치기 모의 데이터');
    const spawn = vi.fn(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      setImmediate(() => child.emit('error', Object.assign(new Error('비공개 경로'), { code: 'EACCES' })));
      return child;
    });
    const onInstallerLaunched = vi.fn();
    const service = createUpdaterService({ userDataDir, currentVersion: '2.6.1', platform: 'win32', spawn, onInstallerLaunched,
      runSafeShutdown: async () => {
        if (reason === 'shutdown-aborted') throw Object.assign(new Error('비공개 경로'), { code: 'EBUSY' });
      },
    });
    expect((await service.stageLocalBuildUpdate({ version: '2.6.2', filePath })).status).toBe('downloaded');
    const result = await service.installUpdate();
    expect(result).toMatchObject({ ok: false, reason, message: expect.stringContaining('설치 파일을 다시 받') });
    expect(result.message).toContain(reason === 'shutdown-aborted' ? 'EBUSY' : 'EACCES');
    expect(result.message).not.toContain('비공개 경로');
    expect(service.getState()).toMatchObject({ reason, message: result.message });
    expect(spawn).toHaveBeenCalledTimes(reason === 'shutdown-aborted' ? 0 : 1);
    expect(onInstallerLaunched).not.toHaveBeenCalled();
  });
});
