/**
 * DEC-43 · DEC-44: 3사 공식 CLI 요금제 및 실시간 남은 한도(`%` · 복구 시각) 자동 감지 모듈 (토큰 0원).
 *
 * 실측 근거(2026-12-14 Windows 10):
 * - Claude: `claude auth status` JSON → `loggedIn`, `planTier` / `subscriptionType`
 * - Codex: `codex.cmd app-server` JSON-RPC(`jsonrpc-lite`) → `account/read`(`planType`) + `account/rateLimits/read`(`primary`/`secondary` `usedPercent`·`resetsAt`)
 * - Gemini (`agy`): `agy usage` TSV → `Gemini Models` 5시간 / 주간 `Remaining %` + ISO 복구 시각
 *
 * 보안 원칙:
 * - 이메일·계정 ID·조직명·토큰은 절대 반환 객체에 담지 않는다(C-07 보안 규칙 5).
 * - 실패·미설치·시간 초과 시 절대 예외를 던지지 않고 `source: 'unavailable'` 스냅샷을 돌려준다.
 */

import { execFile } from 'node:child_process';
import { GROK_CLI_ID, type CliId, type GrokCliId, type SubscriptionCliId } from '../../../contracts/cli-adapter';
import type { DeepSeekQuotaPayload, GrokQuotaPayload } from '../../../contracts/ipc-channels';
import { GROK_USAGE_ARGS, parseGrokUsageOutput, type GrokUsageWindow } from '../grok/usage-parser';
import { filterDriverEnvForCli } from './core/api-token-env';
import { JsonRpcClient } from './core/jsonrpc-client';
import { createNdjsonJsonReader } from './core/ndjson-framer';
import { ProcessRunner, createLaunchEnv, resolveSpawnTarget, type SpawnLike } from './core/process-runner';
import { redactEmails, truncateChars } from './core/truncate';

/** DEC-43 4단계 봇 한도 컨디션: 쌩쌩(30%↑) · 피곤(15~30%) · 고열(1~15%) · 방전(0%). */
export type BotConditionTier = 'fresh' | 'tired' | 'overheated' | 'exhausted';

export interface QuotaWindowSnapshot {
  readonly windowLabel: '5h' | 'weekly' | 'monthly';
  readonly remainingPct: number;
  readonly usedPct: number;
  readonly resetsAt: string | null;
}

export type LiveQuotaWindowUpdate = Partial<Pick<QuotaWindowSnapshot, 'remainingPct' | 'resetsAt'>>;
export type LiveQuotaUpdate = Readonly<Partial<Record<'fiveHour' | 'weekly', LiveQuotaWindowUpdate>>>;

export interface CliQuotaSnapshot {
  readonly cli: CliId;
  readonly detectedAt: string;
  readonly installed: boolean;
  readonly loggedIn: boolean | null;
  /** 앱 개인 요금제 드롭다운 정규화 ID(예: 'pro', 'max5x', 'plus', 'free'). 감지 불가면 null. */
  readonly detectedPlan: string | null;
  /** 사용자 표시용 안전 요금제 문자열(이메일·계정 ID 미포함). */
  readonly rawPlanLabel: string | null;
  readonly fiveHour: QuotaWindowSnapshot | null;
  readonly weekly: QuotaWindowSnapshot | null;
  readonly condition: BotConditionTier;
  readonly source: 'cli-live' | 'cli-plan-only' | 'unavailable';
  readonly error: string | null;
}

export interface AllCliQuotasResult {
  readonly claude: CliQuotaSnapshot;
  readonly codex: CliQuotaSnapshot;
  readonly agy: CliQuotaSnapshot;
  readonly copilot: CliQuotaSnapshot;
  /** TASK-138: 5번째 AI 딥시크(`main/quota/deepseek-quota.ts`가 채운다). `probeAllCliQuotas`는 4종만 감지하고 이 필드는 호출부가 더한다. */
  readonly deepseek?: DeepSeekQuotaPayload;
  /** TASK-156: 6번째 AI Grok(`probeGrokQuota`가 채운다). `probeAllCliQuotas`는 4종만 감지하고 이 필드는 호출부가 더한다. */
  readonly grok?: GrokQuotaPayload;
}

