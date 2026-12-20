/**
 * TASK-282 (Q-289:1 · Q-291:1 · DEC-459 · DEC-465 · DEC-33): v1.6.0 Wave 1 신규 UI 선행 부품 단위 테스트.
 * - dept-mention: 별칭 매칭 · 이메일 무시 · 커서 치환 · 선두 @보안팀 파싱 · 빈 본문 거부
 * - RichFileViewers: 코드/Diff · 다중 시트 표 · DOCX · SVG <img> 줌/Mermaid 원문 폴백
 * - McpToolboxPanel: 6종 프리셋(Perplexity 포함) · 기본 OFF · 키 감지 boolean 배지 · 비밀번호 input 0건 · 부서 바인딩
 * - DEC-33 정적 가드: 신규 TSX style= 0건 · v16-features.css HEX 0건 · main/ import 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  applyMentionCandidate,
  buildDeptMentionCandidates,
  detectActiveMention,
  parseUserDeptMention,
  type DeptRoleInput,
} from '../../../src/renderer/logic/dept-mention';
import {
  CodeDiffView,
  DocxReaderView,
  SpreadsheetTableView,
  SvgMermaidView,
  isSafeSanitizedSvg,
  type CodeLine,
  type DiffLine,
  type DocxBlock,
} from '../../../src/renderer/components/preview/RichFileViewers';
import {
  MCP_PRESET_SEEDS,
  McpToolboxPanel,
  resolveMcpServers,
  type McpDeptOption,
  type McpToolServer,
} from '../../../src/renderer/components/settings/McpToolboxPanel';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const stripTsComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const ROLES: readonly DeptRoleInput[] = [
  { roleKey: 'role-0', dept: '지휘실', cli: 'gemini', rank: 'Head' },
  { roleKey: 'role-1', dept: '코어 아키텍처팀', cli: 'claude', rank: 'Body' },
  { roleKey: 'role-2', dept: '백엔드/시스템 코어 팀', cli: 'codex', rank: 'Body' },
  { roleKey: 'role-3', dept: 'UI·프론트엔드 개발팀', cli: 'deepseek', rank: 'Body' },
  { roleKey: 'role-4', dept: '보안 감사·백엔드 고속팀', cli: 'grok', rank: 'Body' },
];

describe('dept-mention (REQ-1)', () => {
  const candidates = buildDeptMentionCandidates(ROLES);

  it('활성 부서마다 부서명과 짧은 별칭을 만든다', () => {
    expect(candidates.map((c) => c.roleKey)).toEqual(['role-0', 'role-1', 'role-2', 'role-3', 'role-4']);
    const aliasesOf = (key: string) => candidates.find((c) => c.roleKey === key)?.aliases ?? [];
    expect(aliasesOf('role-4')).toEqual(expect.arrayContaining(['보안', '백엔드']));
    expect(aliasesOf('role-1')).toContain('코어');
    expect(aliasesOf('role-3')).toEqual(expect.arrayContaining(['UI', '프론트']));
    expect(aliasesOf('role-2')).toContain('백엔드');
    expect(aliasesOf('role-0')).toEqual(expect.arrayContaining(['지휘실', 'Head']));
  });

  it('중복 roleKey · 빈 부서명은 제외한다', () => {
    const built = buildDeptMentionCandidates([...ROLES, ROLES[1]!, { roleKey: 'role-9', dept: '   ', cli: 'x', rank: 'Body' }]);
    expect(built).toHaveLength(5);
  });

  it('커서 앞 @검색어로 별칭을 부분 일치 검색한다(대소문자 무시)', () => {
    const text = '@프론';
    const hit = detectActiveMention(text, text.length, candidates);
    expect(hit).not.toBeNull();
    expect(hit!.query).toBe('프론');
    expect(hit!.range).toEqual({ start: 0, end: text.length });
    expect(hit!.candidates.map((c) => c.roleKey)).toContain('role-3');

    const lower = '@ui';
    const hit2 = detectActiveMention(lower, lower.length, candidates);
    expect(hit2!.candidates.map((c) => c.roleKey)).toContain('role-3');
  });

  it('이메일 주소(a@b.com) 등 앞이 영숫자인 @는 무시한다', () => {
    const email = 'mail a@b';
    expect(detectActiveMention(email, email.length, candidates)).toBeNull();
    expect(parseUserDeptMention('user@보안 확인해', candidates)).toBeNull();
  });

  it('공백이 끼거나 일치 후보가 없으면 null', () => {
    expect(detectActiveMention('@보안 감사', 7, candidates)).toBeNull();
    expect(detectActiveMention('@없는부서', 5, candidates)).toBeNull();
  });

  it('applyMentionCandidate는 @부서명 + 공백으로 치환하고 새 커서를 반환한다', () => {
    const text = '확인 부탁 @프론';
    const hit = detectActiveMention(text, text.length, candidates)!;
    const target = hit.candidates.find((c) => c.roleKey === 'role-3')!;
    const applied = applyMentionCandidate(text, hit.range, target);
    expect(applied.text).toBe('확인 부탁 @UI·프론트엔드 개발팀 ');
    expect(applied.cursor).toBe(applied.text.length);

    // 이미 뒤에 공백이 있으면 중복 삽입하지 않는다
    const withTail = '확인 부탁 @프론 확인';
    const hit3 = detectActiveMention(withTail, '확인 부탁 @프론'.length, candidates)!;
    const applied3 = applyMentionCandidate(withTail, hit3.range, target);
    expect(applied3.text).toBe('확인 부탁 @UI·프론트엔드 개발팀 확인');
  });

  it('parseUserDeptMention: 선두 @보안팀 확인해 줘 파싱', () => {
    const parsed = parseUserDeptMention('@보안팀 확인해 줘', candidates);
    expect(parsed).not.toBeNull();
    expect(parsed!.candidate.roleKey).toBe('role-4');
    expect(parsed!.body).toBe('확인해 줘');
  });

  it('parseUserDeptMention: 전체 부서명·Head 별칭·본문 빈 경우 거부', () => {
    const full = parseUserDeptMention('@UI·프론트엔드 개발팀 레이아웃 검토', candidates);
    expect(full?.candidate.roleKey).toBe('role-3');
    expect(full?.body).toBe('레이아웃 검토');

    const head = parseUserDeptMention('@Head 오늘 우선순위 정리', candidates);
    expect(head?.candidate.roleKey).toBe('role-0');
    expect(head?.body).toBe('오늘 우선순위 정리');

    expect(parseUserDeptMention('@보안팀   ', candidates)).toBeNull();
    expect(parseUserDeptMention('보안팀 확인해', candidates)).toBeNull();
    expect(parseUserDeptMention('@없는팀 확인해', candidates)).toBeNull();
  });

  it('origin === user 전용임을 JSDoc에 명시한다', () => {
    const text = src('logic/dept-mention.ts');
    expect(text).toContain("origin === 'user'");
    expect(text).toContain('순수 함수');
  });
});

describe('RichFileViewers (REQ-2)', () => {
  it('CodeDiffView: 코드 토큰 · 언어 배지 · 줄 번호 · 검색 · 복사 버튼 SSR', () => {
    const lines: CodeLine[] = [
      { tokens: [{ text: 'const ', kind: 'keyword' }, { text: 'x', kind: 'plain' }, { text: ' = ', kind: 'punctuation' }, { text: '1', kind: 'number' }] },
      { tokens: [{ text: '// 메모', kind: 'comment' }] },
    ];
    const html = renderToStaticMarkup(createElement(CodeDiffView, { language: 'ts', title: 'sample.ts', codeLines: lines }));
    expect(html).toContain('v16-code-view');
    expect(html).toContain('v16-badge--lang');
    expect(html).toContain('>ts<');
    expect(html).toContain('v16-tok--keyword');
    expect(html).toContain('const ');
    expect(html).toContain('v16-line-no');
    expect(html).toContain('placeholder="줄 검색"');
    expect(html).toContain('>복사<');
    expect(html).toContain('2 / 2줄');
  });

  it('CodeDiffView: Diff 줄(meta/hunk/add/del/ctx) 렌더', () => {
    const diff: DiffLine[] = [
      { kind: 'meta', text: '--- a.ts' },
      { kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
      { kind: 'del', text: 'old line', oldLine: 1 },
      { kind: 'add', text: 'new line', newLine: 1 },
      { kind: 'ctx', text: 'same line', oldLine: 2, newLine: 2 },
    ];
    const html = renderToStaticMarkup(createElement(CodeDiffView, { title: 'a.ts', diffLines: diff }));
    for (const kind of ['meta', 'hunk', 'del', 'add', 'ctx']) expect(html).toContain(`v16-diff-line--${kind}`);
    expect(html).toContain('old line');
    expect(html).toContain('new line');
    expect(html).toContain('>diff<');
  });

  it('SpreadsheetTableView: 다중 시트 탭 바 · 정렬 버튼 · 행/열 요약 · 절삭 안내', () => {
    const html = renderToStaticMarkup(
      createElement(SpreadsheetTableView, {
        title: 'report.xlsx',
        sheets: [
          { name: '매출', rows: [['월', '금액'], ['1월', 100], ['2월', 250], ['3월', 50]], truncated: false },
          { name: '요약', rows: [['항목', '값'], ['합계', 400]], truncated: true },
        ],
      }),
    );
    expect(html).toContain('v16-sheet-view');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('>매출<');
    expect(html).toContain('>요약<');
    expect(html).toContain('v16-sheet-tab is-active');
    expect(html).toContain('aria-sort="none"');
    expect(html).toContain('4행 × 2열');
    expect(html).toContain('placeholder="행 검색"');
    expect(html).not.toContain('잘려 표시');
  });

  it('SpreadsheetTableView: truncated 시트 절삭 안내, 빈 시트 안전 안내', () => {
    const trunc = renderToStaticMarkup(
      createElement(SpreadsheetTableView, { sheets: [{ name: '요약', rows: [['항목'], ['합계']], truncated: true }] }),
    );
    expect(trunc).toContain('잘려 표시');
    expect(renderToStaticMarkup(createElement(SpreadsheetTableView, { sheets: [] }))).toContain('표시할 시트가 없습니다');
    expect(renderToStaticMarkup(createElement(SpreadsheetTableView, { sheets: [{ name: '빈', rows: [] }] }))).toContain('비어 있습니다');
  });

  it('DocxReaderView: 제목 · 문단 · 표 · 빈 문서 안내', () => {
    const blocks: DocxBlock[] = [
      { kind: 'heading', text: '분기 보고서', level: 1 },
      { kind: 'paragraph', text: '요약 문단입니다.' },
      { kind: 'table', rows: [['항목', '값'], ['매출', '100']] },
    ];
    const html = renderToStaticMarkup(createElement(DocxReaderView, { title: 'report.docx', blocks }));
    expect(html).toContain('v16-docx-view');
    expect(html).toContain('v16-doc-heading--h1');
    expect(html).toContain('분기 보고서');
    expect(html).toContain('요약 문단입니다.');
    expect(html).toContain('<th scope="col">항목</th>');
    expect(html).toContain('<td>매출</td>');
    expect(renderToStaticMarkup(createElement(DocxReaderView, { blocks: [] }))).toContain('빈 문서');
  });

  it('SvgMermaidView: SVG는 <img> + 단계 클래스 줌 + 인라인 <svg> 없음', () => {
    const html = renderToStaticMarkup(
      createElement(SvgMermaidView, { kind: 'svg', title: '도면', imageUrl: 'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E' }),
    );
    expect(html).toContain('<img src="data:image/svg+xml');
    expect(html).toContain('alt="도면"');
    expect(html).toContain('v16-svg-img v16-zoom-100');
    expect(html).toContain('aria-label="확대"');
    expect(html).toContain('aria-label="축소"');
    expect(html).toContain('100%');
    expect(html).not.toMatch(/<svg[\s>]/);
    expect(html).not.toMatch(/\sstyle=/);
  });

  it('SvgMermaidView: .mmd는 정화된 SVG를 <img>로 표시 + [원문 보기] 토글 존재', () => {
    const sanitized = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    expect(isSafeSanitizedSvg(sanitized)).toBe(true);
    const html = renderToStaticMarkup(
      createElement(SvgMermaidView, { kind: 'mmd', title: '흐름도', source: 'graph TD; A-->B;', sanitizedSvg: sanitized }),
    );
    expect(html).toContain('v16-mermaid-view');
    expect(html).toContain('원문 보기');
    expect(html).toContain('<img src="data:image/svg+xml');
    expect(html).not.toMatch(/<svg[\s>]/);
  });

  it('SvgMermaidView: 미지원 구문이면 원문 폴백 안내', () => {
    const html = renderStatic('mmd');
    expect(html).toContain('data-fallback="true"');
    expect(html).toContain('지원하지 않는 Mermaid 구문');
    expect(html).toContain('graph TD; A--&gt;B;');
    // 악성 sanitizedSvg(script 포함)도 거부한다
    expect(isSafeSanitizedSvg('<svg><script>alert(1)</script></svg>')).toBe(false);
    const evil = renderToStaticMarkup(
      createElement(SvgMermaidView, { kind: 'mmd', source: 'x', sanitizedSvg: '<svg onload="alert(1)"></svg>' }),
    );
    expect(evil).toContain('data-fallback="true"');
    expect(evil).not.toContain('onload');

    function renderStatic(kind: 'mmd'): string {
      return renderToStaticMarkup(
        createElement(SvgMermaidView, { kind, source: 'graph TD; A-->B;', sanitizedSvg: null, unsupportedReason: 'sequenceDiagram 미지원' }),
      );
    }
  });
});

describe('McpToolboxPanel (REQ-3)', () => {
  const departments: readonly McpDeptOption[] = [
    { roleKey: 'role-1', dept: '코어 아키텍처팀' },
    { roleKey: 'role-5', dept: 'UI·프론트엔드 개발팀' },
  ];
  const servers: readonly McpToolServer[] = [
    { id: 'perplexity', name: 'Perplexity', description: '리서치', preset: true, enabled: true, envVar: 'PERPLEXITY_API_KEY', envDetected: true, boundRoleKeys: ['role-5'] },
    { id: 'github', name: 'GitHub', description: '깃허브', preset: true, envDetected: false, externalWrite: true },
  ];
  const html = renderToStaticMarkup(createElement(McpToolboxPanel, { servers, departments }));

  it('9종 프리셋을 모두 표시하고 Perplexity·fetch·chrome-devtools·memory를 포함한다', () => {
    expect(MCP_PRESET_SEEDS).toHaveLength(9);
    expect(MCP_PRESET_SEEDS.map((s) => s.id)).toEqual(['perplexity', 'github', 'context7', 'playwright', 'notion', 'fetch', 'chrome-devtools', 'memory', 'local-verify']);
    for (const name of ['Perplexity', 'GitHub', 'Context7', 'Playwright', 'Notion', 'Fetch (웹페이지 읽기)', 'Chrome DevTools', 'Memory (지식 메모)', 'AI-Stro 무료 로컬 검증 MCP']) {
      expect(html).toContain(name);
    }
  });

  it('모든 프리셋은 기본 OFF로 해석한다(props에 enabled 없으면 false)', () => {
    const resolved = resolveMcpServers([]);
    expect(resolved).toHaveLength(9);
    expect(resolved.every((s) => s.enabled === false)).toBe(true);
    const html2 = renderToStaticMarkup(createElement(McpToolboxPanel, { servers: [], departments }));
    expect(html2.match(/data-enabled="false"/g)?.length).toBe(9);
    expect(html2).toContain('기본값: 전원 꺼짐');
  });

  it('OS 환경변수는 boolean 배지(키 감지됨/미설정)로만 표시한다', () => {
    expect(html).toContain('data-env-var="PERPLEXITY_API_KEY"');
    expect(html).toContain('data-env-detected="true"');
    expect(html).toContain('PERPLEXITY_API_KEY: 키 감지됨');
    expect(html).toContain('data-env-detected="false"');
    expect(html).toContain('GITHUB_PERSONAL_ACCESS_TOKEN: 미설정');
    expect(html).toContain('v16-env-badge--ok');
    expect(html).toContain('v16-env-badge--missing');
  });

  it('API 키 입력을 위한 <input type="password">를 절대 두지 않는다', () => {
    const tsx = src('components/settings/McpToolboxPanel.tsx');
    expect(stripTsComments(tsx)).not.toMatch(/type=["']password["']/i);
    expect(html).not.toMatch(/type="password"/);
    expect(tsx).not.toContain('localStorage');
    expect(tsx).not.toContain('process.env');
  });

  it('외부 쓰기 도구 포함 경고 배지(하드 치명 6종 사용자 승인)', () => {
    expect(html).toContain('외부 쓰기 도구 포함 (하드 치명 6종 사용자 승인)');
    expect(html).toContain('v16-badge--danger');
  });

  it('부서별 바인딩 체크박스 목록을 렌더한다', () => {
    expect(html.match(/class="v16-check"/g)?.length).toBe(9 * 2);
    expect(html).toContain('aria-label="Perplexity → UI·프론트엔드 개발팀"');
    expect(html).toContain('aria-label="GitHub → 코어 아키텍처팀"');
    expect(html).toContain('부서 바인딩');
  });

  it('커스텀 stdio MCP 추가 폼과 커스텀 서버 삭제 버튼', () => {
    expect(html).toContain('name="mcp-custom-id"');
    expect(html).toContain('name="mcp-custom-name"');
    expect(html).toContain('name="mcp-custom-command"');
    expect(html).toContain('name="mcp-custom-args"');
    expect(html).toContain('>추가<');
    const withCustom = renderToStaticMarkup(
      createElement(McpToolboxPanel, {
        servers: [{ id: 'my-srv', name: '내부 서버', description: '커스텀', preset: false, command: 'npx', args: ['-y', 'my-mcp'] }],
        departments,
      }),
    );
    expect(withCustom).toContain('내부 서버');
    expect(withCustom).toContain('npx -y my-mcp');
    expect(withCustom).toContain('>삭제<');
    expect(withCustom).toContain('v16-badge--custom');
  });
});

describe('DEC-33 · C-06 정적 가드', () => {
  const TSX = ['components/preview/RichFileViewers.tsx', 'components/settings/McpToolboxPanel.tsx'];
  const CSS = 'styles/v16-features.css';

  it('신규 TSX 2파일에 JSX style= 0건', () => {
    for (const rel of TSX) expect(src(rel)).not.toMatch(/\sstyle=/);
  });

  it('v16-features.css 에 HEX 색상 리터럴 0건(주석 제외)', () => {
    const css = stripCssComments(src(CSS));
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  it('신규 파일 4종은 main/ 런타임 코드와 parsers.ts를 import하지 않는다', () => {
    for (const rel of [...TSX, 'logic/dept-mention.ts']) {
      const text = src(rel);
      expect(text).not.toMatch(/from\s+['"][^'"]*\/main\//);
      expect(text).not.toMatch(/from\s+['"][^'"]*parsers['"]/);
    }
  });

  it('RichFileViewers.tsx는 dangerouslySetInnerHTML·인라인 <svg>를 사용하지 않는다', () => {
    const text = stripTsComments(src('components/preview/RichFileViewers.tsx'));
    expect(text).not.toContain('dangerouslySetInnerHTML');
    expect(text).not.toMatch(/<svg[\s>]/);
  });

  it('v16-features.css는 v16- 접두 클래스와 tokens 변수/rgba만 사용한다', () => {
    const css = stripCssComments(src(CSS));
    expect(css).toContain('.v16-code-view');
    expect(css).toContain('.v16-sheet-view');
    expect(css).toContain('.v16-docx-view');
    expect(css).toContain('.v16-svg-view');
    expect(css).toContain('.v16-mcp-panel');
    expect(css).toContain('.v16-mention-popup');
    expect(css).not.toMatch(/rgb\(/);
  });
});
