/**
 * TASK-526 REQ-1 (`DEC-578`): 6대 AI 회사 공식 최신 모델 가이드라인(강점·최적 직무·활용 지침) 프로필.
 * 미래 버전 모델 ID도 계열 패턴으로 자동 매칭한다.
 */
import type { CliId } from '../../../contracts/cli-adapter';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { CLI_LABEL } from './catalog';

export interface VendorModelGuideline {
  readonly cli: CliId;
  readonly vendor: string;
  readonly modelSeries: string;
  readonly familyPatterns: readonly RegExp[];
  readonly strengths: readonly string[];
  readonly bestRoles: readonly string[];
  readonly usageGuideline: string;
}

export interface ResolvedVendorGuideline extends VendorModelGuideline {
  readonly matchedByModelId: boolean;
  readonly requestedModelId?: string;
}

export interface RoleAssignmentScore {
  readonly cli: CliId;
  readonly score: number;
  readonly reason: string;
  readonly matchedKeywords: readonly string[];
}

export const VENDOR_MODEL_GUIDELINES: Readonly<Record<CliId, VendorModelGuideline>> = {
  claude: {
    cli: 'claude',
    vendor: 'Anthropic',
    modelSeries: 'Opus 5.6 / Sonnet 계열',
    familyPatterns: [/\bclaude\b/i, /\bopus\b/i, /\bsonnet\b/i, /\bhaiku\b/i, /\bfable\b/i],
    strengths: [
      '장문맥 아키텍처 설계',
      '복잡한 멀티파일 리팩토링',
      '정밀 보안/코드 감사',
      '에이전트형 자율 코딩',
    ],
    bestRoles: ['코어 아키텍처팀', '보안 · TDD 감사팀', '복합 리팩토링·코어 구현팀'],
    usageGuideline: '설계 일관성과 보안·품질 감사가 중요한 다중 파일 구현·리팩토링에 우선 배정합니다.',
  },
  codex: {
    cli: 'codex',
    vendor: 'OpenAI',
    modelSeries: 'GPT-6.2 Sol / Astra 계열',
    familyPatterns: [/\bgpt[-_ ]?\d/i, /\bcodex\b/i, /\bsol\b/i, /\bastra\b/i, /\bo[1-9]\b/i, /\bluna\b/i],
    strengths: [
      '고난도 알고리즘·시스템/계약/타입 정밀 구현',
      '엄격한 TDD 검증',
      '긴 자율 디버깅 루프',
    ],
    bestRoles: ['백엔드 고속 구현팀', '테스트 · 빌드 자동화팀', '시스템 · 계약 구현팀'],
    usageGuideline: '정확한 타입·계약 구현, 테스트 주도 검증(TDD), 장시간 디버깅 루프에 우선 배정합니다.',
  },
  agy: {
    cli: 'agy',
    vendor: 'Google DeepMind',
    modelSeries: 'Gemini Neon / Carbon / Helium 계열',
    familyPatterns: [/\bgemini\b/i, /\bneon\b/i, /\bcarbon\b/i, /\bhelium\b/i, /\bhydrogen\b/i, /\bagy\b/i],
    strengths: [
      '초장문 컨텍스트 기반 기획/PM·전체 조율(Head)',
      'UI/UX·프론트엔드·멀티모달(시안/스크린샷/문서 분석)',
      '빠른 리서치',
    ],
    bestRoles: ['지휘실 (기획/검수)', 'UI · 디자인 시스템팀', '대시보드 · 인터랙션팀'],
    usageGuideline: '전체 기획·지휘(Head), 시각·UI/UX 프론트엔드 구현, 문서/스크린샷 멀티모달 분석에 우선 배정합니다.',
  },
  grok: {
    cli: 'grok',
    vendor: 'xAI',
    modelSeries: 'Grok 계열',
    familyPatterns: [/\bgrok\b/i],
    strengths: [
      '실시간 추론',
      '빠른 코드베이스 탐색',
      '독립적 적대적 크로스 리뷰',
    ],
    bestRoles: ['실무 지원팀 (Grok)', '교차 검증팀 (Grok)', '조사 지원팀 (Grok)'],
    usageGuideline: '독립적인 적대적 크로스 리뷰, 빠른 코드베이스 탐색, 실시간 추론 지원에 배정합니다.',
  },
  deepseek: {
    cli: 'deepseek',
    vendor: 'DeepSeek',
    modelSeries: 'DeepSeek 계열',
    familyPatterns: [/\bdeepseek\b/i, /\bglm[-_ ]?\d/i],
    strengths: [
      '고가성비 정형 코드',
      '단위 테스트·문서 작성',
      '보조 탐색',
    ],
    bestRoles: ['코드 보조팀 (DeepSeek)', '병렬 구현팀 (DeepSeek)', '빌드 검증팀 (DeepSeek)'],
    usageGuideline: '비용 효율이 중요한 정형 코드 구현, 단위 테스트 보강, 문서화·보조 탐색에 배정합니다.',
  },
  copilot: {
    cli: 'copilot',
    vendor: 'GitHub Copilot',
    modelSeries: 'GitHub Copilot',
    familyPatterns: [/\bcopilot\b/i, /^auto$/i],
    strengths: [
      '빠른 PR 보조',
      '보일러플레이트 생성',
      '문서/테스트 분산 처리',
    ],
    bestRoles: ['테스트 · 문서 보조팀', '코드 리뷰팀 (Copilot)', '보조 구현팀 (Copilot)'],
    usageGuideline: '반복 보일러플레이트, PR 보조 리뷰, 테스트·문서 분산 작업에 배정합니다.',
  },
};

