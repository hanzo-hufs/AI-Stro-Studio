import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AdapterError } from '../../../src/main/adapters/common';
import { createAgyAdapter } from '../../../src/main/adapters/agy';
import { createClaudeAdapter } from '../../../src/main/adapters/claude';
import { createCodexAdapter } from '../../../src/main/adapters/codex';
import { createAdapterRegistry } from '../../../src/main/adapters/index';
import { CWD, HOME, makeDeps } from './fake-deps';

const T = '2026-12-11T00:00:00.000Z';

describe('공통 계약 준수', () => {
  it('세 어댑터 모두 useConptyDll:true, xterm-256color 정책과 주입받은 env를 쓴다', () => {
    const deps = makeDeps();
    for (const a of createAdapterRegistry(deps).values()) {
      const spec = a.launch('Body', CWD, null);
      expect(spec.pty).toEqual({ useConptyDll: true, name: 'xterm-256color', cols: 120, rows: 32 });
      expect(spec.cwd).toBe(CWD);
      expect(spec.env).toEqual(deps.env);
    }
  });

  it('레지스트리는 claude·codex·agy·copilot 네 개이며 표시 이름이 C-01과 같다', () => {
    const reg = createAdapterRegistry(makeDeps());
    expect([...reg.keys()]).toEqual(['claude', 'codex', 'agy', 'copilot']);
    expect([...reg.values()].map((a) => a.displayName)).toEqual(['Claude', 'Codex', 'Gemini', 'Copilot']);
  });

  it('formatTrigger는 사용자가 치던 문구만 만들고 잘못된 작업 ID는 거부한다', () => {
    const a = createClaudeAdapter(makeDeps());
    expect(a.formatTrigger('run', 'TASK-015')).toBe('TASK-015 진행해');
    expect(a.formatTrigger('review', 'TASK-013-R1')).toBe('TASK-013-R1 보고 확인해');
    expect(() => a.formatTrigger('run', 'TASK-015 & rm')).toThrow(AdapterError);
  });

  it('실행 파일을 찾지 못하면 NOT_FOUND 오류', () => {
    const a = createClaudeAdapter(makeDeps({ resolveExecutable: () => null }));
    expect(() => a.launch('Head', CWD, null)).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }) as Error);
  });

  it('사용자 추가 인자에 금지 플래그가 있으면 실행 명세를 만들지 않는다', () => {
    for (const [cli, bad] of [
      ['claude', '--dangerously-skip-permissions'],
      ['codex', '--dangerously-bypass-approvals-and-sandbox'],
      ['agy', '--dangerously-skip-permissions'],
      ['copilot', '--allow-all-tools'],
    ] as const) {
      const a = createAdapterRegistry(makeDeps({ extraArgs: { [cli]: [bad] } })).get(cli);
      expect(() => a?.launch('Body', CWD, null)).toThrowError(expect.objectContaining({ code: 'FORBIDDEN_ARG' }) as Error);
    }
  });
});

