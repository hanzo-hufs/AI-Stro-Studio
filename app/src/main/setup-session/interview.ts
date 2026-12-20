/**
 * REQ-2 Step 1: 축 기반 이해도 계산, 다음 한국어 질문, 가독성 요약 카드 (`DEC-443`).
 * LLM이 아니라 결정적 휴리스틱이다. 실제 대화 생성은 Wave 3 UI가 맡는다.
 */
import type { SetupInterviewAxes, SetupPlanSummary } from './types';
import { SETUP_CLARITY_THRESHOLD } from './types';

const AXIS_WEIGHT = 25;

const AUDIENCE_RE = /사용자|고객|팀|학생|내부|관리자|개발자|대상|직장|회사|개인|가족|운영자|기획자/;
const MVP_RE = /기능|로그인|알림|결제|대시보드|보드|채팅|검색|업로드|인증|알림|푸시|캘린더|일정|게시|댓글|리포트|MVP|핵심/;
const STACK_RE = /next\.?js|react|vue|svelte|electron|typescript|javascript|python|supabase|firebase|postgres|mysql|sqlite|node|웹|모바일|데스크톱|desktop|android|ios|마감|제약|스택|제외|db|데이터베이스|aws|azure/;

export const INTERVIEW_QUESTIONS: Record<keyof SetupInterviewAxes, string> = {
  goal: '무엇을 만들고 싶으신지, 한 문장으로 목표를 말씀해 주세요. (예: 팀 일정을 모바일에서도 보는 웹 대시보드)',
  audience: '이 제품·서비스를 주로 누가 사용하나요? (예: 팀 내부, 고객, 특정 직업군)',
  mvpFeatures: '처음 출시할 때 꼭 들어가야 하는 핵심 기능 2~3가지는 무엇인가요?',
  stackAndConstraints: '쓰고 싶은 기술 스택이나 반드시 지켜야 할 제약(플랫폼, 마감, 제외 범위)이 있나요?',
};

export function emptyPlanSummary(topic = ''): SetupPlanSummary {
  return {
    topic,
    goal: topic.trim(),
    audience: '',
    mvpFeatures: [],
    stackAndConstraints: '',
    outOfScope: '',
  };
}

export function emptyAxes(): SetupInterviewAxes {
  return { goal: false, audience: false, mvpFeatures: false, stackAndConstraints: false };
}

export function clarityFromAxes(axes: SetupInterviewAxes): number {
  return (Number(axes.goal) + Number(axes.audience) + Number(axes.mvpFeatures) + Number(axes.stackAndConstraints)) * AXIS_WEIGHT;
}

export function missingAxes(axes: SetupInterviewAxes): (keyof SetupInterviewAxes)[] {
  return (['goal', 'audience', 'mvpFeatures', 'stackAndConstraints'] as const).filter((key) => !axes[key]);
}

export function nextInterviewQuestion(axes: SetupInterviewAxes): string | null {
  const missing = missingAxes(axes);
  if (missing.length === 0) return null;
  return INTERVIEW_QUESTIONS[missing[0]!];
}

const OUT_OF_SCOPE_RE = /제외|안 넣을|빼자|범위 밖/;
const MAX_TOPIC_LEN = 100;
const MAX_MVP_ITEMS = 8;
const MAX_MVP_ITEM_LEN = 80;

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?:[.。!！?？]+(?=\s|$)|\n+)/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 0);
}

function uniqueFeatures(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const text = item.replace(/\s+/g, ' ').trim();
    if (text === '' || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

const PHRASE_DELIM_RE = /^(?:와 |및 |그리고 |그다음 |그리고(?=\s|$))/;

function splitTopLevelFeatures(text: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '(' || ch === '[' || ch === '（' || ch === '［') {
      depth += 1;
      buf += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '）' || ch === '］') {
      if (depth > 0) depth -= 1;
      buf += ch;
      continue;
    }
    if (depth === 0) {
      const separatesFeatures = ch === '/' && !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''));
      if (ch === ',' || ch === '，' || ch === '·' || separatesFeatures) {
        parts.push(buf);
        buf = '';
        continue;
      }
      const rest = text.slice(i);
      const match = PHRASE_DELIM_RE.exec(rest);
      if (match !== null) {
        parts.push(buf);
        buf = '';
        i += match[0].length - 1;
        continue;
      }
    }
    buf += ch;
  }
  parts.push(buf);
  return parts;
}

function splitFeatures(text: string): string[] {
  return uniqueFeatures(
    splitTopLevelFeatures(text)
      .map((part) => part.replace(/^(?:핵심 )?(?:MVP\s*)?기능(?:은|은요)?\s*/u, '').replace(/[.。!！?？]+$/u, '').trim())
      .filter((part) => part.length >= 2),
  );
}

type LabeledAxisKey = 'goal' | 'audience' | 'mvpFeatures' | 'stackAndConstraints' | 'outOfScope';

