/**
 * TASK-397 (DEC-519): 외부 MCP 서버 5초 핸드셰이크(`initialize` → `tools/list`) 연결 테스트 엔진.
 * - E-STOP 시 스폰 없이 즉시 거부.
 * - 필수 OS 환경변수 누락 시 스폰 없이 거부(키 이름만 안내, 값 노출 0바이트).
 * - 종료·오류·타임아웃 시 자식 프로세스 트리를 완전 정리한다.
 */
import type { McpConnectionTestResult } from '../../../contracts/ipc-channels';
import { createNdjsonJsonReader } from '../protocol/core/ndjson-framer';
import {
  ProcessRunner,
  createLaunchEnv,
  type ProcessExit,
  type ProcessTreeKiller,
  type SpawnLike,
} from '../protocol/core/process-runner';
import { redactSecrets } from '../shutdown/mask';
import { getOfficialPreset } from './catalog';
import { missingRequiredEnvKeys } from './env-detect';
import { sanitizeMcpChildEnv } from './policy';
import {
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_WORKSPACE_ENV,
  isRecord,
  type CustomServerSpec,
  type LocalVerifyLaunch,
  type McpServerLaunch,
  type McpToolboxState,
  type OfficialPreset,
} from './types';

export const DEFAULT_MCP_TEST_TIMEOUT_MS = 5_000;
const MIN_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 30_000;
const MAX_TOOLS_REPORTED = 200;
const MAX_SPAWN_ERROR_CHARS = 160;
const PROTOCOL_VERSION = '2025-03-26';

const CONNECTION_TEST_BASE_ENV_KEYS: ReadonlySet<string> = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES',
  'PROGRAMFILES(X86)', 'PROGRAMDATA', 'HOMEDRIVE', 'HOMEPATH',
]);

function filterConnectionTestEnv(
  env: Readonly<Record<string, string | undefined>>,
  requiredEnv: readonly string[],
): Record<string, string | undefined> {
  const requiredUpper = new Set(requiredEnv.map((key) => key.toUpperCase()));
  const filtered: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      CONNECTION_TEST_BASE_ENV_KEYS.has(upper)
      || upper.startsWith('NODE_')
      || upper.startsWith('NPM_')
      || requiredUpper.has(upper)
    ) {
      filtered[key] = value;
    }
  }
  return filtered;
}

export interface TestMcpServerConnectionInput {
  readonly serverId: string;
  readonly state: McpToolboxState;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly estop: boolean;
  readonly cwd: string;
  readonly localVerify?: LocalVerifyLaunch;
  readonly timeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  readonly now?: () => number;
}

function resolveSpec(state: McpToolboxState, serverId: string): OfficialPreset | CustomServerSpec | undefined {
  return getOfficialPreset(serverId) ?? state.customServers.find((server) => server.id === serverId);
}

function buildLaunch(
  spec: OfficialPreset | CustomServerSpec,
  localVerify: LocalVerifyLaunch | undefined,
  platform: NodeJS.Platform,
  hasCustomSpawn: boolean,
): McpServerLaunch | null {
  if (spec.id === LOCAL_VERIFY_SERVER_ID) {
    if (localVerify === undefined) return null;
    return {
      command: localVerify.execPath,
      args: [localVerify.entryScriptPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        [LOCAL_VERIFY_ESTOP_ENV]: localVerify.estopFilePath,
        [LOCAL_VERIFY_WORKSPACE_ENV]: localVerify.workspaceRoot,
      },
    };
  }
  const command =
    platform === 'win32' && !hasCustomSpawn && spec.command.toLowerCase() === 'npx'
      ? 'npx.cmd'
      : spec.command;
  return { command, args: [...spec.args] };
}

function extractToolNames(result: unknown): readonly string[] {
  if (!isRecord(result) || !Array.isArray(result.tools)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of result.tools) {
    if (!isRecord(item) || typeof item.name !== 'string') continue;
    const trimmed = item.name.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    names.push(trimmed);
    if (names.length >= MAX_TOOLS_REPORTED) break;
  }
  return names;
}

function clampTimeout(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return DEFAULT_MCP_TEST_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(timeoutMs)));
}

function elapsed(now: () => number, startedAt: number): number {
  return Math.max(0, Math.round(now() - startedAt));
}

function fail(serverId: string, latencyMs: number, error: string): McpConnectionTestResult {
  return { ok: false, serverId, toolCount: 0, tools: [], latencyMs, error };
}

