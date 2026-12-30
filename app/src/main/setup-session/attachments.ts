import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { SetupAttachmentSummary } from './types';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_LENGTH = 12_000;
const SECRET_NAME = /^(?:\.env|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)(?:\.|$))|(?:secret|credential)|\.(?:pem|key|pfx|p12)$/i;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?: *\.|$)/i;
const TEXT_EXTENSION = /\.(?:md|txt|json|csv|tsv|ya?ml|xml|html?|[cm]?jsx?|tsx?|py|java|kts?|go|rs|s?css|sql|sh|ps1|rb|php|cs|cpp|h|c|toml|ini|log)$/i;
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|tiff?|heic|avif)$/i;

export interface SetupAttachmentInput {
  readonly name: string;
  readonly sourcePath?: string;
  readonly bytesBase64?: string;
  readonly mimeType?: string;
}

function validateName(name: string): void {
  // Windows trims terminal dots/spaces and recognizes device names even with an extension.
  if (!name || name.length > 240 || /[<>:"/\\|?*\u0000-\u001f]|[ .]$|\.\./u.test(name)
    || SECRET_NAME.test(name) || RESERVED_NAME.test(name)) {
    throw new Error('첨부할 수 없는 파일 이름입니다.');
  }
}

async function checkDirectory(dir: string, create = false): Promise<void> {
  if (create) {
    await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  const stat = await lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('첨부 경로에 링크 또는 디렉터리가 아닌 항목이 있습니다.');
}

async function checkDirectoryChain(dir: string): Promise<void> {
  const parent = path.dirname(dir);
  if (parent !== dir) await checkDirectoryChain(parent);
  await checkDirectory(dir);
}

async function readAttachment(file: SetupAttachmentInput, limit: number): Promise<Buffer> {
  if ((file.sourcePath === undefined) === (file.bytesBase64 === undefined)) {
    throw new Error('첨부 파일의 위치 또는 본문을 하나만 제공해 주세요.');
  }
  if (file.bytesBase64 !== undefined) {
    const encoded = file.bytesBase64;
    if (encoded.length > Math.ceil(limit / 3) * 4 || encoded.length % 4 !== 0
      || /[^A-Za-z0-9+/=]|=[^=]|={3}/.test(encoded)) {
      throw new Error('첨부 파일의 크기 또는 Base64 형식이 올바르지 않습니다.');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > limit || bytes.toString('base64') !== encoded) throw new Error('첨부 본문을 읽을 수 없습니다.');
    return bytes;
  }
  const sourcePath = file.sourcePath!;
  if (sourcePath.split(/[\\/]/).includes('..')) throw new Error('상위 경로를 사용하는 첨부는 허용되지 않습니다.');
  const source = path.resolve(sourcePath);
  validateName(path.basename(source));
  await checkDirectoryChain(path.dirname(source));
  const stat = await lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('일반 파일만 첨부할 수 있습니다.');
  if (stat.size > limit) throw new Error('첨부 파일 크기 제한을 초과했습니다.');
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > limit) {
      throw new Error('첨부 파일이 읽기 전에 변경되었습니다.');
    }
    const bytes = Buffer.alloc(opened.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== opened.size) throw new Error('첨부 파일이 읽는 중 변경되었습니다.');
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function extractAttachment(bytes: Buffer, name: string, mimeType?: string): Promise<Pick<SetupAttachmentSummary, 'kind' | 'extractedText'>> {
  const extension = path.extname(name).toLowerCase();
  const metadata = { extractedText: '[첨부 파일: ' + name + ' (' + bytes.length + '바이트)]' };
  if (TEXT_EXTENSION.test(name)) {
    const text = bytes.subarray(0, MAX_TEXT_LENGTH * 4).toString('utf8');
    return { kind: 'text', extractedText: text.replace(/^\uFEFF/, '').slice(0, MAX_TEXT_LENGTH) };
  }
  if (extension === '.docx') {
    const { parseDocxBuffer } = await import('../preview/office-parsers.js');
    const parsed = parseDocxBuffer(bytes);
    const text = parsed.ok ? parsed.blocks.map((block) =>
      block.kind === 'table' ? block.rows.map((row) => row.join('\t')).join('\n') : block.text).join('\n') : '';
    return { kind: 'document', extractedText: text.slice(0, MAX_TEXT_LENGTH) || metadata.extractedText };
  }
  if (extension === '.xlsx') {
    const { parseXlsxBuffer } = await import('../preview/office-parsers.js');
    const parsed = parseXlsxBuffer(bytes);
    let text = '';
    if (parsed.ok) {
      for (const sheet of parsed.sheets) {
        for (const row of sheet.rows) {
          if (text.length >= MAX_TEXT_LENGTH) break;
          text += row.join('\t').slice(0, MAX_TEXT_LENGTH - text.length) + '\n';
        }
      }
    }
    return { kind: 'document', extractedText: text.slice(0, MAX_TEXT_LENGTH) || metadata.extractedText };
  }
  if (extension === '.pdf') return { kind: 'document', ...metadata };
  if (IMAGE_EXTENSION.test(name) || mimeType?.startsWith('image/')) return { kind: 'image', ...metadata };
  return { kind: 'binary', ...metadata };
}

export async function ingestSetupAttachments(input: {
  readonly projectDir: string;
  readonly files: readonly SetupAttachmentInput[];
}): Promise<readonly SetupAttachmentSummary[]> {
  if (input.files.length > 10) throw new Error('파일은 최대 10개까지 첨부할 수 있습니다.');
  if (input.files.length === 0) return [];
  if (!input.projectDir || input.projectDir.split(/[\\/]/).includes('..')) throw new Error('프로젝트 경로가 올바르지 않습니다.');
  const pending = [];
  let remaining = MAX_TOTAL_BYTES;
  for (const file of input.files) {
    validateName(file.name);
    const bytes = await readAttachment(file, Math.min(remaining, MAX_FILE_BYTES));
    remaining -= bytes.length;
    pending.push({ name: file.name, bytes, summary: await extractAttachment(bytes, file.name, file.mimeType) });
  }

  const project = path.resolve(input.projectDir);
  await checkDirectoryChain(project);
  const docs = path.join(project, 'docs');
  await checkDirectory(docs, true);
  const references = path.join(docs, 'references');
  await checkDirectory(references, true);
  const written: string[] = [];
  const summaries: SetupAttachmentSummary[] = [];
  try {
    for (const file of pending) {
      const { name: stem, ext } = path.parse(file.name);
      for (let index = 1; ; index += 1) {
        const name = index === 1 ? file.name : stem + '-' + index + ext;
        await checkDirectoryChain(references);
        const target = path.join(references, name);
        const handle = await open(target, 'wx').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'EEXIST') return null;
          throw error;
        });
        if (!handle) continue;
        written.push(target);
        try {
          await handle.writeFile(file.bytes);
        } finally {
          await handle.close();
        }
        summaries.push({ relativePath: 'docs/references/' + name, size: file.bytes.length, ...file.summary });
        break;
      }
    }
  } catch (error) {
    await checkDirectoryChain(references);
    await Promise.allSettled(written.map((target) => unlink(target)));
    throw error;
  }
  return summaries;
}