const LABEL_SECTION_RE = /(?:^|[\s/|·,;])(목표|대상(?:\s*사용자)?|핵심(?:\s*MVP)?(?:\s*기능)?|MVP(?:\s*기능)?|(?:기술\s*)?스택(?:\s*[·/]\s*제약)?|제약(?:\s*사항)?|제외(?:\s*범위)?)\s*[:：]\s*/gu;

function labelToAxisKey(label: string): LabeledAxisKey {
  const norm = label.replace(/\s+/g, '');
  if (norm === '목표') return 'goal';
  if (norm.startsWith('대상')) return 'audience';
  if (norm.startsWith('핵심') || norm.startsWith('MVP')) return 'mvpFeatures';
  if (norm.startsWith('제외')) return 'outOfScope';
  return 'stackAndConstraints';
}

function depthAt(text: string, index: number): number {
  let depth = 0;
  for (let i = 0; i < index; i += 1) {
    const ch = text[i]!;
    if (ch === '(' || ch === '[' || ch === '（' || ch === '［') depth += 1;
    else if ((ch === ')' || ch === ']' || ch === '）' || ch === '］') && depth > 0) depth -= 1;
  }
  return depth;
}

function extractLabeledSections(text: string): Array<{ key: LabeledAxisKey; value: string }> {
  const matches: Array<{ key: LabeledAxisKey; start: number; valueStart: number }> = [];
  LABEL_SECTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABEL_SECTION_RE.exec(text)) !== null) {
    const labelStart = match.index + match[0].indexOf(match[1]!);
    if (depthAt(text, labelStart) > 0) continue;
    matches.push({
      key: labelToAxisKey(match[1]!),
      start: labelStart,
      valueStart: match.index + match[0].length,
    });
  }
  if (matches.length < 2) return [];
  return matches.map((entry, idx) => {
    const end = idx + 1 < matches.length ? matches[idx + 1]!.start : text.length;
    const value = text.slice(entry.valueStart, end).replace(/[\s/|·,;]+$/u, '').trim();
    return { key: entry.key, value };
  }).filter((entry) => entry.value.length > 0);
}

function mergeSentence(previous: string, incoming: string): string {
  const next = incoming.replace(/\s+/g, ' ').trim();
  if (next === '') return previous;
  if (previous === '') return next;
  if (previous.includes(next)) return previous;
  return `${previous} ${next}`.trim();
}

export function detectAxesFromText(text: string, previous: SetupInterviewAxes): SetupInterviewAxes {
  const raw = text.trim();
  if (raw === '') return previous;
  const lower = raw.toLowerCase();
  const goal = previous.goal || raw.length >= 2;
  const audience = previous.audience || AUDIENCE_RE.test(raw);
  const mvpFeatures = previous.mvpFeatures || MVP_RE.test(raw) || splitFeatures(raw).length >= 2;
  const stackAndConstraints = previous.stackAndConstraints || STACK_RE.test(lower) || /제외|안 넣을|빼자|범위 밖/.test(raw);
  return { goal, audience, mvpFeatures, stackAndConstraints };
}

