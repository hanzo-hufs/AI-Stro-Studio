/**
 * 드라이버 오류와 턴 오류 분류(세 드라이버 공통).
 */

import type { ProtocolGateId, TurnErrorCode } from '../../../../contracts/protocol-engine';

export type ProtocolDriverErrorCode =
  | 'VERSION_UNSUPPORTED' // CLI 버전이 supportedVersions 밖 → G-17
  | 'HANDSHAKE_FAILED' // 프로세스 시작·초기 요청 실패 → G-17
  | 'ALREADY_STARTED'
  | 'NOT_STARTED'
  | 'BUSY'
  | 'INVALID_INPUT'
  | 'HIGH_COST_APPROVAL_REQUIRED'; // 초고비용 승격에 사용자 클릭 승인이 없음 → G-19

/** 드라이버가 호출자에게 던지는 오류. `Promise<boolean>`의 false와 구분해야 하는 거부에 쓴다. */
export class ProtocolDriverError extends Error {
  readonly code: ProtocolDriverErrorCode;
  readonly gateRule: ProtocolGateId | null;

  constructor(code: ProtocolDriverErrorCode, message: string, gateRule: ProtocolGateId | null = null) {
    super(message);
    this.name = 'ProtocolDriverError';
    this.code = code;
    this.gateRule = gateRule;
  }
}

/**
 * 드라이버 진단 로그 한 건. 메인 프로세스 로그로만 가고 렌더러·저장소로는 가지 않는다.
 * 대화 본문·도구 입력·계정 정보는 넣지 않는다(메시지 종류, 길이, 오류 코드 같은 값만 넣는다).
 */
export interface DriverLogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly message: string;
  readonly detail?: Readonly<Record<string, string | number | boolean | null>>;
}

export type DriverLogger = (entry: DriverLogEntry) => void;

export interface TurnErrorClass {
  readonly code: TurnErrorCode;
  readonly retryable: boolean;
  readonly gateRule: ProtocolGateId | null;
}

interface ErrorRule extends TurnErrorClass {
  readonly pattern: RegExp;
}

/**
 * HTTP 상태 코드는 앞에 상태 코드임을 알리는 말이 있을 때만 본다.
 * 숫자만 보면 "line 512", "401 files" 같은 문장이 오류로 잘못 분류된다.
 */
function httpStatus(codes: string): string {
  return `(?:api error|https?|status(?: code)?|error code)\\W{0,3}(?:${codes})\\b`;
}

/** 분류에 쓰는 본문 길이. 오류 문구는 짧고, 긴 본문 전체에 정규식을 돌리지 않는다. */
const MAX_CLASSIFY_CHARS = 16_000;

/** 위에서부터 먼저 맞는 규칙을 쓴다. 한도·인증은 G-16(C-07 `GATE_COUPLING`). */
const ERROR_RULES: readonly ErrorRule[] = [
  {
    code: 'quota',
    retryable: false,
    gateRule: 'G-16',
    pattern: new RegExp(`usage limit|rate.?limit|quota|credit balance|too many requests|${httpStatus('429')}`, 'i'),
  },
  {
    code: 'auth',
    retryable: false,
    gateRule: 'G-16',
    pattern: new RegExp(
      `invalid api key|/login\\b|\\blog ?in\\b|logged out|authenticat|unauthori[sz]ed|oauth|token (?:has )?expired|${httpStatus('401|403')}`,
      'i',
    ),
  },
  {
    code: 'model-unavailable',
    retryable: false,
    gateRule: null,
    pattern: /\bmodel\b[^\n]{0,200}\b(?:not available|unavailable|not found|does not exist|not supported)\b|invalid model|unknown model/i,
  },
  {
    code: 'context-overflow',
    retryable: false,
    gateRule: null,
    pattern: /prompt is too long|context (?:window|length)|maximum context|too many tokens/i,
  },
  {
    code: 'network',
    retryable: true,
    gateRule: null,
    pattern: /ECONN\w*|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket hang up|connection (?:error|reset|refused)|timed? ?out/i,
  },
  {
    code: 'provider',
    retryable: true,
    gateRule: null,
    pattern: new RegExp(`${httpStatus('5\\d\\d')}|overloaded|internal server error|service unavailable|bad gateway|gateway time-?out`, 'i'),
  },
];

const UNKNOWN: TurnErrorClass = { code: 'unknown', retryable: false, gateRule: null };

/**
 * 공급자 오류 문구를 `TurnErrorCode`로 분류한다.
 * 문구는 공급자·버전마다 달라질 수 있으므로 맞는 규칙이 없으면 'unknown'으로 두고 추측하지 않는다.
 */
export function classifyTurnError(text: string): TurnErrorClass {
  const sample = text.length > MAX_CLASSIFY_CHARS ? text.slice(0, MAX_CLASSIFY_CHARS) : text;
  for (const rule of ERROR_RULES) {
    if (rule.pattern.test(sample)) return { code: rule.code, retryable: rule.retryable, gateRule: rule.gateRule };
  }
  return UNKNOWN;
}