describe('claude 어댑터', () => {
  const a = createClaudeAdapter(makeDeps());

  it('모델·effort 인자와 resume 인자를 만든다', () => {
    expect(a.modelSwitch.modelArgs({ model: 'opus', effort: 'high' })).toEqual(['--model', 'opus', '--effort', 'high']);
    expect(a.modelSwitch.modelArgs({ model: 'opus', effort: null })).toEqual(['--model', 'opus']);
    expect(a.modelSwitch.resumeArgs('11111111-2222-3333-4444-555555555555')).toEqual(['--resume', '11111111-2222-3333-4444-555555555555']);
    expect(a.modelSwitch.mechanism).toBe('restart-with-resume');
  });

  it('launchResumed = claude.exe --resume <id> --model <m> --effort <e>', () => {
    expect(a.launchResumed('Body', CWD, 'sess-1', { model: 'opus', effort: 'high' })).toMatchObject({
      command: 'C:\\bin\\claude.exe',
      args: ['--resume', 'sess-1', '--model', 'opus', '--effort', 'high'],
    });
  });

  it('지원 목록에 없는 effort, 위험한 모델 이름·세션 참조는 INVALID_VALUE로 거부한다', () => {
    expect(() => a.modelSwitch.modelArgs({ model: 'opus', effort: 'turbo' })).toThrowError(expect.objectContaining({ code: 'INVALID_VALUE' }) as Error);
    expect(() => a.modelSwitch.modelArgs({ model: 'opus --yolo', effort: null })).toThrow(AdapterError);
    expect(() => a.modelSwitch.resumeArgs('../../etc')).toThrow(AdapterError);
  });

  it("'..'이 들어가거나 '.'으로 끝나는 세션 참조는 거부한다", () => {
    expect(() => a.modelSwitch.resumeArgs('a..b')).toThrow(AdapterError);
    expect(() => a.modelSwitch.resumeArgs('abc.')).toThrow(AdapterError);
    expect(a.modelSwitch.resumeArgs('a.b')).toEqual(['--resume', 'a.b']);
  });

  it('isHighCostUpgrade: xhigh·max·Fable 승격은 true', () => {
    const base = { model: 'opus', effort: 'high' };
    expect(a.modelSwitch.isHighCostUpgrade(base, { model: 'opus', effort: 'xhigh' })).toBe(true);
    expect(a.modelSwitch.isHighCostUpgrade(base, { model: 'opus', effort: 'max' })).toBe(true);
    expect(a.modelSwitch.isHighCostUpgrade(base, { model: 'claude-fable-5-2', effort: 'high' })).toBe(true);
    expect(a.modelSwitch.isHighCostUpgrade(base, { model: 'sonnet', effort: 'medium' })).toBe(false);
  });

  it('L1 위치: ~/.claude/projects/<[^A-Za-z0-9]→-> /<sessionId>.jsonl, 없으면 최신 파일', async () => {
    const deps = makeDeps();
    const dir = path.join(HOME, '.claude', 'projects', 'C--work-AI-Connect-TEST-app');
    deps.fs.addFile(path.join(dir, 'old.jsonl'), '{}', 1);
    deps.fs.addFile(path.join(dir, 'new.jsonl'), '{}', 2);
    deps.fs.addFile(path.join(dir, 'note.txt'), 'x', 3);
    const c = createClaudeAdapter(deps);
    expect(c.transcript.kind).toBe('jsonl-tail');
    expect(c.transcript.bodyLevel).toBe('L1');
    expect(await c.transcript.locate(CWD, 'old')).toBe(path.join(dir, 'old.jsonl'));
    expect(await c.transcript.locate(CWD, null)).toBe(path.join(dir, 'new.jsonl'));
    expect(await c.transcript.locate(CWD, 'missing')).toBeNull();
    expect(await c.transcript.locate('D:\\none', null)).toBeNull();
  });

  it('transcript.parse는 L1 파서 결과를 계약 형태(events|null)로 돌려준다', () => {
    expect(a.transcript.parse(JSON.stringify({ type: 'user', timestamp: T, message: { content: '질문' } }))).toEqual([
      { type: 'user', text: '질문', at: T },
    ]);
    expect(a.transcript.parse(JSON.stringify({ type: 'attachment' }))).toBeNull();
    expect(a.transcript.parse('{broken')).toBeNull();
  });

  it('감지 패턴: 모델 확인 게이트·ECC 훅 승인은 AWAITING_USER_TUI, 사용량 한도는 쿼터', () => {
    const tui = (s: string) => a.detection.userTuiRequired.some((r) => r.test(s));
    const quota = (s: string) => a.detection.quotaOrAuth.some((r) => r.test(s));
    expect(tui('[모델 확인 게이트]\n- 대상 작업: TASK-015')).toBe(true);
    expect(tui('[Fact-Forcing Gate] (denial #1)')).toBe(true);
    expect(tui('Do you want to make this edit to a.ts?')).toBe(true);
    expect(tui('일반 출력')).toBe(false);
    expect(quota('Claude usage limit reached. Your limit will reset at 3pm')).toBe(true);
    expect(quota('Please run /login')).toBe(true);
    expect(quota('정상')).toBe(false);
  });

  it('probeVersion은 --version만 호출한다', async () => {
    const deps = makeDeps();
    const v = await createClaudeAdapter(deps).probeVersion();
    expect(v).toEqual({ version: '9.9.9', exitCode: 0 });
    expect(deps.calls).toEqual([{ command: 'C:\\bin\\claude.exe', args: ['--version'] }]);
  });

  it('probeVersion 실패는 예외 대신 원인 표식을 남긴다', async () => {
    const deps = makeDeps({
      runVersion: async () => {
        throw new Error('spawn 실패');
      },
    });
    expect(await createClaudeAdapter(deps).probeVersion()).toEqual({ version: 'AI-STRO-PROBE-FAIL:timeout:20', exitCode: null });
    expect(deps.calls).toHaveLength(3);
  });
});