export type ExecCommandOutput = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly error: string };
export type ExecCommandLike = (command: string, args: readonly string[], timeoutMs: number) => Promise<ExecCommandOutput>;

export interface CodexRpcProbeResult {
  readonly account: unknown;
  readonly rateLimits: unknown;
}

export interface QuotaProbeDeps {
  readonly commands: Readonly<Record<SubscriptionCliId, string | null>>;
  /** GitHub CLI(`gh.exe`) 경로. Copilot 실시간 요금제·프리미엄 잔여 한도 0토큰 조회에 사용. */
  readonly ghCommand?: string | null;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly platform?: NodeJS.Platform;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  readonly exec?: ExecCommandLike;
  readonly probeCodexRpc?: (command: string, timeoutMs: number) => Promise<CodexRpcProbeResult>;
  readonly spawn?: SpawnLike;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function isoFromEpochSeconds(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function safeIso(text: string | null): string | null {
  if (text === null) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** DEC-43 확정 경계: 0% 방전 / 1~15% 고열 / 15~30% 피곤 / 30% 초과 쌩쌩. */
export function computeBotCondition(remainingPct: number | null): BotConditionTier {
  if (remainingPct === null || !Number.isFinite(remainingPct)) return 'fresh';
  if (remainingPct <= 0) return 'exhausted';
  if (remainingPct < 15) return 'overheated';
  if (remainingPct <= 30) return 'tired';
  return 'fresh';
}

export function normalizeDetectedPlan(cli: CliId, raw: string | null): string | null {
  if (raw === null) return null;
  const lower = raw.toLowerCase().replace(/[\s_-]+/g, '');
  if (cli === 'claude') {
    if (lower.includes('max20') || lower.includes('ultra')) return 'ultra';
    if (lower.includes('max')) return 'max';
    if (lower.includes('pro')) return 'pro';
    return null;
  }
  if (cli === 'codex') {
    if (lower.includes('pro500')) return 'pro_500';
    if (lower.includes('pro100')) return 'pro_100';
    if (lower.includes('pro')) return 'pro_200';
    if (lower.includes('plus')) return 'plus';
    if (lower.includes('go')) return 'go';
    if (lower.includes('free')) return 'free';
    return null;
  }
  if (cli === 'copilot') {
    if (lower.includes('proplus') || lower.includes('enterprise')) return 'pro_plus';
    if (lower.includes('educational') || lower.includes('student')) return 'pro_student';
    if (lower.includes('individual') || lower.includes('pro')) return 'pro';
    if (lower.includes('free')) return 'free';
    return null;
  }
  if (lower.includes('ultra20')) return 'ultra_20x';
  if (lower.includes('ultra')) return 'ultra_5x';
  if (lower.includes('pro')) return 'pro';
  if (lower.includes('plus')) return 'plus';
  if (lower.includes('free')) return 'free';
  return null;
}

/** `claude auth status` JSON 순수 파서(계정 이메일·조직 ID 폐기). */
export function parseClaudeAuthStatus(stdout: string, detectedAt: string): CliQuotaSnapshot {
  try {
    const data = rec(JSON.parse(stdout));
    if (!data) {
      return unavailableSnapshot('claude', detectedAt, true, 'Claude 인증 상태 JSON 형식이 올바르지 않습니다.');
    }
    const loggedIn = typeof data['loggedIn'] === 'boolean' ? data['loggedIn'] : null;
    const rawTier = str(data['planTier']) ?? str(data['subscriptionType']);
    const detectedPlan = normalizeDetectedPlan('claude', rawTier);
    return {
      cli: 'claude',
      detectedAt,
      installed: true,
      loggedIn,
      detectedPlan,
      rawPlanLabel: rawTier,
      fiveHour: null,
      weekly: null,
      condition: 'fresh',
      source: detectedPlan !== null || loggedIn !== null ? 'cli-plan-only' : 'unavailable',
      error: null,
    };
  } catch {
    return unavailableSnapshot('claude', detectedAt, true, 'Claude 인증 상태 응답을 해석하지 못했습니다.');
  }
}

/** `codex app-server` `account/read` + `account/rateLimits/read` 순수 파서(계정 이메일·userId 폐기). */
export function parseCodexAccountAndLimits(accountResult: unknown, rateLimitsResult: unknown, detectedAt: string): CliQuotaSnapshot {
  const accWrap = rec(accountResult);
  const acc = rec(accWrap?.['account']);
  const limitsWrap = rec(rateLimitsResult);
  const limits = rec(limitsWrap?.['rateLimits']);

  const rawPlan = str(acc?.['planType']) ?? str(limits?.['planType']);
  const detectedPlan = normalizeDetectedPlan('codex', rawPlan);
  const loggedIn = acc !== null ? true : accWrap?.['requiresOpenaiAuth'] === true ? false : null;

  const parseWindow = (raw: unknown, label: '5h' | 'weekly'): QuotaWindowSnapshot | null => {
    const w = rec(raw);
    if (!w) return null;
    const used = num(w['usedPercent']);
    if (used === null) return null;
    const usedPct = clampPct(used);
    return {
      windowLabel: label,
      usedPct,
      remainingPct: clampPct(100 - usedPct),
      resetsAt: isoFromEpochSeconds(num(w['resetsAt'])),
    };
  };

  let fiveHour = parseWindow(limits?.['primary'], '5h');
  const weekly = parseWindow(limits?.['secondary'], 'weekly');

  if (limitsWrap?.['ordinaryUsageAllowed'] === false && fiveHour !== null && fiveHour.remainingPct > 0) {
    fiveHour = { ...fiveHour, usedPct: 100, remainingPct: 0 };
  }

  const effectiveRemaining = fiveHour?.remainingPct ?? weekly?.remainingPct ?? null;
  const hasLive = fiveHour !== null || weekly !== null;
  return {
    cli: 'codex',
    detectedAt,
    installed: true,
    loggedIn,
    detectedPlan,
    rawPlanLabel: rawPlan,
    fiveHour,
    weekly,
    condition: computeBotCondition(effectiveRemaining),
    source: hasLive ? 'cli-live' : detectedPlan !== null ? 'cli-plan-only' : 'unavailable',
    error: null,
  };
}

/** `agy usage` TSV 출력 순수 파서(`Gemini Models` 5시간/주간 잔여 %·복구 시각 추출). */
export function parseAgyUsageOutput(stdout: string, detectedAt: string): CliQuotaSnapshot {
  let fiveHour: QuotaWindowSnapshot | null = null;
  let weekly: QuotaWindowSnapshot | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length < 3) continue;
    const group = cols[0]!.toLowerCase();
    if (!group.includes('gemini')) continue;
    const metric = cols[1]!.toLowerCase();
    const pctMatch = /(\d{1,3})\s*%/.exec(cols[2]!);
    if (!pctMatch) continue;
    const remainingPct = clampPct(Number(pctMatch[1]));
    const resetsAt = safeIso(cols[3] ?? null);
    const snapshot: QuotaWindowSnapshot = {
      windowLabel: metric.includes('five hour') || metric.includes('5 hour') ? '5h' : 'weekly',
      remainingPct,
      usedPct: clampPct(100 - remainingPct),
      resetsAt,
    };
    if (snapshot.windowLabel === '5h') fiveHour = snapshot;
    else if (metric.includes('weekly')) weekly = snapshot;
  }

  const effectiveRemaining = fiveHour?.remainingPct ?? weekly?.remainingPct ?? null;
  const hasLive = fiveHour !== null || weekly !== null;
  return {
    cli: 'agy',
    detectedAt,
    installed: true,
    loggedIn: hasLive ? true : null,
    detectedPlan: null,
    rawPlanLabel: null,
    fiveHour,
    weekly,
    condition: computeBotCondition(effectiveRemaining),
    source: hasLive ? 'cli-live' : 'unavailable',
    error: hasLive ? null : 'agy usage 출력에서 Gemini 한도 항목을 찾지 못했습니다.',
  };
}

/** `gh api /copilot_internal/user` JSON 순수 파서(DEC-47, 이메일·토큰·계정 식별자 0건 추출). */
export function parseCopilotInternalUser(stdout: string, detectedAt: string): CliQuotaSnapshot {
  try {
    const data = rec(JSON.parse(stdout));
    if (!data) {
      return unavailableSnapshot('copilot', detectedAt, true, 'Copilot 사용자 상태 JSON 형식이 올바르지 않습니다.');
    }
    const sku = str(data['access_type_sku']);
    const plan = str(data['copilot_plan']);
    const cliEnabled = typeof data['cli_enabled'] === 'boolean' ? data['cli_enabled'] : null;
    if (sku === 'no_access' || cliEnabled === false) {
      return {
        cli: 'copilot',
        detectedAt,
        installed: true,
        loggedIn: true,
        detectedPlan: null,
        rawPlanLabel: sku ?? plan,
        fiveHour: null,
        weekly: null,
        condition: 'fresh',
        source: 'unavailable',
        error: 'GitHub Copilot CLI 혜택 활성화가 필요합니다.',
      };
    }

    const detectedPlan = normalizeDetectedPlan('copilot', sku) ?? normalizeDetectedPlan('copilot', plan);
    const resetDate = safeIso(str(data['quota_reset_date']));
    const snapshots = rec(data['quota_snapshots']);
    const premium = rec(snapshots?.['premium_interactions']);
    const chat = rec(snapshots?.['chat']);

    let monthly: QuotaWindowSnapshot | null = null;
    const premPct = num(premium?.['percent_remaining']);
    if (premPct !== null) {
      const remainingPct = clampPct(premPct);
      monthly = {
        windowLabel: 'monthly',
        remainingPct,
        usedPct: clampPct(100 - remainingPct),
        resetsAt: resetDate,
      };
    } else if (chat?.['unlimited'] === true) {
      monthly = { windowLabel: 'monthly', remainingPct: 100, usedPct: 0, resetsAt: resetDate };
    }

    const hasLive = monthly !== null;
    return {
      cli: 'copilot',
      detectedAt,
      installed: true,
      loggedIn: true,
      detectedPlan,
      rawPlanLabel: sku ?? plan,
      fiveHour: null,
      weekly: monthly,
      condition: computeBotCondition(monthly?.remainingPct ?? null),
      source: hasLive ? 'cli-live' : detectedPlan !== null ? 'cli-plan-only' : 'unavailable',
      error: null,
    };
  } catch {
    return unavailableSnapshot('copilot', detectedAt, true, 'Copilot 한도 응답을 해석하지 못했습니다.');
  }
}

function unavailableSnapshot(cli: CliId, detectedAt: string, installed: boolean, error: string): CliQuotaSnapshot {
  return {
    cli,
    detectedAt,
    installed,
    loggedIn: null,
    detectedPlan: null,
    rawPlanLabel: null,
    fiveHour: null,
    weekly: null,
    condition: 'fresh',
    source: 'unavailable',
    error: truncateChars(redactEmails(error), 200),
  };
}

function createDefaultExec(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): ExecCommandLike {
  const comSpec = env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe';
  return (command, args, timeoutMs) =>
    new Promise<ExecCommandOutput>((resolve) => {
      try {
        const target = resolveSpawnTarget(command, args, platform, comSpec);
        execFile(target.command, target.args, { env: { ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
          if (err) {
            resolve({ ok: false, error: err.message });
            return;
          }
          resolve({ ok: true, stdout: String(stdout) });
        });
      } catch (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });
}

async function defaultProbeCodexRpc(
  command: string,
  timeoutMs: number,
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  spawn?: SpawnLike,
): Promise<CodexRpcProbeResult> {
  let rpc: JsonRpcClient | null = null;
  const framer = createNdjsonJsonReader({
    onMessage: (value) => rpc?.handleMessage(value),
  });
  const runner = new ProcessRunner({
    command,
    args: ['app-server'],
    cwd: process.cwd(),
    env,
    platform,
    ...(spawn === undefined ? {} : { spawn }),
    closeGraceMs: 1_000,
    killWaitMs: 1_000,
    onStdout: (chunk) => framer.push(chunk),
  });
  rpc = new JsonRpcClient({
    flavor: 'jsonrpc-lite',
    defaultTimeoutMs: timeoutMs,
    send: (line) => runner.write(line),
  });
  try {
    runner.start();
    await rpc.request('initialize', { clientInfo: { name: 'ai-stro-quota-probe', version: '1.0.0' } }, timeoutMs);
    rpc.notify('initialized');
    const [account, rateLimits] = await Promise.all([
      rpc.request('account/read', {}, timeoutMs).catch(() => null),
      rpc.request('account/rateLimits/read', {}, timeoutMs).catch(() => null),
    ]);
    return { account, rateLimits };
  } finally {
    rpc.close('한도 조회 완료');
    await runner.close();
  }
}

// ── TASK-154: 6번째 AI Grok Build 한도 프로브 ───────────────────────────────

/**
 * Grok 한도 스냅샷. `CliQuotaSnapshot`과 같은 모양이지만 `cli`가 `'grok'`다(구독형 4종 `snapshots`와 따로 두는 선택 필드용 — `CliId`는 TASK-156에서 Grok을 담게 되었다).
 * 이메일·계정 ID·토큰·출력 원문은 담지 않는다.
 */
export type GrokQuotaSnapshot = Omit<CliQuotaSnapshot, 'cli'> & { readonly cli: GrokCliId };

/** `grok usage --json` 실행 결과(종료 코드·표준 출력·표준 오류를 모두 받는다 — 비-0 종료도 해석 대상이다). */
export interface GrokUsageExecResult {
  readonly stdout: string;
  readonly stderr: string;
  /** 정상 종료 코드. 신호·시간 초과·실행 실패면 null. */
  readonly exitCode: number | null;
  readonly timedOut?: boolean;
  /** 실행 파일을 띄우지 못했으면 오류 코드(예: 'ENOENT'). */
  readonly spawnError?: string | null;
}
export type GrokUsageExec = (command: string, args: readonly string[], timeoutMs: number, env: Readonly<Record<string, string>>) => Promise<GrokUsageExecResult>;

export interface GrokQuotaProbeOptions {
  /** `grok` 실행 파일. 없으면(null) 미설치 스냅샷. */
  readonly command: string | null;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly platform?: NodeJS.Platform;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  /** 지정하면 `GROK_HOME`을 이 폴더로 바꾼다. 기본은 사용자의 기존 로그인(읽기 전용 조회라 도구 실행 없음)을 그대로 쓴다. */
  readonly grokHome?: string;
  readonly exec?: GrokUsageExec;
}

function createGrokUsageExec(platform: NodeJS.Platform): GrokUsageExec {
  return (command, args, timeoutMs, env) =>
    new Promise<GrokUsageExecResult>((resolve) => {
      try {
        const comSpec = env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe';
        const target = resolveSpawnTarget(command, args, platform, comSpec);
        execFile(target.command, target.args, { env: { ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
          const failure = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null }) | null;
          if (failure === null) {
            resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: 0 });
            return;
          }
          const code = typeof failure.code === 'number' ? failure.code : null;
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            exitCode: code,
            timedOut: failure.killed === true || failure.signal === 'SIGTERM',
            spawnError: typeof failure.code === 'string' ? failure.code : null,
          });
        });
      } catch (error) {
        resolve({ stdout: '', stderr: '', exitCode: null, spawnError: error instanceof Error ? error.name : 'EXEC' });
      }
    });
}

