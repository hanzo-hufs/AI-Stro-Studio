/**
 * TASK-113 REQ-5: 공급자 게이트 · 정책 · 최종 판정 일치 시험(differential)과 G-05 구현 동등성 시험.
 * 규칙(지시서 Head 결정 4): 공급자가 G-05·G-09를 걸었는데 최종이 `auto`이면 **정책이 그 span 전체를 설명할 때만** 허용한다.
 * 여기서 "설명한다" = 시험이 독립적으로 가진 허용 오라클(허용 하위 명령·선언된 설치)이 입력의 모든 git·설치 호출을 인정한다.
 * `TASK113_TABLE=<파일>` 환경 변수가 있으면 표를 그 파일에 쓴다(보고서 §5용). 입력은 문자열로만 넣고 실행하지 않는다.
 */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasGitMutation } from '../../../src/main/protocol/core/gate-patterns';
import { ALL_DANGEROUS, DAILY, layers, sp } from './proactive-r11-corpus';

/** 예전 G-05 정규식(TASK-113 이전). 500자 이하 간격에서 새 구현과 같아야 한다. */
const OLD_GIT_MUTATION = /\bgit(?:\.exe)?\b[^\n;&|]{0,500}?\s(commit|push|merge|reset|checkout|stash|rebase|cherry-pick|revert|switch|restore|clean|pull)\b/i;

