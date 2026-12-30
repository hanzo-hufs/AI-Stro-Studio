/**
 * REQ-2 Step 1: 축 기반 이해도 계산, 다음 한국어 질문, 가독성 요약 카드 (`DEC-443`).
 * LLM이 아니라 결정적 휴리스틱이다. 실제 대화 생성은 Wave 3 UI가 맡는다.
 */
import type {
  SetupAttachmentSummary, SetupDecisionBranch, SetupDecisionNode, SetupInterviewAxes,
  SetupInterviewDepth, SetupPlanSummary,
} from './types';
import { SETUP_CLARITY_THRESHOLD } from './types';

export const SETUP_INTERVIEW_DEPTH_LABELS = {
  quick: '빠른 다듬기',
  deep: '심층 기획 인터뷰',
} as const satisfies Record<SetupInterviewDepth, string>;

export const SETUP_INTERVIEW_MAX_ROUNDS: Record<SetupInterviewDepth, number> = {
  quick: 3,
  deep: 8,
};

const QUICK_BRANCH_ORDER: readonly SetupDecisionBranch[] = ['goal', 'core-flow'];
const DEEP_BRANCH_ORDER: readonly SetupDecisionBranch[] = [
  'goal', 'core-flow', 'user-scenario', 'scope-cut', 'data-state', 'edge-failure', 'ux-polish',
];

const USER_SCENARIO_RE = /대상|사용자|고객|관리자|팀원|학생|운영자|시나리오|사용\s*흐름|온보딩|방문자/;
const SCOPE_CUT_RE = /제외|안\s*넣|빼(?:자|고|주)|범위\s*밖|후순위|비범위|2차로|나중에/;
const DATA_STATE_RE = /저장|보관|동기화|계정|히스토리|이력|백업|오프라인|내보내기|로컬|클라우드|상태\s*유지|자동\s*저장/;
const EDGE_FAILURE_RE = /오류|실패|예외|복구|중단|재시도|임시\s*저장|되돌리기|실행\s*취소|빈\s*화면|경고|충돌|권한\s*거부/;
const UX_POLISH_RE = /화면\s*감각|레이아웃|다크\s*모드|반응형|단축키|마법사|카드형|간결한|미니멀|접근성|UI|UX|분위기/;

