/**
 * TASK-295(DEC-466): 채팅 셸 코드 블록 ▶ 실행 / ■ 중단 UI.
 * ① isRunnableShellLang ② onRunCodeBlock 미주입 시 기존 <pre> 100% 유지
 * ③ 주입 시 셸 블록만 ▶ 실행 ④ 2차 확인 배너 · 결과 출력 ⑤ DEC-33 정적 검사
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CodeBlockRunBar,
  CodeBlockRunView,
  IDLE_RUN_STATE,
  createCodeBlockRunId,
  exitBadgeLabel,
  isRunnableShellLang,
  resolveRunOutcome,
  type CodeBlockRunViewProps,
} from '../../../src/renderer/components/common/CodeBlockRunBar';
import { MarkdownView } from '../../../src/renderer/components/common/MarkdownView';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const noop = () => undefined;
const MD = '```powershell\nGet-Date\n```\n\n```typescript\nconst a = 1;\n```\n';
const onRun = async () => ({ ok: true, exitCode: 0 });

const viewProps = (over: Partial<CodeBlockRunViewProps>): CodeBlockRunViewProps => ({
  lang: 'powershell', code: 'Get-Date', state: IDLE_RUN_STATE, canRun: true, copied: false,
  onCopy: noop, onRun: noop, onAbort: noop, onConfirm: noop, onCancelConfirm: noop, onToggleOutput: noop, onCloseOutput: noop,
  ...over,
});

describe('TASK-295 REQ-1 — isRunnableShellLang', () => {
  it('셸 언어는 대소문자 무시로 true', () => {
    for (const l of ['powershell', 'ps1', 'pwsh', 'bash', 'sh', 'cmd', 'bat', 'PowerShell', 'BASH']) expect(isRunnableShellLang(l), l).toBe(true);
  });
  it('그 외·빈 값은 false', () => {
    for (const l of ['ts', 'json', 'python', '', undefined]) expect(isRunnableShellLang(l), String(l)).toBe(false);
  });
});

describe('TASK-295 REQ-2 — MarkdownView 통합', () => {
  it('onRunCodeBlock 미전달: 기존 <pre data-lang> 그대로, ▶ 실행 0건', () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { source: MD }));
    expect(html).toContain('<pre data-lang="powershell"><code>Get-Date</code></pre>');
    expect(html).not.toContain('▶ 실행');
    expect(html).not.toContain('v16-codeblock');
  });
  it('전달 시: powershell만 ▶ 실행, typescript는 기존 <pre>', () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { source: MD, onRunCodeBlock: onRun }));
    expect(html.match(/▶ 실행/g)?.length).toBe(1);
    expect(html).toContain('v16-codeblock-head');
    expect(html).toContain('<pre data-lang="typescript"><code>const a = 1;</code></pre>');
  });
  it('인용문 안의 셸 블록도 동일하게 처리', () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { source: '> ```bash\n> ls\n> ```\n', onRunCodeBlock: onRun }));
    expect(html).toContain('▶ 실행');
  });
});

describe('TASK-295 REQ-3 — 확인 배너 · 결과 · 중단', () => {
  it('초기 SSR: 언어 배지 · 복사 · ▶ 실행, 배너·출력 없음', () => {
    const html = renderToStaticMarkup(createElement(CodeBlockRunBar, { lang: 'bash', code: 'ls', onRunCodeBlock: onRun }));
    expect(html).toContain('복사');
    expect(html).toContain('▶ 실행');
    expect(html).not.toContain('v16-codeblock-confirm');
    expect(html).not.toContain('v16-codeblock-output');
  });
  it('requiresConfirm → 2차 확인 배너(위험 이해 · 실행 / 취소 + 사유)', () => {
    const state = resolveRunOutcome({ ok: false, requiresConfirm: true, hardBlockedReasons: ['재귀 삭제 감지'] });
    expect(state.phase).toBe('confirm');
    const html = renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ state })));
    expect(html).toContain('v16-codeblock-confirm');
    expect(html).toContain('위험 이해 · 실행');
    expect(html).toContain('취소');
    expect(html).toContain('재귀 삭제 감지');
    expect(html).not.toContain('v16-codeblock-output');
  });
  it('일반 완료 → 성공 0 배지 + stdout, stderr/시간 초과/오류 코드 배지', () => {
    const ok = resolveRunOutcome({ ok: true, exitCode: 0, stdout: 'HELLO' });
    const html = renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ state: ok })));
    expect(html).toContain('성공 0');
    expect(html).toContain('HELLO');
    expect(html).toContain('출력 닫기');
    expect(exitBadgeLabel({ ok: false, exitCode: 2 })).toBe('오류 2');
    expect(exitBadgeLabel({ ok: false, timedOut: true, exitCode: null })).toBe('시간 초과');
    const err = renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ state: resolveRunOutcome({ ok: false, exitCode: 1, stderr: 'BOOM' }) })));
    expect(err).toContain('오류 1');
    expect(err).toContain('v16-codeblock-stderr');
  });
  it('접힘 상태는 본문을 숨기고, 실행 중에는 ■ 중단으로 전환', () => {
    const folded = { ...resolveRunOutcome({ ok: true, exitCode: 0, stdout: 'HIDDEN' }), collapsed: true };
    expect(renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ state: folded })))).not.toContain('HIDDEN');
    const running = renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ state: { ...IDLE_RUN_STATE, phase: 'running' } })));
    expect(running).toContain('■ 중단');
    expect(running).not.toContain('▶ 실행');
  });
  it('canRun=false(콜백 없음)면 실행 버튼 없음', () => {
    expect(renderToStaticMarkup(createElement(CodeBlockRunView, viewProps({ canRun: false })))).not.toContain('▶ 실행');
  });
});

describe('TASK-303 REQ-2 — 사전 runId · NativeChatView IPC', () => {
  it('createCodeBlockRunId는 비어 있지 않은 문자열을 돌려준다', () => {
    const id = createCodeBlockRunId();
    expect(id.length).toBeGreaterThan(8);
    expect(id).not.toBe(createCodeBlockRunId());
  });

  it('실행 시작 시 runId를 미리 만들어 onRunCodeBlock에 넘긴다', () => {
    const bar = src('components/common/CodeBlockRunBar.tsx');
    expect(bar).toContain('readonly runId?: string');
    expect(bar).toContain('runIdRef.current = runId');
    expect(bar).toContain('onRunCodeBlock({');
    expect(bar).toContain('runId,');
    const chat = src('components/session/NativeChatView.tsx');
    expect(chat).toContain("ipc.invoke('shell:run-code-block'");
    expect(chat).toContain("ipc.invoke('shell:abort-code-block'");
    expect(chat).toContain('projectId');
    expect(chat).toContain('getIpc()');
    expect(chat).toContain('onRunCodeBlock={runCode?.onRunCodeBlock}');
  });
});

describe('TASK-295 REQ-3 — DEC-33 정적 검사', () => {
  it('TSX·CSS에 HEX 0건 · 인라인 style 0건 · innerHTML 0건', () => {
    for (const f of ['components/common/CodeBlockRunBar.tsx', 'components/common/MarkdownView.tsx']) {
      const code = stripComments(src(f));
      expect(HEX.test(code), f).toBe(false);
      expect(/\sstyle=/.test(code), f).toBe(false);
      expect(code.includes('dangerouslySetInnerHTML'), f).toBe(false);
    }
    const css = stripComments(src('styles/v16-features.css'));
    const codeblockCss = css.split('\n').filter((l) => l.includes('.v16-codeblock')).join('\n');
    expect(codeblockCss.length).toBeGreaterThan(200);
    expect(HEX.test(codeblockCss)).toBe(false);
  });
});