function grokUnavailable(detectedAt: string, installed: boolean, loggedIn: boolean | null, error: string): GrokQuotaSnapshot {
  return { ...unavailableSnapshot(GROK_CLI_ID, detectedAt, installed, error), cli: GROK_CLI_ID, loggedIn };
}

/** Grok 사용량 창 라벨을 5시간/주간/월간으로 분류한다(모르면 null). */
function classifyGrokWindow(label: string | null): 'fiveHour' | 'weekly' | 'monthly' | null {
  const text = (label ?? '').toLowerCase();
  if (/5\s*-?\s*h|five|hour|5시간|session|rolling/.test(text)) return 'fiveHour';
  if (/week|7\s*-?\s*d|주간/.test(text)) return 'weekly';
  if (/month|30\s*-?\s*d|월간/.test(text)) return 'monthly';
  return null;
}

/**
 * `grok usage --json` 해석 결과를 스냅샷으로 바꾼다(순수 함수).
 * 라벨로 5시간/주간을 정하고, 라벨을 모르는 창은 비어 있는 자리(5시간 → 주간)에 순서대로 넣는다. 월간 창은 주간 자리에 `monthly` 라벨로 둔다(Copilot과 같은 방식).
 * 컨디션은 5시간·주간 중 더 적게 남은 값 기준이다(`quota-service`와 같은 규칙).
 */
