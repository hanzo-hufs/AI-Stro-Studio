import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { PreviewKind } from '../../../contracts/preview-viewer';

/** 자산 URL에는 UUID와 HTML 부모 기준 상대 경로만 노출한다. */
export const ASSET_SCHEME = 'aistro-asset';
export const ASSET_HOST = 'asset';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DEFAULT_MAX_ASSETS = 64;

export interface AssetEntry {
  readonly id: string;
  readonly path: string;
  readonly kind: PreviewKind;
  readonly validateWorkspaceEntry?: () => Promise<boolean>;
}

export function isHtmlEntry(entry: Pick<AssetEntry, 'path' | 'kind'>): boolean {
  return entry.kind === 'web' && /\.html?$/i.test(entry.path);
}

export function assetUrl(id: string): string {
  return `${ASSET_SCHEME}://${ASSET_HOST}/${id}`;
}

/** URL 생성자의 경로 정규화 전에 원래 상대 경로를 보존한다. */
export function parseAssetRequest(value: string): { id: string; relativePath?: string } | null {
  const match = /^aistro-asset:\/\/asset\/([^/?#]+)(?:\/([^?#]*))?$/.exec(value);
  const id = match?.[1];
  if (!id || !UUID_V4.test(id)) return null;
  return { id, relativePath: match[2] };
}

export function parseAssetUrl(value: string): string | null {
  return parseAssetRequest(value)?.id ?? null;
}

export function isEntryUrl(entry: AssetEntry, relativePath: string | undefined): boolean {
  return relativePath === undefined || (isHtmlEntry(entry) && relativePath === encodeURIComponent(path.basename(entry.path)));
}

export interface AssetRegistry {
  register(filePath: string, kind: PreviewKind, validateWorkspaceEntry?: AssetEntry['validateWorkspaceEntry']): { readonly id: string; readonly url: string };
  resolve(url: string): AssetEntry | null;
  has(id: string): boolean;
  revoke(id: string): void;
  clear(): void;
  size(): number;
}

export function createAssetRegistry(options: { readonly max?: number; readonly newId?: () => string } = {}): AssetRegistry {
  const max = options.max ?? DEFAULT_MAX_ASSETS;
  const newId = options.newId ?? randomUUID;
  const entries = new Map<string, AssetEntry>();
  return {
    register(filePath, kind, validateWorkspaceEntry) {
      const id = newId();
      if (!UUID_V4.test(id)) throw new Error('자산 ID 형식이 올바르지 않습니다.');
      const entry: AssetEntry = { id, path: filePath, kind, ...(validateWorkspaceEntry ? { validateWorkspaceEntry } : {}) };
      entries.set(id, entry);
      // 오래된 것부터 밀어낸다(Map은 삽입 순서 유지).
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      const url = assetUrl(id);
      return { id, url: isHtmlEntry(entry) ? `${url}/${encodeURIComponent(path.basename(filePath))}` : url };
    },
    resolve(url) {
      const request = parseAssetRequest(url);
      if (request === null) return null;
      const entry = entries.get(request.id);
      return entry && (isEntryUrl(entry, request.relativePath) || isHtmlEntry(entry)) ? entry : null;
    },
    has: (id) => entries.has(id),
    revoke: (id) => {
      entries.delete(id);
    },
    clear: () => entries.clear(),
    size: () => entries.size,
  };
}