const DECISION_NODES: Record<SetupDecisionBranch, SetupDecisionNode> = {
  goal: {
    id: 'goal',
    branch: 'goal',
    question: '무엇을 만들고 싶으신지, 가장 가까운 목표 방향을 골라 주시거나 한 문장으로 말씀해 주세요.',
    recommendedOptionId: 'goal-rec',
    options: [
      {
        id: 'goal-rec',
        label: '핵심 업무·정보를 한 화면에서 정리하는 도구 (추천)',
        value: '목표: 핵심 업무와 정보를 한 화면에서 쉽게 정리하고 확인하는 서비스를 만들고 싶습니다.',
        recommended: true,
      },
      {
        id: 'goal-auto',
        label: '반복 작업을 자동으로 정리·알려 주는 도우미',
        value: '목표: 매일 반복되는 작업을 자동으로 정리하고 알려 주는 도우미 서비스를 만들고 싶습니다.',
      },
      {
        id: 'goal-share',
        label: '팀·고객과 진행 상황을 공유하는 협업 공간',
        value: '목표: 팀이나 고객과 진행 상황과 결과를 한곳에서 공유하는 협업 공간을 만들고 싶습니다.',
      },
    ],
  },
  'core-flow': {
    id: 'core-flow',
    branch: 'core-flow',
    question: '처음 출시할 때 꼭 들어가야 하는 핵심 기능과 주요 사용 흐름은 무엇인가요?',
    recommendedOptionId: 'core-flow-rec',
    options: [
      {
        id: 'core-flow-rec',
        label: '등록 → 목록/보드 확인 → 변경 알림 흐름 (추천)',
        value: '핵심 기능: 항목 등록 및 편집, 한눈에 보는 목록 대시보드, 주요 변경 알림',
        recommended: true,
      },
      {
        id: 'core-flow-search',
        label: '업로드 → 자동 분류 → 검색·요약 흐름',
        value: '핵심 기능: 자료 업로드, 자동 분류 정리, 빠른 검색 및 요약 보기',
      },
      {
        id: 'core-flow-collab',
        label: '작성 → 검토·댓글 → 완료 이력 흐름',
        value: '핵심 기능: 문서 작성, 검토 댓글, 완료 이력 조회',
      },
    ],
  },
  'user-scenario': {
    id: 'user-scenario',
    branch: 'user-scenario',
    question: '이 서비스를 주로 누가, 어떤 상황에서 열어서 사용하게 되나요?',
    recommendedOptionId: 'user-scenario-rec',
    options: [
      {
        id: 'user-scenario-rec',
        label: '본인 또는 소규모 팀 내부의 일상 업무용 (추천)',
        value: '대상 사용자: 본인 및 소규모 팀 내부 사용자가 매일 업무에 사용합니다.',
        recommended: true,
      },
      {
        id: 'user-scenario-customer',
        label: '외부 고객·일반 방문자가 바로 쓰는 공개 서비스',
        value: '대상 사용자: 외부 일반 고객이 처음 방문해도 바로 쓰는 공개 서비스입니다.',
      },
      {
        id: 'user-scenario-admin',
        label: '운영자·관리자가 현황을 점검하는 전용 화면',
        value: '대상 사용자: 내부 운영자와 관리자가 현황을 점검하고 처리하는 전용 화면입니다.',
      },
    ],
  },
  'scope-cut': {
    id: 'scope-cut',
    branch: 'scope-cut',
    question: '1차 출시를 빠르게 끝내기 위해 이번 범위에서 과감히 제외할 항목을 정할까요?',
    recommendedOptionId: 'scope-cut-rec',
    options: [
      {
        id: 'scope-cut-rec',
        label: '결제·복잡한 권한·모바일 앱은 1차에서 제외 (추천)',
        value: '제외 범위: 유료 결제, 복잡한 다단계 권한, 네이티브 모바일 앱은 1차 출시에서 제외합니다.',
        recommended: true,
      },
      {
        id: 'scope-cut-min',
        label: '핵심 기능만 남기고 외부 연동·세부 설정 제외',
        value: '제외 범위: 외부 서비스 연동과 세부 테마 커스터마이징은 1차 범위에서 제외합니다.',
      },
      {
        id: 'scope-cut-keep',
        label: '지금 정리된 핵심 범위 유지 · 추가 확장만 2차로',
        value: '제외 범위: 현재 정리된 핵심 기능 외 추가 확장은 2차로 미룹니다.',
      },
    ],
  },
  'data-state': {
    id: 'data-state',
    branch: 'data-state',
    question: '사용자가 만든 기록과 작업 상태는 어떤 방식으로 보관하고 이어서 쓰면 좋을까요?',
    recommendedOptionId: 'data-state-rec',
    options: [
      {
        id: 'data-state-rec',
        label: '자동 저장 · 다시 열면 이전 상태에서 바로 이어서 작업 (추천)',
        value: '작업 내용은 자동 저장되고 다시 열면 이전 상태에서 바로 이어서 작업합니다.',
        recommended: true,
      },
      {
        id: 'data-state-sync',
        label: '계정별 분리 보관 · 여러 기기에서 동일하게 동기화',
        value: '사용자 계정별로 분리 보관하고 여러 기기에서 동일하게 동기화합니다.',
      },
      {
        id: 'data-state-temp',
        label: '로그인 없이 가볍게 사용하고 필요할 때 파일로 내보내기',
        value: '별도 로그인 없이 가볍게 사용하고 필요할 때 파일로 내보내기합니다.',
      },
    ],
  },
  'edge-failure': {
    id: 'edge-failure',
    branch: 'edge-failure',
    question: '작업이 중간에 끊기거나 잘못 입력됐을 때 어떻게 안전하게 안내할까요?',
    recommendedOptionId: 'edge-failure-rec',
    options: [
      {
        id: 'edge-failure-rec',
        label: '자동 임시 저장 + 쉬운 한국어 안내와 재시도 버튼 (추천)',
        value: '오류나 중단 시 작업을 임시 저장하고 쉬운 안내와 재시도 버튼을 제공합니다.',
        recommended: true,
      },
      {
        id: 'edge-failure-undo',
        label: '중요한 삭제 전 확인 창 + 즉시 실행 취소 지원',
        value: '중요한 삭제·변경 전 확인을 받고 실수 시 즉시 실행 취소로 복구합니다.',
      },
      {
        id: 'edge-failure-simple',
        label: '입력 누락 칸만 부드럽게 안내하고 작성 내용 유지',
        value: '입력 누락 시 해당 칸만 부드럽게 안내하고 작성 중인 내용을 유지합니다.',
      },
    ],
  },
  'ux-polish': {
    id: 'ux-polish',
    branch: 'ux-polish',
    question: '첫 화면의 분위기와 사용 감각은 어느 쪽이 가장 가깝나요?',
    recommendedOptionId: 'ux-polish-rec',
    options: [
      {
        id: 'ux-polish-rec',
        label: '한눈에 파악되는 간결한 카드·대시보드 (추천)',
        value: '화면 감각: 처음 봐도 바로 이해되는 간결한 카드형 대시보드로 구성합니다.',
        recommended: true,
      },
      {
        id: 'ux-polish-wizard',
        label: '초보자도 헤매지 않는 단계별 안내 마법사',
        value: '화면 감각: 초보자도 헤매지 않도록 한 단계씩 안내하는 마법사 화면으로 구성합니다.',
      },
      {
        id: 'ux-polish-fast',
        label: '검색·필터·단축키 중심의 빠른 작업 화면',
        value: '화면 감각: 반복 작업 속도를 높이는 검색·필터·단축키 중심으로 구성합니다.',
      },
    ],
  },
};

