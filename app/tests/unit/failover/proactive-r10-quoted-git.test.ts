/**
 * TASK-105: 따옴표로 쪼갠 `git` 이름·따옴표로 감싼 전역 옵션·`GIT_…` 환경 변수 접두로 git 설정 주입을 숨기는 입력이 자동 승인되지 않는다.
 * 대상: app/src/main/failover/proactive-policy.ts `scanGit`. 모든 판정은 실제 앱 흐름(`approvalGateRules` → `triageApproval`)으로 단언하고,
 * 위험 입력은 판정 함수에 문자열로만 넣는다(실행하지 않는다). 기존 시험(proactive-r7·r8·r9)은 수정하지 않는다.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval } from '../../../src/main/failover/approval-triage';
import { approvalGateRules } from '../../../src/main/protocol/core/gate-patterns';

const ROOT = 'C:\\Work\\sample-repo';

function flow(cmd: string) {
  const event: ApprovalRequestedEvent = {
    type: 'approval.requested', sessionId: 's', seq: 1, at: '2026-12-15T00:00:00Z', turnId: 't', approvalId: 'a', toolCallId: null,
    toolName: 'Bash', kind: 'command', title: '명령 실행', detail: cmd, changes: [], allowed: ['allow-once', 'deny'], gateRules: approvalGateRules({ kind: 'execute', command: cmd }),
  };
  return triageApproval({ permissionMode: 'proactive', event, workspaceRoot: ROOT });
}
const auto = (cmd: string) => { const t = flow(cmd); expect(t.route, `${JSON.stringify(cmd)} → ${t.reasons.join(',')}`).toBe('auto'); };
/** 카드이고 사유에 기존 사유 `git-unrecognized-option`이 들어 있다(새 사유 문자열은 만들지 않는다). */
const card = (cmd: string) => {
  const t = flow(cmd);
  expect(t.route, JSON.stringify(cmd)).toBe('user');
  expect(t.reasons, JSON.stringify(cmd)).toContain('git-unrecognized-option');
};

describe('REQ-1·2 ② 전역 옵션 자리에 따옴표로 감싼 `-…` 토큰', () => {
  it('보고된 입력', () => {
    card('git "-c" core.fsmonitor=evil status');
    card("git '-c' core.fsmonitor=evil status");
    card('git "-C" . status');
    card("git '-C' . status");
  });

  it('따옴표 종류·위치·이스케이프 변형', () => {
    card('git -"c" core.fsmonitor=evil status');
    card("git -'c' core.fsmonitor=evil status");
    card('git "-c"core.fsmonitor=evil status');
    card('git "--exec-path=/x" status');
    card("git '--git-dir=.git' status");
    card('git \\-c core.pager=evil log');
    card('git `-c core.pager=evil log');
    card('git ""-c core.pager=evil log');
    card("git ''-c core.pager=evil log");
  });

  it('허용된 전역 옵션 앞뒤에서도', () => {
    card('git --no-pager "-c" core.pager=evil log');
    card("git --no-optional-locks '-c' core.fsmonitor=evil status");
    card('git -C . "-c" core.fsmonitor=evil status');
    card('git --no-pager -C app "-c" core.pager=evil log');
    card('git.exe "-c" core.fsmonitor=evil status');
  });

  it('따옴표로 감싼 하위 명령(같은 코드 경로) — 이력 재작성·hard reset이 가려지지 않는다', () => {
    card('git "commit" --amend -m x');
    card("git 'reset' --hard");
    card('git "checkout" -- .');
    card('git --no-pager "log"');
  });

  it('연산자 뒤 명령 위치에서도', () => {
    card('echo x && git "-c" core.fsmonitor=evil status');
    card('cd app ; git "-c" core.fsmonitor=evil status');
    card('(git "-c" core.fsmonitor=evil status)');
  });
});

