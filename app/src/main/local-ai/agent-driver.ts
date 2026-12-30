import { spawn } from 'node:child_process';
import { completeChat, type ChatMessage, type ChatTool } from './chat.js';
import { type LocalAiEndpoint, type LocalAiRequestOptions } from './provider.js';
import { positiveLimit, Workspace } from './workspace.js';

export type LocalAiApprovalRequest =
  | { readonly tool: 'write_file'; readonly path: string; readonly content: string }
  | { readonly tool: 'run_command'; readonly executable: string; readonly args: readonly string[]; readonly timeoutMs: number };

export interface LocalAiToolEvent {
  id: string;
  name: string;
}

export interface LocalAiAgentOptions extends LocalAiRequestOptions {
  endpoint: LocalAiEndpoint;
  workspaceRoot: string;
  model: string;
  maxToolRounds?: number;
  requestApproval?: (request: LocalAiApprovalRequest, signal: AbortSignal) => Promise<string> | string;
  onDelta?: (text: string) => void;
  onToolStart?: (event: LocalAiToolEvent) => void;
  onToolComplete?: (event: LocalAiToolEvent & { ok: boolean; output: string }) => void;
  onComplete?: (answer: string) => void;
  onError?: (error: Error) => void;
}

const string = { type: 'string' };
const maxOutput = 64 * 1024;
const commandLimitMs = 30_000;

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): ChatTool {
  return { type: 'function', function: {
    name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
  } };
}

const tools = [
  tool('read_file', '작업 공간의 텍스트 파일을 읽습니다.', { path: string }, ['path']),
  tool('list_dir', '작업 공간의 디렉터리를 조회합니다.', { path: string }, ['path']),
  tool('search_text', '지정한 텍스트 파일에서 문자열을 찾습니다.', { path: string, query: string }, ['path', 'query']),
  tool('write_file', '사용자 승인을 받아 작업 공간에 파일을 저장합니다.', { path: string, content: string }, ['path', 'content']),
  tool('run_command', '사용자 승인을 받아 실행 파일을 직접 실행합니다.', {
    executable: string, args: { type: 'array', items: string }, timeoutMs: { type: 'integer' },
  }, ['executable', 'args']),
];

function argument(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== 'string') throw new Error('도구 인자 형식이 올바르지 않습니다.');
  return value;
}

