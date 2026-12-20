/**
 * TASK-468(축 C-1): 딥리서치 응답 하단 출처 요약 · 보고서 복사 카드.
 * DEC-33: 하드코딩 HEX 컬러 0 · 인라인 스타일 0 (tokens.css 변수만 사용).
 */

import { useState } from 'react';
import { buildResearchExportMarkdown, type ResearchCitation } from '../../logic/deep-research-viewer';

export interface DeepResearchReportCardProps {
  readonly markdown: string;
  readonly citations: readonly ResearchCitation[];
}

export function DeepResearchReportCard({ markdown, citations }: DeepResearchReportCardProps) {
  const [copied, setCopied] = useState(false);

  if (citations.length < 2) return null;

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const text = buildResearchExportMarkdown(markdown, citations);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <details className="deep-research-report-card">
      <summary className="deep-research-report-summary">
        <span className="deep-research-report-title">
          📚 딥리서치 출처 요약 ({citations.length}건)
        </span>
        <button
          type="button"
          className="btn btn-ghost deep-research-report-copy"
          onClick={handleCopy}
          aria-label="딥리서치 보고서 복사"
        >
          {copied ? '복사됨' : '보고서 복사'}
        </button>
      </summary>
      <ol className="deep-research-report-list">
        {citations.map((citation) => (
          <li key={citation.index} className="deep-research-report-item">
            <span className="deep-research-report-idx">[{citation.index}]</span>
            {citation.kind === 'url' ? (
              <a
                className="deep-research-report-link"
                href={citation.target}
                target="_blank"
                rel="noopener noreferrer"
                title={citation.target}
              >
                {citation.label}
              </a>
            ) : (
              <span className="deep-research-report-file">
                <span>{citation.label !== citation.target ? `${citation.label} — ` : ''}</span>
                <code>{citation.target}</code>
              </span>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
