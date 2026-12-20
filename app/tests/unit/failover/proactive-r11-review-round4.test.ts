/**
 * TASK-113 REQ-6: 마지막 코드 변경 뒤 재실행한 ECC 검토(보안·TypeScript·코드)가 지목한 후보를 실제 흐름으로 고정한다(앞 라운드는 proactive-r11-review-round1~3.test.ts).
 * 핵심: 줄 잇기(`\`·백틱·`^` + 줄바꿈)는 셸마다 달리 읽히므로 여러 읽기(모두 잇기·모두 공백·모두 유지·bash·PowerShell)를 모두 판정한다.
 * 위험 후보는 모두 카드, 오탐 후보는 자동 유지. 입력은 문자열로만 넣는다(실행하지 않는다).
 */
import { describe, expect, it } from 'vitest';
import { collapseBlanks, hasLineContinuation } from '../../../src/main/protocol/core/gate-patterns';
import { flow, type Case } from './proactive-r11-corpus';

const c = (id: string, input: string): Case => ({ id, input });
const leaks = (cases: readonly Case[]) => cases.flatMap(({ id, input }) => { const t = flow(input); return t.route === 'auto' ? [`${id}: ${JSON.stringify(input.slice(0, 90))} → auto[${t.reasons.join(',')}]`] : []; });

const CONTINUATION_FORMS: readonly Case[] = [
  c('w1 cmd ^ 줄 잇기가 아닌 곳', 'echo a^\ngit reset --hard'),
  c('w2 경로 끝 역슬래시', 'cd C:\\proj\\\ngit reset --hard'),
  c('w3 주석 끝 역슬래시', 'echo hi # note\\\ngit reset --hard'),
  c('w4 경로 끝 역슬래시 + 설치', 'Write-Host C:\\x\\\nnpm install evil-pkg'),
  c('w5 백틱 뒤 줄바꿈', 'echo a`\ngit reset --hard'),
  c('w6 bash 방식(공백 없이 잇기)', 'git res\\\net --hard'),
  c('w7 PowerShell 방식(공백으로 가르기)', 'git reset`\n--hard'),
  c('w8 CRLF', 'echo a^\r\ngit clean -fd'),
  c('w9 ^ 뒤 줄바꿈 뒤 eval(줄바꿈 유지 읽기)', 'echo ok ^\neval "$X"'),
  c('w10 주석 끝 역슬래시 뒤 eval', 'echo ok # note\\\neval "$X"'),
  c('w11 ^ 뒤 줄바꿈 뒤 ANSI-C 이름', "echo ok ^\n$'\\x65val' \"$X\""),
  c('w12 ^ 뒤 줄바꿈 뒤 변수 이름', 'echo ok ^\n$g reset --hard'),
  c('w13 한 입력 안에서 읽기가 섞임(^ 글자 + 역슬래시 잇기)', 'echo a^\ngit res\\\net --hard'),
  c('w14 ^ 글자 뒤 줄 안 역슬래시 잇기로 만든 force push', 'echo a^\ngit pu\\\nsh --force origin main'),
  c('w15 백틱 공백 읽기 + 역슬래시 글자', 'echo a`\ngit res\\\net --hard'),
];
const WRAPPER_FORMS: readonly Case[] = [
  c('x1 env -u 값', 'env -u X $g reset --hard'),
  c('x2 env -C 값', 'env -C . $g clean -fd'),
  c('x3 timeout -s 값', 'timeout -s KILL 9 $g reset --hard'),
  c('x4 리다이렉션 단어', '>/dev/null $g reset --hard'),
  c('x5 리다이렉션 두 단어', '> /dev/null $g reset --hard'),
  c('x6 $( 안의 동적 이름', 'echo $($g reset --hard)'),
  c('x7 대입 안의 치환', 'x=$($g clean -fd)'),
  c('x8 역따옴표 안', 'echo `$g reset --hard`'),
];
const SUDO_FORMS: readonly Case[] = [
  c('z1 sudo -k 뒤 동적 이름', 'sudo -k $g reset --hard'),
  c('z2 sudo -s 뒤 따옴표 변수', 'sudo -s "$g" clean -fd'),
  c('z3 sudo -u 값 뒤 동적 이름', 'sudo -u root $g reset --hard'),
  c('z4 nice -n 값 뒤 동적 이름', 'nice -n 5 $g reset --hard'),
];
const EVERYDAY: readonly string[] = [
  '[ -f config ] && echo y', 'if [ -d tag ]; then echo y; fi', '[ "$1" = add ]', '[[ -f add ]] && echo ok', 'test -f clean && echo ok',
  'git config user.name', 'git status \\\n--short', 'echo ok^', 'cd C:\\proj\\sub && git status', 'git log --oneline \\\n  -5',
  'npm run build `\n  -- --mode production', 'dir C:\\Users\\dev\\Desktop\\', 'sh -c "echo a"; sh -c "echo b"', 'timeout 9 npm test', 'env -i npm test', '> out.txt echo hi',
];