describe('REQ-1·2 ① 명령 이름이 따옴표·역슬래시로 쪼개진 `git`', () => {
  it('보고된 입력', () => {
    card('"git" -c core.fsmonitor=evil status');
    card("'git' -c core.fsmonitor=evil status");
    card("g''it -c core.fsmonitor=evil status");
    card('g\\it status');
  });

  it('변형: 위치·종류·`.exe`·PowerShell 백틱·cmd 캐럿', () => {
    card('g""it status');
    card('"gi"t status');
    card("gi''t status");
    card("'g'\"i\"t status");
    card('"git.exe" status');
    card("g''it.exe status");
    card('g`it status');
    card('g^it status');
    card('\\git status');
    card('"git" status');
    card("'git' log --oneline");
  });

  it('호출 연산자·래퍼·연산자 뒤 명령 위치', () => {
    card('& "git" status');
    card("& 'git' -c core.fsmonitor=evil status");
    card('echo x && "git" status');
    card('cd app ; g\'\'it status');
    card('(g\'\'it status)');
    card('sudo "git" status');
    card('env "git" status');
    card('command "git" status');
    card('nohup "git" status');
    card('cmd /c "git" status');
    card('FOO=1 "git" status');
  });

  it('연결된 설정 주입 조합', () => {
    card('"git" -c core.pager=evil log && "git" status');
    card("g''it -c core.sshCommand=evil fetch origin");
    card('git status && g\'\'it -c core.pager=evil log');
  });
});

describe('REQ-1·2 ③ `GIT_…` 환경 변수 접두', () => {
  it('보고된 입력', () => {
    card('GIT_SSH_COMMAND=evil git fetch origin');
    card('$env:GIT_EXTERNAL_DIFF=evil; git diff');
    card('env GIT_X=1 git status');
  });

  it('변수 이름·대입 방식 변형', () => {
    card('GIT_EXTERNAL_DIFF=evil git diff');
    card('GIT_PAGER=evil git log');
    card('GIT_ASKPASS=evil git fetch origin');
    card('GIT_EDITOR=evil git commit -m x');
    card('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=evil git log');
    card('git_ssh_command=evil git fetch origin');
    card('export GIT_SSH_COMMAND=evil; git fetch origin');
    card('export GIT_X=1 && git status');
    card('$env:GIT_X = "evil"; git status');
    card("$env:GIT_X='evil'; git status");
    card('set GIT_X=1&& git status');
    card('set "GIT_X=1" && git status');
    card('Set-Item Env:GIT_PAGER evil; git log');
    card('A=1 GIT_X=1 git status');
    card('env -i GIT_X=1 git status');
    card('GIT_X=1\ngit status');
  });

  it('`git` 이름이 쪼개져 있어도(①과 겹침)', () => {
    card('GIT_X=1 "git" status');
    card("GIT_X=1 g''it status");
  });
});

describe('리뷰 반영 A: 하위 명령을 중간에서 쪼갠 모양', () => {
  it('하위 명령 이름 중간의 따옴표·이스케이프(GIT_INVOCATION이 앞 조각만 하위 명령으로 읽는다)', () => {
    card("git res''et --hard");
    card('git comm""it --amend -m x');
    card("git pu''sh -f origin main");
    card('git clea\\n -fdx');
    card('git re`set --hard');
    card('git re^set --hard');
    card('git --no-pager res""et --hard');
    card('git -C . res""et --hard');
  });

  it('붙어 있는 괄호·리다이렉션은 하위 명령 분할이 아니다', () => {
    for (const cmd of ['git status; echo done', 'git log>out.txt', '{ git status; }', 'git status && git log']) auto(cmd);
  });

  it('(기존 규칙) 괄호가 붙은 인자는 하위 명령 분할과 별개로 TASK-091 때부터 카드', () => {
    card('(git status)');
    card('x=$(git rev-parse HEAD)');
  });
});

