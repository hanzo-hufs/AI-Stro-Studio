/**
 * TASK-686 (DEC-663 · Q-449: 3안): 호스트 ⇄ 원격 클라이언트 PC 역방향 액션
 * 위험도(R0~R3) × 프로젝트 권한 × 클라이언트 허용 레벨 × E-STOP 정책 평가기.
 * 목록에 없는 액션·권한 모드는 fail-closed `deny`이다. R3는 자동 허용 경로가 없다.
 */
import type { ChatPermissionMode, CustomPermissionProfile } from '../../../contracts/protocol-engine';
import type { PeerAgentAllowLevel } from '../../../contracts/ipc-channels';
// 렌더러(App.tsx)도 이 모듈을 쓰므로 Node 의존성이 없는 gate-patterns만 재사용한다(proactive-policy는 node:fs를 쓴다).
import { classifyToolRisk, collapseBlanks, scanNameSplitting } from '../protocol/core/gate-patterns';

export const PEER_ACTION_KINDS = [
  'peer:status',
  'peer:adb-devices',
  'peer:list-staging',
  'peer:adb-install-apk',
  'peer:adb-launch-app',
  'peer:transfer-file',
  'peer:exec-shell',
] as const;

export type PeerActionKind = (typeof PEER_ACTION_KINDS)[number];
export type PeerRiskTier = 'R0' | 'R1' | 'R2' | 'R3';
export type PeerAllowLevel = PeerAgentAllowLevel;
export type PeerPolicyDecision = 'allow' | 'require-approval' | 'deny';

export const DEFAULT_PEER_ALLOW_LEVEL: PeerAllowLevel = 'off';

export const PEER_POLICY_PERMISSION_MODES = ['plan', 'ask', 'proactive', 'full-access'] as const;
export type PeerPolicyPermissionMode = (typeof PEER_POLICY_PERMISSION_MODES)[number];

const KNOWN_ACTIONS: ReadonlySet<string> = new Set(PEER_ACTION_KINDS);
const KNOWN_PERMISSION_MODES: ReadonlySet<string> = new Set(PEER_POLICY_PERMISSION_MODES);
const KNOWN_ALLOW_LEVELS: ReadonlySet<string> = new Set([
  'off', 'detect-only', 'device-patch', 'full-with-approval', 'full-auto',
]);

const RISK_RANK: Readonly<Record<PeerRiskTier, number>> = { R0: 0, R1: 1, R2: 2, R3: 3 };
const ALLOW_CEILING: Readonly<Record<PeerAllowLevel, number>> = {
  off: -1,
  'detect-only': 0,
  'device-patch': 1,
  'full-with-approval': 3,
  'full-auto': 3,
};

export const PEER_POLICY_REASON = {
  estop: 'E-STOP 발동 중',
  unknownAction: '알 수 없는 역방향 액션',
  clientAllow: '클라이언트 PC 원격 허용 단계 부족',
  unknownPermission: '알 수 없는 프로젝트 권한 모드',
  planDenied: 'plan 모드에서는 이 위험도의 액션을 실행할 수 없습니다',
  requireApproval: '사용자 승인이 필요합니다',
  r3NeverAuto: '파괴적 액션은 자동 실행할 수 없습니다',
  allow: '허용',
} as const;

/**
 * 대량 삭제·권한 상승·방화벽/레지스트리 변경·비밀키 접근·원격 파이프 실행을
 * 보수적으로 R3로 올린다.
 */
