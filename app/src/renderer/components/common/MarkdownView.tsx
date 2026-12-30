/**
 * 안전한 마크다운 렌더러: logic/markdown.ts AST를 React 요소로만 그린다.
 * innerHTML · dangerouslySetInnerHTML 을 쓰지 않으며 원시 HTML은 글자로 보인다.
 * 링크는 앱 창 이동을 막고(preventDefault) 주소만 툴팁으로 보여 준다.
 */

import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { parseMarkdown, type MdBlock, type MdInline } from '../../logic/markdown';
import { CodeBlockRunBar, isRunnableShellLang, type CodeBlockRunRequest, type CodeBlockRunResult } from './CodeBlockRunBar';

function inline(nodes: readonly MdInline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text':
        return <Fragment key={i}>{n.text}</Fragment>;
      case 'code':
        return <code key={i}>{n.text}</code>;
      case 'strong':
        return <strong key={i}>{inline(n.children)}</strong>;
      case 'em':
        return <em key={i}>{inline(n.children)}</em>;
      case 'link':
        return (
          <a key={i} href={n.href} title={`외부 링크 · 앱 안에서는 열지 않음: ${n.href}`} rel="noreferrer noopener" onClick={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()}>
            {inline(n.children)}
          </a>
        );
    }
  });
}

interface RunHooks {
  readonly onRunCodeBlock?: (req: CodeBlockRunRequest) => Promise<CodeBlockRunResult>;
  readonly onAbortCodeBlock?: (runId: string) => void;
}

function block(b: MdBlock, i: number, hooks: RunHooks = {}): ReactNode {
  switch (b.type) {
    case 'heading': {
      const Tag = `h${b.level}` as const;
      return <Tag key={i}>{inline(b.children)}</Tag>;
    }
    case 'paragraph':
      return <p key={i}>{inline(b.children)}</p>;
    case 'code':
      if (hooks.onRunCodeBlock && isRunnableShellLang(b.lang)) {
        return (
          <CodeBlockRunBar key={i} lang={b.lang ?? ''} code={b.text} onRunCodeBlock={hooks.onRunCodeBlock} onAbortCodeBlock={hooks.onAbortCodeBlock} />
        );
      }
      return (
        <pre key={i} data-lang={b.lang || undefined}>
          <code>{b.text}</code>
        </pre>
      );
    case 'list': {
      const items = b.items.map((it, j) => <li key={j}>{inline(it)}</li>);
      return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    case 'blockquote':
      return <blockquote key={i}>{b.children.map((c, j) => block(c, j, hooks))}</blockquote>;
    case 'hr':
      return <hr key={i} />;
    case 'table':
      return (
        <table key={i}>
          <thead>
            <tr>{b.header.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr>
          </thead>
          <tbody>
            {b.rows.map((row, r) => (
              <tr key={r}>{row.map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      );
  }
}

export interface MarkdownViewProps extends RunHooks {
  readonly source: string;
  readonly className?: string;
}

export const MarkdownView = memo(function MarkdownView({ source, className, onRunCodeBlock, onAbortCodeBlock }: MarkdownViewProps) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  const hooks = useMemo<RunHooks>(() => ({ onRunCodeBlock, onAbortCodeBlock }), [onRunCodeBlock, onAbortCodeBlock]);
  return <div className={className ?? 'md'}>{blocks.map((b, i) => block(b, i, hooks))}</div>;
});
