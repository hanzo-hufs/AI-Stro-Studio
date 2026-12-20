import { readFileSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import type { HighCostRule, LaunchConstraint, ModelSelection } from '../../../contracts/cli-adapter';

export type AdapterErrorCode = 'FORBIDDEN_ARG' | 'INVALID_VALUE' | 'NOT_FOUND' | 'UNSAFE_COMMAND' | 'HIGH_COST_APPROVAL_REQUIRED';

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;

  constructor(code: AdapterErrorCode, message: string) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
  }
}

// ── 금지 플래그 방어 검증 ─────────────────────────────────────────────
// 권한·승인·샌드박스를 우회하는 인자는 어떤 경로(기본값·사용자 추가 인자)로 들어와도 실행 명세를 만들지 않는다.
const FORBIDDEN_FLAGS = new Set([
  '--yolo',
  '--full-auto',
  // TASK-017 §4-3: 프로필·설정 파일 선택, 작업 폴더 밖 접근 확장, 권한 판단 외부 위임은 승인·샌드박스 정책을 바꿀 수 있다.
  '--profile',
  '-p',
  '--settings',
  '--setting-sources',
  '--add-dir',
  '--permission-prompt-tool',
  '--allow-all',
  '--allow-all-tools',
  '--allow-all-paths',
  '--allow-all-urls',
]);
const FORBIDDEN_PREFIXES = ['--dangerously-', '--allow-dangerously-'];
/** 위치와 무관하게 이 값이 든 인자는 거부(예: --settings JSON 안의 defaultMode). */
const FORBIDDEN_SUBSTRING = /bypasspermissions|danger-full-access|dangerously/i;
/** 값을 붙여 쓸 수 있는 짧은 플래그(-sVALUE, -s=VALUE). */
const SHORT_VALUE_FLAGS = new Set(['-s', '-a', '-c', '-p']);
const FORBIDDEN_VALUES: readonly { readonly flags: readonly string[]; readonly value: RegExp }[] = [
  { flags: ['--permission-mode'], value: /^bypassPermissions$/i },
  { flags: ['-s', '--sandbox'], value: /^danger-full-access$/i },
  { flags: ['-a', '--ask-for-approval'], value: /^never$/i },
  { flags: ['--approval-mode'], value: /^yolo$/i },
  // 승인·샌드박스 설정 키 덮어쓰기는 값(이스케이프·따옴표 변형 포함)과 무관하게 거부한다.
  // 프로필 키(profile · profiles.<이름>.*)도 같은 이유로 거부한다(model_reasoning_effort 등 다른 키는 통과).
  { flags: ['-c', '--config'], value: /^\s*["']?(?:approval_policy|sandbox_mode|sandbox_permissions|sandbox_workspace_write|profiles?)\b/i },
];

function splitArg(arg: string): { flag: string; inline: string | undefined } {
  if (arg.startsWith('--')) {
    const eq = arg.indexOf('=');
    return eq > 0 ? { flag: arg.slice(0, eq), inline: arg.slice(eq + 1) } : { flag: arg, inline: undefined };
  }
  const short = arg.slice(0, 2);
  if (arg.length > 2 && SHORT_VALUE_FLAGS.has(short)) return { flag: short, inline: arg.slice(2).replace(/^=/, '') };
  return { flag: arg, inline: undefined };
}

/** 첫 번째 금지 인자(값 결합형은 "플래그 값")를 돌려준다. 없으면 null. */
export function findForbiddenArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    const { flag, inline } = splitArg(arg);
    const lower = flag.toLowerCase();
    if (FORBIDDEN_FLAGS.has(lower) || FORBIDDEN_PREFIXES.some((p) => lower.startsWith(p))) return arg;
    for (const rule of FORBIDDEN_VALUES) {
      if (!rule.flags.includes(lower)) continue;
      const value = inline ?? args[i + 1];
      if (value !== undefined && rule.value.test(value)) return `${flag} ${value}`;
    }
    if (FORBIDDEN_SUBSTRING.test(arg)) return arg;
  }
  return null;
}

export function assertNoForbiddenArgs(args: readonly string[]): void {
  const found = findForbiddenArg(args);
  if (found !== null) throw new AdapterError('FORBIDDEN_ARG', `금지된 인자라 실행하지 않습니다: ${found}`);
}

// ── 플랫폼 실행 제약(DEC-30 ①) ───────────────────────────────────────
export function constraintApplies(c: LaunchConstraint, platform: NodeJS.Platform, osBuild: number | null): boolean {
  return platform === c.platform && (osBuild === null || osBuild <= c.maxOsBuild);
}

