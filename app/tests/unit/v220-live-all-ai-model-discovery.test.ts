import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { toCliModelId } from '../../src/main/ipc/model-ids';
import { createDynamicModelCatalog } from '../../src/main/models/dynamic-catalog';
import {
  parseProviderModels, probeAcpLiveModels, probeClaudeLiveModels, probeCodexLiveModels,
} from '../../src/main/models/provider-probes';
import { modelForProvider } from '../../src/main/protocol/deepseek-launch';
import { CodexAppServerDriver } from '../../src/main/protocol/drivers/codex-app-server';
import type { SpawnLike } from '../../src/main/protocol/core/process-runner';

const directories: string[] = [];

async function makeDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), 'aistro-models-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

it.each([
  [{ availableModels: [{ modelId: 'grok-5', name: 'Grok 5' }] }, { id: 'grok-5', displayName: 'Grok 5' }],
  [{ data: [{ id: 'gpt-6.5-sol', displayName: 'GPT-6.5 Sol' }] }, { id: 'gpt-6.5-sol', displayName: 'GPT-6.5 Sol' }],
  [{ models: [{ slug: 'claude-sonnet-5-6', display_name: 'Sonnet 5.6' }] }, { id: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }],
  [{ models: [{ value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }] },
    { id: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }],
  [{ supported_models: ['claude-sonnet-5-6'] }, 'claude-sonnet-5-6'],
  [{ data: [{ id: 'deepseek-chat', object: 'model' }] }, 'deepseek-chat'],
])('공급자 응답에서 모델 ID 및 표시 이름을 읽는다', (payload, model) => {
  expect(parseProviderModels(payload)).toEqual([model]);
});

it('병렬 실패와 시간 초과에도 성공 목록과 기존 캐시를 영속화한다', async () => {
  const userDataDir = await makeDirectory();
  const catalog = createDynamicModelCatalog({
    userDataDir,
    execAgyModels: async () => ({ ok: true, stdout: 'gemini-5-neon' }),
    providerProbes: {
      claude: async () => ['claude-sonnet-4-6', 'claude-opus-5-7', 'claude-sonnet-5-5', 'claude-sonnet-5-6'],
      codex: async () => ['gpt-6.5-sol'],
      copilot: async () => { throw new Error('offline'); },
      grok: () => new Promise(() => undefined),
    },
  });
  await catalog.ingestProviderModels('copilot', ['gpt-5']);
  const snapshot = await catalog.refreshAllProviders(80);
  expect(snapshot.providers.claude?.map(model => model.id)).toEqual([
    'claude-sonnet-5-6', 'claude-opus-5-7', 'claude-sonnet-5-5', 'claude-sonnet-4-6',
  ]);
  expect(snapshot.providers.codex?.[0]).toMatchObject({ id: 'gpt-6.5-sol', tier: 'flagship', highCost: true });
  expect(snapshot.providers.agy?.[0]).toMatchObject({ id: 'gemini-5-neon', tier: 'flagship' });
  expect(snapshot.providers.copilot?.[0]?.id).toBe('gpt-5');
  expect(snapshot.providers.grok).toBeUndefined();
  expect(createDynamicModelCatalog({ userDataDir }).getSnapshot()).toEqual(snapshot);
});

const modelWire = `
  const readline = require('node:readline');
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    let result = request.method === 'model/list' ? { data: ['gpt-6.5-sol'] }
      : request.method === 'session/new' ? { models: { availableModels: [{ modelId: 'grok-5' }] } } : {};
    if (request.method === 'thread/start') result = { thread: { id: '00000000-0000-4000-8000-000000000001' } };
    if (request.id !== undefined) console.log(JSON.stringify({
      ...(request.jsonrpc ? { jsonrpc: '2.0' } : {}), id: request.id, result,
    }));
    if (request.type === 'control_request') console.log(JSON.stringify({
      type: 'control_response', response: { request_id: request.request_id, subtype: 'success',
        response: { models: [{ id: 'claude-sonnet-5-6' }] } },
    }));
  });
`;

const spawnFixture: SpawnLike = (_command, _args, options) => {
  expect(options.shell).toBe(false);
  return spawn(process.execPath, ['-e', modelWire], { ...options, stdio: [...options.stdio] });
};

it('경량 프로브 세 종류가 입력을 보내고 목록을 받는다', async () => {
  const options = { command: 'fixture', spawn: spawnFixture, timeoutMs: 3_000 };
  const result = await Promise.all([
    probeClaudeLiveModels(options), probeCodexLiveModels(options), probeAcpLiveModels(options, ['agent', 'stdio']),
  ]);
  expect(result).toEqual([['claude-sonnet-5-6'], ['gpt-6.5-sol'], ['grok-5']]);
});

it('Codex 핸드셰이크의 가용 목록이 콜백을 통해 캐시에 저장된다', async () => {
  const cwd = await makeDirectory();
  const catalog = createDynamicModelCatalog({ userDataDir: cwd });
  let ingest: ReturnType<typeof catalog.ingestProviderModels> | undefined;
  const driver = new CodexAppServerDriver({
    command: 'fixture', spawn: spawnFixture, platform: 'linux',
    probeVersion: async () => 'codex-cli 0.172.0',
    onAvailableModels: models => { ingest = catalog.ingestProviderModels('codex', models); },
  });
  try {
    await driver.start({ sessionId: 'catalog-session', role: 'Body', cwd, selection: null, permissionMode: 'ask', resume: null });
    await expect.poll(async () => (await ingest)?.providers.codex?.[0]?.id).toBe('gpt-6.5-sol');
  } finally {
    await driver.close('user-closed');
  }
});

it('동적 감지된 DeepSeek 공식·Deploy 신모델 ID가 잘리지 않고 공급자별로 통과한다', () => {
  expect(toCliModelId('deepseek', 'deepseek-v5')).toBe('deepseek-v5');
  expect(toCliModelId('deepseek', 'deepseek-ai/deepseek-v5')).toBe('deepseek-ai/deepseek-v5');
  expect(modelForProvider('deepseek', 'deepseek-v5')).toBe('deepseek-v5');
  expect(modelForProvider('deepseek', 'deepseek-ai/deepseek-v5')).toBe('deepseek-flash');
  expect(modelForProvider('deploy', 'deepseek-ai/deepseek-v5')).toBe('deepseek-ai/deepseek-v5');
  expect(modelForProvider('deploy', 'deepseek-v5')).toBe('deepseek-ai/deepseek-v4.1-flash-1214');
});

const liveChecks = [
  ['AISTRO_TEST_CLAUDE', probeClaudeLiveModels],
  ['AISTRO_TEST_CODEX', probeCodexLiveModels],
] as const;
for (const [name, probe] of liveChecks) {
  const command = process.env[name] ?? null;
  it.runIf(command !== null)(`설치된 CLI 목록 조회 (${name})`, async () => {
    const models = await probe({ command, cwd: homedir(), timeoutMs: 6_000 });
    expect(models.length).toBeGreaterThan(0);
  }, 9_000);
}
