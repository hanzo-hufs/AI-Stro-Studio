import type { ProjectCreateRequest } from '../../../contracts/ipc-channels';
import { HEAD_RULES_TEXT } from '../head-rules';

const aiLabel = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' } as const;
const aiId = { claude: 'claude', codex: 'codex', agy: 'gemini', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' } as const;

function cell(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('|', '&#124;').replaceAll('`', '&#96;');
}

function planWeight(plan: string) {
  if (plan === 'disabled') return 0;
  if (/^(?:ultra|pro_500|max)/.test(plan)) return 4;
  if (/^(?:pro|plus)/.test(plan)) return 2;
  return 1;
}

/** 역할 한 줄(발령 번호·표준 세션 이름·부서·권장 모델). ROSTER.md 와 루트 문서가 같은 표기를 쓴다. */
function roleRows(project: ProjectCreateRequest) {
  const name = cell(project.name);
  return project.roles.map((role, index) => ({
    cli: role.cli,
    code: (role.rank === 'Head' ? 'H-' : 'B-') + String(index + 1).padStart(2, '0'),
    session: '[ ' + name + ' : ' + aiLabel[role.cli] + ' / ' + role.rank + ' ]',
    ai: aiId[role.cli], rank: role.rank, dept: cell(role.dept), model: cell(role.model + ' + ' + role.effort),
  }));
}

export const initialDirectories = [
  '00_plan', 'claude/tasks', 'claude/reports', 'codex/tasks', 'codex/reports',
  'gemini/tasks', 'gemini/reports', 'copilot/tasks', 'copilot/reports', 'deepseek/tasks', 'deepseek/reports', 'grok/tasks', 'grok/reports', 'templates',
] as const;

export function initialDocuments(project: ProjectCreateRequest) {
  const name = cell(project.name);
  const plans = [
    ['Claude', project.plans.claude],
    ['Codex', project.plans.codex],
    ['Gemini', project.plans.gemini],
    ['Copilot', project.plans.copilot ?? 'disabled'],
    ['DeepSeek', project.plans.deepseek ?? 'disabled'],
    ['Grok', project.plans.grok ?? 'disabled'],
  ] as const;
  const weights = plans.map(([, plan]) => planWeight(plan));
  const total = weights.reduce<number>((sum, weight) => sum + weight, 0);
  const shares = weights.map((weight) => total ? Math.floor(100 * weight / total) : 0);
  for (let left = total ? 100 - shares.reduce((sum, share) => sum + share, 0) : 0, i = 0; left > 0; i++) {
    if (weights[i % weights.length]) { shares[i % shares.length]! += 1; left--; }
  }
  const owners = roleRows(project).map((row) => [row.code, row.session, row.ai, row.rank, row.dept, row.model].join(' | '));

  return {
    'STATUS.md': [
      '# 프로젝트 작업 현황판 (STATUS)', '', '- **프로젝트명:** ' + name, '- **현황판 리비전:** `rev-1`',
      '', '## 작업 목록', '', '| 작업 ID | 담당 Body AI | 부서 | 크기 | 의존·선행 | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |', '',
    ].join('\n'),
    'ROSTER.md': [
      '# 프로젝트 역할 편성표 (ROSTER)', '', '- **프로젝트명:** ' + name, '- **적용 키트 버전:** ' + cell(project.kitVersion),
      '- **조직도 프리셋:** ' + project.orgPreset, '', '## 직책 × 부서 배정',
      '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |', ...owners.map((row) => '| ' + row + ' |'),
      '', '## 개인 요금제와 초기 작업량 배분', '', '비중은 마법사의 초기 배정 기준이며 계정 토큰 한도를 뜻하지 않습니다.', '',
      '| AI | 현재 요금제 | 상대 토큰 예산 | 권장 작업 비중 |', '| :--- | :--- | :--- | :--- |',
      ...plans.map(([label, plan], i) => '| ' + [label, plan, weights[i], shares[i] + '%'].join(' | ') + ' |'), '',
    ].join('\n'),
    'DECISION_LOG.md': [
      '# 의사결정 로그 (DECISION_LOG)', '', '- **프로젝트:** ' + name, '- **초기 주제:** ' + cell(project.topic),
      '- **조직도:** ' + project.orgPreset, '', '## 확정된 의사결정', '',
    ].join('\n'),
    // Head 고정 규칙(DEC-80): 앱이 내장한 고정본을 원문 그대로 둔다(UTF-8 무 BOM · LF). 바꾸려면 사용자의 명시적 지시가 필요하다.
    'HEAD_RULES.md': HEAD_RULES_TEXT,
    'AI_CAPABILITIES.md': [
      '# AI 역량 목록 (AI_CAPABILITIES)', '', '| AI | 참여 설정 | 로컬 도구 및 로그인 |',
      '| :--- | :--- | :--- |', ...plans.map(([label, plan]) => '| ' + label + ' | ' + plan + ' | 미확인 |'), '',
    ].join('\n'),
    'HEAD_PLAYBOOK.md': [
      '# Head 운영 플레이북 (HEAD_PLAYBOOK)', '',
      '## 1. 경량 Head 손익분기선 (P14)',
      '- 사소한 확인·1줄 수정은 직접 처리하되, 복수 파일 구현·테스트·검증 작업은 Body에 병렬 배정한다.',
      '- Head 컨텍스트가 과밀해지면 요약·롤링 아카이브(`STATUS_ARCHIVE.md` · `DECISION_ARCHIVE.md`)로 정리한다.', '',
      '## 2. API 종량 과금 보호 (DEC-500)',
      '- API 종량제 토큰은 기본 꺼짐(`off`)을 유지하고, 사용자 승인 없이 고비용 모델이나 대량 팬아웃을 호출하지 않는다.',
      '- 구독 한도 소진 시 자동으로 다른 구독 풀이나 사용자 확인 게이트로 전환한다.', '',
      '## 3. 2단 적대적 보안 감사 틀 (THREAT-MODEL · SECURITY_LEDGER)',
      '- 1단(설계): 권한 경계·IPC 입력 검증·경로 탈출·시크릿 노출을 `THREAT-MODEL.md`에 먼저 점검한다.',
      '- 2단(구현): 발견된 위험과 완화 증빙을 `SECURITY_LEDGER.md`에 누적 기록하고 검수 전 해소한다.', '',
      '## 4. 보고서 완료 마커 규율',
      '- 보고서 마지막 줄에 `<!-- REPORT-COMPLETE: <작업ID> -->`를 쓴 뒤 `git status` 결과를 보고서에 다시 덮어쓰는 재편집 루프를 금지한다.', '',
    ].join('\n'),
  };
}

/** 루트 역할 지침 파일 ↔ CLI. 파일 이름은 각 CLI가 자동으로 읽는 관례(GEMINI.md · CLAUDE.md · COPILOT.md)와 키트 라우터 이름(GPT.md)을 따른다. */
const ROLE_DOCS = [
  ['GEMINI.md', 'agy'], ['CLAUDE.md', 'claude'], ['GPT.md', 'codex'], ['COPILOT.md', 'copilot'], ['DEEPSEEK.md', 'deepseek'], ['GROK.md', 'grok'],
] as const;

const REPORT_SECTIONS = [
  '§1 핵심 요약', '§2 요구사항별 완료 체크리스트', '§3 변경 파일 목록 및 범위 준수 증빙',
  '§4 상세 수행 내용 / 산출물 본문', '§5 실행·검증 결과 및 오류 로그', '§6 미완료 항목 · 모호성 질문 · 이관 제안',
] as const;

type RoleRow = ReturnType<typeof roleRows>[number];

function startDocument(project: ProjectCreateRequest, rows: readonly RoleRow[]): string {
  const name = cell(project.name);
  // 주제는 사용자가 쓴 원문 그대로 인용 블록에 둔다(줄 단위, 제어 문자만 제거).
  const topic = project.topic.split(/\r?\n/).map((line) => ('> ' + line.replace(/[\x00-\x08\x0b-\x1f]/g, '')).trimEnd());
  return [
    '# START.md — ' + name + ' 프로젝트 시작 문서', '',
    '> AI-Stro가 새 프로젝트를 만들 때 자동으로 작성한 문서입니다.',
    '> 지휘자(Head)는 이 문서와 `_ai_hub/00_plan/ROSTER.md`를 먼저 읽고, 아래 §3 인터뷰부터 시작합니다.', '',
    '- **프로젝트명:** ' + name, '- **적용 키트 버전:** ' + cell(project.kitVersion), '- **조직도 프리셋:** ' + project.orgPreset, '',
    '## 1. 프로젝트 주제 (마법사 입력 원문)', '', ...topic, '',
    '## 2. 2축 조직도 (지휘 직책 × 소속 부서)', '',
    '지휘 직책(Head / Body)과 소속 부서는 서로 독립적으로 배정합니다. 같은 AI가 Head와 Body를 함께 맡아도 세션은 따로 씁니다.', '',
    '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...rows.map((row) => '| ' + [row.code, row.session, row.ai, row.rank, row.dept, row.model].join(' | ') + ' |'), '',
    '## 3. Head 초기 인터뷰 프로토콜 (이해도 80% 이상)', '',
    '1. Head는 `_ai_hub/00_plan/HEAD_RULES.md`(고정 규칙) R1~R4를 따릅니다. 이 파일은 사용자의 명시적 지시로만 바뀝니다.',
    '2. 역할 배정·구현 계획·지시서 발행에 앞서, 위 주제를 **80% 이상** 이해할 때까지 사용자에게 먼저 질문합니다.',
    '3. 한 번에 **핵심 질문 3~5개**를 **한국어**로 묻습니다. 결정을 묻는 모든 질문은 `HEAD_RULES.md` R4 형식을 지킵니다.',
    '   - **논안**(무엇을 정해야 하는지)',
    '   - **1안**·**2안**(Head가 생각한 대안, 선택지는 두 개)',
    '   - 필요하면 **추천안과 이유**',
    '4. 목표·성공 기준, 핵심 사용자·시나리오, 필수 기능·제외 범위, 결과물 형태, 기술 스택·제약, 품질·보안·속도 우선순위 가운데 아직 정해지지 않은 것부터 묻습니다.',
    '5. 사용자가 답을 확정하기 전에는 파일을 만들거나 고치지 않습니다.',
    '6. 확정된 내용은 `_ai_hub/00_plan/DECISION_LOG.md`에 `DEC-번호`로 기록합니다.',
    '7. 기록을 마치면 Body별 **병렬 지시서**(`_ai_hub/<ai>/tasks/TASK-XXX.md`)를 수정 경로가 겹치지 않게 발행하고 `_ai_hub/00_plan/STATUS.md`를 갱신합니다.', '',
    '## 4. 협업 허브 경로', '',
    '| 경로 | 용도 |', '| :--- | :--- |',
    '| `_ai_hub/00_plan/` | 현황판(`STATUS.md`) · 편성표(`ROSTER.md`) · 의사결정 로그(`DECISION_LOG.md`) — Head가 관리 |',
    '| `_ai_hub/<ai>/tasks/` | Head가 발행하는 지시서 (`claude` · `codex` · `gemini` · `copilot` · `deepseek` · `grok`) |',
    '| `_ai_hub/<ai>/reports/` | 각 Body가 쓰는 결과 보고서 (6대 항목) |',
    '| `GEMINI.md` · `CLAUDE.md` · `GPT.md` · `COPILOT.md` · `DEEPSEEK.md` · `GROK.md` · `AGENTS.md` | AI별 역할 지침 |', '',
  ].join('\n');
}

function roleDocument(project: ProjectCreateRequest, filename: string, cli: RoleRow['cli'], rows: readonly RoleRow[]): string {
  const name = cell(project.name);
  const label = aiLabel[cli];
  const id = aiId[cli];
  const mine = rows.filter((row) => row.cli === cli);
  const isHead = mine.some((row) => row.rank === 'Head');
  const isBody = mine.some((row) => row.rank === 'Body');
  const head = rows.find((row) => row.rank === 'Head');
  const assignment = mine.length > 0
    ? ['| 표준 세션 이름 | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |', '| :--- | :--- | :--- | :--- |',
      ...mine.map((row) => '| ' + [row.session, row.rank, row.dept, row.model].join(' | ') + ' |')]
    : ['이 프로젝트에는 ' + label + '에 배정된 세션이 없습니다. 편성이 바뀌면 `_ai_hub/00_plan/ROSTER.md`를 따릅니다.'];
  const duties = [
    ...(isHead ? [
      '- **Head 세션:** `START.md §3` 인터뷰로 주제를 80% 이상 이해한 뒤 `_ai_hub/00_plan/DECISION_LOG.md`에 결정을 기록하고, Body별 지시서를 발행하고, 올라온 보고서를 검수합니다.',
      '- **고정 규칙:** `_ai_hub/00_plan/HEAD_RULES.md`(고정 규칙) R1~R4를 따릅니다. 이 파일은 사용자의 명시적 지시로만 바뀝니다.',
      '- **쉬운 설명 원칙:** 크리티컬 이슈나 사용자 결정이 필요한 사안은 전문 용어보다 **① 무슨 일인지 ② 방치 시 불편 ③ 논안과 1안·2안(필요하면 추천안)**을 쉬운 일상 한국어로 먼저 풀어 설명합니다.',
      '- **전체 권한 사전 브리핑 (`DEC-478` · `DEC-497`):** `full-access`(전체 권한)가 켜진 동안에는 실행·지시서 발행 전에 변경 대상 파일·명령·영향 범위를 사용자에게 먼저 상세히 브리핑합니다. 자리비움 중에도 전체 권한이 유지되므로 지시서 발행 전 변경 범위·위험성을 충분히 사전 설명합니다.',
      '- **경량 Head 손익분기선 (`P14`) · API 종량 과금 보호 (`DEC-500`):** 단순 확인 외 구현은 Body에 병렬 배정하고, API 종량제 토큰은 기본 `off`로 유지하며 승인 없는 고비용 호출을 금지합니다. 상세 기준은 `_ai_hub/00_plan/HEAD_PLAYBOOK.md`를 따릅니다.',
      '- **2단 적대적 보안 감사 틀:** 주요 기능 변경 시 1단 `THREAT-MODEL` 요약 점검과 2단 `SECURITY_LEDGER` 위험·완화 기록을 병행합니다.',
    ] : []),
    ...(isHead && isBody ? [
      '- **겸임 가드:** 세션 배지가 Body이면 Head 규칙 대신 Body 규칙을 따른다.',
    ] : []),
    ...(isBody ? [
      '- **Body 세션:** `_ai_hub/' + id + '/tasks/`의 자기 지시서만 수행합니다. 지시서의 허용 경로 밖은 고치지 않습니다.',
      '- **단일 보고 체계:** 작업 중 일반 버그나 설계 모호성이 생겨도 사용자에게 채팅으로 직접 묻지 말고, 가능한 범위까지 마친 뒤 보고서 §6에 적어 Head를 통해 협의합니다. (대량 삭제·결제·보안 등 크리티컬 고위험만 예외이며, 이때도 쉬운 일상 한국어로 3줄 설명을 먼저 붙입니다.)',
      '- **Blocker Ping:** 치명 모호성으로 더 진행할 수 없으면 코드펜스 밖 일반 텍스트 한 줄로 `<!-- BLOCKED: {"taskId":"<작업ID>","reason":"<막힌 이유 1줄>","need":"<Head에 필요한 결정 1줄>"} -->`를 남긴다.',
    ] : []),
    // TASK-139 DEC-193: 딥시크는 Claude Code 위에서 돌지만 Claude가 아니다. 프로젝트 루트의 CLAUDE.md는 Claude 실무진 지침이라 따르지 않는다.
    ...(cli === 'deepseek' ? [
      '- **정체성:** 이 세션은 **DeepSeek 실무진(Body)** 입니다. Claude가 아닙니다. 프로젝트 루트의 `CLAUDE.md`·`GEMINI.md`·`GPT.md`는 다른 AI용 지침이므로 읽더라도 따르지 않고, 이 문서와 `START.md`·`_ai_hub/00_plan/ROSTER.md`만 따릅니다.',
      '- **Body 전용:** DeepSeek는 Head(지휘자) 역할을 맡지 않습니다.',
      '- **외부 전송 안내:** 이 세션의 코드와 대화는 DeepSeek 서버로 전송됩니다. 비밀(키·토큰·개인정보)은 읽거나 인용하지 않습니다.',
    ] : []),
    // TASK-156 DEC-191: Grok도 Body 전용이다. 다른 AI용 지침 파일(CLAUDE.md 등)은 따르지 않고, 승인 없이 쓰기·명령을 실행하지 않는다(앱의 PreToolUse 훅 승인을 따른다).
    ...(cli === 'grok' ? [
      '- **정체성:** 이 세션은 **Grok 실무진(Body)** 입니다. 프로젝트 루트의 `CLAUDE.md`·`GEMINI.md`·`GPT.md`·`DEEPSEEK.md`는 다른 AI용 지침이므로 읽더라도 따르지 않고, 이 문서와 `START.md`·`_ai_hub/00_plan/ROSTER.md`만 따릅니다.',
      '- **Body 전용:** Grok은 Head(지휘자) 역할을 맡지 않습니다.',
      '- **승인 훅:** 도구 실행은 AI-Stro의 `PreToolUse` 승인 훅을 거칩니다. 훅이 거부한 작업을 다른 방법으로 우회하지 않습니다.',
    ] : []),
    ...(mine.length === 0 ? ['- 배정된 세션이 없으므로 사용자가 직접 요청한 일만 돕습니다. 나중에 편성되면 아래 경로 권한(Body 기준)을 따릅니다.'] : []),
    '- 사용자가 읽는 글은 한국어로 씁니다(코드 식별자·경로·명령어는 원문 유지).',
    ...(head && !isHead ? ['- 이 프로젝트의 지휘자(Head)는 ' + head.session + ' 입니다.'] : []),
    '',
    '**ASD-STE100 (작성 4원칙)**',
    '- 한 문장에 한 생각만 적는다. 짧은 능동태와 쉬운 말을 쓴다.',
    '- 용어를 하나로 고정하고, 모호한 지시 대신 구체적 동작과 결과를 적는다.',
    '**Ponytail YAGNI (구현 3원칙)**',
    '- 지금 필요한 것만 구현한다. 사용처가 생기기 전에 추상화하지 않는다.',
    '- 같은 일을 세 번 반복하기 전에는 일반화하지 않는다.',
  ];
  return [
    '# ' + filename + ' — ' + name + ' · ' + label + ' 역할 지침', '',
    '> AI-Stro가 새 프로젝트를 만들 때 자동으로 작성한 문서입니다. 세션을 시작하면 이 문서와 `START.md`, `_ai_hub/00_plan/ROSTER.md`를 먼저 읽습니다.', '',
    '## 1. 이 프로젝트에서의 역할', '', ...assignment, '',
    '## 2. 행동 규칙', '', ...duties, '',
    '## 3. `_ai_hub/` 읽기·쓰기 경로', '',
    '| 경로 | 권한 |', '| :--- | :--- |',
    '| `_ai_hub/00_plan/` | ' + (isHead ? 'Head 세션: 쓰기' + (isBody ? ' / Body 세션: 읽기 전용' : '') : '읽기 전용') + ' |',
    '| `_ai_hub/' + id + '/tasks/` | ' + (isHead ? (isBody ? 'Head 세션: 쓰기 (지시서 발행) / Body 세션: 읽기 전용' : '사용하지 않음') : '읽기 전용 (Head가 발행)') + ' |',
    '| `_ai_hub/' + id + '/reports/` | ' + (isHead ? (isBody ? 'Head 세션: 읽기 (검수) / Body 세션: 쓰기 (결과 보고서)' : '사용하지 않음') : '쓰기 (결과 보고서)') + ' |',
    '| 다른 AI의 `_ai_hub/<ai>/` | ' + (isHead ? 'Head 세션: 지시서 쓰기 · 보고서 읽기' + (isBody ? ' / Body 세션: 접근 금지' : '') : '접근 금지') + ' |', '',
    '## 4. 보고서 6대 항목 규약', '',
    '작업을 마치면 `_ai_hub/' + id + '/reports/<작업ID>_report.md`에 아래 6개 섹션을 빠짐없이 씁니다(해당 내용이 없으면 `해당 없음`).', '',
    ...REPORT_SECTIONS.map((section, index) => (index + 1) + '. ' + section), '',
    '- §2에는 `지시서 REQ 수: N / 보고 REQ 수: N`을 적어 요구사항 누락을 스스로 확인합니다.',
    '- 모든 섹션을 쓴 마지막 저장에서만 파일의 마지막 줄에 `<!-- REPORT-COMPLETE: <작업ID> -->`를 적습니다.',
    '- 완료 마커를 저장한 뒤 `git status` 출력을 다시 끼워 넣으려 보고서를 재편집하는 루프를 금지합니다.',
    '- API 종량제 과금 보호(`DEC-500`) 및 2단 보안 감사 틀(`THREAT-MODEL`·`SECURITY_LEDGER`) 기준을 준수합니다.', '',
  ].join('\n');
}

/**
 * 새 프로젝트 루트에 둘 문서: START.md(주제·조직도·Head 인터뷰 프로토콜)와 AI별 역할 지침.
 * Codex 자동 로드용 `AGENTS.md`는 `GPT.md`와 같은 Codex 지침이다. 기존 파일 보존 여부는 호출하는 쪽(bootstrap)이 판단한다.
 */
export function initialRootDocuments(project: ProjectCreateRequest) {
  const rows = roleRows(project);
  return {
    'START.md': startDocument(project, rows),
    'GEMINI.md': roleDocument(project, 'GEMINI.md', 'agy', rows),
    'CLAUDE.md': roleDocument(project, 'CLAUDE.md', 'claude', rows),
    'GPT.md': roleDocument(project, 'GPT.md', 'codex', rows),
    'COPILOT.md': roleDocument(project, 'COPILOT.md', 'copilot', rows),
    'DEEPSEEK.md': roleDocument(project, 'DEEPSEEK.md', 'deepseek', rows),
    'GROK.md': roleDocument(project, 'GROK.md', 'grok', rows),
    'AGENTS.md': roleDocument(project, 'AGENTS.md', 'codex', rows),
  };
}