function removeSequence(args: readonly string[], seq: readonly string[]): string[] {
  const out: string[] = [];
  const [flag, value] = seq;
  for (let i = 0; i < args.length; ) {
    if (seq.length > 0 && seq.every((s, k) => args[i + k] === s)) {
      i += seq.length;
      continue;
    }
    if (seq.length === 2 && args[i] === `${flag}=${value}`) {
      i += 1;
      continue;
    }
    const arg = args[i];
    if (arg !== undefined) out.push(arg);
    i += 1;
  }
  return out;
}

/** 적용 대상 플랫폼이면 금지 인자 순서쌍을 자동 배제한다(예: Windows 10에서 agy `--mode auto`). */
export function applyLaunchConstraints(
  args: readonly string[],
  constraints: readonly LaunchConstraint[],
  platform: NodeJS.Platform,
  osBuild: number | null,
): string[] {
  let out = [...args];
  for (const c of constraints) {
    if (!constraintApplies(c, platform, osBuild)) continue;
    for (const seq of c.forbiddenArgs) out = removeSequence(out, seq);
  }
  return out;
}

// ── 값 검증 ───────────────────────────────────────────────────────────
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
const SESSION_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TASK_ID = /^TASK-\d{3}(?:-R\d+)?$/;

export function isSafeSessionRef(ref: string): boolean {
  return SESSION_REF.test(ref) && !ref.includes('..') && !ref.endsWith('.');
}

export function assertModelName(model: string): void {
  if (!MODEL_NAME.test(model)) throw new AdapterError('INVALID_VALUE', `모델 이름 형식이 올바르지 않습니다: ${JSON.stringify(model)}`);
}

export function assertSessionRef(ref: string): void {
  if (!isSafeSessionRef(ref)) throw new AdapterError('INVALID_VALUE', `세션 참조 형식이 올바르지 않습니다: ${JSON.stringify(ref)}`);
}

export function assertTaskId(taskId: string): void {
  if (!TASK_ID.test(taskId)) throw new AdapterError('INVALID_VALUE', `작업 ID 형식이 올바르지 않습니다: ${JSON.stringify(taskId)}`);
}

// ── 초고비용 판정(DEC-29 ②, G-19) ───────────────────────────────────
/** effort 표기를 정규화한다. "extra high"·"extra-high"·"x-high" → "xhigh". */
export function normalizeEffort(effort: string): string {
  const spaced = effort.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (spaced === 'extra high' || spaced === 'extrahigh' || spaced === 'x high') return 'xhigh';
  return spaced.replace(/ /g, '');
}

function effortRank(efforts: readonly string[], effort: string): number {
  return efforts.indexOf(normalizeEffort(effort));
}

/** 선택이 초고비용 등급인지. 모르는 effort 값은 안전하게 초고비용으로 본다. */
export function isHighCostSelection(selection: ModelSelection, rule: HighCostRule, efforts: readonly string[]): boolean {
  const model = selection.model.toLowerCase();
  if (rule.modelNameIncludes.some((name) => name !== '' && model.includes(name.toLowerCase()))) return true;
  if (selection.effort === null || rule.effortAtOrAbove === null) return false;
  const rank = effortRank(efforts, selection.effort);
  if (rank < 0) return true;
  const threshold = effortRank(efforts, rule.effortAtOrAbove);
  return threshold >= 0 && rank >= threshold;
}

/**
 * C-01 `isHighCostUpgrade`: to가 초고비용이고 from이 아니면 true.
 * 둘 다 초고비용이면 모델이 바뀌거나 effort가 오를 때 true(내려가거나 그대로면 false).
 */
export function isHighCostUpgrade(from: ModelSelection, to: ModelSelection, rule: HighCostRule, efforts: readonly string[]): boolean {
  if (!isHighCostSelection(to, rule, efforts)) return false;
  if (!isHighCostSelection(from, rule, efforts)) return true;
  if (from.model.toLowerCase() !== to.model.toLowerCase()) return true;
  const fromRank = from.effort === null ? -1 : effortRank(efforts, from.effort);
  const toRank = to.effort === null ? -1 : effortRank(efforts, to.effort);
  if (to.effort !== null && toRank < 0) return true;
  return toRank > fromRank;
}

// ── 버전 ──────────────────────────────────────────────────────────────
export function parseVersion(output: string): string | null {
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null;
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** ">=2.1.0 <3.0.0" 같은 공백 구분 범위를 판정한다. 해석할 수 없으면 false. */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (v === null) return false;
  const vParts = v.split('.').map(Number);
  for (const token of range.trim().split(/\s+/)) {
    const m = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(token);
    if (!m || m[2] === undefined) return false;
    const cmp = compareVersions(vParts, m[2].split('.').map(Number));
    const op = m[1] ?? '=';
    const ok = op === '>=' ? cmp >= 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0 : op === '<' ? cmp < 0 : cmp === 0;
    if (!ok) return false;
  }
  return true;
}

