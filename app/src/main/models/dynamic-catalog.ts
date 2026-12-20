/**
 * TASK-357 REQ-3 (DEC-505): 동적 모델 카탈로그.
 * `agy models` 파서, 패턴 등급/G-19 고비용 분류, userData 원자 캐시, 실패 시 폴백.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { CLI_IDS, type CliId } from '../../../contracts/cli-adapter';
import { writeFileAtomically } from '../projects/atomic-file';

export const MODEL_CATALOG_FILE_NAME = 'model-catalog-cache.json';
export const MODEL_CATALOG_SCHEMA_VERSION = 1 as const;
export const DEFAULT_AGY_MODELS_TIMEOUT_MS = 4_000;

export type DynamicModelTier = 'light' | 'standard' | 'high' | 'flagship';

export interface ClassifiedDynamicModel {
  readonly id: string;
  readonly tier: DynamicModelTier;
  readonly highCost: boolean;
}

export interface DynamicModelCatalogSnapshot {
  readonly updatedAt: string | null;
  readonly providers: Readonly<Partial<Record<CliId, readonly ClassifiedDynamicModel[]>>>;
}

export interface AgyModelsExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly error?: string;
}

export interface DynamicModelCatalogDeps {
  readonly userDataDir: string;
  readonly execAgyModels?: (timeoutMs: number) => Promise<AgyModelsExecResult>;
  readonly now?: () => Date;
  readonly refreshCooldownMs?: number;
}

export interface DynamicModelCatalog {
  refreshAgyModels(timeoutMs?: number): Promise<DynamicModelCatalogSnapshot>;
  ingestProviderModels(cli: CliId, modelIds: readonly string[]): Promise<DynamicModelCatalogSnapshot>;
  getSnapshot(): DynamicModelCatalogSnapshot;
}

const MODEL_TOKEN = /[A-Za-z][A-Za-z0-9._:/[\]-]{1,99}/g;
const CACHE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
const HIGH_COST_SEGMENT = /(?:^|[-_./:])(?:opus|astra|orchestrator|xhigh|max|ultra|pro-max)(?:[-_./:]|$)/i;
const LIGHT_PARTS = new Set(['haiku', 'mini', 'flash', 'hydrogen', 'luna', 'nano', 'lite', 'tiny']);
const FLAGSHIP_PARTS = new Set(['opus', 'astra', 'orchestrator', 'neon', 'sol', 'fable']);
const HIGH_PARTS = new Set(['carbon', 'ultra']);

function modelParts(id: string): readonly string[] {
  return id.toLowerCase().split(/[-_./:]+/).filter((part) => part.length > 0);
}

interface CacheDocument {
  readonly version: typeof MODEL_CATALOG_SCHEMA_VERSION;
  readonly updatedAt: string | null;
  readonly providers: Partial<Record<CliId, readonly string[]>>;
}

function isCliId(value: string): value is CliId {
  return (CLI_IDS as readonly string[]).includes(value);
}

function looksLikeModelId(token: string): boolean {
  if (!CACHE_ID.test(token)) return false;
  if (token.includes('-') || token.includes('/') || token.includes(':') || token.includes('.')) return true;
  return /^(gemini|claude|gpt|grok|codex|deepseek)/i.test(token);
}

export function normalizeAgyModelId(id: string): string {
  return id.replace(/^gemini-4-helium/i, 'gemini-helium');
}

export function parseAgyModelsOutput(stdout: string): readonly string[] {
  if (typeof stdout !== 'string' || stdout.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of stdout.matchAll(MODEL_TOKEN)) {
    const token = match[0];
    if (token === undefined || !looksLikeModelId(token)) continue;
    const normalized = normalizeAgyModelId(token);
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

export function classifyDynamicModel(cli: CliId, modelId: string): ClassifiedDynamicModel {
  const id = normalizeAgyModelId(modelId.trim());
  const text = id.toLowerCase();
  const parts = modelParts(id);
  let tier: DynamicModelTier = 'standard';
  if (parts.some((part) => LIGHT_PARTS.has(part))) tier = 'light';
  else if (parts.some((part) => FLAGSHIP_PARTS.has(part))) tier = 'flagship';
  else if (parts.some((part) => HIGH_PARTS.has(part)) || /^gpt-5(?![-.]?mini)/i.test(id) || text.startsWith('grok-4')) {
    tier = 'high';
  }
  const highCost = HIGH_COST_SEGMENT.test(text) || parts.some((part) => FLAGSHIP_PARTS.has(part))
    || (cli === 'claude' && parts.includes('fable'))
    || (cli === 'copilot' && parts.some((part) => part === 'opus' || part === 'fable' || part === 'astra'));
  return { id, tier, highCost };
}

function emptyCache(): CacheDocument {
  return { version: MODEL_CATALOG_SCHEMA_VERSION, updatedAt: null, providers: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCache(value: unknown): CacheDocument | null {
  if (!isRecord(value) || value.version !== MODEL_CATALOG_SCHEMA_VERSION) return null;
  const updatedAt = value.updatedAt === null || typeof value.updatedAt === 'string' ? value.updatedAt : null;
  const raw = isRecord(value.providers) ? value.providers : null;
  if (raw === null) return null;
  const providers: Partial<Record<CliId, readonly string[]>> = {};
  for (const [cli, ids] of Object.entries(raw)) {
    if (!isCliId(cli) || !Array.isArray(ids)) continue;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of ids) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeAgyModelId(item.trim());
      if (!CACHE_ID.test(normalized)) continue;
      const key = `${cli}\0${normalized.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(normalized);
    }
    providers[cli] = unique;
  }
  return { version: MODEL_CATALOG_SCHEMA_VERSION, updatedAt, providers };
}

function snapshotOf(cache: CacheDocument): DynamicModelCatalogSnapshot {
  const providers: Partial<Record<CliId, readonly ClassifiedDynamicModel[]>> = {};
  for (const cli of CLI_IDS) {
    const ids = cache.providers[cli];
    if (ids === undefined || ids.length === 0) continue;
    providers[cli] = ids.map((id) => classifyDynamicModel(cli, id));
  }
  return { updatedAt: cache.updatedAt, providers };
}

function mergeIds(current: readonly string[] | undefined, incoming: readonly string[]): string[] {
  const seen = new Set((current ?? []).map((id) => id.toLowerCase()));
  const out = [...(current ?? [])];
  for (const raw of incoming) {
    const id = normalizeAgyModelId(raw.trim());
    if (!CACHE_ID.test(id)) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(id);
  }
  return out;
}

function defaultExecAgyModels(timeoutMs: number): Promise<AgyModelsExecResult> {
  return new Promise((resolve) => {
    try {
      execFile('agy', ['models'], {
        timeout: timeoutMs,
        windowsHide: true,
        encoding: 'utf8',
        shell: false,
        maxBuffer: 1024 * 1024,
      }, (error, stdout) => {
        if (error) {
          resolve({ ok: false, stdout: String(stdout ?? ''), error: error.message });
          return;
        }
        resolve({ ok: true, stdout: String(stdout ?? '') });
      });
    } catch (error) {
      resolve({ ok: false, stdout: '', error: error instanceof Error ? error.message : String(error) });
    }
  });
}

export function createDynamicModelCatalog(deps: DynamicModelCatalogDeps): DynamicModelCatalog {
  const filePath = path.join(deps.userDataDir, MODEL_CATALOG_FILE_NAME);
  const execAgy = deps.execAgyModels ?? defaultExecAgyModels;
  const now = deps.now ?? (() => new Date());
  let cache = emptyCache();
  try {
    cache = parseCache(JSON.parse(readFileSync(filePath, 'utf8')) as unknown) ?? emptyCache();
  } catch {
    cache = emptyCache();
  }
  const cooldownMs = deps.refreshCooldownMs ?? 15_000;
  let inFlightRefresh: Promise<DynamicModelCatalogSnapshot> | undefined;
  let nextRefreshAt = -Infinity;
  let queue: Promise<unknown> = Promise.resolve();

  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.catch(() => undefined).then(run);
    queue = next;
    return next;
  }

  const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

  async function loadUnlocked(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        cache = emptyCache();
        return;
      }
      if (typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code)) return;
      cache = emptyCache();
      return;
    }
    try {
      const parsed = parseCache(JSON.parse(raw) as unknown);
      cache = parsed ?? emptyCache();
    } catch {
      cache = emptyCache();
    }
  }

  async function persistUnlocked(): Promise<void> {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFileAtomically(filePath, `${JSON.stringify(cache, null, 2)}\n`);
  }

  void serialized(loadUnlocked);

  return {
    refreshAgyModels(timeoutMs = DEFAULT_AGY_MODELS_TIMEOUT_MS) {
      if (inFlightRefresh) return inFlightRefresh;
      if (now().getTime() < nextRefreshAt) return Promise.resolve(snapshotOf(cache));
      inFlightRefresh = serialized(async () => {
        await loadUnlocked();
        try {
          const result = await execAgy(timeoutMs);
          if (!result.ok) return snapshotOf(cache);
          const ids = parseAgyModelsOutput(result.stdout);
          if (ids.length === 0) return snapshotOf(cache);
          cache = {
            version: MODEL_CATALOG_SCHEMA_VERSION,
            updatedAt: now().toISOString(),
            providers: { ...cache.providers, agy: mergeIds(cache.providers.agy, ids) },
          };
          try { await persistUnlocked(); } catch { /* 캐시 저장 실패는 스냅샷만 유지 */ }
          return snapshotOf(cache);
        } catch {
          return snapshotOf(cache);
        }
      }).finally(() => {
        nextRefreshAt = now().getTime() + cooldownMs;
        inFlightRefresh = undefined;
      });
      return inFlightRefresh;
    },
    async ingestProviderModels(cli, modelIds) {
      return serialized(async () => {
        await loadUnlocked();
        const merged = mergeIds(cache.providers[cli], modelIds);
        cache = {
          version: MODEL_CATALOG_SCHEMA_VERSION,
          updatedAt: now().toISOString(),
          providers: { ...cache.providers, [cli]: merged },
        };
        try { await persistUnlocked(); } catch { /* 캐시 저장 실패는 스냅샷만 유지 */ }
        return snapshotOf(cache);
      });
    },
    getSnapshot() {
      return snapshotOf(cache);
    },
  };
}