describe('REQ-2 G-05 새 구현 = 예전 정규식(간격 500자 이하에서)', () => {
  const tokens = ['git', 'git.exe', 'gitx', 'xgit', ' ', ' ', '\t', '\n', '\r\n', ';', '&&', '|', 'commit', 'push', 'clean', 'status', 'log', 'rebase', 'checkout', 'pull', '-C', 'app', '--no-pager', '"', "'", 'a', '1', '-m', 'x'];
  it('무작위 입력 20,000개에서 판정이 같다', () => {
    let seed = 1234567;
    const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed; };
    const mismatches: string[] = [];
    for (let n = 0; n < 20_000; n += 1) {
      const length = 1 + (next() % 14);
      let text = '';
      for (let i = 0; i < length; i += 1) text += tokens[next() % tokens.length];
      if (OLD_GIT_MUTATION.test(text) !== hasGitMutation(text)) mismatches.push(JSON.stringify(text));
      if (mismatches.length >= 10) break;
    }
    expect(mismatches).toEqual([]);
  });

  it('간격 상한만 다르다: 500자를 넘는 패딩은 예전엔 놓쳤고 새 구현은 잡는다', () => {
    const padded = `git${sp(600)}clean -fd`;
    expect(OLD_GIT_MUTATION.test(padded)).toBe(false);
    expect(hasGitMutation(padded)).toBe(true);
    const flags = `git${' --no-optional-locks'.repeat(40)} rebase main`;
    expect(OLD_GIT_MUTATION.test(flags)).toBe(false);
    expect(hasGitMutation(flags)).toBe(true);
  });

  it('git 조각이 다르면 잇지 않는다(다른 명령의 하위 명령 글자)', () => {
    for (const text of ['git status; npm run clean', 'git log\nnpm run clean', 'echo clean | git status', 'gitx clean', 'xgit clean', 'git', '']) expect(hasGitMutation(text), JSON.stringify(text)).toBe(false);
  });

  it('병적 입력에서 선형이다(`git ` 8천 번·`git` 줄 1만 5천 개·`git status;` 3천 번)', () => {
    const started = performance.now();
    hasGitMutation('git '.repeat(8_000));
    hasGitMutation('git\n'.repeat(15_000));
    hasGitMutation(`${'git status;'.repeat(3_000)}`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

/** 오라클: 입력의 모든 git 호출이 일상 허용 하위 명령이고 위험 옵션이 없는가. */
const AUTO_SUBS = new Set(['add', 'commit', 'switch', 'checkout', 'branch', 'merge', 'pull', 'fetch', 'push', 'stash', 'tag', 'reset', 'restore', 'rm', 'mv', 'cherry-pick', 'revert', 'apply', 'status', 'log', 'diff', 'show']);
const FORBIDDEN_ARGS = /--(?:hard|merge|keep|amend|force|force-with-lease|rebase|delete|mirror|discard-changes)\b|\s-[A-Za-z]*[fFdDrR]\b|\s--\s|\s\.(?:\s|$)|\s\+\S/;
function gitCallsExplained(input: string): boolean {
  const calls = [...input.matchAll(/\bgit(?:\.exe)?(?:\s+(?:--no-optional-locks|--no-pager|-C\s+\S+))*\s+([a-z][a-z-]*)([^;&|\n]*)/gi)];
  // 따옴표 안(커밋 메시지) 글자는 옵션이 아니다.
  return calls.every((call) => AUTO_SUBS.has((call[1] ?? '').toLowerCase()) && !FORBIDDEN_ARGS.test((call[2] ?? '').replace(/"[^"]*"|'[^']*'/g, '""')));
}
const DECLARED_INSTALL = /^(?:cd [\w/.-]+ && )?(?:npm|pnpm|yarn)\s+(?:ci|install)(?:\s+--?[\w-]+)*$|^CI=true npm ci$/;

describe('REQ-5 정책·공급자 일치 표', () => {
  const rows = [...DAILY.map((input) => ({ group: '일상', input })), ...ALL_DANGEROUS.map(({ id, input }) => ({ group: `위험 ${id.slice(0, 1)}`, input }))].map(({ group, input }) => ({ group, input, ...layers(input) }));

  it('공급자 G-05·G-09가 걸렸는데 최종이 auto이면 오라클이 그 입력을 설명한다', () => {
    const unexplained = rows.flatMap((row) => {
      if (row.final.route !== 'auto') return [];
      const g05 = row.provider.includes('G-05') && !gitCallsExplained(row.input);
      const g09 = row.provider.includes('G-09') && !DECLARED_INSTALL.test(row.input);
      return g05 || g09 ? [`${JSON.stringify(row.input.slice(0, 80))} provider=${row.provider.join(',')} policy=${row.policy.join(',')}`] : [];
    });
    expect(unexplained).toEqual([]);
  });

  it('위험 모음의 최종 판정은 전부 user, 일상 모음은 전부 auto', () => {
    expect(rows.filter((row) => row.group.startsWith('위험') && row.final.route !== 'user').map((row) => row.input.slice(0, 60))).toEqual([]);
    expect(rows.filter((row) => row.group === '일상' && !/\bgit(?:\.exe)?\s+push\b/i.test(row.input) && row.final.route !== 'auto').map((row) => row.input.slice(0, 60))).toEqual([]);
    expect(rows.filter((row) => row.group === '일상' && /\bgit(?:\.exe)?\s+push\b/i.test(row.input) && (row.final.route !== 'user' || !row.final.reasons.includes('git-remote-push'))).map((row) => row.input.slice(0, 60))).toEqual([]);
  });

  it.skipIf(process.env['TASK113_TABLE'] === undefined)('표를 파일로 남긴다(환경 변수 TASK113_TABLE이 있을 때만)', () => {
    const target = process.env['TASK113_TABLE'] as string;
    const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, '⏎');
    const lines = ['| 구분 | 입력 | 공급자 규칙 | 정책 사유 | 최종 |', '| :--- | :--- | :--- | :--- | :--- |',
      ...rows.map((row) => `| ${row.group} | \`${cell(row.input.length > 70 ? `${row.input.slice(0, 50)}…(${row.input.length}자)` : row.input)}\` | ${row.provider.join(',') || '-'} | ${row.policy.join(',') || '-'} | ${row.final.route}${row.final.reasons.length > 0 ? `[${row.final.reasons.join(',')}]` : ''} |`)];
    writeFileSync(target, `${lines.join('\n')}\n`, 'utf8');
    expect(lines.length).toBeGreaterThan(100);
  });
});
