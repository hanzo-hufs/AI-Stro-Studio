/** TASK-144 시험 공용 도구: 브리지로 보내는 가짜 훅 요청, 실제 Node 자식 프로세스로 훅 스크립트 실행. 실제 grok·외부 네트워크는 쓰지 않는다. */
import { spawn } from 'node:child_process';
import http from 'node:http';

export const WORKSPACE = 'C:\\repo';

export interface PostResult {
  readonly status: number | null;
  readonly text: string;
  readonly json: Record<string, unknown> | null;
  readonly error: string | null;
}

/** 루프백 브리지에 요청을 보낸다. 연결 오류(서버가 닫음 등)는 `error`로 돌려준다. */
export function post(url: string, options: {
  readonly token?: string | null;
  readonly body?: string;
  readonly method?: string;
  readonly path?: string;
  readonly headers?: Record<string, string>;
  readonly chunked?: boolean;
  readonly declareLength?: number;
  readonly timeoutMs?: number;
} = {}): Promise<PostResult> {
  return new Promise((resolve) => {
    const target = new URL(url);
    const body = options.body ?? '';
    const headers: Record<string, string> = { 'content-type': 'application/json', ...(options.headers ?? {}) };
    if (options.token !== null && options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;
    if (!options.chunked) headers['content-length'] = String(options.declareLength ?? Buffer.byteLength(body));
    const request = http.request({
      host: target.hostname, port: Number(target.port), path: options.path ?? target.pathname, method: options.method ?? 'POST', headers, agent: false, timeout: options.timeoutMs ?? 10_000,
    }, (response) => {
      const parts: Buffer[] = [];
      response.on('data', (chunk: Buffer) => parts.push(chunk));
      response.on('error', (error) => resolve({ status: response.statusCode ?? null, text: '', json: null, error: error.message }));
      response.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json: Record<string, unknown> | null = null;
        try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = null; }
        resolve({ status: response.statusCode ?? null, text, json, error: null });
      });
    });
    request.on('timeout', () => { request.destroy(); resolve({ status: null, text: '', json: null, error: 'timeout' }); });
    request.on('error', (error) => resolve({ status: null, text: '', json: null, error: error.message }));
    if (options.declareLength !== undefined && options.declareLength > Buffer.byteLength(body)) request.write(body); // 약속한 길이보다 적게 보내고 멈춘다(본문 시간 초과 시험)
    else request.end(body);
  });
}

export const hookPayload = (toolName: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_use_id: 'tu-1', tool_name: toolName, tool_input: toolInput, ...extra });

export interface ScriptResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

/** 훅 스크립트를 실제 Node 자식 프로세스로 실행한다(stdin으로 도구 호출 JSON, 환경 변수로 브리지 주소·토큰). */
export function runHookScript(scriptPath: string, stdin: string | Buffer, env: Record<string, string | undefined>, timeoutMs = 20_000): Promise<ScriptResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const base = { ...process.env };
    for (const key of Object.keys(base)) if (key.startsWith('AISTRO_GROK_')) delete base[key];
    const child = spawn(process.execPath, [scriptPath], { env: { ...base, ...env } as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.stdin.on('error', () => undefined); // 스크립트가 입력을 다 받기 전에 끝나면 EPIPE가 난다
    const guard = setTimeout(() => { child.kill(); }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ms: Date.now() - started });
    });
    child.stdin.end(stdin);
  });
}
