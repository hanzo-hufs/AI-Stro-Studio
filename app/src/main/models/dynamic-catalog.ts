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
import { cleanModelDisplayName, parseProviderModels, type ProviderModel, type ProviderModelProbes } from './provider-probes';

export { formatModelDisplayName } from './provider-probes';

export const MODEL_CATALOG_FILE_NAME = 'model-catalog-cache.json';
export const MODEL_CATALOG_SCHEMA_VERSION = 1 as const;
export const DEFAULT_AGY_MODELS_TIMEOUT_MS = 4_000;

export type DynamicModelTier = 'light' | 'standard' | 'high' | 'flagship';

export interface ClassifiedDynamicModel {
  readonly id: string;
  readonly tier: DynamicModelTier;
  readonly highCost: boolean;
  readonly displayName?: string;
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
  readonly providerProbes?: ProviderModelProbes;
}

export interface DynamicModelCatalog {
  refreshAllProviders(timeoutMs?: number): Promise<DynamicModelCatalogSnapshot>;
  refreshAgyModels(timeoutMs?: number): Promise<DynamicModelCatalogSnapshot>;
  refreshProviderModels(cli: CliId, timeoutMs?: number): Promise<DynamicModelCatalogSnapshot>;
  ingestProviderModels(cli: CliId, models: readonly ProviderModel[],
    options?: { readonly replace?: boolean }): Promise<DynamicModelCatalogSnapshot>;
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
  readonly providers: Partial<Record<CliId, readonly ProviderModel[]>>;
}

function isCliId(value: string): value is CliId {
  return (CLI_IDS as readonly string[]).includes(value);
}