export function grokQuotaFromUsage(usage: ReturnType<typeof parseGrokUsageOutput>, detectedAt: string): GrokQuotaSnapshot {
  if (!usage.available) {
    const error = usage.reason === 'not-authenticated' ? 'Grok 로그인이 필요합니다.'
      : usage.reason === 'nonzero-exit' ? 'Grok 사용량을 조회하지 못했습니다(미인증이거나 오류).'
      : usage.reason === 'empty-output' ? 'Grok 사용량 응답이 비어 있습니다.'
      : usage.reason === 'invalid-json' ? 'Grok 사용량 응답을 해석하지 못했습니다.'
      : 'Grok 사용량 응답에서 한도 항목을 찾지 못했습니다.';
    return grokUnavailable(detectedAt, true, usage.reason === 'not-authenticated' ? false : null, error);
  }
  let fiveHour: QuotaWindowSnapshot | null = null;
  let weekly: QuotaWindowSnapshot | null = null;
  const unlabeled: GrokUsageWindow[] = [];
  const toSnapshot = (window: GrokUsageWindow, windowLabel: QuotaWindowSnapshot['windowLabel']): QuotaWindowSnapshot => ({
    windowLabel, remainingPct: clampPct(window.remainingPct), usedPct: clampPct(window.usedPercent), resetsAt: safeIso(window.resetsAt),
  });
  for (const window of usage.windows) {
    const kind = classifyGrokWindow(window.label);
    if (kind === 'fiveHour' && fiveHour === null) fiveHour = toSnapshot(window, '5h');
    else if (kind === 'weekly' && weekly === null) weekly = toSnapshot(window, 'weekly');
    else if (kind === 'monthly' && weekly === null) weekly = toSnapshot(window, 'monthly');
    else unlabeled.push(window);
  }
  for (const window of unlabeled) {
    if (fiveHour === null) fiveHour = toSnapshot(window, '5h');
    else if (weekly === null) weekly = toSnapshot(window, 'weekly');
  }
  const lowest = [fiveHour?.remainingPct, weekly?.remainingPct].filter((value): value is number => value !== undefined);
  return {
    cli: GROK_CLI_ID,
    detectedAt,
    installed: true,
    loggedIn: true,
    detectedPlan: null,
    rawPlanLabel: null,
    fiveHour,
    weekly,
    condition: computeBotCondition(lowest.length === 0 ? null : Math.min(...lowest)),
    source: 'cli-live',
    error: null,
  };
}

