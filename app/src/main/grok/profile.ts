/**
 * TASK-144 REQ-2 (DEC-191·DEC-194): Grok Build 격리 프로필(`userData/grok-profile`)과 `PreToolUse` 훅 클라이언트 스크립트 생성기.
 *
 * - 사용자의 전역 `~/.grok`을 건드리지 않는다: 격리 디렉터리가 `~/.grok`·홈 디렉터리 안/위면 거부한다(링크를 푼 실제 경로까지 본다).
 * - 프로필 안에 ① 훅 설정(`settings.json`: `hooks.PreToolUse` → 훅 스크립트, `failClosed`)과 ② 훅 클라이언트 스크립트(`.cjs`, Node 내장 `http`만)를 쓴다.
 * - 브리지 주소·토큰은 환경 변수(`AISTRO_GROK_BRIDGE_URL`·`AISTRO_GROK_BRIDGE_TOKEN`)로만 전달하고 디스크에는 쓰지 않는다(세션마다 토큰을 바꿀 수 있다).
 * - 훅 스크립트는 응답이 **명시적 `allow: true`(HTTP 200)** 일 때만 종료 코드 0이고, 연결 실패·시간 초과·비-200·`allow !== true`·입력 오류·예외는 모두
 *   종료 코드 2 + 차단 사유 JSON(stdout)·문장(stderr)으로 끝난다(failClosed). 토큰은 어떤 출력에도 쓰지 않는다.
 *
 * 한계(보고서 §6): Grok의 훅 설정 파일 이름·키 이름(`settings.json`·`failClosed`·`timeout` 단위)과 종료 코드 규약은 TASK-115에서 실측하지 못했다
 * (등록·실행 미검증). Claude 훅 형식을 따랐고, 라이브 확인 뒤 이 파일의 상수만 고치면 된다. 격리 프로필에는 사용자의 Grok 인증이 없으므로
 * 첫 사용 전에 `GROK_HOME`을 이 프로필로 두고 한 번 로그인해야 한다(`GROK_LOGIN_HINT`). 인증 정보는 앱이 읽거나 복사하지 않는다.
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const GROK_ENV_BRIDGE_URL = 'AISTRO_GROK_BRIDGE_URL';
export const GROK_ENV_BRIDGE_TOKEN = 'AISTRO_GROK_BRIDGE_TOKEN';
export const GROK_ENV_HOOK_TIMEOUT_MS = 'AISTRO_GROK_HOOK_TIMEOUT_MS';
export const GROK_ENV_HOME = 'GROK_HOME';
export const GROK_HOOK_SCRIPT_NAME = 'aistro-pretooluse-hook.cjs';
export const GROK_SETTINGS_NAME = 'settings.json';
/** 훅 클라이언트가 브리지 응답을 기다리는 기본 시간(사용자 승인 카드 대기 포함). 브리지의 사용자 결정 대기(5분)보다 길게 둔다. */
export const GROK_HOOK_DEFAULT_TIMEOUT_MS = 330_000;
export const GROK_LOGIN_HINT = '격리 Grok 프로필에는 로그인 정보가 없습니다. 환경 변수 GROK_HOME을 이 프로필 폴더로 지정한 터미널에서 grok 로그인을 한 번 마쳐 주세요(앱은 인증 정보를 읽거나 복사하지 않습니다).';

