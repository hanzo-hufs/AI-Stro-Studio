import type { UserInputPart } from '../../../contracts/protocol-engine';

export type ChatContentPart = UserInputPart;

const DEEP_RESEARCH_NEGATIVE_RE = /(?:딥\s*리서치\s*(?:끄고|끄고서|없이|말고|제외|안\s*쓰고|사용\s*안|하지\s*말고|금지)|(?:without|no|disable|turn\s+off)\s+deep[\s-]?research|deep[\s-]?research\s+(?:off|disabled))/i;
const DEEP_RESEARCH_TRIGGER_RE = /딥\s*리서치|deep[\s-]?research/i;
const AUTO_REPORT_CHECK_RE = /^\s*(?:TASK-\d{3}(?:-(?:R|H)\d+)?\s*)?(?:전체\s*)?(?:(?:Claude|Codex|Gemini|Copilot|DeepSeek|Grok)\s*)?보고\s*확인해\s*$/i;

export const DEEP_RESEARCH_PROTOCOL = [
  '[딥리서치 자료조사 프로토콜 활성화]',
  '1. 범위가 진짜 모호할 때만 1회 확인하고 즉시 착수한다.',
  '2. 주제를 3~5개 하위 질문으로 분해해 병렬 조사를 수행한다.',
  '3. 검색 요약문(스니펫)만으로 답변하지 말고 반드시 공식 문서·논문·원본 페이지를 직접 열어 1차 근거를 확인한다.',
  '4. 지연·정체된 하위 조사는 무한 대기하지 않고 조기 컷오프한 뒤 공백을 보완한다.',
  '5. 최종 답변의 모든 핵심 문장에 1차 원문 출처 인용([1], [2] + URL 또는 파일 경로)을 부착한다.',
].join('\n');

export function hasDeepResearchTrigger(text: string): boolean {
  if (!text || DEEP_RESEARCH_NEGATIVE_RE.test(text)) return false;
  return DEEP_RESEARCH_TRIGGER_RE.test(text);
}

export function shouldApplyDeepResearch(text: string, settingEnabled: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (DEEP_RESEARCH_NEGATIVE_RE.test(trimmed)) return false;
  if (AUTO_REPORT_CHECK_RE.test(trimmed)) return false;
  if (settingEnabled === true) return true;
  return hasDeepResearchTrigger(trimmed);
}

export function injectDeepResearchProtocol<T extends ChatContentPart>(
  parts: readonly T[],
  settingEnabled: boolean,
): readonly T[] {
  const textParts = parts.filter((part): part is T & { readonly type: 'text'; readonly text: string } => part.type === 'text');
  if (textParts.length === 0) return parts;
  const combined = textParts.map(part => part.text).join('\n');
  if (combined.includes('[딥리서치 자료조사 프로토콜 활성화]')) return parts;
  if (!shouldApplyDeepResearch(combined, settingEnabled)) return parts;

  let injected = false;
  return parts.map(part => {
    if (!injected && part.type === 'text') {
      injected = true;
      return { ...part, text: `${DEEP_RESEARCH_PROTOCOL}\n\n${part.text}` };
    }
    return part;
  });
}
