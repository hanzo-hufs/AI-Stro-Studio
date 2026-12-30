/**
 * TASK-468(축 C-1): 딥리서치 응답 하단 출처 요약 · 보고서 복사 카드.
 * DEC-33: 하드코딩 HEX 컬러 0 · 인라인 스타일 0 (tokens.css 변수만 사용).
 */

import { useState } from 'react';
import { copyTextToClipboard } from '../../logic/clipboard';
import { buildResearchExportMarkdown, type ResearchCitation } from '../../logic/deep-research-viewer';

export interface DeepResearchReportCardProps {
  readonly markdown: string;
  readonly citations: readonly ResearchCitation[];
  /** 상시 딥리서치 모드 답변에서 출처 목록을 기본 접힘으로 표시한다(1회성 호출은 기본 false로 펼침). */
  readonly defaultCitationsCollapsed?: boolean;
}

export function DeepResearchReportCard({
  markdown,
  citations,
  defaultCitationsCollapsed = false,
}: DeepResearchReportCardProps) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(!defaultCitationsCollapsed);

  if (citations.length < 2) return null;

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const text = buildResearchExportMarkdown(markdown, citations);
    const copied = await copyTextToClipboard(text);
    setCopied(copied);
    if (copied) window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section
      className="deep-research-report-card"
      data-citations-collapsed={expanded ? 'false' : 'true'}
      aria-label={`딥리서치 출처 요약 (${citations.length}건)`}
    >
      <div className="deep-research-report-summary">
        <button
          type="button"
          className="link-btn deep-research-report-title"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded
            ? `▾ 딥리서치 출처 요약 (${citations.length}건) 접기`
            : `▸ 딥리서치 출처 요약 (${citations.length}건) · 출처 ${citations.length}건 보기`}
        </button>
        <button
          type="button"
          className="btn btn-ghost deep-research-report-copy"
          onClick={handleCopy}
          aria-label="딥리서치 보고서 복사"
        >
          {copied ? '복사됨' : '보고서 복사'}
        </button>
      </div>
      {expanded && (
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
      )}
    </section>
  );
}