/**
 * Grok(6번째 AI)의 남은 한도를 0토큰으로 감지한다(`grok usage --json`). 절대 예외를 던지지 않는다 — 미설치·시간 초과·미인증·오류·손상된 응답은 모두 `source: 'unavailable'` 스냅샷이다.
 */
export async function probeGrokQuota(options: GrokQuotaProbeOptions): Promise<GrokQuotaSnapshot> {
  const detectedAt = (options.now ?? (() => new Date()))().toISOString();
  if (!options.command) return grokUnavailable(detectedAt, false, null, 'Grok Build CLI가 설치되지 않았습니다.');
  try {
    const platform = options.platform ?? process.platform;
    const filteredEnv = filterDriverEnvForCli('grok', options.baseEnv ?? process.env, false);
    const env = createLaunchEnv(filteredEnv, options.registryPathDirs ?? [], platform);
    if (options.grokHome !== undefined) env['GROK_HOME'] = options.grokHome;
    const exec = options.exec ?? createGrokUsageExec(platform);
    const result = await exec(options.command, GROK_USAGE_ARGS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, env);
    if (result.spawnError === 'ENOENT') return grokUnavailable(detectedAt, false, null, 'Grok Build CLI를 실행하지 못했습니다.');
    if (result.timedOut === true) return grokUnavailable(detectedAt, true, null, 'Grok 사용량 조회가 시간 안에 끝나지 않았습니다.');
    return grokQuotaFromUsage(parseGrokUsageOutput({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }), detectedAt);
  } catch {
    return grokUnavailable(detectedAt, true, null, 'Grok 한도를 확인하지 못했습니다.');
  }
}