function runCommand(
  request: Extract<LocalAiApprovalRequest, { tool: 'run_command' }>, cwd: string, signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const commandSignal = AbortSignal.any([signal, timeout]);
    const child = spawn(request.executable, request.args, {
      cwd, shell: false, signal: commandSignal, killSignal: 'SIGKILL',
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const collect = (chunk: Buffer) => {
      const kept = chunk.subarray(0, maxOutput - size);
      if (kept.length) chunks.push(kept);
      size += kept.length;
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', () => reject(new Error('명령 실행이 중단되었거나 시작에 실패했습니다.')));
    child.on('close', code => {
      if (code !== 0) reject(new Error('명령 종료 코드 ' + (code ?? '없음')));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export class LocalAiAgentEngine {
  private controller?: AbortController;

  constructor(private readonly options: LocalAiAgentOptions) {}

  interrupt(): void {
    this.controller?.abort();
  }

  async run(prompt: string, inputSignal?: AbortSignal): Promise<string> {
    if (this.controller) throw new Error('이미 로컬 AI 턴이 실행 중입니다.');
    const controller = new AbortController();
    this.controller = controller;
    const { options } = this;
    const signals = [controller.signal];
    if (options.signal) signals.push(options.signal);
    if (inputSignal) signals.push(inputSignal);
    const signal = AbortSignal.any(signals);
    try {
      signal.throwIfAborted();
      const workspace = await Workspace.open(options.workspaceRoot);
      const maxRounds = positiveLimit(options.maxToolRounds, 8);
      const messages: ChatMessage[] = [{ role: 'user', content: prompt }];
      for (let round = 0; ; round++) {
        const reply = await completeChat(options.endpoint, options.model, messages, {
          signal, timeoutMs: options.timeoutMs ?? 120_000,
        }, tools, options.onDelta);
        if (!reply.tool_calls?.length) {
          options.onComplete?.(reply.content);
          return reply.content;
        }
        if (round >= maxRounds) throw new Error('로컬 AI 도구 호출 라운드 상한에 도달했습니다.');
        messages.push(reply);
        for (const call of reply.tool_calls) {
          signal.throwIfAborted();
          const event = { id: call.id, name: call.function.name };
          options.onToolStart?.(event);
          let ok = true;
          let output: string;
          try {
            const args: unknown = JSON.parse(call.function.arguments);
            if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('잘못된 인자');
            output = await this.execute(event.name, args as Record<string, unknown>, workspace, signal);
          } catch (error) {
            signal.throwIfAborted();
            ok = false;
            output = error instanceof Error && !('code' in error) && !(error instanceof SyntaxError)
              ? error.message : '도구 작업을 완료하지 못했습니다.';
          }
          signal.throwIfAborted();
          options.onToolComplete?.({ ...event, ok, output });
          messages.push({ role: 'tool', tool_call_id: call.id, content: output });
        }
      }
    } catch (error) {
      const failure = signal.aborted ? new DOMException('로컬 AI 작업이 중단되었습니다.', 'AbortError')
        : error instanceof Error && !('code' in error) ? error : new Error('로컬 AI 작업에 실패했습니다.');
      options.onError?.(failure);
      throw failure;
    } finally {
      this.controller = undefined;
    }
  }

  private async approve(request: LocalAiApprovalRequest, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const requestApproval = this.options.requestApproval;
    if (!requestApproval) throw new Error('도구 실행 승인이 필요합니다.');
    let decision: string;
    let abort: () => void = () => undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      decision = await Promise.race([interrupted, Promise.resolve(requestApproval(Object.freeze(request), signal))]);
    } catch {
      signal.throwIfAborted();
      throw new Error('도구 실행 승인을 확인하지 못했습니다.');
    } finally {
      signal.removeEventListener('abort', abort);
    }
    signal.throwIfAborted();
    if (decision !== 'allow') throw new Error('도구 실행 승인이 거절되었습니다.');
  }

  private async execute(name: string, args: Record<string, unknown>, workspace: Workspace, signal: AbortSignal): Promise<string> {
    switch (name) {
      case 'read_file':
        return (await workspace.read(argument(args, 'path'), maxOutput, signal)).toString('utf8');
      case 'list_dir':
        return JSON.stringify(await workspace.list(argument(args, 'path'))).slice(0, maxOutput);
      case 'search_text': {
        const query = argument(args, 'query');
        if (!query) throw new Error('검색 문자열이 비어 있습니다.');
        const content = await workspace.read(argument(args, 'path'), maxOutput, signal);
        return content.toString('utf8').split(/\r?\n/).map((line, index) => ({ line, number: index + 1 }))
          .filter(match => match.line.includes(query)).map(match => match.number + ': ' + match.line).join('\n').slice(0, maxOutput);
      }
      case 'write_file': {
        const request = { tool: 'write_file' as const, path: argument(args, 'path'), content: argument(args, 'content') };
        await this.approve(request, signal);
        await workspace.write(request.path, request.content, signal);
        return '파일을 저장했습니다.';
      }
      case 'run_command': {
        const executable = argument(args, 'executable');
        if (!executable || !Array.isArray(args.args) || !args.args.every(value => typeof value === 'string')
          || (args.timeoutMs !== undefined && typeof args.timeoutMs !== 'number')) {
          throw new Error('명령 인자 형식이 올바르지 않습니다.');
        }
        const request = {
          tool: 'run_command' as const, executable, args: Object.freeze([...args.args] as string[]),
          timeoutMs: Math.min(positiveLimit(args.timeoutMs, commandLimitMs), commandLimitMs),
        };
        await this.approve(request, signal);
        return runCommand(request, workspace.cwd(), signal);
      }
      default:
        throw new Error('등록되지 않은 도구입니다.');
    }
  }
}
