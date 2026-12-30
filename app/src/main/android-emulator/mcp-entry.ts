import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import {
  DEFAULT_LOGCAT_LINES,
  MAX_INPUT_COORD,
  MAX_INPUT_TEXT_LENGTH,
  MAX_LOGCAT_LINES,
  captureDeviceScreen,
  defaultCommandRunner,
  dumpEmulatorUiHierarchy,
  inputEmulatorTap,
  inputEmulatorText,
  isEmulatorSerial,
  listAdbDevices,
  readDeviceLogcat,
} from './adb.js';
import { probeAndroidEmulatorEnv } from './avd.js';
import {
  ANDROID_ADB_PATH_ENV,
  ANDROID_EMULATOR_MCP_SERVER_NAME,
  isEstopActive,
  type CommandRunner,
} from './types.js';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export const ANDROID_EMULATOR_MCP_TOOLS = [
  {
    name: 'emulator_list',
    description: '실행 중인 Android 가상 에뮬레이터(emulator-*) 목록만 조회합니다. USB 실기기는 프라이버시 보호를 위해 노출하지 않습니다.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'emulator_screenshot',
    description: '지정한 Android 에뮬레이터(emulator-*)의 화면을 PNG base64로 캡처합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        serial: { type: 'string', pattern: '^emulator-\\d{2,6}$' },
      },
      required: ['serial'],
      additionalProperties: false,
    },
  },
  {
    name: 'emulator_ui_dump',
    description: '지정한 Android 에뮬레이터(emulator-*)의 현재 UI 계층 XML을 덤프합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        serial: { type: 'string', pattern: '^emulator-\\d{2,6}$' },
      },
      required: ['serial'],
      additionalProperties: false,
    },
  },
  {
    name: 'emulator_tap',
    description: '지정한 Android 에뮬레이터(emulator-*)의 (x, y) 좌표를 탭합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        serial: { type: 'string', pattern: '^emulator-\\d{2,6}$' },
        x: { type: 'integer', minimum: 0, maximum: MAX_INPUT_COORD },
        y: { type: 'integer', minimum: 0, maximum: MAX_INPUT_COORD },
      },
      required: ['serial', 'x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'emulator_text',
    description: '지정한 Android 에뮬레이터(emulator-*)에 텍스트를 입력합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        serial: { type: 'string', pattern: '^emulator-\\d{2,6}$' },
        text: { type: 'string', minLength: 1, maxLength: MAX_INPUT_TEXT_LENGTH },
      },
      required: ['serial', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'emulator_logcat',
    description: '지정한 Android 에뮬레이터(emulator-*)의 최근 logcat을 조회합니다(비밀정보 자동 마스킹).',
    inputSchema: {
      type: 'object',
      properties: {
        serial: { type: 'string', pattern: '^emulator-\\d{2,6}$' },
        lines: { type: 'integer', minimum: 1, maximum: MAX_LOGCAT_LINES, default: DEFAULT_LOGCAT_LINES },
      },
      required: ['serial'],
      additionalProperties: false,
    },
  },
] as const;

type RpcId = string | number | null;
type ToolContentItem =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: 'image/png' };

const rpcResult = (id: RpcId, value: object) => ({ jsonrpc: '2.0', id, result: value } as const);
const rpcError = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } } as const);
const toolContentResult = (id: RpcId, content: readonly ToolContentItem[], isError = false) =>
  rpcResult(id, { content, isError });
const toolTextResult = (id: RpcId, text: string, isError = false) =>
  toolContentResult(id, [{ type: 'text', text }], isError);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every(key => allowed.includes(key));
}

export interface AndroidEmulatorMcpDeps {
  readonly adbPath?: string;
  readonly runner?: CommandRunner;
  readonly userDataDir?: string;
  readonly exists?: (targetPath: string) => boolean;
}

async function resolveAdbPath(env: Readonly<NodeJS.ProcessEnv>, deps: AndroidEmulatorMcpDeps): Promise<string> {
  if (deps.adbPath?.trim()) return deps.adbPath.trim();
  if (env[ANDROID_ADB_PATH_ENV]?.trim()) return env[ANDROID_ADB_PATH_ENV].trim();
  const probed = await probeAndroidEmulatorEnv({
    userDataDir: deps.userDataDir ?? '',
    env,
    runner: deps.runner,
    exists: deps.exists,
  });
  return probed.adbPath ?? 'adb';
}

