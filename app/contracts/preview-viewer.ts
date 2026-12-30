/**
 * C-06 산출물 프리뷰 뷰어 레지스트리 계약 (AI-Stro v1.6.0)
 * 버전: 1.3.0 · 상태: Q-289:1 · DEC-427 · DEC-457 가산 반영(CONTRACTS.md rev-40 고정)
 * 근거: DEC-29 ④(통합 산출물 뷰어), DEC-30 ②(3D 모델 확장), DEC-232·DEC-233(Electron 내장 Chromium WebContentsView 통합 프리뷰어: video·audio·text 가산), Q-289:1·DEC-427·DEC-457(실무 95% 올인원: code·spreadsheet·document·diagram 가산), app/README_DEV.md §5
 * 인코딩: UTF-8(무 BOM) · LF
 *
 * 1.2.0 변경 (Q-289:1 · DEC-427 · DEC-457, 12종 확장): code(.ts/.tsx/.js/.jsx/.py/.rs/.go/.sql/.ps1/.sh/.css/.diff/.patch 등) · spreadsheet(.csv/.tsv/.xlsx) · document(.docx) · diagram(.mmd/.mermaid) 4종 추가(.csv는 spreadsheet로 승격).
 * 1.1.0 변경 (DEC-232·DEC-233, 가산만): video(.mp4/.webm/.mov/.mkv) · audio(.mp3/.wav/.ogg/.m4a/.flac) · text(.txt/.json/.csv/.log/.xml/.yaml/.yml) 종류 추가.
 *
 * 원칙
 * - 뷰어는 렌더러에서만 동작한다. 파일 바이트는 메인 프로세스가 허용 경로 안에서만 읽어 IPC(C-02 previewRead / previewParseOffice)로 넘긴다.
 * - WEB은 localhost(127.0.0.1/::1 포함)와 허용 경로의 .html만 연다. 외부 원격 URL은 열지 않는다.
 * - Markdown은 HTML을 정화한 뒤 렌더링한다. SVG/Mermaid는 <img> 이미지로만 표시한다(인라인 삽입 금지).
 */

export const PREVIEW_VIEWER_CONTRACT_VERSION = '1.3.0' as const;

export type PreviewKind =
  | 'web'
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'model3d'
  | 'video'
  | 'audio'
  | 'text'
  | 'code'
  | 'spreadsheet'
  | 'document'
  | 'diagram'
  | 'apk';

export const PREVIEW_KINDS: readonly PreviewKind[] = [
  'web', 'pdf', 'image', 'markdown', 'model3d', 'video', 'audio', 'text', 'code', 'spreadsheet', 'document', 'diagram', 'apk',
];

/** 확장자(소문자, 점 포함) → 종류. 감지기(C-03 deliverable.detected)와 레지스트리가 같은 표를 쓴다. */
export const PREVIEW_EXTENSIONS: Readonly<Record<PreviewKind, readonly string[]>> = {
  web: ['.html', '.htm'],
  pdf: ['.pdf'],
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif'],
  markdown: ['.md', '.markdown'],
  model3d: ['.glb', '.gltf', '.obj', '.stl'],
  video: ['.mp4', '.webm', '.mov', '.mkv'],
  audio: ['.mp3', '.wav', '.ogg', '.m4a', '.flac'],
  text: ['.txt', '.json', '.log', '.xml', '.yaml', '.yml'],
  code: [
    '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java',
    '.c', '.cpp', '.h', '.hpp', '.cs', '.css', '.scss', '.sql', '.ps1', '.sh',
    '.diff', '.patch', '.toml', '.ini',
  ],
  spreadsheet: ['.csv', '.tsv', '.xlsx'],
  document: ['.docx'],
  diagram: ['.mmd', '.mermaid'],
  apk: ['.apk'],
};

/** 종류별 기본 최대 크기(바이트). 넘으면 열지 않고 "외부에서 열기"만 제안한다. */
export const PREVIEW_MAX_BYTES: Readonly<Record<PreviewKind, number>> = {
  web: 20 * 1024 * 1024,
  pdf: 200 * 1024 * 1024,
  image: 50 * 1024 * 1024,
  markdown: 5 * 1024 * 1024,
  model3d: 200 * 1024 * 1024,
  video: 500 * 1024 * 1024,
  audio: 100 * 1024 * 1024,
  text: 5 * 1024 * 1024,
  code: 5 * 1024 * 1024,
  spreadsheet: 20 * 1024 * 1024,
  document: 20 * 1024 * 1024,
  diagram: 2 * 1024 * 1024,
  apk: 512 * 1024 * 1024,
};

export type PreviewSource =
  | { readonly type: 'file'; readonly path: string; readonly kind: PreviewKind; readonly sizeBytes: number; readonly mime: string | null }
  | { readonly type: 'localhost'; readonly url: string; readonly kind: 'web' };

/** 뷰어가 받는 데이터. 파일은 메인 프로세스가 읽어 준 바이트 또는 앱 전용 보호 스킴 URL로 받는다. */
export type PreviewPayload =
  | { readonly type: 'bytes'; readonly data: Uint8Array; readonly mime: string }
  | { readonly type: 'protectedUrl'; readonly url: string }
  | { readonly type: 'localhostUrl'; readonly url: string };

export interface PreviewMountOptions {
  readonly theme: 'nocturne' | 'paper';
  /** 3D 뷰어: 대용량 지연 로드 임계값(바이트). */
  readonly lazyLoadAboveBytes?: number;
}

export interface PreviewMountHandle {
  /** 뷰어가 차지한 자원을 모두 해제한다(WebGL 컨텍스트, 객체 URL 등). 여러 번 불러도 안전해야 한다. */
  dispose(): void;
  /** 같은 원천이 바뀌었을 때(파일 재저장) 다시 그린다. */
  reload?(payload: PreviewPayload): void;
}

/**
 * 뷰어 플러그인. THost는 렌더러의 DOM 요소 타입(HTMLElement)이다.
 * 계약은 DOM 타입에 의존하지 않도록 제네릭으로 둔다.
 */
export interface PreviewViewer<THost = unknown> {
  readonly id: string;
  readonly kind: PreviewKind;
  readonly displayName: string;
  /** 높을수록 먼저 선택한다(같은 종류에 뷰어가 여럿일 때). */
  readonly priority: number;
  matches(source: PreviewSource): boolean;
  mount(host: THost, payload: PreviewPayload, options: PreviewMountOptions): PreviewMountHandle;
}

export interface PreviewRegistry<THost = unknown> {
  register(viewer: PreviewViewer<THost>): void;
  /** 일치하는 뷰어 중 priority가 가장 높은 것. 없으면 null(→ "외부에서 열기"만 표시). */
  resolve(source: PreviewSource): PreviewViewer<THost> | null;
  list(): readonly PreviewViewer<THost>[];
}

/** 확장자로 종류를 판별한다. 모르는 확장자는 null. */
export function previewKindFromPath(filePath: string): PreviewKind | null {
  const lower = filePath.toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = lower.slice(dot);
  for (const kind of PREVIEW_KINDS) {
    if (PREVIEW_EXTENSIONS[kind].includes(ext)) return kind;
  }
  return null;
}

/** WEB 프리뷰 허용 URL: http(s)://localhost | 127.0.0.1 | [::1] 만. */
export function isAllowedLocalhostUrl(url: string): boolean {
  const match = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/|$)/i.exec(url);
  return match !== null;
}
