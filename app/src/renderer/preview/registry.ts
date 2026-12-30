/**
 * C-06 PreviewViewer 레지스트리 구현(DOM 무관, THost 제네릭).
 * 실제 뷰어(이미지·마크다운·3D, 그리고 Chromium 도킹 5종의 자리 표시)는 components/preview/viewers.tsx 에서 등록한다.
 */

import {
  PREVIEW_MAX_BYTES,
  isAllowedLocalhostUrl,
  previewKindFromPath,
  type PreviewKind,
  type PreviewRegistry,
  type PreviewSource,
  type PreviewViewer,
} from '../../../contracts/preview-viewer';

export function sourceKind(source: PreviewSource): PreviewKind {
  return source.type === 'file' ? source.kind : 'web';
}

/** TASK-162(DEC-232·DEC-233): 메인 프로세스의 Electron 내장 Chromium `WebContentsView`로 도킹해 보이는 종류. 나머지(image·markdown·model3d)는 렌더러 내장 뷰어가 바이트로 그린다. */
export const NATIVE_WEB_VIEW_KINDS: readonly PreviewKind[] = ['web', 'pdf', 'video', 'audio', 'text'];

export function isNativeWebViewKind(kind: PreviewKind): boolean {
  return NATIVE_WEB_VIEW_KINDS.includes(kind);
}

/** 목록 배지·툴바에 쓰는 종류 이름(13종). */
export const PREVIEW_KIND_LABELS: Readonly<Record<PreviewKind, string>> = {
  web: 'WEB',
  pdf: 'PDF',
  image: '이미지',
  markdown: 'Markdown',
  model3d: '3D',
  video: '동영상',
  audio: '오디오',
  text: '텍스트',
  code: '코드',
  spreadsheet: '표·시트',
  document: '문서',
  diagram: '다이어그램',
  apk: 'APK',
};

export function previewKindLabel(kind: PreviewKind): string {
  return PREVIEW_KIND_LABELS[kind];
}

/** 종류 표기와 실제 경로/URL을 함께 검사하는 기본 매처. */
export function kindMatcher(kind: PreviewKind): (source: PreviewSource) => boolean {
  return (source) => {
    if (source.type === 'localhost') return kind === 'web' && isAllowedLocalhostUrl(source.url);
    return source.kind === kind && previewKindFromPath(source.path) === kind;
  };
}

export function fileSource(path: string, sizeBytes: number, mime: string | null): PreviewSource | null {
  const kind = previewKindFromPath(path);
  if (kind === null) return null;
  return { type: 'file', path, kind, sizeBytes, mime };
}

export function localhostSource(url: string): PreviewSource | null {
  return isAllowedLocalhostUrl(url) ? { type: 'localhost', url, kind: 'web' } : null;
}

export function exceedsMaxBytes(source: PreviewSource): boolean {
  return source.type === 'file' && source.sizeBytes > PREVIEW_MAX_BYTES[source.kind];
}

export function createPreviewRegistry<THost>(): PreviewRegistry<THost> {
  const viewers: PreviewViewer<THost>[] = [];
  return {
    register(viewer) {
      if (viewers.some((v) => v.id === viewer.id)) throw new Error(`프리뷰 뷰어 id 중복: ${viewer.id}`);
      viewers.push(viewer);
    },
    resolve(source) {
      let best: PreviewViewer<THost> | null = null;
      for (const v of viewers) {
        if (!v.matches(source)) continue;
        if (best === null || v.priority > best.priority) best = v;
      }
      return best;
    },
    list() {
      return [...viewers];
    },
  };
}

const SAFE_IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp|bmp|svg\+xml)$/;

/** data URL로 만들 이미지 MIME 허용 목록(메인이 준 MIME을 그대로 URL에 넣지 않는다). SVG는 <img>로만 표시돼 스크립트가 실행되지 않는다. */
export function isSafeImageMime(mime: string): boolean {
  return SAFE_IMAGE_MIME.test(mime.trim().toLowerCase());
}