const CRITICAL_SHELL_PATTERNS: readonly RegExp[] = [
  /(?<!-)\brm\b[^;|&\n]*\s(?:-[A-Za-z]*r[A-Za-z]*|--recursive)\b/i,
  /\bRemove-Item\b[\s\S]{0,120}-Recurse\b/i,
  /\b(?:Remove-Item|ri|rd|rmdir|del|erase)\s[^;|&\n]*-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?(?![\w-])/i,
  /\b(?:rmdir|rd|del|erase)\b[^;|&\n]*\/s\b/i,
  /\bformat(?:\.com|\.exe)?\s+[A-Za-z]:/i,
  /\bformat(?:\.com|\.exe)?\s+\//i,
  /\bdiskpart\b/i,
  /\breg(?:\.exe)?\s+(?:add|delete|import|save|load|unload|copy|restore)\b/i,
  /\bnetsh(?:\.exe)?\s+(?:adv)?firewall\b/i,
  /\bSet-ExecutionPolicy\b/i,
  /\brunas\b/i,
  /\bsudo\b/i,
  /\bchmod\b[^;|&\n]*\s0?777\b/,
  /\bicacls\b/i,
  /\.env\b/i,
  /\bid_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?\b/i,
  /\bcredentials\b/i,
  /HKCU\\Environment/i,
  /(?:\b|_)API[_-]?KEY\b/i,
  /(?:\b|_)TOKEN\b/,
  /\bcurl\b[\s\S]{0,240}\|\s*(?:ba)?sh\b/i,
  /\bwget\b[\s\S]{0,240}\|\s*(?:ba)?sh\b/i,
  /\b(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b[\s\S]{0,240}\|\s*(?:iex|Invoke-Expression)\b/i,
  /\bInvoke-Expression\b/i,
  /(?:^|[\s;|&"'`])iex(?:[\s;|&"'`]|$)/i,
  /-EncodedCommand\b/i,
  /\b(?:powershell|pwsh)(?:\.exe)?\b[\s\S]{0,240}\s[-/]e(?:c|n[a-z]*)?(?=\s)/i,
  /\bFromBase64String\b/i,
  // Git 이력·작업물 파괴
  /\bgit\b(?=[^\n]*\sreset\b)(?=[^\n]*\s--ha)/i,
  /\bgit\b(?=[^\n]*\sclean\b)/i,
  /\bgit\b(?=[^\n]*\spush\b)(?=[^\n]*\s(?:--for|--mirror|--delete|\+|-[a-z]*[fd][a-z]*(?=\s|$)))/i,
  // 전원·디스크·복구 지점
  /\b(?:shutdown|reboot|poweroff|Restart-Computer|Stop-Computer)\b/i,
  /\b(?:Clear-Disk|Initialize-Disk|Format-Volume|Remove-Partition|mkfs)\b/i,
  /\bvssadmin\b(?=[^\n]*\b(?:delete|resize)\b)/i,
  /\bwmic\b(?=[^\n]*\bdelete\b)/i,
  /\b(?:wbadmin|bcdedit)\b/i,
  // 대량 삭제·덮어쓰기
  /\b(?:del|erase)\b(?=[^\n]*(?:\/q\b|[*?]))/i,
  /(?<!-)\brm\b(?=[^\n]*[*?])/i,
  /\brobocopy\b(?=[^\n]*\/(?:mir|purge|move|mov)\b)/i,
  /\bforfiles\b/i,
  // 권한·계정·예약 작업·서비스·백신 설정
  /\btakeown\b/i,
  /\bnet1?(?:\.exe)?\s+(?:user|localgroup)\b/i,
  /\bschtasks\b/i,
  /\bsc(?:\.exe)?\s+(?:\\\\\S+\s+)?(?:create|delete|config)\b/i,
  /\b(?:Set|Add)-MpPreference\b/i,
  // 임의 코드 실행 도구
  /\[scriptblock\]\s*::\s*Create/i,
  /\b(?:node|bun|deno|perl|ruby)(?:\.exe)?\b(?=[^\n]*\s(?:-[a-z]{0,3}e(?![a-z-])|--eval\b|--print\b|eval\b))/i,
  /\bnode(?:\.exe)?\s+(?:-\S+\s+)*-[a-z]{0,3}p(?![a-z-])/i,
  /\b(?:python[\d.]*w?|pyw?)(?:\.exe)?\b(?=[^\n]*\s-[a-z]{0,4}c(?![a-z-]))/i,
  /\b(?:certutil|mshta|rundll32|regsvr32|bitsadmin)\b/i,
  // 비밀 변수 이름(대소문자 무시). `%github_token%`·`$env:api_key` 같은 확장은 아래 메타문자 검사가 먼저 막는다.
  /\b\w+_(?:token|key|secret|passw(?:or)?d)\b/i,
];

/** 명령을 잇거나 확장·이스케이프하는 셸 문자(cmd·PowerShell·sh)와 제어 문자. 뜻을 다 읽을 수 없으므로 자동 실행하지 않는다. */
const SHELL_META_RE = /[\^%&|<>()!;`$\x00-\x1f\x7f]/;
/** cmd.exe 명령줄 상한(8,191자). 넘는 명령은 끝까지 검사하지 않고 치명으로 본다. */
const MAX_AUTO_COMMAND_CHARS = 8_191;

export interface PeerPolicyInput {
  readonly projectPermissionMode: ChatPermissionMode | string;
  readonly clientAllowLevel: PeerAllowLevel | string;
  readonly estopActive: boolean;
  readonly action: PeerActionKind | string;
  readonly payload?: unknown;
  /** DEC-677: 'custom' 모드의 허용 항목. 없거나 꺼진 항목은 사용자 승인이 필요하다. */
  readonly customGrants?: CustomPermissionProfile['grants'];
}

export interface PeerPolicyResult {
  readonly decision: PeerPolicyDecision;
  readonly riskTier: PeerRiskTier;
  readonly reason: string;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCommand(payload: unknown): string | null {
  if (typeof payload === 'string') return payload;
  if (!isPlainRecord(payload)) return null;
  const command = payload.command;
  return typeof command === 'string' ? command : null;
}

export function isPeerActionKind(value: unknown): value is PeerActionKind {
  return typeof value === 'string' && KNOWN_ACTIONS.has(value);
}

export function normalizePeerAllowLevel(value: unknown): PeerAllowLevel {
  return typeof value === 'string' && KNOWN_ALLOW_LEVELS.has(value) ? value as PeerAllowLevel : DEFAULT_PEER_ALLOW_LEVEL;
}

/**
 * 파괴적이거나 뜻을 확정할 수 없는 셸 명령인지 판정한다. 셸 메타문자가 있으면 치명으로 본다.
 * 나머지는 원문·공백 정리본·이름 쪼개기를 푼 사본·따옴표를 뗀 사본에 모두 패턴을 적용한다.
 * 입력이 문자열이 아니거나 비어 있으면 치명으로 보지 않는다(자동 실행 여부는 `canAutoExecutePeerShell`이 막는다).
 */
export function isCriticalShellCommand(command: unknown): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false;
  if (command.length > MAX_AUTO_COMMAND_CHARS || SHELL_META_RE.test(command)) return true;
  if (classifyToolRisk({ kind: 'execute', command }).includes('G-08')) return true;
  const collapsed = collapseBlanks(command);
  const readings = [command, collapsed, ...scanNameSplitting(collapsed).readings, collapsed.replace(/["']/g, '')];
  return readings.some((reading) => CRITICAL_SHELL_PATTERNS.some((pattern) => pattern.test(reading)));
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * DEC-679: `full-auto`에서 확인 없이 실행할 수 있는 비파괴 셸 명령인지 판정한다.
 * 빈 명령, 문자열이 아닌 값, 제어 문자가 있는 명령·작업 폴더는 자동 실행하지 않는다.
 */
export function canAutoExecutePeerShell(command: unknown, cwd: unknown): boolean {
  return typeof command === 'string'
    && command.trim() !== ''
    && !CONTROL_CHAR_RE.test(command)
    && (cwd === undefined || (typeof cwd === 'string' && !CONTROL_CHAR_RE.test(cwd)))
    && !isCriticalShellCommand(command);
}

export function classifyPeerActionRisk(action: string, payload?: unknown): PeerRiskTier {
  if (action === 'peer:status' || action === 'peer:adb-devices' || action === 'peer:list-staging') return 'R0';
  if (action === 'peer:adb-install-apk' || action === 'peer:adb-launch-app' || action === 'peer:transfer-file') return 'R1';
  if (action === 'peer:exec-shell') {
    const command = readCommand(payload);
    return command !== null && isCriticalShellCommand(command) ? 'R3' : 'R2';
  }
  return 'R3';
}

/** 위험도별 사용자지정 권한 항목. R3(파괴적 액션)에는 자동 허용 항목이 없다. */
const CUSTOM_GRANT_BY_RISK: Readonly<Partial<Record<PeerRiskTier, string>>> = { R0: 'remote-detect', R1: 'remote-patch', R2: 'remote-shell' };

function customDecision(riskTier: PeerRiskTier, grants: PeerPolicyInput['customGrants']): PeerPolicyResult {
  const grant = CUSTOM_GRANT_BY_RISK[riskTier];
  if (grant === undefined) return { decision: 'require-approval', riskTier, reason: PEER_POLICY_REASON.r3NeverAuto };
  return grants?.[grant] === true
    ? { decision: 'allow', riskTier, reason: PEER_POLICY_REASON.allow }
    : { decision: 'require-approval', riskTier, reason: PEER_POLICY_REASON.requireApproval };
}

function matrixDecision(riskTier: PeerRiskTier, mode: PeerPolicyPermissionMode): PeerPolicyResult {
  if (riskTier === 'R0') {
    return { decision: 'allow', riskTier, reason: PEER_POLICY_REASON.allow };
  }
  if (mode === 'plan') {
    return { decision: 'deny', riskTier, reason: PEER_POLICY_REASON.planDenied };
  }
  if (riskTier === 'R1') {
    if (mode === 'ask') return { decision: 'require-approval', riskTier, reason: PEER_POLICY_REASON.requireApproval };
    return { decision: 'allow', riskTier, reason: PEER_POLICY_REASON.allow };
  }
  if (riskTier === 'R2') {
    if (mode === 'full-access') return { decision: 'allow', riskTier, reason: PEER_POLICY_REASON.allow };
    return { decision: 'require-approval', riskTier, reason: PEER_POLICY_REASON.requireApproval };
  }
  return { decision: 'require-approval', riskTier, reason: PEER_POLICY_REASON.r3NeverAuto };
}

export function evaluatePeerActionPolicy(input: PeerPolicyInput): PeerPolicyResult {
  const clientAllowLevel = normalizePeerAllowLevel(input.clientAllowLevel);
  const classifiedRisk = classifyPeerActionRisk(input.action, input.payload);
  const riskTier = classifiedRisk === 'R2' && clientAllowLevel === 'full-auto'
    && !canAutoExecutePeerShell(readCommand(input.payload), isPlainRecord(input.payload) ? input.payload.cwd : undefined)
    ? 'R3' : classifiedRisk;
  if (input.estopActive === true) {
    return { decision: 'deny', riskTier, reason: PEER_POLICY_REASON.estop };
  }
  if (!isPeerActionKind(input.action)) {
    return { decision: 'deny', riskTier: 'R3', reason: PEER_POLICY_REASON.unknownAction };
  }
  if (RISK_RANK[riskTier] > ALLOW_CEILING[clientAllowLevel]) {
    return { decision: 'deny', riskTier, reason: PEER_POLICY_REASON.clientAllow };
  }
  if (input.projectPermissionMode === 'custom') return customDecision(riskTier, input.customGrants);
  if (!KNOWN_PERMISSION_MODES.has(input.projectPermissionMode)) {
    return { decision: 'deny', riskTier, reason: PEER_POLICY_REASON.unknownPermission };
  }
  if (riskTier === 'R2' && clientAllowLevel === 'full-auto' && input.projectPermissionMode === 'proactive') {
    return matrixDecision(riskTier, 'full-access');
  }
  return matrixDecision(riskTier, input.projectPermissionMode as PeerPolicyPermissionMode);
}