// ── .cmd 래핑(명령 주입 방지) ─────────────────────────────────────────
const CMD_META = /[&|<>^%!"\r\n]/;
const WHITESPACE = /\s/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_NPM_SHIM_BYTES = 8192;
const NPM_SHIM_LINE = /"%_prog%"[ \t]+"%dp0%\\?([^"\r\n]+)"[ \t]+%\*[ \t]*\r?$/m;

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * 표준 Windows npm Node.js `.cmd` 쉼(`codex.cmd`·`copilot.cmd`·`gemini.cmd` 등)을
 * 검증해 `cmd.exe` 없이 Node 프로세스로 직접 실행할 수 있는 대상으로 해소한다.
 * 형식이 다르거나 검증에 실패하면 `null`을 반환해 기존 `cmd.exe` + `CMD_META` 경로로 폴백한다.
 */
export function resolveNpmCmdShim(command: string, args: readonly string[]): { command: string; args: string[] } | null {
  if (!/\.cmd$/i.test(command) || CMD_META.test(command)) return null;

  let content: string;
  try {
    const st = statSync(command);
    if (!st.isFile() || st.size > MAX_NPM_SHIM_BYTES) return null;
    content = readFileSync(command, 'utf8');
  } catch {
    return null;
  }

  const match = NPM_SHIM_LINE.exec(content);
  const relPath = match?.[1];
  if (relPath === undefined) return null;
  if (!/^node_modules\\/i.test(relPath)) return null;
  if (!/\.(?:js|cjs|mjs)$/i.test(relPath)) return null;
  if (CMD_META.test(relPath) || CONTROL_CHARS.test(relPath)) return null;
  if (relPath.split(/[\\/]/).some((seg) => seg === '' || seg === '..')) return null;

  const dir = win32.dirname(command);
  const scriptPath = win32.resolve(dir, relPath);
  const nodeModulesRoot = `${win32.resolve(dir, 'node_modules')}\\`;
  if (!scriptPath.toLowerCase().startsWith(nodeModulesRoot.toLowerCase())) return null;
  if (!isRegularFile(scriptPath)) return null;

  if (args.some((arg) => arg.includes('\0'))) {
    throw new AdapterError('UNSAFE_COMMAND', '인자에 NUL 바이트가 포함되어 실행할 수 없습니다.');
  }

  const localNode = win32.join(dir, 'node.exe');
  const nodeBin = isRegularFile(localNode) ? localNode : 'node';
  return { command: nodeBin, args: [scriptPath, ...args] };
}

function argumentRejectReason(arg: string): string {
  if (arg === '') return '빈 인자';
  if (CMD_META.test(arg)) return '메타문자 포함';
  return '공백 포함';
}

/**
 * `.cmd`/`.bat`는 CreateProcess로 직접 실행할 수 없어 `cmd.exe /d /c <파일> ...`로 감싼다.
 * 표준 npm `.cmd` 쉼은 `resolveNpmCmdShim()`으로 Node를 직접 실행해 셸 재해석 위험을 없앤다.
 * 그 외 `.cmd`/`.bat`는 cmd.exe가 인자를 다시 해석하므로 메타문자·공백·빈 값이 있는 인자는 거부한다.
 */
export function wrapForWindows(command: string, args: readonly string[], comSpec: string): { command: string; args: string[] } {
  if (!/\.(cmd|bat)$/i.test(command)) return { command, args: [...args] };
  if (CMD_META.test(command)) throw new AdapterError('UNSAFE_COMMAND', `실행 파일 경로에 cmd 메타문자가 있습니다: ${command}`);
  const direct = resolveNpmCmdShim(command, args);
  if (direct !== null) return direct;
  for (const arg of args) {
    if (arg === '' || CMD_META.test(arg) || WHITESPACE.test(arg)) {
      // CRASH-A12: 공백·메타문자가 든 인자는 따옴표 재해석 위험이 있어 거절하고, 사유를 사용자에게 그대로 전달한다.
      const reason = argumentRejectReason(arg);
      throw new AdapterError('UNSAFE_COMMAND', `cmd.exe로 넘길 수 없는 인자입니다(${reason}): ${JSON.stringify(arg)}`);
    }
  }
  return { command: comSpec, args: ['/d', '/c', command, ...args] };
}