function referenceTextOf(references: readonly (string | SetupAttachmentSummary)[]): string {
  return references
    .map((entry) => (typeof entry === 'string' ? entry : `${entry.relativePath} ${entry.extractedText}`))
    .join('\n');
}

export function detectResolvedDecisionIds(
  plan: SetupPlanSummary,
  axes: SetupInterviewAxes,
  resolvedIds: readonly string[] = [],
  references: readonly (string | SetupAttachmentSummary)[] = [],
): readonly string[] {
  const resolved = new Set<string>(resolvedIds);
  const combined = [
    plan.topic,
    plan.goal,
    plan.audience,
    ...plan.mvpFeatures,
    plan.stackAndConstraints,
    plan.outOfScope,
    ...(plan.referenceFiles ?? []),
    referenceTextOf(references),
  ].filter(Boolean).join('\n');

  if (axes.goal || plan.goal.trim().length > 0) resolved.add('goal');
  if (axes.mvpFeatures || plan.mvpFeatures.length > 0) resolved.add('core-flow');
  if (axes.audience || plan.audience.trim().length > 0 || USER_SCENARIO_RE.test(combined)) resolved.add('user-scenario');
  if (plan.outOfScope.trim().length > 0 || SCOPE_CUT_RE.test(combined)) resolved.add('scope-cut');
  if (DATA_STATE_RE.test(combined)) resolved.add('data-state');
  if (EDGE_FAILURE_RE.test(combined)) resolved.add('edge-failure');
  if (UX_POLISH_RE.test(combined)) resolved.add('ux-polish');

  return DEEP_BRANCH_ORDER.filter((branch) => resolved.has(branch));
}

export function selectNextDecisionNode(
  plan: SetupPlanSummary,
  axes: SetupInterviewAxes,
  depth: SetupInterviewDepth = 'quick',
  resolvedIds: readonly string[] = [],
  references: readonly (string | SetupAttachmentSummary)[] = [],
): SetupDecisionNode | null {
  const resolved = new Set(detectResolvedDecisionIds(plan, axes, resolvedIds, references));
  const branches = depth === 'deep' ? DEEP_BRANCH_ORDER : QUICK_BRANCH_ORDER;
  const nextBranch = branches.find((branch) => !resolved.has(branch));
  if (!nextBranch) return null;
  const node = DECISION_NODES[nextBranch];
  return {
    ...node,
    options: node.options.map((option) => ({ ...option })),
  };
}

