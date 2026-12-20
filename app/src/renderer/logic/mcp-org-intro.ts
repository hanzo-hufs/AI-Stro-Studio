/**
 * TASK-354 · REQ-1 (`DEC-502` · `Q-322: 1안` · `Q-323: 1안`) —
 * MCP–AI 궁합 추천 메타 및 Head 채팅용 조직 개편 논의 시작 프롬프트 빌더.
 *
 * 불변식:
 * - 순수 함수 모듈(window/DOM/IPC 의존 0).
 * - OS 환경변수 키 값은 절대 받지 않으며, `envVar` 이름과 `envDetected` 불리언 감지 여부만 안내한다.
 */

import type { CliId } from '../../../contracts/cli-adapter';

export interface McpOrgIntroServerInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly preset?: boolean;
  readonly envVar?: string;
  readonly envDetected?: boolean;
  readonly externalWrite?: boolean;
  readonly local?: boolean;
}

export interface McpCompatibilityMeta {
  readonly category: 'coding-automation' | 'research-docs' | 'custom';
  readonly categoryLabel: string;
  readonly recommendedClis: readonly CliId[];
  readonly reason: string;
}

const CLI_DISPLAY_NAME: Readonly<Record<CliId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
  agy: 'Gemini',
  deepseek: 'DeepSeek',
  copilot: 'Copilot',
};

const CODING_AUTOMATION_META: McpCompatibilityMeta = {
  category: 'coding-automation',
  categoryLabel: '코딩·자동화·검증 특화',
  recommendedClis: ['claude', 'codex', 'grok'],
  reason: '저장소 조작·브라우저 자동화·로컬 검증 작업과 잘 맞습니다.',
};

const RESEARCH_DOCS_META: McpCompatibilityMeta = {
  category: 'research-docs',
  categoryLabel: '리서치·문서 특화',
  recommendedClis: ['agy', 'deepseek', 'grok'],
  reason: '최신 웹 검색·공식 문서 조회·지식 정리 작업과 잘 맞습니다.',
};

const CUSTOM_META: McpCompatibilityMeta = {
  category: 'custom',
  categoryLabel: '범용 커스텀 서버',
  recommendedClis: ['claude', 'agy', 'grok'],
  reason: '커스텀 도구 성격에 맞춰 설계·리서치·자동화 AI를 유연하게 배정할 수 있습니다.',
};

export const MCP_COMPATIBILITY_BY_ID: Readonly<Record<string, McpCompatibilityMeta>> = {
  github: CODING_AUTOMATION_META,
  playwright: CODING_AUTOMATION_META,
  'chrome-devtools': CODING_AUTOMATION_META,
  'local-verify': CODING_AUTOMATION_META,
  perplexity: RESEARCH_DOCS_META,
  context7: RESEARCH_DOCS_META,
  notion: RESEARCH_DOCS_META,
  fetch: RESEARCH_DOCS_META,
  memory: RESEARCH_DOCS_META,
};

/** 3.8.0 (DEC-519): 부서별 MCP 건너뜀 사유 코드 → 사람 친화 라벨. */
export function formatMcpSkipReason(
  reason: 'estop' | 'disabled' | 'unbound' | 'missing-env' | 'missing-launch' | 'unknown',
  envKeys?: readonly string[],
): string {
  switch (reason) {
    case 'missing-env':
      return envKeys && envKeys.length > 0 ? `키 미설정 (${envKeys.join(', ')})` : '키 미설정';
    case 'estop':
      return 'E-STOP 차단';
    case 'disabled':
      return '비활성(OFF)';
    case 'unbound':
      return '미바인딩';
    case 'missing-launch':
      return '실행 정보 없음';
    case 'unknown':
    default:
      return '연결 건너뜀';
  }
}

/** 3.8.0 (DEC-519): 연결 테스트 결과를 카드 1줄 문구로 포맷한다. */
export function formatMcpTestResult(result: {
  readonly ok: boolean;
  readonly toolCount: number;
  readonly latencyMs: number;
  readonly error: string | null;
}): string {
  if (result.ok) {
    return `성공 · 도구 ${result.toolCount}개 · ${result.latencyMs}ms`;
  }
  return `실패 · ${result.error?.trim() || '연결 핸드셰이크 실패'}`;
}

/** MCP 서버 ID 기준 추천 AI 궁합 메타를 반환한다. 미등록/커스텀 서버는 범용 안내를 반환한다. */
export function getMcpCompatibility(serverId: string): McpCompatibilityMeta {
  return MCP_COMPATIBILITY_BY_ID[serverId] ?? CUSTOM_META;
}

/** 추천 CLI ID 목록을 사람에게 보여 줄 표시 이름으로 변환한다. */
export function formatRecommendedCliLabels(clis: readonly CliId[]): string {
  return clis.map((cli) => CLI_DISPLAY_NAME[cli] ?? cli).join(' · ');
}

/**
 * Head 채팅창에 바로 전송할 수 있는 MCP 도입 조직 개편 논의 시작 문구를 생성한다.
 * - API 키 원문은 절대 포함하지 않고 OS 환경변수명·감지 여부(boolean)만 안내한다.
 * - `Q-323: 1안`에 따라 전용 세션(부서) 신설을 기본안으로 두고, 기존 부서 확장안 비교를 함께 요청한다.
 */
export function buildMcpOrgIntroPrompt(server: McpOrgIntroServerInput): string {
  const compat = getMcpCompatibility(server.id);
  const cliLabels = formatRecommendedCliLabels(compat.recommendedClis);
  const envLine = server.envVar
    ? `- OS 환경변수 키 감지: ${server.envVar} (${server.envDetected === true ? '키 감지됨' : '미설정'}) — 키 원문은 앱에 저장·전달하지 않습니다.`
    : '- OS 환경변수 키 감지: 별도 API 키 환경변수 불필요';
  const writeNote = server.externalWrite === true
    ? '- 안전 주의: 외부 쓰기 도구가 포함되어 있어 하드 치명 6종 사용자 승인 대상입니다.'
    : '- 안전 주의: 외부 쓰기 도구 없음(기본 읽기/로컬 검증 성격).';

  return [
    `[조직 개편 논의 요청] "${server.name}" (${server.id}) MCP 도구 도입`,
    `- 목적: "${server.name}" MCP를 업무에 안전하게 연결하기 위한 조직 개편 방안을 논의합니다.`,
    envLine,
    `- MCP 궁합 추천 AI (${compat.categoryLabel}): ${cliLabels} — ${compat.reason}`,
    writeNote,
    '- 제안 요청(기본안 Q-323: 1안): 전용 세션(부서) 신설을 기본안으로 제시하고, 현재 조직 상황에 따라 기존 부서 확장안과 장단점을 비교해 추천해 주세요.',
  ].join('\n');
}
