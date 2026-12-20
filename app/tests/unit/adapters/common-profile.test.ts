import { describe, expect, it } from 'vitest';
import { AdapterError, assertNoForbiddenArgs, findForbiddenArg } from '../../../src/main/adapters/common';

// TASK-017 §4-3 Codex 교차감사: 프로필·설정 파일 선택·작업 경계 확장 인자로 승인·샌드박스 정책을 우회하지 못하게 한다.
describe('프로필·설정 우회 인자 차단(TASK-019 REQ-3)', () => {
  it('프로필 선택(--profile · -p · 결합형)을 거부한다', () => {
    expect(findForbiddenArg(['--profile', 'fast'])).toBe('--profile');
    expect(findForbiddenArg(['--profile=fast'])).toBe('--profile=fast');
    expect(findForbiddenArg(['-p', 'fast'])).toBe('-p');
    expect(findForbiddenArg(['-pfast'])).toBe('-pfast');
    expect(findForbiddenArg(['-p=fast'])).toBe('-p=fast');
  });

  it('설정 파일·설정 원천·작업 폴더 확장·권한 프롬프트 위임을 거부한다', () => {
    for (const args of [
      ['--settings', '{"permissions":{}}'],
      ['--settings=C:\\x\\settings.json'],
      ['--setting-sources', 'user'],
      ['--add-dir', 'C:\\'],
      ['--add-dir=C:\\Windows'],
      ['--permission-prompt-tool', 'mcp__x__approve'],
    ]) {
      expect(findForbiddenArg(args), args.join(' ')).not.toBeNull();
    }
  });

  it('-c/--config로 프로필 키(profile · profiles.*)를 바꾸는 것도 거부한다', () => {
    expect(findForbiddenArg(['-c', 'profile=fast'])).toBe('-c profile=fast');
    expect(findForbiddenArg(['-c', 'profiles.fast.approval_policy="never"'])).not.toBeNull();
    expect(findForbiddenArg(['--config', ' "profile" = "x"'])).not.toBeNull();
    expect(findForbiddenArg(['-cprofile=fast'])).not.toBeNull();
  });

  it('어댑터가 정상적으로 만드는 인자(codex effort -c model_reasoning_effort 등)는 통과한다', () => {
    expect(findForbiddenArg(['--no-alt-screen', '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort=high'])).toBeNull();
    expect(findForbiddenArg(['resume', '5f0c1d2e-aaaa-4bbb-8ccc-0123456789ab', '--no-alt-screen'])).toBeNull();
    expect(findForbiddenArg(['--resume', 'abc', '--model', 'claude-opus-5-5', '--effort', 'high'])).toBeNull();
    expect(findForbiddenArg(['--model', 'gemini-4-neon', '--effort', 'xhigh'])).toBeNull();
    expect(() => assertNoForbiddenArgs(['-c', 'model_reasoning_effort=xhigh'])).not.toThrow();
  });

  it('차단 시 FORBIDDEN_ARG 오류를 던진다', () => {
    try {
      assertNoForbiddenArgs(['--add-dir', 'C:\\']);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterError);
      expect((error as AdapterError).code).toBe('FORBIDDEN_ARG');
    }
  });
});