function looksLikeModelId(token: string): boolean {
  if (!CACHE_ID.test(token)) return false;
  // TASK-612: 'Gemini'·'Claude' 같은 단독 섹션 제목은 모델 ID가 아니다.
  return /[-/:.\d]/.test(token);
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
  else if (parts.some((part) => HIGH_PARTS.has(part)) || /^gpt-5(?![-.]?mini)/i.test(id) || /^grok-\d/.test(text)) {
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

const AGY_GEMINI_ONLY_RE = /^gemini[-_./]/i;
const AGY_ORCHESTRATOR_RE = /(?:^|[-_./:])orchestrator(?:[-_./:]|$)/i;

export function isProviderModelAllowed(cli: CliId, id: string): boolean {
  if (!CACHE_ID.test(id)) return false;
  if (cli === 'grok') return /^grok(?:[-_./]|$)/i.test(id);
  if (cli === 'agy') return looksLikeModelId(id) && AGY_GEMINI_ONLY_RE.test(id) && !AGY_ORCHESTRATOR_RE.test(id);
  return true;
}

function parseCache(value: unknown): CacheDocument | null {
  if (!isRecord(value) || value.version !== MODEL_CATALOG_SCHEMA_VERSION) return null;
  const updatedAt = value.updatedAt === null || typeof value.updatedAt === 'string' ? value.updatedAt : null;
  const raw = isRecord(value.providers) ? value.providers : null;
  if (raw === null) return null;
  const providers: Partial<Record<CliId, readonly ProviderModel[]>> = {};
  for (const [cli, models] of Object.entries(raw)) {
    if (!isCliId(cli) || !Array.isArray(models)) continue;
    providers[cli] = mergeModels([], parseProviderModels(models), cli);
  }
  return { version: MODEL_CATALOG_SCHEMA_VERSION, updatedAt, providers };
}

function snapshotOf(cache: CacheDocument): DynamicModelCatalogSnapshot {
  const providers: Partial<Record<CliId, readonly ClassifiedDynamicModel[]>> = {};
  for (const cli of CLI_IDS) {
    const ids = cache.providers[cli];
    if (ids === undefined || ids.length === 0) continue;
    providers[cli] = sortModelFamilies(ids).map((model) => {
      const classified = classifyDynamicModel(cli, modelId(model));
      return typeof model === 'string' || !model.displayName ? classified : { ...classified, displayName: model.displayName };
    });
  }
  return { updatedAt: cache.updatedAt, providers };
}

function modelId(model: ProviderModel): string {
  return typeof model === 'string' ? model : model.id;
}

function mergeModels(current: readonly ProviderModel[], incoming: readonly ProviderModel[], cli?: CliId): ProviderModel[] {
  const unique = new Map<string, ProviderModel>();
  for (const model of [...incoming, ...current]) {
    const id = normalizeAgyModelId(modelId(model).trim());
    if (!CACHE_ID.test(id)) continue;
    if (cli !== undefined && !isProviderModelAllowed(cli, id)) continue;
    const key = id.toLowerCase();
    const displayName = typeof model === 'string' ? '' : cleanModelDisplayName(model.displayName);
    const existing = unique.get(key);
    if (existing === undefined || (typeof existing === 'string' && displayName)) {
      unique.set(key, displayName ? { id, displayName } : id);
    }
  }
  return [...unique.values()];
}

function modelVersion(id: string): { family: string; version: number[] } | null {
  const match = /(?:^|[-_])v?(\d+(?:[.-]\d{1,2})*)(?=[-_]|$)/i.exec(id);
  if (!match) return null;
  const family = (id.slice(0, match.index) + id.slice(match.index + match[0].length))
    .replace(/-\d{8}$/, '').replace(/^[-_]/, '').toLowerCase();
  return { family, version: match[1]!.split(/[.-]/).map(Number) };
}

function sortModelFamilies(models: readonly ProviderModel[]): ProviderModel[] {
  const groups = new Map<string, { model: ProviderModel; version: number[] }[]>();
  const families = models.map((model) => {
    const parsed = modelVersion(modelId(model));
    if (!parsed) return undefined;
    const group = groups.get(parsed.family) ?? [];
    group.push({ model, version: parsed.version });
    groups.set(parsed.family, group);
    return group;
  });
  for (const group of groups.values()) {
    group.sort((left, right) => compareVersion(right.version, left.version)).reverse();
  }
  return models.map((model, index) => families[index]?.pop()?.model ?? model);
}

function compareVersion(left: readonly number[], right: readonly number[]): number {
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function resolveActiveCliModel({ cli, requestedModel, liveModels, pinnedByUser }: {
  readonly cli: CliId;
  readonly requestedModel?: string | null;
  readonly liveModels: readonly ProviderModel[];
  readonly pinnedByUser?: boolean;
}): string {
  const requested = requestedModel ?? '';
  const ids = liveModels.map(modelId).filter((id) => CACHE_ID.test(id));
  if (pinnedByUser || ids.includes(requested)) return requested;
  const auto = /^(?:auto|cli-latest)?$/i.test(requested.trim());
  const target = modelVersion(requested);
  if (!auto && !target) return requested;
  const requestedTier = classifyDynamicModel(cli, requested);
  let selected = requested;
  let latest = auto ? [] : target!.version;
  for (const id of ids) {
    const classified = classifyDynamicModel(cli, id);
    if ((classified.highCost || classified.tier === 'flagship') &&
      (auto || !requestedTier.highCost || requestedTier.tier !== 'flagship')) continue;
    const candidate = modelVersion(id);
    if (!auto && (classified.tier !== requestedTier.tier || candidate?.family !== target!.family)) continue;
    const version = candidate?.version ?? [];
    const comparison = compareVersion(version, latest);
    if (comparison > 0 || (auto && selected === requested)) {
      selected = id;
      latest = version;
    }
  }
  return selected;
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

  const providerRefreshes = new Map<CliId, Promise<DynamicModelCatalogSnapshot>>();
  let allRefresh: Promise<DynamicModelCatalogSnapshot> | undefined;

  async function readAgyModels(timeoutMs: number): Promise<readonly ProviderModel[]> {
    const result = await execAgy(timeoutMs);
    if (!result.ok) return [];
    try { return parseProviderModels(JSON.parse(result.stdout)); }
    catch { return parseAgyModelsOutput(result.stdout); }
  }

  const catalog: DynamicModelCatalog = {
    refreshAllProviders(timeoutMs = 6_000) {
      if (allRefresh) return allRefresh;
      const timeout = Math.min(6_000, Math.max(1, timeoutMs));
      const results = CLI_IDS.map(async (cli) => {
        const probe = deps.providerProbes?.[cli] ?? (cli === 'agy' ? readAgyModels : undefined);
        if (!probe) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const deadline = new Promise<readonly ProviderModel[]>((resolve) => {
            timer = setTimeout(() => resolve([]), timeout);
          });
          const models = await Promise.race([deadline, Promise.resolve().then(() => probe(timeout))]);
          return { cli, models };
        } finally {
          clearTimeout(timer);
        }
      });
      allRefresh = Promise.allSettled(results).then((settled) => serialized(async () => {
        await loadUnlocked();
        const providers = { ...cache.providers };
        let changed = false;
        for (const result of settled) {
          if (result.status !== 'fulfilled' || !result.value || result.value.models.length === 0) continue;
          const { cli, models } = result.value;
          const current = providers[cli] ?? [];
          const merged = mergeModels(current, models, cli);
          if (JSON.stringify(current) === JSON.stringify(merged)) continue;
          providers[cli] = merged;
          changed = true;
        }
        if (changed) {
          cache = { ...cache, providers, updatedAt: now().toISOString() };
          try { await persistUnlocked(); } catch { /* Keep the in-memory result. */ }
        }
        return snapshotOf(cache);
      })).finally(() => { allRefresh = undefined; });
      return allRefresh;
    },
    refreshProviderModels(cli, timeoutMs = DEFAULT_AGY_MODELS_TIMEOUT_MS) {
      const probe = deps.providerProbes?.[cli];
      if (!probe) return cli === 'agy' ? catalog.refreshAgyModels(timeoutMs) : Promise.resolve(snapshotOf(cache));
      const existing = providerRefreshes.get(cli);
      if (existing) return existing;
      const refresh = (async () => {
        try {
          const models = await probe(timeoutMs);
          if (mergeModels([], models, cli).length > 0) return await catalog.ingestProviderModels(cli, models, { replace: true });
          return snapshotOf(cache);
        } catch {
          return snapshotOf(cache);
        }
      })().finally(() => providerRefreshes.delete(cli));
      providerRefreshes.set(cli, refresh);
      return refresh;
    },
    refreshAgyModels(timeoutMs = DEFAULT_AGY_MODELS_TIMEOUT_MS) {
      if (inFlightRefresh) return inFlightRefresh;
      if (now().getTime() < nextRefreshAt) return Promise.resolve(snapshotOf(cache));
      inFlightRefresh = serialized(async () => {
        await loadUnlocked();
        try {
          const ids = await readAgyModels(timeoutMs);
          if (ids.length === 0) return snapshotOf(cache);
          cache = {
            version: MODEL_CATALOG_SCHEMA_VERSION,
            updatedAt: now().toISOString(),
            providers: { ...cache.providers, agy: mergeModels([], ids, 'agy') },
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
    async ingestProviderModels(cli, modelIds, { replace = false } = {}) {
      return serialized(async () => {
        await loadUnlocked();
        const merged = mergeModels(replace ? [] : (cache.providers[cli] ?? []), modelIds, cli);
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
  return catalog;
}
