/**
 * TASK-318 · REQ-3 — 채팅창 `/` 슬래시 명령어 엔진 · 팝업 SSR · DEC-33 정적 검증 테스트.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  APP_BUILTIN_SLASH_COMMANDS,
  applySlashCommand,
  detectActiveSlashCommand,
  filterSlashCommands,
  mergeSlashCommands,
  parseSubmittedSlashCommand,
  type SlashCommandEntry,
} from '../../../src/renderer/logic/slash-commands';
import { SlashCommandPopover } from '../../../src/renderer/components/session/SlashCommandPopover';

const CLI_SAMPLE: readonly SlashCommandEntry[] = [
  { name: '/review', description: '변경된 코드에 대한 정밀 리뷰를 수행합니다', source: 'cli', argHint: '[파일]' },
  { name: 'Model', description: '세션 모델을 변경합니다', source: 'cli', aliases: ['switch-model'] },
  { name: 'sc:analyze', description: '구조 분석을 실행합니다', source: 'cli' },
];

describe('APP_BUILTIN_SLASH_COMMANDS', () => {
  it('앱 공통 명령어 3종(compact, new, stop)을 보장한다', () => {
    expect(APP_BUILTIN_SLASH_COMMANDS.map((c) => c.name)).toEqual(['compact', 'new', 'stop']);
    expect(APP_BUILTIN_SLASH_COMMANDS.every((c) => c.source === 'app')).toBe(true);
    const compact = APP_BUILTIN_SLASH_COMMANDS.find((c) => c.name === 'compact');
    expect(compact?.argHint).toBe('[보존할 내용]');
    expect(compact?.supportsCompact).toBe(true);
  });
});

describe('mergeSlashCommands', () => {
  it('앱 공통 명령어와 CLI 명령어를 병합하고 앱 우선 + 알파벳 순으로 정렬한다', () => {
    const merged = mergeSlashCommands(CLI_SAMPLE);
    expect(merged.map((c) => c.name)).toEqual(['compact', 'new', 'stop', 'model', 'review', 'sc:analyze']);
    expect(merged.find((c) => c.name === 'review')?.source).toBe('cli');
    expect(merged.find((c) => c.name === 'model')?.source).toBe('cli');
  });

  it('CLI가 /compact를 중복 광고하면 1건으로 통합하고 별칭을 합친다', () => {
    const merged = mergeSlashCommands([
      { name: '/COMPACT', description: 'CLI compact', source: 'cli', aliases: ['shrink'] },
      { name: 'review', description: '코드 리뷰', source: 'cli' },
    ]);
    const compacts = merged.filter((c) => c.name === 'compact');
    expect(compacts).toHaveLength(1);
    expect(compacts[0]?.source).toBe('app');
    expect(compacts[0]?.aliases).toContain('shrink');
    expect(compacts[0]?.aliases).toContain('압축');
  });

  it('compactAvailable: false이면 앱 공통 및 CLI 광고 compact를 모두 제외한다', () => {
    const merged = mergeSlashCommands(
      [{ name: '/compact', description: 'CLI compact', source: 'cli' }, ...CLI_SAMPLE],
      { compactAvailable: false },
    );
    expect(merged.some((c) => c.name === 'compact')).toBe(false);
    expect(merged.map((c) => c.name)).toEqual(['new', 'stop', 'model', 'review', 'sc:analyze']);
  });

  it('includeAppBuiltins: false이면 CLI 명령어만 유지한다', () => {
    const merged = mergeSlashCommands(CLI_SAMPLE, { includeAppBuiltins: false });
    expect(merged.map((c) => c.name)).toEqual(['model', 'review', 'sc:analyze']);
    expect(merged.every((c) => c.source === 'cli')).toBe(true);
  });

  it('빈 이름·공백 포함·제어문자·중복 슬래시/경로 명령어를 차단한다', () => {
    const merged = mergeSlashCommands(
      [
        { name: '', description: 'empty', source: 'cli' },
        { name: '/', description: 'slash only', source: 'cli' },
        { name: '//comment', description: 'double slash', source: 'cli' },
        { name: 'foo bar', description: 'space', source: 'cli' },
        { name: ' leading', description: 'leading space', source: 'cli' },
        { name: 'bad\u0007bell', description: 'control char', source: 'cli' },
        { name: 'line\nbreak', description: 'newline', source: 'cli' },
        { name: 'etc/hosts', description: 'path', source: 'cli' },
        { name: 'valid-cmd', description: '유효 명령어', source: 'cli' },
      ],
      { includeAppBuiltins: false },
    );
    expect(merged.map((c) => c.name)).toEqual(['valid-cmd']);
  });
});

describe('detectActiveSlashCommand', () => {
  it('입력 맨 앞의 / 및 선행 공백 뒤 /를 감지한다', () => {
    expect(detectActiveSlashCommand('/', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(detectActiveSlashCommand('/com', 4)).toEqual({ start: 0, end: 4, query: 'com' });
    expect(detectActiveSlashCommand('  \t/ne', 6)).toEqual({ start: 3, end: 6, query: 'ne' });
  });

  it('줄바꿈 직후 줄 시작의 /도 감지한다', () => {
    expect(detectActiveSlashCommand('첫 줄 안내\n  /st', 12)).toEqual({ start: 9, end: 12, query: 'st' });
  });

  it('커서가 명령어 토큰 중간에 있어도 토큰 전체 끝을 범위로 반환한다', () => {
    expect(detectActiveSlashCommand('/compact 보존 내용', 4)).toEqual({ start: 0, end: 8, query: 'com' });
  });

  it('문장 중간의 경로·URL·일반 텍스트에서는 절대 트리거되지 않는다', () => {
    expect(detectActiveSlashCommand('src/app/index.ts', 4)).toBeNull();
    expect(detectActiveSlashCommand('참고 파일 src/app/index.ts', 14)).toBeNull();
    expect(detectActiveSlashCommand('https://example.com/docs', 8)).toBeNull();
    expect(detectActiveSlashCommand('안녕 /new', 7)).toBeNull();
    expect(detectActiveSlashCommand('// 주석', 2)).toBeNull();
    expect(detectActiveSlashCommand('/usr/local/bin', 14)).toBeNull();
  });

  it('커서가 / 앞이거나 첫 공백 이후 인자 영역에 있으면 null을 반환한다', () => {
    expect(detectActiveSlashCommand('/compact', 0)).toBeNull();
    expect(detectActiveSlashCommand('  /compact', 2)).toBeNull();
    expect(detectActiveSlashCommand('/compact arg', 9)).toBeNull();
    expect(detectActiveSlashCommand('/compact arg', 12)).toBeNull();
  });
});

describe('filterSlashCommands', () => {
  const all = mergeSlashCommands([
    { name: 'commit', description: '변경 사항을 커밋합니다', source: 'cli' },
    { name: 'decompose', description: '작업을 분해합니다', source: 'cli' },
    { name: 'audit', description: '문맥과 보안을 점검합니다', source: 'cli', aliases: ['점검'] },
  ]);

  it('빈 검색어는 병합 순서를 유지해 상위 limit건을 반환한다', () => {
    const limited = filterSlashCommands(all, '', 4);
    expect(limited).toHaveLength(4);
    expect(limited.slice(0, 3).map((c) => c.name)).toEqual(['compact', 'new', 'stop']);
  });

  it('접두사 일치 → 별칭 일치 → 이름 부분 일치 → 설명 일치 순으로 정렬한다', () => {
    // 'com' → compact(앱 접두사) → commit(CLI 접두사) → decompose(이름 부분 일치)
    const byPrefix = filterSlashCommands(all, 'COM');
    expect(byPrefix.map((c) => c.name)).toEqual(['compact', 'commit', 'decompose']);

    // '압축' → compact 별칭 일치
    const byAlias = filterSlashCommands(all, '압축');
    expect(byAlias[0]?.name).toBe('compact');

    // '문맥' → compact(별칭 '문맥 압축' 접두사)가 audit(설명 일치)보다 우선
    const aliasBeforeDesc = filterSlashCommands(all, '문맥');
    expect(aliasBeforeDesc[0]?.name).toBe('compact');
    expect(aliasBeforeDesc.map((c) => c.name)).toContain('audit');
  });

  it('limit=0이면 빈 배열을 반환한다', () => {
    expect(filterSlashCommands(all, 'c', 0)).toEqual([]);
  });
});

describe('applySlashCommand', () => {
  const compact = APP_BUILTIN_SLASH_COMMANDS[0]!;

  it('범위를 /명령어 + 공백으로 치환하고 커서를 뒤 공백 직후로 옮긴다', () => {
    const range = detectActiveSlashCommand('/com', 4)!;
    expect(applySlashCommand('/com', range, compact)).toEqual({
      text: '/compact ',
      cursor: 9,
    });
  });

  it('치환 범위 뒤에 이미 공백이 있으면 중복 공백을 만들지 않는다', () => {
    const range = detectActiveSlashCommand('/com 핵심 보존', 4)!;
    expect(applySlashCommand('/com 핵심 보존', range, compact)).toEqual({
      text: '/compact 핵심 보존',
      cursor: 9,
    });
  });

  it('선행 공백과 줄바꿈 앞부분을 보존한다', () => {
    const range = detectActiveSlashCommand('메모\n  /st', 8)!;
    const stop = APP_BUILTIN_SLASH_COMMANDS[2]!;
    expect(applySlashCommand('메모\n  /st', range, stop)).toEqual({
      text: '메모\n  /stop ',
      cursor: 11,
    });
  });
});

describe('parseSubmittedSlashCommand', () => {
  it('선두 /명령어와 선택적 인자를 정규화해 파싱한다', () => {
    expect(parseSubmittedSlashCommand('/compact')).toEqual({ name: 'compact', args: '' });
    expect(parseSubmittedSlashCommand('  /COMPACT   오류 로그 유지  ')).toEqual({
      name: 'compact',
      args: '오류 로그 유지',
    });
    expect(parseSubmittedSlashCommand('/new\n두 번째 줄')).toEqual({
      name: 'new',
      args: '두 번째 줄',
    });
  });

  it('일반 문장·경로·유효하지 않은 슬래시 형식은 null을 반환한다', () => {
    expect(parseSubmittedSlashCommand('')).toBeNull();
    expect(parseSubmittedSlashCommand('   ')).toBeNull();
    expect(parseSubmittedSlashCommand('/')).toBeNull();
    expect(parseSubmittedSlashCommand('hello /compact')).toBeNull();
    expect(parseSubmittedSlashCommand('// comment')).toBeNull();
    expect(parseSubmittedSlashCommand('/etc/hosts')).toBeNull();
    expect(parseSubmittedSlashCommand('/bad\u0007cmd')).toBeNull();
  });
});

describe('SlashCommandPopover SSR', () => {
  const sample = mergeSlashCommands([
    { name: 'review', description: '코드 리뷰 실행', source: 'cli', argHint: '[범위]' },
  ]);

  it('항목·ARIA 역할·aria-selected·출처 배지(앱/AI)·키보드 힌트를 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(SlashCommandPopover, {
        commands: sample,
        activeIndex: 1,
        query: '',
        listboxId: 'slash-list-1',
        onSelect: () => {},
      }),
    );

    expect(html).toContain('role="listbox"');
    expect(html).toContain('id="slash-list-1"');
    expect(html).toContain('role="option"');
    expect(html).toContain('/compact');
    expect(html).toContain('[보존할 내용]');
    expect(html).toContain('/review');
    expect(html).toContain('[범위]');
    expect(html).toContain('slash-popover-badge--app">앱</span>');
    expect(html).toContain('slash-popover-badge--cli">AI</span>');
    expect(html).toContain('↑↓ 이동 · Tab/Enter 선택 · Esc 닫기');

    // activeIndex=1(new)만 aria-selected="true"
    const selectedMatches = html.match(/aria-selected="true"/g) ?? [];
    expect(selectedMatches).toHaveLength(1);
    expect(html).toContain('id="slash-list-1-opt-1" type="button" role="option" aria-selected="true"');
  });

  it('매칭 0건이면 빈 팝업을 렌더링하지 않고 null(빈 문자열)을 반환한다', () => {
    const html = renderToStaticMarkup(
      createElement(SlashCommandPopover, {
        commands: [],
        activeIndex: 0,
        query: '없는명령어',
        listboxId: 'slash-list-empty',
        onSelect: () => {},
      }),
    );
    expect(html).toBe('');
  });
});

describe('DEC-33 정적 검사', () => {
  it('slash-commands.css에 HEX 색상 리터럴이 0건이고 CSS 토큰 변수를 사용한다', () => {
    const cssPath = resolve(__dirname, '../../../src/renderer/styles/slash-commands.css');
    const css = readFileSync(cssPath, 'utf8');
    const hexMatches = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexMatches).toEqual([]);
    expect(css).toContain('var(--bg-elevated)');
    expect(css).toContain('var(--text-primary)');
    expect(css).toContain('var(--accent)');
  });

  it('SlashCommandPopover.tsx에 JSX 인라인 style= 속성이 0건이다', () => {
    const tsxPath = resolve(__dirname, '../../../src/renderer/components/session/SlashCommandPopover.tsx');
    const tsx = readFileSync(tsxPath, 'utf8');
    expect(tsx).not.toMatch(/\bstyle\s*=/);
  });
});
