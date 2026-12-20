/**
 * TASK-144 REQ-1 (DEC-191·DEC-194·`Q-102`·`Q-106` 1안): Grok Build `PreToolUse` 훅의 로컬 승인 브리지(failClosed).
 *
 * Grok Build는 ACP 권한 요청 대신 `PreToolUse` 훅으로 도구 실행을 제어한다(TASK-115 §4). 앱은 `127.0.0.1:0` 루프백 HTTP 서버를 띄우고,
 * 훅 스크립트(`profile.ts`가 만든 `.cjs`)가 도구 호출을 이 서버로 보내면 ① 세션별 랜덤 Bearer 토큰으로 인증하고 ② 페이로드를 표준 승인 요청으로 정규화해
 * ③ 기존 `triageApproval`(= `evaluateProactiveApproval`)로 판정한다. `auto`면 즉시 허용, 그 밖(`user`·`delegate`)은 주입된 `requestUserDecision`의 결과를 기다린다.
 *
 * 절대 원칙(failClosed): 미인증(401)·잘못된 JSON(400)·크기 초과(413)·모르는 경로/메서드(404·405)·동시 요청 초과(429)·본문 수신 시간 초과(408)·
 * 정규화 불가·정책 예외·콜백 거부/예외/비정상 반환/시간 초과·브리지 종료(503)는 모두 `allow: false`로 끝난다. 허용은 `allow === true`가 명시된 응답 하나뿐이다.
 * 응답·로그에는 고정 문장과 코드만 쓰고 요청 본문·토큰·경로를 되돌려 주지 않는다(비밀 값 노출 방지).
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApprovalKind, ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval, type ApprovalPolicy, type ApprovalTriage, type ApprovalTriageInput } from '../failover/approval-triage';
import { normalizeGrokHookPayload } from './payload';

export const GROK_HOOK_PATH = '/pretooluse';
export const GROK_BRIDGE_MAX_BODY_BYTES = 256 * 1024;
export const GROK_BRIDGE_DEFAULTS = {
  bodyTimeoutMs: 10_000,
  userDecisionTimeoutMs: 5 * 60_000,
  maxConcurrent: 16,
} as const;

/** 사용자 승인 콜백의 결과. `allow === true`가 명시된 경우만 허용으로 본다(그 밖의 모든 값은 차단). */
export interface GrokApprovalDecision {
  readonly allow: boolean;
  readonly reason?: string;
}

/** 감사·화면용 한 줄. 요청 본문·토큰·경로 원문은 담지 않는다(도구 이름·종류·판정 경로·정책 사유 코드뿐). */
export interface GrokDecisionAudit {
  readonly at: string;
  readonly outcome: 'allow' | 'deny';
  readonly route: ApprovalTriage['route'] | 'none';
  readonly code: string;
  readonly toolName: string | null;
  readonly kind: ApprovalKind | null;
  readonly reasons: readonly string[];
}

export interface GrokHookBridgeOptions {
  /** 정책 판정의 작업 폴더(신뢰할 수 있는 값만. 훅 페이로드의 `cwd`는 믿지 않는다). `null`이면 모든 요청이 사용자 확인으로 간다. */
  readonly workspaceRoot: string | null;
  /** `auto`가 아닌 요청의 사용자 결정. `signal`은 훅 클라이언트가 끊기거나 브리지가 닫히면 중단된다(카드를 닫는 데 쓴다). */
  readonly requestUserDecision: (event: ApprovalRequestedEvent, triage: ApprovalTriage, signal: AbortSignal) => Promise<GrokApprovalDecision>;
  readonly permissionMode?: string;
  readonly isStopped?: () => boolean;
  readonly isWebTainted?: () => boolean;
  readonly policy?: ApprovalPolicy;
  readonly fileSystem?: ApprovalTriageInput['fileSystem'];
  readonly maxBodyBytes?: number;
  readonly bodyTimeoutMs?: number;
  readonly userDecisionTimeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly onDecision?: (audit: GrokDecisionAudit) => void;
  readonly now?: () => Date;
  readonly newApprovalId?: () => string;
}

export interface GrokHookBridge {
  /** 훅 스크립트가 호출할 주소(`http://127.0.0.1:<port>/pretooluse`). */
  readonly url: string;
  readonly port: number;
  /** 훅 스크립트용 환경 변수(주소·토큰). 토큰은 열거되지 않는 속성이라 `JSON.stringify`·콘솔 출력에 나오지 않는다. */
  readonly env: Readonly<Record<'AISTRO_GROK_BRIDGE_URL' | 'AISTRO_GROK_BRIDGE_TOKEN', string>>;
  readonly closed: boolean;
  close(): Promise<void>;
}