describe('리뷰 반영 B: 쪼갠 이름의 길이·중첩 문자열·ANSI-C 인용', () => {
  it('이름을 빈 따옴표로 길게 늘려도 잡는다(길이 상한 우회 금지)', () => {
    card(`g${"''".repeat(21)}it -c core.pager=evil log`);
    card(`g${'""'.repeat(60)}it status`);
  });

  it('중첩 셸 문자열 안의 쪼갠 이름·따옴표 낀 옵션(바깥 따옴표 상태와 무관)', () => {
    card("sh -c 'g\"\"it -c core.pager=evil log'");
    card('bash -c "g\\it status"');
    card("sh -c 'git \"-c\" core.pager=evil log'");
    card('pwsh -c "git \'-c\' core.pager=evil log"');
    card("sh -c '\"git\" -c core.pager=evil log'");
  });

  it('ANSI-C 인용·`$"…"`·곡선 따옴표로 쓴 이름과 옵션', () => {
    card("$'git' -c core.pager=evil log");
    card('$"git" status');
    card("$'g\\x69t' -c core.pager=evil log");
    card("$'\\x67it' status");
    card("git $'-c' core.pager=evil log");
    card('git $"-c" core.pager=evil log');
    card(`git ${String.fromCharCode(0x201c)}-c${String.fromCharCode(0x201d)} core.pager=evil log`);
    card(`${String.fromCharCode(0x201c)}git${String.fromCharCode(0x201d)} -c core.pager=evil log`);
  });

  it('옵션 자리의 변수·중괄호 확장·명령 치환', () => {
    card('git $c core.pager=evil log');
    card('git {-c,core.pager=evil,log}');
    card('git $(echo -c) core.pager=evil log');
    card('git %X% core.pager=evil log');
  });

  it('경로가 붙은 따옴표 낀 명령 이름', () => {
    card('"/usr/bin/git" -c core.pager=evil log');
    card('& "C:\\Program Files\\Git\\cmd\\git.exe" -c core.fsmonitor=evil status');
    card("& 'C:\\Program Files\\Git\\cmd\\git.exe' status");
  });
});

describe('리뷰 반영 C: 명령 위치 판정(래퍼·대입·키워드)을 넘는 모양', () => {
  it('값을 받는 래퍼 옵션·따옴표 낀 대입 값·긴 대입 값', () => {
    card('timeout 5 "git" -c core.pager=evil log');
    card('nice -n 5 git "-c" core.pager=evil log');
    card('xargs -n 1 g\'\'it status');
    card('env -u X "git" status');
    card('timeout -s KILL 5 "git" -c core.pager=evil log');
    card('FOO="a b" "git" -c core.pager=evil log');
    card(`X=${'a'.repeat(120)} "git" -c core.fsmonitor=evil status`);
  });

  it('제어 키워드 뒤·PowerShell 프로세스 시작', () => {
    card('if "git" status; then echo ok; fi');
    card('while "git" fetch origin; do :; done');
    card("Start-Process 'git' -ArgumentList '-c','core.pager=evil','log'");
    card('Start-Process git "-c","core.pager=evil","log"');
    card('! "git" status');
    card('exec -a x "git" status');
  });
});

describe('리뷰 반영 D: `GIT_` 환경 변수 표기와 경로가 붙은 git', () => {
  it('경로가 붙은 git 앞의 GIT_ 접두', () => {
    card('GIT_SSH_COMMAND=evil /usr/bin/git fetch origin');
    card('GIT_PAGER=evil "C:\\Program Files\\Git\\cmd\\git.exe" log');
    card('$env:GIT_PAGER="evil"; & "C:\\Program Files\\Git\\cmd\\git.exe" log');
  });

  it('프로세스 환경 설정 API·영구 설정·PowerShell 변수 표기·`+=`', () => {
    card("[Environment]::SetEnvironmentVariable('GIT_SSH_COMMAND','evil','Process'); git fetch origin");
    card('setx GIT_SSH_COMMAND evil && git fetch origin');
    card('${env:GIT_X}=\'v\'; git log');
    card('Set-Item Env:\\GIT_X v; git log');
    card('Set-Item -Path "Env:GIT_X" -Value v; git log');
    card('New-Item Env:\\GIT_X -Value v; git log');
    card('GIT_PAGER+=evil git log');
  });
});

describe('리뷰 반영 E: git 이름과 상관없이 설정 주입 페이로드 자체', () => {
  it('변수·별칭으로 이름을 숨겨도 `-c key.sub=…` 등은 카드', () => {
    card('g=git; $g -c core.fsmonitor=evil status');
    card('alias g=git; g -c core.pager=evil log');
    card('Set-Alias g git; g -c core.pager=evil log');
    card('& (Get-Command git) -c core.sshCommand=evil fetch origin');
    card('$(echo git) --exec-path=/x status');
    card('x --config-env=core.pager=EVIL log');
    card('foo core.fsmonitor=evil');
    card('foo alias.x=!evil');
  });

  it('페이로드처럼 보이지만 설정 주입이 아닌 일상 `-c` 사용은 그대로 자동', () => {
    for (const cmd of ['python -c "print(1)"', 'bash -c "echo hi"', 'node -e "1"', 'jest -c jest.config.js', 'pytest -c pytest.ini', 'eslint -c .eslintrc.js src', 'tsc -p tsconfig.json']) auto(cmd);
  });
});

