import { createNdjsonJsonReader, encodeNdjsonLine } from '../protocol/core/ndjson-framer';
import { createLaunchEnv, ProcessRunner, type ProcessTreeKiller, type SpawnLike } from '../protocol/core/process-runner';
import type { CliId } from '../../../contracts/cli-adapter';

export type ProviderModel = string | { readonly id: string; readonly displayName?: string };
export type ProviderModelProbe = (timeoutMs: number) => Promise<readonly ProviderModel[]>;
export type ProviderModelProbes = Readonly<Partial<Record<CliId, ProviderModelProbe>>>;

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

export function cleanModelDisplayName(name?: string | null): string {
  return name?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120).trimEnd() ?? '';
}

const MODEL_WORDS: Readonly<Record<string, string>> = {
  claude: 'Claude', gpt: 'GPT', codex: 'Codex', gemini: 'Gemini', grok: 'Grok',
  deepseek: 'DeepSeek', copilot: 'Copilot', agy: 'Agy', oai: 'OAI',
};

export function formatModelDisplayName(id: string, officialName?: string | null): string {
  const official = cleanModelDisplayName(officialName);
  if (official) return official;
  const base = cleanModelDisplayName(id).toLowerCase()
    .replace(/(\d+)-(\d{1,2})(?=-|$)/g, '$1.$2');
  return base.split(/[-_ /:]+/).filter(Boolean).map((part, index, parts) => {
    const word = MODEL_WORDS[part] ?? part.charAt(0).toUpperCase() + part.slice(1);
    return /^\d/.test(part) && parts[index - 1] === 'gpt' ? '-' + word : (index > 0 ? ' ' : '') + word;
  }).join('');
}

export function parseProviderModels(payload: unknown): readonly ProviderModel[] {
  if (payload === null || typeof payload !== 'object') return [];
  const { data, models, supported_models, availableModels } = payload as Record<string, unknown>;
  const list = Array.isArray(payload) ? payload : [data, models, supported_models, availableModels].find(Array.isArray);
  if (!Array.isArray(list)) return [];
  const result: ProviderModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string' && (item === null || typeof item !== 'object')) continue;
    const { id, modelId, model, slug, value, resolvedModel, displayName, display_name, name } = typeof item === 'string' ? { id: item } : item;
    const identifier = [modelId, id, slug, model, resolvedModel, value].find((value): value is string =>
      typeof value === 'string' && MODEL_ID.test(value));
    if (typeof identifier !== 'string' || !MODEL_ID.test(identifier) || seen.has(identifier.toLowerCase())) continue;
    seen.add(identifier.toLowerCase());
    const officialName = [displayName, display_name, name]
      .map((value) => typeof value === 'string' ? cleanModelDisplayName(value) : '').find(Boolean);
    result.push(officialName ? { id: identifier, displayName: officialName } : identifier);
  }
  return result;
}

export interface DeepSeekLiveModelsOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export async function probeDeepSeekLiveModels(options: DeepSeekLiveModelsOptions): Promise<readonly string[]> {
  return (await probeDeepSeekModelEntries(options)).map((model) => typeof model === 'string' ? model : model.id);
}

export async function probeDeepSeekModelEntries({
  apiKey, baseUrl = 'https://api.deepseek.com/v1', fetchImpl = fetch, timeoutMs = 4_000,
}: DeepSeekLiveModelsOptions): Promise<readonly ProviderModel[]> {
  if (!apiKey.trim()) return [];
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return [];
    const prefix = url.pathname.replace(/\/+$/, '').replace(/\/anthropic$/, '');
    url.pathname = prefix.endsWith('/models') ? prefix : prefix + (prefix.endsWith('/v1') ? '/models' : '/v1/models');
    const response = await fetchImpl(url.href, {
      headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    return parseProviderModels(await response.json());
  } catch {
    return [];
  }
}

export type ProviderModelListener = (models: readonly ProviderModel[]) => void;

export function publishAvailableModels(listener: ProviderModelListener | undefined, payload: unknown): void {
  if (!listener) return;
  const models = parseProviderModels(payload);
  if (models.length === 0) return;
  try { listener(models); } catch { /* Model discovery must not interrupt a session. */ }
}

interface CliModelProbeOptions {
  readonly command: string | null;
  readonly timeoutMs: number;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
}

function probeModelProcess(
  options: CliModelProbeOptions,
  args: readonly string[],
  initial: unknown,
  onMessage: (message: Record<string, unknown>, send: (message: unknown) => boolean) => readonly ProviderModel[] | undefined,
): Promise<readonly ProviderModel[]> {
  const { command, timeoutMs, cwd = process.cwd(), env = process.env, ...runnerOptions } = options;
  if (!command) return Promise.resolve([]);
  return new Promise((resolve) => {
    let finished = false;
    const finish = (models: readonly ProviderModel[] = []) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      void runner.close().catch(() => undefined);
      resolve(models);
    };
    const framer = createNdjsonJsonReader({
      onMessage(value) {
        if (finished || value === null || typeof value !== 'object' || Array.isArray(value)) return;
        const models = onMessage(value as Record<string, unknown>, send);
        if (models !== undefined) finish(models);
      },
      onError() {},
    });
    const runner = new ProcessRunner({
      ...runnerOptions, command, args, cwd,
      env: createLaunchEnv(env, [], runnerOptions.platform ?? process.platform), closeGraceMs: 100,
      onStdout: chunk => framer.push(chunk),
      onExit: () => finish(),
      onWriteError: () => finish(),
    });
    const send = (message: unknown) => runner.write(encodeNdjsonLine(message));
    const timer = setTimeout(finish, Math.min(6_000, timeoutMs));
    try {
      runner.start();
      if (!finished && !send(initial)) finish();
    } catch {
      finish();
    }
  });
}

export function probeClaudeLiveModels(options: CliModelProbeOptions): Promise<readonly ProviderModel[]> {
  const requestId = 'model-catalog';
  return probeModelProcess(options, [
    '--safe-mode', '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'project,local',
  ], { type: 'control_request', request_id: requestId, request: { subtype: 'initialize', hooks: null } }, (message) => {
    if (message.type !== 'control_response' || !message.response || typeof message.response !== 'object') return;
    const response = message.response as Record<string, unknown>;
    if (response.request_id !== requestId) return;
    return response.subtype === 'success' ? parseProviderModels(response.response) : [];
  });
}

export function probeCodexLiveModels(options: CliModelProbeOptions): Promise<readonly ProviderModel[]> {
  return probeModelProcess(options, ['app-server'], {
    id: 1, method: 'initialize', params: { clientInfo: { name: 'ai-stro', version: '1.0.0' } },
  }, (message, send) => {
    if (message.id === 2) return parseProviderModels(message.result);
    if (message.id !== 1) return;
    if (message.error || !send({ method: 'initialized' }) ||
      !send({ id: 2, method: 'model/list', params: {} })) return [];
  });
}

export function probeAcpLiveModels(
  options: CliModelProbeOptions,
  args: readonly string[],
): Promise<readonly ProviderModel[]> {
  return probeModelProcess(options, args, {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} },
  }, (message, send) => {
    if (message.id === 2) {
      const result = message.result as { models?: unknown } | undefined;
      return parseProviderModels(result?.models);
    }
    if (message.id !== 1) return;
    if (message.error || !send({
      jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: options.cwd ?? process.cwd(), mcpServers: [] },
    })) return [];
  });
}