export function applyAnswerToPlan(plan: SetupPlanSummary, text: string, axesBefore: SetupInterviewAxes): SetupPlanSummary {
  const trimmed = text.trim();
  if (trimmed === '') return plan;
  const raw = trimmed.replace(/\s+/g, ' ');
  const labeled = extractLabeledSections(raw);
  if (labeled.length >= 2) {
    let topic = plan.topic === '' ? truncateText(labeled[0]!.value, MAX_TOPIC_LEN) : plan.topic;
    let goal = plan.goal;
    let audience = plan.audience;
    let mvpFeatures = [...plan.mvpFeatures];
    let stackAndConstraints = plan.stackAndConstraints;
    let outOfScope = plan.outOfScope;
    for (const section of labeled) {
      if (section.key === 'goal') {
        if (!axesBefore.goal || goal === '') goal = mergeSentence(goal, section.value);
      } else if (section.key === 'audience') {
        audience = mergeSentence(audience, section.value);
      } else if (section.key === 'mvpFeatures') {
        const extracted = splitFeatures(section.value).map((item) => truncateText(item, MAX_MVP_ITEM_LEN));
        mvpFeatures = uniqueFeatures([...mvpFeatures, ...extracted]).slice(0, MAX_MVP_ITEMS);
      } else if (section.key === 'stackAndConstraints') {
        stackAndConstraints = mergeSentence(stackAndConstraints, section.value);
      } else if (section.key === 'outOfScope') {
        outOfScope = mergeSentence(outOfScope, section.value);
      }
    }
    if (goal === '') goal = labeled[0]!.value;
    return { topic, goal, audience, mvpFeatures, stackAndConstraints, outOfScope };
  }
  const sentences = splitSentences(trimmed);
  const detected = detectAxesFromText(raw, emptyAxes());

  if (sentences.length >= 2) {
    const first = sentences[0]!;
    let topic = plan.topic === '' ? truncateText(first, MAX_TOPIC_LEN) : plan.topic;
    let goal = plan.goal;
    let audience = plan.audience;
    let mvpFeatures = [...plan.mvpFeatures];
    let stackAndConstraints = plan.stackAndConstraints;
    let outOfScope = plan.outOfScope;

    if (!axesBefore.goal && detected.goal) {
      goal = mergeSentence(goal, first);
    }
    const audienceSentences = sentences.filter((s) => AUDIENCE_RE.test(s));
    for (const s of audienceSentences) {
      audience = mergeSentence(audience, s);
    }
    const explicitMvpSentences = sentences.filter((s) => MVP_RE.test(s));
    const mvpSentences =
      explicitMvpSentences.length > 0
        ? explicitMvpSentences
        : sentences.filter((s) => !STACK_RE.test(s.toLowerCase()) && !OUT_OF_SCOPE_RE.test(s) && splitFeatures(s).length >= 2);
    if (mvpSentences.length > 0) {
      const extracted = mvpSentences.flatMap((s) => splitFeatures(s).map((item) => truncateText(item, MAX_MVP_ITEM_LEN)));
      mvpFeatures = uniqueFeatures([...mvpFeatures, ...extracted]).slice(0, MAX_MVP_ITEMS);
    }
    const stackSentences = sentences.filter((s) => STACK_RE.test(s.toLowerCase()));
    for (const s of stackSentences) {
      stackAndConstraints = mergeSentence(stackAndConstraints, s);
    }
    const excludeSentences = sentences.filter((s) => OUT_OF_SCOPE_RE.test(s));
    for (const s of excludeSentences) {
      outOfScope = mergeSentence(outOfScope, s);
    }
    if (goal === '') goal = first;
    return { topic, goal, audience, mvpFeatures, stackAndConstraints, outOfScope };
  }

  let topic = plan.topic === '' ? raw : plan.topic;
  let goal = plan.goal;
  let audience = plan.audience;
  let mvpFeatures = [...plan.mvpFeatures];
  let stackAndConstraints = plan.stackAndConstraints;
  let outOfScope = plan.outOfScope;

  if (!axesBefore.goal && detected.goal) goal = mergeSentence(goal, raw);
  if (detected.audience) audience = mergeSentence(audience, raw);
  if (detected.mvpFeatures) mvpFeatures = uniqueFeatures([...mvpFeatures, ...splitFeatures(raw)]);
  if (STACK_RE.test(raw.toLowerCase())) stackAndConstraints = mergeSentence(stackAndConstraints, raw);
  if (OUT_OF_SCOPE_RE.test(raw)) outOfScope = mergeSentence(outOfScope, raw);
  if (goal === '') goal = raw;
  return { topic, goal, audience, mvpFeatures, stackAndConstraints, outOfScope };
}

export function applyPlanFeedback(plan: SetupPlanSummary, feedback: string): SetupPlanSummary {
  const raw = feedback.replace(/\s+/g, ' ').trim();
  if (raw === '') return plan;
  if (/제외|빼|말고|안 넣|빼자|범위 밖/.test(raw)) {
    return { ...plan, outOfScope: mergeSentence(plan.outOfScope, raw) };
  }
  if (AUDIENCE_RE.test(raw) && /대상|사용자|고객/.test(raw)) {
    return { ...plan, audience: mergeSentence(plan.audience, raw) };
  }
  if (STACK_RE.test(raw.toLowerCase())) {
    return { ...plan, stackAndConstraints: mergeSentence(plan.stackAndConstraints, raw) };
  }
  if (MVP_RE.test(raw) || splitFeatures(raw).length >= 2) {
    return { ...plan, mvpFeatures: uniqueFeatures([...plan.mvpFeatures, ...splitFeatures(raw)]) };
  }
  return { ...plan, goal: mergeSentence(plan.goal, raw) };
}

export function formatReadablePlanSummary(plan: SetupPlanSummary): string {
  const features = plan.mvpFeatures.length > 0 ? plan.mvpFeatures.map((item) => `- ${item}`).join('\n') : '- (아직 정리되지 않음)';
  return [
    '# 이해한 기획 요약',
    '',
    '한눈에 확인할 수 있도록 목표·대상·핵심 기능·스택·제외 범위만 모았습니다. 수정할 곳이 있으면 말씀해 주세요. **명시 확정** 후에만 조직도 구성으로 넘어갑니다.',
    '',
    '## 목표',
    '',
    plan.goal.trim() || '(아직 정리되지 않음)',
    '',
    '## 대상 사용자',
    '',
    plan.audience.trim() || '(아직 정리되지 않음)',
    '',
    '## 핵심 MVP 기능',
    '',
    features,
    '',
    '## 기술 스택 / 제약',
    '',
    plan.stackAndConstraints.trim() || '(아직 정리되지 않음)',
    '',
    '## 제외 범위',
    '',
    plan.outOfScope.trim() || '(명시된 제외 없음)',
    '',
  ].join('\n');
}

export function reachedPlanReview(clarityPct: number): boolean {
  return clarityPct >= SETUP_CLARITY_THRESHOLD;
}
