import { resolvePreviewPath } from './safe-path';

/**
 * C-02 preview:open-external 판정. 실제 실행(shell.openExternal / shell.openPath)은 호출부가 판정 결과로만 한다.
 * - URL: http://localhost:<포트> 또는 http://127.0.0.1:<포트>만(사용자 정보·포트 0·다른 스킴 거부).
 * - 파일: 허용 루트 안의 검증된 프리뷰 종류 파일만. .exe/.bat/.cmd/.ps1 등 실행 파일과 file:// URL은 열지 않는다.
 */
export type ExternalOpenDecision =
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'file'; readonly path: string }
  | { readonly type: 'deny'; readonly reason: string };

const EXTERNAL_HOSTS = new Set(['localhost', '127.0.0.1']);
/** 드라이브 문자(C:)가 아닌 URL 스킴. */
const URL_SCHEME = /^[a-z][a-z0-9+.-]+:/i;

export function externalLocalhostUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !EXTERNAL_HOSTS.has(url.hostname)) return null;
  if (url.username !== '' || url.password !== '' || url.port === '0') return null;
  return url.href;
}

/**
 * allowedOrigins를 주면 그 origin(예: 허브가 감지한 dev 서버)의 URL만 연다(보안 리뷰 M1:
 * 렌더러가 임의 localhost 포트의 로컬 서비스를 기본 브라우저로 호출하지 못하게).
 */
export async function decideExternalOpen(
  roots: readonly string[],
  requested: unknown,
  allowedOrigins?: ReadonlySet<string>,
): Promise<ExternalOpenDecision> {
  if (typeof requested !== 'string') return { type: 'deny', reason: 'invalid' };
  if (URL_SCHEME.test(requested)) {
    const url = externalLocalhostUrl(requested);
    if (url === null) return { type: 'deny', reason: 'url-not-allowed' };
    if (allowedOrigins !== undefined && !allowedOrigins.has(new URL(url).origin)) return { type: 'deny', reason: 'url-not-allowed' };
    return { type: 'url', url };
  }
  const target = await resolvePreviewPath(roots, requested);
  if (!target.ok) return { type: 'deny', reason: target.reason };
  // 새 미디어와 텍스트·코드·웹(.html/.htm) 형식은 앱의 격리 프리뷰에서 연다(.ps1 등 스크립트 외부 실행과 워크스페이스 HTML의 브라우저 전체 네트워크 실행 차단 — SEC-DS08).
  if (target.kind === 'video' || target.kind === 'audio' || target.kind === 'text' || target.kind === 'code' || target.kind === 'web') {
    return { type: 'deny', reason: 'unsupported' };
  }
  return { type: 'file', path: target.resolved };
}
