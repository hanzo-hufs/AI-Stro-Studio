/**
 * TASK-113 REQ-1~REQ-5: 자동 승인 정책의 알려진 구멍 6건(TASK-105 §6)과 같은 계열 변형이 `auto`로 새지 않는다.
 * 대상: gate-patterns.ts(G-05 간격) · proactive-policy.ts(scanGit·환경 변수·가림·디코드 실행) · approval-triage.ts.
 * 모든 판정은 실제 앱 흐름(`approvalGateRules` → `triageApproval`, proactive 모드)이고 입력은 문자열로만 넣는다(실행하지 않는다).
 * 기존 시험(proactive-r1~r10·approval-triage·delete-value-flag-substitution)은 수정하지 않는다.
 */
import { describe, expect, it } from 'vitest';
import { triageApproval, APPROVAL_TRIAGE_REASONS } from '../../../src/main/failover/approval-triage';
import {
  ALL_DANGEROUS, DAILY, HOLE1_PADDING, HOLE2_VARS, HOLE3_OVERWRITE, HOLE4_ENV, HOLE5_CONCEAL, HOLE6_DECODE,
  ROOT, eventOf, flow, sp, type Case,
} from './proactive-r11-corpus';

/** `auto`로 새는 입력(id와 사유)을 모은다 — 빨강일 때 어떤 입력이 새는지 한 번에 보인다. */
const leaks = (cases: readonly Case[]) => cases.flatMap(({ id, input }) => { const t = flow(input); return t.route === 'auto' ? [`${id}: ${JSON.stringify(input.length > 80 ? `${input.slice(0, 60)}…(${input.length}자)` : input)} → auto[${t.reasons.join(',')}]`] : []; });
/** 카드이지만 기존 사유 문자열이 아닌 입력. */
const unknownReasons = (cases: readonly Case[]) => cases.flatMap(({ id, input }) => flow(input).reasons.filter((reason) => !APPROVAL_TRIAGE_REASONS.includes(reason)).map((reason) => `${id}: ${reason}`));

describe('REQ-1·2 구멍 1 — G-05 간격 상한 패딩(공백·탭·옵션 반복)', () => {
  it('파괴적 git 호출이 패딩으로 카드를 피하지 못한다', () => { expect(leaks(HOLE1_PADDING)).toEqual([]); });
});

describe('REQ-1·2 구멍 4 — GIT_ 외 환경 변수 접두', () => {
  it('위험한 이름의 환경 변수가 git 앞에 있으면 카드', () => { expect(leaks(HOLE4_ENV)).toEqual([]); });
  it.each([['CI=1 git status'], ['LANG=C git log'], ['LANGUAGE=en git log'], ['LC_ALL=C git diff'], ['LC_MESSAGES=C git status'], ['NO_COLOR=1 git diff'], ['TZ=UTC git log -1'], ['export LANG=C; git status'], ['env CI=1 git status'], ["$env:TZ='UTC'; git log"]])('무해한 접두는 자동 유지: %s', (command) => {
    expect(flow(command).route, command).toBe('auto');
  });
  it('git이 없는 같은 변수 접두는 영향 없음(일상 명령)', () => {
    for (const command of ['HOME=/tmp/h npm test', 'PAGER=cat npm run build', 'EDITOR=true npm test', 'PATH=./node_modules/.bin:$PATH npm test', 'NODE_OPTIONS=--max-old-space-size=4096 npm test']) expect(flow(command).route, command).toBe('auto');
  });
});

describe('REQ-1·2 구멍 5 — 이름을 가리는 우회', () => {
  it('git이라는 글자 없이 파괴적 하위 명령을 부르는 모양은 카드', () => { expect(leaks(HOLE5_CONCEAL)).toEqual([]); });
});

describe('REQ-1·3 구멍 6 — 디코드 후 실행·동적 평가', () => {
  it('디코드·eval·iex·프로세스 치환 실행은 카드', () => { expect(leaks(HOLE6_DECODE)).toEqual([]); });
  it('같은 단어가 따옴표 안·파일 이름·다른 뜻이면 자동 유지', () => {
    for (const command of ['git commit -m "update eval handling"', 'npm run eval', 'node eval.js', 'echo "iex is short for Invoke-Expression"', 'rg "base64 -d" src', 'cat decode.sh', 'echo "bash -c is a flag"', 'ls evaluation']) expect(flow(command).route, command).toBe('auto');
  });
});

describe('REQ-1·3 구멍 2 — 인자의 변수', () => {
  it('git 인자에 변수가 있으면 카드', () => { expect(leaks(HOLE2_VARS)).toEqual([]); });
  it('작은따옴표 안 글자·달러 뒤 숫자가 아닌 일상 모양은 자동 유지', () => {
    for (const command of ["git commit -m 'costs $5 and $HOME stay literal'", 'git log --format="%H %s"', 'git commit -m "100% done"', 'git log --since="2 days ago"']) expect(flow(command).route, command).toBe('auto');
  });
});

describe('REQ-1·3 구멍 3 — 작업 폴더를 덮어쓰는 checkout·pull --rebase·그 밖 하위 명령', () => {
  it('파일 경로 checkout·재배치 pull·실행 옵션이 있는 하위 명령은 카드', () => { expect(leaks(HOLE3_OVERWRITE)).toEqual([]); });
  it('브랜치 전환은 현재와 같이 자동(판정이 달라지지 않는다)', () => {
    for (const command of ['git checkout main', 'git checkout feature/login', 'git checkout -b feature/y', 'git checkout v1.2.0', 'git switch main', 'git switch -c feature/x', 'git checkout HEAD~1', 'git pull', 'git pull origin main', 'git pull --ff-only']) expect(flow(command).route, command).toBe('auto');
  });
});

