import { describe, expect, it } from 'vitest';
import { AGY_WINDOWS10_CONSTRAINT, SUPPORTED_EFFORTS, HIGH_COST_RULES } from '../../../contracts/cli-adapter';
import {
  AdapterError,
  applyLaunchConstraints,
  assertNoForbiddenArgs,
  findForbiddenArg,
  isHighCostSelection,
  isHighCostUpgrade,
  normalizeEffort,
  parseVersion,
  satisfiesRange,
  wrapForWindows,
} from '../../../src/main/adapters/common';

describe('금지 플래그 방어 검증', () => {
  it.each([
    ['--dangerously-skip-permissions'],
    ['--allow-dangerously-skip-permissions'],
    ['--dangerously-bypass-approvals-and-sandbox'],
    ['--dangerously-bypass-hook-trust'],
    ['--dangerously-anything-new'],
    ['--yolo'],
  ])('%s 가 있으면 거부한다', (flag) => {
    expect(findForbiddenArg(['--model', 'x', flag])).toBe(flag);
    expect(() => assertNoForbiddenArgs(['--model', 'x', flag])).toThrow(AdapterError);
  });

  it('권한 우회 값(분리형·= 결합형)을 거부한다', () => {
    expect(findForbiddenArg(['--permission-mode', 'bypassPermissions'])).toBe('--permission-mode bypassPermissions');
    expect(findForbiddenArg(['--permission-mode=bypassPermissions'])).toBe('--permission-mode bypassPermissions');
    expect(findForbiddenArg(['-s', 'danger-full-access'])).toBe('-s danger-full-access');
    expect(findForbiddenArg(['--sandbox', 'danger-full-access'])).toBe('--sandbox danger-full-access');
    expect(findForbiddenArg(['-a', 'never'])).toBe('-a never');
    expect(findForbiddenArg(['--ask-for-approval=never'])).toBe('--ask-for-approval never');
    expect(findForbiddenArg(['-c', 'approval_policy="never"'])).toBe('-c approval_policy="never"');
    expect(findForbiddenArg(['-c', 'sandbox_mode=danger-full-access'])).toBe('-c sandbox_mode=danger-full-access');
  });

  it('짧은 플래그 붙여 쓰기·= 결합형(-cVALUE, -c=VALUE, -sVALUE, --config=VALUE)도 거부한다', () => {
    expect(findForbiddenArg(['-c=approval_policy=never'])).toBe('-c approval_policy=never');
    expect(findForbiddenArg(['-capproval_policy=never'])).toBe('-c approval_policy=never');
    expect(findForbiddenArg(['-sdanger-full-access'])).toBe('-s danger-full-access');
    expect(findForbiddenArg(['-anever'])).toBe('-a never');
    expect(findForbiddenArg(['--config=sandbox_mode=danger-full-access'])).toBe('--config sandbox_mode=danger-full-access');
    expect(findForbiddenArg(['--DANGEROUSLY-skip-permissions'])).toBe('--DANGEROUSLY-skip-permissions');
  });

  it('-c/--config로 승인·샌드박스 키를 바꾸는 것은 값·따옴표와 무관하게 거부한다', () => {
    expect(findForbiddenArg(['-c', 'approval_policy="nev\\u0065r"'])).not.toBeNull();
    expect(findForbiddenArg(['-c', '"approval_policy"=never'])).not.toBeNull();
    expect(findForbiddenArg(['--config', 'sandbox_mode="read-only"'])).not.toBeNull();
  });

  it('어느 위치든 권한 우회 값(bypassPermissions·danger-full-access·yolo 모드)이 든 인자는 거부한다', () => {
    expect(findForbiddenArg(['--settings', '{"permissions":{"defaultMode":"bypassPermissions"}}'])).not.toBeNull();
    expect(findForbiddenArg(['--approval-mode', 'yolo'])).toBe('--approval-mode yolo');
    expect(findForbiddenArg(['--full-auto'])).toBe('--full-auto');
  });

  it('정상 인자는 통과한다', () => {
    const ok = ['resume', 'abc', '--no-alt-screen', '-m', 'gpt-6-astra', '-c', 'model_reasoning_effort=high', '--permission-mode', 'plan'];
    expect(findForbiddenArg(ok)).toBeNull();
    expect(() => assertNoForbiddenArgs(ok)).not.toThrow();
  });

  it('오류 코드는 FORBIDDEN_ARG다', () => {
    try {
      assertNoForbiddenArgs(['--yolo']);
      expect.unreachable();
    } catch (err) {
      expect((err as AdapterError).code).toBe('FORBIDDEN_ARG');
    }
  });
});

describe('플랫폼 실행 제약(DEC-30 ①)', () => {
  const c = [AGY_WINDOWS10_CONSTRAINT];
  it('Windows 10(19045 이하)에서 --mode auto를 분리형·결합형 모두 제거한다', () => {
    expect(applyLaunchConstraints(['--mode', 'auto', '--model', 'm'], c, 'win32', 19045)).toEqual(['--model', 'm']);
    expect(applyLaunchConstraints(['--mode=auto'], c, 'win32', 19044)).toEqual([]);
  });
  it('다른 모드나 Windows 11, 비 Windows에서는 그대로 둔다', () => {
    expect(applyLaunchConstraints(['--mode', 'plan'], c, 'win32', 19045)).toEqual(['--mode', 'plan']);
    expect(applyLaunchConstraints(['--mode', 'auto'], c, 'win32', 22631)).toEqual(['--mode', 'auto']);
    expect(applyLaunchConstraints(['--mode', 'auto'], c, 'linux', 19045)).toEqual(['--mode', 'auto']);
  });
  it('Windows 빌드 번호를 모르면 안전하게 제약을 적용한다', () => {
    expect(applyLaunchConstraints(['--mode', 'auto'], c, 'win32', null)).toEqual([]);
  });
});