interface Reply {
  readonly status: number;
  readonly allow: boolean;
  readonly code: string;
  readonly message: string;
}

const MESSAGES: Readonly<Record<string, string>> = {
  'auto-approved': '자동 승인되었습니다.',
  'user-approved': '사용자가 승인했습니다.',
  'user-denied': '사용자가 거부했거나 승인되지 않아 차단했습니다.',
  'user-timeout': '승인 대기 시간이 지나 차단했습니다.',
  'user-error': '승인 확인 중 오류가 나 차단했습니다.',
  unauthorized: '인증되지 않은 요청이라 차단했습니다.',
  'bad-json': '요청을 읽을 수 없어 차단했습니다.',
  'unsupported-payload': '알 수 없는 도구 호출 형식이라 차단했습니다.',
  'too-large': '요청이 너무 커서 차단했습니다.',
  'request-timeout': '요청을 제때 받지 못해 차단했습니다.',
  'not-found': '알 수 없는 경로라 차단했습니다.',
  method: '허용되지 않는 요청 방식이라 차단했습니다.',
  busy: '동시 요청이 너무 많아 차단했습니다.',
  closed: '승인 브리지가 닫혀 차단했습니다.',
  'policy-error': '승인 판정 중 오류가 나 차단했습니다.',
};

function reply(status: number, allow: boolean, code: string): Reply {
  return { status, allow, code, message: MESSAGES[code] ?? '차단했습니다.' };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** 상수 시간 토큰 비교(길이가 달라도 같은 길이의 해시로 비교한다). */
function tokenMatches(header: string | undefined, token: string): boolean {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return timingSafeEqual(digest(header.slice('Bearer '.length)), digest(token));
}

type BodyResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: 'too-large' | 'request-timeout' | 'bad-json' };

function readBody(req: http.IncomingMessage, maxBytes: number, timeoutMs: number): Promise<BodyResult> {
  return new Promise((resolve) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      resolve({ ok: false, code: 'too-large' });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (result: BodyResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: 'request-timeout' }), timeoutMs);
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        finish({ ok: false, code: 'too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => finish({ ok: false, code: 'bad-json' }));
    req.on('aborted', () => finish({ ok: false, code: 'bad-json' }));
  });
}

