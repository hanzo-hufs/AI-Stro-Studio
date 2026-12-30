/**
 * TASK-749 REQ-1: TinyASR 오프라인 자산을 SHA-256으로 고정해
 * 모바일·태블릿 public/tinyasr/에 적재한다. Node 내장 모듈만 사용한다.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TINYASR_ASSETS = Object.freeze([
  Object.freeze({
    name: 'tinyasr.wasm',
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm',
    size: 885977,
    sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
  }),
  Object.freeze({
    name: 'silero_vad.onnx.gz',
    url: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz',
    size: 1936861,
    sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  }),
  Object.freeze({
    name: 'ko.tzf.gz',
    url: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/ko.tzf.gz',
    size: 37771646,
    sha256: '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0',
  }),
]);

const TARGETS = Object.freeze([
  path.join(APP_ROOT, 'mobile', 'public', 'tinyasr'),
  path.join(APP_ROOT, 'tablet', 'public', 'tinyasr'),
]);

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertAsset(asset, bytes) {
  if (bytes.length !== asset.size || digest(bytes) !== asset.sha256) {
    throw new Error(`${asset.name} SHA-256 or size mismatch`);
  }
}

async function readValid(file, asset) {
  try {
    const bytes = await readFile(file);
    assertAsset(asset, bytes);
    return true;
  } catch {
    return false;
  }
}

async function download(asset, dest) {
  const partial = `${dest}.partial`;
  await rm(partial, { force: true });
  try {
    const response = await fetch(asset.url, {
      redirect: 'follow',
      headers: {
        'Accept-Encoding': 'identity',
        'User-Agent': 'AI-Stro-tinyasr-fetch',
      },
    });
    if (!response.ok) throw new Error(`${asset.name} HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assertAsset(asset, bytes);
    await writeFile(partial, bytes);
    await rm(dest, { force: true });
    await rename(partial, dest);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

export async function fetchTinyAsrAssets() {
  const [primary, secondary] = TARGETS;
  await mkdir(primary, { recursive: true });
  await mkdir(secondary, { recursive: true });
  let downloaded = 0;
  for (const asset of TINYASR_ASSETS) {
    const first = path.join(primary, asset.name);
    const second = path.join(secondary, asset.name);
    if (!(await readValid(first, asset))) {
      await download(asset, first);
      downloaded += 1;
    }
    if (!(await readValid(second, asset))) {
      await copyFile(first, second);
      if (!(await readValid(second, asset))) throw new Error(`${asset.name} copy mismatch`);
    }
  }
  console.log(downloaded === 0 ? 'cache hit' : `fetched ${downloaded}`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  fetchTinyAsrAssets().catch((error) => {
    console.error(error instanceof Error ? error.message : 'fetch failed');
    process.exitCode = 1;
  });
}