export async function testMcpServerConnection(
  input: TestMcpServerConnectionInput,
): Promise<McpConnectionTestResult> {
  const now = input.now ?? (() => Date.now());
  const startedAt = now();
  const serverId = typeof input.serverId === 'string' ? input.serverId : '';

  if (input.estop === true) {
    return fail(serverId, elapsed(now, startedAt), 'E-STOP 상태에서는 연결 테스트를 실행할 수 없습니다.');
  }

  const spec = resolveSpec(input.state, serverId);
  if (spec === undefined) {
    return fail(serverId, elapsed(now, startedAt), '알 수 없는 MCP 서버입니다.');
  }

  const missing = missingRequiredEnvKeys(spec.requiredEnv, input.env);
  if (missing.length > 0) {
    return fail(
      serverId,
      elapsed(now, startedAt),
      `필수 OS 환경변수가 설정되지 않았습니다: ${missing.join(', ')}`,
    );
  }

  const platform = input.platform ?? process.platform;
  const launch = buildLaunch(spec, input.localVerify, platform, input.spawn !== undefined);
  if (launch === null) {
    return fail(serverId, elapsed(now, startedAt), '내장 로컬 검증 실행 정보가 없습니다.');
  }

  const timeoutMs = clampTimeout(input.timeoutMs);
  const childEnv: Record<string, string> = {
    ...createLaunchEnv(
      sanitizeMcpChildEnv(filterConnectionTestEnv(input.env, spec.requiredEnv), spec.requiredEnv),
      [],
      platform,
    ),
    ...(launch.env ?? {}),
  };

  let runner: ProcessRunner | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  const outcome = await new Promise<McpConnectionTestResult>((resolve) => {
    const finish = (result: McpConnectionTestResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    const sendJson = (payload: object): boolean => {
      if (runner === null) return false;
      return runner.write(`${JSON.stringify(payload)}\n`);
    };

    let stage: 'init' | 'list' = 'init';

    const framer = createNdjsonJsonReader({
      onMessage: (message) => {
        if (settled || !isRecord(message)) return;
        const id = message.id;
        if (stage === 'init' && id === 1) {
          if (isRecord(message.error)) {
            finish(fail(serverId, elapsed(now, startedAt), 'MCP 초기화(initialize) 응답이 오류를 반환했습니다.'));
            return;
          }
          if (!Object.hasOwn(message, 'result')) return;
          stage = 'list';
          sendJson({ jsonrpc: '2.0', method: 'notifications/initialized' });
          const sent = sendJson({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
          if (!sent) {
            finish(fail(serverId, elapsed(now, startedAt), 'MCP 도구 목록(tools/list) 요청을 전송하지 못했습니다.'));
          }
          return;
        }
        if (stage === 'list' && id === 2) {
          if (isRecord(message.error)) {
            finish(fail(serverId, elapsed(now, startedAt), 'MCP 도구 목록(tools/list) 조회가 오류를 반환했습니다.'));
            return;
          }
          if (!Object.hasOwn(message, 'result')) return;
          const tools = extractToolNames(message.result);
          finish({
            ok: true,
            serverId,
            toolCount: tools.length,
            tools,
            latencyMs: elapsed(now, startedAt),
            error: null,
          });
        }
      },
      onError: () => {
        // MCP 서버가 배너 등 비-JSON 줄을 stdout에 섞는 경우는 무시하고 다음 줄을 기다린다.
      },
    });

    const handleExit = (exit: ProcessExit): void => {
      if (settled) return;
      if (exit.spawnError !== null) {
        const safeError = redactSecrets(exit.spawnError).replace(/\s+/g, ' ').trim().slice(0, MAX_SPAWN_ERROR_CHARS);
        finish(fail(serverId, elapsed(now, startedAt), `MCP 서버를 실행하지 못했습니다 (${safeError}).`));
        return;
      }
      const codeText = exit.code !== null ? `종료 코드 ${exit.code}` : '비정상 종료';
      finish(fail(serverId, elapsed(now, startedAt), `MCP 서버가 핸드셰이크 전에 종료되었습니다 (${codeText}).`));
    };

    try {
      runner = new ProcessRunner({
        command: launch.command,
        args: launch.args,
        cwd: input.cwd,
        env: childEnv,
        platform,
        ...(input.comSpec === undefined ? {} : { comSpec: input.comSpec }),
        ...(input.spawn === undefined ? {} : { spawn: input.spawn }),
        ...(input.killTree === undefined ? {} : { killTree: input.killTree }),
        closeGraceMs: 200,
        killWaitMs: 1_000,
        onStdout: (chunk) => framer.push(chunk),
        onStderr: () => undefined,
        onExit: handleExit,
      });
      runner.start();
    } catch {
      finish(fail(serverId, elapsed(now, startedAt), 'MCP 서버 실행 준비에 실패했습니다.'));
      return;
    }

    timer = setTimeout(() => {
      const sec = Math.max(1, Math.round(timeoutMs / 1000));
      finish(fail(serverId, elapsed(now, startedAt), `MCP 연결 테스트 시간이 초과되었습니다 (${sec}초).`));
    }, timeoutMs);

    const sent = sendJson({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'ai-stro-mcp-test', version: '1.0.0' },
      },
    });
    if (!sent) {
      finish(fail(serverId, elapsed(now, startedAt), 'MCP 초기화 요청을 전송하지 못했습니다.'));
    }
  });

  if (runner !== null) {
    try {
      await (runner as ProcessRunner).close();
    } catch {
      // 정리 오류는 이미 확정된 테스트 결과를 덮어쓰지 않는다.
    }
  }

  return outcome;
}