function validateEmulatorOnlySerialArg(args: Record<string, unknown>): { ok: true; serial: string } | { ok: false; message: string } {
  const serial = args.serial;
  if (typeof serial !== 'string' || !serial.trim()) {
    return { ok: false, message: 'serial 인자는 비어 있지 않은 문자열이어야 합니다.' };
  }
  if (!isEmulatorSerial(serial)) {
    return {
      ok: false,
      message: `보안 정책 위반: USB 실기기 또는 비허용 시리얼(${serial})은 AI MCP에서 제어할 수 없습니다. emulator-* 가상 기기만 허용됩니다.`,
    };
  }
  return { ok: true, serial };
}

export async function handleAndroidEmulatorMcpMessage(
  message: unknown,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  deps: AndroidEmulatorMcpDeps = {},
) {
  if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(null, -32600, '잘못된 JSON-RPC 요청입니다.');
  }
  if (!Object.hasOwn(message, 'id')) {
    return undefined;
  }
  const { id, method, params = {} } = message;
  if (id !== null && typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) {
    return rpcError(null, -32600, '잘못된 요청 ID입니다.');
  }
  if (!isRecord(params)) {
    return rpcError(id, -32602, '요청 인자는 객체여야 합니다.');
  }

  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') {
      return rpcError(id, -32602, '프로토콜 버전이 필요합니다.');
    }
    const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(params.protocolVersion)
      ? params.protocolVersion
      : SUPPORTED_PROTOCOL_VERSIONS[0];
    return rpcResult(id, {
      protocolVersion: negotiated,
      capabilities: { tools: {} },
      serverInfo: { name: ANDROID_EMULATOR_MCP_SERVER_NAME, version: '1.0.0' },
    });
  }
  if (method === 'ping') {
    return rpcResult(id, {});
  }
  if (method === 'tools/list') {
    return rpcResult(id, { tools: ANDROID_EMULATOR_MCP_TOOLS });
  }
  if (method !== 'tools/call') {
    return rpcError(id, -32601, '지원하지 않는 메서드입니다.');
  }

  const toolName = params.name;
  const knownTool = ANDROID_EMULATOR_MCP_TOOLS.find(t => t.name === toolName);
  if (!knownTool) {
    return rpcError(id, -32602, '등록되지 않은 도구입니다.');
  }

  if (isEstopActive(env)) {
    return toolTextResult(
      id,
      'E-STOP 비상 정지 파일(AISTRO_ESTOP_FILE)이 감지되어 모든 Android 에뮬레이터 MCP 도구 호출을 즉시 차단했습니다.',
      true,
    );
  }

  const rawArgs = params.arguments ?? {};
  if (!isRecord(rawArgs)) {
    return toolTextResult(id, '도구 인자는 객체여야 합니다.', true);
  }

  const runner = deps.runner ?? defaultCommandRunner;

  try {
    const adbPath = await resolveAdbPath(env, deps);

    if (toolName === 'emulator_list') {
      if (!hasOnlyAllowedKeys(rawArgs, [])) {
        return toolTextResult(id, 'emulator_list는 추가 인자를 받지 않습니다.', true);
      }
      const allDevices = await listAdbDevices(adbPath, runner, env);
      const emulatorsOnly = allDevices.filter(d => d.kind === 'emulator' && isEmulatorSerial(d.serial));
      return toolTextResult(id, JSON.stringify({ emulators: emulatorsOnly }));
    }

    if (toolName === 'emulator_screenshot') {
      if (!hasOnlyAllowedKeys(rawArgs, ['serial'])) {
        return toolTextResult(id, 'emulator_screenshot 인자가 올바르지 않습니다.', true);
      }
      const serialCheck = validateEmulatorOnlySerialArg(rawArgs);
      if (!serialCheck.ok) return toolTextResult(id, serialCheck.message, true);
      const shot = await captureDeviceScreen({ adbPath, serial: serialCheck.serial, runner, env });
      return toolContentResult(id, [
        { type: 'image', data: shot.base64, mimeType: shot.mimeType },
        { type: 'text', text: JSON.stringify({ serial: serialCheck.serial, mimeType: shot.mimeType, bytes: shot.bytes }) },
      ]);
    }

    if (toolName === 'emulator_ui_dump') {
      if (!hasOnlyAllowedKeys(rawArgs, ['serial'])) {
        return toolTextResult(id, 'emulator_ui_dump 인자가 올바르지 않습니다.', true);
      }
      const serialCheck = validateEmulatorOnlySerialArg(rawArgs);
      if (!serialCheck.ok) return toolTextResult(id, serialCheck.message, true);
      const xml = await dumpEmulatorUiHierarchy({ adbPath, serial: serialCheck.serial, runner, env });
      return toolTextResult(id, xml);
    }

    if (toolName === 'emulator_tap') {
      if (!hasOnlyAllowedKeys(rawArgs, ['serial', 'x', 'y'])) {
        return toolTextResult(id, 'emulator_tap 인자가 올바르지 않습니다.', true);
      }
      const serialCheck = validateEmulatorOnlySerialArg(rawArgs);
      if (!serialCheck.ok) return toolTextResult(id, serialCheck.message, true);
      const { x, y } = rawArgs;
      if (typeof x !== 'number' || typeof y !== 'number') {
        return toolTextResult(id, 'x, y 좌표는 정수여야 합니다.', true);
      }
      await inputEmulatorTap({ adbPath, serial: serialCheck.serial, x, y, runner, env });
      return toolTextResult(id, JSON.stringify({ ok: true, serial: serialCheck.serial, x, y }));
    }

    if (toolName === 'emulator_text') {
      if (!hasOnlyAllowedKeys(rawArgs, ['serial', 'text'])) {
        return toolTextResult(id, 'emulator_text 인자가 올바르지 않습니다.', true);
      }
      const serialCheck = validateEmulatorOnlySerialArg(rawArgs);
      if (!serialCheck.ok) return toolTextResult(id, serialCheck.message, true);
      const { text } = rawArgs;
      if (typeof text !== 'string') {
        return toolTextResult(id, 'text 인자는 문자열이어야 합니다.', true);
      }
      await inputEmulatorText({ adbPath, serial: serialCheck.serial, text, runner, env });
      return toolTextResult(id, JSON.stringify({ ok: true, serial: serialCheck.serial, length: text.length }));
    }

    if (toolName === 'emulator_logcat') {
      if (!hasOnlyAllowedKeys(rawArgs, ['serial', 'lines'])) {
        return toolTextResult(id, 'emulator_logcat 인자가 올바르지 않습니다.', true);
      }
      const serialCheck = validateEmulatorOnlySerialArg(rawArgs);
      if (!serialCheck.ok) return toolTextResult(id, serialCheck.message, true);
      const { lines } = rawArgs;
      if (lines !== undefined && (typeof lines !== 'number' || !Number.isSafeInteger(lines) || lines < 1 || lines > MAX_LOGCAT_LINES)) {
        return toolTextResult(id, `lines는 1~${MAX_LOGCAT_LINES} 범위의 정수여야 합니다.`, true);
      }
      const logText = await readDeviceLogcat({ adbPath, serial: serialCheck.serial, lines, runner, env });
      return toolTextResult(id, logText);
    }

    return rpcError(id, -32602, '등록되지 않은 도구입니다.');
  } catch (failure) {
    const errMsg = failure instanceof Error ? failure.message : 'Android 에뮬레이터 MCP 도구 실행에 실패했습니다.';
    return toolTextResult(id, errMsg, true);
  }
}

export async function runAndroidEmulatorMcpStdio(
  input: Readable,
  output: Writable,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  deps: AndroidEmulatorMcpDeps = {},
): Promise<void> {
  let initialized = false;
  const rl = createInterface({ input, crlfDelay: Infinity });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;

    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(rpcError(null, -32700, 'JSON을 해석할 수 없습니다.'))}\n`);
      continue;
    }

    const method = isRecord(message) ? message.method : undefined;
    if (method === 'tools/call' && !initialized) {
      const rawId = isRecord(message) ? message.id : null;
      const rpcId: RpcId = typeof rawId === 'string' || (typeof rawId === 'number' && Number.isSafeInteger(rawId))
        ? rawId
        : null;
      output.write(`${JSON.stringify(rpcError(rpcId, -32002, 'initialize 이후에만 도구를 호출할 수 있습니다.'))}\n`);
      continue;
    }

    const response = await handleAndroidEmulatorMcpMessage(message, env, deps);
    if (method === 'initialize' && response !== undefined && 'result' in response) {
      initialized = true;
    }
    if (response !== undefined) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}

if (require.main === module) {
  void runAndroidEmulatorMcpStdio(process.stdin, process.stdout, process.env).catch(() => {
    process.exitCode = 1;
  });
}