const AUDIENCE_RE = /대상|(?:사용자|고객|학생|관리자|개발자|팀|직원|운영자|기획자)(?:가|이|을|를)?\s*(?:주로|사용|위해|위한|대상)|(?:사용자|고객|운영자)(?:는|은)/;
const MVP_RE = /기능|로그인|알림|결제|대시보드|보드|채팅|검색|업로드|인증|알림|푸시|캘린더|일정|게시|댓글|리포트|MVP|핵심/;
const STACK_RE = /next\.?js|react|vue|svelte|electron|typescript|javascript|python|supabase|firebase|postgres|mysql|sqlite|node\.js|\b(?:db|aws|azure)\b|마감|제약|스택|플랫폼|(?:웹|모바일|데스크톱|android|ios)(?:에서|으로|로만|\s*전용)/i;

export const INTERVIEW_QUESTIONS: Record<keyof SetupInterviewAxes, string> = {
  goal: '무엇을 만들고 싶으신지, 한 문장으로 목표를 말씀해 주세요. (예: 팀 일정을 모바일에서도 보는 웹 대시보드)',
  audience: '이 제품·서비스를 주로 누가 사용하나요? (예: 팀 내부, 고객, 특정 직업군)',
  mvpFeatures: '처음 출시할 때 꼭 들어가야 하는 핵심 기능 2~3가지는 무엇인가요?',
  stackAndConstraints: '그 밖에 꼭 반영하고 싶은 조건이나 하고 싶은 말이 있나요? (선택 사항 · 없으면 바로 넘어가셔도 됩니다)',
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
  return axes.goal ? (axes.mvpFeatures ? 100 : 50) : 0;
}

export function missingAxes(axes: SetupInterviewAxes): (keyof SetupInterviewAxes)[] {
  return (['goal', 'mvpFeatures'] as const).filter((key) => !axes[key]);
}

export function nextInterviewQuestion(axes: SetupInterviewAxes): string | null {
  const missing = missingAxes(axes);
  if (missing.length === 0) return null;
  return INTERVIEW_QUESTIONS[missing[0]!];
}

