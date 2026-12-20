import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DeveloperModePolicyException } from '../../contracts/ipc-channels';
import type { ApprovalRequestedEvent } from '../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { triageApproval } from '../../src/main/failover/approval-triage';
import { NativeChatView } from '../../src/renderer/components/session/NativeChatView';
import { emptyChatView } from '../../src/renderer/logic/chat-stream';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAppServices } from '../../src/main/ipc/app-services';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));

it('메인 IPC가 개발자 모드 저장, 긴급 정지, 감사 및 기본값 복구를 처리한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-dev-mode-')));
  const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  try {
    const userDataDir = path.join(root, 'profile');
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push: vi.fn(), trashItem: async () => undefined,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '',
      getPreviewHost: () => ({ show: vi.fn(), setBounds: vi.fn(), close: vi.fn(), activeViewCount: () => 3 }),
    });
    try {
      const { invoke, send } = services.handlers;
      const apply = invoke['dev-mode:apply-exception'];
      const update = invoke['settings:global-update'];
      const dirPath = path.join(root, 'workspace');
      await mkdir(dirPath);
      const created = await invoke['project:create']({
        mode: 'open', name: 'workspace', dirPath, kitVersion: '1.0.0', initGit: false,
        topic: '검증', orgPreset: 'A', roles: [
          { rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        ],
        plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled' },
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const request = { projectId: created.project!.id, kind: 'command-prefix', pattern: 'vitest run', reason: '감사 로그에 쓰면 안 되는 사유' } as const;
      const enabled = { enabled: true, policyExceptions: [], cliOverrides: {} } as const;

      expect(await update({ patch: { developerMode: {
        ...enabled, policyExceptions: [{ ...request, pattern: 'rm -rf', id: 'unsafe', createdAt: new Date().toISOString() }],
      } } })).toMatchObject({ ok: false });
      expect(await update({ patch: { developerMode: {
        ...enabled, cliOverrides: { codex: { extraArgs: ['--yolo'] } },
      } } })).toMatchObject({ ok: false });
      expect((await invoke['settings:global-read']({})).settings.developerMode?.enabled).not.toBe(true);
      expect(await apply(request)).toMatchObject({ ok: false, exception: null });

      expect(await update({ patch: { developerMode: enabled } })).toMatchObject({ ok: true });
      const record = { ...request, id: 'fixture-1', createdAt: new Date().toISOString() };
      const updateExceptions = (policyExceptions: readonly DeveloperModePolicyException[], active = true) =>
        update({ patch: { developerMode: { ...enabled, enabled: active, policyExceptions } } });
      expect(await updateExceptions([record, { ...record, pattern: 'npm test' }])).toMatchObject({ ok: false, error: expect.stringContaining('중복') });
      expect(await updateExceptions([record, { ...record, id: 'fixture-2', pattern: ' VITEST RUN ' }])).toMatchObject({ ok: false, error: expect.stringContaining('중복') });
      expect(await updateExceptions([record], false)).toMatchObject({ ok: false, error: expect.stringContaining('꺼져') });
      expect(await updateExceptions([{ ...record, projectId: 'missing' }])).toMatchObject({ ok: false, error: expect.stringContaining('프로젝트') });
      expect(await apply({ ...request, projectId: 'missing' })).toMatchObject({ ok: false, exception: null, error: expect.stringContaining('프로젝트') });
      send['chain:estop']({ active: true });
      expect(await apply(request)).toMatchObject({ ok: false, exception: null, error: expect.stringContaining('E-STOP') });
      send['chain:estop']({ active: false });
      const [applied, second] = await Promise.all([apply(request), apply({ ...request, pattern: 'npm test' })]);
      expect(applied).toMatchObject({ ok: true, exception: request });
      expect(second.ok).toBe(true);
      expect((await invoke['settings:global-read']({})).settings.developerMode?.policyExceptions).toHaveLength(2);

      const logDirectory = path.join(userDataDir, 'logs');
      await mkdir(logDirectory, { recursive: true });
      await writeFile(path.join(logDirectory, 'error.log'), Array.from({ length: 21 }, (_, i) => `error ${i} api_key=sk-1234567890abcdef`).join('\n'));
      const diagnostics = await invoke['dev-mode:diagnostics']({});
      expect(diagnostics).toMatchObject({ immutableCoreLocked: true, activePreviewViews: 3, policyExceptionCount: 2 });
      expect(diagnostics.recentErrors).toHaveLength(20);
      expect(diagnostics.recentErrors[0]).toMatch(/^error 1 /);
      expect(diagnostics.recentErrors.join('\n')).not.toContain('sk-1234567890abcdef');

      const defaults = { enabled: false, policyExceptions: [], cliOverrides: {} };
      expect(await invoke['dev-mode:reset-defaults']({})).toMatchObject({ ok: true, settings: { developerMode: defaults } });
      expect((await invoke['settings:global-read']({})).settings.developerMode).toEqual(defaults);
      const audit = await readFile(path.join(userDataDir, 'audit.jsonl'), 'utf8');
      const records = audit.trim().split('\n').map(line => JSON.parse(line));
      expect(records).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'dev-mode-apply-exception', ok: true }),
        expect.objectContaining({ action: 'dev-mode-apply-exception', ok: false }),
        expect.objectContaining({ action: 'dev-mode-reset', ok: true }),
        expect.objectContaining({ action: 'dev-mode-update', ok: true }),
      ]));
      expect(audit).not.toContain(request.reason);
      expect(audit).not.toContain(request.pattern);
    } finally {
      await services.dispose();
    }
  } finally {
    fakeHome.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('설정, 헤더, Head 대화 및 접힌 미니 지휘실의 렌더러 배선을 유지한다', async () => {
  const renderer = new URL('../../src/renderer/', import.meta.url);
  const files = [
    'components/views/SettingsView.tsx',
    'components/shell/Studio.tsx',
    'components/session/SessionStage.tsx',
    'components/session/NativeChatView.tsx',
    'components/office/AwayScreensaverShell.tsx',
    'styles/index.css',
  ];
  const [settings, studio, stage, chat, away, css] = await Promise.all(
    files.map(file => readFile(new URL(file, renderer), 'utf8')),
  );
  expect(settings).toContain('<DiscordHeadChatSettings');
  expect(settings).toContain('<DeveloperModePanel');
  expect(studio).toContain('<DevModeBadge enabled');
  expect(studio).toContain("renderSessionStageNode(headSession.key, 'first', visible)");
  expect(away).toContain('renderHeadChat?.(headOpen)');
  expect(away).toContain('inert={!headOpen}');
  expect(studio).toContain("slot={visible ? slot : 'hidden'}");
  expect(stage).toContain("visible={slot !== 'hidden'}");
  expect(chat).toContain('<DevExceptionProposalCard');
  expect(chat).toContain("ipc.invoke('dev-mode:apply-exception', request)");
  expect(css).toContain("@import './dev-mode.css';");
  expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  const devModeCss = await readFile(new URL('styles/dev-mode.css', renderer), 'utf8');
  expect(devModeCss).not.toMatch(/#[\da-f]{3,8}\b/i);
  const devModePanel = await readFile(new URL('components/dev-mode/DeveloperModePanel.tsx', renderer), 'utf8');
  expect(devModePanel).toContain('실행 파일 경로는 다음 세션 시작부터 즉시 적용되며, 추가 인자는 안전 검증 후 보관됩니다.');
  for (const source of [settings, studio, stage, chat, away, devModePanel]) {
    expect(source).not.toMatch(/\bstyle\s*=/);
  }
});

it('NativeChatView는 안전한 Head 제안만 카드로 표시한다', () => {
  const projectId = 'test-project';
  const markers = [
    { kind: 'command-prefix', pattern: 'vitest run' },
    { kind: 'command-prefix', pattern: 'rm -rf /' },
    { kind: 'path-prefix', pattern: '.env' },
    { kind: 'command-prefix', pattern: 'npm test && npm run lint' },
    { kind: 'path-prefix', pattern: 'a'.repeat(241) },
  ].map(proposal => '<!-- DEV-EXCEPTION-PROPOSAL: ' + JSON.stringify({ projectId, reason: '테스트', ...proposal }) + ' -->');
  const html = renderToStaticMarkup(createElement(NativeChatView, {
    view: { ...emptyChatView(), items: [{
      kind: 'assistant', id: 'item', turnId: 'turn', at: new Date().toISOString(),
      streaming: false, markdown: markers.join('\n'),
    }] },
    projectId, isHead: true, devModeEnabled: true, aiName: 'Head', loadingMore: false,
    onLoadMore: vi.fn(), onDecide: vi.fn(), onRetry: vi.fn(), onOpenMedia: vi.fn(),
  }));
  expect(html.match(/class="dev-proposal-card"/g)).toHaveLength(1);
  expect(html).toContain('vitest run');
  expect(html).not.toContain('rm -rf');
  expect(html).not.toContain('.env');
});

it('프로젝트별 명령 예외는 불변 코어 잠금과 비밀 파일 판정을 보존한다', () => {
  const projectId = 'workspace';
  const event: ApprovalRequestedEvent = {
    type: 'approval.requested', sessionId: 'session', seq: 1, at: new Date().toISOString(),
    turnId: 'turn', approvalId: 'approval', toolCallId: null, toolName: 'Bash',
    kind: 'command', title: '명령', detail: 'git log --some-future-flag', changes: [],
    allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
  const devMode = {
    enabled: true, cliOverrides: {}, policyExceptions: [{
      projectId, kind: 'command-prefix', pattern: 'git log', reason: '검증', id: 'test',
      createdAt: new Date().toISOString(),
    }],
  } as const;
  const input = { permissionMode: 'proactive', projectId, event, workspaceRoot: process.cwd() } as const;
  expect(triageApproval(input).route).toBe('user');
  expect(triageApproval({ ...input, devMode })).toEqual({ route: 'auto', reasons: ['dev-mode-exception'] });
  expect(triageApproval({ ...input, devMode, projectId: 'other' }).route).toBe('user');
  expect(triageApproval({ ...input, devMode, stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
  expect(triageApproval({ ...input, devMode, event: { ...event, gateRules: ['G-19'] } })).toEqual({
    route: 'user', reasons: ['critical-gate:G-19'],
  });
  expect(triageApproval({ ...input, devMode, event: { ...event, detail: 'git log -- .env' } })).toMatchObject({
    route: 'user', reasons: expect.arrayContaining(['secret-file']),
  });
});

it('createProtocolDriverFactory는 유효한 cliOverride 경로와 버전 프로브를 적용하고 미지정 시 기본값으로 폴백한다', async () => {
  const defaultProbe = vi.fn(async () => ({ version: '1.0.0' }));
  const adapters = new Map([
    ['claude', { executableName: 'claude.exe', probeVersion: defaultProbe }],
    ['codex', { executableName: 'codex.exe', probeVersion: defaultProbe }],
    ['agy', { executableName: 'agy.exe', probeVersion: defaultProbe }],
    ['copilot', { executableName: 'copilot.exe', probeVersion: defaultProbe }],
  ]);
  const runVersion = vi.fn(async (_cmd: string, _args: readonly string[]) => ({
    exitCode: 0,
    output: '9.9.9',
  }));
  const overrides: Partial<Record<string, { executablePath?: string }>> = {
    claude: { executablePath: 'C:\\custom\\claude-alt.exe' },
    codex: { executablePath: 'C:\\custom\\codex-alt.exe' },
    grok: { executablePath: 'C:\\custom\\grok-alt.exe' },
    deepseek: { executablePath: 'C:\\custom\\deepseek-claude-alt.exe' },
    agy: { executablePath: 'C:\\custom\\agy-alt.exe' },
    copilot: { executablePath: 'C:\\custom\\copilot-alt.exe' },
  };
  let active = true;
  const factory = createProtocolDriverFactory({
    adapters: adapters as never,
    resolveExecutable: (name) => `C:\\default\\${name}`,
    env: { Path: 'C:\\Windows', DEEPSEEK_API_KEY: 'sk-fixture-key' },
    homeDir: 'C:\\home',
    platform: 'win32',
    deepseekProfileDir: 'C:\\data\\deepseek-profile',
    grokProfileDir: 'C:\\data\\grok-profile',
    runVersion,
    resolveCliOverride: (cli) => (active ? overrides[cli] : undefined),
  });

  type InspectedDriver = { deps: { command: string; probeVersion: () => Promise<string | null> } };
  for (const cli of ['claude', 'codex', 'grok', 'deepseek', 'agy', 'copilot'] as const) {
    runVersion.mockClear();
    const drv = factory(cli) as unknown as InspectedDriver;
    expect(drv.deps.command, cli).toBe(overrides[cli]!.executablePath);
    expect(await drv.deps.probeVersion(), cli).toBe('9.9.9');
    expect(runVersion).toHaveBeenCalledWith(overrides[cli]!.executablePath, ['--version']);
  }

  active = false;
  runVersion.mockClear();
  defaultProbe.mockClear();
  const codexFallback = factory('codex') as unknown as InspectedDriver;
  expect(codexFallback.deps.command).toBe('C:\\default\\codex.exe');
  expect(await codexFallback.deps.probeVersion()).toBe('1.0.0');
  expect(defaultProbe).toHaveBeenCalledTimes(1);
  expect(runVersion).not.toHaveBeenCalled();

  const grokFallback = factory('grok') as unknown as InspectedDriver;
  expect(grokFallback.deps.command).toBe('C:\\default\\grok.exe');
});