/** 3사 CLI의 요금제·실시간 남은 한도를 병렬 감지한다(예외 전파 0건). */
export async function probeAllCliQuotas(deps: QuotaProbeDeps): Promise<AllCliQuotasResult> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const detectedAt = (deps.now ?? (() => new Date()))().toISOString();
  const platform = deps.platform ?? process.platform;
  const baseEnv = deps.baseEnv ?? process.env;
  const registryPathDirs = deps.registryPathDirs ?? [];
  const envFor = (cli: SubscriptionCliId): Record<string, string> =>
    createLaunchEnv(filterDriverEnvForCli(cli, baseEnv, false), registryPathDirs, platform);
  const execFor = (cli: SubscriptionCliId): ExecCommandLike =>
    deps.exec ?? createDefaultExec(envFor(cli), platform);

  const probeClaude = async (): Promise<CliQuotaSnapshot> => {
    const cmd = deps.commands.claude;
    if (!cmd) return unavailableSnapshot('claude', detectedAt, false, 'Claude CLI가 설치되지 않았습니다.');
    const res = await execFor('claude')(cmd, ['auth', 'status'], timeoutMs);
    if (!res.ok) return unavailableSnapshot('claude', detectedAt, true, res.error);
    return parseClaudeAuthStatus(res.stdout, detectedAt);
  };

  const probeCodex = async (): Promise<CliQuotaSnapshot> => {
    const cmd = deps.commands.codex;
    if (!cmd) return unavailableSnapshot('codex', detectedAt, false, 'Codex CLI가 설치되지 않았습니다.');
    try {
      const data = deps.probeCodexRpc
        ? await deps.probeCodexRpc(cmd, timeoutMs)
        : await defaultProbeCodexRpc(cmd, timeoutMs, envFor('codex'), platform, deps.spawn);
      return parseCodexAccountAndLimits(data.account, data.rateLimits, detectedAt);
    } catch (error) {
      return unavailableSnapshot('codex', detectedAt, true, error instanceof Error ? error.message : String(error));
    }
  };

  const probeAgy = async (): Promise<CliQuotaSnapshot> => {
    const cmd = deps.commands.agy;
    if (!cmd) return unavailableSnapshot('agy', detectedAt, false, 'Antigravity CLI(agy)가 설치되지 않았습니다.');
    const res = await execFor('agy')(cmd, ['usage'], timeoutMs);
    if (!res.ok) return unavailableSnapshot('agy', detectedAt, true, res.error);
    return parseAgyUsageOutput(res.stdout, detectedAt);
  };

  const probeCopilot = async (): Promise<CliQuotaSnapshot> => {
    const cmd = deps.commands.copilot;
    if (!cmd) return unavailableSnapshot('copilot', detectedAt, false, 'GitHub Copilot CLI가 설치되지 않았습니다.');
    const gh = deps.ghCommand ?? 'gh';
    const res = await execFor('copilot')(gh, ['api', '/copilot_internal/user'], timeoutMs);
    if (!res.ok) return unavailableSnapshot('copilot', detectedAt, true, res.error);
    return parseCopilotInternalUser(res.stdout, detectedAt);
  };

  const [claude, codex, agy, copilot] = await Promise.all([probeClaude(), probeCodex(), probeAgy(), probeCopilot()]);
  return { claude, codex, agy, copilot };
}
