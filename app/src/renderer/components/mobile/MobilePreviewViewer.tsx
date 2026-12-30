/**
 * AI-Stro 모바일 경량 전 형식 리치 프리뷰어 + 전체 화면 모달 (TASK-580 · DEC-33 0위반)
 * - 지원 형식: html / pdf / audio / image / markdown / code / docx / xlsx(csv/tsv 포함) + loading / error / unsupported
 * - 인라인 style= 0건, CSS는 v20-remote-mobile.css + tokens.css 변수만 사용.
 */
import { useEffect, useState } from 'react';
import type {
  PreviewEntry,
  PreviewOfficeDocxBlock,
  PreviewOfficeXlsxSheet,
} from '../../../../contracts/ipc-channels';
import { MarkdownView } from '../common/MarkdownView';
import {
  collectPreviewFormatOptions,
  filterPreviewsByFormat,
  resolveActivePreviewFormat,
  type PreviewFormatFilterValue,
} from '../../logic/preview-filter';
import { formatDisambiguatedPreviewLabels, isAllowedPreviewImageMime } from '../../tablet/tablet-preview';
import { formatLibraryCount, sliceRemoteLibraryEntries } from '../../logic/library';
import { registerAndroidBackHandler } from '../../remote/android-back';

export type MobilePreviewPayload =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'unsupported'; readonly message: string }
  | { readonly kind: 'html'; readonly title: string; readonly srcDoc?: string; readonly url?: string }
  | { readonly kind: 'pdf'; readonly title: string; readonly blobUrl: string }
  | { readonly kind: 'audio'; readonly title: string; readonly blobUrl: string }
  | { readonly kind: 'image'; readonly mimeType: string; readonly dataUrl: string; readonly title?: string }
  | { readonly kind: 'markdown'; readonly content: string; readonly title?: string }
  | { readonly kind: 'code'; readonly content: string; readonly path: string }
  | { readonly kind: 'docx'; readonly blocks: readonly PreviewOfficeDocxBlock[]; readonly title?: string }
  | { readonly kind: 'xlsx'; readonly sheets: readonly PreviewOfficeXlsxSheet[]; readonly title?: string };

export interface MobilePreviewViewerProps {
  readonly previews?: readonly PreviewEntry[];
  readonly selectedPath?: string | null;
  readonly payload?: MobilePreviewPayload | null;
  readonly onSelectPreview?: (entry: PreviewEntry) => void;
  readonly onRefreshList?: () => void;
  readonly refreshing?: boolean;
  readonly initialModalOpen?: boolean;
  readonly initialFormat?: PreviewFormatFilterValue;
}

function guardedRows(rows: unknown): readonly (readonly string[])[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row): row is readonly string[] => Array.isArray(row));
}

function basenameOf(location: string): string {
  return location.split(/[\\/]/).filter(Boolean).at(-1) ?? location;
}

function resolvePayloadTitle(payload: MobilePreviewPayload, selectedPath?: string | null): string {
  switch (payload.kind) {
    case 'html':
    case 'pdf':
    case 'audio':
      return payload.title;
    case 'code':
      return basenameOf(payload.path);
    case 'image':
    case 'markdown':
    case 'docx':
    case 'xlsx':
      return payload.title ?? (selectedPath ? basenameOf(selectedPath) : '프리뷰');
    default:
      return selectedPath ? basenameOf(selectedPath) : '프리뷰';
  }
}

