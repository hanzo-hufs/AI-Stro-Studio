/**
 * TASK-139 REQ-2: 딥시크가 프로젝트의 `CLAUDE.md` 자동 로드로 자신을 "Claude 실무진"으로 오인하지 않게 하는 정체성 안내.
 * 딥시크는 Claude Code 위에서 돌고 파일 자동 로드를 끄는 `--setting-sources` 계열은 앱이 금지하므로, `--append-system-prompt`로 시스템 지시 뒤에 덧붙인다.
 * 실제 키·외부 호출 없음(가짜 키, 가짜 자식 프로세스).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEEPSEEK_IDENTITY_PROMPT, createDeepSeekPrepareLaunch } from '../../../src/main/protocol';
import { createHarness, startDriver, startRequest } from './claude/harness';

const KEY = 'sk-test-official-0123456789abcdef';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const profile = async (): Promise<string> => {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-ds-identity-'));
  dirs.push(base);
  return path.join(base, 'deepseek-profile');
};

describe('딥시크 정체성 안내', () => {
  it('문장은 DeepSeek 실무진·Claude 아님·다른 AI 지침 불이행·허브 경로를 말하고, 셸에서 깨지는 문자와 키 값이 없다', () => {
    for (const part of ['DeepSeek 실무진 Body', 'Claude가 아니다', 'CLAUDE.md', '따르지 않는다', 'DEEPSEEK.md', '_ai_hub/deepseek/tasks', '_ai_hub/deepseek/reports', 'Head 지휘자 역할을 맡지 않는다', '전체 통독 대신 검색']) {
      expect(DEEPSEEK_IDENTITY_PROMPT, part).toContain(part);
    }
    expect(DEEPSEEK_IDENTITY_PROMPT).not.toMatch(/["&|<>^%()\r\n\0]/);
    expect(DEEPSEEK_IDENTITY_PROMPT.startsWith('-')).toBe(false);
    expect(DEEPSEEK_IDENTITY_PROMPT).not.toMatch(/sk-|api[_-]?key/i);
  });

  it('실행 환경 준비가 이 문장을 appendSystemPrompt로 돌려준다', async () => {
    const prepared = await createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: KEY }, profileDir: await profile() })(startRequest());
    expect(prepared.appendSystemPrompt).toBe(DEEPSEEK_IDENTITY_PROMPT);
    expect(JSON.stringify(prepared.appendSystemPrompt)).not.toContain(KEY);
  });

  it('딥시크 세션의 실행 인자에 --append-system-prompt 가 붙고, 금지 인자는 여전히 없다', async () => {
    const h = createHarness({ prepareLaunch: createDeepSeekPrepareLaunch({ env: { DEEPSEEK_API_KEY: KEY }, profileDir: await profile() }) });
    await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
    const args = h.calls[0]!.args;
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe(DEEPSEEK_IDENTITY_PROMPT);
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(args).toContain('--strict-mcp-config');
    expect(args).not.toContain(KEY);
    await h.driver.close('user-closed');
  });

  it('준비가 없는 일반 Claude 세션에는 붙지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    expect(h.calls[0]!.args).not.toContain('--append-system-prompt');
    await h.driver.close('user-closed');
  });

  it('형식이 어긋난 덧붙임(빈 값·"-"로 시작·줄바꿈)은 인자 주입을 막으려 시작하지 않는다', async () => {
    for (const bad of ['', '--yolo', '-x', '첫 줄\n둘째 줄']) {
      const h = createHarness({ prepareLaunch: async () => ({ env: {}, appendSystemPrompt: bad, dispose: async () => undefined }) });
      await expect(h.driver.start(startRequest()), JSON.stringify(bad)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(h.calls).toHaveLength(0);
    }
  });
});