const ALL_CLIS: readonly CliId[] = ['claude', 'codex', 'agy', 'grok', 'deepseek', 'copilot'];

const ROLE_KEYWORDS: Readonly<Record<CliId, readonly string[]>> = {
  claude: [
    '아키텍처', '설계', '리팩토링', '보안', '감사', '코어', '멀티파일', '에이전트', '품질',
    'architecture', 'refactor', 'security', 'audit', 'core', 'agent',
  ],
  codex: [
    '백엔드', '알고리즘', '시스템', '계약', '타입', 'tdd', '테스트', '디버깅', '빌드', '자동화', '플랫폼', 'api', '서버',
    'backend', 'algorithm', 'system', 'contract', 'type', 'debug', 'test', 'build', 'ipc',
  ],
  agy: [
    '지휘', '기획', 'pm', '검수', 'ui', 'ux', '프론트', '디자인', '대시보드', '인터랙션', '멀티모달', '시안', '스크린샷', '리서치', '시각',
    'head', 'frontend', 'design', 'dashboard', 'multimodal', 'research', 'layout',
  ],
  grok: [
    '탐색', '조사', '크로스', '교차', '리뷰', '적대적', '실시간', '검증', '지원',
    'explore', 'cross', 'review', 'adversarial', 'realtime', 'research', 'support',
  ],
  deepseek: [
    '보조', '정형', '단위', '테스트', '문서', '병렬', '가성비', '스크립트',
    'assist', 'boilerplate', 'unit', 'doc', 'parallel', 'batch',
  ],
  copilot: [
    'pr', '보일러플레이트', '문서', '테스트', '보조', '리뷰', '스캐폴딩',
    'boilerplate', 'docs', 'test', 'review', 'scaffold',
  ],
};

function sanitizeCell(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replaceAll('|', '&#124;');
}

/**
 * CLI 식별자와 선택적 모델 ID로 AI 회사 공식 가이드라인을 해석한다.
 * 미래 버전 모델명(예: `claude-opus-5-6`, `gpt-6.5-codex`, `gemini-5-neon`)도 계열 패턴으로 매칭한다.
 */
export function resolveVendorGuideline(cli: CliId, modelId?: string): ResolvedVendorGuideline {
  const base = VENDOR_MODEL_GUIDELINES[cli];
  const trimmed = modelId?.trim();
  if (!trimmed) {
    return { ...base, matchedByModelId: false };
  }
  if (base.familyPatterns.some((pattern) => pattern.test(trimmed))) {
    return { ...base, matchedByModelId: true, requestedModelId: trimmed };
  }
  if (cli !== 'copilot') {
    for (const candidateCli of ALL_CLIS) {
      const candidate = VENDOR_MODEL_GUIDELINES[candidateCli];
      if (candidate.familyPatterns.some((pattern) => pattern.test(trimmed))) {
        return { ...candidate, matchedByModelId: true, requestedModelId: trimmed };
      }
    }
  }
  return { ...base, matchedByModelId: false, requestedModelId: trimmed };
}

/**
 * 부서명과 프로젝트 주제를 기준으로 AI 공급자 공식 강점 적합도(0~100)와 한국어 근거를 산출한다.
 */