/** 훅 클라이언트 스크립트. 외부 패키지 0, Node 내장 `http`만 쓴다. 허용은 종료 코드 0 하나뿐이다. */
export const GROK_HOOK_SCRIPT = String.raw`'use strict';
// AI-Stro Grok PreToolUse 훅(failClosed). 허용: 종료 코드 0(응답이 HTTP 200이고 allow === true일 때만). 그 밖의 모든 경우: 종료 코드 2 + 차단 사유.
const http = require('node:http');
const BLOCK_EXIT = 2;
const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_REPLY_BYTES = 64 * 1024;
let finished = false;

function block(reason) {
  if (finished) return;
  finished = true;
  const text = String(reason || 'AI-Stro 승인 브리지에서 허용되지 않아 차단했습니다.').slice(0, 300);
  const exit = () => process.exit(BLOCK_EXIT);
  setTimeout(exit, 500).unref();
  try { process.stderr.on('error', () => {}); process.stderr.write(text + '\n'); } catch (error) { /* 무시 */ }
  try {
    process.stdout.on('error', exit);
    process.stdout.write(JSON.stringify({ decision: 'block', permissionDecision: 'deny', allow: false, reason: text }) + '\n', exit);
  } catch (error) { exit(); }
}

function allow() {
  if (finished) return;
  finished = true;
  process.exit(0);
}

process.on('uncaughtException', () => block('훅 스크립트 오류로 차단했습니다.'));
process.on('unhandledRejection', () => block('훅 스크립트 오류로 차단했습니다.'));

function main() {
  const rawUrl = process.env.AISTRO_GROK_BRIDGE_URL;
  const token = process.env.AISTRO_GROK_BRIDGE_TOKEN;
  if (!rawUrl || !token) return block('AI-Stro 승인 브리지 정보가 없어 차단했습니다.');
  let target;
  try { target = new URL(rawUrl); } catch (error) { return block('AI-Stro 승인 브리지 주소가 올바르지 않아 차단했습니다.'); }
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) return block('AI-Stro 승인 브리지는 루프백 주소만 허용해 차단했습니다.');
  let timeoutMs = Number(process.env.AISTRO_GROK_HOOK_TIMEOUT_MS);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 50 || timeoutMs > 3600000) timeoutMs = 330000;

  const chunks = [];
  let size = 0;
  process.stdin.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) return block('도구 호출 입력이 너무 커서 차단했습니다.');
    chunks.push(chunk);
  });
  process.stdin.on('error', () => block('도구 호출 입력을 읽지 못해 차단했습니다.'));
  process.stdin.on('end', () => {
    if (finished) return;
    const body = Buffer.concat(chunks);
    const hard = setTimeout(() => block('AI-Stro 승인 브리지 응답 시간이 지나 차단했습니다.'), timeoutMs + 1000);
    hard.unref();
    const request = http.request({
      host: '127.0.0.1', port: Number(target.port), path: target.pathname, method: 'POST', agent: false, timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': body.length, authorization: 'Bearer ' + token },
    }, (response) => {
      const parts = [];
      let received = 0;
      response.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_REPLY_BYTES) { request.destroy(); return block('AI-Stro 승인 브리지 응답이 너무 커서 차단했습니다.'); }
        parts.push(chunk);
      });
      response.on('error', () => block('AI-Stro 승인 브리지 응답을 받지 못해 차단했습니다.'));
      response.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (error) { parsed = null; }
        if (response.statusCode === 200 && parsed !== null && typeof parsed === 'object' && parsed.allow === true) return allow();
        const message = parsed !== null && typeof parsed === 'object' && typeof parsed.message === 'string' && parsed.message.length <= 200 ? parsed.message : null;
        block(message || 'AI-Stro 승인 브리지에서 허용되지 않아 차단했습니다.');
      });
    });
    request.on('timeout', () => { request.destroy(); block('AI-Stro 승인 브리지 응답 시간이 지나 차단했습니다.'); });
    request.on('error', () => block('AI-Stro 승인 브리지에 연결하지 못해 차단했습니다.'));
    request.end(body);
  });
}

try { main(); } catch (error) { block('훅 스크립트 오류로 차단했습니다.'); }
`;

export interface GrokProfile {
  /** 링크를 푼 격리 프로필 디렉터리(= `GROK_HOME`). */
  readonly profileDir: string;
  readonly settingsPath: string;
  readonly hookScriptPath: string;
  /** 훅 설정에 들어간 실행 명령(예: `"node" "C:\...\aistro-pretooluse-hook.cjs"`). 토큰·주소는 들어 있지 않다. */
  readonly hookCommand: string;
}

export interface GrokProfileOptions {
  /** 훅을 실행할 Node 실행 파일 이름 또는 경로(따옴표 불가). 기본 `node`. */
  readonly nodeCommand?: string;
  /** 훅 클라이언트가 기다리는 시간(ms). 설정 파일의 `timeout`(초)에도 반영된다. */
  readonly hookTimeoutMs?: number;
  /** 시험용 홈 디렉터리 교체(사용자 `~/.grok` 거부 검사의 기준). */
  readonly homeDir?: string;
}

const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
const within = (value: string, root: string) => value === root || value.startsWith(root + path.sep);