export function MobilePreviewViewer({
  previews = [],
  selectedPath = null,
  payload = null,
  onSelectPreview,
  onRefreshList,
  refreshing = false,
  initialModalOpen = false,
  initialFormat = 'all',
}: MobilePreviewViewerProps) {
  const [modalOpen, setModalOpen] = useState(initialModalOpen);
  const [imageZoomed, setImageZoomed] = useState(false);
  const [selectedFormat, setSelectedFormat] = useState<PreviewFormatFilterValue>(initialFormat);

  const librarySlice = sliceRemoteLibraryEntries(previews);
  const listed = librarySlice.entries;
  const formatOptions = collectPreviewFormatOptions(listed);
  const activeFormat = resolveActivePreviewFormat(listed, selectedFormat);
  const filteredPreviews = filterPreviewsByFormat(listed, activeFormat);
  const previewLabels = formatDisambiguatedPreviewLabels(listed);

  useEffect(() => {
    setImageZoomed(false);
  }, [payload]);

  useEffect(() => {
    if (!modalOpen && !imageZoomed) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (modalOpen) setModalOpen(false);
        else if (imageZoomed) setImageZoomed(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const unregisterBack = registerAndroidBackHandler(() => {
      if (modalOpen) {
        setModalOpen(false);
        return true;
      }
      if (imageZoomed) {
        setImageZoomed(false);
        return true;
      }
      return false;
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unregisterBack();
    };
  }, [modalOpen, imageZoomed]);

  const renderRichBody = (activePayload: MobilePreviewPayload, fullscreen: boolean) => {
    switch (activePayload.kind) {
      case 'html':
        return activePayload.url ? (
          <iframe
            sandbox="allow-scripts"
            src={activePayload.url}
            title={activePayload.title}
            className={fullscreen ? 'mobile-preview-html is-fullscreen' : 'mobile-preview-html'}
          />
        ) : (
          <iframe
            sandbox=""
            srcDoc={activePayload.srcDoc ?? ''}
            title={activePayload.title}
            className={fullscreen ? 'mobile-preview-html is-fullscreen' : 'mobile-preview-html'}
          />
        );
      case 'pdf':
        return (
          <iframe
            sandbox=""
            src={activePayload.blobUrl}
            title={activePayload.title}
            className={fullscreen ? 'mobile-preview-pdf is-fullscreen' : 'mobile-preview-pdf'}
          />
        );
      case 'audio':
        return (
          <div className="mobile-preview-audio-wrap">
            <audio controls src={activePayload.blobUrl} className="mobile-preview-audio" />
          </div>
        );
      case 'image':
        if (!isAllowedPreviewImageMime(activePayload.mimeType)) {
          return <p className="mobile-preview-error" role="alert">이 이미지 형식은 미리보기를 지원하지 않습니다.</p>;
        }
        return (
          <div className="mobile-preview-image-wrap">
            <img
              src={activePayload.dataUrl}
              alt={activePayload.title ?? '프리뷰 이미지'}
              className={imageZoomed ? 'mobile-preview-image is-zoomed' : 'mobile-preview-image'}
              onClick={() => setImageZoomed((prev) => !prev)}
            />
          </div>
        );
      case 'markdown':
        return (
          <div className="mobile-preview-md">
            <MarkdownView source={activePayload.content} className="md md-inline" />
          </div>
        );
      case 'code':
        return (
          <pre className="mobile-preview-code">
            <code>{activePayload.content}</code>
          </pre>
        );
      case 'docx':
        return (
          <div className="mobile-preview-office">
            {activePayload.blocks.map((block, index) => {
              if ((block.kind === 'heading' || block.kind === 'paragraph') && typeof block.text === 'string') {
                if (block.kind === 'heading') {
                  return (
                    <h3 key={index} className="mobile-preview-docx-heading">
                      {block.text}
                    </h3>
                  );
                }
                return (
                  <p key={index} className="mobile-preview-docx-para">
                    {block.text}
                  </p>
                );
              }
              if (block.kind !== 'table') return null;
              return (
                <div key={index} className="mobile-preview-xlsx-table-wrap">
                  <table className="mobile-preview-xlsx-table">
                    <tbody>
                      {guardedRows(block.rows).map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {row.map((cell, cellIndex) => (
                            <td key={cellIndex}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        );
      case 'xlsx':
        return (
          <div className="mobile-preview-office">
            {activePayload.sheets.map((sheet) => (
              <section key={sheet.name} className="mobile-preview-xlsx-sheet">
                <h4 className="mobile-preview-docx-heading">{sheet.name}</h4>
                <div className="mobile-preview-xlsx-table-wrap">
                  <table className="mobile-preview-xlsx-table">
                    <tbody>
                      {guardedRows(sheet.rows).map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {row.map((cell, cellIndex) => (
                            <td key={cellIndex}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {sheet.truncated && (
                  <p className="mobile-preview-truncated-note">일부 행이 생략되었습니다.</p>
                )}
              </section>
            ))}
          </div>
        );
      default:
        return null;
    }
  };

  const isRichPayload =
    payload !== null &&
    payload.kind !== 'loading' &&
    payload.kind !== 'error' &&
    payload.kind !== 'unsupported';
  const hideBackgroundMedia = modalOpen && payload !== null
    && (payload.kind === 'html' || payload.kind === 'pdf' || payload.kind === 'audio');

  const previewTitle = payload ? resolvePayloadTitle(payload, selectedPath) : '';

  return (
    <section className="mobile-preview-viewer" aria-label="원격 프리뷰">
      <header className="mobile-preview-list-header">
        <h2 className="mobile-preview-section-title">산출물 프리뷰 ({librarySlice.badgeLabel})</h2>
        {onRefreshList && (
          <button
            type="button"
            className="mobile-preview-refresh-btn"
            onClick={onRefreshList}
            disabled={refreshing}
          >
            {refreshing ? '불러오는 중…' : '새로고침'}
          </button>
        )}
      </header>

      {librarySlice.hasMore && (
        <p className="mobile-preview-limit-note" role="note">
          최신 {librarySlice.visibleCount}개 표시 중 (전체 {formatLibraryCount(librarySlice.totalCount)}개) · 이전 파일은 세션에 요청해 띄울 수 있어요
        </p>
      )}

      {previews.length > 0 && formatOptions.length > 0 && (
        <div
          className="mobile-preview-filter-bar"
          role="tablist"
          aria-label="산출물 파일 서식 필터"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeFormat === 'all'}
            className={
              activeFormat === 'all'
                ? 'mobile-preview-filter-chip is-active'
                : 'mobile-preview-filter-chip'
            }
            onClick={() => setSelectedFormat('all')}
          >
            전체 ({listed.length})
          </button>
          {formatOptions.map((option) => (
            <button
              key={option.kind}
              type="button"
              role="tab"
              aria-selected={activeFormat === option.kind}
              className={
                activeFormat === option.kind
                  ? 'mobile-preview-filter-chip is-active'
                  : 'mobile-preview-filter-chip'
              }
              onClick={() => setSelectedFormat(option.kind)}
            >
              {option.label} ({option.count})
            </button>
          ))}
        </div>
      )}

      {previews.length > 0 && filteredPreviews.length > 0 && (
        <div className="mobile-preview-chip-list" role="list" aria-label="프리뷰 파일 목록">
          {filteredPreviews.map((entry) => {
            const location = entry.source.type === 'file' ? entry.source.path : entry.source.url;
            const isSelected = selectedPath === location;
            const chipLabel = previewLabels.get(location) ?? basenameOf(location);
            return (
              <button
                key={location}
                type="button"
                title={location}
                className={isSelected ? 'mobile-preview-chip is-active' : 'mobile-preview-chip'}
                onClick={() => onSelectPreview?.(entry)}
              >
                <span className="mobile-preview-chip-name">{chipLabel}</span>
                <span className="mobile-preview-chip-kind">{entry.source.kind}</span>
              </button>
            );
          })}
        </div>
      )}

      {previews.length > 0 && filteredPreviews.length === 0 && (
        <div className="mobile-preview-filter-empty" role="status">
          선택한 서식에 해당하는 산출물이 없습니다.
        </div>
      )}

      <div className="mobile-preview-stage">
        {payload === null && (
          <div className="mobile-preview-empty" role="status">
            {previews.length > 0
              ? '위 목록에서 파일을 탭하거나 채팅의 프리뷰 링크를 선택하세요.'
              : '표시할 프리뷰가 없습니다. 채팅에서 프리뷰 링크를 열거나 새로고침을 눌러 주세요.'}
          </div>
        )}

        {payload?.kind === 'loading' && (
          <div className="mobile-preview-loading" role="status" aria-live="polite">
            불러오는 중…
          </div>
        )}

        {payload?.kind === 'error' && (
          <div className="mobile-preview-error" role="alert">
            {payload.message}
          </div>
        )}

        {payload?.kind === 'unsupported' && (
          <div className="mobile-preview-unsupported" role="status">
            <p className="mobile-preview-unsupported-text">{payload.message}</p>
          </div>
        )}

        {isRichPayload && payload && (
          <>
            <div className="mobile-preview-bar">
              <span className="mobile-preview-bar-title" title={previewTitle}>
                {previewTitle}
              </span>
              <button
                type="button"
                className="mobile-preview-expand-btn"
                aria-label="크게 보기"
                onClick={() => setModalOpen(true)}
              >
                ⛶ 크게 보기
              </button>
            </div>
            <div className="mobile-preview-body">{hideBackgroundMedia ? null : renderRichBody(payload, false)}</div>
          </>
        )}
      </div>

      {modalOpen && isRichPayload && payload && (
        <div
          className="mobile-preview-modal"
          role="dialog"
          aria-modal="true"
          aria-label="크게 보기"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setModalOpen(false);
          }}
        >
          <header className="mobile-preview-modal-header">
            <span className="mobile-preview-bar-title" title={previewTitle}>
              {previewTitle}
            </span>
            <button
              type="button"
              className="mobile-preview-modal-close"
              onClick={() => setModalOpen(false)}
            >
              닫기
            </button>
          </header>
          <div className="mobile-preview-modal-body">{renderRichBody(payload, true)}</div>
        </div>
      )}
    </section>
  );
}