describe('codex 어댑터', () => {
  const a = createCodexAdapter(makeDeps());

  it('launchResumed = cmd.exe /d /c codex.cmd resume <id> --no-alt-screen -m <m> -c model_reasoning_effort=<e>', () => {
    expect(a.launchResumed('Body', CWD, 'abc-123', { model: 'gpt-6-astra', effort: 'high' })).toMatchObject({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/c', 'C:\\npm\\codex.cmd', 'resume', 'abc-123', '--no-alt-screen', '-m', 'gpt-6-astra', '-c', 'model_reasoning_effort=high'],
    });
  });

  it('새 세션 launch도 --no-alt-screen을 넣는다', () => {
    expect(a.launch('Body', CWD, null).args).toEqual(['/d', '/c', 'C:\\npm\\codex.cmd', '--no-alt-screen']);
  });

  it('"extra high"는 xhigh로 정규화되어 -c 값에 들어가고 Astra extra high 승격은 true', () => {
    expect(a.modelSwitch.modelArgs({ model: 'gpt-6-astra', effort: 'extra high' })).toEqual(['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort=xhigh']);
    expect(a.modelSwitch.isHighCostUpgrade({ model: 'gpt-6-astra', effort: 'high' }, { model: 'gpt-6-astra', effort: 'extra high' })).toBe(true);
    expect(a.modelSwitch.resumeArgs('abc')).toEqual(['resume', 'abc']);
  });

  it('L1 위치: session_meta.payload.id 또는 cwd가 일치하는 최신 rollout 파일', async () => {
    const deps = makeDeps();
    const day = (d: string) => path.join(HOME, '.codex', 'sessions', '2026', '12', d);
    const meta = (id: string, cwd: string) => JSON.stringify({ timestamp: T, type: 'session_meta', payload: { id, cwd } }) + '\n{}';
    deps.fs.addFile(path.join(day('10'), 'rollout-2026-12-10T09-00-00-aaa.jsonl'), meta('aaa', CWD), 1);
    deps.fs.addFile(path.join(day('11'), 'rollout-2026-12-11T09-00-00-bbb.jsonl'), meta('bbb', 'C:\\other'), 2);
    deps.fs.addFile(path.join(day('11'), 'rollout-2026-12-11T08-00-00-ccc.jsonl'), meta('ccc', CWD.toLowerCase().replace(/\\/g, '/') + '/'), 3);
    const c = createCodexAdapter(deps);
    expect(await c.transcript.locate(CWD, 'aaa')).toBe(path.join(day('10'), 'rollout-2026-12-10T09-00-00-aaa.jsonl'));
    expect(await c.transcript.locate(CWD, null)).toBe(path.join(day('11'), 'rollout-2026-12-11T08-00-00-ccc.jsonl'));
    expect(await c.transcript.locate(CWD, 'zzz')).toBeNull();
  });

  it('transcript.parse는 codex 레코드를 처리한다', () => {
    expect(a.transcript.parse(JSON.stringify({ timestamp: T, type: 'event_msg', payload: { type: 'task_started' } }))).toEqual([
      { type: 'turnBoundary', phase: 'start', at: T },
    ]);
  });

  it('probeVersion도 cmd.exe 래핑으로 --version만 호출한다', async () => {
    const deps = makeDeps();
    await createCodexAdapter(deps).probeVersion();
    expect(deps.calls).toEqual([{ command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/c', 'C:\\npm\\codex.cmd', '--version'] }]);
  });
});

describe('agy 어댑터', () => {
  it('실측 대기 화면의 "? for shortcuts" 안내가 보이면 입력 대기로 감지한다(TASK-021, agy 1.5.29)', () => {
    const idle = (text: string) => createAgyAdapter(makeDeps()).detection.idlePrompt.some((r) => r.test(text));
    expect(idle('  ? for shortcuts')).toBe(true);
    expect(idle('~/proj  gemini-4-hydrogen (low)\n? for shortcuts                         0 tokens')).toBe(true);
    expect(idle('?  FOR  Shortcuts')).toBe(true);
    // 기존 상자형 프롬프트 감지는 그대로 유지한다.
    expect(idle('│ > Type your message │')).toBe(true);
    // 작업 중 화면이나 비슷한 문구는 대기로 보지 않는다.
    expect(idle('Thinking… (esc to cancel)')).toBe(false);
    expect(idle('Keyboard shortcuts for agy')).toBe(false);
    // agy 전용 보정이다: 다른 CLI의 대기 판정에는 영향을 주지 않는다.
    for (const other of [createClaudeAdapter(makeDeps()), createCodexAdapter(makeDeps())]) {
      expect(other.detection.idlePrompt.some((r) => r.test('  ? for shortcuts'))).toBe(false);
    }
  });

  it('launchResumed = agy.exe --resume <id> --model <m> --effort <e>', () => {
    const a = createAgyAdapter(makeDeps());
    expect(a.launchResumed('Head', CWD, 'conv1', { model: 'gemini-4-neon', effort: 'high' })).toMatchObject({
      command: 'C:\\agy\\bin\\agy.exe',
      args: ['--resume', 'conv1', '--model', 'gemini-4-neon', '--effort', 'high'],
    });
  });

  it('Windows 10에서는 사용자 추가 인자 --mode auto를 자동 배제하고, Windows 11에서는 유지한다', () => {
    const win10 = createAgyAdapter(makeDeps({ extraArgs: { agy: ['--mode', 'auto'] } }));
    expect(win10.launch('Head', CWD, null).args).toEqual([]);
    expect(win10.launchConstraints).toHaveLength(1);
    const win11 = createAgyAdapter(makeDeps({ osBuild: 22631, extraArgs: { agy: ['--mode', 'auto'] } }));
    expect(win11.launch('Head', CWD, null).args).toEqual(['--mode', 'auto']);
  });

  it('본문은 L2, DB는 활동 감지용이며 parse는 항상 null', async () => {
    const deps = makeDeps();
    const root = path.join(HOME, '.gemini', 'antigravity-cli', 'conversations');
    deps.fs.addFile(path.join(root, 'c1.db'), '', 1);
    deps.fs.addFile(path.join(root, 'c2.db'), '', 5);
    const a = createAgyAdapter(deps);
    expect(a.transcript.kind).toBe('sqlite-activity');
    expect(a.transcript.bodyLevel).toBe('L2');
    expect(a.transcript.parse('{"type":"user"}')).toBeNull();
    expect(await a.transcript.locate(CWD, 'c1')).toBe(path.join(root, 'c1.db'));
    expect(await a.transcript.locate(CWD, null)).toBe(path.join(root, 'c2.db'));
  });

  it('isHighCostUpgrade: xhigh·max 승격은 true', () => {
    const a = createAgyAdapter(makeDeps());
    expect(a.modelSwitch.isHighCostUpgrade({ model: 'g', effort: 'medium' }, { model: 'g', effort: 'xhigh' })).toBe(true);
    expect(a.modelSwitch.isHighCostUpgrade({ model: 'g', effort: 'medium' }, { model: 'g', effort: 'max' })).toBe(true);
    expect(a.modelSwitch.isHighCostUpgrade({ model: 'g', effort: 'medium' }, { model: 'g', effort: 'none' })).toBe(false);
  });
});
