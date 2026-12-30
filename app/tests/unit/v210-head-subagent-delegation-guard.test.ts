import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import type { DriverStartRequest, NormalizedChatEvent, ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import type { SpawnLike } from '../../src/main/protocol/core/process-runner';
import { AgyAcpDriver, ClaudeStreamJsonDriver, CopilotAcpDriver } from '../../src/main/protocol';
import { headDelegationDenial } from '../../src/main/protocol/drivers/head-delegation-guard';
import { initialRootDocuments } from '../../src/main/setup/project-documents';

type Frame = Record<string, unknown>;
const providerSessionId = '11111111-1111-4111-8111-111111111111';
const request: DriverStartRequest = {
  sessionId: 'test', role: 'Head', cwd: process.cwd(), selection: null, permissionMode: 'full-access', resume: null,
};
const drivers: ProtocolSessionDriver[] = [];
afterEach(async () => {
  for (const driver of drivers.splice(0)) await driver.close('user-closed');
});

function pipe(claude: boolean) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => { child.emit('exit', 0, null); return true; },
  });
  const frames: Frame[] = [];
  const send = (frame: Frame) => child.stdout.write(JSON.stringify(frame) + '\n');
  const inbound = createInterface({ input: child.stdin });
  inbound.on('close', () => child.emit('exit', 0, null));
  inbound.on('line', line => {
    const frame = JSON.parse(line) as Frame;
    frames.push(frame);
    if (claude && frame.type === 'control_request') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { models: [] } } });
    } else if (typeof frame.method === 'string' && frame.id !== undefined && frame.method !== 'session/prompt') {
      send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, sessionId: providerSessionId } });
    }
  });
  return { frames, send, spawn: (() => child) as unknown as SpawnLike };
}

function collect(driver: ProtocolSessionDriver) {
  drivers.push(driver);
  const events: NormalizedChatEvent[] = [];
  driver.onEvent(event => events.push(event));
  return () => events.filter(event => event.type === 'approval.requested');
}