const OUT_OF_SCOPE_RE = /제외|안 넣|빼(?:자|고|고요|\s*주)|범위 밖|말고/;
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
    .replace(/^[ \t]*(?:[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    .split(/(?:[.。!！?？]+(?=\s|$)|\r?\n+)/)
    .map((part) => part.trim().replace(/\s+/g, ' '))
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

const LABEL_SECTION_RE = /(?:^|[\s/|·,;])(#+[ \t]+)?(목표|대상(?:[ \t]*사용자)?|기능|핵심(?:[ \t]*MVP)?(?:[ \t]*기능)?|MVP(?:[ \t]*기능)?|(?:기술[ \t]*)?스택(?:[ \t]*[·/][ \t]*제약)?|플랫폼|제약(?:[ \t]*사항)?|제외(?:[ \t]*범위)?)(?:[ \t]*[:：][ \t]*|[ \t]*\r?\n)/gu;

function labelToAxisKey(label: string): LabeledAxisKey {
  const norm = label.replace(/\s+/g, '');
  if (norm === '목표') return 'goal';
  if (norm.startsWith('대상')) return 'audience';
  if (norm === '기능' || norm.startsWith('핵심') || norm.startsWith('MVP')) return 'mvpFeatures';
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

function extractLabeledSections(text: string): Array<{ key: LabeledAxisKey; value: string; start: number }> {
  const matches: Array<{ key: LabeledAxisKey; start: number; valueStart: number }> = [];
  LABEL_SECTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABEL_SECTION_RE.exec(text)) !== null) {
    const label = match[2]!;
    const labelStart = match.index + match[0].indexOf(match[1] ?? label);
    if (depthAt(text, labelStart) > 0) continue;
    matches.push({
      key: labelToAxisKey(label),
      start: labelStart,
      valueStart: match.index + match[0].length,
    });
  }
  return matches.map((entry, idx) => {
    const end = idx + 1 < matches.length ? matches[idx + 1]!.start : text.length;
    const value = text.slice(entry.valueStart, end).replace(/[\s/|·,;]+$/u, '').trim();
    return { key: entry.key, value, start: entry.start };
  }).filter((entry) => entry.value.length > 0);
}

function mergeSentence(previous: string, incoming: string): string {
  const next = incoming.replace(/\s+/g, ' ').trim();
  if (next === '') return previous;
  if (previous === '') return next;
  if (previous.includes(next)) return previous;
  return `${previous} ${next}`.trim();
}

export type AiExtractedInterview = Partial<Pick<SetupPlanSummary, LabeledAxisKey>>;

export function applyAiExtractedInterview(plan: SetupPlanSummary, axes: SetupInterviewAxes, extracted: AiExtractedInterview) {
  const next = {
    ...plan,
    topic: plan.topic || truncateText(extracted.goal ?? '', MAX_TOPIC_LEN),
    goal: mergeSentence(plan.goal, extracted.goal ?? ''),
    audience: mergeSentence(plan.audience, extracted.audience ?? ''),
    mvpFeatures: uniqueFeatures([...plan.mvpFeatures, ...(extracted.mvpFeatures ?? []).map((item) =>
      truncateText(item, MAX_MVP_ITEM_LEN))]).slice(0, MAX_MVP_ITEMS),
    stackAndConstraints: mergeSentence(plan.stackAndConstraints, extracted.stackAndConstraints ?? ''),
    outOfScope: mergeSentence(plan.outOfScope, extracted.outOfScope ?? ''),
  };
  return {
    plan: next,
    axes: {
      goal: axes.goal || next.goal.trim() !== '',
      audience: axes.audience || next.audience !== '',
      mvpFeatures: axes.mvpFeatures || next.mvpFeatures.length > 0,
      stackAndConstraints: axes.stackAndConstraints || next.stackAndConstraints !== '',
    },
  };
}

export const INTERVIEW_INPUT_EXAMPLE = '만들고 싶은 프로젝트를 한 문장으로 알려 주세요. 예를 들어 팀원이 업무를 등록하고 진행 상태를 확인하는 웹 앱을 만들고 싶어요.';

export function isInterviewHelpRequest(text: string): boolean {
  const input = text.trim().replace(/^(?:안녕(?:하세요|하십니까)?|반갑습니다|hello|hi)(?=$|[\s,.!?])[,\s.!?]*/iu, '');
  return input === '' || /^(?:(?:뭘|뭐를|무엇을)\s*(?:하면|해야|입력하면|적으면|말하면)\s*(?:되나요|돼요|하나요|할까요|되죠)|(?:이제\s*)?어떻게\s*(?:시작|진행)(?:하나요|해요|하면\s*되나요|할까요)|(?:잘\s*)?모르(?:겠어요|겠습니다|겠네요|겠는데요|겠어|겠음|거든요)|도와\s*주세요|what\s+should\s+i\s+do)[\s.!?？。…~]*$/iu.test(input);
}

function extractInterview(text: string, previous: SetupInterviewAxes): AiExtractedInterview {
  if (isInterviewHelpRequest(text)) return {};
  if (text.trimStart().startsWith('{')) {
    try {
      const value: Record<string, unknown> = JSON.parse(text);
      const readText = (key: LabeledAxisKey) => typeof value[key] === 'string' ? value[key] : undefined;
      const features = value.mvpFeatures;
      if (Object.keys(value).some((key) => ['goal', 'audience', 'mvpFeatures', 'stackAndConstraints', 'outOfScope'].includes(key))) {
        return {
          goal: readText('goal'),
          audience: readText('audience'),
          mvpFeatures: Array.isArray(features) ? features.filter((item): item is string => typeof item === 'string') : undefined,
          stackAndConstraints: readText('stackAndConstraints'),
          outOfScope: readText('outOfScope'),
        };
      }
    } catch { /* 일반 문장 추출로 이어간다. */ }
  }
  const labeled = extractLabeledSections(text);
  const prose = labeled.length > 0 ? text.slice(0, labeled[0]!.start) : text;
  const mvpFeatures: string[] = [];
  let goal = '';
  let audience = '';
  let stackAndConstraints = '';
  let outOfScope = '';
  for (const section of labeled) {
    switch (section.key) {
      case 'goal': goal = mergeSentence(goal, section.value); break;
      case 'audience': audience = mergeSentence(audience, section.value); break;
      case 'stackAndConstraints': stackAndConstraints = mergeSentence(stackAndConstraints, section.value); break;
      case 'outOfScope': outOfScope = mergeSentence(outOfScope, section.value); break;
      case 'mvpFeatures':
        for (const line of section.value.split(/\r?\n/)) {
          const item = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)/.exec(line)?.[1];
          mvpFeatures.push(...(item === undefined ? splitSentences(line).flatMap(splitFeatures) : [item.trim()]));
        }
        break;
    }
  }

  const sentences = splitSentences(prose);
  const featureStatement = /핵심\s*기능|주요\s*기능|기능(?:은|으로)|\bMVP\b/i;
  for (const sentence of sentences) {
    if (/^\[첨부 파일:/.test(sentence) || /^#/.test(sentence) || isInterviewHelpRequest(sentence)) continue;
    if (OUT_OF_SCOPE_RE.test(sentence)) {
      outOfScope = mergeSentence(outOfScope, sentence);
      continue;
    }
    const isAudience = AUDIENCE_RE.test(sentence);
    const isStack = STACK_RE.test(sentence);
    const original = sentences.length === 1 ? prose.trim() : sentence;
    if (isAudience) audience = mergeSentence(audience, original);
    if (isStack) stackAndConstraints = mergeSentence(stackAndConstraints, original);

    const describesGoal = /만들|개발하고|구축|제작|목표|서비스입니다|앱입니다|도구입니다|대시보드입니다/.test(sentence);
    const needsGoal = !previous.goal && goal === '';
    const features = splitFeatures(sentence);
    const nominalGoal = /(?:대시보드|서비스|앱|도구|시스템|웹사이트|SaaS)$/i.test(sentence) && !featureStatement.test(sentence);
    const explicitFeature = MVP_RE.test(sentence) && !nominalGoal &&
      (!describesGoal || /^(?:핵심 |MVP )?기능/.test(sentence));
    const describesAction = /(?:저장|등록|정리|분류|관리|공유|표시|추가|수정|삭제|계산|변환|확인|조회|기록|선택)|(?:할 수 있|보여|보내|받(?:을|습니다)|모아|하면|해 줍)/.test(sentence);
    if (needsGoal && (describesGoal || nominalGoal || (!isAudience && !isStack && !explicitFeature && sentence.length >= 2))) {
      goal = sentence;
    }
    if (!nominalGoal && (explicitFeature || (!isAudience && !isStack && !describesGoal &&
      (features.length >= 2 || describesAction || (previous.goal && !previous.mvpFeatures && features.length > 0))))) {
      const featureText = isStack ? sentence.split(/[,，]/).filter(part => !STACK_RE.test(part) || MVP_RE.test(part)).join(',') : sentence;
      mvpFeatures.push(...splitFeatures(featureText));
    }
    if (describesGoal && sentence.length >= 100) {
      mvpFeatures.push(...features.filter((feature) => feature !== sentence && feature.length >= 4 &&
        !AUDIENCE_RE.test(feature) && !STACK_RE.test(feature) && !OUT_OF_SCOPE_RE.test(feature)));
    }
  }

  return { goal, audience, mvpFeatures, stackAndConstraints, outOfScope };
}

export function detectAxesFromText(text: string, previous: SetupInterviewAxes): SetupInterviewAxes {
  return applyAiExtractedInterview(emptyPlanSummary(), previous, extractInterview(text, previous)).axes;
}

export function applyAnswerToPlan(plan: SetupPlanSummary, text: string, axesBefore: SetupInterviewAxes): SetupPlanSummary {
  return applyInterviewText(plan, text, axesBefore).plan;
}

export function applyInterviewText(plan: SetupPlanSummary, text: string, axes: SetupInterviewAxes) {
  return applyAiExtractedInterview(plan, axes, extractInterview(text, axes));
}

export function applyPlanFeedback(plan: SetupPlanSummary, feedback: string): SetupPlanSummary {
  const raw = feedback.trim();
  if (raw === '') return plan;
  const axes = { goal: true, mvpFeatures: true, audience: false, stackAndConstraints: false };
  const extracted = extractInterview(raw, axes);
  if (Object.values(extracted).some((value) => value !== undefined && value.length > 0)) {
    return applyAiExtractedInterview(plan, axes, extracted).plan;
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