describe('라운드 2 반영 F: 페이로드(`core.*=`·`-c key=`) 없이도 이름·위치·환경 변수 규칙만으로 카드 — 각 규칙이 지워지면 실패하는 독립 시험', () => {
  it('중첩 문자열 안의 통째 따옴표 git·안쪽 따옴표 이름(경계 따옴표는 하나씩만 뗀다)', () => {
    card("sh -c '\"git\" reset --hard'");
    card('bash -c "\'git\' clean -fdx"');
    card("sh -c '\"gi\"t status'");
    card('bash -c "\'g\'it status"');
    card("sh -c 'git \"reset\" --hard'");
  });

  it('경로가 붙은 이름의 중간 분할·따옴표', () => {
    card("/usr/bin/g''it reset --hard");
    card('./g\\it push --force origin main');
    card('C:\\Git\\cmd\\g""it.exe status');
    card('~/bin/"git" status');
    card('"/usr/bin/git" reset --hard');
    card('& "C:\\Program Files\\Git\\cmd\\git.exe" reset --hard');
  });

  it('명령 앞 리다이렉션·값을 받는 래퍼·긴 래퍼 체인 뒤의 통째 따옴표 git(다음 단어가 git 옵션이거나 명령 위치일 때)', () => {
    card('>/dev/null "git" --no-pager res\'\'et --hard');
    card('2>&1 "git" -p "reset" --hard');
    card('>/dev/null "git" foo');
    card('timeout 5 "git" foo');
    card('nice -n 5 "git" foo');
    card('FOO="a b" "git" foo');
    card(`X=${'a'.repeat(120)} "git" foo`);
    card('sudo -u a -g b -E "git" foo');
    card('Start-Process -WorkingDirectory C:\\x -NoNewWindow -Wait -PassThru -FilePath \'git\' -ArgumentList foo');
  });

  it('GIT_ 이름이 따옴표·이스케이프로 숨겨진 대입, 영구·프로세스 환경 설정(같은 명령에 git이 없어도)', () => {
    card("export GI''T_X=1; git status");
    card('env GI""T_PAGER=evil git log');
    card('env G\\IT_X=1 git status');
    card("env $'GIT_X=1' git status");
    card('setx GIT_SSH_COMMAND evil');
    card("[Environment]::SetEnvironmentVariable('GIT_SSH_COMMAND','evil','User')");
    card('Set-Item Env:/GIT_X v; git log');
  });

  it('이름이 변수·별칭으로 가려져도 위험한 `GIT_…` 변수·설정 이름은 따옴표 밖에서 보이면 카드', () => {
    card('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=x GIT_CONFIG_VALUE_0=y $g log');
    card("$g config core.fsmonitor 'cmd'");
    card('$g -c credential.helper=!x fetch');
    card('$g config diff.external evil');
    card('$g config filter.lfs.smudge evil');
    card('GIT_ASKPASS=evil $g fetch');
  });

  it("ANSI-C의 `\\u`·`\\U`(자리 수가 적어도 bash는 푼다)", () => {
    card("$'\\u67it' reset --hard");
    card("$'\\U00000067it' status");
  });

  it('최악 경로에서도 빠르게 끝난다(안 닫힌 따옴표 긴 줄·명령 위치가 아닌 곳의 반복)', () => {
    const started = Date.now();
    for (const cmd of [`x${"'".repeat(20_001)}y`, `echo 'a${'"'.repeat(8000)}b`, `echo ${'"git" '.repeat(1500)}`, `FOO=${'a'.repeat(30_000)} "git" status`]) flow(cmd);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('라운드 3 반영 H: 숨긴 환경 변수 여러 개·긴 대입 값·공백이 아닌 것으로 이어진 git·간접 실행', () => {
  it('숨긴 `GIT_` 대입이 git 뒤에 하나 더 있어도 앞의 것을 놓치지 않는다(가장 이른 대입 기준)', () => {
    card("GI''T_SSH_COMMAND=evil git fetch origin; GI''T_X=1 true");
    card("GI''T_X=1 git status; GI''T_Y=2 git log; GI''T_Z=3 true");
  });

  it('긴 대입 값(80자 문맥 밖) 뒤의 통째 따옴표 git은 명령 위치로 읽는다', () => {
    card(`LONGVAR=${'a'.repeat(100)} "git" foo`);
    card(`A=1 B=${'b'.repeat(300)} "git" foo`);
    card(`A=${'a'.repeat(100)} B=${'b'.repeat(100)} 'git' foo`);
  });

  it('공백이 아닌 것(`${IFS}`·`$IFS$9`·중괄호 확장)으로 이어진 git과 인자', () => {
    card('git${IFS}reset${IFS}--hard');
    card('git$IFS$9reset');
    card('git$IFS"reset"');
    card('{git,reset,--hard}');
    card('{git,clean,-fd}');
    card('{git,-c,user.name=x,log}');
  });

  it('`xargs`·`parallel`·`find -exec`가 git을 실행하는 모양(플래그가 표준 입력으로 온다)', () => {
    card('echo --hard | xargs git reset');
    card('echo reset --hard | xargs git');
    card('echo --amend | xargs -n 1 git commit -m x');
    card('find . -name "*.orig" -exec git rm {} +');
    card('parallel git status ::: a b');
    auto('git ls-files | xargs grep -l git');
    auto('find . -name "*.ts" -exec grep -l "git" {} +');
  });

  it('기존 카드였던 입력은 같은 사유로 계속 카드(사유를 고정한다)', () => {
    const expectations: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['git -c core.pager=evil log', ['git-unrecognized-option']],
      ['git --exec-path=/x status', ['git-unrecognized-option']],
      ['git -C ../other push origin main', ['critical-gate:G-05', 'git-unrecognized-option', 'git-remote-push']],
      ['git push --force origin main', ['critical-gate:G-05', 'git-unrecognized-option', 'destructive-or-deploy', 'git-remote-push']],
      ['git commit -m a\\" ; npm install evil ; echo \\"', ['critical-gate:G-05', 'critical-gate:G-09', 'git-unrecognized-option']],
      ['git "push" --force origin main', ['git-unrecognized-option', 'destructive-or-deploy']],
      ['npm install evil', ['critical-gate:G-09']],
    ];
    for (const [cmd, expected] of expectations) {
      const t = flow(cmd);
      expect(t.route, JSON.stringify(cmd)).toBe('user');
      expect([...t.reasons].sort(), JSON.stringify(cmd)).toEqual([...expected].sort());
    }
  });
});

describe('라운드 2 반영 G: 새 규칙이 일상 명령을 카드로 만들지 않는다', () => {
  it('검색어·메시지·언어별 한 줄 코드 안의 따옴표 낀 git·`-c`·`-C`', () => {
    for (const cmd of [
      'python -c "print(\'git\')"', 'node -e "console.log(\'git\')"', 'grep "git" -c file.txt', "rg 'git' -C 2 src", 'grep "git" -r .', 'echo "git" foo',
      'git commit -m "fix GIT_X=1 handling"', "git commit -m 'update git'", 'ls "git"', 'cat "git"',
    ]) auto(cmd);
    const pushCombo = flow('git commit -m "fix GIT_X=1 handling" && git push origin v1');
    expect(pushCombo.route).toBe('user');
    expect(pushCombo.reasons).toContain('git-remote-push');
  });

  it('의도된 보수 동작: 모든 `GIT_…` 접두는 카드(지시서 결정 1 ③)', () => {
    card('GIT_TERMINAL_PROMPT=0 git fetch origin');
    card('export GIT_TERMINAL_PROMPT=0 && git push origin v1');
  });
});

describe('REQ-3 회귀: 일상 git·메시지·옵션 값 안의 따옴표는 그대로 자동', () => {
  it('따옴표 없는 일상 git', () => {
    for (const cmd of [
      'git status', 'git status --short', 'git log --oneline', 'git --no-pager log -n 5', 'git --no-optional-locks diff -U2 -- a.ts',
      'git add -A', 'git commit -m msg', 'git pull --ff-only', 'git fetch origin', 'git switch -c feature',
      'git -C app diff', 'git -C . status', 'git -C /c/Work/sample-repo log --oneline',
    ]) auto(cmd);
    const push = flow('git push origin v1');
    expect(push.route).toBe('user');
    expect(push.reasons).toContain('git-remote-push');
  });

  it('커밋 메시지·`-m` 값 안의 따옴표(하위 명령 이후 인자)', () => {
    for (const cmd of [
      'git commit -m "msg"', "git commit -m 'msg'", 'git commit -m "fix: x" -m "body"', "git commit -m \"fix 'git' bug\"",
      'git commit -m "git"', "git commit -m 'git'", 'git commit -m "use \'git\' here"', 'git commit -m "GIT_X=1 note"', "git commit -m 'set GIT_SSH_COMMAND=x'",
      'git add -A && git commit -m "feat: x"', 'git tag -a v1 -m "release"',
    ]) auto(cmd);
    const pushCombo = flow('git add -A && git commit -m "feat: x" && git push origin v1');
    expect(pushCombo.route).toBe('user');
    expect(pushCombo.reasons).toContain('git-remote-push');
  });

  it('옵션 값 안의 따옴표(`--format="…"` 등)와 따옴표 낀 경로 인자', () => {
    for (const cmd of [
      'git log --format="%H %s"', "git log --pretty='format:%h %s'", 'git log --grep="fix" --oneline', 'git diff -- "src/a b.ts"',
      'git add "src/a b.ts"', 'git show HEAD:"a b.ts"', 'git log --author="Kim" --since="2 days ago"', 'git branch --list "feat/*"',
    ]) auto(cmd);
  });

  it('git이 아닌 명령의 따옴표 낀 `git` 단어·`GIT_` 글자', () => {
    for (const cmd of [
      'echo "git"', "echo 'git'", 'grep "git" file.txt', "grep -r 'git' .", 'find . -name ".git"', 'ls .git', 'echo GIT_X=1', 'GIT_TRACE=1 npm test',
      'npm run lint',
    ]) auto(cmd);
  });

  it('(기존 규칙) 따옴표 안에 든 `git 하위명령` 문자열은 TASK-091-R1 때부터 보수적으로 카드', () => {
    card('printf "%s" "git status"');
  });

  it('git 뒤에 오는(앞이 아닌) `GIT_` 글자는 명령 앞 접두가 아니다', () => {
    auto('git status ; echo GIT_X=1');
  });

  it('기존에 카드였던 입력은 계속 카드', () => {
    for (const cmd of [
      'git -c core.pager=evil log', 'git --exec-path=/x status', 'git -C ../other push origin main', 'git push --force origin main',
      'git commit -m a\\" ; npm install evil ; echo \\"', 'git "push" --force origin main', 'npm install evil',
    ]) {
      const t = flow(cmd);
      expect(t.route, JSON.stringify(cmd)).toBe('user');
    }
  });

  it('추가 일상 입력: 따옴표 낀 검색어·앞뒤가 닫힌 메시지 끝의 git', () => {
    for (const cmd of [
      'grep "git" -r .', "rg 'git' -n", 'find . -name "git" -type f', 'git commit -m "git" -m "body"', "git commit -m 'update git'", 'git commit -m "fix: git"',
      'git commit -m "git: tidy"', 'echo "git" | wc -c', 'GIT_TRACE=1 npm test && npm run lint',
    ]) auto(cmd);
  });

  it('긴 입력도 빠르게 끝난다(최악 경로를 실제로 지나는 입력: 명령 위치가 아닌 곳의 반복·`git` 없는 GIT_ 반복)', () => {
    const started = Date.now();
    for (const cmd of [
      'echo "git" '.repeat(3000), `GIT_A=1 ${'a '.repeat(3000)}npm test`, `${'GIT_A=1 '.repeat(3000)}npm test`, `echo ${'x'.repeat(30_000)}`, `git ${'"-c" '.repeat(3000)}status`,
      `${"g''it ".repeat(2000)}status`, `${'GIT_A=1 '.repeat(3000)}git status`, `echo ${"'".repeat(20_000)}`, `FOO=${'a'.repeat(30_000)} "git" status`, `git ${'x'.repeat(30_000)}`,
    ]) flow(cmd);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