describe('초고비용 판정(DEC-29 ②, G-19)', () => {
  const claude = { rule: HIGH_COST_RULES.claude, efforts: SUPPORTED_EFFORTS.claude };
  const codex = { rule: HIGH_COST_RULES.codex, efforts: SUPPORTED_EFFORTS.codex };

  it('effort 별칭 "extra high"는 xhigh로 정규화한다', () => {
    expect(normalizeEffort('Extra High')).toBe('xhigh');
    expect(normalizeEffort('extra-high')).toBe('xhigh');
    expect(normalizeEffort(' HIGH ')).toBe('high');
  });

  it('xhigh·max effort와 Fable 모델은 초고비용이다', () => {
    expect(isHighCostSelection({ model: 'opus', effort: 'xhigh' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostSelection({ model: 'opus', effort: 'max' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostSelection({ model: 'claude-fable-5-2', effort: 'low' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostSelection({ model: 'opus', effort: 'high' }, claude.rule, claude.efforts)).toBe(false);
    expect(isHighCostSelection({ model: 'opus', effort: null }, claude.rule, claude.efforts)).toBe(false);
  });

  it('모르는 effort 값은 안전하게 초고비용으로 본다', () => {
    expect(isHighCostSelection({ model: 'opus', effort: 'ultra' }, claude.rule, claude.efforts)).toBe(true);
  });

  it('일반 → 초고비용 승격은 true, 초고비용 → 일반 강등은 false', () => {
    expect(isHighCostUpgrade({ model: 'opus', effort: 'high' }, { model: 'opus', effort: 'xhigh' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostUpgrade({ model: 'opus', effort: 'xhigh' }, { model: 'opus', effort: 'high' }, claude.rule, claude.efforts)).toBe(false);
    expect(isHighCostUpgrade({ model: 'opus', effort: 'low' }, { model: 'sonnet', effort: 'high' }, claude.rule, claude.efforts)).toBe(false);
  });

  it('Astra extra high(codex xhigh) 승격을 잡는다', () => {
    expect(
      isHighCostUpgrade({ model: 'gpt-6-astra', effort: 'high' }, { model: 'gpt-6-astra', effort: 'extra high' }, codex.rule, codex.efforts),
    ).toBe(true);
  });

  it('초고비용 안에서도 모델이 바뀌거나 effort가 오르면 승격(true), 그대로면 false', () => {
    expect(isHighCostUpgrade({ model: 'opus', effort: 'xhigh' }, { model: 'opus', effort: 'max' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostUpgrade({ model: 'opus', effort: 'xhigh' }, { model: 'claude-fable-5-2', effort: 'xhigh' }, claude.rule, claude.efforts)).toBe(true);
    expect(isHighCostUpgrade({ model: 'opus', effort: 'max' }, { model: 'opus', effort: 'xhigh' }, claude.rule, claude.efforts)).toBe(false);
    expect(isHighCostUpgrade({ model: 'Opus', effort: 'xhigh' }, { model: 'opus', effort: 'xhigh' }, claude.rule, claude.efforts)).toBe(false);
  });
});

describe('버전', () => {
  it('출력에서 첫 semver를 뽑는다', () => {
    expect(parseVersion('2.1.332 (Claude Code)')).toBe('2.1.332');
    expect(parseVersion('codex-cli 0.172.0\n')).toBe('0.172.0');
    expect(parseVersion('no version')).toBeNull();
  });
  it('범위 ">=a <b"를 판정한다', () => {
    expect(satisfiesRange('2.1.332', '>=2.1.0 <3.0.0')).toBe(true);
    expect(satisfiesRange('3.0.0', '>=2.1.0 <3.0.0')).toBe(false);
    expect(satisfiesRange('2.0.9', '>=2.1.0 <3.0.0')).toBe(false);
    expect(satisfiesRange('garbage', '>=2.1.0')).toBe(false);
  });
});

describe('.cmd 래핑', () => {
  it('.cmd는 cmd.exe /d /c 로 감싸고 .exe는 그대로 둔다', () => {
    expect(wrapForWindows('C:\\npm\\codex.cmd', ['-m', 'x'], 'C:\\Windows\\System32\\cmd.exe')).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/c', 'C:\\npm\\codex.cmd', '-m', 'x'],
    });
    expect(wrapForWindows('C:\\bin\\agy.exe', ['--model', 'x'], 'cmd.exe')).toEqual({ command: 'C:\\bin\\agy.exe', args: ['--model', 'x'] });
  });
  it('cmd.exe 해석 대상 인자에 메타문자·공백이 있으면 거부한다(명령 주입 방지)', () => {
    for (const bad of ['a&calc', 'a|b', 'a>b', '%PATH%', 'a^b', '"q"', 'a b', 'x\r\ny', 'a!b']) {
      expect(() => wrapForWindows('C:\\npm\\codex.cmd', ['-m', bad], 'cmd.exe')).toThrow(AdapterError);
    }
  });
  it('.cmd 경로 자체에 메타문자가 있으면 거부한다', () => {
    expect(() => wrapForWindows('C:\\a&b\\codex.cmd', [], 'cmd.exe')).toThrow(AdapterError);
  });
});