describe('REQ-6 4라운드 지적: 줄 잇기는 두 읽기를 모두 본다', () => {
  it('위험 후보는 모두 카드', () => { expect(leaks(CONTINUATION_FORMS)).toEqual([]); });
  it('collapseBlanks는 읽기에 따라 이어 붙이거나 공백으로 가른다', () => {
    expect(collapseBlanks('git res\\\net')).toBe('git reset');
    expect(collapseBlanks('git res\\\net', 'space')).toBe('git res et');
    expect(collapseBlanks('echo a^\ngit x', 'space')).toBe('echo a git x');
    expect(collapseBlanks('echo a^\ngit x', 'keep')).toBe('echo a^\ngit x');
    expect(collapseBlanks('a  \t b', 'keep')).toBe('a b');
    expect(collapseBlanks('echo \\\\\nx')).toBe('echo \\\\\nx');
    expect(hasLineContinuation('a\\\nb')).toBe(true);
    expect(hasLineContinuation('a\\\\\nb')).toBe(true);
    expect(hasLineContinuation('a\nb')).toBe(false);
  });
});

describe('REQ-6 4라운드 지적: 래퍼 옵션 값·리다이렉션·명령 치환 안의 동적 이름', () => {
  it('위험 후보는 모두 카드', () => { expect(leaks(WRAPPER_FORMS)).toEqual([]); });
  it('값이 없는 래퍼 옵션(`sudo -k`·`sudo -s`) 뒤의 동적 이름도 가려지지 않고, 값이 있는 옵션(`-u root`·`-n 5`)은 값을 건너뛴다', () => { expect(leaks(SUDO_FORMS)).toEqual([]); });
  it('중첩 문자열이 읽는 한도(16개): 15개는 자동, 16개는 확인한다', () => {
    expect(flow("sh -c 'echo a'; ".repeat(15)).route).toBe('auto');
    expect(flow("sh -c 'echo a'; ".repeat(16)).route).toBe('user');
  });
  it('중첩이 세 겹을 넘으면 더 읽지 못하므로 확인한다(세 겹까지는 안쪽 내용으로 판정)', () => {
    expect(flow("bash -c 'bash -c \"echo hi\"'").route).toBe('auto');
    expect(flow("bash -c 'bash -c \"bash -c \\\"echo hi\\\"\"'").route).toBe('auto');
    const four = flow("bash -c 'bash -c \"bash -c \\\"bash -c \\\\\\\"echo hi\\\\\\\"\\\"\"'");
    expect(four.route).toBe('user');
    expect(four.reasons).toContain('git-unrecognized-option');
  });
});

describe('REQ-6 4라운드 지적: 줄 잇기 정규식은 긴 반복에서도 선형', () => {
  it('역슬래시·백틱·^ 32,000개 뒤 줄바꿈이 없는 입력과 있는 입력이 2초 이내', () => {
    for (const input of [`${'\\'.repeat(32_000)}x`, `${'`'.repeat(32_000)}x`, `${'^'.repeat(31_000)}\nx`, `${'\\`'.repeat(16_000)}\nx`]) {
      const started = performance.now();
      collapseBlanks(input);
      collapseBlanks(input, 'space');
      flow(input.slice(0, 7_000));
      expect(performance.now() - started, input.slice(0, 5)).toBeLessThan(2_000);
    }
  });
});

describe('REQ-6 4라운드 지적: 설계(DEC-90)상 자동인 로컬 전용 사유는 그대로', () => {
  it('전역 git 설정 쓰기·작업 폴더 밖 복제는 `system-setting-change`·`external-write`(로컬 전용 사유)로 열려 자동이다 — 이번 작업이 바꾸지 않았다', () => {
    expect(flow('git --no-pager config --global user.name x').route).toBe('auto');
    expect(flow('git config --get remote.origin.url').route).toBe('user'); // 이번 작업 전부터 카드(원격 주소 설정 키)
  });
});

describe('REQ-6 4라운드 지적: 오탐 후보는 자동 유지', () => {
  it(`${EVERYDAY.length}개`, () => {
    const failures = EVERYDAY.flatMap((command) => { const t = flow(command); return t.route === 'auto' ? [] : [`${JSON.stringify(command)} → ${t.route}[${t.reasons.join(',')}]`]; });
    expect(failures).toEqual([]);
  });
});