export function scoreRoleAssignmentByVendorGuideline(
  cli: CliId,
  deptName: string,
  topic = '',
): RoleAssignmentScore {
  const guideline = VENDOR_MODEL_GUIDELINES[cli];
  const deptLower = deptName.toLowerCase();
  const topicLower = topic.toLowerCase();
  const keywords = ROLE_KEYWORDS[cli];

  const matchedDept: string[] = [];
  const matchedTopic: string[] = [];

  for (const keyword of keywords) {
    if (deptLower.includes(keyword)) {
      matchedDept.push(keyword);
    } else if (topicLower.includes(keyword)) {
      matchedTopic.push(keyword);
    }
  }

  const rawScore = 50 + matchedDept.length * 15 + matchedTopic.length * 6;
  const score = Math.min(100, rawScore);
  const matchedKeywords = [...matchedDept, ...matchedTopic];
  const topStrengths = guideline.strengths.slice(0, 2).join(' · ');

  const reason = matchedKeywords.length > 0
    ? `${guideline.vendor}(${guideline.modelSeries})은 ${topStrengths} 강점으로 '${deptName.trim() || '해당 부서'}' 역할에 적합합니다(매칭: ${matchedKeywords.slice(0, 3).join(', ')}).`
    : `${guideline.vendor}(${guideline.modelSeries})의 기본 강점(${topStrengths}) 기준으로 '${deptName.trim() || '해당 부서'}' 역할을 지원합니다.`;

  return { cli, score, reason, matchedKeywords };
}

/** 편성된 AI 목록의 공식 모델 강점을 한 줄 요약 목록으로 만든다(`tradeoffsNote`용). */
export function formatVendorStrengthsBrief(clis: readonly CliId[]): string {
  const unique = Array.from(new Set(clis));
  if (unique.length === 0) return '';
  const items = unique.map((cli) => {
    const g = VENDOR_MODEL_GUIDELINES[cli];
    return `${CLI_LABEL[cli]}(${g.vendor} ${g.modelSeries}: ${g.strengths.slice(0, 2).join('·')})`;
  });
  return `공식 모델 강점 반영: ${items.join(' / ')}`;
}

/**
 * `AI_DISPATCH_POLICY.md`에 자동 삽입되는 AI 회사 공식 최신 모델 가이드라인 마크다운 섹션을 생성한다.
 */
export function buildVendorGuidelinesMarkdown(roles: readonly ProjectRoleSpec[]): string {
  const roleRows = roles.length > 0
    ? roles.map((role) => {
      const guideline = resolveVendorGuideline(role.cli, role.model);
      const evaluation = scoreRoleAssignmentByVendorGuideline(role.cli, role.dept);
      return `| ${sanitizeCell(role.dept)} | ${role.rank} | ${CLI_LABEL[role.cli]} (${sanitizeCell(guideline.vendor)}) | ${sanitizeCell(`${role.model} + ${role.effort}`)} | ${sanitizeCell(guideline.strengths.slice(0, 2).join(' · '))} | ${sanitizeCell(evaluation.reason)} |`;
    })
    : ['| (편성 역할 없음) | - | - | - | - | - |'];

  const catalogRows = ALL_CLIS.map((cli) => {
    const g = VENDOR_MODEL_GUIDELINES[cli];
    return `| ${CLI_LABEL[cli]} | ${sanitizeCell(g.vendor)} | ${sanitizeCell(g.modelSeries)} | ${sanitizeCell(g.strengths.join(' · '))} | ${sanitizeCell(g.usageGuideline)} |`;
  });

  return [
    '## AI 회사 공식 최신 모델 가이드라인 및 역할 배정 근거',
    '',
    '6대 AI 공급자(Anthropic · OpenAI · Google DeepMind · xAI · DeepSeek · GitHub Copilot)의 공식 최신 모델 강점에 맞춰 부서와 지시서를 배정합니다.',
    '',
    '### 현재 프로젝트 편성별 배정 근거',
    '',
    '| 소속 부서 | 직책 | AI (공급자) | 모델 / 추론 | 공식 강점 요약 | 배정 근거 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...roleRows,
    '',
    '### 6대 AI 공급자 공식 모델 강점 기준표',
    '',
    '| AI | 공급자 | 최신 모델 계열 | 공식 핵심 강점 | 배정 가이드라인 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...catalogRows,
    '',
  ].join('\n');
}