describe('TASK-552-R1 하위 에이전트 위임 제어', () => {
  it.each([
    ['git status; copilot chat test', true],
    ['git status && gemini --prompt test', true],
    ['git status || grok ask test', true],
    ['git status & antigravity acp', true],
    ['git status\nagy agent test', true],
    ['Get-Content prompt.txt | codex', true],
    ['echo "$(echo $(agy run test))"', true],
    ['cmd /c "codex exec test"', true],
    ['pwsh -c \'& "C:\\Program Files\\AI\\CoDeX.BAT" exec test\'', true],
    ['Start-Process -FilePath C:\\Tools\\agy.ps1 -ArgumentList "-p test"', true],
    ['Start-Process -NoNewWindow codex -ArgumentList "exec test"', true],
    ['npx --yes -- codex exec test', true],
    ['npx -p @openai/codex codex exec test', true],
    ['git log', false],
    ['Select-String "codex"', false],
    ['echo "agy"', false],
    ['echo "name; codex exec test"', false],
    ["echo '$(agy run test)'", false],
    ['ls _ai_hub/claude/reports', false],
    ['which claude', false],
    ['Test-Path C:\\Tools\\claude.exe', false],
    ['claude auth status', false],
    ['codex -v; agy --help; claude -V', false],
    ['agy version; claude help; gemini models; grok whoami', false],
    ['Start-Process -FilePath codex -ArgumentList "--version"', false],
    ['npx --yes codex --help', false],
    ["cat > notes.txt <<'EOF'\ncodex exec test\nEOF", false],
  ] as const)('셸 실행 대상 판정 %s', (command, denied) => {
    expect(headDelegationDenial({ sessionRole: 'Head', hasBodyRoles: true }, 'shell', { command }))
      .toBe(denied ? 'shell' : null);
  });

  it.each([
    ['Head', true, 'Agent', {}, true],
    ['Head', true, 'Agent', { subagent_type: 'general-purpose' }, true],
    ['Head', true, 'Agent', { subagent_type: 'Explore', run_in_background: true }, true],
    ['Head', true, 'Agent', { subagent_type: ' Explore ', run_in_background: false }, false],
    ['Head', true, 'Task', { type: 'PLAN' }, false],
    ['Head', true, 'Agent', { subagent_type: 'research' }, false],
    ['Head', true, 'Read', {}, false],
    ['Head', false, 'Agent', { run_in_background: true }, false],
    ['Head', false, 'Bash', { command: 'agy -p "test"' }, false],
    ['Body', true, 'Agent', { run_in_background: true }, true],
    ['Body', true, 'Agent', { run_in_background: false }, false],
    ['Body', true, 'PowerShell', { CommandLine: 'codex exec test' }, false],
    ['Head', true, 'Bash', { command: 'agy -p "test"' }, true],
    ['Head', true, 'Bash', { command: 'codex exec "test"' }, true],
    ['Head', true, 'Bash', { command: 'claude -p "test"' }, true],
    ['Head', true, 'Bash', { command: 'echo hi | claude' }, true],
    ['Head', true, 'PowerShell', { CommandLine: 'powershell -Command "agy run test"' }, true],
    ['Head', true, 'PowerShell', { cmd: 'C:\\tools\\codex.exe exec test' }, true],
    ['Head', true, 'Bash', { command: 'claude --version' }, false],
    ['Head', true, 'PowerShell', { command: 'where codex' }, false],
    ['Head', true, 'PowerShell', { command: 'Get-Command agy' }, false],
    ['Head', true, 'Bash', { command: 'git status' }, false],
    ['Head', true, 'Bash', { command: 'rg "claude" app/src' }, false],
    ['Head', true, 'PowerShell', { command: 'Get-Content _ai_hub/codex/tasks/TASK-001.md' }, false],
  ] as const)('Claude %s / Body 편성 %s / %s %j', async (role, hasBodyRoles, tool, input, denied) => {
    const io = pipe(true);
    const driver = new ClaudeStreamJsonDriver({
      command: 'claude', probeVersion: async () => '2.1.332 (Claude Code)', spawn: io.spawn,
      sessionRole: role, hasBodyRoles,
    });
    const approvals = collect(driver);
    await driver.start({ ...request, role });
    await driver.sendTurn([{ type: 'text', text: '테스트' }], 'user');
    io.send({ type: 'control_request', request_id: 'permission', request: {
      subtype: 'can_use_tool', tool_name: tool, input,
    } });
    const reply = () => io.frames.find(frame => frame.type === 'control_response');
    if (denied) {
      await vi.waitFor(() => expect(reply()).toMatchObject({ response: {
        request_id: 'permission', response: {
          behavior: 'deny', message: expect.stringContaining(role === 'Head' ? '_ai_hub/<body_ai>/tasks/TASK-XXX.md' : 'run_in_background: false'),
        },
      } }));
      if (tool === 'Bash' || tool === 'PowerShell') {
        expect(reply()).toMatchObject({ response: { response: {
          message: expect.stringContaining('셸(Bash/PowerShell)로 타 AI CLI를 직접 실행'),
        } } });
      }
      expect(approvals()).toHaveLength(0);
    } else {
      await vi.waitFor(() => expect(approvals()).toHaveLength(1));
      expect(reply()).toBeUndefined();
      await expect(driver.decideApproval('permission', 'allow-once', 'user-click')).resolves.toBe(true);
      await vi.waitFor(() => expect(reply()).toMatchObject({ response: { response: { behavior: 'allow' } } }));
    }
  });

  it.each(['agy', 'copilot'] as const)('%s Head 쓰기 위임과 이미지 생성 거부', async provider => {
    const io = pipe(false);
    const opts = { command: provider, spawn: io.spawn, sessionRole: 'Head' as const, hasBodyRoles: true };
    const driver = provider === 'agy'
      ? new AgyAcpDriver({ ...opts, probeVersion: async () => 'agy 1.5.30', isNetworkOnline: () => true })
      : new CopilotAcpDriver({ ...opts, probeVersion: async () => 'GitHub Copilot CLI 1.0.125' });
    const approvals = collect(driver);
    await driver.start(request);
    await expect(driver.sendTurn([{ type: 'text', text: '테스트' }], 'user')).resolves.toMatchObject({ accepted: true });
    await vi.waitFor(() => expect(io.frames.some(frame => frame.method === 'session/prompt')).toBe(true));
    if (provider === 'copilot') {
      expect(io.frames.filter(frame => frame.method === 'session/set_config_option').map(frame => frame.params))
        .toContainEqual({ sessionId: providerSessionId, configId: 'allow_all', value: 'off' });
    }
    const permission = (id: string, name: string, input: Frame = {}, offerReject = true, kind?: string) => io.send({
      jsonrpc: '2.0', id, method: 'session/request_permission',
      params: { sessionId: providerSessionId, toolCall: { toolCallId: id, kind, ...(provider === 'agy' ? { name, args: input } : { title: name, rawInput: input }) },
        options: [{ kind: 'allow_once', optionId: 'allow' }, ...(offerReject ? [{ kind: 'reject_once', optionId: 'reject' }] : [])] },
    });
    for (const name of ['invoke_subagent', 'swarm', 'run_workflow', 'Agent', 'Task']) {
      permission(name, name, {}, name !== 'Task');
      await vi.waitFor(() => expect(io.frames.find(frame => frame.id === name)).toMatchObject({
        result: { outcome: name === 'Task' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: 'reject' } },
      }));
    }
    for (const [id, name, input, kind] of [
      ['self', 'invoke_subagent', { TypeName: 'self' }],
      ['image', 'invoke_subagent', { TypeName: 'image-generator' }],
      ['background', 'invoke_subagent', { TypeName: 'research', run_in_background: true }],
      ['shell', 'run_command', { cmd: 'codex exec test' }],
      ['execute', 'terminal', { CommandLine: 'agy -p test' }, 'execute'],
    ] as const) {
      permission(id, name, input, true, kind);
      await vi.waitFor(() => expect(io.frames.find(frame => frame.id === id)).toMatchObject({
        result: { outcome: { outcome: 'selected', optionId: 'reject' } },
      }));
    }
    expect(approvals()).toHaveLength(0);
    for (const [id, name, input] of [
      ['research', 'invoke_subagent', { TypeName: ' Research ', run_in_background: false }],
      ['help', 'run_command', { command: 'agy --help' }],
    ] as const) {
      const count = approvals().length;
      permission(id, name, input);
      await vi.waitFor(() => expect(approvals()).toHaveLength(count + 1));
      await expect(driver.decideApproval(approvals()[count]!.approvalId, 'allow-once', 'user-click')).resolves.toBe(true);
      await vi.waitFor(() => expect(io.frames.find(frame => frame.id === id)).toMatchObject({
        result: { outcome: { outcome: 'selected', optionId: 'allow' } },
      }));
    }
  });

  it.each([['Head', true, true], ['Head', false, false], ['Body', true, false]] as const)(
    'Claude 팩터리 %s / Body 편성 %s', (role, hasBodyRoles, enabled) => {
      const factory = createProtocolDriverFactory({
        adapters: new Map([['claude', { executableName: 'claude', probeVersion: async () => ({ version: '2.1.332', exitCode: 0 }) }]]),
        resolveExecutable: () => 'claude', env: {}, homeDir: process.cwd(), platform: process.platform,
      });
      const args = (factory('claude', { role, hasBodyRoles }) as ClaudeStreamJsonDriver).launchSpec({ ...request, role }).args;
      if (enabled) {
        const prompt = args[args.indexOf('--append-system-prompt') + 1];
        expect(prompt).toContain('_ai_hub/<body_ai>/tasks/TASK-XXX.md');
        expect(prompt).toMatch(/읽기 전용.*Explore.*Plan.*research.*run_in_background: false/);
        expect(prompt).toContain('Bash/PowerShell');
        expect(prompt).toContain('- **작업 ID:** `TASK-XXX`');
        expect(prompt).toContain('_cancelled/');
        expect(prompt).toContain('Body 지시서 하청');
        expect(prompt).toContain('파일 충돌 0%');
        expect(prompt).toContain('유동적으로 조절');
      } else if (role === 'Head') {
        const prompt = args[args.indexOf('--append-system-prompt') + 1];
        expect(prompt).toContain('<!-- PREVIEW:');
        expect(prompt).toContain('<!-- USER-CHOICE:');
        expect(prompt).toContain('파일 충돌 0%');
        expect(prompt).toContain('어휘·질문 깊이·피드백에 맞춰 기술 설명 깊이를 유동적으로 조절');
        expect(prompt).not.toContain('_ai_hub/<body_ai>/tasks/TASK-XXX.md');
        expect(prompt).not.toContain('_cancelled/');
      } else expect(args).not.toContain('--append-system-prompt');
    },
  );

  it.each(['claude', 'agy'] as const)('%s Head 프로젝트의 생성 문서', cli => {
    const project: ProjectCreateRequest = {
      mode: 'new', name: 'Test', dirPath: process.cwd(), initGit: false, kitVersion: '4.0.0',
      plans: { claude: 'max', codex: 'plus', gemini: 'disabled' }, orgPreset: 'B', topic: '테스트',
      roles: [
        { rank: 'Head', dept: 'PM', cli, model: 'test', effort: 'high' },
        { rank: 'Body', dept: '검토', cli: cli === 'claude' ? 'agy' : 'claude', model: 'test', effort: 'high' },
      ],
    };
    const docs = initialRootDocuments(project);
    for (const doc of [docs['START.md'], docs[cli === 'claude' ? 'CLAUDE.md' : 'GEMINI.md']]) {
      expect(doc).toMatch(/Agent.*Task.*invoke_subagent.*swarm.*run_workflow/);
      expect(doc).toContain('_ai_hub/<ai>/tasks/TASK-XXX.md');
      expect(doc).toMatch(/읽기 전용.*Explore.*Plan.*research.*run_in_background: false/);
      expect(doc).toContain('Bash/PowerShell');
    }
    expect(docs['START.md']).toContain('run_in_background: true');
    expect(docs[cli === 'claude' ? 'GEMINI.md' : 'CLAUDE.md']).toContain('run_in_background: true');
    expect(docs['START.md']).toContain('Head 채팅 출력');
    expect(docs[cli === 'claude' ? 'CLAUDE.md' : 'GEMINI.md']).toContain('Head 채팅 출력');
    expect(docs[cli === 'claude' ? 'GEMINI.md' : 'CLAUDE.md']).not.toContain('Head 채팅 출력');
  });
});