async function rejectUserGrokHome(target: string, home: string): Promise<void> {
  const canonicalHome = await realpath(home).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOENT') return home;
    throw error;
  });
  const roots = [...new Set([normalize(path.join(canonicalHome, '.grok')), normalize(path.join(home, '.grok'))])];
  const homes = [...new Set([normalize(canonicalHome), normalize(home)])];
  const check = (value: string) => {
    const canonical = normalize(value);
    if (homes.includes(canonical) || roots.some((root) => within(canonical, root))) throw new Error('격리 프로필 경로가 필요합니다.');
  };
  check(path.resolve(target));
  // 아직 없는 경로는 가장 가까운 기존 상위의 실제 경로로 다시 본다(링크·정션으로 사용자 설정을 가리키는 경우).
  let ancestor = path.resolve(target);
  for (;;) {
    const existing = await realpath(ancestor).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing !== null) {
      check(path.join(existing, path.relative(ancestor, path.resolve(target))));
      return;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('격리 프로필을 준비할 수 없습니다.');
    ancestor = parent;
  }
}

/** 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다(읽는 쪽이 반쯤 쓰인 파일을 보지 않게). 대상이 일반 파일이 아니면 거부한다. */
async function writeFileAtomically(file: string, content: string): Promise<void> {
  const existing = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing !== null && !existing.isFile()) throw new Error('격리 프로필 파일 경로가 일반 파일이 아닙니다.');
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
}

/** 격리 프로필을 만들고(이미 있으면 같은 내용으로 갱신) 훅 설정·스크립트를 쓴다. 토큰·주소는 쓰지 않는다. */
export async function ensureGrokProfile(profileDir: string, options: GrokProfileOptions = {}): Promise<GrokProfile> {
  const nodeCommand = options.nodeCommand ?? 'node';
  if (!/^[\w .:\\/()+-]+$/.test(nodeCommand) || nodeCommand.includes('"')) throw new Error('훅을 실행할 Node 경로가 올바르지 않습니다.');
  const timeoutMs = options.hookTimeoutMs ?? GROK_HOOK_DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) throw new Error('훅 대기 시간이 올바르지 않습니다.');
  const target = path.resolve(profileDir);
  const home = path.resolve(options.homeDir ?? homedir());
  await rejectUserGrokHome(target, home);
  await mkdir(target, { recursive: true, mode: 0o700 });
  const directory = await realpath(target);
  await rejectUserGrokHome(directory, home);

  const hookScriptPath = path.join(directory, GROK_HOOK_SCRIPT_NAME);
  if (hookScriptPath.includes('"')) throw new Error('격리 프로필 경로에 따옴표를 쓸 수 없습니다.');
  // Node 경로는 공백이 있을 때만 따옴표로 감싼다. `cmd /c`는 맨 앞 따옴표를 벗겨 명령을 깨뜨릴 수 있다.
  const quotedNode = /\s/.test(nodeCommand) ? `"${nodeCommand}"` : nodeCommand;
  const hookCommand = `${quotedNode} "${hookScriptPath}"`;
  const settingsPath = path.join(directory, GROK_SETTINGS_NAME);
  const settings = {
    hooks: {
      PreToolUse: [{
        matcher: '*',
        hooks: [{ type: 'command', command: hookCommand, timeout: Math.ceil(timeoutMs / 1000) + 10, failClosed: true }],
      }],
    },
  };
  await writeFileAtomically(hookScriptPath, GROK_HOOK_SCRIPT);
  await writeFileAtomically(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return { profileDir: directory, settingsPath, hookScriptPath, hookCommand };
}

/**
 * Grok 프로세스에 줄 환경 변수 덮어쓰기: 격리 프로필(`GROK_HOME`) + 브리지 주소·토큰(+ 훅 대기 시간). 이 값은 자식 환경에만 주고 디스크·로그에는 남기지 않는다.
 * 호출자는 이 위에 기존 환경(필요한 시스템 변수)을 깔아 쓴다.
 */
export function buildGrokLaunchEnv(
  profile: Pick<GrokProfile, 'profileDir'>,
  bridge: { readonly env: Readonly<Record<string, string>> },
  options: { readonly hookTimeoutMs?: number } = {},
): Record<string, string> {
  const url = bridge.env[GROK_ENV_BRIDGE_URL];
  const token = bridge.env[GROK_ENV_BRIDGE_TOKEN];
  if (typeof url !== 'string' || url === '' || typeof token !== 'string' || token === '') throw new Error('승인 브리지 정보가 없습니다.');
  return {
    [GROK_ENV_HOME]: profile.profileDir,
    [GROK_ENV_BRIDGE_URL]: url,
    [GROK_ENV_BRIDGE_TOKEN]: token,
    [GROK_ENV_HOOK_TIMEOUT_MS]: String(options.hookTimeoutMs ?? GROK_HOOK_DEFAULT_TIMEOUT_MS),
  };
}