export async function startGrokHookBridge(options: GrokHookBridgeOptions): Promise<GrokHookBridge> {
  const token = randomBytes(32).toString('hex');
  const maxBodyBytes = options.maxBodyBytes ?? GROK_BRIDGE_MAX_BODY_BYTES;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? GROK_BRIDGE_DEFAULTS.bodyTimeoutMs;
  const userTimeoutMs = options.userDecisionTimeoutMs ?? GROK_BRIDGE_DEFAULTS.userDecisionTimeoutMs;
  const maxConcurrent = options.maxConcurrent ?? GROK_BRIDGE_DEFAULTS.maxConcurrent;
  const now = options.now ?? (() => new Date());
  const newApprovalId = options.newApprovalId ?? (() => `grok-${randomUUID()}`);
  let closed = false;
  let active = 0;
  /** 사용자 결정을 기다리는 중인 요청을 닫을 때 한꺼번에 차단하기 위한 취소 함수들. */
  const cancels = new Set<() => void>();

  const audit = (entry: Omit<GrokDecisionAudit, 'at'>) => {
    try {
      options.onDecision?.({ at: now().toISOString(), ...entry });
    } catch {
      // 감사 콜백 오류가 판정을 바꾸지 않는다.
    }
  };

  /** `auto`가 아닌 요청: 사용자 결정을 기다린다. 허용은 콜백이 `{ allow: true }`를 돌려준 경우뿐이다. */
  function waitForUser(event: ApprovalRequestedEvent, triage: ApprovalTriage, clientGone: AbortSignal): Promise<{ allow: boolean; code: string }> {
    return new Promise((resolve) => {
      const controller = new AbortController();
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: { allow: boolean; code: string }) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        cancels.delete(cancel);
        clientGone.removeEventListener('abort', cancel);
        if (!result.allow) controller.abort();
        resolve(result);
      };
      const cancel = () => finish({ allow: false, code: 'closed' });
      cancels.add(cancel);
      clientGone.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => finish({ allow: false, code: 'user-timeout' }), userTimeoutMs);
      let pending: Promise<GrokApprovalDecision>;
      try {
        pending = Promise.resolve(options.requestUserDecision(event, triage, controller.signal));
      } catch {
        finish({ allow: false, code: 'user-error' });
        return;
      }
      pending.then(
        (decision) => finish(typeof decision === 'object' && decision !== null && decision.allow === true
          ? { allow: true, code: 'user-approved' }
          : { allow: false, code: 'user-denied' }),
        () => finish({ allow: false, code: 'user-error' }),
      );
    });
  }

  async function decide(text: string, clientGone: AbortSignal): Promise<Reply> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return reply(400, false, 'bad-json');
    }
    const event = normalizeGrokHookPayload(raw, { approvalId: newApprovalId(), now });
    if (event === null) {
      audit({ outcome: 'deny', route: 'none', code: 'unsupported-payload', toolName: null, kind: null, reasons: [] });
      return reply(400, false, 'unsupported-payload');
    }
    let triage: ApprovalTriage;
    try {
      triage = triageApproval({
        permissionMode: options.permissionMode ?? 'proactive',
        event,
        workspaceRoot: options.workspaceRoot,
        stopped: options.isStopped?.() ?? false,
        cli: 'grok',
        webTainted: options.isWebTainted?.() ?? false,
        ...(options.policy === undefined ? {} : { policy: options.policy }),
        ...(options.fileSystem === undefined ? {} : { fileSystem: options.fileSystem }),
      });
    } catch {
      audit({ outcome: 'deny', route: 'none', code: 'policy-error', toolName: event.toolName, kind: event.kind, reasons: [] });
      return reply(200, false, 'policy-error');
    }
    if (triage.route === 'auto') {
      audit({ outcome: 'allow', route: 'auto', code: 'auto-approved', toolName: event.toolName, kind: event.kind, reasons: triage.reasons });
      return reply(200, true, 'auto-approved');
    }
    const result = await waitForUser(event, triage, clientGone);
    audit({ outcome: result.allow ? 'allow' : 'deny', route: triage.route, code: result.code, toolName: event.toolName, kind: event.kind, reasons: triage.reasons });
    return reply(200, result.allow, result.code);
  }

  const server = http.createServer((req, res) => {
    const clientGone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) clientGone.abort(); });
    let answered = false;
    const send = (result: Reply, destroyRequest = false) => {
      if (answered || res.destroyed) return;
      answered = true;
      const body = JSON.stringify({ allow: result.allow, code: result.code, message: result.message });
      res.writeHead(result.status, {
        'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', connection: 'close',
      });
      res.end(body, () => { if (destroyRequest) req.destroy(); });
    };
    void (async () => {
      if (closed) { send(reply(503, false, 'closed'), true); return; }
      const path = (req.url ?? '').split('?')[0];
      if (path !== GROK_HOOK_PATH) { send(reply(404, false, 'not-found'), true); return; }
      if (req.method !== 'POST') { send(reply(405, false, 'method'), true); return; }
      // 본문을 읽기 전에 인증한다(인증 없는 요청에는 본문을 받지도 않는다).
      if (!tokenMatches(req.headers.authorization, token)) { send(reply(401, false, 'unauthorized'), true); return; }
      if (active >= maxConcurrent) { send(reply(429, false, 'busy'), true); return; }
      active += 1;
      try {
        const body = await readBody(req, maxBodyBytes, bodyTimeoutMs);
        if (!body.ok) {
          send(reply(body.code === 'too-large' ? 413 : body.code === 'request-timeout' ? 408 : 400, false, body.code), true);
          return;
        }
        send(await decide(body.text, clientGone.signal));
      } finally {
        active -= 1;
      }
    })().catch(() => send(reply(500, false, 'policy-error'), true));
  });
  server.headersTimeout = bodyTimeoutMs;
  server.requestTimeout = bodyTimeoutMs + 5_000;
  server.keepAliveTimeout = 1;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo | string | null;
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') {
    server.close();
    throw new Error('승인 브리지를 루프백 주소에 열지 못했습니다.');
  }
  const port = address.port;
  const url = `http://127.0.0.1:${port}${GROK_HOOK_PATH}`;
  // 서버 자체 오류는 삼키되(프로세스를 죽이지 않는다) 요청은 위에서 모두 차단으로 끝난다.
  server.on('error', () => undefined);

  const bridge = {
    url,
    port,
    get closed() { return closed; },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const waiting = cancels.size;
      for (const cancel of [...cancels]) cancel(); // 승인 대기 중인 요청은 모두 차단으로 끝낸다
      if (waiting > 0) await new Promise<void>((resolve) => setTimeout(resolve, 25)); // 차단 응답이 나갈 틈(못 나가도 훅은 연결 오류로 차단한다)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  } as unknown as GrokHookBridge;
  Object.defineProperty(bridge, 'env', { enumerable: false, value: Object.freeze({ AISTRO_GROK_BRIDGE_URL: url, AISTRO_GROK_BRIDGE_TOKEN: token }) });
  return bridge;
}
