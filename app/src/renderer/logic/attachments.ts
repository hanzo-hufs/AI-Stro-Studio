import type { AttachmentInspection, UserInputPart } from '../../../contracts/protocol-engine';
import { sanitizeDisplayText } from './readable';

type Kind = AttachmentInspection['kind'];
interface AttachmentDetails {
  readonly kind: Kind;
  readonly name: string;
  readonly ext?: string;
  readonly sizeBytes?: number;
}

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'svg', 'bmp', 'avif', 'heic']);
const DOCUMENT = new Set(['pdf', 'doc', 'docx', 'odt', 'txt', 'rtf', 'xls', 'xlsx', 'ppt', 'pptx', 'csv']);
const CODE = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'py', 'json', 'md', 'yaml', 'yml', 'html', 'css', 'rs', 'java', 'go', 'sh', 'ps1', 'sql', 'xml']);
const ARCHIVE = new Set(['zip', '7z', 'tar', 'gz', 'bz2', 'xz', 'rar']);

export function attachmentName(name: string, kind: Kind): string {
  const basename = name.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)?.replace(/^[a-z]:/i, '') ?? '';
  return sanitizeDisplayText(basename, 160).replace(/\s+/g, ' ').trim() || (kind === 'folder' ? '폴더' : '파일');
}

export function formatAttachmentSize(bytes?: number): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 ** 2 ? 'KB' : bytes < 1024 ** 3 ? 'MB' : 'GB';
  const power = unit === 'KB' ? 1 : unit === 'MB' ? 2 : 3;
  return `${Number((bytes / 1024 ** power).toFixed(1))} ${unit}`;
}

export function describeAttachment(item: AttachmentDetails) {
  const name = attachmentName(item.name, item.kind);
  const ext = (item.ext ?? /\.([^.]+)$/.exec(name)?.[1] ?? '').replace(/^\./, '').toLowerCase();
  const [icon, label] = item.kind === 'folder' ? ['📁', '폴더']
    : item.kind === 'image' || IMAGE.has(ext) ? ['🖼', '이미지']
      : DOCUMENT.has(ext) ? ['📄', '문서']
        : CODE.has(ext) ? ['💻', '코드']
          : ARCHIVE.has(ext) ? ['📦', '압축 파일'] : ['📎', '파일'];
  return { icon, label, name, size: item.kind === 'folder' ? null : formatAttachmentSize(item.sizeBytes) };
}

export function partitionInspectedAttachments(items: readonly AttachmentInspection[]) {
  const accepted: AttachmentInspection[] = [];
  const warnings: AttachmentInspection[] = [];
  const errors: string[] = [];
  for (const item of items) {
    if (item.rejected) errors.push(inspectedMessage(item, item.rejected));
    else if (item.secretWarning) warnings.push(item);
    else accepted.push(item);
  }
  return { accepted, warnings, errors: [...new Set(errors)] };
}

export function inspectedMessage(item: AttachmentInspection, message: string): string {
  return item.path ? message.replaceAll(item.path, attachmentName(item.name, item.kind)) : message;
}

export function attachmentPart(item: { readonly kind?: Kind; readonly path: string }): UserInputPart {
  return { type: item.kind ?? 'image', path: item.path };
}

export function chatRejectionMessage(result: { readonly message?: string }, fallback: string): string {
  return result.message?.trim() || fallback;
}
