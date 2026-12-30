/**
 * 사용자에게 보여 줄 오류 문구 정리(순수 함수 — window·IPC에 의존하지 않아 단위 테스트가 가능하다).
 */

// ipcRenderer.invoke 실패 시 Electron이 붙이는 머리말("Error invoking remote method '<채널>': <오류 종류>: ").
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/;

/** IPC 머리말은 떼고 본문만 남긴다(본문이 비면 원문 유지). */
export function errorText(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).trim();
  const body = raw.replace(IPC_ERROR_PREFIX, '').trim();
  return body === '' ? raw : body;
}

export interface FriendlyError {
  /** 초보자도 즉시 이해할 수 있는 1줄 요약. */
  readonly summary: string;
  /** '자세히 보기' 접힘 영역에 표시할 기술 원문. */
  readonly detail: string;
  /** 사용자가 바로 취할 수 있는 다음 행동 안내(선택). */
  readonly hint?: string;
}

interface FriendlyRule {
  readonly pattern: RegExp;
  readonly summary: string;
  readonly hint: string;
}

const FRIENDLY_ERROR_RULES: readonly FriendlyRule[] = [
  {
    pattern: /\bENOENT\b|PATH에서 찾지 못|not recognized|command not found|설치되어 있지/i,
    summary: '필요한 AI 도구 또는 실행 파일을 찾지 못했습니다.',
    hint: '설정 도우미에서 해당 도구를 설치한 뒤 다시 시도해 주세요.',
  },
  {
    pattern: /\bEACCES\b|\bEPERM\b|permission denied|액세스가 거부|쓰기 권한/i,
    summary: '파일이나 폴더에 접근할 권한이 부족합니다.',
    hint: '다른 폴더를 선택하거나 폴더 권한을 확인해 주세요.',
  },
  {
    pattern: /\bETIMEDOUT\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bECONNRESET\b|fetch failed|network|오프라인|시간 초과|timed?\s*out/i,
    summary: '네트워크 연결이 불안정하거나 응답이 지연되었습니다.',
    hint: '인터넷 연결을 확인한 뒤 잠시 후 다시 시도해 주세요.',
  },
  {
    pattern: /QuotaExceededError|storage.*full|저장 공간|localStorage/i,
    summary: '저장 공간이 부족해 변경 내용을 저장하지 못했습니다.',
    hint: '큰 배경 이미지를 줄이거나 불필요한 데이터를 정리한 뒤 다시 저장해 주세요.',
  },
  {
    pattern: /\b401\b|\b403\b|unauthorized|unauthenticated|로그인.*필요|인증.*만료|invalid.*token/i,
    summary: '로그인이 만료되었거나 인증이 필요합니다.',
    hint: '설정 도우미에서 다시 로그인한 뒤 시도해 주세요.',
  },
  {
    pattern: /\b429\b|rate\s*limit|too many requests|한도.*초과|quota.*exceeded/i,
    summary: 'AI 사용 한도에 도달했습니다.',
    hint: '잠시 후 다시 시도하거나 여유가 있는 다른 AI로 전환해 주세요.',
  },
];

const SUMMARY_MAX_LENGTH = 120;

/**
 * 기술 오류를 사용자 친화 1줄 요약(`summary`)과 접힘 상세용 기술 원문(`detail`)으로 분리한다.
 * 기존 `errorText`와 완전히 하위 호환된다.
 */
export function formatFriendlyError(err: unknown): FriendlyError {
  const detail = errorText(err);
  if (detail === '') {
    return {
      summary: '알 수 없는 오류가 발생했습니다.',
      detail: '빈 오류 응답',
      hint: '잠시 후 다시 시도해 주세요.',
    };
  }
  for (const rule of FRIENDLY_ERROR_RULES) {
    if (rule.pattern.test(detail)) {
      return { summary: rule.summary, detail, hint: rule.hint };
    }
  }
  const firstLine = detail.split(/\r?\n/)[0]?.trim() || detail;
  const summary =
    firstLine.length > SUMMARY_MAX_LENGTH
      ? `${firstLine.slice(0, SUMMARY_MAX_LENGTH - 1)}…`
      : firstLine;
  return { summary, detail };
}
