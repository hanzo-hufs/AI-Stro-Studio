import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { redactSecrets } from '../shutdown/mask';

/**
 * 진단용 실패 기록 로그(`userData/logs/error.log`).
 * - 대화 원문·프롬프트 본문은 저장하지 않고 시각·범위·오류 코드·요약 메시지·스택만 기록한다.
 * - 로그 쓰기 실패가 앱 동작을 중단시키지 않도록 모든 예외를 내부에서 삼킨다.
 */

export interface ErrorLogOptions {
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly now?: () => number;
}

export interface ErrorLog {
  readonly filePath: string;
  record(scope: string, error: unknown, meta?: Readonly<Record<string, string | number | boolean | null | undefined>>): Promise<void>;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_STR = 400;

function clip(value: string, max = MAX_STR): string {
  let clean = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim();
  // TASK-380 (`SEC-201`): 절단 전에 비밀값·PII를 마스킹하고, 마스킹 예외가 로그 기록을 막지 않도록 방어한다.
  try {
    clean = redactSecrets(clean);
  } catch {
    // ignore masking failure
  }
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function describeError(error: unknown): { readonly code: string | null; readonly message: string; readonly stack: string | null } {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      code: typeof code === 'string' || typeof code === 'number' ? String(code) : null,
      message: clip(error.message || error.name),
      stack: typeof error.stack === 'string' ? clip(error.stack, 1_500) : null,
    };
  }
  return { code: null, message: clip(String(error)), stack: null };
}

export function createErrorLog(options: ErrorLogOptions): ErrorLog {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const now = options.now ?? Date.now;
  let chain: Promise<void> = Promise.resolve();

  async function appendLine(line: string): Promise<void> {
    await mkdir(path.dirname(options.filePath), { recursive: true });
    const size = await stat(options.filePath).then((s) => s.size, () => 0);
    if (size >= maxBytes) {
      await rename(options.filePath, `${options.filePath}.1`).catch(() => undefined);
    }
    await appendFile(options.filePath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  function record(scope: string, error: unknown, meta?: Readonly<Record<string, string | number | boolean | null | undefined>>): Promise<void> {
    const info = describeError(error);
    const safeMeta: Record<string, string | number | boolean | null> = {};
    if (meta !== undefined) {
      for (const [key, val] of Object.entries(meta)) {
        if (val === undefined) continue;
        safeMeta[key] = typeof val === 'string' ? clip(val) : val;
      }
    }
    const entry = {
      at: new Date(now()).toISOString(),
      scope: clip(scope, 80),
      code: info.code,
      message: info.message,
      meta: safeMeta,
      stack: info.stack,
    };
    chain = chain.catch(() => undefined).then(() => appendLine(JSON.stringify(entry))).catch(() => undefined);
    return chain;
  }

  return { filePath: options.filePath, record };
}