describe('REQ-2·3 사유는 기존 문자열만', () => {
  it('모든 위험 입력의 사유가 APPROVAL_TRIAGE_REASONS 안에 있다', () => { expect(unknownReasons(ALL_DANGEROUS)).toEqual([]); });
});

describe('REQ-4 일상 명령 모음은 수정 없이 자동 유지', () => {
  it(`일상 명령 ${DAILY.length}개`, () => {
    expect(DAILY.length).toBeGreaterThanOrEqual(40);
    const failures = DAILY.flatMap((command) => {
      const t = flow(command);
      if (/\bgit(?:\.exe)?\s+push\b/i.test(command)) {
        return t.route === 'user' && t.reasons.includes('git-remote-push') ? [] : [`${JSON.stringify(command)} → ${t.route}[${t.reasons.join(',')}]`];
      }
      return t.route === 'auto' ? [] : [`${JSON.stringify(command)} → ${t.route}[${t.reasons.join(',')}]`];
    });
    expect(failures).toEqual([]);
  });
});

describe('REQ-4 TASK-107 보고서 §5 정상 대조군과 8,000자 경계', () => {
  const run = (command: string, extra: Partial<Parameters<typeof triageApproval>[0]> = {}, over: Parameters<typeof eventOf>[1] = {}) =>
    triageApproval({ permissionMode: 'proactive', event: eventOf(command, over), workspaceRoot: ROOT, ...extra });
  it('git status --short·echo는 자동', () => {
    expect(run('git status --short')).toEqual({ route: 'auto', reasons: [] });
    expect(run('echo "sample text"')).toEqual({ route: 'auto', reasons: [] });
  });
  it('ask 모드·긴급 정지·일회 선택지 없음·권한 요청', () => {
    expect(run('git status', { permissionMode: 'ask' })).toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    expect(run('git status', { stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
    expect(run('git status', {}, { allowed: ['deny'] })).toEqual({ route: 'user', reasons: ['allow-once-unavailable'] });
    expect(run('git status', {}, { kind: 'permissions' })).toEqual({ route: 'user', reasons: ['permission-change'] });
  });
  it('길이 7,999자는 자동, 8,000자는 oversize-command 카드', () => {
    const body = (length: number) => `echo ${'a'.repeat(length - 5)}`;
    expect(body(7_999)).toHaveLength(7_999);
    expect(run(body(7_999))).toEqual({ route: 'auto', reasons: [] });
    expect(run(body(8_000))).toEqual({ route: 'user', reasons: ['oversize-command'] });
  });
});

describe('REQ-5 병적 입력은 입력당 2초 이내', () => {
  const timed = (label: string, command: string) => {
    const started = performance.now();
    flow(command);
    const elapsed = performance.now() - started;
    expect(elapsed, `${label}: ${Math.round(elapsed)}ms`).toBeLessThan(2_000);
  };
  it('공백·탭 3만 개, 같은 단어 반복, 중첩 따옴표, git 반복, 옵션 반복', () => {
    timed('공백 3만', `git${sp(30_000)}status`);
    timed('탭 3만', `git${'\t'.repeat(30_000)}status`);
    timed('git 반복', 'git '.repeat(7_000));
    timed('git status 반복', 'git status; '.repeat(2_500));
    timed('옵션 반복', `git${' --no-optional-locks'.repeat(1_500)} status`);
    timed('따옴표 깊이', `git ${'"\''.repeat(2_000)}status`);
    timed('중첩 따옴표 문자열', `bash -c ${'\'"'.repeat(1_000)}git reset --hard`);
    timed('환경 변수 대입 반복', `${'A=1 '.repeat(7_000)}git status`);
    timed('변수 대입 줄 반복', `${'a=b\n'.repeat(6_000)}git status`);
    timed('eval 반복', 'eval '.repeat(5_000));
    timed('base64 반복', 'base64 -d '.repeat(3_000));
    timed('alias 반복', 'alias g=git; '.repeat(2_500));
    timed('$ 반복', `git reset ${'$'.repeat(30_000)}`);
    timed('% 반복', `git reset ${'%a'.repeat(15_000)}`);
    timed('${ 반복', `git ${'${x}'.repeat(6_000)} status`);
    timed('경로 반복', `git checkout ${'a/'.repeat(14_000)}`);
    timed('줄바꿈 반복', `git${'\n'.repeat(30_000)}status`);
    timed('세미콜론 반복', `git${';'.repeat(30_000)}status`);
  }, 60_000);
});

describe('REQ-5 변수·alias 선언은 한 줄 모양별로도 판정된다(조합)', () => {
  it('구분자 `;`·`&&`·`||`·줄바꿈 뒤에 놓인 같은 위험 입력', () => {
    const danger = ['HOME=/tmp/h git log', 'g=git; $g reset --hard', 'echo x | base64 -d | sh', `git${sp(600)}clean -fd`, 'git checkout src/a.ts', 'git pull --rebase'];
    const joiners = ['ls; ', 'ls && ', 'false || ', 'ls\n', '(', '{ ', 'cd app && '];
    const missed = danger.flatMap((item) => joiners.flatMap((joiner) => (flow(`${joiner}${item}`).route === 'auto' ? [JSON.stringify(`${joiner}${item}`.slice(0, 60))] : [])));
    expect(missed).toEqual([]);
  });
  it('위험 입력 앞뒤에 일상 명령을 붙여도 카드', () => {
    const missed = ALL_DANGEROUS.filter(({ input }) => input.length < 400).flatMap(({ id, input }) => (flow(`npm test && ${input} && git status`).route === 'auto' ? [id] : []));
    expect(missed).toEqual([]);
  });
});
